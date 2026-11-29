// Friends in High Places: shared backend for chat, polls, photos and Web Push.
// One small Express service + Postgres. Designed for Railway, runs anywhere with Node 20+.
"use strict";

const crypto = require("crypto");
const express = require("express");
const { Pool } = require("pg");
const webpush = require("web-push");

/* ------------------------------------------------------------------ config */
const PORT = Number(process.env.PORT || 8080);
const DATABASE_URL = process.env.DATABASE_URL;
const INVITE_CODE = (process.env.INVITE_CODE || "").trim();
const HOST_CODE = (process.env.HOST_CODE || "").trim();
const APP_URL = process.env.APP_URL || "https://rekolehti-77.github.io/Highplaces/";
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || new URL(APP_URL).origin)
  .split(",").map(s => s.trim()).filter(Boolean);

if (!DATABASE_URL) { console.error("DATABASE_URL is not set. Add a Postgres database and reference it."); process.exit(1); }
if (!INVITE_CODE) { console.error("INVITE_CODE is not set. Choose a code your friends will use to join."); process.exit(1); }

// Say where we're connecting (never the password), and catch a half-empty Railway reference early.
{
  let u = null;
  try { u = new URL(DATABASE_URL); } catch {}
  const host = u ? u.hostname : "", db = u ? u.pathname.replace(/^\//, "") : "", user = u ? decodeURIComponent(u.username) : "";
  console.log(`database: host=${host || "(empty)"} port=${(u && u.port) || "5432"} db=${db || "(empty)"} user=${user || "(empty)"} password=${u && u.password ? "set" : "(empty)"}`);
  const missing = [!host && "host", !db && "database name", !user && "user", !(u && u.password) && "password"].filter(Boolean);
  if (missing.length) {
    console.error(`DATABASE_URL is incomplete: ${missing.join(", ")} missing. ` +
      "On Railway this usually means the Postgres service's own variables (PGUSER, POSTGRES_PASSWORD, PGDATABASE, DATABASE_URL) were changed or removed. " +
      "Fix them, or add a fresh Postgres database and set DATABASE_URL to ${{Postgres.DATABASE_URL}}.");
    process.exit(1);
  }
}

const CHANNELS = ["general", "logistics", "gear", "training", "milan"];
const ALBUMS = ["prep", "trip", "chat"];
const POLLS = {
  dates: { options: ["A", "B"], values: ["yes", "maybe", "no"] },
  guide: { options: [""], values: ["0", "1", "2"] },
  milan: { options: [""], values: ["0", "1", "2"] }
};

const needsSsl = /sslmode=require/.test(DATABASE_URL) || /\.(proxy\.)?rlwy\.net/.test(DATABASE_URL) || process.env.PGSSL === "1";
const db = new Pool({ connectionString: DATABASE_URL, ssl: needsSsl ? { rejectUnauthorized: false } : false, max: 5 });

/* ------------------------------------------------------------------ schema */
async function migrate() {
  await db.query(`
    CREATE TABLE IF NOT EXISTS settings (key text PRIMARY KEY, value text NOT NULL);
    CREATE TABLE IF NOT EXISTS users (
      id serial PRIMARY KEY,
      name text NOT NULL UNIQUE,
      token_hash text NOT NULL,
      is_host boolean NOT NULL DEFAULT false,
      arrival text NOT NULL DEFAULT '',
      muted text[] NOT NULL DEFAULT '{}',
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS photos (
      id text PRIMARY KEY,
      album text NOT NULL,
      user_id int REFERENCES users(id) ON DELETE SET NULL,
      caption text NOT NULL DEFAULT '',
      mime text NOT NULL,
      data bytea NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS messages (
      id serial PRIMARY KEY,
      channel text NOT NULL,
      user_id int REFERENCES users(id) ON DELETE SET NULL,
      body text NOT NULL DEFAULT '',
      photo_id text REFERENCES photos(id) ON DELETE SET NULL,
      announce boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS messages_channel_id ON messages (channel, id);
    CREATE TABLE IF NOT EXISTS reactions (
      message_id int NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      emoji text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (message_id, user_id, emoji)
    );
    CREATE TABLE IF NOT EXISTS votes (
      poll text NOT NULL,
      option text NOT NULL DEFAULT '',
      user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      value text NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (poll, option, user_id)
    );
    CREATE TABLE IF NOT EXISTS push_subs (
      endpoint text PRIMARY KEY,
      user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      p256dh text NOT NULL,
      auth text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    -- added later: the host can mark someone as not coming (frees their bed, their votes stop counting)
    ALTER TABLE users ADD COLUMN IF NOT EXISTS coming boolean NOT NULL DEFAULT true;
  `);
}

// VAPID keys sign push messages. Generated once and kept in the database, so no secret has to be pasted anywhere.
async function vapidKeys() {
  const r = await db.query("SELECT key, value FROM settings WHERE key IN ('vapid_public','vapid_private')");
  const m = Object.fromEntries(r.rows.map(x => [x.key, x.value]));
  if (m.vapid_public && m.vapid_private) return { publicKey: m.vapid_public, privateKey: m.vapid_private };
  const k = webpush.generateVAPIDKeys();
  await db.query("INSERT INTO settings (key, value) VALUES ('vapid_public',$1),('vapid_private',$2) ON CONFLICT (key) DO NOTHING", [k.publicKey, k.privateKey]);
  return vapidKeys();
}

/* ------------------------------------------------------------------ helpers */
const sha = s => crypto.createHash("sha256").update(s).digest("hex");
const safeEq = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const clean = (s, max) => String(s ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim().slice(0, max);
const publicUser = u => ({ id: u.id, name: u.name, isHost: u.is_host, arrival: u.arrival, coming: u.coming !== false });

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);

app.use((req, res, next) => {
  const o = req.headers.origin;
  if (o && (ALLOWED_ORIGINS.includes(o) || ALLOWED_ORIGINS.includes("*"))) {
    res.set("Access-Control-Allow-Origin", o);
    res.set("Vary", "Origin");
    res.set("Access-Control-Allow-Headers", "Authorization, Content-Type");
    res.set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
    res.set("Access-Control-Max-Age", "86400");
  }
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

// tiny in-memory rate limiter per IP (enough for a friends' app)
const hits = new Map();
function limit(max, windowMs) {
  return (req, res, next) => {
    const k = req.ip + req.path, now = Date.now();
    const h = (hits.get(k) || []).filter(t => now - t < windowMs);
    if (h.length >= max) return res.status(429).json({ error: "Too many requests. Wait a minute and try again." });
    h.push(now); hits.set(k, h); next();
  };
}
setInterval(() => hits.clear(), 10 * 60 * 1000).unref();

async function auth(req, res, next) {
  const h = req.headers.authorization || "";
  const token = h.startsWith("Bearer ") ? h.slice(7) : String(req.query.t || "");
  if (!token) return res.status(401).json({ error: "Join with the invite link first." });
  const r = await db.query("SELECT * FROM users WHERE token_hash = $1", [sha(token)]);
  if (!r.rows[0]) return res.status(401).json({ error: "Your login has expired. Join again with the invite link." });
  req.user = r.rows[0];
  next();
}
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/* ------------------------------------------------------------------ live updates (Server-Sent Events) */
const streams = new Set();
function broadcast(event, data) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const s of streams) s.write(msg);
}
setInterval(() => { for (const s of streams) s.write(": ping\n\n"); }, 25000).unref();

/* ------------------------------------------------------------------ push */
let VAPID = null;
async function pushTo(userIds, payload) {
  if (!VAPID || !userIds.length) return;
  const r = await db.query("SELECT * FROM push_subs WHERE user_id = ANY($1::int[])", [userIds]);
  await Promise.all(r.rows.map(async s => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(payload), { TTL: 24 * 3600, urgency: "normal" });
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) await db.query("DELETE FROM push_subs WHERE endpoint = $1", [s.endpoint]);
      else console.warn("push failed", e.statusCode || e.message);
    }
  }));
}

