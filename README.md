# Infinite Archive

**An endless, pannable field of images from the world's public-domain collections — museums, libraries, archives, space agencies and aggregators — in one continuous view.**

Drag to wander, scroll to pan, hold an arrow key to accelerate, and click any image to inspect it. There is no end to the plane: new images stream in as you move.

[![Live demo](https://img.shields.io/badge/live-anas--artboard.vercel.app-b4472f?style=flat-square)](https://anas-artboard.vercel.app)
![Static](https://img.shields.io/badge/static-no%20build%20step-1f2a30?style=flat-square)
![Vanilla JS](https://img.shields.io/badge/frontend-vanilla%20JS-1f2a30?style=flat-square)
![Python](https://img.shields.io/badge/crawler-Python%203%20stdlib-1f2a30?style=flat-square)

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
  - [Lightbox and provenance](#lightbox-and-provenance)
- [Local Cosmos mirror](#local-cosmos-mirror)
- [Architecture](#architecture)
  - [Project structure](#project-structure)
  - [Adapter contract](#adapter-contract)
  - [Adding a collection](#adding-a-collection)
- [Configuration](#configuration)
- [Deployment](#deployment)
- [Testing](#testing)
- [Privacy and security](#privacy-and-security)
- [Notes and limits](#notes-and-limits)
- [License](#license)

---

## Highlights

- **An infinite, pannable image plane** with column masonry, DOM virtualization, inertia, zoom, keyboard navigation and a pooled, recycling image supply.
- **14 remote collections** — 11 keyless and 3 with free API keys — plus an optional **local Cosmos mirror**.
- **Global search** across every enabled collection, with theme chips and search history.
- **A personal library**: favorites, interests/taste learning, “more like this”, “less like this”, hidden images, export/import and reset.
- **Drift mode** with an adjustable speed slider (25%–400%) and a distraction-free **Focus/Zen mode**.
- **Color filtering** by preset or custom color, using API color metadata where available and canvas sampling elsewhere.
- **A detail lightbox** with source links, license labels, creator/date/medium metadata, citation copy, favorites and navigation.
- **Local-first by design**: no accounts, no analytics, no backend, and no API keys in the deployed bundle.
- **An optional, resumable Cosmos crawler** that stores metadata in SQLite and images on disk, then exports a sharded manifest the art board can read.

## Live demo

**https://anas-artboard.vercel.app**

The deployed site is a static snapshot. Remote collections stream from their institutions; the optional Cosmos mirror is included only when a snapshot is built with `tools/build_dist.py`.

## Quick start

### Requirements

- A modern browser.
- **Node.js** (for the local server) *or* any static file server.
- **Python 3** only if you want to build/update the local Cosmos mirror or run its tests.

There is no build step and no runtime dependency for the website itself.

### Run locally

```bash
# from this folder
node server.mjs
# open http://localhost:8137
```

`server.mjs` is a tiny static server that also injects local API keys from `.env` into the page at request time. Nothing is written back to disk.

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

`.env` is gitignored, `.vercelignore`d, and never served by `server.mjs`. You can also paste a key directly into the **Library** panel; those keys are stored in your browser's `localStorage` and sent only to the institution's own API.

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
| **Wikimedia Commons** | The enormous commons: art, maps, plates, photos, textures |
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

### Optional local collection

**Cosmos · Local Mirror** appears when `cosmos-mirror/manifest/index.json` exists. It streams only images downloaded to `cosmos-mirror/images/`; it never hotlinks the mirror's remote URLs. See [Local Cosmos mirror](#local-cosmos-mirror).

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
- **Color** filters the field toward images dominated by a chosen swatch or custom color. The matcher uses API color metadata where available (Art Institute of Chicago, The Met) and canvas sampling of thumbnails elsewhere. It understands hue families and neutral targets (black, white, cream, grey), and color-word-augmented source queries help find matching supply. Hosts that block cross-origin canvas reads are de-prioritized while a color filter is active. Pick the active swatch again or press **Clear** to remove the filter.

### Lightbox and provenance

Clicking a tile opens a detail view with:

- creator, title, date, medium and description where supplied;
- the institution's own license/rights label;
- a link back to the source record;
- citation copy;
- favorite, more/less like this, hide, and previous/next navigation.

Rights labels are preserved as supplied by each institution. **Public domain is the target, not a guarantee** — verify the source record before reusing an image.

## Local Cosmos mirror

`tools/cosmos_mirror.py` builds a polite, resumable mirror of Cosmos's public surfaces into `cosmos-mirror/`:

- metadata in **SQLite** (`mirror.db`);
- images on disk (`images/`);
- a sharded JSON manifest (`manifest/index.json` + `shard-NNNNN.json`) for the art board.

It is **local-only by default**: `cosmos-mirror/` is gitignored and excluded from deployment. The `cosmos-local` adapter only shows images that exist on disk; it never falls back to remote URLs.

### Build a mirror

```bash
# create the DB and queue Public Work + general public-surface work
python tools/cosmos_mirror.py init

# collect metadata first (no image downloads)
python tools/cosmos_mirror.py run --only api --max-requests 200

# then download images
python tools/cosmos_mirror.py run --only images --max-requests 200

# inspect progress or re-export the manifest
python tools/cosmos_mirror.py stats
python tools/cosmos_mirror.py export
```

Every task and image is deduplicated, so repeated runs resume where they left off. `--max-requests` is a per-run budget; `--delay` controls politeness (default 1.5 s). The crawler is single-threaded, sends no credentials, and backs off on HTTP 429 and 5xx responses.

### Coverage

The queue draws from:

- Public Work search and similarity listings;
- general image search;
- cluster search and cluster element listings;
- explore categories and the public sitemap;
- the 289 hardcoded Public Work home seeds.

`expand` mines stored captions for new search terms. `--expand-similar` and `--expand-users` add Public Work similarity and public-user element listings. There is no full-corpus export, so this is a best-effort mirror of what the public surfaces expose.

### Keep it private

The mirror is excluded from git and from Vercel snapshots by default. `server.mjs` serves only `cosmos-mirror/manifest/` and `cosmos-mirror/images/`; it refuses `mirror.db`, dotfiles and path traversal.

## Architecture

### Project structure

```text
.
├── index.html              # app shell and panels
├── css/
│   └── styles.css          # visual system and layout
├── js/
│   ├── util.js             # fetch, storage, formatting, color helpers
│   ├── sources.js          # collection adapters (including cosmos-local)
│   ├── engine.js           # infinite plane, scheduler, color matcher
│   ├── library.js          # favorites, interests, hidden images, persistence
│   └── app.js              # UI shell, search, lightbox, settings
├── server.mjs              # local static server + .env key injection
├── serve.cmd               # Windows launcher
├── tools/
│   ├── cosmos_mirror.py    # resumable crawler + manifest exporter
│   ├── cosmos_terms.txt    # discovery terms
│   ├── public_work_seeds.json
│   └── build_dist.py       # safe static snapshot builder
├── test/
│   ├── cosmos-local.test.mjs
│   ├── cosmos-e2e.test.mjs
│   ├── test_cosmos_mirror.py
│   └── test_build_dist.py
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

### Static snapshot to Vercel

`tools/build_dist.py` creates a clean `dist/` containing only the site and the mirror's public assets. It never copies `.env`, `server.mjs`, `tools/`, `test/`, or `cosmos-mirror/mirror.db`.

```bash
python tools/build_dist.py
vercel deploy dist --prod --yes --project anas-artboard
```

After more crawling, rebuild and redeploy:

```bash
python tools/cosmos_mirror.py run --only api --max-requests 500
python tools/cosmos_mirror.py run --only images --max-requests 500
python tools/build_dist.py
vercel deploy dist --prod --yes --project anas-artboard
```

> [!NOTE]
> A public deployment makes the mirrored images public under `/cosmos-mirror/images/...`. Keep the mirror out of `dist/` or use Vercel access controls if it must stay private.

### Other static hosts

The same folder works on GitHub Pages, Netlify, Cloudflare Pages, S3 or nginx. For a host without the local mirror, the `cosmos-local` collection is simply empty.

### Auto-updating mirror

Vercel cannot run the Python crawler or persist SQLite/images on its serverless filesystem. For a live mirror, run the crawler on a machine, VPS or CI schedule, upload `manifest/` and `images/` to S3, R2 or Vercel Blob, and point the `cosmos-local` adapter at that base URL.

## Testing

The site itself is dependency-free. The browser test has a dev-only Playwright dependency in `test/package.json`.

```bash
# adapter contract and shard pagination
node --test test/cosmos-local.test.mjs

# crawler store, task processing, manifest export, explore parser
python -m unittest discover -s test -p "test_cosmos_mirror.py"

# build snapshot safety
python -m unittest discover -s test -p "test_build_dist.py"

# browser render of the local collection (install once)
npm install --prefix test
node --test test/cosmos-e2e.test.mjs
```

The tests cover the adapter's public `fetch({cursor, query})` contract, shard pagination and wrapping, local-only image behavior, crawler dedupe/resume/export, explore parsing, build-snapshot exclusions, and an end-to-end browser render.

## Privacy and security

- No accounts, analytics or tracking.
- API keys stay in `.env` locally or in your browser's `localStorage`; they are never bundled into a deployment.
- `.env`, `.env.*`, `cosmos-mirror/`, `dist/`, `node_modules/` and Python caches are gitignored.
- The local server refuses dotfiles and serves only `manifest/` and `images/` from the mirror — never `mirror.db`.
- The snapshot builder copies only public site assets and mirror manifest/images.
- Scraped content is treated as data. The crawler does not execute instructions found in pages.

## Notes and limits

- **Search** is delegated to each collection's own API. Collections that cannot search ignore it.
- **Hotlinking:** some institutions reject localhost referrers. Tiles are requested with no referrer and fall back to a source-page card when an image is refused.
- **Rate limits:** anonymous APIs can throttle. Sources that answer `429` or `401` are retried with a cooldown, and the Library panel shows source state.
- **CORS:** most included APIs allow browser requests. Library of Congress, Wikimedia Commons and the Art Institute of Chicago API are retried through public CORS proxies (`r.jina.ai`, then `allorigins.win`) when direct requests fail. No API keys are sent through those proxies. DPLA is not included because it has no usable CORS headers.
- **Rights are not uniform.** Institutions use CC0, Public Domain Mark, “no known restrictions”, CC BY and other labels. Each lightbox preserves the source's label and links back. Verify before republishing.
- **Remote collections are hotlinked** from their institutions. The optional Cosmos mirror is the exception: it stores images locally when you choose to build it.
- **Mirror coverage is best-effort.** There is no full-corpus export; the queue covers public search, clusters, explore pages, sitemap pages and the Public Work home seeds.

## License

No license file is currently included for the code. Images and metadata remain under the terms supplied by their source institutions; check each record before reuse.

---

<p align="center">
  <a href="https://anas-artboard.vercel.app">Open the live archive</a>
  ·
  <a href="https://github.com/Anas-Rehman/infinite-archive/issues">Report an issue</a>
</p>
