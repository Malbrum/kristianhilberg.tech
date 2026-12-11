# Handoff — kristianhilberg.tech portfolio

This is a handoff for Claude Code to deploy and maintain Kristian Hilberg's personal portfolio site.

## What this is

A bilingual (Norwegian/English) personal portfolio at **kristianhilberg.tech**. Positioning: a personal brand around an unusual range of disciplines — fragrance (Malbrum), property development, music production, and systems/AI — where the artifacts themselves are the proof of what Kristian can build with AI. It functions as a living index/CV, not a static résumé.

## Current state

- Static site is **built and content-complete**. No build step, no framework — plain HTML/CSS + a tiny inline JS language toggle.
- Contact info is filled in (email `kristian@kristianhilberg.tech`, LinkedIn live).
- One real artifact is live; two are placeholders marked "coming soon".
- DNS is **already configured** at the registrar (Domeneshop) pointing at Vercel:
  - A record: `@ → 76.76.21.21`
  - CNAME: `www → cname.vercel-dns.com`
- Nothing is deployed yet — the Vercel project the domain points to is empty.

## File structure

```
site/
├── index.html                        # landing page (hero, disciplines, artifact index §A, services §B, contact)
├── HANDOFF.md                        # this file
└── artifacts/
```

## Tasks for Claude Code

### 1. Initialize Git and push to GitHub
- `git init` in the `site/` directory, commit everything.
- Create a GitHub repo (public is fine) named e.g. `kristianhilberg-tech`, add remote, push `main`.
- Kris will need to authenticate GitHub (gh CLI or credentials). Prompt him if auth is missing — do not guess credentials.

### 2. Deploy to Vercel
- Import the repo into Vercel (or `vercel` CLI from the directory).
- Framework preset: **Other** (static HTML, no build command, output is the root).
- After first deploy, add the custom domain `kristianhilberg.tech` in Vercel → Settings → Domains. DNS already points here, so it should validate and issue SSL automatically within minutes–hours.
- Verify: the `.vercel.app` URL renders, the NO/EN toggle works, and artifact A-01 opens from the index.

### 3. Add a vercel.json (sensible defaults)
Create `vercel.json` in the root with clean-URL and caching defaults appropriate for a static site. Keep it minimal.

### 4. Add a README.md
Short README explaining the structure and — most importantly — **how to add a new artifact**, so Kris (or a future session) can extend it:
1. Drop a new self-contained `.html` file into `artifacts/`.
2. In `index.html`, copy the `<a class="entry" href="artifacts/A-01…">` block (the first catalogue entry), change the code (A-02, A-03…), the `data-no`/`data-en` name and description, the tags, and the `href`.
3. To promote a "coming soon" placeholder: change its `<div class="entry soon">` to `<a class="entry" href="artifacts/…">` and swap the `badge-soon` span for the `<span class="arrow">→</span>`.
4. Commit and push — Vercel redeploys automatically.

## Important constraints / gotchas

- **Do not change the design system** (palette, fonts, layout) unless Kris asks. It's a deliberate "workshop index / blueprint" aesthetic: warm paper `#ede7db` with a faint blueprint grid, Space Grotesk display, JetBrains Mono for data labels, Newsreader italic for accents, rust `#a6532f` and blueprint-blue `#2c4a6e` accents. Don't drift toward generic dark-mode-with-acid-accent.
- **Bilingual pattern:** every translatable element is duplicated with `data-no` / `data-en` attributes; CSS shows one based on a `.en` class on `<body>`. The toggle persists via `localStorage`. When adding content, always add BOTH language versions the same way.
- **The email `kristian@kristianhilberg.tech` must actually exist.** It's only a link right now. Kris needs to create the mailbox or a forward under Domeneshop's "Epost" tab, otherwise mail to it bounces. Flag this to him; don't assume it's set up.
- **Artifacts are self-contained.** Each is a single HTML file with inline CSS/JS, no shared dependencies, no external build. Keep new artifacts the same way so they're portable and can't break the index.
- Keep everything **static** — no server, no database, no framework migration unless Kris explicitly wants it. The value is that it's simple, fast, and trivially portable.

## Quick verification checklist after deploy
- [ ] `kristianhilberg.tech` loads over HTTPS
- [ ] `www.kristianhilberg.tech` redirects/loads
- [ ] NO/EN toggle switches all text and persists on reload
- [ ] Artifact A-01 opens and the "← kristianhilberg.tech" back-link returns to the index
- [ ] Email link opens a compose window to kristian@kristianhilberg.tech
- [ ] LinkedIn link opens the correct profile in a new tab
- [ ] Layout holds at mobile width (~380px)

## Røabadet 360.005 – live pages (added 11.12.2026)

Three pages share one menu (Oversikt · Aggregat · Rom og luftveier) and one read-only API.

