# Track My Travel (was WanderQuest)

**Renamed and redesigned Dec 26 2026** (owner's choices: name "Track My Travel", logo "Window seat", palette "Lagoon", type
"Signpost"). Where notes further down disagree with this section, this section wins. The repo, the site address, storage keys
(`wanderquest.*`), the photo database and the Supabase project keep the old name on purpose: renaming them would lose people's data.

- **Look:** Lagoon = main `#0B4F55`, raspberry `#D12358` (accent), pink `#FF9DB5`, pale tint `#D9F1EE`, ink `#08282C`. Headings
  Overpass 800 (`--head`), everything you read Atkinson Hyperlegible 400/700 (`--font`). Tagline: "See where you've been. Choose
  where's next." The logo (`LOGO` in app.js, also inline in index.html) is an airplane window with sun and hill; `.logo-*` classes
  color it. App icons are the white version on the main color. US spelling ("color").
- **Light and dark:** Settings → Appearance: Light, Dark, Match phone (default). `localStorage["wanderquest.theme"]` = `light` | `dark`,
  missing = match the phone; this device only, not synced. `<html data-theme>` is set by a small script in index.html before the
  first paint and by `applyTheme()`. **Every color in styles.css must be a token** (`--paper`, `--card`, `--ink`, `--slate`,
  `--brand`/`--on-brand`, `--accent`, `--line`, `--field`, ... both sets at the top of the file), except text over photos. City and
  stamp colors are mixed with `--acc-mix` so they stay readable in the dark. Canvas maps read the tokens with `cssVar()` and redraw
  through `onTheme`. Saved images and PDFs are always the light design. Check any change in both.
- **Calmer screens** (owner: "where the app is overwhelming, make it cleaner"): one idea per view, the rest behind a tab or a fold.
  `viewTabs()`/`bindTabs()` = two views of one page (`.pseg`); `<details class="fold">` = now-and-then things.
  - Passport: banner has name, city, one line of numbers, Add photos, Share at the top right. The city progress bar is only on My
    city. At most one prompt card (monthly recap, else phone card, else arrival stamps). Then tabs **Stamps** (countries and
    stamps, places visited) and **Journal** (favorites, collage with filters, recap card).
  - Trips: tabs **My plans** (semester, trips with friends, wishlist, saved places) and **Getting there** (postcards, dates, booking
    links; "Which city is cheapest?" folded). Any `#/travel/<city>` opens Getting there. A shared trip's page belongs to Trips.
  - My city / city pages: Good to know is a plain list (`.gk-list`), not a sideways rail; city actions are three equal tiles.
  - Explore: map key and tips folded. Recap: day-by-day list folded when longer than 4 days. Weekends: dates folded once set.
  - Settings is grouped: Appearance, You and your friends, Account, Backup and credits.

A travel journal web app for students studying abroad in Europe and North Africa, and for older adults
who want to document and collage their trips. Users plan landmarks, mark them visited ("I'm here") when they
get there, collect city stamps, keep a photo journal, and find trains, buses and flights.

Live site: https://wanderquest-app.github.io/ (moved Dec 22, 2026 from zalstrin-cell.github.io/wanderquest,
so the link carries no personal name; that old address no longer works)
Repo: https://github.com/wanderquest-app/wanderquest-app.github.io (public; owned by the free GitHub
organization `wanderquest-app`, whose owner is zalstrin-cell; GitHub Pages from `main`, root). The repo name
must stay `wanderquest-app.github.io`, which is what serves it at the root address.

## How it's built

Plain HTML, CSS and JavaScript. No framework, no build step, no backend.

- `index.html` – shell: tab bar (Passport, My city, Explore, Friends, Trips (route `#/travel`, tab key `travel`); a side menu from 1024px wide, with the logo), bottom sheet, toast
- `app.js` – everything else: hash router, views, sheets, visits, journal, photo locations, trips, backup
- `catalog.js` – trip catalog maker, loaded only when used: draws pages on a canvas and writes the PDF
  (one JPEG per page, so every script prints) and the photo ZIP by hand; no libraries
- `data.js` – `window.WQ_DATA`: 43 countries (all of the EU, the UK, the rest of Europe except Ukraine,
  Russia, Belarus and the microstates, plus Morocco, Tunisia and Egypt), 80 cities, 646 places
  (coords, photo, `type`: sight / nightlife / sports / food).
  Each city also has `code`, `accent`, `tz`, `lang`, `phrases`, `money`, `plugs`, `sos`, and `sosNote` where
  112 isn't the one number for everything (e.g. Serbia, Bosnia, Morocco, Egypt; shown on the emergency card).
  Each country's capital is listed first in its `cities`.
- `tools/check-data.js` + `tools/major-cities.json` – data check (see Shipping a change)
- `styles.css` – all styling; design tokens at the top of the file
- `sw.js` – service worker for offline use
- `vendor/supabase.js` – Supabase client library; `vendor/leaflet/` – map library (Explore); `supabase/setup.sql` – database setup
- `manifest.json`, `icons/` – install to home screen

Routes: `#/welcome` (onboarding; `#/welcome/edit` to edit), `#/login`, `#/home`, `#/explore`,
`#/city/<id>`, `#/travel[/<toCityId>]`, `#/journal` (Passport; `#/passport` works too), `#/catalog[/<tripKey>]`, `#/recap[/since|month|lastmonth|c<YYYYMMDD>-<YYYYMMDD>]`,
`#/friends[/add/<username>]`, `#/friend/<userId|me>`, `#/trip/<id>`, `#/weekends`.
`#/plan` redirects to Home. **The app opens on the Passport** (no hash, after setup, after log in);
the old Home is the "My city" tab (`#/home`).

