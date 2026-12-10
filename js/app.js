/* ============================================================
   Infinite Archive · application shell
   ============================================================ */
(function () {
  'use strict';

  const IA = window.IA;
  const U = IA.util;
  const L = IA.library;

  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  };

  /* ---------------- element references ---------------- */

  const stage = $('stage');
  const content = $('content');
  const searchInput = $('searchInput');
  const searchClear = $('searchClear');
  const searchHistory = $('searchHistory');
  const sourcesBtn = $('sourcesBtn');
  const sourcesPanel = $('sourcesPanel');
  const sourcesClose = $('sourcesClose');
  const sourcesList = $('sourcesList');
  const panelScrim = $('panelScrim');
  const sourceCount = $('sourceCount');
  const status = $('status');
  const statusText = $('statusText');
  const zoomLabel = $('zoomLabel');
  const hint = $('hint');
  const lightbox = $('lightbox');
  const lbImage = $('lbImage');
  const lbLoader = $('lbLoader');
  const lbSource = $('lbSource');
  const lbTitle = $('lbTitle');
  const lbCreator = $('lbCreator');
  const lbDate = $('lbDate');
  const lbMedium = $('lbMedium');
  const lbLicense = $('lbLicense');
  const lbDescription = $('lbDescription');
  const lbLink = $('lbLink');
  const lbClose = $('lbClose');
  const lbPrev = $('lbPrev');
  const lbNext = $('lbNext');
  const lbFav = $('lbFav');
  const lbMore = $('lbMore');
  const lbLess = $('lbLess');
  const lbHide = $('lbHide');
  const lbCite = $('lbCite');
  const lbImageLink = $('lbImageLink');
  const emptyState = $('emptyState');
  const emptyMessage = $('emptyMessage');
  const toast = $('toast');
  const tileActions = $('tileActions');
  const zenExit = $('zenExit');
  const shortcuts = $('shortcuts');
  const shortcutsClose = $('shortcutsClose');
  const favCount = $('favCount');
  const intCount = $('intCount');
  const favoritesGrid = $('favoritesGrid');
  const favoritesEmpty = $('favoritesEmpty');
  const interestsBody = $('interestsBody');
  const driftBtn = $('driftBtn');
  const zenBtn = $('zenBtn');

  /* ---------------- settings ---------------- */

  const saved = U.store.get('settings', null);
  const envKeys =
    window.IA_LOCAL_KEYS && typeof window.IA_LOCAL_KEYS === 'object' ? window.IA_LOCAL_KEYS : {};
  const keys = Object.assign({}, saved && saved.keys);
  const disabledSources = new Set(saved && Array.isArray(saved.disabled) ? saved.disabled : []);
  const hasKey = (id) => {
    const src = IA.sourceById.get(id);
    return !src || !src.requiresKey || !!keys[id] || !!envKeys[id];
  };
  const enabled = IA.SOURCES.filter((s) => hasKey(s.id) && !disabledSources.has(s.id)).map((s) => s.id);

  function persist() {
    U.store.set('settings', { keys, disabled: Array.from(disabledSources) });
  }

  /* ---------------- engine ---------------- */

  const rowEls = new Map();
  let lastStatusText = '';
  let lastZoom = '';

  const engine = new IA.Engine({
    stage,
    content,
    onOpen: (rec) => openLightbox(rec),
    onStats: updateStatus,
    onSource: updateSourceRow,
    getKey: (id) => keys[id] || envKeys[id] || '',
    saveSettings: persist,
    onDriftChange: updateDrift,
  });

  engine.init(IA.SOURCES, enabled);
  engine.setWeigher(L.weightFor);
  IA.engine = engine;

  /* ---------------- status ---------------- */

  function updateStatus(s) {
    let text;
    if (s.query) {
      text = `“${U.truncate(s.query, 22)}” · ${U.fmt(s.placements)} images`;
    } else if (s.records === 0 && s.loading > 0) {
      text = 'Opening the archive…';
    } else if (s.records === 0) {
      text = 'Waiting for a collection…';
    } else {
      text = `${U.fmt(s.placements)} images · ${s.activeSources} collection${s.activeSources === 1 ? '' : 's'}`;
    }
    if (s.errors > 0 && s.records > 0) text += ` · ${s.errors} unavailable`;
    if (text !== lastStatusText) {
      statusText.textContent = text;
      lastStatusText = text;
    }
    status.classList.toggle('is-loading', s.loading > 0 || (s.records === 0 && s.enabled > 0));
    if (sourceCount.textContent !== String(s.enabled)) sourceCount.textContent = String(s.enabled);
    const zoom = Math.round((s.scale || 1) * 100) + '%';
    if (zoom !== lastZoom) {
      zoomLabel.textContent = zoom;
      lastZoom = zoom;
    }

    const noSources = s.enabled === 0;
    const allFailed = s.activeSources > 0 && s.errors >= s.activeSources && s.records === 0 && s.loading === 0;
    if (noSources || allFailed) {
      emptyMessage.textContent = noSources
        ? 'No collections are switched on. Open the library to choose where the field draws from.'
        : 'Every enabled collection failed to answer. Check your connection, or open the library and try another source.';
      emptyState.hidden = false;
    } else {
      emptyState.hidden = true;
    }
  }

  /* ---------------- collections panel ---------------- */

  function groupSources() {
    const order = ['Museums', 'Libraries & Archives', 'Aggregators', 'Science & Nature'];
    const groups = new Map();
    for (const s of IA.SOURCES) {
      if (!groups.has(s.group)) groups.set(s.group, []);
      groups.get(s.group).push(s);
    }
    const known = order.filter((g) => groups.has(g)).map((g) => [g, groups.get(g)]);
    const extra = [...groups.keys()].filter((g) => !order.includes(g)).map((g) => [g, groups.get(g)]);
    return [...known, ...extra];
  }

  function buildSourcesPanel() {
    for (const [group, sources] of groupSources()) {
      const section = el('section', 'source-group');
      section.appendChild(el('h3', null, group));

      for (const src of sources) {
        const row = el('div', 'source-row');
        row.dataset.source = src.id;

        const label = el('label', 'switch');
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = engine.enabled.has(src.id);
        cb.setAttribute('aria-label', `Include ${src.name}`);
        cb.addEventListener('change', () => {
          if (cb.checked) disabledSources.delete(src.id);
          else disabledSources.add(src.id);
          engine.setEnabled(src.id, cb.checked);
          if (cb.checked && src.requiresKey && !(keys[src.id] || envKeys[src.id])) {
            showToast(`${src.name} needs an API key, pasted below.`);
            row.querySelector('.key-box input')?.focus();
          }
        });
        label.append(cb, el('span'));

        const main = el('div', 'source-main');
        const name = el('div', 'source-name', src.name);
        if (src.home) {
          const link = el('a', null, '↗');
          link.href = src.home;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.setAttribute('aria-label', `Open ${src.name} website`);
          name.appendChild(link);
        }
        const desc = el('p', 'source-desc', src.description || '');
        const stateLine = el('div', 'source-state is-off');
        const dot = el('span', 'dot');
        const stateText = el('span', 'state-text', 'Off');
        stateLine.append(dot, stateText);
        main.append(name, desc, stateLine);
        row.append(label, main);

        if (src.requiresKey) {
          const keyBox = el('div', 'key-box');
          const input = document.createElement('input');
          input.type = 'password';
          input.placeholder = envKeys[src.id]
            ? 'Using key from local .env (paste to override)'
            : `${src.name} API key…`;
          input.value = keys[src.id] || '';
          input.autocomplete = 'off';
          input.spellcheck = false;
          input.setAttribute('aria-label', `${src.name} API key`);
          const save = el('button', null, 'Use key');
          save.type = 'button';
          const applyKey = () => {
            const v = input.value.trim();
            if (v) {
              keys[src.id] = v;
              disabledSources.delete(src.id);
            } else {
              delete keys[src.id];
            }
            persist();
            engine.retrySource(src.id);
            if (v) {
              engine.setEnabled(src.id, true);
              cb.checked = true;
              showToast(`${src.name} connected.`);
            } else if (envKeys[src.id]) {
              engine.setEnabled(src.id, true);
              cb.checked = true;
              showToast(`Using the local .env key for ${src.name}.`);
            } else {
              engine.setEnabled(src.id, false);
              cb.checked = false;
              showToast('Key removed; collection turned off.');
            }
          };
          save.addEventListener('click', applyKey);
          input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') applyKey();
          });
          keyBox.append(input, save);

          const hintEl = el('p', 'key-hint', src.keyHint || 'Requires a free API key. ');
          if (src.keyUrl) {
            const a = el('a', null, 'Get one ↗');
            a.href = src.keyUrl;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            hintEl.appendChild(a);
          }
          row.append(keyBox, hintEl);
        }

        section.appendChild(row);
        rowEls.set(src.id, { row, cb, stateLine, stateText });
      }
      sourcesList.appendChild(section);
    }
  }

  function updateSourceRow(st) {
    const els = rowEls.get(st.source.id);
    if (!els) return;
    const on = engine.enabled.has(st.source.id);
    els.cb.checked = on;
    els.stateLine.classList.toggle('is-off', !on);
    els.stateLine.classList.toggle('is-error', on && !!st.error);
    let text;
    if (!on) text = 'Off';
    else if (st.loading) text = 'Fetching…';
    else if (st.error) text = st.error;
    else if (!st.attempted) text = 'Queued';
    else text = `${U.fmt(st.count)} image${st.count === 1 ? '' : 's'}`;
    if (els.stateText.textContent !== text) els.stateText.textContent = text;
    els.stateLine.title = st.error || '';
  }

  buildSourcesPanel();
  for (const st of engine.sourceStates.values()) updateSourceRow(st);

  /* ---------------- panel + tabs ---------------- */

  let panelOpen = false;
  const tabButtons = [...document.querySelectorAll('.panel-tab')];

  function setPanel(open) {
    panelOpen = open;
    sourcesPanel.classList.toggle('is-open', open);
    sourcesPanel.setAttribute('aria-hidden', open ? 'false' : 'true');
    sourcesBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    panelScrim.hidden = !open;
    if (open) hideTileActions();
    syncKeyboard();
    if (open) sourcesClose.focus();
    else sourcesBtn.focus();
  }

  function setTab(name) {
    for (const btn of tabButtons) {
      const on = btn.dataset.tab === name;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
      const panel = $('tab-' + btn.dataset.tab);
      if (panel) panel.hidden = !on;
    }
  }

  for (const btn of tabButtons) btn.addEventListener('click', () => setTab(btn.dataset.tab));
  sourcesBtn.addEventListener('click', () => setPanel(!panelOpen));
  sourcesClose.addEventListener('click', () => setPanel(false));
  panelScrim.addEventListener('click', () => setPanel(false));

  document.getElementById('themeStrip').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-theme]');
    if (!btn) return;
    const q = btn.dataset.theme;
    searchInput.value = q;
    searchClear.hidden = false;
    engine.setQuery(q);
    L.addHistory(q);
    setPanel(false);
    hideHint();
  });

  /* ---------------- favorites tab ---------------- */

  function renderFavorites() {
    const items = L.favorites();
    favCount.textContent = String(items.length);
    favoritesGrid.innerHTML = '';
    favoritesGrid.hidden = items.length === 0;
    favoritesEmpty.hidden = items.length > 0;

    for (const rec of items) {
      const card = el('figure', 'fav-card');
      const open = el('button', 'fav-open');
      open.type = 'button';
      const img = document.createElement('img');
      img.src = rec.thumb;
      img.alt = rec.title || '';
      img.loading = 'lazy';
      img.decoding = 'async';
      const meta = el('span', 'fav-meta');
      meta.append(el('strong', null, rec.title || 'Untitled'), el('span', null, rec.sourceName || ''));
      open.append(img, meta);
      open.addEventListener('click', () => openLightbox(rec, items));

      const rm = el('button', 'fav-remove', '×');
      rm.type = 'button';
      rm.setAttribute('aria-label', 'Remove favorite');
      rm.addEventListener('click', (e) => {
        e.stopPropagation();
        L.removeFavorite(rec.id);
      });

      card.append(open, rm);
      favoritesGrid.appendChild(card);
    }
  }

  /* ---------------- interests tab ---------------- */

  function barRow(label, weight, max, onRemove, negative) {
    const row = el('div', 'interest-row' + (negative ? ' is-negative' : ''));
    row.append(el('span', 'interest-label', label));
    const bar = el('span', 'bar');
    const fill = el('i');
    fill.style.width = Math.min(100, (Math.abs(weight) / max) * 100) + '%';
    bar.appendChild(fill);
    row.append(bar, el('span', 'val', (weight > 0 ? '+' : '') + weight.toFixed(1)));
    const rm = el('button', 'interest-remove', '×');
    rm.type = 'button';
    rm.setAttribute('aria-label', `Remove ${label}`);
    rm.addEventListener('click', onRemove);
    row.append(rm);
    return row;
  }

  function renderInterests() {
    const sources = Object.entries(L.state.interests.sources).filter(([, v]) => Math.abs(v) > 0.001);
    const tokens = Object.entries(L.state.interests.tokens).filter(([, v]) => Math.abs(v) > 0.001);
    const hidden = [...L.state.hidden];
    intCount.textContent = String(L.interestCount());
    interestsBody.innerHTML = '';

    if (!sources.length && !tokens.length && !hidden.length) {
      const empty = el('div', 'tab-empty');
      empty.append(
        el('p', null, 'No taste signals yet.'),
        el('p', null, 'Hover an image and use + or −, or the buttons in the detail view. The field will quietly lean toward what you keep.')
      );
      interestsBody.appendChild(empty);
      return;
    }

    if (sources.length) {
      sources.sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
      const section = el('div', 'interest-section');
      section.appendChild(el('h3', null, 'Collections'));
      section.appendChild(
        el('p', 'section-note', 'Weights are fed back into what the plane chooses to place next.')
      );
      const list = el('div', 'interest-list');
      for (const [id, weight] of sources) {
        const name = IA.sourceById.get(id)?.name || id;
        list.appendChild(
          barRow(name, weight, 6, () => L.removeInterest('source', id), weight < 0)
        );
      }
      section.appendChild(list);
      interestsBody.appendChild(section);
    }

    if (tokens.length) {
      tokens.sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
      const section = el('div', 'interest-section');
      section.appendChild(el('h3', null, 'Words & subjects'));
      const chips = el('div', 'chip-list');
      for (const [token, weight] of tokens.slice(0, 60)) {
        const chip = el('span', 'interest-chip' + (weight < 0 ? ' is-negative' : ''));
        chip.append(document.createTextNode(`${token} ${weight > 0 ? '+' : ''}${weight.toFixed(1)}`));
        const rm = el('button', null, '×');
        rm.type = 'button';
        rm.setAttribute('aria-label', `Remove ${token}`);
        rm.addEventListener('click', () => L.removeInterest('token', token));
        chip.appendChild(rm);
        chips.appendChild(chip);
      }
      section.appendChild(chips);
      interestsBody.appendChild(section);
    }

    if (hidden.length) {
      const section = el('div', 'interest-section');
      section.appendChild(el('h3', null, 'Hidden images'));
      for (const id of hidden) {
        const rec = engine.recordById.get(id);
        const row = el('div', 'hidden-row');
        row.append(el('span', null, rec?.title || id));
        const restore = el('button', 'mini-btn', 'Restore');
        restore.type = 'button';
        restore.addEventListener('click', () => L.restoreHidden(id));
        row.appendChild(restore);
        section.appendChild(row);
      }
      interestsBody.appendChild(section);
    }
  }

  /* ---------------- data tools ---------------- */

  $('clearFavorites').addEventListener('click', () => {
    if (!L.favorites().length) return;
    if (window.confirm('Remove every favorite?')) {
      L.clearFavorites();
      showToast('Favorites cleared');
    }
  });

  $('resetInterests').addEventListener('click', () => {
    if (window.confirm('Reset interests and restore hidden images?')) {
      L.resetInterests();
      showToast('Taste reset');
    }
  });

  function addExplicitInterest() {
    const input = $('interestInput');
    const value = input.value.trim();
    if (!value) return;
    L.addInterest('token', value, 1);
    input.value = '';
    showToast(`Interest added · ${value.toLowerCase()}`);
  }

  $('interestAdd').addEventListener('click', addExplicitInterest);
  $('interestInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') addExplicitInterest();
  });

  $('exportLibrary').addEventListener('click', () => {
    const blob = new Blob([L.exportData()], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'infinite-archive-library.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    showToast('Library exported');
  });

  $('importLibrary').addEventListener('click', () => $('importFile').click());
  $('importFile').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      L.importData(await file.text());
      showToast('Library imported');
    } catch (err) {
      showToast('Could not import: ' + err.message);
    }
    e.target.value = '';
  });

  /* ---------------- hover actions ---------------- */

  const hoverCapable = window.matchMedia('(hover: hover)').matches;
  let hoveredRecord = null;
  let hoverTimer = null;

  function hideTileActions() {
    clearTimeout(hoverTimer);
    tileActions.hidden = true;
    hoveredRecord = null;
  }

  function hideTileActionsSoon() {
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(hideTileActions, 220);
  }

  function showTileActions(tile) {
    const entry = engine.rendered.get(tile.dataset.pos);
    if (!entry) return;
    hoveredRecord = entry.item.image;
    clearTimeout(hoverTimer);
    tileActions.hidden = false;
    const r = tile.getBoundingClientRect();
    const w = tileActions.offsetWidth;
    const h = tileActions.offsetHeight;
    tileActions.style.left = Math.min(window.innerWidth - w - 8, Math.max(8, r.right - w)) + 'px';
    tileActions.style.top = Math.min(window.innerHeight - h - 8, Math.max(8, r.top + 8)) + 'px';
    tileActions.querySelector('[data-act="fav"]').classList.toggle('is-on', L.isFavorite(hoveredRecord.id));
  }

  if (hoverCapable) {
    content.addEventListener('mouseover', (e) => {
      const tile = e.target.closest('.tile');
      if (tile) showTileActions(tile);
    });
    content.addEventListener('mouseout', (e) => {
      const tile = e.target.closest('.tile');
      if (!tile) return;
      const to = e.relatedTarget;
      if (to && (to.closest('#tileActions') || to.closest('.tile') === tile)) return;
      hideTileActionsSoon();
    });
    tileActions.addEventListener('mouseenter', () => clearTimeout(hoverTimer));
    tileActions.addEventListener('mouseleave', hideTileActionsSoon);
    stage.addEventListener('pointerdown', hideTileActions);
    stage.addEventListener('wheel', hideTileActions, { passive: true });
  }

  tileActions.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-act]');
    if (!btn || !hoveredRecord) return;
    doAction(btn.dataset.act, hoveredRecord);
    if (btn.dataset.act === 'fav') btn.classList.toggle('is-on', L.isFavorite(hoveredRecord.id));
  });

  function doAction(act, rec) {
    if (!rec) return;
    if (act === 'fav') {
      const on = L.toggleFavorite(rec);
      showToast(on ? 'Saved to favorites' : 'Removed from favorites');
    } else if (act === 'more') {
      L.like(rec);
      engine.boostSource(rec.sourceId);
      showToast(`More like this · ${rec.sourceName || 'archive'}`);
    } else if (act === 'less') {
      L.dislike(rec);
      const n = engine.refreshTiles((r) => L.isHidden(r.id) || L.weightFor(r) < 0.22);
      showToast('Less like this' + (n ? ` · ${n} tile${n === 1 ? '' : 's'} refreshed` : ''));
    }
  }

  /* ---------------- lightbox ---------------- */

  let lightboxOpen = false;
  let lastFocus = null;
  let lbList = [];
  let lbIndex = -1;
  let lbToken = 0;

  function visibleRecords() {
    const arr = [...engine.rendered.values()].map((entry) => ({
      rec: entry.item.image,
      x: entry.item.col,
      y: entry.item.y,
    }));
    arr.sort((a, b) => a.y - b.y || a.x - b.x);
    return arr.map((a) => a.rec);
  }

  function openLightbox(rec, list) {
    if (!rec) return;
    engine.stopDrift();
    hideTileActions();
    lastFocus = document.activeElement;
    lbList = (Array.isArray(list) && list.length ? list : visibleRecords()).filter((r) => r && r.id);
    if (!lbList.some((r) => r.id === rec.id)) lbList.unshift(rec);
    lbIndex = lbList.findIndex((r) => r.id === rec.id);
    lightboxOpen = true;
    lightbox.hidden = false;
    syncKeyboard();
    showRecord(rec);
    lbClose.focus();
  }

  async function showRecord(rec) {
    const token = ++lbToken;
    lbSource.textContent = rec.sourceName || 'Archive';
    lbTitle.textContent = rec.title || 'Untitled';
    lbCreator.textContent = rec.creator || '';
    lbCreator.hidden = !rec.creator;
    lbDate.textContent = rec.date || '—';
    lbMedium.textContent = rec.medium || '—';
    lbLicense.textContent = rec.license || 'Check source';
    lbDescription.textContent = rec.description || '';
    lbDescription.hidden = !rec.description;
    lbLink.href = rec.page || '#';
    lbLink.style.display = rec.page ? '' : 'none';
    lbFav.classList.toggle('is-on', L.isFavorite(rec.id));
    lbPrev.disabled = lbIndex <= 0;
    lbNext.disabled = lbIndex >= lbList.length - 1;
    lbImageLink.href = typeof rec.full === 'string' ? rec.full : rec.thumb;

    lbImage.classList.remove('is-loaded');
    lbImage.removeAttribute('src');
    lbImage.alt = rec.title || '';
    lbLoader.hidden = false;
    lbLoader.innerHTML = '<span class="spinner large" aria-hidden="true"></span>';

    lbImage.onload = () => {
      lbLoader.hidden = true;
      lbImage.classList.add('is-loaded');
    };
    lbImage.onerror = () => {
      lbLoader.hidden = false;
      lbLoader.innerHTML = '<span class="lb-fallback">Preview unavailable · open at source</span>';
    };

    let src = rec.full || rec.thumb;
    if (typeof src === 'function') {
      try {
        src = await src();
      } catch {
        src = rec.thumb;
      }
    }
    if (token !== lbToken) return;
    lbImage.src = src;
    lbImageLink.href = src;
  }

  function navigateLightbox(delta) {
    const next = lbIndex + delta;
    if (next < 0 || next >= lbList.length) return;
    lbIndex = next;
    showRecord(lbList[lbIndex]);
  }

  function closeLightbox() {
    if (!lightboxOpen) return;
    lightboxOpen = false;
    lightbox.hidden = true;
    lbImage.removeAttribute('src');
    syncKeyboard();
    if (lastFocus && lastFocus.isConnected) lastFocus.focus();
  }

  lbClose.addEventListener('click', closeLightbox);
  lightbox.querySelector('.lightbox-scrim').addEventListener('click', closeLightbox);
  lbPrev.addEventListener('click', () => navigateLightbox(-1));
  lbNext.addEventListener('click', () => navigateLightbox(1));

  lbFav.addEventListener('click', () => {
    const rec = lbList[lbIndex];
    if (!rec) return;
    const on = L.toggleFavorite(rec);
    lbFav.classList.toggle('is-on', on);
    showToast(on ? 'Saved to favorites' : 'Removed from favorites');
  });
  lbMore.addEventListener('click', () => doAction('more', lbList[lbIndex]));
  lbLess.addEventListener('click', () => doAction('less', lbList[lbIndex]));
  lbHide.addEventListener('click', () => {
    const rec = lbList[lbIndex];
    if (!rec) return;
    L.hide(rec);
    engine.refreshTiles((r) => L.isHidden(r.id));
    closeLightbox();
    showToast('Hidden · restore it from Interests');
  });
  lbCite.addEventListener('click', () => {
    const rec = lbList[lbIndex];
    if (!rec) return;
    const citation = [rec.creator || 'Unknown maker', `“${rec.title || 'Untitled'}”`, rec.date, rec.sourceName, rec.page]
      .filter(Boolean)
      .join('. ');
    copyText(citation).then((ok) => {
      if (ok) {
        showToast('Citation copied');
      } else {
        window.prompt('Copy citation', citation);
        showToast('Citation ready to copy');
      }
    });
  });

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return ok;
      } catch {
        return false;
      }
    }
  }

  lightbox.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    const focusable = lightbox.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  });

  function syncKeyboard() {
    engine.setKeyboardEnabled(!lightboxOpen && !panelOpen && !shortcutsOpen);
  }

  /* ---------------- search ---------------- */

  const runSearch = U.debounce(() => {
    const q = searchInput.value;
    engine.setQuery(q);
    if (q.trim()) L.addHistory(q.trim());
  }, 600);

  searchInput.addEventListener('input', () => {
    searchClear.hidden = !searchInput.value;
    runSearch();
  });

  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      runSearch.cancel();
      engine.setQuery(searchInput.value);
      if (searchInput.value.trim()) L.addHistory(searchInput.value.trim());
      searchInput.blur();
    } else if (e.key === 'Escape') {
      searchInput.value = '';
      searchClear.hidden = true;
      runSearch.cancel();
      engine.setQuery('');
      searchInput.blur();
    }
  });

  searchClear.addEventListener('click', () => {
    searchInput.value = '';
    searchClear.hidden = true;
    runSearch.cancel();
    engine.setQuery('');
    searchInput.focus();
  });

  function renderSearchHistory() {
    searchHistory.innerHTML = '';
    for (const q of L.state.history) {
      const option = document.createElement('option');
      option.value = q;
      searchHistory.appendChild(option);
    }
  }

  /* ---------------- controls ---------------- */

  $('zoomIn').addEventListener('click', () => engine.zoomBy(1.2));
  $('zoomOut').addEventListener('click', () => engine.zoomBy(1 / 1.2));
  $('homeBtn').addEventListener('click', () => engine.recenter());
  $('brand').addEventListener('click', (e) => {
    e.preventDefault();
    engine.recenter();
  });
  $('shuffleBtn').addEventListener('click', () => {
    engine.shuffle();
    showToast('Shuffled the field');
  });
  driftBtn.addEventListener('click', () => engine.setDrift(!engine.drift));

  function updateDrift(on) {
    driftBtn.classList.toggle('is-active', on);
    driftBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
  }

  /* drift speed */

  const driftSpeedInput = $('driftSpeed');
  const savedDriftSpeed = U.clamp(Number(U.store.get('driftSpeed', 1)) || 1, 0.25, 4);
  const syncDriftTrack = () => {
    const pct = ((Number(driftSpeedInput.value) / 100 - 0.25) / (4 - 0.25)) * 100;
    driftSpeedInput.style.setProperty('--fill', `${U.clamp(pct, 0, 100)}%`);
  };
  driftSpeedInput.value = String(Math.round(savedDriftSpeed * 100));
  syncDriftTrack();
  engine.setDriftSpeed(savedDriftSpeed);
  driftSpeedInput.addEventListener('input', () => {
    const v = U.clamp(Number(driftSpeedInput.value) / 100, 0.25, 4);
    engine.setDriftSpeed(v);
    U.store.set('driftSpeed', v);
    syncDriftTrack();
  });

  /* color filter */

  const PRESET_COLORS = [
    '#8c2f2f', '#c46a3b', '#d9a441', '#7a8c4f',
    '#3e6b4f', '#3a6e8c', '#274a72', '#5b4a7a',
    '#7a3b5e', '#b5a28c', '#2f2a26', '#e8e2d4',
  ];
  const colorBtn = $('colorBtn');
  const colorPop = $('colorPop');
  const swatches = $('swatches');
  const colorCustom = $('colorCustom');
  const colorClear = $('colorClear');
  const colorDot = $('colorDot');
  let activeColor = null;
  const savedColor = U.store.get('colorFilter', null);
  if (typeof savedColor === 'string' && /^#[0-9a-f]{6}$/i.test(savedColor)) activeColor = savedColor.toLowerCase();

  for (const hex of PRESET_COLORS) {
    const b = el('button', 'swatch');
    b.type = 'button';
    b.style.setProperty('--swatch', hex);
    b.dataset.color = hex;
    b.title = hex.toUpperCase();
    b.setAttribute('role', 'option');
    b.addEventListener('click', () => setColor(activeColor === hex ? null : hex));
    swatches.append(b);
  }

  function setColor(hex) {
    activeColor = hex;
    U.store.set('colorFilter', hex);
    engine.setColorFilter(hex);
    updateColorUI();
    showToast(hex ? `Tuning the field toward ${hex.toUpperCase()}` : 'Color filter cleared');
  }

  function updateColorUI() {
    for (const b of swatches.querySelectorAll('.swatch')) {
      const on = b.dataset.color === activeColor;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    }
    colorBtn.classList.toggle('is-active', !!activeColor);
    colorDot.hidden = !activeColor;
    if (activeColor) {
      colorDot.style.background = activeColor;
      colorCustom.value = activeColor;
    }
  }

  colorBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = colorPop.hidden;
    colorPop.hidden = !open;
    colorBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  });
  colorCustom.addEventListener('input', () => setColor(colorCustom.value.toLowerCase()));
  colorClear.addEventListener('click', () => setColor(null));
  document.addEventListener('click', (e) => {
    if (!colorPop.hidden && !colorPop.contains(e.target) && e.target !== colorBtn) {
      colorPop.hidden = true;
      colorBtn.setAttribute('aria-expanded', 'false');
    }
  });
  engine.setColorFilter(activeColor);
  updateColorUI();

  let zen = false;
  function setZen(on) {
    zen = on;
    document.body.classList.toggle('zen', on);
    zenExit.hidden = !on;
    zenBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    if (on) {
      hideTileActions();
      hideHint();
      showToast('Focus mode · press Esc to leave');
    }
  }
  zenBtn.addEventListener('click', () => setZen(!zen));
  zenExit.addEventListener('click', () => setZen(false));

  let shortcutsOpen = false;
  function setShortcuts(on) {
    shortcutsOpen = on;
    shortcuts.hidden = !on;
    syncKeyboard();
    if (on) shortcutsClose.focus();
  }
  shortcutsClose.addEventListener('click', () => setShortcuts(false));
  shortcuts.querySelector('.shortcuts-scrim').addEventListener('click', () => setShortcuts(false));

  /* ---------------- hint ---------------- */

  let hintTimer = setTimeout(hideHint, 7500);

  function hideHint() {
    if (hint.classList.contains('is-hidden')) return;
    hint.classList.add('is-hidden');
    clearTimeout(hintTimer);
  }

  ['pointerdown', 'wheel', 'keydown'].forEach((type) => {
    window.addEventListener(type, hideHint, { passive: true });
  });

  /* ---------------- toast ---------------- */

  let toastTimer = null;

  function showToast(msg) {
    toast.textContent = msg;
    toast.hidden = false;
    requestAnimationFrame(() => toast.classList.add('is-visible'));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.classList.remove('is-visible');
      setTimeout(() => (toast.hidden = true), 260);
    }, 2600);
  }

  /* ---------------- global keys ---------------- */

  window.addEventListener('keydown', (e) => {
    const tag = (e.target && e.target.tagName) || '';
    const typing = tag === 'INPUT' || tag === 'TEXTAREA' || e.target.isContentEditable;

    if (e.key === 'Escape') {
      if (shortcutsOpen) setShortcuts(false);
      else if (lightboxOpen) closeLightbox();
      else if (panelOpen) setPanel(false);
      else if (zen) setZen(false);
      return;
    }

    if (lightboxOpen) {
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        navigateLightbox(-1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        navigateLightbox(1);
      } else if (!typing && (e.key === 'f' || e.key === 'F')) {
        e.preventDefault();
        lbFav.click();
      } else if (!typing && (e.key === 'm' || e.key === 'M')) {
        e.preventDefault();
        doAction('more', lbList[lbIndex]);
      } else if (!typing && (e.key === 'l' || e.key === 'L')) {
        e.preventDefault();
        doAction('less', lbList[lbIndex]);
      }
      return;
    }

    if (typing) return;
    if (shortcutsOpen) return;

    if (e.key === '?') {
      e.preventDefault();
      setShortcuts(!shortcutsOpen);
    } else if (e.key === '/') {
      e.preventDefault();
      searchInput.focus();
      searchInput.select();
    } else if (e.key === 's' || e.key === 'S') {
      if (!panelOpen) {
        engine.shuffle();
        showToast('Shuffled the field');
      }
    } else if (e.key === 'c' || e.key === 'C') {
      setPanel(!panelOpen);
    } else if (e.key === 'd' || e.key === 'D') {
      engine.setDrift(!engine.drift);
    } else if (e.key === 'z' || e.key === 'Z') {
      setZen(!zen);
    }
  });

  /* ---------------- library reactions ---------------- */

  function refreshActionStates() {
    if (lightboxOpen && lbList[lbIndex]) lbFav.classList.toggle('is-on', L.isFavorite(lbList[lbIndex].id));
    if (!tileActions.hidden && hoveredRecord) {
      tileActions.querySelector('[data-act="fav"]').classList.toggle('is-on', L.isFavorite(hoveredRecord.id));
    }
  }

  L.onChange((kind) => {
    if (kind === 'favorites') {
      renderFavorites();
      refreshActionStates();
    } else if (kind === 'interests') {
      renderInterests();
    } else if (kind === 'history') {
      renderSearchHistory();
    }
  });

  /* ---------------- start ---------------- */

  setTab('collections');
  renderFavorites();
  renderInterests();
  renderSearchHistory();
  searchClear.hidden = !searchInput.value;
  updateStatus(engine.stats());
})();
