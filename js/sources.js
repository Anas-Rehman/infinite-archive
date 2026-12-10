/* ============================================================
   Infinite Archive · collection adapters
   ------------------------------------------------------------
   Every adapter exposes:
     id, name, group, home, description
     searchable    – understands the global query
     requiresKey   – needs a personal API key
     weight        – how often it gets a turn in the mix
     queries       – discovery topics used when there is no query
     fetch({ query, cursor, key, signal, limit })
       -> { items, cursor, exhausted }
   An item is a normalized record:
     { id, title, creator, date, medium, thumb, full, page,
       license, width, height, description, credit }
   ============================================================ */
(function () {
  'use strict';

  const IA = window.IA;
  const U = IA.util;
  const { getJSON, pick, stripHtml, truncate, titleCase } = U;
  const enc = encodeURIComponent;

  const SOURCES = [];

  function define(def) {
    SOURCES.push(def);
    return def;
  }

  const topic = (query, queries, seed) => query || pick(queries, seed);

  const cleanTitle = (t, fallback = 'Untitled') => {
    const s = stripHtml(t);
    return s || fallback;
  };

  // Wikimedia thumbnails encode their width in the path: .../640px-Name.jpg
  function largerThumb(url) {
    if (!url) return url;
    return url.replace(/\/(\d+)px-/, '/1600px-');
  }

  function imageLike(url) {
    return typeof url === 'string' && /\.(jpe?g|png|gif|webp|tiff?|jp2)(\?|$)/i.test(url);
  }

  /* ---------------- Art Institute of Chicago ---------------- */
  define({
    id: 'aic',
    name: 'Art Institute of Chicago',
    group: 'Museums',
    home: 'https://www.artic.edu/collection',
    description: 'Paintings, prints, photographs and objects from Chicago.',
    searchable: true,
    weight: 2,
    queries: ['landscape', 'portrait', 'flowers', 'japan', 'architecture', 'textile', 'still life', 'animals'],
    async fetch({ query, cursor, signal, limit = 36 }) {
      const page = cursor.page || 1;
      const params = new URLSearchParams({
        page: String(page),
        limit: String(limit),
        fields: 'id,title,image_id,is_public_domain,thumbnail,artist_display,date_display,medium_display,department_title,color',
      });
      if (query) params.set('q', query);
      else params.set('query[term][is_public_domain]', 'true');
      const url = `https://api.artic.edu/api/v1/artworks?${params.toString()}`;
      const data = await getJSON(url, { signal });
      const items = (data.data || [])
        .filter((x) => x.image_id)
        .map((x) => ({
          id: `aic:${x.id}`,
          title: cleanTitle(x.title),
          creator: stripHtml(x.artist_display) || 'Unknown maker',
          date: stripHtml(x.date_display),
          medium: stripHtml(x.medium_display),
          thumb: `https://www.artic.edu/iiif/2/${x.image_id}/full/600,/0/default.jpg`,
          full: `https://www.artic.edu/iiif/2/${x.image_id}/full/1400,/0/default.jpg`,
          page: `https://www.artic.edu/artworks/${x.id}`,
          license: x.is_public_domain ? 'Public domain' : 'See source',
          description: stripHtml(x.department_title),
          color: x.color || null,
        }));
      const totalPages = data.pagination?.total_pages || 1;
      return {
        items,
        cursor: { page: page >= totalPages ? 1 : page + 1 },
        exhausted: false,
      };
    },
  });

  /* ---------------- Cleveland Museum of Art ---------------- */
  define({
    id: 'cleveland',
    name: 'Cleveland Museum of Art',
    group: 'Museums',
    home: 'https://www.clevelandart.org/art/collection',
    description: 'Open-access highlights, all released under CC0.',
    searchable: true,
    weight: 2,
    queries: ['painting', 'sculpture', 'print', 'photograph', 'textile', 'ceramic', 'landscape', 'portrait'],
    async fetch({ query, cursor, signal, limit = 32 }) {
      const skip = cursor.skip || 0;
      const params = new URLSearchParams({ has_image: '1', limit: String(limit), skip: String(skip) });
      if (query) params.set('q', query);
      const url = `https://openaccess-api.clevelandart.org/api/artworks/?${params.toString()}`;
      const data = await getJSON(url, { signal });
      const items = (data.data || [])
        .filter((x) => x.share_license_status === 'CC0' && x.images?.web?.url)
        .map((x) => ({
          id: `cleveland:${x.id}`,
          title: cleanTitle(x.title),
          creator: x.creators?.[0]?.description || 'Unknown maker',
          date: x.creation_date || '',
          medium: x.technique || x.type || '',
          thumb: x.images.web.url,
          full: x.images.print?.url || x.images.web.url,
          page: x.url || `https://www.clevelandart.org/art/${x.accession_number}`,
          license: 'CC0',
          width: Number(x.images.web.width) || undefined,
          height: Number(x.images.web.height) || undefined,
          description: stripHtml(x.tombstone).slice(0, 260),
        }));
      const total = data.info?.total || 0;
      const next = skip + limit;
      return {
        items,
        cursor: { skip: total && next >= total ? 0 : next },
        exhausted: false,
      };
    },
  });

  /* ---------------- The Metropolitan Museum of Art ---------------- */
  define({
    id: 'met',
    name: 'The Metropolitan Museum',
    group: 'Museums',
    home: 'https://www.metmuseum.org/art/collection',
    description: 'Five thousand years of art, mostly public-domain images.',
    searchable: true,
    weight: 1,
    queries: ['flowers', 'portrait', 'landscape', 'armor', 'egypt', 'japan', 'textile', 'horse', 'cat', 'pattern'],
    async fetch({ query, cursor, signal }) {
      const offset = cursor.offset || 0;
      const q = topic(query, this.queries, cursor.page || 1);
      const searchUrl = `https://collectionapi.metmuseum.org/public/collection/v1.1/search?q=${enc(q)}&hasImages=true&offset=${offset}&limit=32`;
      const found = await getJSON(searchUrl, { signal });
      const ids = (found.objectIDs || []).slice(0, 24);
      // The Met throttles bursts without CORS headers, so a 24-wide Promise.all
      // reads as a cross-origin failure. Small batches keep the source alive.
      const objects = [];
      for (let i = 0; i < ids.length; i += 6) {
        const chunk = ids.slice(i, i + 6);
        objects.push(
          ...(await Promise.all(
            chunk.map((id) =>
              getJSON(`https://collectionapi.metmuseum.org/public/collection/v1/objects/${id}`, { signal })
                .catch(() => null)
            )
          ))
        );
        if (i + 6 < ids.length) await new Promise((r) => setTimeout(r, 80));
      }
      const items = objects
        .filter((o) => o && o.isPublicDomain && o.primaryImageSmall)
        .map((o) => ({
          id: `met:${o.objectID}`,
          title: cleanTitle(o.title),
          creator: o.artistDisplayName || o.culture || 'Unknown maker',
          date: o.objectDate || '',
          medium: o.medium || '',
          thumb: o.primaryImageSmall,
          full: o.primaryImage || o.primaryImageSmall,
          page: o.objectURL,
          license: 'Public domain (CC0)',
          description: [o.department, o.classification].filter(Boolean).join(' · '),
          color: o.color || null,
        }));
      const total = found.total || 0;
      const next = offset + 32;
      return {
        items,
        cursor: { offset: total && next >= total ? 0 : next, page: (cursor.page || 1) + 1 },
        exhausted: false,
      };
    },
  });

  /* ---------------- Wikimedia Commons ---------------- */
  define({
    id: 'wikimedia',
    name: 'Wikimedia Commons',
    group: 'Aggregators',
    home: 'https://commons.wikimedia.org/',
    description: 'The enormous commons: art, maps, plates, photos, textures.',
    searchable: true,
    weight: 3,
    queries: [
      'public domain painting', 'botanical illustration', 'vintage photograph',
      'engraving', 'texture pattern', 'antique map', 'natural history illustration',
      'manuscript', 'poster art', 'architecture photograph', 'ornament',
    ],
    async fetch({ query, cursor, signal, limit = 40 }) {
      const page = cursor.page || 1;
      const q = topic(query, this.queries, page);
      const params = new URLSearchParams({
        action: 'query',
        format: 'json',
        origin: '*',
        generator: 'search',
        gsrnamespace: '6',
        gsrsearch: `${q} filetype:bitmap`,
        gsrlimit: String(limit),
        prop: 'imageinfo',
        iiprop: 'url|size|extmetadata',
        iiurlwidth: '640',
      });
      if (cursor.cont) {
        for (const [k, v] of Object.entries(cursor.cont)) params.set(k, v);
      }
      const data = await getJSON(`https://commons.wikimedia.org/w/api.php?${params.toString()}`, { signal });
      const pages = data.query?.pages || {};
      const items = [];
      for (const p of Object.values(pages)) {
        const info = p.imageinfo?.[0];
        if (!info || !info.thumburl) continue;
        const meta = info.extmetadata || {};
        const val = (k) => stripHtml(meta[k]?.value || '');
        items.push({
          id: `wikimedia:${p.pageid}`,
          title: cleanTitle(val('ObjectName') || p.title.replace(/^File:/, '')),
          creator: val('Artist') || 'Unknown maker',
          date: val('DateTimeOriginal') || '',
          medium: val('Medium') || '',
          thumb: info.thumburl,
          full: largerThumb(info.thumburl) || info.url || info.thumburl,
          page: info.descriptionurl || `https://commons.wikimedia.org/?curid=${p.pageid}`,
          license: val('LicenseShortName') || 'Free license',
          width: info.width,
          height: info.height,
          description: truncate(val('ImageDescription'), 260),
          credit: val('Credit'),
        });
      }
      return {
        items,
        cursor: { cont: data.continue || null, page: page + 1 },
        exhausted: false,
      };
    },
  });

  /* ---------------- Internet Archive ---------------- */
  const IA_DISCOVERY = [
    'collection:bookimages',
    'collection:smithsonian',
    'collection:library_of_congress',
    'mediatype:image AND subject:illustration',
    'mediatype:image AND subject:poster',
    'mediatype:image AND subject:map',
  ];

  async function archiveFull(identifier) {
    const meta = await getJSON(`https://archive.org/metadata/${enc(identifier)}`);
    const files = (meta.files || []).filter(
      (f) =>
        /\.(jpe?g|png)$/i.test(f.name || '') &&
        !/_thumb\.(jpe?g|png)$/i.test(f.name) &&
        f.format !== 'JPEG Thumb' &&
        f.format !== 'Item Tile'
    );
    files.sort((a, b) => Number(b.size || 0) - Number(a.size || 0));
    const f = files[0];
    if (!f) return `https://archive.org/services/img/${enc(identifier)}`;
    return `https://archive.org/download/${enc(identifier)}/${String(f.name).split('/').map(enc).join('/')}`;
  }

  define({
    id: 'archive',
    name: 'Internet Archive',
    group: 'Libraries & Archives',
    home: 'https://archive.org/',
    description: 'Book illustrations, ephemera, maps and scanned history.',
    searchable: true,
    weight: 3,
    queries: IA_DISCOVERY,
    async fetch({ query, cursor, signal, limit = 40 }) {
      const page = cursor.page || 1;
      const q = query ? `(${query}) AND mediatype:image` : pick(IA_DISCOVERY, page);
      const params = new URLSearchParams({ q, rows: String(limit), page: String(page), output: 'json' });
      for (const f of ['identifier', 'title', 'creator', 'year', 'collection']) params.append('fl[]', f);
      params.append('sort[]', 'addeddate desc');
      const url = `https://archive.org/advancedsearch.php?${params.toString()}`;
      const data = await getJSON(url, { signal });
      const docs = data.response?.docs || [];
      const items = docs
        .filter((d) => d.identifier)
        .map((d) => ({
          id: `archive:${d.identifier}`,
          title: cleanTitle(d.title, titleCase(d.identifier)),
          creator: Array.isArray(d.creator) ? d.creator[0] : d.creator || 'Internet Archive contributor',
          date: d.year ? String(d.year) : '',
          medium: 'Digitized material',
          thumb: `https://archive.org/services/img/${enc(d.identifier)}`,
          full: () => archiveFull(d.identifier),
          page: `https://archive.org/details/${enc(d.identifier)}`,
          license: 'Check item',
          description: Array.isArray(d.collection) ? d.collection.slice(0, 3).join(' · ') : d.collection || '',
        }));
      const total = data.response?.numFound || 0;
      const maxPage = Math.min(100, Math.ceil(total / limit) || 1);
      return {
        items,
        cursor: { page: page >= maxPage ? 1 : page + 1 },
        exhausted: false,
      };
    },
  });

  /* ---------------- Openverse ---------------- */
  define({
    id: 'openverse',
    name: 'Openverse',
    group: 'Aggregators',
    home: 'https://openverse.org/',
    description: 'CC0 and public-domain images indexed from the whole web.',
    searchable: true,
    weight: 2,
    queries: ['pattern', 'texture', 'botanical', 'vintage', 'illustration', 'ornament', 'landscape', 'flower'],
    async fetch({ query, cursor, signal, limit = 30 }) {
      const page = cursor.page || 1;
      const q = topic(query, this.queries, page);
      const pageSize = Math.min(limit, 20); // anonymous Openverse requests are capped at 20
      const url = `https://api.openverse.org/v1/images/?q=${enc(q)}&license=cc0,pdm&page_size=${pageSize}&page=${page}`;
      const data = await getJSON(url, { signal });
      const items = (data.results || [])
        .filter((x) => x.thumbnail || x.url)
        .map((x) => ({
          id: `openverse:${x.id}`,
          title: cleanTitle(x.title),
          creator: x.creator || 'Unknown',
          date: '',
          medium: x.source ? `via ${x.source}` : '',
          thumb: x.thumbnail || x.url,
          full: x.url || x.thumbnail,
          page: x.foreign_landing_url || x.detail_url,
          license: x.license === 'pdm' ? 'Public Domain Mark' : x.license === 'cc0' ? 'CC0' : (x.license || 'Check source'),
          width: x.width,
          height: x.height,
          description: truncate(stripHtml(x.attribution), 220),
        }));
      const totalPages = data.page_count || 1;
      return {
        items,
        cursor: { page: page >= totalPages ? 1 : page + 1 },
        exhausted: false,
      };
    },
  });

  /* ---------------- Library of Congress ---------------- */
  const LOC_KINDS = ['photos', 'maps', 'pictures'];
  const LOC_QUERIES = ['poster', 'portrait', 'landscape', 'architecture', 'map', 'illustration', 'vintage'];

  define({
    id: 'loc',
    name: 'Library of Congress',
    group: 'Libraries & Archives',
    home: 'https://www.loc.gov/',
    description: 'Photographs, maps, posters and prints from the US national library.',
    searchable: true,
    weight: 2,
    queries: LOC_QUERIES,
    async fetch({ query, cursor, signal, limit = 40 }) {
      const page = cursor.page || 1;
      const kind = pick(LOC_KINDS, page);
      const q = topic(query, LOC_QUERIES, page);
      const url = `https://www.loc.gov/${kind}/?q=${enc(q)}&fo=json&c=${limit}&sp=${page}`;
      const data = await getJSON(url, { signal });
      const items = (data.results || [])
        .map((r) => {
          const imgs = (Array.isArray(r.image_url) ? r.image_url : []).filter(imageLike);
          if (!imgs.length) return null;
          return {
            id: `loc:${r.id}`,
            title: cleanTitle(r.title),
            creator: stripHtml(Array.isArray(r.contributor) ? r.contributor[0] : r.contributor) || 'Library of Congress',
            date: r.date || '',
            medium: stripHtml(Array.isArray(r.original_format) ? r.original_format[0] : r.original_format) || '',
            thumb: imgs[0],
            full: imgs[imgs.length - 1],
            page: r.url || `https://www.loc.gov/item/${r.id}/`,
            license: 'No known restrictions (check item)',
            description: truncate(stripHtml(Array.isArray(r.description) ? r.description[0] : r.description), 240),
          };
        })
        .filter(Boolean);
      const totalPages = data.pagination?.of || 1;
      return {
        items,
        cursor: { page: page >= totalPages ? 1 : page + 1 },
        exhausted: false,
      };
    },
  });

  /* ---------------- NASA Image Library ---------------- */
  define({
    id: 'nasa',
    name: 'NASA Image Library',
    group: 'Science & Nature',
    home: 'https://images.nasa.gov/',
    description: 'Space, Earth, rockets, nebulae and gorgeous cosmic textures.',
    searchable: true,
    weight: 1,
    queries: ['nebula', 'earth', 'galaxy', 'mars', 'texture', 'saturn', 'aurora', 'moon'],
    async fetch({ query, cursor, signal, limit = 40 }) {
      const page = cursor.page || 1;
      const q = topic(query, this.queries, page);
      const url = `https://images-api.nasa.gov/search?q=${enc(q)}&media_type=image&page_size=${limit}&page=${page}`;
      const data = await getJSON(url, { signal });
      const raw = data.collection?.items || [];
      const items = [];
      for (const it of raw) {
        const d = it.data?.[0];
        if (!d) continue;
        const links = it.links || [];
        const preview = links.find((l) => l.rel === 'preview');
        const canonical = links.find((l) => l.rel === 'canonical');
        const imageLinks = links
          .filter((l) => l.render === 'image' && l.href)
          .sort((a, b) => (a.width || 0) - (b.width || 0));
        const thumb = preview?.href || imageLinks[0]?.href;
        if (!thumb) continue;
        const fullLink = imageLinks.find((l) => (l.width || 0) >= 1200) || imageLinks[imageLinks.length - 1];
        const full = fullLink?.href || canonical?.href || thumb;
        items.push({
          id: `nasa:${d.nasa_id}`,
          title: cleanTitle(d.title),
          creator: d.secondary_creator || d.photographer || 'NASA',
          date: d.date_created ? d.date_created.slice(0, 10) : '',
          medium: d.center ? `${d.center} · space imagery` : 'Space imagery',
          thumb,
          full,
          page: `https://images.nasa.gov/details/${enc(d.nasa_id)}`,
          license: 'Public domain (NASA)',
          width: fullLink?.width,
          height: fullLink?.height,
          description: truncate(stripHtml(d.description), 260),
        });
      }
      const totalHits = data.collection?.metadata?.total_hits || 0;
      const maxPage = Math.max(1, Math.ceil(totalHits / limit));
      return {
        items,
        cursor: { page: page >= maxPage ? 1 : page + 1 },
        exhausted: false,
      };
    },
  });

  /* ---------------- Victoria and Albert Museum ---------------- */
  define({
    id: 'vam',
    name: 'Victoria and Albert Museum',
    group: 'Museums',
    home: 'https://www.vam.ac.uk/',
    description: 'Textiles, pattern books, wallpaper, ceramics, fashion and ornament.',
    searchable: true,
    weight: 2,
    queries: ['textile', 'pattern', 'wallpaper', 'ceramic', 'fashion', 'jewellery', 'furniture', 'print', 'lace'],
    async fetch({ query, cursor, signal, limit = 40 }) {
      const page = cursor.page || 1;
      const q = topic(query, this.queries, page);
      const url = `https://api.vam.ac.uk/v2/objects/search?q=${enc(q)}&page=${page}&page_size=${limit}&images_exist=1`;
      const data = await getJSON(url, { signal });
      const items = (data.records || [])
        .map((r) => {
          const img = r._images || {};
          const base = img._iiif_image_base_url;
          if (!base) return null;
          return {
            id: `vam:${r.systemNumber}`,
            title: cleanTitle(r._primaryTitle),
            creator: r._primaryMaker?.name || 'Unknown maker',
            date: r._primaryDate || '',
            medium: r.objectType || '',
            thumb: `${base}full/600,/0/default.jpg`,
            full: `${base}full/1600,/0/default.jpg`,
            page: `https://collections.vam.ac.uk/item/${r.systemNumber}/`,
            license: 'Public domain / open access (check item)',
            description: [r._primaryPlace, r.objectType].filter(Boolean).join(' · '),
          };
        })
        .filter(Boolean);
      const totalPages = data.info?.pages || 1;
      return {
        items,
        cursor: { page: page >= totalPages ? 1 : page + 1 },
        exhausted: false,
      };
    },
  });

  /* ---------------- Wellcome Collection ---------------- */
  define({
    id: 'wellcome',
    name: 'Wellcome Collection',
    group: 'Science & Nature',
    home: 'https://wellcomecollection.org/',
    description: 'Medicine, anatomy, botany and the stranger corners of science.',
    searchable: true,
    weight: 1,
    queries: ['botanical', 'anatomy', 'manuscript', 'pattern', 'natural history', 'medical illustration'],
    async fetch({ query, cursor, signal, limit = 36 }) {
      const page = cursor.page || 1;
      const q = topic(query, this.queries, page);
      const url = `https://api.wellcomecollection.org/catalogue/v2/images?query=${enc(q)}&pageSize=${limit}&page=${page}`;
      const data = await getJSON(url, { signal });
      const items = [];
      for (const x of data.results || []) {
        const loc = (x.locations || []).find((l) => l.locationType?.id === 'iiif-image');
        if (!loc) continue;
        const license = loc.license || {};
        if (license.id === 'inc') continue;
        const infoUrl = loc.url || x.thumbnail?.url || '';
        const iiifId = infoUrl.replace(/\/info\.json$/, '');
        if (!iiifId) continue;
        const aspect = Number(x.aspectRatio) || 1;
        items.push({
          id: `wellcome:${x.id}`,
          title: cleanTitle(x.source?.title, 'Untitled'),
          creator: loc.credit || 'Wellcome Collection',
          date: '',
          medium: 'Digitized collection item',
          thumb: `${iiifId}/full/600,/0/default.jpg`,
          full: `${iiifId}/full/1400,/0/default.jpg`,
          page: `https://wellcomecollection.org/works/${enc(x.source?.id || '')}`,
          license: license.label || 'Check source',
          width: Math.round(600 * aspect),
          height: 600,
          description: '',
        });
      }
      const totalPages = data.totalPages || 1;
      return {
        items,
        cursor: { page: page >= totalPages ? 1 : page + 1 },
        exhausted: false,
      };
    },
  });

  /* ============================================================
     Bring-your-own-key sources
     ============================================================ */

  /* ---------------- Smithsonian Open Access ---------------- */
  define({
    id: 'smithsonian',
    name: 'Smithsonian Institution',
    group: 'Libraries & Archives',
    home: 'https://www.si.edu/openaccess',
    description: 'Millions of CC0 images from 21 museums and archives.',
    searchable: true,
    weight: 2,
    requiresKey: true,
    keyUrl: 'https://api.data.gov/signup/',
    keyHint: 'Free key from api.data.gov.',
    queries: ['painting', 'natural history', 'photograph', 'air and space', 'portrait', 'artifact'],
    async fetch({ query, cursor, key, signal, limit = 40 }) {
      if (!key) return { items: [], cursor, exhausted: true };
      const start = cursor.start || 0;
      const q = `(${topic(query, this.queries, cursor.page || 1)}) AND media_usage:CC0`;
      const url = `https://api.si.edu/openaccess/api/v1.0/search?api_key=${enc(key)}&q=${enc(q)}&start=${start}&rows=${limit}`;
      const data = await getJSON(url, { signal });
      const rows = data.response?.rows || [];
      const items = [];
      for (const row of rows) {
        const dnr = row.content?.descriptiveNonRepeating || {};
        const media = dnr.online_media?.media || [];
        const m = media.find((mm) => mm.content || mm.idsId);
        if (!m) continue;
        const img = m.content || `https://ids.si.edu/ids/deliveryService?id=${enc(m.idsId)}`;
        items.push({
          id: `smithsonian:${row.id || dnr.record_ID}`,
          title: cleanTitle(dnr.title?.content || row.title),
          creator: 'Smithsonian Institution',
          date: '',
          medium: row.unitCode ? `Unit ${row.unitCode}` : '',
          thumb: img,
          full: img,
          page: dnr.guid || `https://www.si.edu/object/${enc(dnr.record_ID || '')}`,
          license: dnr.metadata_usage?.access || 'Smithsonian Open Access',
          description: truncate(stripHtml(dnr.title?.content), 200),
        });
      }
      const total = data.response?.rowCount || 0;
      const next = start + limit;
      return {
        items,
        cursor: { start: total && next >= total ? 0 : next, page: (cursor.page || 1) + 1 },
        exhausted: false,
      };
    },
  });

  /* ---------------- Europeana ---------------- */
  define({
    id: 'europeana',
    name: 'Europeana',
    group: 'Aggregators',
    home: 'https://www.europeana.eu/',
    description: 'A gateway to thousands of European galleries, libraries and archives.',
    searchable: true,
    weight: 2,
    requiresKey: true,
    keyUrl: 'https://pro.europeana.eu/page/get-api',
    keyHint: 'Free wskey from Europeana Pro.',
    queries: ['painting', 'botanical', 'map', 'photograph', 'manuscript', 'poster'],
    async fetch({ query, cursor, key, signal, limit = 40 }) {
      if (!key) return { items: [], cursor, exhausted: true };
      const start = cursor.start || 1;
      const q = topic(query, this.queries, cursor.page || 1);
      const url = `https://api.europeana.eu/record/v2/search.json?wskey=${enc(key)}&query=${enc(q)}&media=true&thumbnail=true&rows=${limit}&start=${start}&profile=rich`;
      const data = await getJSON(url, { signal });
      const items = (data.items || [])
        .filter((x) => x.edmPreview?.[0])
        .map((x) => ({
          id: `europeana:${x.id}`,
          title: cleanTitle(x.title?.[0]),
          creator: stripHtml(x.dcCreator?.[0]) || x.dataProvider?.[0] || 'Europeana contributor',
          date: x.year?.[0] || '',
          medium: x.type || '',
          thumb: x.edmPreview[0],
          full: imageLike(x.edmIsShownBy?.[0]) ? x.edmIsShownBy[0] : x.edmPreview[0],
          page: x.guid || `https://www.europeana.eu/item${x.id}`,
          license: shortRights(x.rights?.[0]),
          description: truncate(stripHtml(x.dcDescription?.[0]), 240),
        }));
      const total = data.totalResults || 0;
      const next = start + limit;
      return {
        items,
        cursor: { start: total && next >= total ? 1 : next, page: (cursor.page || 1) + 1 },
        exhausted: false,
      };
    },
  });

  /* ---------------- Rijksmuseum (Linked Art, keyless) ---------------- */
  function firstString(value, test) {
    let found = '';
    (function walk(v) {
      if (found) return;
      if (typeof v === 'string') {
        if (test(v)) found = v;
      } else if (Array.isArray(v)) {
        v.forEach(walk);
      } else if (v && typeof v === 'object') {
        Object.values(v).forEach(walk);
      }
    })(value);
    return found;
  }

  function rijksRecord(o) {
    const imageUrl = firstString(o.subject_of, (s) =>
      /^https?:\/\//.test(s) && /(iiif|\.(jpe?g|png|tiff?))(\?|$)/i.test(s)
    );
    if (!imageUrl) return null;
    const isIiif = /\/full\/[^/]+\/\d+\/default\.jpg$/i.test(imageUrl);
    const base = imageUrl.replace(/\/full\/.*$/, '');
    const names = (o.identified_by || []).filter((n) => n.type === 'Name' && n.content);
    const title =
      names.find((n) => (n.classified_as || []).some((c) => c.id === 'http://vocab.getty.edu/aat/300404670'))?.content ||
      names[0]?.content ||
      'Untitled';
    const objectNumber = (o.identified_by || []).find(
      (n) => n.type === 'Identifier' && (n.classified_as || []).some((c) => c.id === 'https://id.rijksmuseum.nl/22015218')
    )?.content;
    const actor = (o.produced_by?.part || []).flatMap((p) => p.carried_out_by || [])[0];
    const creator =
      actor?._label ||
      actor?.identified_by?.find((n) => n.type === 'Name' && n.content)?.content ||
      'Unknown maker';
    const ts = o.produced_by?.timespan;
    const date =
      ts?.identified_by?.find((n) => n.content)?.content ||
      (ts?.begin_of_the_begin ? String(ts.begin_of_the_begin).slice(0, 4) : '');
    const medium = (o.made_of || [])
      .map((m) => (m.notation || []).find((n) => n['@language'] === 'en')?.['@value'])
      .filter(Boolean)
      .join(', ');
    const rights = firstString(o, (s) => s.includes('creativecommons.org') || s.includes('rightsstatements.org'));
    let license = 'Check source';
    if (/publicdomain\/zero/.test(rights)) license = 'CC0';
    else if (/publicdomain\/mark/.test(rights)) license = 'Public Domain Mark';
    else if (/licenses\/by/.test(rights)) license = 'CC BY';

    return {
      id: `rijks:${String(o.id).split('/').pop()}`,
      title: cleanTitle(title),
      creator,
      date,
      medium,
      thumb: isIiif ? `${base}/full/600,/0/default.jpg` : imageUrl,
      full: isIiif ? `${base}/full/1600,/0/default.jpg` : imageUrl,
      page: objectNumber ? `https://www.rijksmuseum.nl/en/collection/${objectNumber}` : o.id,
      license,
      description: '',
    };
  }

  define({
    id: 'rijks',
    name: 'Rijksmuseum',
    group: 'Museums',
    home: 'https://www.rijksmuseum.nl/en/collection',
    description: 'Dutch masters, prints, drawings and decorative arts. No key needed.',
    searchable: true,
    weight: 2,
    queries: ['painting', 'print', 'drawing', 'ship', 'landscape', 'portrait', 'textile'],
    async fetch({ query, cursor, signal }) {
      const page = cursor.page || 1;
      let queue = Array.isArray(cursor.queue) ? cursor.queue.slice() : [];
      let pageToken = cursor.pageToken || null;

      if (!queue.length) {
        const params = new URLSearchParams({ imageAvailable: 'true' });
        if (query) {
          // there is no single full-text field; rotate fields to widen the net
          const field = pick(['description', 'title', 'creator', 'material'], page);
          params.set(field, query);
        } else {
          params.set('type', pick(['painting', 'print', 'drawing', 'photograph', 'sculpture', 'textile'], page));
        }
        if (pageToken) params.set('pageToken', pageToken);
        const data = await getJSON(`https://data.rijksmuseum.nl/search/collection?${params.toString()}`, { signal });
        queue = (data.orderedItems || []).map((x) => x.id);
        const next = data.next?.id;
        pageToken = next ? new URL(next).searchParams.get('pageToken') : null;
      }

      const batch = queue.splice(0, 14);
      const objects = await Promise.all(
        batch.map((id) =>
          getJSON(id, { signal, headers: { Accept: 'application/ld+json' } }).catch(() => null)
        )
      );
      const items = objects.map((o) => (o ? rijksRecord(o) : null)).filter(Boolean);
      return {
        items,
        cursor: { queue, pageToken, page: page + 1 },
        exhausted: false,
      };
    },
  });

  /* ---------------- Harvard Art Museums ---------------- */
  define({
    id: 'harvard',
    name: 'Harvard Art Museums',
    group: 'Museums',
    home: 'https://harvardartmuseums.org/collections',
    description: '250,000+ objects across the Fogg, Busch-Reisinger and Sackler.',
    searchable: true,
    weight: 1,
    requiresKey: true,
    keyUrl: 'https://harvardartmuseums.org/collections/api',
    keyHint: 'Free API key from Harvard Art Museums.',
    queries: ['painting', 'print', 'photograph', 'sculpture', 'ancient', 'asian'],
    async fetch({ query, cursor, key, signal, limit = 40 }) {
      if (!key) return { items: [], cursor, exhausted: true };
      const page = cursor.page || 1;
      const q = topic(query, this.queries, page);
      const url = `https://api.harvardartmuseums.org/object?apikey=${enc(key)}&q=${enc(q)}&hasimage=1&size=${limit}&page=${page}`;
      const data = await getJSON(url, { signal });
      const items = (data.records || [])
        .filter((x) => x.primaryimageurl)
        .map((x) => ({
          id: `harvard:${x.id}`,
          title: cleanTitle(x.title),
          creator: x.people?.[0]?.name || x.culture || 'Unknown maker',
          date: x.dated || '',
          medium: x.medium || '',
          thumb: x.primaryimageurl,
          full: x.primaryimageurl,
          page: x.url || `https://harvardartmuseums.org/collections/object/${x.id}`,
          license: x.copyright ? 'See source' : 'Check source',
          width: x.width,
          height: x.height,
          description: truncate(stripHtml(x.description), 220),
        }));
      const total = data.info?.totalrecords || 0;
      const maxPage = Math.max(1, Math.ceil(total / limit));
      return {
        items,
        cursor: { page: page >= maxPage ? 1 : page + 1 },
        exhausted: false,
      };
    },
  });

  /* ---------------- Local Cosmos mirror ---------------- */
  const COSMOS_INDEX = 'cosmos-mirror/manifest/index.json';
  let cosmosIndexPromise = null;
  const cosmosShardCache = new Map();

  async function loadCosmosIndex(signal) {
    if (!cosmosIndexPromise) {
      cosmosIndexPromise = getJSON(COSMOS_INDEX, { signal }).catch((err) => {
        cosmosIndexPromise = null;
        if (err?.status === 404 || /404|not found/i.test(err?.message || '')) {
          return { missing: true, shards: [] };
        }
        throw err;
      });
    }
    return cosmosIndexPromise;
  }

  async function loadCosmosShard(file, signal) {
    if (!cosmosShardCache.has(file)) {
      const pending = getJSON(`cosmos-mirror/manifest/${file}`, { signal }).catch((err) => {
        cosmosShardCache.delete(file);
        throw err;
      });
      cosmosShardCache.set(file, pending);
    }
    return cosmosShardCache.get(file);
  }

  function mapCosmosRecord(rec) {
    if (!rec || !rec.media_id || !rec.image) return null;
    const image = `cosmos-mirror/${rec.image}`;
    const isPD = !!rec.public_domain;
    const fallbackTitle = `Cosmos ${String(rec.media_id).slice(0, 8)}`;
    return {
      id: `cosmos:${rec.media_id}`,
      title: truncate(cleanTitle(rec.caption || rec.source_title || fallbackTitle), 140),
      creator: rec.owner || rec.institution || 'Unknown maker',
      date: rec.created_at || '',
      medium: isPD ? 'Public Work · public domain' : 'Cosmos · local mirror',
      thumb: image,
      full: image,
      page:
        rec.source_url ||
        rec.share_url ||
        (rec.element_id ? `https://www.cosmos.so/e/${rec.element_id}` : 'https://www.cosmos.so'),
      license: isPD ? 'Public domain (per Public Work; verify at source)' : 'Private local mirror · see source',
      width: Number(rec.width) || undefined,
      height: Number(rec.height) || undefined,
      description: rec.caption || rec.source_title || '',
      credit: rec.institution || rec.owner || '',
    };
  }

  define({
    id: 'cosmos-local',
    name: 'Cosmos · Local Mirror',
    group: 'Aggregators',
    home: 'https://www.cosmos.so',
    description: 'Private, resumable mirror of public Cosmos surfaces. Built by tools/cosmos_mirror.py.',
    searchable: true,
    weight: 2,
    queries: ['art', 'design', 'photography', 'architecture', 'cosmos'],
    async fetch({ query, cursor, signal, limit }) {
      const index = await loadCosmosIndex(signal);
      const shards = (index && index.shards) || [];
      if (!shards.length) return { items: [], cursor: {}, exhausted: true };
      const q = String(query || '').trim().toLowerCase();
      let pos = Number(cursor?.shard || 0);
      if (!Number.isFinite(pos) || pos < 0 || pos >= shards.length) pos = 0;
      const items = [];

      if (q) {
        // Search the whole mirror, but return a bounded page so a broad query
        // cannot flood the engine. The cursor resumes inside a shard.
        const cap = Math.max(20, Math.min(Number(limit) || 200, 500));
        let offset = Math.max(0, Number(cursor?.offset || 0));
        let left = Number.isFinite(Number(cursor?.left)) ? Number(cursor.left) : shards.length;
        while (left > 0) {
          const data = await loadCosmosShard(shards[pos].file, signal);
          const rows = (data && data.items) || [];
          for (let i = offset; i < rows.length; i++) {
            const mapped = mapCosmosRecord(rows[i]);
            if (!mapped) continue;
            const haystack = `${mapped.title} ${mapped.creator} ${mapped.medium} ${mapped.description} ${mapped.credit}`.toLowerCase();
            if (!haystack.includes(q)) continue;
            items.push(mapped);
            if (items.length >= cap) {
              const nextOffset = i + 1;
              if (nextOffset < rows.length) {
                return { items, cursor: { shard: pos, offset: nextOffset, left }, exhausted: false };
              }
              left -= 1;
              if (left === 0) {
                return { items, cursor: { shard: 0, offset: 0, left: 0 }, exhausted: true };
              }
              pos = (pos + 1) % shards.length;
              return { items, cursor: { shard: pos, offset: 0, left }, exhausted: false };
            }
          }
          left -= 1;
          if (left === 0) break;
          pos = (pos + 1) % shards.length;
          offset = 0;
        }
        return { items, cursor: { shard: 0, offset: 0, left: 0 }, exhausted: true };
      }

      const shard = shards[pos];
      const data = await loadCosmosShard(shard.file, signal);
      for (const rec of (data && data.items) || []) {
        const mapped = mapCosmosRecord(rec);
        if (mapped) items.push(mapped);
      }
      pos = (pos + 1) % shards.length;
      return { items, cursor: { shard: pos }, exhausted: false };
    },
  });

  /* ---------------- helpers ---------------- */
  function shortRights(rights) {
    const r = String(rights || '').toLowerCase();
    if (!r) return 'Check source';
    if (r.includes('publicdomain') || r.includes('public domain') || r.includes('pdm')) return 'Public domain';
    if (r.includes('zero')) return 'CC0';
    if (r.includes('by-sa')) return 'CC BY-SA';
    if (r.includes('by-nc')) return 'CC BY-NC';
    if (r.includes('by')) return 'CC BY';
    if (r.includes('inc') || r.includes('in-copyright')) return 'In copyright';
    return 'Check source';
  }

  IA.SOURCES = SOURCES;
  IA.sourceById = new Map(SOURCES.map((s) => [s.id, s]));
})();