**Reorganisation (Dec 24 2026, owner approved: "one job per tab")**: Passport = memories only (banner, favourites,
stamps, places visited, recap card, journal; no Next up, wishlist or saved places there any more; one "Add photos" on the
banner, the journal header only has "Note"). My city = today where you are (Next up lives only here). Explore = discover.
**Trips** (was Travel, `viewTravel()`) = everything ahead: Your weekends card → Trips with friends (`tripsSectionHTML()`,
incl. "You both want to go"; a "Plan trips with friends" card when logged out) → Your wishlist → Saved places / Start your
list → "Getting there" (the postcards, dates, cheapest list, booking tiles, more trips). Friends = people + privacy only.
City pages: Good to know sits right under the tools (before the places), then "Places in X"; on phones the places are a
two-column grid of compact tiles (type tag hidden, 44px buttons). `redrawListPage()` redraws Passport / My city / Trips in
place after saving or hearting.

Layout (Dec 2026 overhaul, photo-first, few buttons): full-bleed photo heroes and sideways
photo "rails" that scroll across the screen.
- Home: hero (city photo, "Hi name", city, dates or "Studying abroad", progress bar "N of M
  places visited"; initials button opens the Settings sheet) → Next up (first saved place in your
  city not yet visited, with "I'm here" + Directions; hidden when none) → Your wishlist (rail of hearted cities, same tall city cards as Where next,
  "Plan a trip" link to Travel; hidden when empty) → Saved places: one rail of compact city cards (city's best-known photo on top = its first
  sight with a photo, then up to 4 saved places as rows, "N more · See all"), home city first → Where next rail: **countries**, closest
  first by their nearest city (photo of that city, "303 km · 5 cities, from Valencia"; countries you've
  visited go to the end); tapping one opens the country sheet with its
  cities sorted by distance and "N km away", to pick the city, with "Good to know" (see City) before it. Hearting or un-hearting a city on Home redraws it so the city
  moves between the two rows. Home has no journey/stamps section; that lives only in Passport.
