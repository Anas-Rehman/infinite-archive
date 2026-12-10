/* ============================================================
   Infinite Archive · personal library
   ------------------------------------------------------------
   Favorites, interests and hidden images, persisted locally.
   Interests are simple affinities for collections and for the
   words that appear in an image's title / medium / maker. The
   engine asks weightFor(record) when choosing what to place.
   ============================================================ */
(function () {
  'use strict';

  const IA = window.IA;
  const U = IA.util;
  const clamp = U.clamp;

  const STORAGE_KEY = 'library';
  const saved = U.store.get(STORAGE_KEY, null) || {};

  const state = {
    favorites: new Map(),
    interests: {
      sources: Object.assign({}, saved.interests && saved.interests.sources),
      tokens: Object.assign({}, saved.interests && saved.interests.tokens),
    },
    hidden: new Set(Array.isArray(saved.hidden) ? saved.hidden : []),
    history: Array.isArray(saved.history) ? saved.history : [],
  };
  for (const rec of saved.favorites || []) {
    if (rec && rec.id) state.favorites.set(rec.id, rec);
  }

  const listeners = new Set();

  function onChange(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function emit(kind) {
    for (const fn of listeners) fn(kind);
  }

  const STOP = new Set(
    ('the a an and or of in on at to for from with by is are was were be been being this that these those ' +
      'his her its their our your my as no not unknown untitled artist maker museum collection gift ' +
      'image photo photograph portrait view art artwork work works').split(' ')
  );

  function tokensFor(rec) {
    if (rec._tokens) return rec._tokens;
    const text = [rec.title, rec.medium, rec.creator, rec.description]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    const words = text
      .replace(/[^a-z0-9\s-]/g, ' ')
      .split(/[\s-]+/)
      .filter((w) => w.length >= 3 && w.length <= 22 && !STOP.has(w) && !/^\d+$/.test(w));
    const unique = [...new Set(words)].slice(0, 14);
    rec._tokens = unique;
    return unique;
  }

  function sourceWeight(id) {
    return state.interests.sources[id] || 0;
  }

  function tokenWeight(token) {
    return state.interests.tokens[token] || 0;
  }

  function weightFor(rec) {
    if (!rec) return 1;
    if (state.hidden.has(rec.id)) return 0.02;
    let w = 1;
    w += sourceWeight(rec.sourceId) * 1.6;
    let t = 0;
    for (const token of tokensFor(rec)) t += tokenWeight(token);
    w += t * 0.22;
    return clamp(w, 0.02, 12);
  }

  function like(rec, strength = 1) {
    if (!rec) return;
    const sid = rec.sourceId;
    if (sid) {
      state.interests.sources[sid] = clamp((state.interests.sources[sid] || 0) + strength, -6, 6);
    }
    for (const token of tokensFor(rec).slice(0, 8)) {
      state.interests.tokens[token] = clamp((state.interests.tokens[token] || 0) + strength * 0.45, -4, 4);
    }
    state.hidden.delete(rec.id);
    save();
    emit('interests');
  }

  function dislike(rec, strength = 1) {
    if (!rec) return;
    const sid = rec.sourceId;
    if (sid) {
      state.interests.sources[sid] = clamp((state.interests.sources[sid] || 0) - strength, -6, 6);
    }
    for (const token of tokensFor(rec).slice(0, 8)) {
      state.interests.tokens[token] = clamp((state.interests.tokens[token] || 0) - strength * 0.45, -4, 4);
    }
    state.hidden.add(rec.id);
    save();
    emit('interests');
  }

  function hide(rec) {
    if (!rec) return;
    state.hidden.add(rec.id);
    save();
    emit('interests');
  }

  function restoreHidden(id) {
    state.hidden.delete(id);
    save();
    emit('interests');
  }

  function isHidden(id) {
    return state.hidden.has(id);
  }

  function sanitize(rec) {
    const copy = {};
    for (const [k, v] of Object.entries(rec)) {
      if (k.startsWith('_') || typeof v === 'function') continue;
      copy[k] = v;
    }
    copy.full = typeof rec.full === 'string' ? rec.full : rec.thumb;
    delete copy.imageBroken;
    return copy;
  }

  function toggleFavorite(rec) {
    if (!rec) return false;
    if (state.favorites.has(rec.id)) {
      state.favorites.delete(rec.id);
    } else {
      state.favorites.set(rec.id, sanitize(rec));
    }
    save();
    emit('favorites');
    return state.favorites.has(rec.id);
  }

  function removeFavorite(id) {
    state.favorites.delete(id);
    save();
    emit('favorites');
  }

  function isFavorite(id) {
    return state.favorites.has(id);
  }

  function favorites() {
    return [...state.favorites.values()];
  }

  function addHistory(query) {
    const q = String(query || '').trim();
    if (!q) return;
    state.history = [q, ...state.history.filter((x) => x !== q)].slice(0, 16);
    save();
    emit('history');
  }

  function removeInterest(kind, key) {
    if (kind === 'source') delete state.interests.sources[key];
    else delete state.interests.tokens[key];
    save();
    emit('interests');
  }

  function addInterest(kind, key, strength = 1) {
    const name = String(key || '').trim().toLowerCase();
    if (!name) return;
    if (kind === 'source') {
      state.interests.sources[name] = clamp((state.interests.sources[name] || 0) + strength, -6, 6);
    } else {
      state.interests.tokens[name] = clamp((state.interests.tokens[name] || 0) + strength, -4, 4);
    }
    save();
    emit('interests');
  }

  function resetInterests() {
    state.interests = { sources: {}, tokens: {} };
    state.hidden.clear();
    save();
    emit('interests');
  }

  function clearFavorites() {
    state.favorites.clear();
    save();
    emit('favorites');
  }

  function exportData() {
    return JSON.stringify(
      {
        app: 'Infinite Archive',
        exported: new Date().toISOString(),
        favorites: favorites(),
        interests: state.interests,
        hidden: [...state.hidden],
        history: state.history,
      },
      null,
      2
    );
  }

  function importData(text) {
    const data = JSON.parse(text);
    if (!data || typeof data !== 'object') throw new Error('Not a library file');
    if (Array.isArray(data.favorites)) {
      state.favorites.clear();
      for (const rec of data.favorites) if (rec && rec.id) state.favorites.set(rec.id, sanitize(rec));
    }
    if (data.interests && typeof data.interests === 'object') {
      state.interests.sources = Object.assign({}, data.interests.sources);
      state.interests.tokens = Object.assign({}, data.interests.tokens);
    }
    if (Array.isArray(data.hidden)) state.hidden = new Set(data.hidden);
    if (Array.isArray(data.history)) state.history = data.history.slice(0, 16);
    save();
    emit('interests');
    emit('favorites');
    emit('history');
  }

  function save() {
    U.store.set(STORAGE_KEY, {
      favorites: favorites().slice(0, 600),
      interests: state.interests,
      hidden: [...state.hidden].slice(0, 800),
      history: state.history.slice(0, 16),
    });
  }

  function interestCount() {
    return (
      Object.keys(state.interests.sources).length +
      Object.keys(state.interests.tokens).length +
      state.hidden.size
    );
  }

  IA.library = {
    state,
    onChange,
    tokensFor,
    weightFor,
    like,
    dislike,
    hide,
    isHidden,
    restoreHidden,
    toggleFavorite,
    removeFavorite,
    isFavorite,
    favorites,
    addHistory,
    removeInterest,
    addInterest,
    resetInterests,
    clearFavorites,
    exportData,
    importData,
    interestCount,
    save,
  };
})();
