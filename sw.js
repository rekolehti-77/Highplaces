// Offline shell + push notifications for Friends in High Places.
const CACHE = "fihp-v10";
const SHELL = ["./", "./index.html", "./config.js", "./manifest.webmanifest", "./icons/icon.svg", "./icons/icon-192.png", "./icons/icon-512.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return; // API calls, live updates and fonts go straight to the network

  // Pages and config: network first so updates show up straight away, cache when offline.
  if (req.mode === "navigate" || url.pathname.endsWith("/config.js")) {
    e.respondWith(
      fetch(req).then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req.mode === "navigate" ? "./index.html" : req, copy)); }
        return res;
      }).catch(() => caches.match(req.mode === "navigate" ? "./index.html" : req, { ignoreSearch: true }))
    );
    return;
  }

  // Images, icons: cache first, refresh in the background.
  e.respondWith(
    caches.match(req).then((hit) => {
      const net = fetch(req).then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
        return res;
      }).catch(() => hit);
      return hit || net;
    })
  );
});

/* ---------- push notifications ---------- */
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data && e.data.text() }; }
  const title = d.title || "Friends in High Places";
  e.waitUntil((async () => {
    await self.registration.showNotification(title, {
      body: d.body || "",
      icon: "icons/icon-192.png",
      badge: "icons/icon-192.png",
      tag: d.tag || "fihp",
      renotify: true,
      data: { url: d.url || "#chat", channel: d.channel || "" }
    });
    // unread dot on the app icon where the phone supports it
    if (self.navigator && "setAppBadge" in self.navigator) {
      const open = await self.registration.getNotifications();
      self.navigator.setAppBadge(open.length).catch(() => {});
    }
  })());
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const { url, channel } = e.notification.data || {};
  const scope = self.registration.scope;
  const target = new URL((channel ? `?ch=${encodeURIComponent(channel)}` : "") + (url || "#chat"), scope).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const win = wins.find((w) => w.url.startsWith(scope));
    if (win) { await win.focus(); win.postMessage({ type: "open", channel }); return; }
    await self.clients.openWindow(target);
  })());
});
