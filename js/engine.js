/* ============================================================
   Infinite Archive · the plane engine
   ------------------------------------------------------------
   A virtualized, column-based 2-D canvas:
   - positions are laid out in fixed-width masonry columns
   - only elements near the viewport exist in the DOM
   - records are pooled and recycled, so the plane never ends
   - panning supports drag, wheel, keyboard and inertia
   ============================================================ */
(function () {
  'use strict';

  const IA = window.IA;
  const U = IA.util;

  const COLUMN_WIDTH = 280;
  const COLUMN_GUTTER = 22;
  const ELEMENT_GUTTER = 22;
  const PITCH = COLUMN_WIDTH + COLUMN_GUTTER;
  const MAX_DOM_TILES = 420;
  const SOFT_TARGET = 300;
  const HARD_TARGET = 1200;
  const MAX_SEEN = 40000;

  /* ---------------- dominant color sampling ---------------- */

  const colorCache = new Map(); // thumb url -> tone | null
  const colorQueue = [];
  let colorActive = 0;
  const COLOR_CONCURRENCY = 12;
  const COLOR_QUEUE_CAP = 1400;
  const HUE_STEPS = 36;            // 10 degree hue buckets
  const HUE_STEP = 360 / HUE_STEPS;
  const ANALYSIS_PX = 32;
  const NEUTRAL_SAT = 0.18;        // below this a target reads as black / cream
  const MATCH_SCORE = 0.3;
  const colorBlindHosts = new Set([
    // hosts that never send ACAO on their thumbnails: a canvas can never read them
    'archive.org',
    'openaccess-cdn.clevelandart.org',
  ]);

  function rgbToHsl(r, g, b) {
    const R = r / 255, G = g / 255, B = b / 255;
    const mx = Math.max(R, G, B), mn = Math.min(R, G, B);
    const l = (mx + mn) / 2;
    const d = mx - mn;
    if (d < 1e-4) return { h: 0, s: 0, l };
    const s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    let h;
    if (mx === R) h = ((G - B) / d) % 6;
    else if (mx === G) h = (B - R) / d + 2;
    else h = (R - G) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
    return { h, s, l };
  }

  function hslToHex(h, s, l) {
    h = ((h % 360) + 360) % 360;
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = l - c / 2;
    let r = 0, g = 0, b = 0;
    if (h < 60) { r = c; g = x; }
    else if (h < 120) { r = x; g = c; }
    else if (h < 180) { g = c; b = x; }
    else if (h < 240) { g = x; b = c; }
    else if (h < 300) { r = x; b = c; }
    else { r = c; b = x; }
    return '#' + [r, g, b]
      .map((v) => Math.round(U.clamp((v + m) * 255, 0, 255)).toString(16).padStart(2, '0'))
      .join('');
  }

  /* Build a hue histogram weighted by saturation, so "dominant colour" means the
     colour the eye reads, not the grey wall that happens to cover most pixels. */
  function analyzeCanvas(img) {
    const n = ANALYSIS_PX;
    const canvas = document.createElement('canvas');
    canvas.width = n;
    canvas.height = n;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, n, n);
    const data = ctx.getImageData(0, 0, n, n).data;

    const bins = new Float64Array(HUE_STEPS);
    const bucket = Array.from({ length: HUE_STEPS }, () => ({ s: 0, l: 0, w: 0 }));
    let energy = 0, lSum = 0, opaque = 0;

    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 125) continue;
      const { h, s, l } = rgbToHsl(data[i], data[i + 1], data[i + 2]);
      lSum += l;
      opaque++;
      if (s < 0.15 || l < 0.05 || l > 0.96) continue;
      const w = s * (1 - Math.abs(l - 0.5) * 0.7);
      if (w < 0.02) continue;
      energy += w;
      const idx = Math.min(HUE_STEPS - 1, (h / HUE_STEP) | 0);
      bins[idx] += w;
      const b = bucket[idx];
      b.s += s * w;
      b.l += l * w;
      b.w += w;
    }

    const meanL = opaque ? lSum / opaque : 0.5;
    const chroma = energy / (n * n);

    if (!opaque || energy < 0.6) {
      // effectively monochrome: still a valid black / white / cream tone
      return { hex: hslToHex(0, 0, meanL), hue: 0, sat: 0, light: meanL, coverage: 0, chroma: 0 };
    }

    // smooth the ring so a hue straddling a bucket edge still wins
    let best = 0, bestVal = -1;
    for (let i = 0; i < HUE_STEPS; i++) {
      const v = bins[i] + 0.5 * (bins[(i + 1) % HUE_STEPS] + bins[(i + HUE_STEPS - 1) % HUE_STEPS]);
      if (v > bestVal) { bestVal = v; best = i; }
    }

    let cx = 0, cy = 0, band = 0;
    for (let k = -1; k <= 1; k++) {
      const idx = (best + k + HUE_STEPS) % HUE_STEPS;
      const w = bins[idx];
      if (!w) continue;
      const rad = (((idx + 0.5) * HUE_STEP) * Math.PI) / 180;
      cx += Math.cos(rad) * w;
      cy += Math.sin(rad) * w;
      band += w;
    }
    let hue = (Math.atan2(cy, cx) * 180) / Math.PI;
    if (hue < 0) hue += 360;

    const b = bucket[best];
    const sat = b.w ? b.s / b.w : 0;
    const light = b.w ? b.l / b.w : 0.5;

    return {
      hex: hslToHex(hue, U.clamp(sat, 0.42, 1), U.clamp(light, 0.3, 0.72)),
      hue,
      sat,
      light,
      coverage: band / energy,
      chroma,
    };
  }

  function analyzeImage(url) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (v) => { if (!done) { done = true; resolve(v); } };
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.referrerPolicy = 'no-referrer';
      img.decoding = 'async';
      img.onload = () => {
        try { finish(analyzeCanvas(img)); }
        catch {
          // loaded, but the canvas read was blocked: this host is unmeasurable
          colorBlindHosts.add(hostOf(url));
          finish(null);
        }
      };
      img.onerror = () => {
        colorBlindHosts.add(hostOf(url));
        finish(null);
      };
      img.src = url;
    });
  }

  /** Turn a colour an API gave us into a full-image tone. */
  function toneFromHex(hex) {
    const v = parseInt(String(hex).slice(1), 16);
    const { h, s, l } = rgbToHsl((v >> 16) & 255, (v >> 8) & 255, v & 255);
    return {
      hex: String(hex).toLowerCase(),
      hue: h, sat: s, light: l,
      coverage: 1,
      chroma: Math.max(s, 0.2),
    };
  }

  function hueDelta(a, b) {
    const d = Math.abs(a - b) % 360;
    return d > 180 ? 360 - d : d;
  }

  function parseTarget(hex) {
    if (!hex) return null;
    const m = String(hex).trim().match(/^#?([0-9a-f]{6})$/i);
    if (!m) return null;
    const v = parseInt(m[1], 16);
    const r = (v >> 16) & 255, g = (v >> 8) & 255, b = v & 255;
    const { h, s, l } = rgbToHsl(r, g, b);
    // HSL saturation explodes near white, so cream reads as "orange" on saturation
    // alone. Absolute chroma catches the difference between a tint and a colour.
    const chroma = (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
    return { hex: '#' + m[1].toLowerCase(), hue: h, sat: s, light: l, chroma, neutral: s < NEUTRAL_SAT || chroma < 0.12 };
  }

  function hostOf(url) {
    try { return new URL(url).host; } catch { return ''; }
  }

  /** The word a collection's search will understand for this hue. */
  function colorTermFor(target) {
    if (!target) return '';
    if (target.neutral) {
      if (target.light < 0.32) return 'black';
      if (target.light > 0.72) return 'white';
      return 'grey';
    }
    const h = target.hue;
    if (h < 18 || h >= 342) return 'red';
    if (h < 42) return 'orange';
    if (h < 68) return 'yellow';
    if (h < 158) return 'green';
    if (h < 196) return 'teal';
    if (h < 250) return 'blue';
    if (h < 292) return 'purple';
    return 'pink';
  }

  /** 0 = nothing like it, 1 = unmistakably that colour. */
  function colorScore(tone, target) {
    if (!tone || !target) return 0;
    if (target.neutral) {
      const close = Math.max(0, 1 - Math.abs(tone.light - target.light) / 0.36);
      const flat = 1 - Math.min(1, tone.chroma * 2.4); // greys suit black & cream best
      const warm = tone.sat < NEUTRAL_SAT ? 1 : Math.max(0, 1 - hueDelta(tone.hue, target.hue) / 110);
      return close * (0.45 + 0.55 * flat) * (0.55 + 0.45 * warm);
    }
    // A 70° window keeps a colour family together: asking for pine green should
    // also accept leaf and teal greens, because "green-dominant" is the promise,
    // not an exact hue. Vivid images may sit further from the target than muted
    // ones, which is why hue fit is only part of the product.
    const hueFit = Math.max(0, 1 - hueDelta(tone.hue, target.hue) / 70);
    if (!hueFit) return 0;
    const pigment = Math.min(1, tone.chroma * 3.4);          // is the image coloured at all
    const presence = Math.min(1, 0.2 + tone.coverage * 2.4); // is that hue the dominant one
    const lightFit = 1 - Math.min(0.45, Math.abs(tone.light - target.light) * 0.6);
    return Math.pow(hueFit, 0.85) * pigment * presence * lightFit;
  }

  function queueColor(rec) {
    if (rec.tone || rec.colorQueued || !rec.thumb) return;
    if (colorBlindHosts.has(hostOf(rec.thumb))) return; // saving a doomed download
    if (colorQueue.length > COLOR_QUEUE_CAP) return;
    if (colorCache.has(rec.thumb)) {
      rec.tone = colorCache.get(rec.thumb);
      return;
    }
    rec.colorQueued = true;
    colorQueue.push(rec);
    pumpColors();
  }

  async function pumpColors() {
    while (colorActive < COLOR_CONCURRENCY && colorQueue.length) {
      const rec = colorQueue.shift();
      if (rec) rec.colorQueued = false;
      if (!rec || rec.tone || !rec.thumb) continue;
      if (colorBlindHosts.has(hostOf(rec.thumb))) continue; // learned mid-queue
      if (colorCache.has(rec.thumb)) {
        rec.tone = colorCache.get(rec.thumb);
        continue;
      }
      colorActive++;
      let tone = null;
      try { tone = await analyzeImage(rec.thumb); } catch { tone = null; }
      colorActive--;
      colorCache.set(rec.thumb, tone);
      rec.tone = tone;
    }
  }

  class Engine {
    constructor(opts) {
      this.stage = opts.stage;
      this.content = opts.content;
      this.onOpen = opts.onOpen || (() => {});
      this.onStats = opts.onStats || (() => {});
      this.onSource = opts.onSource || (() => {});
      this.getKey = opts.getKey || (() => '');
      this.saveSettings = opts.saveSettings || (() => {});
      this.onDriftChange = opts.onDriftChange || (() => {});
      this.weigher = null;
      this.drift = false;
      this.driftRaf = null;
      this.driftLast = 0;
      this.driftSpeed = 1.0; // multiplier for drift velocity
      this.colorTarget = null; // { hex, hue, sat, light, neutral }
      this.colorFilter = null; // hex string, kept for introspection
      this.colorTerm = '';     // the search word the filter adds, e.g. "blue"
      this.matchCount = 0;     // how many pooled records currently satisfy the filter
      this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      this.center = { x: 0, y: 0 };
      this.scale = 1;
      this.minScale = 0.42;
      this.maxScale = 2.4;

      this.columnWidth = COLUMN_WIDTH;
      this.columnGutter = COLUMN_GUTTER;
      this.elementGutter = ELEMENT_GUTTER;

      this.columns = new Map();
      this.records = [];
      this.recordById = new Map();
      this.counts = new Map();
      this.recent = [];
      this.recentSet = new Set();
      this.seen = new Set();

      this.rendered = new Map();
      this.placedSourceCounts = new Map();
      this.active = new Map(); // position id -> record id

      this.sourceStates = new Map();
      this.enabled = new Set();
      this.query = '';
      this.generation = 0;
      this.controller = new AbortController();
      this.fetching = new Set();
      this.fetchTimer = null;
      this.lastFetchAt = 0;
      this.fetchTarget = SOFT_TARGET;

      this.dragging = false;
      this.moved = false;
      this.suppressClick = false;
      this.pointerId = null;
      this.start = null;
      this.lastPointer = null;
      this.velocity = { x: 0, y: 0 };
      this.inertiaRaf = null;
      this.raf = 0;
      this.keys = new Set();
      this.keyRaf = null;
      this.keyLast = 0;
      this.keyStarted = 0;
      this.keyboardEnabled = true;
      this.destroyed = false;
      this.startedAt = performance.now();
      this.layoutReady = false;

      this._onResize = () => this.schedule();
      this._onKeyDown = (e) => this.onKeyDown(e);
      this._onKeyUp = (e) => this.onKeyUp(e);
    }

    /* ---------------- setup ---------------- */

    init(sources, enabledIds) {
      for (const src of sources) {
        this.sourceStates.set(src.id, {
          source: src,
          cursor: {},
          count: 0,
          emptyStreak: 0,
          failures: 0,
          cooldownUntil: 0,
          loading: false,
          error: null,
          exhausted: false,
          attempted: false,
        });
        if (enabledIds.includes(src.id)) this.enabled.add(src.id);
      }
      this.bindEvents();
      this.schedule();
      this.maybeFetch();
      return this;
    }

    bindEvents() {
      const stage = this.stage;
      stage.addEventListener('pointerdown', (e) => this.onPointerDown(e));
      stage.addEventListener('pointermove', (e) => this.onPointerMove(e));
      stage.addEventListener('pointerup', (e) => this.onPointerUp(e));
      stage.addEventListener('pointercancel', (e) => this.onPointerUp(e));
      stage.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
      window.addEventListener('resize', this._onResize);
      window.addEventListener('keydown', this._onKeyDown);
      window.addEventListener('keyup', this._onKeyUp);
    }

    viewport() {
      return { w: window.innerWidth, h: window.innerHeight };
    }

    bounds(margin = 1) {
      const { w, h } = this.viewport();
      const hw = (w / 2 / this.scale) * margin;
      const hh = (h / 2 / this.scale) * margin;
      return {
        minX: this.center.x - hw,
        maxX: this.center.x + hw,
        minY: this.center.y - hh,
        maxY: this.center.y + hh,
      };
    }

    /* ---------------- scheduling ---------------- */

    schedule() {
      if (this.raf || this.destroyed) return;
      this.raf = requestAnimationFrame(() => {
        this.raf = 0;
        this.tick();
      });
    }

    tick() {
      const b = this.bounds(1.15);
      const startCol = Math.floor(b.minX / PITCH) - 1;
      const endCol = Math.ceil(b.maxX / PITCH) + 1;

      this.pruneColumns(startCol - 2, endCol + 2);
      if (this.records.length && this.canLayout()) {
        for (let c = startCol; c <= endCol; c++) this.ensureColumn(c, b.minY, b.maxY);
      }
      this.applyTransform();
      this.render(b);
      this.emitStats();
    }

    canLayout() {
      if (this.layoutReady) return true;
      const sourceCount = new Set(this.records.map((r) => r.sourceId)).size;
      const elapsed = performance.now() - this.startedAt;
      if (sourceCount >= 4 || elapsed > 4500 || this.fetching.size === 0) this.layoutReady = true;
      return this.layoutReady;
    }

    applyTransform() {
      const { w, h } = this.viewport();
      const tx = w / 2 - this.center.x * this.scale;
      const ty = h / 2 - this.center.y * this.scale;
      this.content.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(${this.scale})`;
    }

    /* ---------------- layout ---------------- */

    column(index) {
      let arr = this.columns.get(index);
      if (!arr) {
        arr = [];
        this.columns.set(index, arr);
      }
      return arr;
    }

    xFor(index) {
      return index * PITCH;
    }

    pickRecord() {
      const n = this.records.length;
      if (!n) return null;
      let best = null;
      let bestScore = -Infinity;
      for (let i = 0; i < 26; i++) {
        const rec = this.records[(Math.random() * n) | 0];
        const count = this.counts.get(rec.id) || 0;
        let score = 1 / (count + 1);
        if (this.recentSet.has(rec.id)) score *= 0.04;
        if (this.weigher) score *= U.clamp(this.weigher(rec), 0.01, 12);
        if (this.colorTarget) {
          const fit = rec.tone ? colorScore(rec.tone, this.colorTarget) : -1;
          if (fit < 0) {
            // unmeasured: keep some in play so sampling can catch up, but once the
            // verified matches can fill the plane, stop padding with guesses
            const pad = (this.matchCount || 0) > 110 ? 0.02 : 0.35;
            score *= colorBlindHosts.has(hostOf(rec.thumb)) ? 0.02 : pad;
          } else if (fit > 0.5) score *= 22;     // unmistakably that colour
          else if (fit >= MATCH_SCORE) score *= 5;
          else if (fit > 0.18) score *= 0.9;
          else score *= 0.03;                    // measured and clearly elsewhere
          // keep one collection from owning the whole filtered field
          const share = (this.placedSourceCounts.get(rec.sourceId) || 0) / Math.max(1, this.active.size);
          if (share > 0.35) score *= 0.3 / share;
        }
        score *= 0.85 + Math.random() * 0.3;
        if (score > bestScore) {
          bestScore = score;
          best = rec;
        }
      }
      return best;
    }

    setWeigher(fn) {
      this.weigher = typeof fn === 'function' ? fn : null;
    }

    touchRecent(id) {
      this.recent.push(id);
      this.recentSet.add(id);
      if (this.recent.length > 80) {
        const old = this.recent.shift();
        this.recentSet.delete(old);
      }
    }

    addPosition(col, index, y) {
      const rec = this.pickRecord();
      if (!rec) return null;
      const height = U.heightFor(rec.id, rec.width, rec.height, this.columnWidth);
      const id = `c${col}_${index}`;
      const item = { id, col, index, y, height, image: rec };
      const arr = this.column(col);
      if (arr.length === 0 || index < arr[0].index) arr.unshift(item);
      else arr.push(item);
      this.active.set(id, rec.id);
      this.counts.set(rec.id, (this.counts.get(rec.id) || 0) + 1);
      this.placedSourceCounts.set(rec.sourceId, (this.placedSourceCounts.get(rec.sourceId) || 0) + 1);
      this.touchRecent(rec.id);
      return item;
    }

    releasePosition(item) {
      this.active.delete(item.id);
      const n = (this.counts.get(item.image.id) || 1) - 1;
      if (n <= 0) this.counts.delete(item.image.id);
      else this.counts.set(item.image.id, n);
      const s = (this.placedSourceCounts.get(item.image.sourceId) || 1) - 1;
      if (s <= 0) this.placedSourceCounts.delete(item.image.sourceId);
      else this.placedSourceCounts.set(item.image.sourceId, s);
    }

    ensureColumn(col, minY, maxY) {
      let arr = this.column(col);
      if (arr.length === 0) {
        const y = this.center.y + Math.sin(col * 0.63) * 140 + (Math.random() - 0.5) * 90;
        if (!this.addPosition(col, 0, y)) return;
        arr = this.column(col);
      }

      // trim far ends
      const pruneMin = minY - (maxY - minY) * 1.4;
      const pruneMax = maxY + (maxY - minY) * 1.4;
      while (arr.length && arr[0].y + arr[0].height < pruneMin) this.releasePosition(arr.shift());
      while (arr.length && arr[arr.length - 1].y > pruneMax) this.releasePosition(arr.pop());

      if (!arr.length) return;

      let guard = 0;
      while (arr[0].y > minY && guard++ < 400) {
        const first = arr[0];
        const y = first.y - this.elementGutter - U.heightFor('probe', undefined, undefined, this.columnWidth);
        // height is decided inside addPosition; y is nudged after creation to keep the stack tight
        const item = this.addPosition(col, first.index - 1, y);
        if (!item) break;
        item.y = first.y - this.elementGutter - item.height;
      }

      guard = 0;
      while (guard++ < 400) {
        const last = arr[arr.length - 1];
        if (last.y + last.height >= maxY) break;
        const y = last.y + last.height + this.elementGutter;
        const item = this.addPosition(col, last.index + 1, y);
        if (!item) break;
      }
    }

    pruneColumns(minKeep, maxKeep) {
      for (const [col, arr] of this.columns) {
        if (col >= minKeep && col <= maxKeep) continue;
        for (const item of arr) this.releasePosition(item);
        this.columns.delete(col);
      }
    }

    /* ---------------- rendering ---------------- */

    render(viewBounds) {
      const b = viewBounds;
      const startCol = Math.floor(b.minX / PITCH) - 1;
      const endCol = Math.ceil(b.maxX / PITCH) + 1;
      const wanted = new Map();

      for (let c = startCol; c <= endCol; c++) {
        const arr = this.columns.get(c);
        if (!arr) continue;
        const x = this.xFor(c);
        if (x > b.maxX || x + this.columnWidth < b.minX) continue;
        for (const item of arr) {
          if (item.y > b.maxY) break;
          if (item.y + item.height < b.minY) continue;
          wanted.set(item.id, item);
          if (wanted.size >= MAX_DOM_TILES) break;
        }
        if (wanted.size >= MAX_DOM_TILES) break;
      }

      for (const [id, entry] of this.rendered) {
        if (!wanted.has(id)) {
          entry.el.remove();
          this.rendered.delete(id);
        }
      }

      for (const [id, item] of wanted) {
        if (!this.rendered.has(id)) this.createTile(item);
      }
    }

    createTile(item) {
      const a = document.createElement('a');
      a.className = 'tile is-loading';
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.style.transform = `translate3d(${this.xFor(item.col)}px, ${item.y}px, 0)`;
      a.style.width = `${this.columnWidth}px`;
      a.style.height = `${item.height}px`;
      a.dataset.pos = item.id;
      a.addEventListener('click', (e) => {
        if (this.suppressClick || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        if (item.image.imageBroken) return; // no preview: let the link open the source page
        e.preventDefault();
        this.onOpen(item.image);
      });
      this.content.appendChild(a);
      this.fillTile(a, item);
      this.rendered.set(item.id, { el: a, item });
    }

    fillTile(a, item) {
      const rec = item.image;
      a.href = rec.page || '#';
      a.setAttribute('aria-label', `${rec.title || 'Image'} — ${rec.sourceName || 'archive'}`);
      a.style.setProperty('--tile-bg', U.tileColor(rec.id));
      a.classList.remove('is-loaded', 'is-error');
      a.classList.add('is-loading');

      const oldImg = a.querySelector('img');
      if (oldImg) oldImg.remove();

      const img = document.createElement('img');
      img.alt = rec.title || '';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.draggable = false;
      img.referrerPolicy = 'no-referrer';
      img.addEventListener('load', () => {
        a.classList.remove('is-loading');
        a.classList.add('is-loaded');
      });
      img.addEventListener('error', () => {
        a.classList.remove('is-loading');
        a.classList.add('is-error');
        item.image.imageBroken = true;
        img.remove();
      });
      img.src = rec.thumb;

      let cap = a.querySelector('.tile-caption');
      if (!cap) {
        cap = document.createElement('span');
        cap.className = 'tile-caption';
        cap.append(document.createElement('strong'), document.createElement('span'));
      }
      cap.querySelector('strong').textContent = rec.title || 'Untitled';
      cap.querySelector('span').textContent = rec.sourceName || '';
      a.append(img, cap);
    }

    // Swap out tiles whose image fails a predicate, keeping the layout intact.
    refreshTiles(shouldReplace, opts = {}) {
      if (!this.records.length) return 0;
      let replaced = 0;
      for (const arr of this.columns.values()) {
        for (const item of arr) {
          if (!shouldReplace(item.image)) continue;
          let rec = null;
          // prefer candidates that satisfy opts.isPreferred, then any eligible
          for (let i = 0; i < 12 && !rec; i++) {
            const candidate = this.pickRecord();
            if (!candidate || shouldReplace(candidate)) continue;
            if (i < 6 && opts.isPreferred && !opts.isPreferred(candidate)) continue;
            rec = candidate;
          }
          if (!rec) continue;
          this.releasePosition(item);
          item.image = rec;
          this.active.set(item.id, rec.id);
          this.counts.set(rec.id, (this.counts.get(rec.id) || 0) + 1);
          this.touchRecent(rec.id);
          const entry = this.rendered.get(item.id);
          if (entry) this.fillTile(entry.el, item);
          replaced++;
        }
      }
      if (replaced) this.schedule();
      return replaced;
    }

    /* ---------------- sources & fetching ---------------- */

    setEnabled(id, on) {
      const st = this.sourceStates.get(id);
      if (!st) return;
      if (on) {
        this.enabled.add(id);
        if (st.exhausted) {
          st.cursor = {};
          st.exhausted = false;
          st.emptyStreak = 0;
        }
      } else {
        this.enabled.delete(id);
      }
      this.saveSettings();
      this.maybeFetch();
      this.emitStats();
      this.emitSource(st);
    }

    retrySource(id) {
      const st = this.sourceStates.get(id);
      if (!st) return;
      st.cursor = {};
      st.exhausted = false;
      st.error = null;
      st.failures = 0;
      st.cooldownUntil = 0;
      st.emptyStreak = 0;
      this.emitSource(st);
      this.maybeFetch();
      this.emitStats();
    }

    retryAll() {
      for (const st of this.sourceStates.values()) {
        if (!this.enabled.has(st.source.id)) continue;
        st.cursor = {};
        st.exhausted = false;
        st.error = null;
        st.failures = 0;
        st.cooldownUntil = 0;
        st.emptyStreak = 0;
        this.emitSource(st);
      }
      this.maybeFetch();
      this.emitStats();
    }

    boostSource(id) {
      const st = this.sourceStates.get(id);
      if (!st) return;
      st.boostUntil = performance.now() + 8000;
      st.cooldownUntil = 0;
      st.exhausted = false;
      this.maybeFetch();
    }

    nextState() {
      const now = performance.now();
      const eligible = [];
      for (const st of this.sourceStates.values()) {
        if (!this.enabled.has(st.source.id)) continue;
        if (this.fetching.has(st.source.id)) continue;
        if (st.loading || st.exhausted) continue;
        if (st.cooldownUntil > now) continue;
        eligible.push(st);
      }
      if (!eligible.length) return null;

      // a collection the person just asked to see more of gets the next turn
      const boosted = eligible.filter((st) => (st.boostUntil || 0) > now);
      if (boosted.length) return boosted[(Math.random() * boosted.length) | 0];

      // give every enabled collection at least one turn before repeating any
      const fresh = eligible.filter((st) => !st.attempted);
      if (fresh.length) return fresh[(Math.random() * fresh.length) | 0];

      const pool = [];
      for (const st of eligible) {
        const w = Math.max(1, st.source.weight || 1);
        for (let i = 0; i < w; i++) pool.push(st);
      }
      return pool[(Math.random() * pool.length) | 0];
    }

    maybeFetch() {
      if (this.destroyed) return;
      const now = performance.now();
      if (this.records.length >= this.fetchTarget && this.records.length < HARD_TARGET && now - this.lastFetchAt > 15000) {
        this.fetchTarget = Math.min(HARD_TARGET, this.fetchTarget + 40);
      }
      const freshExists = [...this.sourceStates.values()].some(
        (st) =>
          this.enabled.has(st.source.id) &&
          !st.attempted &&
          !st.exhausted &&
          !st.loading &&
          !this.fetching.has(st.source.id) &&
          st.cooldownUntil <= now
      );
      const dueForMore = this.records.length < this.fetchTarget || freshExists;
      if (!dueForMore) {
        this.scheduleRetry();
        return;
      }
      while (this.fetching.size < 3) {
        const st = this.nextState();
        if (!st) break;
        this.fetchOne(st);
      }
      this.scheduleRetry();
    }

    scheduleRetry() {
      if (this.fetchTimer) return;
      const now = performance.now();
      let soonest = Infinity;
      for (const st of this.sourceStates.values()) {
        if (st.cooldownUntil > now && this.enabled.has(st.source.id)) {
          soonest = Math.min(soonest, st.cooldownUntil - now);
        }
      }
      if (soonest === Infinity) return;
      this.fetchTimer = setTimeout(() => {
        this.fetchTimer = null;
        this.maybeFetch();
      }, Math.max(500, soonest + 100));
    }

    async fetchOne(st) {
      if (this.fetching.has(st.source.id)) return;
      const gen = this.generation;
      this.fetching.add(st.source.id);
      st.loading = true;
      st.attempted = true;
      this.emitSource(st);
      this.emitStats();
      this.lastFetchAt = performance.now();
      try {
        const ask = [this.query, this.colorTerm].filter(Boolean).join(' ').trim();
        const res = await st.source.fetch({
          query: ask,
          cursor: st.cursor,
          key: this.getKey(st.source.id),
          signal: this.controller.signal,
        });
        if (gen !== this.generation) return;
        st.cursor = res.cursor || {};
        st.error = null;
        st.failures = 0;
        st.cooldownUntil = 0;
        const added = this.addRecords(res.items || [], st.source);
        st.count += added;
        st.emptyStreak = added === 0 ? st.emptyStreak + 1 : 0;
        if (res.exhausted || st.emptyStreak >= 3) st.exhausted = true;
        if (added) this.schedule();
      } catch (err) {
        if (err.name === 'AbortError' || gen !== this.generation) return;
        st.error = err.message || 'Request failed';
        st.failures += 1;
        st.cooldownUntil = performance.now() + Math.min(45000, 3500 * Math.pow(1.7, st.failures));
        this.emitSource(st);
      } finally {
        if (gen === this.generation) {
          this.fetching.delete(st.source.id);
          st.loading = false;
          this.emitSource(st);
          this.emitStats();
          this.maybeFetch();
        }
      }
    }

    addRecords(items, source) {
      let added = 0;
      for (const it of items) {
        if (!it || !it.id || !it.thumb) continue;
        if (this.seen.has(it.id)) continue;
        this.seen.add(it.id);
        if (this.seen.size > MAX_SEEN) {
          // keep memory flat on very long sessions
          const drop = Math.floor(MAX_SEEN * 0.1);
          let i = 0;
          for (const v of this.seen) {
            if (i++ >= drop) break;
            this.seen.delete(v);
          }
        }
        const rec = Object.assign({}, it, {
          sourceId: source.id,
          sourceName: source.name,
        });
        // normalize a colour the API already gave us
        const provided = this.normColor(it.color);
        if (provided) rec.tone = toneFromHex(provided);
        else if (this.colorTarget) queueColor(rec);
        this.records.push(rec);
        this.recordById.set(rec.id, rec);
        added++;
      }
      return added;
    }

    /** Convert whatever an API calls "color" into a #rrggbb string, or null. */
    normColor(c) {
      if (!c) return null;
      if (typeof c === 'string') {
        const m = c.trim().match(/^#?([0-9a-f]{6})$/i);
        return m ? '#' + m[1].toLowerCase() : null;
      }
      if (typeof c === 'object') {
        if (typeof c.hex === 'string') return this.normColor(c.hex);
        if ([c.h, c.s, c.l].every(Number.isFinite)) {
          // HSL (h 0-360, s/l 0-100) to hex
          const s = c.s / 100, l = c.l / 100;
          const k = (n) => (n + c.h / 30) % 12;
          const a = s * Math.min(l, 1 - l);
          const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
          return '#' + [f(0), f(8), f(4)]
            .map((v) => Math.round(U.clamp(v, 0, 1) * 255).toString(16).padStart(2, '0'))
            .join('');
        }
      }
      return null;
    }

    setColorFilter(hex) {
      const target = parseTarget(hex);
      const term = colorTermFor(target);
      const changed = term !== this.colorTerm;
      this.colorTarget = target;
      this.colorFilter = target ? target.hex : null;
      this.colorTerm = term;
      if (this.colorTimers) {
        for (const t of this.colorTimers) clearTimeout(t);
        this.colorTimers = null;
      }
      if (this.colorTick) {
        clearInterval(this.colorTick);
        this.colorTick = null;
      }
      // A different colour word means different searches: restart the collections so
      // the pool is actually made of blue pictures (or red, or cream) instead of
      // whatever was already on the plane.
      if (changed) this.reset({ keepCenter: true });
      if (!this.colorTarget) {
        this.matchCount = 0;
        // no filter, no reason to keep downloading thumbnails just to measure them
        for (const rec of colorQueue) rec.colorQueued = false;
        colorQueue.length = 0;
      }
      if (this.colorTarget) {
        // a colour view needs a deeper pool than the default plane: most pictures
        // are not blue, so the collection has to be asked a few more times
        this.fetchTarget = Math.max(this.fetchTarget, 900);
        this.ensureColors();
        this.refreshForColor();
        // thumbnails keep arriving, so repaint again as tones land
        this.colorTimers = [600, 1500, 3000, 5000, 8000, 12000, 18000, 26000, 36000].map((ms) =>
          setTimeout(() => {
            if (this.colorTarget) this.refreshForColor();
          }, ms)
        );
        // Once the staged repaints are done the field should keep correcting itself:
        // sampling lags behind placement, and panning brings in fresh tiles.
        this.colorTick = setInterval(() => {
          if (!this.colorTarget) return;
          this.ensureColors();
          this.refreshForColor();
        }, 4000);
      }
      this.schedule();
    }

    /** null = not comparable (no filter, or this thumbnail has no tone yet) */
    colorMatches(tone) {
      if (!this.colorTarget || !tone) return null;
      return colorScore(tone, this.colorTarget) >= MATCH_SCORE;
    }

    /** Swap out placed tiles that don't match the filter, so picking a colour
     *  visibly refreshes the field instead of only steering new tiles. */
    refreshForColor() {
      if (!this.colorTarget) { this.matchCount = 0; return 0; }
      let hits = 0;
      for (const rec of this.records) {
        if (rec.tone && colorScore(rec.tone, this.colorTarget) >= MATCH_SCORE) hits++;
      }
      this.matchCount = hits;
      return this.refreshTiles(
        (rec) => rec.imageBroken || this.colorMatches(rec.tone) !== true,
        { isPreferred: (rec) => !rec.imageBroken && this.colorMatches(rec.tone) === true }
      );
    }

    /** Queue colour analysis: whatever is on screen first, then the pool. */
    ensureColors() {
      const placed = [];
      for (const arr of this.columns.values()) {
        for (const item of arr) if (item.image && !item.image.tone) placed.push(item.image);
      }
      let queued = 0;
      for (const rec of placed) {
        queueColor(rec);
        if (++queued >= 240) break;
      }
      for (const rec of this.records) {
        if (rec.tone) continue;
        queueColor(rec);
        if (++queued >= 900) break;
      }
    }

    /* ---------------- public controls ---------------- */

    reset({ keepCenter = false } = {}) {
      this.generation += 1;
      this.controller.abort();
      this.controller = new AbortController();
      this.fetching.clear();
      // the pool is about to be replaced, so anything queued for a colour check is stale
      for (const rec of colorQueue) rec.colorQueued = false;
      colorQueue.length = 0;

      for (const arr of this.columns.values()) for (const item of arr) this.releasePosition(item);
      this.columns.clear();
      for (const [, entry] of this.rendered) entry.el.remove();
      this.rendered.clear();
      this.active.clear();
      this.records = [];
      this.recordById.clear();
      this.counts.clear();
      this.recent = [];
      this.recentSet.clear();
      this.seen.clear();
      this.fetchTarget = this.colorTarget ? Math.max(SOFT_TARGET, 900) : SOFT_TARGET;
      this.lastFetchAt = 0;
      this.layoutReady = false;
      this.startedAt = performance.now();

      for (const st of this.sourceStates.values()) {
        st.cursor = {};
        st.count = 0;
        st.emptyStreak = 0;
        st.failures = 0;
        st.cooldownUntil = 0;
        st.loading = false;
        st.error = null;
        st.exhausted = false;
        st.attempted = false;
        this.emitSource(st);
      }
      if (!keepCenter) this.center = { x: 0, y: 0 };
      this.schedule();
      this.maybeFetch();
    }

    setQuery(q) {
      const next = String(q || '').trim();
      if (next === this.query) return;
      this.query = next;
      this.reset({ keepCenter: false });
    }

    shuffle() {
      this.reset({ keepCenter: true });
    }

    recenter() {
      this.center = { x: 0, y: 0 };
      this.scale = 1;
      this.schedule();
    }

    zoomBy(factor, sx, sy) {
      const { w, h } = this.viewport();
      const px = sx === undefined ? w / 2 : sx;
      const py = sy === undefined ? h / 2 : sy;
      const old = this.scale;
      const next = U.clamp(old * factor, this.minScale, this.maxScale);
      if (next === old) return;
      const wx = this.center.x + (px - w / 2) / old;
      const wy = this.center.y + (py - h / 2) / old;
      this.scale = next;
      this.center.x = wx - (px - w / 2) / next;
      this.center.y = wy - (py - h / 2) / next;
      this.schedule();
    }

    setKeyboardEnabled(on) {
      this.keyboardEnabled = on;
      if (!on) {
        this.keys.clear();
        this.stopKeyLoop();
      }
    }

    stats() {
      let loading = 0;
      let errors = 0;
      let activeSources = 0;
      for (const st of this.sourceStates.values()) {
        if (!this.enabled.has(st.source.id)) continue;
        activeSources++;
        if (st.loading) loading++;
        if (st.error) errors++;
      }
      return {
        records: this.records.length,
        placements: this.active.size,
        loading,
        errors,
        activeSources,
        enabled: this.enabled.size,
        query: this.query,
        scale: this.scale,
      };
    }

    emitStats() {
      this.onStats(this.stats());
    }

    emitSource(st) {
      this.onSource(st);
    }

    /* ---------------- input ---------------- */

    setDrift(on) {
      const next = !!on;
      if (next === this.drift) return;
      this.drift = next;
      if (next) {
        this.driftLast = performance.now();
        const step = (now) => {
          this.driftRaf = null;
          if (!this.drift) return;
          const dt = Math.min(50, now - this.driftLast);
          this.driftLast = now;
          this.center.x += (0.02 * dt * this.driftSpeed) / this.scale;
          this.center.y += (0.008 * dt * this.driftSpeed) / this.scale;
          this.schedule();
          this.driftRaf = requestAnimationFrame(step);
        };
        this.driftRaf = requestAnimationFrame(step);
      } else if (this.driftRaf) {
        cancelAnimationFrame(this.driftRaf);
        this.driftRaf = null;
      }
      this.onDriftChange(this.drift);
    }

    setDriftSpeed(speed) {
      this.driftSpeed = U.clamp(speed, 0.25, 4);
      this.schedule();
    }

    stopDrift() {
      if (this.drift) this.setDrift(false);
    }

    onPointerDown(e) {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      this.stopDrift();
      this.dragging = true;
      this.moved = false;
      this.pointerId = e.pointerId;
      this.start = { x: e.clientX, y: e.clientY, cx: this.center.x, cy: this.center.y };
      this.lastPointer = { x: e.clientX, y: e.clientY, t: performance.now() };
      this.velocity = { x: 0, y: 0 };
      if (this.inertiaRaf) cancelAnimationFrame(this.inertiaRaf);
      this.inertiaRaf = null;
      this.stage.classList.add('is-dragging');
      try {
        this.stage.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    }

    onPointerMove(e) {
      if (!this.dragging || e.pointerId !== this.pointerId) return;
      const dx = e.clientX - this.start.x;
      const dy = e.clientY - this.start.y;
      if (!this.moved && Math.hypot(dx, dy) > 4) this.moved = true;
      if (!this.moved) return;
      this.center.x = this.start.cx - dx / this.scale;
      this.center.y = this.start.cy - dy / this.scale;
      const now = performance.now();
      const dt = Math.max(1, now - this.lastPointer.t);
      this.velocity.x = ((this.lastPointer.x - e.clientX) / dt) / this.scale;
      this.velocity.y = ((this.lastPointer.y - e.clientY) / dt) / this.scale;
      this.lastPointer = { x: e.clientX, y: e.clientY, t: now };
      this.schedule();
    }

    onPointerUp(e) {
      if (!this.dragging || e.pointerId !== this.pointerId) return;
      this.dragging = false;
      this.pointerId = null;
      this.stage.classList.remove('is-dragging');
      try {
        if (this.stage.hasPointerCapture(e.pointerId)) this.stage.releasePointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      if (this.moved) {
        this.suppressClick = true;
        setTimeout(() => (this.suppressClick = false), 0);
        const speed = Math.hypot(this.velocity.x, this.velocity.y);
        if (!this.reducedMotion && speed > 0.02) this.startInertia();
      }
    }

    startInertia() {
      const v = { ...this.velocity };
      let last = performance.now();
      const step = (now) => {
        const dt = Math.min(50, now - last);
        last = now;
        this.center.x += v.x * dt;
        this.center.y += v.y * dt;
        v.x *= 0.94;
        v.y *= 0.94;
        this.schedule();
        if (Math.hypot(v.x, v.y) > 0.012) {
          this.inertiaRaf = requestAnimationFrame(step);
        } else {
          this.inertiaRaf = null;
        }
      };
      this.inertiaRaf = requestAnimationFrame(step);
    }

    onWheel(e) {
      e.preventDefault();
      this.stopDrift();
      if (e.ctrlKey || e.metaKey) {
        const factor = Math.exp(-e.deltaY * 0.0022);
        this.zoomBy(factor, e.clientX, e.clientY);
        return;
      }
      const factor = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.viewport().h : 1;
      this.center.x += (e.deltaX * factor) / this.scale;
      this.center.y += (e.deltaY * factor) / this.scale;
      this.schedule();
    }

    onKeyDown(e) {
      if (!this.keyboardEnabled) return;
      const tag = (e.target && e.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || e.target.isContentEditable) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const code = e.code;
      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(code)) {
        e.preventDefault();
        this.stopDrift();
        if (!this.keys.has(code)) {
          this.keys.add(code);
          if (!this.keyRaf) {
            this.keyStarted = performance.now();
            this.keyLast = this.keyStarted;
            this.keyRaf = requestAnimationFrame((t) => this.keyStep(t));
          }
        }
        return;
      }
      if (code === 'Equal' || code === 'NumpadAdd' || code === 'Minus' || code === 'NumpadSubtract') {
        e.preventDefault();
        this.zoomBy(code === 'Equal' || code === 'NumpadAdd' ? 1.15 : 1 / 1.15);
      } else if (code === 'Digit0' || code === 'Numpad0') {
        e.preventDefault();
        this.recenter();
      }
    }

    onKeyUp(e) {
      this.keys.delete(e.code);
      if (this.keys.size === 0) this.stopKeyLoop();
    }

    stopKeyLoop() {
      if (this.keyRaf) cancelAnimationFrame(this.keyRaf);
      this.keyRaf = null;
    }

    keyStep(now) {
      const dt = Math.min(50, now - this.keyLast);
      this.keyLast = now;
      const held = now - this.keyStarted;
      const speed = (held > 420 ? 2.2 : 0.9) * dt; // screen px this frame
      let dx = 0;
      let dy = 0;
      if (this.keys.has('ArrowLeft')) dx -= speed;
      if (this.keys.has('ArrowRight')) dx += speed;
      if (this.keys.has('ArrowUp')) dy -= speed;
      if (this.keys.has('ArrowDown')) dy += speed;
      this.center.x += dx / this.scale;
      this.center.y += dy / this.scale;
      this.schedule();
      if (this.keys.size) this.keyRaf = requestAnimationFrame((t) => this.keyStep(t));
      else this.keyRaf = null;
    }
  }

  IA.Engine = Engine;
})();
