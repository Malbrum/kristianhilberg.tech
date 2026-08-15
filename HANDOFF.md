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
    └── maltrostveien-timeline.html   # artifact A-01 — live, interactive property-purchase timeline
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
