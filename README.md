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

Colour-blocked editorial: saturated fields, oversized tight type, hard offset shadows instead of soft ones.

| Token | Value | Used for |
|---|---|---|
| `--ink` | `#0F0F14` | text, borders, dark bands |
| `--cream` | `#F7F0E3` | page background |
| `--cream-2` | `#EDE3D2` | secondary blocks |
| `--cobalt` | `#1B3BFF` | hero, code chips, links |
| `--amber` | `#FFB020` | primary accent, contact band |
| `--coral` | `#FF4F3D` | tertiary accent, critical states |

Type: **Bricolage Grotesque** (display, 800, `letter-spacing: -0.035em`), **Instrument Sans** (body), **JetBrains Mono** (labels and data).

The same token block and font trio is **duplicated verbatim** in every artifact. That's deliberate: artifacts stay self-contained single HTML files with no shared dependencies and no build step, so they remain portable. When you change a token, change it in all three files.

Contrast is WCAG AA verified for every foreground/background pair in use. The timeline's semantic `--green` is `#137244` specifically because brighter greens failed as small text on cream — don't lighten it without re-checking.

### Bilingual

Every translatable element is duplicated with `data-no`/`data-en`; a `.en` class on `<body>` selects one. The toggle persists via `localStorage`. Always add both languages.

The CSS only ever sets `display: none` on the **hidden** side:

```css
body:not(.en) [data-en],
body.en      [data-no] { display: none !important; }
```

Do **not** revert to the old `body.en [data-en] { display: revert }` pattern. `revert` resets a `<span>` to the UA default (`inline`), which silently overrode layout rules and made every catalogue title and description run together as one sentence.