/* ------------------------------------------------------------------ routes */
app.get("/healthz", (req, res) => res.json({ ok: true }));
app.get("/", (req, res) => res.type("text").send("Friends in High Places API. The app lives at " + APP_URL));

app.post("/api/join", limit(10, 60000), express.json({ limit: "4kb" }), wrap(async (req, res) => {
  const code = clean(req.body.code, 100);
  let name = clean(req.body.name, 30).replace(/\s+/g, " ");
  const isHost = !!HOST_CODE && safeEq(code, HOST_CODE);
  if (!isHost && !safeEq(code, INVITE_CODE)) return res.status(403).json({ error: "That invite code doesn't match. Check the link you were sent." });
  if (name.length < 2) return res.status(400).json({ error: "Enter a name with at least 2 characters." });
  const existing = (await db.query("SELECT name, is_host FROM users WHERE lower(name) = lower($1)", [name])).rows[0];
  if (existing && existing.is_host && !isHost) return res.status(409).json({ error: "That name is taken. Pick another one." });
  if (existing) name = existing.name; // "anna" on a new phone is still Anna
  const token = crypto.randomBytes(32).toString("base64url");
  // Same name again = the same person on a new phone: issue a new token for that user.
  const r = await db.query(`
    INSERT INTO users (name, token_hash, is_host) VALUES ($1, $2, $3)
    ON CONFLICT (name) DO UPDATE SET token_hash = EXCLUDED.token_hash, is_host = users.is_host OR EXCLUDED.is_host
    RETURNING *`, [name, sha(token), isHost]);
  broadcast("people", {});
  res.json({ token, user: publicUser(r.rows[0]), muted: r.rows[0].muted });
}));