- `covent-live.html` → `/covent-live`: login, key numbers, room sensors, all values, connection tools (admin only).
- `covent-aggregat.html` → `/covent-aggregat`: rotatable sketch of the unit ("Driftsblikk") fed with live values. Login required.
- `covent.html` → `/covent`: public 3D model of U1/U2. Signed-in visitors get the room sensors live and see the menu; others see the reading from 10.12.2026.
- `api/sd.js`: reads the SD plant through EWS (GetContainerItems / GetValues only, never writes). `?op=data&fast=1` skips the slow settings batch; simultaneous requests share one plant read.
- Env vars are set in Vercel (`SD_SECRET`, `SD_USERS`, `SD_ADMIN`, `SD_SETUP_CODE`, `BLOB_READ_WRITE_TOKEN`). The SD login itself is entered on the page by the admin and stored encrypted in Blob.
- Point names and what has been learned about the plant are kept in the Claude project doc `claude/sd-anlegg-datatilgang.md`.
- Dampers are shown as opening, derived from the signal the way Bracloud's own picture draws the blades (11.12.2026): KA40 and KA50 open with rising signal, KA42 (also stated by Bravida) and KA41AB (Bracloud's point description: "0%=full bypass") close with rising signal. Not verified at the dampers themselves.
- The simulation and result panels on `/covent` are hidden for now. `/covent?sim=1` shows them (the front-page card links there).
- Clicking the unit (or its label) in the 3D model opens `/covent-aggregat`; room cards on the overview open `/covent?rom=RM60x`.
- The API returns `build` (commit). Open tabs reload themselves when it changes.
- Weather: `/api/sd?op=weather` fetches the MET Norway locationforecast for Røa (same data as Yr) server-side with an identifying User-Agent, caches it until `Expires` (memory + Blob `sd/weather.json`) and returns now / min / max / snow plus short notes about forecast changes. Shown on the overview, at the fresh-air intake in the model and on the aggregate page.
- Aggregate page: bypass and exchanger dampers (KA41AB) are drawn in one plane on the exchanger face and move inversely; fans are discs across the airflow whose spin period follows the frequency.
- Model: the "Auto-rotering" button spins the model slowly, one turn per floor (U1, U2, both), until the user touches the model.
- Trends: the server samples the key values every five minutes while a page is open (48 h kept in memory, saved to Blob `sd/history.json` at most every 30 minutes to stay within Blob write limits; the weather cache is memory-only for the same reason). `?op=data&trend=1` returns the last three hours. The overview shows the change over the last hour with a small curve; a value moving the wrong way (humidity, dew point, CO2, CO up; intake or coil return temperature down) turns red and blinks.
- Overview "Status nå": estimated dehumidification in litres per hour (exhaust airflow from fan Hz and damper split at 15,000 m3/h nominal, times the difference in water content between extract air and outdoor air from the weather data) plus the measured trend in g/kg per hour, and an animated bar for the fresh-air/recirculation split. The page also keeps the trend history in localStorage so it survives server restarts.
- Aggregate sketch: the bypass pipe line is removed; port arrows and the recirculation duct are animated dashes (speed by fan Hz, width by share).

### 11.12.2026 kl. 17.10 – fukt per rom og kapasitet
- `api/sd.js`: `op=data&trend=1` svarer også med `ref`: snittet av den første halvtimen med målinger det siste døgnet (`histRef`). `HIST_SEED` legger avlesningen fra 11.12 kl. 14.29 først i historikken, fordi loggingen startet kl. 16.30. Den faller ut av seg selv etter 48 timer.
- `covent-live.html`, «Status nå»: nytt felt «Fukt i rommene» (`#strooms`) med vanninnhold per rom (snitt siste 20 min) og endring fra `ref`, sortert med størst økning øverst. Under 0,2 g/kg regnes som uendret. Økning er rød og blinker.
- Samme sted: kapasitetsstolpe under «Avfukting» = 15 000 m³/h × 1,2 × (avtrekk − ute g/kg) / 1000, altså full friskluft med uteluften nå.
- Kjent svakhet: historikken får hull når ingen har en side åpen, og mister inntil en halvtime ved ny utlegging.

### 11.12.2026 kl. 18.10 – HQ-visning, PRØVE (`covent-hq.html`, ikke lenket fra de andre sidene ennå)
Laget som prøve etter ønske fra Kristian. Venter på godkjenning før menyen rulles ut på de andre sidene og resten bygges.
- Adresse: `/covent-hq`. Krever innlogging (samme som de andre sidene). `covent-live.html` slipper nå også `?til=/covent-hq` gjennom etter innlogging.
- Data: samme API som oversikten (`op=data&fast=1&trend=1` hvert minutt, `op=weather` hvert tiende). Ingen tall på siden er pynt. Alt er lest fra anlegget eller regnet ut, og overslag er merket.
- Bygningen: siden henter `/covent`, plukker ut den innebygde GLB-modellen (`<script id="model">`) og tegner den selv med WebGL som hologram (kanter via barysentriske koordinater, plantegningene som lysende streker). Endres oppbyggingen av `covent.html`, må `loadModel()` følge med.
- Aggregatet tegnes på et 2D-lerret over, med målene fra aggregatsiden (mm) og plassert der modellen har aggregatrommet. Vifter snurrer etter Hz, spjeldblader står etter åpning, partikler viser luftstrømmene (antall etter luftmengde-overslaget, farge etter temperatur).
- «Regissøren» (`playlist`, `advance`, `tick`): kameraet går en runde mellom oversikt, tingene i listen «må håndteres/følg med» (`assess`), aggregatet og det som har endret seg den siste timen (`changes`). Piltaster blar, mellomrom stopper, trykk på en ting i listen går dit.
- Regler og grenser i `assess()` er forslag: kondensmargin (RT90 minus duggpunkt i avtrekket) under 0 = følg med, under −3 = må håndteres; fukt opp ≥ 0,15 g/kg per time; rom ≥ 0,2 g/kg fuktigere; værvarsler fra MET; viftealarm/stopp; RY40 ≠ 1; QD40/50/51 = 1; CO ≥ 6/9 ppm; CO₂ ≥ 800 ppm; RT55 < 16/10 °C; tilluft 3 °C under settpunkt; data eldre enn 2,5 min.
- Skrifter ligger i `assets/fonts/` (Michroma og Barlow Semi Condensed, SIL OFL).
- `?q` låser tegnekvaliteten, `?film` slår av den løpende tegningen så siden kan filmes bilde for bilde med `__hq.step(sekunder)`.
- Ikke gjort ennå: ny meny på de andre sidene, lenke til HQ fra dem, kiosk-innlogging som ikke løper ut etter 30 dager, lyd/varsling.