- Explore: search box with type-ahead suggestions (countries, cities and places; prefix and
  word-start matches, mid-word only from 3 letters; accents ignored; arrow keys + Enter work;
  a city opens its page, a place opens its sheet, a country opens its sheet) → region chips
  (Everywhere, British Isles, Western, Southern, Central, Nordic & Baltic, Balkans & Turkey, North
  Africa; `REGIONS` in app.js; every country must be in one; **the first time Explore opens it selects the home
  city's region** (map + list), `exploreRegionSet`, and scrolls that chip into view; "Everywhere" is one tap away) → interactive map (Leaflet 1.9.4 in `vendor/leaflet/`, loaded only on Explore). **No map tiles** (Dec 2026):
  the whole map is drawn on a canvas from `countries.geo.json` (Natural Earth 1:50m via world-atlas,
  public domain, ~196 KB, ~63 KB gzipped): **the whole world** (Dec 2026, so new regions need no map work):
  our 43 countries (`id`, white, tappable, stamp green when visited) plus every other country (`name`,
  grey, not tappable); Antarctica left out; simplified together so shared borders match (18% near Europe,
  6% elsewhere); rings crossing the 180° line (Russia's far east, Fiji) were unwrapped to +360° so no lines
  run across the map; Northern Cyprus is drawn as part of Cyprus. Built by `/tmp/geo/build3.js` + mapshaper
  (`-simplify variable percentage='near ? 0.18 : 0.06' keep-shapes -clean`, `-points inner` for labels). Each feature has a
  label point (`lx`, `ly`, from mapshaper `-points inner`) and the zoom its English name appears at
  (`lz`, by size); sea names are fixed in app.js. So every name is English, there's one clean set of
  borders, and nothing downloads while moving. The same file draws the catalog's map. Gestures: our own
  wheel handler (Leaflet's `scrollWheelZoom` is off): trackpad pinch (ctrl + wheel, or Safari
  `gesture*` events) zooms smoothly around the pointer (`zoomSnap: 0`), a two-finger swipe pans, a
  mouse-wheel notch zooms half a step; touch: one finger pans, pinch zooms; inertia on; zoom 1.5–10,
  `maxBounds` is the whole world (lat −62…84); ocean names show when zoomed out. Under + / − are "Show where I am" (blue dot, flies there) and "Make the map
  bigger" (toggles `.xmap-wrap.is-big`). Home is a house pin, never grouped; the pin card shows "N km
  from home". Visited countries are shaded stamp green; tapping a country opens its sheet. A counter
  on the map shows "N of 43 countries · N cities visited". Every city is a pin in its accent
  colour (home city bigger, red ring = on your list); a visited city is a bigger stamp-green pin
  with a white check and its name always shown. Pins that would overlap are grouped into a
  numbered bubble (green border + "✓n" badge if it holds visited cities) that zooms in when
  tapped; other names show from zoom 6. Tapping a pin shows
  a photo preview card with "Open X" and a heart. A region chip only flies the map there; **all countries
  stay listed below, grouped by region in `REGIONS` order** (owner, Dec 24 2026: don't filter the list by chip). Below the map: one rail of country photo cards per region (green
  "Visited" badge and ring when visited; a country with a hearted city gets a red heart badge and moves to
  the front of its region, `wishCo()`, re-sorted live after hearting); tapping a country opens a sheet with a big tick-off
  button ("I've been to X"; stored in `state.visitedCountries`, no stamps) and its
  cities (photo, visited check, places, heart). A country also counts as visited when you've
  visited one of its cities (`visitedCountries()` in app.js); then the sheet says so instead of
  showing the button. Passport's country list uses the same set.
- City: hero with back + heart (back returns to the page you came from, at the same scroll spot: `prevRoute`,
  `scrollMem`, `history.back()`; Explore only when you opened the city directly), one line of facts, "Getting to X" button, filter tabs (All / Sights / Nightlife /
  Sports / Food & markets, only types the city has), places as big photo cards with a bookmark
  button (= saved places, `plan`). Tap a card for the sheet
  ("I'm here", Save place, Directions). Under the hero (not for the home city): "I've been to X"
  (`state.visitedCities`, a hand tick like countries: counts the city and its country as visited, no
  stamp; shown as "Visited" instead when you've logged places/photos there). The country sheet
  has the same tick per city (round check button). After the places: "Good to know" rail (`goodToKnow()`),
  in this order: the transit card for students where we have one (`TRANSIT`), one phrases card ("Say it in X", tap →
  sheet with the city's `phrases`), money (tap → sheet), emergency number last (tap to call). No plugs card and **no
  local time card** (owner: pointless, removed Dec 24 2026).
- **Home country and money** (Dec 2026): setup step 1 asks "Home country" (`profile.from`, ISO code;
  required; preselected from the phone's language). `HOME_CUR` (all countries → currency, made with
  Python babel) gives the home currency; `CO_CUR` gives each app country's currency (default EUR). The
  money card shows "1 USD = 0.86 EUR"; its sheet has both directions, a converter, the rate's date and
  the required credit link. Rates are real, from open.er-api.com (free, no key, daily), cached in
  `localStorage["wanderquest.rates"]` for 12 h. Old profiles without `from` see "Add your home country".
- **"Visited"** (Dec 2026, replaced "I'm here"): places work like the city/country ticks. One tap (the
  green "Visited" button in the place sheet, the round check next to the bookmark on every place card,
  or "Visited" on Next up) saves the visit at once (`markVisited()` → `recordVisit()`), counts it toward
  the city and its stamp, and shows the visit sheet: stamp, the city's progress bar (`cityBar()`), "Add to
  this visit" Photos / Video / Note, and "Verify with my location". If the site already has location
  permission the visit is verified quietly when within 300 m (`verifyVisit()`); otherwise the button does
  it. Tapping "Visited" again asks to remove the visit (`confirmUnvisit()`; photos/notes stay in the
  journal, detached from the place). After visiting, the place sheet keeps its photos/notes and the add
  buttons. `startCheckin()`/`checkinResult()` are no longer reachable from the UI.
- **City progress** (`cityProgress(c)` = places in the city you've visited, `visitedPlaces()`): one count
  everywhere (city hero, My city, country sheet, map preview, visit sheet). Shown as a bar (`cityBar()`) in
  the visit sheet, country sheet rows and map preview; as a ring around each Passport stamp in the
  country's colour with "2/9 places"; and as a stamp-green ring around the city's map pin.
- Passport (the opening page, Dec 2026): banner whose background **fades through six cities** (Dec 23 2026, owner's
  pick: Budapest, Barcelona, Paris, London, Rome, Cairo; **the user's home city always comes first**, then the rest
  without repeating it (`coverCities()`: 6 slides, or 7 when home isn't one of the six); `.pcover-slide` CSS crossfade,
  ~6 s each, 36 s loop (`pcoverFade`) or 42 s for seven (`pcoverFade7`), still with reduced motion) so it doesn't look like My city's home photo; over it **the user's name as the
  big title** (`.pcover-name`, the page's h1; Dec 23 2026, owner's ask), then "🇪🇸 Barcelona, Spain · Studying abroad",
  the "N of M places in X visited" bar (the top corner just says "Passport" now, so the name isn't shown twice) over a dark gradient, the
  initials in a round button (opens Settings; its colour is the user's choice in Settings, `profile.color`,
  from `ME_COLORS`, also used on My city), stats (stamps, countries, places), "Share my
  passport" → Next up → **Favorites**: photos
  you've hearted drift slowly across the screen (CSS belt animation, pauses on hover/focus; with
  reduced motion it's a still, swipeable row); fewer than 4 favorites are topped up with your latest
  photos; none at all → an "Add photos" card → the arrival-stamps card ("Unlock stamps when you
  arrive", until location is allowed) → **Countries and stamps** as **country stacks** (chosen by the owner Dec 22 2026, after a stamp book and a
  scattered passport page were rejected): a grid of piles, one per country in its colour, newest country first;
  the newest stamp sits on top with up to two more peeking out behind it; flag, name, "2 of 6 cities". Tapping a
  pile (`openStack()`) fans its stamps out in a sheet (each links to its city, with "N/M places") plus "See all
  of X" (country sheet). A country ticked without any city stamp shows a dashed "Add a city" pile → country sheet.
  → **Places visited** (`placesVisitedHTML()`): a mosaic of the user's OWN photos from their visits only (one photo
  per place first, then more photos from those places; one big tile + four small, "+N See all" past five; full
  width on desktop; no stock place photos), or an "Add your photos from these places"
  card when there are none; under it "See all N places" (sheet listing every place by city,
  `openPlacesVisited()`; no checkmarks on Places visited, the owner asked, Dec 22 2026) and "Make a catalog" (→ `#/catalog`, shown once there's a photo) →
  Your wishlist → Saved places (or Start your list) → account reminder (Where next and Good to know were removed
  from the Passport on Dec 23 2026 because My city already has them; keep them only on My city) (only when
  not logged in; `startCloud()` removes it once a saved login is found, since the page is drawn before that) →
  Your recap card → Journal collage ("Photos" adds many, "Note"; only entries with a photo, video or note,
  photos first, newest first; empty visit entries are left out and still show under Places visited).
- **My city stays its own tab** (`viewHome()`, `#/home`); don't remove or merge it. **It follows the
  city you're in** (Dec 2026): `currentCity()` from `localStorage["wanderquest.here"]` (this device only,
  not synced: `{ cityId, how: "gps" | "chosen" | "away", ts }`, valid 3 days). `notePosition()` sets it from
  the phone's location (also during `checkArrival()`); `followLocation()` checks on opening once location
  is allowed (else a "Let this page follow you" card). In another city the banner says "You're in X ·
  N km from <home>"; elsewhere / no location → home ("You're not in a WanderQuest city, so this is
  home"). The "Change" pill (a select over it) picks a city by hand or "Follow my location"; a chosen
  city stays until the phone shows you somewhere else. Sections: Next up (saved, unvisited, in that
  city) → Near you (the city's places by distance from you, "650 m away"; "Places in X" without a fresh
  position) → "Getting back to <home>" (away only; opens Travel from there) → Good to know (with local
  time when away) → Where next (from that city). Wishlist/saved places live on the Passport.
  `homeSections(city)` is shared with the Passport (which always uses the home city). The "Welcome to
  X!" arrival sheet's "Explore X" opens My city.
- **Country colours** (Dec 2026): each country has `color` in `data.js` and every city in it uses it as its
  `accent` (pins, cards, stamps, Places-visited rings). Neighbours (shared border or short sea hop) always use
  a different colour family: blue, red, fuchsia, purple, teal (2–3 shades each; no greens, since stamp green
  means visited; no browns/oranges/mustard). A new country needs a `color` that differs from its neighbours.
  Stamps: the city name sits on an arc at r=42.5 (between the two rings) so the outer band never covers it.
- **Photos, video, note after a visit** (Dec 2026): the visit sheet and a visited place's sheet show three big
  buttons (`addMediaButtons()`/`bindAddMedia()`): Photos (many; saved to that place, `savePlacePhotos()`), Video
  (`saveVideoMemory()`: kept on this phone only in IndexedDB as `v_…`, max 300 MB, not synced to the account,
  included in backup files; a still frame is the memory's `photoId` so tiles/favourites/catalogs work; memory
  has `videoId`, its sheet plays it) and Note (memory editor). The visit's empty journal entry is filled by the
  first photo/video/note (`visitMemory()`, `mergeIntoVisit()`), keeping "verified". A visited place's sheet also
  shows its photos/videos/notes.
- **Add photos in bulk** (Dec 22 2026; replaced an on-phone AI "photo finder" the owner tried the same day and
  rejected as not working well: don't bring back AI place recognition): `openAddPhotos()` opens from the Passport
  banner's **Add photos** button, the Journal's Photos button and the Places visited card. Choose many at once (up to
  200) or drop them on a computer. `reviewPhotos()` places what it can (photo location, visit time, "just now"),
  then shows the photos **grouped by day** as a grid: each day has one "Set the place for these N…" picker, and an
  "All photos without a place" picker sits on top when there's more than one day. Those set every photo in the
  group that doesn't have its own place (photos placed by their location or a visit keep theirs; a pin badge marks
  them). Tap a photo to change just that one. Every picker is the searchable list and holds every place in every
  city (cities from the batch and home first). Saving runs three at a time with "Saving N of M…".
- **Your semester card** (Dec 24 2026, roadmap item 2, "make the semester the centre"; `semesterCardHTML()`,
  `bindSemester()`): leads both the Passport (right under the banner) and Trips (replaced the weekends card). No dates →
  two date boxes in the card (`state.term`). During the term: "Week 17 of 22" (travellers: "Day 3 of 10"), a progress
  bar, days left, weekends left / planned / free, and the next weekend (status, or nearby ideas when free) which opens
  the weekend sheet to plan it there. Before the term: "Starts in N days". After it: "Finished N days ago" → the recap
  for the term dates. Trips with friends count as planned (the Passport loads them once when logged in). The recap's
  "since you arrived" also counts the term start. `wkLabel()` reads "Sat 26 – Sun 27 Dec".
- **On your phone: install + alerts** (Dec 24 2026, roadmap item 3). **Alerts must stay minimal** (owner): only four kinds,
  a friend request, being added to a trip, a trip's dates changing (changes within 5 min become one alert), and "Your
  <Month> recap is ready" (1st–3rd, only with activity last month). At most 2 a day per person, none 9pm–9am in the
  phone's time zone (held till morning), unsent ones dropped after 3 days, off until the person turns them on. Don't add
  kinds (no "accepted", no trip places, no nudges) without the owner. The database decides all of this
  (`supabase/push.sql`: `push_subs` (one row per phone, read own only; written via `push_subscribe()` /
  `push_unsubscribe()`, endpoints limited to real push services), `private.push_outbox` filled by triggers on
  friendships / trip_members / trips, `push_claim()` for the sender, `private.push_keys`). The sender is the edge function
  `push-send` (`supabase/functions/push-send/index.ts`, deployed from the dashboard editor, "Verify JWT" off), run every
  5 minutes by pg_cron (`supabase/push_cron.sql`, job `wanderquest-push`); it made its own VAPID keys on first run and
  keeps them in the database, so no secret is typed anywhere. App: one card on the Passport at most (`phoneCardHTML()`):
  "Turn on alerts?" (logged in, on the home screen or Android) else "Put WanderQuest on your home screen" on phones
  (Chrome's install prompt when offered, else steps; "Got it" hides it, it comes back once after 7 days;
  `localStorage["wanderquest.phone"]`). Settings → Alerts (`openAlerts()`: Friends and trips / Monthly recap; iPhone
  needs the home screen first; needs an account) and Add to home screen. Log out / delete account forget the phone
  (`alertsForget()`). sw.js shows the alert and opens its page (`#/...` only). Tests: `tools/rls/rls_test3.py` (50),
  `tools/e2e/test_push.py` (sender + real encryption with a pretend push service in /tmp/push).
- **Photo-first journal** (Dec 24 2026, owner's pick after the reorganisation): "Add photos" now builds the journal
  for you. After reading the photos, ones without a location are placed where the other photos **from that same day**
  were (`located: "day"`, shown with a dashed outline and "?" in the grid). If every photo has a place, a one-screen
  summary appears ("N photos ready", the days with their places and thumbnails, "New on your passport: …") with one
  button, **Add to my journal**, plus "Check the places first" (the full grid). Only photos that can't be placed open the
  grid straight away. After saving, an "N photos added" sheet lists the days and new cities. **The Passport journal is
  the photo collage** (owner, Dec 24 2026: the day-by-day list made too much scrolling, removed; don't bring it back)
  with **Year / Month / Day filters** above it (`journalBodyHTML()`, `bindJournalBody()`, `jFilter`, kept for the visit
  only): each lists only periods that have entries, with counts; Day waits for a month; "N of M · Show everything"
  clears. Picking a day also shows that day's private note (`state.dayNotes["YYYY-MM-DD"]`, `openDayNote()`).
- **Add places** (Dec 2026): "Add places" on Saved places / Start your list, plus an "Add more places" card at
  the end of the saved rail (`data-addplaces` → `openPlaceAdder()`): full-screen search over every place
  (name, city or country), Save/Saved toggles, stays open, Passport redraws on Done.
- **Searchable lists** (Dec 2026): any `<select data-search="Title">` becomes a button that opens a
  full-screen list with a search box (`enhanceSelects()` via a MutationObserver, `openPicker()`, CSS
  `.lpick*`; the select stays underneath, so `.value` and "change" handlers work as before). Used for: home
  country, setup's country dropdown, My city "Change", Travel From/To, the memory editor's city, and each
  photo in "Add photos". The setup wishlist step has two search boxes: one over the places in your city, and one
  ("Search cities or countries") in Weekend trips over the city tiles; both filter in place. Add `data-search` to any new long list.
- **Sports places**: only internationally known venues are kept (Camp Nou, Bernabéu, San Siro, Wembley,
  Anfield, Croke Park, the Marakana…); club stadiums in smaller cities and small national stadiums were
  removed (Dec 2026). Don't add more unless they're famous.
- **No points and no tiers, ever** (the owner has said this firmly, Dec 22 2026): exploration, not
  point-chasing. No points, scores, levels or Bronze/Silver/Gold/Diamond ranks anywhere: not on screen, not in
  share text, not in the data (`points` was removed from places in `data.js`, and `normalize()` strips it from
  old saved visits). Progress is shown only as places visited, cities, countries and stamps.
- **Journal memory editor** (`openMemoryEditor()`, used by the Journal's "Note", first memory and Edit): one
  searchable **"Where was it?"** list (`placeOptions()`: every city as "Around X" plus every place in it; home,
  stamped and wishlist cities first; values `c:<city>` / `s:<place>`), so a photo links to a place, not just a
  city. Picking a place fills an empty title; saving a photo/note at a place you haven't logged logs that visit.
  "Place name" is only for places not in the app.
- Favorites: `memory.fav`; the heart button is in the photo's sheet ("Add to favorites").
- **Friends and sharing** (Dec 23 2026; owner's brief "Social Features"; owner chose: its own Friends tab, special
  stamps for firsts, visibility Only me / Friends only, apply DB after local tests). Tabs: Passport, My city, Explore,
  **Friends** (`#/friends`, `viewFriends()`), Travel. Needs an account. Database: `supabase/social.sql` (applied to the
  live project Dec 23 2026, additive only): `profiles` (username `^[a-z0-9_.]{3,20}$`, display name, colour,
  `findable`), `friendships` (pending → accepted; only the recipient accepts; either deletes), `blocks` (ends the
  friendship by trigger; hides search both ways), `shared` (one row per person per section `about` / `travel` /
  `milestones` / `photos`, visibility `me` | `friends`; a `me` row must be `{}`), private bucket `shared` (friends-only
  photo copies, 2 MB jpeg). Rules are enforced by RLS; helpers in schema `private`; `find_user(q)` = exact username only,
  never a list. Proved by `tools/rls` (63 checks) and `tools/e2e` (31 checks, the real app against PostgREST).
  - App: `state.sharing` (section → "friends"; missing = only me), `state.friendPhotos` (memory ids, max 12),
    `state.blockedNames` (for the blocked list). `publishShared()` (after every save, `scheduleShare()`) writes only
    sections set to Friends, uploads picked photos to `shared` before listing them and deletes unpicked ones after;
    `localStorage["wanderquest.share"]` remembers what was sent. `loadSocial()` reads your profile, requests and
    friends' shared rows. Privacy & sharing sheet (`openPrivacy()`, from the Friends tab and Settings): one Only me /
    Friends switch per section, "Choose photos" (`openFriendPhotoPicker()`), username, blocked list,
    "See what friends see" (`#/friend/me`). Friend page `#/friend/<id>`: stats, In common, "Ideas from X" (cities they've
    been to that you haven't), photos (signed URLs), wishlist, their spots, where they've been, Remove / Block.
    **Kept short** (owner, Dec 24 2026): photos sit behind one card ("12 photos", a small fanned stack) that opens a
    sheet with the grid (tap one → big, "All photos" back); "Where X has been" and "X wants to go" are one tile per
    country (`coTiles()`, "3 cities ›"), tapping opens a sheet of their cities there (with the places they visited)
    plus "About <country>"; In common shows countries only. No long city or photo lists on a friend's page.
    Invite link `#/friends/add/<username>` fills the search. Nothing is compared as a score: no rankings, ever.
  - **Special stamps were removed** (owner, Dec 24 2026: "I don't like it"). Don't bring back milestone/"firsts" badges.
    `publishShared()` once per device writes the old `milestones` section as only-me and empty, so nothing stays shared.
  - Shared sections now: about, travel, photos, **wishlist** (your hearted cities), **spots** (your own places).
- **Living abroad features** (Dec 24 2026, owner's picks; DB in `supabase/social2.sql`, applied live after
  `tools/rls/rls_test2.py` (34 checks); app tested by `tools/e2e/test_more.py`):
  - **Your weekends** (`#/weekends`, `viewWeekends()`; card on Travel): term dates (`state.term`; travellers use their
    trip dates) → every weekend left, each Free / planned city / busy / "With friends: <trip>". Free ones suggest the
    closest wishlist cities (≤1,500 km, by distance; no prices). Plans in `state.weekendPlans[saturday]`.
  - **Trips with friends** (`trips`, `trip_members`; `#/trip/<id>`, `viewTrip()`, `openTripCreator()`, `loadTrips()`):
    members see and edit dates and places; the maker adds themself, then members add their own friends (max 12);
    leave / remove (maker) / delete (maker). Friends tab: "Trips with friends" + "You both want to go" (from friends'
    shared wishlists). Trip mates who aren't friends see each other's name only.
  - **Offline cities** (City page): caches the city's photos in `wanderquest-offline` (kept across SW updates; sw.js
    `OFFLINE`), saved list in `localStorage["wanderquest.offline"]`.
  - **Day plan** (`openDayPlan()`, City page + My city "Plan a day" + a trip's places): up to 10 places, nearest-next
    order from where you are, crow-flies distances, Google Maps walking link with waypoints. `state.dayPlan`.
  - **Visited nudge** (`maybeNudge()`): while the app is open, within 150 m of an unvisited place, once per place per
    day ("You're near X" → Visited). Rechecks every 3 min only if location is already allowed.
  - **Your spots** on My city (`state.mySpots`, `openMySpot()`): name, kind, note, optional saved location.
  - **How to pay for a ride** (Dec 24 2026, roadmap item 4; owner: "only what's totally necessary, no information overload";
    the school covers the rest): `PAY` in app.js, one line per city (63 cities) saying whether you can tap a contactless bank
    card / phone (`tap`), only on some lines (`some`), must buy a ticket or card first (`ticket`), or ride free (`free`), with an
    official link. It is the Good to know "Getting around" card (`transitCardHTML()`); its sheet (`openTransit()`) shows the
    pay answer first, then the student pass from `TRANSIT` if the city has one. Cities we couldn't confirm get no card
    (Granada, Tirana, Mostar, Nicosia, Luxor, Podgorica, Kotor, Rabat, Marrakech, Fes, Skopje, Ohrid, Monaco, Ankara,
    Pristina, Novi Sad, Tunis). Youth railcards were left out on purpose. Re-check yearly; test `tools/e2e/test_pay.py`.
  - **Transit cards** (`TRANSIT` in app.js): Barcelona, Madrid, Paris, London, Rome, Berlin, Lisbon, Milan, Prague,
    Vienna, researched Dec 2026 from official pages (each links to it; prices dated). Re-check yearly.
  - **Friends in your city** on My city (friends who share their home city).
  - **Monthly recap reminder** on the Passport (days 1–10, last month had activity; dismissed via `state.recapSeen`).
  - **Semester book**: recap → "Make a book (PDF)" (the catalog maker over the recap's period).
  - **Delete my account** (Settings, logged in): type DELETE; removes files in `photos` and `shared`, then
    `delete_my_account()` deletes the user (the database cascades everything), then wipes the device.
- **Recap** (Dec 23 2026, `viewRecap()`, `#/recap/...`): made on the device from the journal each time (no copies
  stored). Periods: Since you arrived (default; "Your semester so far" / "Your trip so far"), This month, Last month,
  Pick dates. Shows places / cities / countries / photos, km between cities (as the crow flies, only from 50 km), a map
  (catalog.js `drawMap`), numbered city stops, photos and a day-by-day timeline (notes are
  counted, never printed). "Choose what's included" hides cities, places or photos (`state.recapHidden`:
  `c:` / `s:` / `m:` keys; the journal is untouched). "Save as image" = catalog.js `renderRecap()` (1080×1350 JPEG,
  share sheet on phones). Private: nothing leaves the phone unless you save or share the image. The Passport's
  "Your recap" card (`recapCardHTML()`) replaced its Trip catalogs rail; catalogs are reached from that card's
  "Trip catalogs" link and the recap page.
- **Layout by screen** (Dec 23 2026): phones keep the bottom tabs; from 760px the Friends page and recap use two
  columns; from 1024px the tabs become a left side menu (`--rail` 112px) and `--edge` centres content in what's left.
- **Stamps** (`stampedCities()`): a city's stamp unlocks by being there, shown by the phone's
  location: arriving in the city (`checkArrival()` runs on start-up and when the app comes back on
  screen, only once location is allowed; within `cityRadiusM()` = its farthest place + 2 km, 8–30 km;
  saved in `state.stamps[cityId] = { ts, how: "arrived" }`; shows a "Welcome to X!" stamp sheet), a
  verified "I'm here", or a photo whose stored location is in the city. A web app can't check in the
  background, so the stamp unlocks the next time the app is opened there.
  **Hand-added stamps** (Dec 2026, `allStamps()`): cities you mark yourself also get their stamp: a ticked
  "I've been to X" (`state.tickedAt[cityId]` keeps when), a place logged without location, or a photo/note
  there. These show the country instead of a date (aria "added by you"); proven ones show the date.
  `stampedCities()` stays proof-only (so arriving later still shows "Welcome to X!"). The Passport's
  stamps, chips and "places" stat (`visitedPlaces()`: every logged place) use these;.
- Photos are placed where they were taken (`readPhotoMeta()` reads EXIF GPS + time before the photo is
  shrunk, `locatePhoto()` matches it): within 300 m of a place → that place; within 40 km of a city →
  "Around <city>"; elsewhere → a name from OpenStreetMap (Photon reverse) or "Near <lat>, <lng>".
  No location in the photo → the "I'm here" visit within 3 h of when it was taken; taken in the last 15
  minutes → where the phone is now; otherwise the person picks. Browsers often strip GPS (iPhone keeps
  it only with Options → Location on in the picker; camera shots from a web page and Android's picker
  lose it), which is why the fallbacks exist. "Add photos from your trip" (`openAddPhotos()`) reviews
  every photo with a place picker before saving. A photo at a place you haven't logged logs it as
  visited (`fromPhoto: true`). Memories now may carry `lat`, `lng`, `located`
  (gps / time / now / you; a few test photos may say ai).
- Trip catalogs (`#/catalog`): trips are found from the journal (entries away from the home city with
  ≤2.5 days between them; home-city entries are "Life in <city>"; plus "Everything so far"). The page
  shows the trip grouped by city → place with the verified badge, and makes a PDF (cover, map with
  numbered route on the Natural Earth outlines, photo pages, stamps page) and a ZIP of the photos named
  "NN YYYY-MM-DD Place, City.jpg". On phones both go to the share sheet; otherwise they download.
- Settings sheet: edit setup, account (create/log in/change password/log out), backup.
  There is no separate Plan page; saving happens on photos.
- Travel ("postcards", Dec 2026; replaced the boarding pass): title + two city photos side by
  side (From left, To right) with name, station and a "Change" pill (a native select laid over
  it), a round swap button and the km between them on the seam. Plain `#/travel` is the
  suggested trip: from the home city to the closest city on the wishlist (`wishCities`), with a
  "Suggested trip" note (no wishlist: closest city overall). `#/travel/<city>` keeps the From you
  last chose. Routes between another country and Morocco, Tunisia, Egypt, Iceland, Malta or Cyprus drop
  the Omio and Trainline tiles (`NO_RAIL`): no train across the sea. The app has no prices, so "cheapest" is answered by linking out: "Which city on your
  list is cheapest?" lists wishlist cities from home (by km) with a "Check price" link each (Google
  Flights search) and a Skyscanner "Everywhere" link from the home airport
  (`/transport/flights-from/<iata>/`, cheapest destinations first). Then optional "Travel dates" in **one bar**: "Leaving" and "Coming back" side by side (owner's ask: not two
  bars; Dec 22 2026; `travelDate`/`travelBack`; both → Google Flights "on D through R" and Skyscanner
  `/D/R/?rtn=1`, checked to open as a round trip; a return date alone or before leaving shows a note; the date boxes drop Safari's
  own styling (`appearance: none`, `min-width: 0`) because iPhone Safari made them overlap; stacked under 340px), "Ways to get to X"
  tiles (one per booking site, labelled by mode: flights, trains and buses, trains, every way),
  the price-alert tip, and a "More trips from X" rail.
- No empty sections: Home with nothing saved shows "Start your list" (home city landmarks with
  bookmarks); no stamps (Passport) shows a "Your first stamp" photo card; empty journal shows a big
  "Add your first memory" button.
- Wide screens: `main` is full width on v2 pages; content lines up on `--edge` (centred 1200px
  column) while photos run edge to edge; landmarks become a grid.

First run: with no profile saved, every route goes to `#/welcome`. Someone new first sees an
intro screen (three tilted city photos, "Your time abroad, one stamp at a time", three points,
"Get started" / "I already have an account"), then a 4-step onboarding
(first name, optional last name, home country, an "I'm 13 or older" checkbox (`profile.over13`; no
birthday or age is asked or kept, Dec 22 2026: older profiles have `birthday`/`age` stripped by `normalize()`
and `forgetBirthday()` also clears them from the account's metadata and saved journal), and an optional "Save your passport to an account" box with
email + password; "Create account" or "Continue without an account" (account can be made later in
Settings; if Supabase can't be reached the error says so) → studying abroad or traveling → city: search box or country dropdown that then lists its cities, a one-city country picks it; trip dates for travelers → wishlist: places in your city + "Weekend trips from X", other
cities closest first with km; no term question) with a passport
card that fills in as you type. It ends on `#/home`.
The approved design is the Claude design canvas "WanderQuest onboarding".

Data lives on the device and, when logged in, in the user's Supabase account:
- `localStorage["wanderquest.v3"]` – `{ profile (incl. `over13`), wishCities, visitedCountries, todo, plan, visits, memories, travelFrom, savedAt }`, copied to the account when logged in.
  Wishlist places from onboarding go into `plan`.
- IndexedDB `wanderquest-photos` – photo blobs (downscaled to 1600px JPEG)
- "Save backup" / "Restore backup" on the Passport screen export/import a JSON file

## Rules we've settled on

- **Accounts use Supabase** (project `wanderquest`, ref `faznmophcukohjnxdwgn`, region
  Europe, free plan, org "WanderQuest"). The app uses only the *publishable* key (in
  `app.js`); never put the secret key in the app. `vendor/supabase.js` is supabase-js
  2.120.1, kept in the repo so it works offline. The database setup is in
  `supabase/setup.sql`: table `user_data(user_id, data jsonb, updated_at)` and private
  bucket `photos` (files at `<user id>/<photo id>.jpg`), both owner-only via RLS.
  - Step 1 of onboarding calls `signUp`; `#/login` logs in. Passwords never touch
    localStorage.
  - The whole `state` is one JSON row per user. The device copy is shown first, then
    synced: last writer wins by `state.savedAt`. Sync bookkeeping is in
    `localStorage["wanderquest.sync"]` (`uid`, `pushedAt`, `uploaded` photo ids).
  - Log out wipes the journal and photos from the device.
  - **Email confirmation is OFF and there is no "Forgot password"**, because Supabase's
    built-in email only sends to the org's own members. To turn these on, add a custom
    SMTP sender (e.g. Resend or Brevo) in Supabase → Auth → Emails, then add a reset flow.
  - Free projects pause after a week with no activity; restore from the dashboard.

- **Wording:** never say "check in" in the app. The button is "Visited" (Dec 2026, was "I'm here"); everywhere else say "visited".
- **Robust to old or edited data.** Counts (`totals()`) ignore visits/memories that point at
  places or cities the app no longer has; a profile whose city is gone is sent back to the city
  step of setup instead of crashing.
- **Nothing fake.** The old Antigravity version faked landmark recognition, weather and
  ticket prices. Don't reintroduce made-up data. Visits ("I'm here") are verified by real GPS
  (within 300 m, see `CHECKIN_RADIUS_M`); unverified visits are logged but not marked verified.
- **No in-app prices.** We decided against scraping booking sites or using paid price
  APIs. The Travel page links out to Google Flights, Skyscanner, Omio, Trainline and
  Rome2Rio with the route (and the date, where the site supports it) filled in.
- **Accessible for older users.** Base text is 18px, buttons at least 48–56px tall,
  high contrast, plain-language labels, `prefers-reduced-motion` respected.
- **Design:** clean and minimal; Lagoon colors and Signpost type, light and dark (see the top of this file). Pages sit on a
  tinted background with cards; the current tab has a filled pill. City colors (`accent` in `data.js`) are jewel tones;
  no browns, oranges or mustard. Stamps use the city's accent. Travel is two city "postcards";
  Passport has a dark cover.
- **Photos:** Unsplash first (free licence, no credit needed); where Unsplash has no real photo of the
  place, Wikimedia Commons (Dec 22 2026, 203 places): `image` is a 960px Commons thumbnail (or the original
  when smaller) and `credit: { by, lic, page }` is required (CC BY / BY-SA / CC0 / public domain / FAL only;
  never NC or ND). The credit sits behind a small "©" button on the place sheet's photo (`creditLine()`, a `<details>`; tap
  to show) and in Settings →
  Photo credits (`openCredits()`); `tools/commons-photos.txt` is the source list. City heroes prefer Unsplash
  photos (`cityPhoto()`). Every photo was checked by eye to show the right place (Commons file names and
  categories name the place). If you change one, look at it first. Five places still have no real photo
  anywhere (Wayne's Bar, Mercato Centrale Milano, Cantina Do Mori, Kotor Green Market, Kadife Sokak):
  `image: ""` shows a coloured tile with the type icon; never use a look-alike stock photo. Each city needs at least
  one sight with a photo (used for its hero). Place coordinates were checked against
  OpenStreetMap (Photon/Nominatim) because "I'm here" needs you within 300 m.

## Launch review (Dec 22, 2026)

Checked before sharing with friends: live database rules (the public key can't read or write any journal,
list photos or open photo links; bucket `photos` is private), every main flow on phone (390px) and desktop
(1366px), persistence after reload, catalogs, the service worker (network-first, so updates reach everyone).
Fixed: setup's wishlist step sent people back to the intro when they tapped a city (the app-wide click handler
now ignores taps inside `.onb`); the unvisited "Visited" button looked already done (now an outline with an
empty circle, solid green once visited); a new Passport showed two "add photos" boxes (Favorites hides until
there's a photo); the account reminder card has a visible "Create a free account ›"; the log-in page says
password reset by email isn't available yet. Second review (Dec 22 2026, same day): full walkthrough again on 390px and 1366px with no console errors;
fixed the catalog page's "Add more photos" button running off the right edge on desktop, the Passport banner's
progress bar squeezed beside wrapped text (now text, then a full bar), the Places visited mosaic being half width
on desktop and showing one photo per place, the "Visited" box for a visit without location looking like a
warning (amber), and Travel's "showing now" wording ("shown above"). Live read-only checks: public key can't read
journals, photo list is empty, no public photo links. Write/delete probes were not run (auto mode blocks them).
Accounts weren't tested end to end by Claude (it may not type
passwords on the live site); the owner runs the two-phone check. Friends' guide: the Claude doc
"WanderQuest: getting started".

## Shipping a change

1. Edit the files. If you touched `data.js`, run `node tools/check-data.js`: it fails on a missing capital,
   missing fields, a bad time zone, a city with no sight photo, a place more than 40 km from its city,
   or a country with no map outline or region. Fix every problem before shipping.
2. **Bump the version tag** on the three asset links in `index.html`
   (`styles.css?v=…`, `data.js?v=…`, `app.js?v=…`). Browsers cache these hard;
   without a new tag people keep seeing the old version.
3. If you change `sw.js`, also bump its `CACHE` name.
4. Commit and push to `main` (GitHub Desktop is set up for this repo). GitHub Pages
   rebuilds in about a minute.
5. Check the live site, not just a local copy.

To preview locally: `python3 -m http.server 8000` in this folder, then open
http://localhost:8000. Location checks need HTTPS or localhost.

## Known gaps / ideas

- **Top cities expanded** (Dec 22 2026): the most-visited cities in the app (Euromonitor 2025 arrivals: London,
  Istanbul, Paris; plus Rome, Barcelona, Madrid, Lisbon, Amsterdam, Milan from the same index and booking data)
  got 77 more places (Barcelona now 25, incl. beach clubs Opium, Shôko, W Barcelona/Wet Deck). New places are
  added with `tools/add_places.py <list>` (coords from OSM/Photon, photo Unsplash or credited Commons, checked by
  eye). Left out for lack of a real photo: CDLC, Rex Club, Pigneto, Foodhallen, Isola, Eataly Smeraldo.
- 80 cities. Every country's capital is in (Warsaw was missing until Dec 2026, which is why the check
  exists). Non-EU round (Dec 2026): Oslo, Bergen, Reykjavík, Bern, Zurich, Geneva, Monaco, Tirana, Sarajevo,
  Mostar, Podgorica, Kotor, Skopje, Ohrid, Belgrade, Novi Sad, Pristina, Chișinău, Ankara, Istanbul, Rabat,
  Casablanca, Marrakech, Fes, Tunis, Cairo, Luxor. `node tools/check-data.js` lists the major cities still
  to add (Gdańsk, Wrocław, Thessaloniki, Split, Dubrovnik, Salzburg, Antwerp, Ghent, Gothenburg, Málaga,
  Turin, Glasgow, Izmir, Tangier, Alexandria and more); `major-cities.json` also notes countries left out
  and why (microstates, Caucasus, Algeria; Ukraine, Russia, Belarus and Libya because governments advise
  against travel).
  Cities without a good airport of their own use the nearest big one in `airport` (Salamanca MAD, Oxford LHR,
  Rotterdam AMS, Bern ZRH, Monaco NCE, Mostar SJJ, Kotor TIV, Novi Sad BEG) and their own 3-letter `code`.
  Chișinău's airport is RMO (changed from KIV in 2024).
  Adding a city: for a new country, first add it to `tools/major-cities.json` with its capital; then add
  the city to `data.js` (airport code, checked coords and photos, `type` on every place, emergency number
  checked against an official source) and to its country's `cities` list. A new country also needs an
  outline in `countries.geo.json` and a `REGIONS` entry. Run the check.
- **Roadmap (owner, Dec 24 2026), in order:** (1) photo-first journal — done; (2) make the semester the centre — first step done
  (the semester card); (3) install to the phone + alerts — done; (4) more student know-how from real sources — first step done (how to pay for a ride).
- The Stride running-club CRM is a separate project still in Antigravity's folder
  (`~/.gemini/antigravity/scratch/stride-running-crm`); it will be moved over later.
