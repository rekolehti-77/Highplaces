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

## Making it real (next steps)

1. **Shared backend** for chat, polls and photos: Supabase or Firebase (auth by magic link, Postgres/Firestore
   for messages and votes, storage bucket for photos). Both have free tiers that easily fit 12 people.
2. **Push notifications** via Web Push so new messages ping people's phones (works on Android and on iOS 16.4+
   once the app is added to the home screen).
3. **Invite-only access**: a single invite link plus a name picker is probably enough for a friends' trip.
4. Car-pool board, cost split, and a live weather/conditions card for summit week.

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
