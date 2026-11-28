# Friends in High Places

A click-through mock-up of the trip app for a 50th-birthday ascent of the Breithorn (4,164 m) from
Breuil-Cervinia / Valtournenche in June 2027, followed by a night out in Milan.

It is a mobile-first **installable web app (PWA)**, so friends who don't use WhatsApp can add it to their
home screen on iPhone or Android and follow everything in one place.

## What's in the demo

| Tab | Contents |
| --- | --- |
| **Basecamp** | Countdown, pinned notices (date poll, guide question), the plan at a glance, who's coming, install instructions |
| **Plan** | Day-by-day itinerary (switch between 9–13 and 16–20 June), the shortlisted cabin (Chalet Le Du Coq Rouge, Valtournenche), getting there, acclimatisation ideas for Wed/Thu, planning timeline |
| **Climb** | Breithorn West key facts, route elevation profile, the lift chain to Testa Grigia, summit-day schedule with turnaround time, go/no-go rules, rope teams, fitness self-check |
| **Prep** | 27-week training plan with "you are here", tickable gear list (saved on the phone, "rent" tags for kit available in Cervinia), insurance and paperwork |
| **Talk** | Chat channels (General, Flights & cars, Gear swap, Training log, Milan), polls (which week, guide or not, Milan night), photo albums with upload |

All names, votes, messages and photos are **example data**. Votes, gear ticks and your own messages are
kept in the browser's local storage only; nothing is shared between people yet.

## Run it

It's a static site with no build step: `index.html`, `manifest.webmanifest`, `sw.js`, `icons/`.

```bash
python3 -m http.server 8000
```

Then open <http://localhost:8000>.

## Put it online with GitHub Pages

1. On GitHub, open the repo → **Settings** → **Pages**.
2. Under *Build and deployment*, set **Source** to **GitHub Actions**.
3. Every push then runs `.github/workflows/pages.yml`, which publishes the site to
   **https://rekolehti-77.github.io/Highplaces/** in about a minute.
   (To redeploy by hand: Actions tab → *Deploy to GitHub Pages* → *Run workflow*.)
4. Open it on your phone and use *Add to Home Screen*.

The repository is public, so the site is public too: anyone with the link can read it.

## Live mode: shared chat, polls, photos and notifications

The app runs in **demo mode** (example data, nothing shared) while `config.js` has an empty `api`.
Point it at the server in [`server/`](server/) and it switches to **live mode**:

- invite-only: friends open `https://rekolehti-77.github.io/Highplaces/?join=<INVITE_CODE>` and pick a name
- shared chat with five channels, photos in chat, live updates without reloading
- shared polls (week, guide, Milan night) and photo albums (Training, The trip)
- everyone can post their arrival time on Basecamp
- push notifications (Android, and iPhone once the app is on the Home Screen), mutable per channel
- the host can send **announcements** that reach everyone, even people who muted the channel

### Deploy the server on Railway (about 5 minutes)

1. **New Project → Deploy from GitHub repo →** `rekolehti-77/Highplaces`.
2. In the new service, open **Settings**:
   - **Source → Root Directory:** `/server`
   - **Source → Branch:** `claude/eager-meitner-s89c0r`
   - **Watch Paths:** `/server/**` (so page-only changes don't redeploy the server)
3. In the project, **+ Create → Database → PostgreSQL**.
4. In the service, open **Variables** and add:

   | Variable | Value |
   | --- | --- |
   | `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` (Railway fills it in from the database) |
   | `INVITE_CODE` | a code your friends will use, e.g. `breithorn-2027` |
   | `HOST_CODE` | a different, private code only you use; joining with it makes you host |

5. **Settings → Networking → Generate Domain.** You get an address like `https://fihp-server-production.up.railway.app`.
6. Put that address in `config.js` (`api: "https://…"`), push, and the site switches to live mode.
7. Join yourself first with `?join=<HOST_CODE>` and your name, then share the `?join=<INVITE_CODE>` link.

The server creates its own tables and its notification signing keys (VAPID) in the database on first start,
so there are no keys to generate or paste. Health check: `GET /healthz`.

Optional variables: `APP_URL` (default `https://rekolehti-77.github.io/Highplaces/`),
`ALLOWED_ORIGINS` (comma-separated, default is the APP_URL origin).

### Run everything locally

```bash
cd server && npm install
```

```bash
DATABASE_URL=postgres://user:pass@localhost:5432/fihp INVITE_CODE=test HOST_CODE=host ALLOWED_ORIGINS=http://localhost:8000 npm start
```

Then set `api: "http://localhost:8080"` in `config.js` and serve the site with `python3 -m http.server 8000`.

### Ideas for later

Car-pool board, cost split, reactions in chat, a live weather/conditions card for summit week.

## Photo credits

Photos are from Wikimedia Commons, resized for the web. Full list with links in
[`images/credits.json`](images/credits.json) and on the app's Basecamp tab:
Ka23 13, Jeffrey Pang, Victoria Lunyak, Rufus46, qwesy qwesy, Tiia Monto, Guillaume Baviere, Zairon
(CC BY 2.0 / 3.0, CC BY-SA 3.0 / 4.0, CC0).

## Sources used for the content

- Chalet Le Du Coq Rouge listing (capacity, check-in/out): Expedia, Vrbo
- Breithorn normal route from Testa Grigia: SummitPost, UKClimbing, zermatt.swiss, Explore-Share (guided ascent, lift ticket ~€50)
- Cervinia summer lift season (opens early May): lovevda.it, cervinia.it
- Lago Blu, Gouffre des Busserailles, via ferrata, Rifugio Barmasse: lovevda.it, komoot

Times, distances and the route profile are approximate and should be checked with the guides and lift company.