app.get("/api/me", wrap(auth), (req, res) => res.json({ user: publicUser(req.user), muted: req.user.muted }));

app.patch("/api/me", wrap(auth), express.json({ limit: "4kb" }), wrap(async (req, res) => {
  const arrival = req.body.arrival !== undefined ? clean(req.body.arrival, 40) : req.user.arrival;
  const muted = Array.isArray(req.body.muted) ? req.body.muted.filter(c => CHANNELS.includes(c)) : req.user.muted;
  const r = await db.query("UPDATE users SET arrival = $1, muted = $2 WHERE id = $3 RETURNING *", [arrival, muted, req.user.id]);
  if (req.body.arrival !== undefined) broadcast("people", {});
  res.json({ user: publicUser(r.rows[0]), muted: r.rows[0].muted });
}));

app.get("/api/people", wrap(auth), wrap(async (req, res) => {
  const r = await db.query("SELECT * FROM users ORDER BY is_host DESC, created_at");
  res.json(r.rows.map(publicUser));
}));

// Host only: mark someone as coming / not coming. Reversible; the person keeps access to the app.
app.patch("/api/people/:id", wrap(auth), express.json({ limit: "1kb" }), wrap(async (req, res) => {
  if (!req.user.is_host) return res.status(403).json({ error: "Only the host can change who's coming." });
  const id = Number(req.params.id);
  if (typeof req.body.coming !== "boolean") return res.status(400).json({ error: "Say whether they're coming." });
  if (id === req.user.id) return res.status(400).json({ error: "You're the host, you're coming!" });
  const r = await db.query("UPDATE users SET coming = $1 WHERE id = $2 RETURNING *", [req.body.coming, id]);
  if (!r.rows[0]) return res.status(404).json({ error: "That person isn't in the group." });
  broadcast("people", {});
  res.json(publicUser(r.rows[0]));
}));

const REACTIONS = ["👍", "❤️", "😂", "🎉", "🙌", "💪", "🏔️"];
const RX_SELECT = `(SELECT coalesce(json_agg(json_build_object('emoji', r.emoji, 'userId', r.user_id, 'user', ru.name) ORDER BY r.created_at), '[]'::json)
                    FROM reactions r JOIN users ru ON ru.id = r.user_id WHERE r.message_id = m.id)`;
const MSG_SELECT = `SELECT m.id, m.channel, m.body, m.photo_id AS "photoId", m.announce, m.created_at AS "at", u.name AS "user", m.user_id AS "userId",
                           ${RX_SELECT} AS reactions
                    FROM messages m LEFT JOIN users u ON u.id = m.user_id`;

app.get("/api/messages", wrap(auth), wrap(async (req, res) => {
  const after = Number(req.query.after || 0);
  const r = await db.query(`SELECT * FROM (${MSG_SELECT} WHERE m.id > $1 ORDER BY m.id DESC LIMIT 1500) x ORDER BY id`, [after]);
  res.json(r.rows);
}));

app.post("/api/messages", limit(30, 60000), wrap(auth), express.json({ limit: "16kb" }), wrap(async (req, res) => {
  const channel = String(req.body.channel || "");
  if (!CHANNELS.includes(channel)) return res.status(400).json({ error: "Unknown channel." });
  const body = clean(req.body.body, 4000);
  const photoId = req.body.photoId ? String(req.body.photoId) : null;
  if (!body && !photoId) return res.status(400).json({ error: "Write something or attach a photo." });
  const announce = !!req.body.announce && req.user.is_host;
  const ins = await db.query("INSERT INTO messages (channel, user_id, body, photo_id, announce) VALUES ($1,$2,$3,$4,$5) RETURNING id", [channel, req.user.id, body, photoId, announce]);
  const msg = (await db.query(`${MSG_SELECT} WHERE m.id = $1`, [ins.rows[0].id])).rows[0];
  broadcast("message", msg);
  res.json(msg);

  // notify everyone else who hasn't muted this channel (announcements reach everyone)
  const others = await db.query("SELECT id FROM users WHERE id <> $1 AND ($2 OR NOT ($3 = ANY(muted)))", [req.user.id, announce, channel]);
  const chName = { general: "General", logistics: "Flights & cars", gear: "Gear swap", training: "Training log", milan: "Milan" }[channel];
  pushTo(others.rows.map(r => r.id), {
    title: announce ? `📣 ${req.user.name}` : `${req.user.name} · ${chName}`,
    body: body ? body.slice(0, 180) : "📷 Shared a photo",
    url: "#chat", channel, tag: announce ? "announce-" + msg.id : "chat-" + channel
  }).catch(e => console.warn(e));
}));

