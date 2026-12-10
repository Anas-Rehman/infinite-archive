/* ============================================================
   Infinite Archive · shared utilities
   ============================================================ */
(function () {
  'use strict';

  const IA = (window.IA = window.IA || {});

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  function hashString(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const pick = (arr, seed) => {
    if (!arr || arr.length === 0) return undefined;
    if (seed === undefined) return arr[Math.floor(Math.random() * arr.length)];
    return arr[hashString(String(seed)) % arr.length];
  };

  const stripHtml = (s) =>
    String(s == null ? '' : s)
      .replace(/<[^>]*>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/\s+/g, ' ')
      .trim();

  const truncate = (s, n) => {
    const t = String(s || '');
    return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t;
  };

  const fmt = (n) => {
    if (!Number.isFinite(n)) return '0';
    if (n < 1000) return String(n);
    if (n < 1e6) return (n / 1e3).toFixed(n < 1e4 ? 1 : 0).replace(/\.0$/, '') + 'k';
    return (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
  };

  const pad2 = (n) => String(n).padStart(2, '0');

  const debounce = (fn, ms) => {
    let t = null;
    const wrapped = (...args) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...args), ms);
    };
    wrapped.cancel = () => clearTimeout(t);
    return wrapped;
  };

  const sleep = (ms, signal) =>
    new Promise((resolve, reject) => {
      const t = setTimeout(resolve, ms);
      if (signal) {
        if (signal.aborted) {
          clearTimeout(t);
          reject(new DOMException('Aborted', 'AbortError'));
          return;
        }
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(t);
            reject(new DOMException('Aborted', 'AbortError'));
          },
          { once: true }
        );
      }
    });

  class HttpError extends Error {
    constructor(message, status, url) {
      super(message);
      this.name = 'HttpError';
      this.status = status;
      this.url = url;
    }
  }

  async function requestJSON(url, opts) {
    const { signal, headers = {}, timeout = 18000 } = opts;
    const ctrl = new AbortController();
    const onAbort = () => ctrl.abort();
    if (signal) {
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      signal.addEventListener('abort', onAbort, { once: true });
    }
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ctrl.abort();
    }, timeout);
    try {
      const res = await fetch(url, {
        signal: ctrl.signal,
        headers,
        mode: 'cors',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      });
      if (!res.ok) {
        throw new HttpError(`HTTP ${res.status}`, res.status, url);
      }
      return await res.json();
    } catch (err) {
      if (err.name === 'AbortError') {
        if (timedOut) throw new HttpError('Request timed out', 0, url);
        throw err;
      }
      if (err instanceof HttpError) throw err;
      throw new HttpError(err.message || 'Network request failed', 0, url);
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }

  // Some institutions send no CORS headers (or Cloudflare-block browsers), so
  // these hosts get a public CORS proxy as a fallback after a direct failure.
  const PROXY_HOSTS = new Set(['www.loc.gov', 'commons.wikimedia.org', 'api.artic.edu']);
  // jina reader passes the raw body through with x-return-format: text
  const PROXIES = [
    (url) => ({ url: 'https://r.jina.ai/' + url, headers: { 'x-return-format': 'text' } }),
    (url) => ({ url: 'https://api.allorigins.win/raw?url=' + encodeURIComponent(url), headers: {} }),
  ];

  async function getJSON(url, opts = {}) {
    try {
      return await requestJSON(url, opts);
    } catch (err) {
      let host = '';
      try { host = new URL(url, window.location.href).hostname; } catch { /* bad url */ }
      const networkish =
        err instanceof HttpError && (err.status === 0 || err.status === 403 || err.status === 451);
      if (!networkish || opts.noProxy || !PROXY_HOSTS.has(host)) throw err;
      let lastErr = err;
      for (const make of PROXIES) {
        const p = make(url);
        try {
          return await requestJSON(p.url, Object.assign({}, opts, {
            headers: Object.assign({}, opts.headers, p.headers),
            timeout: Math.max(opts.timeout || 18000, 25000),
          }));
        } catch (proxyErr) {
          lastErr = proxyErr;
        }
      }
      throw lastErr;
    }
  }

  const PALETTE = [
    '#d8ccba', '#c5d0cb', '#d7c4bf', '#c9c6b6', '#c5cbd5',
    '#dbd1c1', '#bdc8c1', '#d1c6ce', '#cbc2b2', '#c0c9c7',
    '#d6c8c8', '#c8cbb9', '#cec4ae', '#bfc6bd', '#d4cbc4',
  ];

  const tileColor = (id) => PALETTE[hashString(String(id)) % PALETTE.length];

  const RATIOS = [0.62, 0.74, 0.86, 1, 1.16, 1.34, 1.55];

  function heightFor(id, width, height, colWidth) {
    let ratio;
    if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
      ratio = clamp(height / width, 0.42, 2.1);
    } else {
      ratio = RATIOS[hashString(String(id)) % RATIOS.length];
    }
    return Math.round(clamp(colWidth * ratio, 110, 620));
  }

  const store = {
    get(key, fallback) {
      try {
        const raw = localStorage.getItem('infinite-archive:' + key);
        return raw === null ? fallback : JSON.parse(raw);
      } catch {
        return fallback;
      }
    },
    set(key, value) {
      try {
        localStorage.setItem('infinite-archive:' + key, JSON.stringify(value));
      } catch {
        /* private mode, quota, etc. */
      }
    },
    remove(key) {
      try {
        localStorage.removeItem('infinite-archive:' + key);
      } catch {
        /* ignore */
      }
    },
  };

  const titleCase = (s) =>
    String(s || '')
      .replace(/[_-]+/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase())
      .trim();

  IA.util = {
    clamp,
    hashString,
    mulberry32,
    pick,
    stripHtml,
    truncate,
    fmt,
    pad2,
    debounce,
    sleep,
    getJSON,
    HttpError,
    tileColor,
    heightFor,
    store,
    titleCase,
  };
})();
