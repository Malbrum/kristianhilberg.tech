# kristianhilberg.tech

Bilingual (Norwegian/English) personal portfolio for Kristian Hilberg. Static HTML/CSS with a tiny inline JS language toggle — no build step, no framework.

## Structure

```
index.html                        # landing page (hero, disciplines, artifact index §A, services §B, contact)
HANDOFF.md                        # original deployment handoff notes
vercel.json                       # clean-URL and caching defaults
artifacts/
└── maltrostveien-timeline.html   # artifact A-01 — interactive property-purchase timeline
```

## Adding a new artifact

1. Drop a new self-contained `.html` file into `artifacts/`.
2. In `index.html`, copy the `<a class="entry" href="artifacts/A-01…">` block (the first catalogue entry), change the code (A-02, A-03…), the `data-no`/`data-en` name and description, the tags, and the `href`.
3. To promote a "coming soon" placeholder: change its `<div class="entry soon">` to `<a class="entry" href="artifacts/…">` and swap the `badge-soon` span for the `<span class="arrow">→</span>`.
4. Commit and push — Vercel redeploys automatically.

## Design system

Deliberate "workshop index / blueprint" aesthetic: warm paper `#ede7db` with a faint blueprint grid, Space Grotesk display, JetBrains Mono for data labels, Newsreader italic for accents, rust `#a6532f` and blueprint-blue `#2c4a6e` accents. Don't change palette, fonts, or layout without asking.

Every translatable element is duplicated with `data-no`/`data-en` attributes; CSS shows one based on a `.en` class on `<body>`. The toggle persists via `localStorage`. Always add both language versions when adding content.

Artifacts are self-contained single HTML files with inline CSS/JS — no shared dependencies, no build step.