// Only the host can delete messages. A photo attached in chat goes with its message.
app.delete("/api/messages/:id", wrap(auth), wrap(async (req, res) => {
  if (!req.user.is_host) return res.status(403).json({ error: "Only the host can delete messages." });
  const r = await db.query("DELETE FROM messages WHERE id = $1 RETURNING id, photo_id", [Number(req.params.id)]);
  if (!r.rows[0]) return res.status(404).json({ error: "That message is already gone." });
  if (r.rows[0].photo_id) await db.query("DELETE FROM photos WHERE id = $1 AND album = 'chat'", [r.rows[0].photo_id]);
  broadcast("message-deleted", { id: r.rows[0].id });
  res.json({ ok: true });
}));

// Toggle one emoji reaction for the current user. No push notification: reactions shouldn't ping phones.
app.post("/api/messages/:id/reactions", limit(60, 60000), wrap(auth), express.json({ limit: "1kb" }), wrap(async (req, res) => {
  const id = Number(req.params.id), emoji = String(req.body.emoji || "");
  if (!REACTIONS.includes(emoji)) return res.status(400).json({ error: "Pick one of the reaction emoji." });
  const exists = await db.query("SELECT 1 FROM messages WHERE id = $1", [id]);
  if (!exists.rows[0]) return res.status(404).json({ error: "That message was deleted." });
  const del = await db.query("DELETE FROM reactions WHERE message_id = $1 AND user_id = $2 AND emoji = $3 RETURNING 1", [id, req.user.id, emoji]);
  if (!del.rows[0]) await db.query("INSERT INTO reactions (message_id, user_id, emoji) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [id, req.user.id, emoji]);
  const r = await db.query(`SELECT ${RX_SELECT} AS reactions FROM messages m WHERE m.id = $1`, [id]);
  const payload = { messageId: id, reactions: r.rows[0].reactions };
  broadcast("reactions", payload);
  res.json(payload);
}));

app.get("/api/polls", wrap(auth), wrap(async (req, res) => {
  const r = await db.query("SELECT v.poll, v.option, v.value, u.name AS user, v.user_id AS \"userId\" FROM votes v JOIN users u ON u.id = v.user_id ORDER BY v.updated_at");
  res.json(r.rows);
}));

app.put("/api/polls/:poll", wrap(auth), express.json({ limit: "2kb" }), wrap(async (req, res) => {
  const p = POLLS[req.params.poll];
  if (!p) return res.status(404).json({ error: "Unknown poll." });
  const option = String(req.body.option ?? "");
  if (!p.options.includes(option)) return res.status(400).json({ error: "Unknown option." });
  const value = req.body.value == null ? null : String(req.body.value);
  if (value === null) await db.query("DELETE FROM votes WHERE poll=$1 AND option=$2 AND user_id=$3", [req.params.poll, option, req.user.id]);
  else {
    if (!p.values.includes(value)) return res.status(400).json({ error: "Unknown answer." });
    await db.query(`INSERT INTO votes (poll, option, user_id, value) VALUES ($1,$2,$3,$4)
                    ON CONFLICT (poll, option, user_id) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [req.params.poll, option, req.user.id, value]);
  }
  broadcast("votes", {});
  res.json({ ok: true });
}));

app.get("/api/photos", wrap(auth), wrap(async (req, res) => {
  const album = String(req.query.album || "");
  const r = await db.query(`SELECT p.id, p.album, p.caption, p.created_at AS at, u.name AS user, p.user_id AS "userId"
                            FROM photos p LEFT JOIN users u ON u.id = p.user_id
                            WHERE ($1 = '' OR p.album = $1) ORDER BY p.created_at DESC LIMIT 500`, [album]);
  res.json(r.rows);
}));

// Photo files are public by unguessable id so <img> tags can load them without a login header.
app.get("/api/photos/:id", wrap(async (req, res) => {
  const r = await db.query("SELECT mime, data FROM photos WHERE id = $1", [String(req.params.id).replace(/\.\w+$/, "")]);
  if (!r.rows[0]) return res.sendStatus(404);
  res.set("Cache-Control", "public, max-age=31536000, immutable");
  res.type(r.rows[0].mime).send(r.rows[0].data);
}));

app.post("/api/photos", limit(40, 60000), wrap(auth), express.raw({ type: ["image/jpeg", "image/png", "image/webp"], limit: "8mb" }), wrap(async (req, res) => {
  const album = String(req.query.album || "");
  if (!ALBUMS.includes(album)) return res.status(400).json({ error: "Unknown album." });
  if (!Buffer.isBuffer(req.body) || req.body.length < 100) return res.status(400).json({ error: "Send a JPEG, PNG or WebP image." });
  const id = crypto.randomBytes(12).toString("base64url");
  const caption = clean(req.query.caption, 140);
  await db.query("INSERT INTO photos (id, album, user_id, caption, mime, data) VALUES ($1,$2,$3,$4,$5,$6)", [id, album, req.user.id, caption, req.headers["content-type"], req.body]);
  const photo = { id, album, caption, at: new Date().toISOString(), user: req.user.name, userId: req.user.id };
  if (album !== "chat") broadcast("photo", photo);
  res.json(photo);
}));

app.delete("/api/photos/:id", wrap(auth), wrap(async (req, res) => {
  const r = await db.query("DELETE FROM photos WHERE id = $1 AND (user_id = $2 OR $3) RETURNING id", [req.params.id, req.user.id, req.user.is_host]);
  if (!r.rows[0]) return res.status(404).json({ error: "Photo not found, or it isn't yours." });
  broadcast("photo-deleted", { id: r.rows[0].id });
  res.json({ ok: true });
}));

app.get("/api/stream", wrap(auth), (req, res) => {
  res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", "Connection": "keep-alive", "X-Accel-Buffering": "no" });
  res.flushHeaders();
  res.write("retry: 5000\n\n");
  streams.add(res);
  req.on("close", () => streams.delete(res));
});

app.get("/api/push/key", (req, res) => res.json({ key: VAPID && VAPID.publicKey }));

app.post("/api/push/subscribe", wrap(auth), express.json({ limit: "4kb" }), wrap(async (req, res) => {
  const s = req.body || {};
  if (!s.endpoint || !/^https:\/\//.test(s.endpoint) || !s.keys || !s.keys.p256dh || !s.keys.auth) return res.status(400).json({ error: "Invalid push subscription." });
  await db.query(`INSERT INTO push_subs (endpoint, user_id, p256dh, auth) VALUES ($1,$2,$3,$4)
                  ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth`,
    [s.endpoint, req.user.id, s.keys.p256dh, s.keys.auth]);
  res.json({ ok: true });
}));

app.post("/api/push/unsubscribe", wrap(auth), express.json({ limit: "4kb" }), wrap(async (req, res) => {
  await db.query("DELETE FROM push_subs WHERE endpoint = $1 AND user_id = $2", [String(req.body.endpoint || ""), req.user.id]);
  res.json({ ok: true });
}));

app.post("/api/push/test", limit(5, 60000), wrap(auth), wrap(async (req, res) => {
  await pushTo([req.user.id], { title: "Notifications are on", body: "You'll hear about new messages and announcements here.", url: "#chat", tag: "test" });
  res.json({ ok: true });
}));

app.use((err, req, res, next) => {
  if (err.type === "entity.too.large") return res.status(413).json({ error: "That file is too large." });
  console.error(err);
  res.status(500).json({ error: "Something went wrong on the server. Try again in a moment." });
});

/* ------------------------------------------------------------------ start */
async function waitForDb(tries = 10) {
  for (let i = 1; ; i++) {
    try { await db.query("SELECT 1"); return; }
    catch (e) {
      if (i >= tries) throw e;
      console.warn(`database not reachable yet (${e.code || e.message}), retry ${i}/${tries - 1} in 3 s`);
      await new Promise(r => setTimeout(r, 3000));
    }
  }
}

(async () => {
  await waitForDb();
  await migrate();
  VAPID = await vapidKeys();
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || APP_URL, VAPID.publicKey, VAPID.privateKey);
  app.listen(PORT, () => console.log(`fihp-server listening on :${PORT}, allowing ${ALLOWED_ORIGINS.join(", ")}`));
})().catch(e => { console.error("startup failed", e); process.exit(1); });
