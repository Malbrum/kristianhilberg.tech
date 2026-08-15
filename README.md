# kristianhilberg.tech

Bilingual (Norwegian/English) personal portfolio for Kristian Hilberg. Static HTML/CSS with a tiny inline JS language toggle — no build step, no framework.

## Structure

```
index.html                        # landing page (hero, disciplines, artifact index §A, services §B, contact)
HANDOFF.md                        # original deployment handoff notes
vercel.json                       # clean-URL and caching defaults
.claude/launch.json               # local preview server (python -m http.server 8099)
artifacts/
├── maltrostveien-timeline.html   # A-01 — interactive property-purchase timeline
└── guessing-machine.html         # A-02 — interactive explainer: how AI predicts the next token
```

## Adding a new artifact

There's a ready-to-use template as an HTML comment at the bottom of the catalogue in `index.html` — search for `TEMPLATE — copy this block`.

1. Drop a new self-contained `.html` file into `artifacts/`.
2. Uncomment that template block, bump the code (A-05, A-06…), set the year, fill in **both** `data-no` and `data-en` for every line of text, set the tags and the `href`.
3. Add a back-link as the first element on the new page so it returns to the index, styled to match that artifact's own palette:
   `<a class="backlink" href="../index.html">← kristianhilberg.tech</a>`
4. Live entries go **above** the `.entry.soon` placeholders, so the catalogue reads newest-working-first.
5. To promote a "coming soon" placeholder instead: change its `<div class="entry soon">` to `<a class="entry" href="artifacts/…">` and swap the `badge-soon` span for `<span class="arrow">→</span>`.
6. Commit and push — Vercel redeploys automatically.

To preview locally: `python -m http.server 8099` from the repo root, then open `http://localhost:8099`.

## Motion

The index has a motion layer: the blueprint grid drifts, survey marks float in the hero, the "living index" dot pulses, and entries settle in on scroll via `IntersectionObserver`.

Two rules if you touch it:

- **Scroll-reveal targets containers only** (`.disc`, `.entry`, `.svc`, `.sec-head`) — never a `[data-no]`/`[data-en]` element. Those are `display:none` in the inactive language, so the observer never sees them, and they'd stay permanently invisible after a language switch.
- Motion is gated on a `.motion` class set on `<html>` by an inline script in `<head>`, which respects `prefers-reduced-motion`. Every JS failure path (no `IntersectionObserver`, observer never fires, a 3s backstop) ends with everything visible.

## Design system

Deliberate "workshop index / blueprint" aesthetic: warm paper `#ede7db` with a faint blueprint grid, Space Grotesk display, JetBrains Mono for data labels, Newsreader italic for accents, rust `#a6532f` and blueprint-blue `#2c4a6e` accents. Don't change palette, fonts, or layout without asking.

Every translatable element is duplicated with `data-no`/`data-en` attributes; CSS shows one based on a `.en` class on `<body>`. The toggle persists via `localStorage`. Always add both language versions when adding content.

Artifacts are self-contained single HTML files with inline CSS/JS — no shared dependencies, no build step.
