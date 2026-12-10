# Infinite Archive

**An endless, pannable field of images from the world's open-access collections — museums, libraries, archives, space agencies and aggregators — in one continuous view.**

Drag to wander, scroll to pan, hold an arrow key to accelerate, and click any image to inspect it. There is no end to the plane: new images stream in as you move.

[![Live demo](https://img.shields.io/badge/live-anas--artboard.vercel.app-b4472f?style=flat-square)](https://anas-artboard.vercel.app)
![Static](https://img.shields.io/badge/static-no%20build%20step-1f2a30?style=flat-square)
![Vanilla JS](https://img.shields.io/badge/frontend-vanilla%20JS-1f2a30?style=flat-square)

![Infinite Archive screenshot](docs/screenshot.png)

---

## Table of contents

- [Highlights](#highlights)
- [Live demo](#live-demo)
- [Quick start](#quick-start)
- [Controls](#controls)
- [Collections](#collections)
- [Features](#features)
  - [The infinite plane](#the-infinite-plane)
  - [Search and discovery](#search-and-discovery)
  - [Favorites, interests and taste](#favorites-interests-and-taste)
  - [Drift, focus and color](#drift-focus-and-color)
  - [Lightbox and source information](#lightbox-and-source-information)
- [Architecture](#architecture)
  - [Project structure](#project-structure)
  - [Adapter contract](#adapter-contract)
  - [Adding a collection](#adding-a-collection)
- [Configuration](#configuration)
- [Deployment](#deployment)
- [Privacy and security](#privacy-and-security)
- [Notes and limits](#notes-and-limits)

---

## Highlights

- **An infinite, pannable image plane** with column masonry, DOM virtualization, inertia, zoom, keyboard navigation and a pooled, recycling image supply.
- **14 remote collections** — 11 keyless and 3 with free API keys.
- **Global search** across every enabled collection, with theme chips and search history.
- **A personal library**: favorites, interests/taste learning, “more like this”, “less like this”, hidden images, export/import and reset.
- **Drift mode** with an adjustable speed slider (25%–400%) and a distraction-free **Focus/Zen mode**.
- **Color filtering** by preset or custom color, using API color metadata where available and canvas sampling elsewhere.
- **A detail lightbox** with source links, rights labels, creator/date/medium metadata, citation copy, favorites and navigation.
- **Local-first by design**: no accounts, no analytics, no backend, and no API keys in the deployed bundle.

## Live demo

**https://anas-artboard.vercel.app**

The deployed site is a static snapshot. Images stream from the institutions' own servers.

## Quick start

### Requirements

- A modern browser.
- **Node.js** for the local server, or any static file server.

There is no build step and no runtime dependency.

### Run locally

```bash
# from this folder
node server.mjs
# open http://localhost:8137
```

`server.mjs` is a tiny static server that can also inject local API keys from `.env` into the page at request time. Nothing is written back to disk.

If you do not need keys, any static server works:

```bash
python -m http.server 8137
```

On Windows, `serve.cmd` does the same thing as `node server.mjs`.

### Optional: local API keys

Copy `.env.example` to `.env` and fill in only the collections you want:

```bash
SMITHSONIAN_API_KEY=...
EUROPEANA_API_KEY=...
HARVARD_API_KEY=...
```

`.env` is gitignored and is never served. You can also paste a key directly into the **Library** panel; those keys are stored in your browser's `localStorage` and sent only to the institution's own API.

## Controls

| Input | Action |
| --- | --- |
| **Drag** | Pan the plane |
| **Scroll** / **Shift + scroll** | Pan |
| **Ctrl + scroll**, **`+`**, **`-`** | Zoom |
| **Arrow keys** | Pan; hold to accelerate |
| **`0`** | Recenter and reset zoom |
| **`S`** | Shuffle a fresh mix |
| **`C`** | Open/close the Library panel |
| **`/`** | Focus search |
| **`D`** | Toggle drift |
| **`Z`** | Toggle Focus/Zen mode |
| **`?`** | Show keyboard shortcuts |
| **`Esc`** | Close panel, lightbox, shortcuts or Focus mode |
| **Hover an image** | Favorite, more like this, less like this |
| **Click an image** | Open the detail lightbox |
| **Lightbox `←` / `→`** | Previous / next image |
| **Lightbox `F` / `M` / `L`** | Favorite / more like this / less like this |

## Collections

### Keyless collections

| Collection | What streams in |
| --- | --- |
| **The Metropolitan Museum of Art** | Paintings, prints, objects, 5,000 years of art |
| **Art Institute of Chicago** | Paintings, prints, photographs, objects |
| **Cleveland Museum of Art** | Open-access highlights, all CC0 |
| **Victoria and Albert Museum** | Textiles, pattern books, wallpaper, ceramics, fashion |
| **Wikimedia Commons** | The commons: art, maps, plates, photos, textures |
| **Internet Archive** | Book illustrations, ephemera, maps, scanned history |
| **Openverse** | CC0 / public-domain images indexed from across the web |
| **Library of Congress** | Photographs, maps, posters, prints |
| **NASA Image Library** | Space, Earth, rockets, nebulae, cosmic textures |
| **Wellcome Collection** | Medicine, anatomy, botany, manuscripts |
| **Rijksmuseum** | Dutch masters, prints, drawings, decorative arts |

### Keyed collections

| Collection | Free key from |
| --- | --- |
| **Smithsonian Institution** | <https://api.data.gov/signup/> |
| **Europeana** | <https://pro.europeana.eu/page/get-api> |
| **Harvard Art Museums** | <https://harvardartmuseums.org/collections/api> |

## Features

### The infinite plane

`js/engine.js` renders fixed-width masonry columns in world coordinates. Only tiles near the viewport exist in the DOM; images are pooled, recycled and de-duplicated as you travel. The supply scheduler favors fresh material, retries failed sources with exponential cooldowns, and keeps the plane responsive during long sessions.

- **Pan:** drag, scroll, shift+scroll, or hold an arrow key.
- **Zoom:** `Ctrl`+scroll or the `+`/`-` controls, from a wide survey to close inspection.
- **Shuffle:** draws a fresh mix from the enabled collections.
- **Recenter:** returns to the origin and resets zoom.

### Search and discovery

The search box sends the query to every enabled collection that supports search. Results are mixed into the same plane rather than shown as a separate grid. The **Start with** theme chips provide one-click queries for textures, botanical art, maps, space, portraits, patterns, manuscripts and animal illustration. Recent searches are kept locally.

The **Library** panel controls which collections are active. Each source shows its state, and the settings model uses a `disabled` list so newly added collections are enabled automatically.

### Favorites, interests and taste

The personal library lives entirely in `localStorage`:

- **Favorites** — heart any tile or lightbox image.
- **Interests** — add subjects manually, or let “more like this” / “less like this” teach the stream.
- **Taste weighting** — collection and token affinities influence which records the engine picks next.
- **Hide** — remove an image from the field without deleting anything.
- **Export / Import** — move your library as JSON.
- **Clear / Reset** — clear favorites, reset taste, or start over.

### Drift, focus and color

- **Drift** (`D`) slowly wanders the plane on its own. The dock slider sets speed from **25% to 400%**, remembered between visits.
- **Focus** (`Z`) hides the chrome and leaves the images. `Esc` exits.
- **Color** filters the field toward images dominated by a chosen swatch or custom color. The matcher uses API color metadata where available (Art Institute of Chicago, The Met) and canvas sampling of thumbnails elsewhere. It understands hue families and neutral targets such as black, white, cream and grey, and color-word-augmented source queries help find matching supply. Pick the active swatch again or press **Clear** to remove the filter.

### Lightbox and source information

Clicking a tile opens a detail view with:

- creator, title, date, medium and description where supplied;
- the institution's own rights label;
- a link back to the source record;
- citation copy;
- favorite, more/less like this, hide, and previous/next navigation.

Rights labels are preserved as supplied by each institution. Check the source record before reusing an image.

## Architecture

### Project structure

```text
.
├── index.html              # app shell and panels
├── css/
│   └── styles.css          # visual system and layout
├── js/
│   ├── util.js             # fetch, storage, formatting, color helpers
│   ├── sources.js          # collection adapters
│   ├── engine.js           # infinite plane, scheduler, color matcher
│   ├── library.js          # favorites, interests, hidden images, persistence
│   └── app.js              # UI shell, search, lightbox, settings
├── server.mjs              # local static server + .env key injection
├── serve.cmd               # Windows launcher
├── docs/
│   └── screenshot.png
├── .env.example
├── .gitignore
└── .vercelignore
```

### Adapter contract

Every collection is a `define({...})` block in `js/sources.js`:

```js
{
  id, name, group, home, description,
  searchable,     // understands the global query
  requiresKey,    // needs a personal API key
  weight,         // share of the stream
  queries,        // discovery topics when there is no query
  async fetch({ query, cursor, key, signal, limit }) {
    return { items, cursor, exhausted };
  }
}
```

Each item is normalized to:

```js
{
  id, title, creator, date, medium,
  thumb,          // grid image
  full,           // lightbox image, or an async function returning one
  page,           // canonical source page
  license, width, height, description, credit
}
```

The engine handles mixing, retries, de-duplication, recycling, color sampling and DOM virtualization.

### Adding a collection

Append a `define({...})` block to `js/sources.js`:

```js
define({
  id: 'example',
  name: 'Example Museum',
  group: 'Museums', // Museums | Libraries & Archives | Aggregators | Science & Nature
  home: 'https://example.org',
  description: 'What is inside.',
  searchable: true,
  weight: 1,
  queries: ['painting', 'map'],
  async fetch({ query, cursor, key, signal, limit }) {
    const page = cursor.page || 1;
    const data = await getJSON(
      `https://api.example.org/search?q=${enc(query || 'art')}&page=${page}`,
      { signal }
    );
    return {
      items: data.results.map((r) => ({
        id: `example:${r.id}`,
        title: r.title,
        creator: r.maker,
        date: r.date,
        medium: '',
        thumb: r.thumbnail,
        full: r.image,
        page: r.url,
        license: 'Public domain',
        width: r.width,
        height: r.height,
        description: '',
      })),
      cursor: { page: page + 1 },
      exhausted: false,
    };
  },
});
```

## Configuration

| Setting | Where it lives | Purpose |
| --- | --- | --- |
| `SMITHSONIAN_API_KEY` | `.env` (local) or Library panel | Unlocks Smithsonian |
| `EUROPEANA_API_KEY` | `.env` (local) or Library panel | Unlocks Europeana |
| `HARVARD_API_KEY` | `.env` (local) or Library panel | Unlocks Harvard Art Museums |
| `settings` | `localStorage` | Enabled/disabled collections and pasted keys |
| `library` | `localStorage` | Favorites, interests, hidden images, search history |
| `driftSpeed` | `localStorage` | Drift speed multiplier |
| `colorFilter` | `localStorage` | Active color target |

The local server injects `.env` values as `window.IA_LOCAL_KEYS` at request time. Deployed snapshots never include `.env`; pasted keys stay in the browser.

## Deployment

The site is a static folder, so it can be deployed to Vercel, GitHub Pages, Netlify, Cloudflare Pages, S3 or nginx.

### Vercel

```bash
vercel deploy --prod --yes --project anas-artboard
```

`.vercelignore` keeps local secrets and tooling out of the deployment. The site is served exactly as it is locally, without the Node server.

### Other static hosts

Upload the folder as-is. No build command is required.

> [!NOTE]
> Deployed sites do not receive `.env`. Paste keys into the Library panel on the deployed site, or use the keyless collections.

## Privacy and security

- No accounts, analytics or tracking.
- API keys stay in `.env` locally or in your browser's `localStorage`; they are never bundled into a deployment.
- `.env`, `.env.*`, `dist/`, `node_modules/` and Python caches are gitignored.
- The local server refuses dotfiles and path traversal.
- The deployed site is static and has no server-side data collection.

## Notes and limits

- **Search** is delegated to each collection's own API. Collections that cannot search ignore it.
- **Image availability:** some institutions restrict embedding or apply rate limits. Sources that answer `429` or `401` are retried with a cooldown, and the Library panel shows source state. Tiles that cannot load fall back to a card that opens the source record.
- **CORS:** most included APIs allow browser requests. Some sources may be unavailable in a static browser app when their servers do not permit cross-origin reads.
- **Rights are not uniform.** Institutions use CC0, Public Domain Mark, “no known restrictions”, CC BY and other labels. Each lightbox preserves the source's label and links back. Check the source record before reusing an image.
- **Images are referenced from their institutions' own servers**; the static site does not host a copy of the collections.

---

<p align="center">
  <a href="https://anas-artboard.vercel.app">Open the live archive</a>
  ·
  <a href="https://github.com/Anas-Rehman/infinite-archive/issues">Report an issue</a>
</p>
