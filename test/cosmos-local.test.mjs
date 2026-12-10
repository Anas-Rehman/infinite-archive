import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

function loadSources(fixtures) {
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    URLSearchParams,
    URL,
    AbortController,
    DOMException,
    fetch: async () => { throw new Error('network disabled in test'); },
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, 'js/util.js'), 'utf8'), sandbox);
  sandbox.IA.util.getJSON = async (url) => {
    if (fixtures.missing) {
      const err = new Error('Not found');
      err.status = 404;
      throw err;
    }
    if (url === 'cosmos-mirror/manifest/index.json') return fixtures.index;
    const name = url.replace('cosmos-mirror/manifest/', '');
    if (fixtures.shards[name]) return fixtures.shards[name];
    const err = new Error('Not found: ' + url);
    err.status = 404;
    throw err;
  };
  vm.runInContext(fs.readFileSync(path.join(root, 'js/sources.js'), 'utf8'), sandbox);
  return sandbox.IA;
}

const pd = {
  media_id: '11111111-1111-4111-8111-111111111111',
  element_id: '101',
  caption: 'The <n>Blue</n> Hour',
  source_url: 'https://www.metmuseum.org/art/collection/search/1',
  source_title: '',
  owner: '',
  share_url: '',
  created_at: '2024-01-01T00:00:00Z',
  width: 800,
  height: 600,
  image_url: 'https://cdn.cosmos.so/11111111-1111-4111-8111-111111111111',
  image: 'images/11111111-1111-4111-8111-111111111111.webp',
  public_domain: true,
  institution: 'The Metropolitan Museum of Art',
  origin: 'pw_search:blue',
};
const general = {
  media_id: '22222222-2222-4222-8222-222222222222',
  element_id: '202',
  caption: '',
  source_url: '',
  source_title: '',
  owner: 'someone',
  share_url: 'https://www.cosmos.so/e/202',
  created_at: '',
  width: 0,
  height: 0,
  image_url: 'https://cdn.cosmos.so/22222222-2222-4222-8222-222222222222',
  image: '',
  public_domain: false,
  institution: '',
  origin: 'general_search:design',
};
const blue = {
  ...general,
  media_id: '33333333-3333-4333-8333-333333333333',
  caption: 'Blue geometry study',
  owner: 'designer',
  image: 'images/33333333-3333-4333-8333-333333333333.webp',
};

const fixtures = {
  index: {
    version: 1,
    total: 3,
    shards: [
      { file: 'shard-00000.json', count: 2 },
      { file: 'shard-00001.json', count: 1 },
    ],
  },
  shards: {
    'shard-00000.json': { items: [pd, general] },
    'shard-00001.json': { items: [blue] },
  },
};

test('cosmos-local adapter maps shards into normalized records', async () => {
  const IA = loadSources(fixtures);
  const source = IA.sourceById.get('cosmos-local');
  assert.ok(source, 'adapter is registered');
  const res = await source.fetch({ cursor: {}, query: '', signal: null });
  assert.equal(res.items.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(res.cursor)), { shard: 1 });
  assert.equal(res.exhausted, false);

  const first = res.items[0];
  assert.equal(first.id, 'cosmos:11111111-1111-4111-8111-111111111111');
  assert.equal(first.title, 'The Blue Hour');
  assert.equal(first.creator, 'The Metropolitan Museum of Art');
  assert.equal(first.thumb, 'cosmos-mirror/images/11111111-1111-4111-8111-111111111111.webp');
  assert.equal(first.full, first.thumb);
  assert.match(first.license, /Public domain/);
  assert.equal(first.page, 'https://www.metmuseum.org/art/collection/search/1');
});

test('cosmos-local adapter wraps at the end of the shard list', async () => {
  const IA = loadSources(fixtures);
  const source = IA.sourceById.get('cosmos-local');
  const res = await source.fetch({ cursor: { shard: 1 }, query: '', signal: null });
  assert.equal(res.items.length, 1);
  assert.equal(res.items[0].title, 'Blue geometry study');
  assert.deepEqual(JSON.parse(JSON.stringify(res.cursor)), { shard: 0 });
});

test('cosmos-local adapter filters by query across shards', async () => {
  const IA = loadSources(fixtures);
  const source = IA.sourceById.get('cosmos-local');
  const res = await source.fetch({ cursor: {}, query: 'blue geometry', signal: null });
  assert.equal(res.items.length, 1);
  assert.equal(res.items[0].id, 'cosmos:33333333-3333-4333-8333-333333333333');
  assert.deepEqual(JSON.parse(JSON.stringify(res.cursor)), { shard: 0, offset: 0, left: 0 });
});

test('cosmos-local search scans every shard', async () => {
  const index = { shards: [] };
  const shards = {};
  for (let i = 0; i < 6; i++) {
    const file = `shard-${String(i).padStart(5, '0')}.json`;
    index.shards.push({ file, count: 1 });
    shards[file] = {
      items: [
        {
          ...general,
          media_id: `id-${i}`,
          caption: i === 5 ? 'needle in a haystack' : 'ordinary study',
          image: `images/${i}.png`,
        },
      ],
    };
  }
  const IA = loadSources({ index, shards });
  const source = IA.sourceById.get('cosmos-local');
  const res = await source.fetch({ cursor: {}, query: 'needle', signal: null });
  assert.equal(res.items.length, 1);
  assert.equal(res.items[0].id, 'cosmos:id-5');
  assert.equal(res.exhausted, true);
});

test('cosmos-local search caps broad results and resumes from the cursor', async () => {
  const index = { shards: [] };
  const shards = {};
  for (let i = 0; i < 6; i++) {
    const file = `shard-${String(i).padStart(5, '0')}.json`;
    index.shards.push({ file, count: 100 });
    shards[file] = {
      items: Array.from({ length: 100 }, (_, n) => ({
        ...general,
        media_id: `bulk-${i}-${n}`,
        caption: 'common motif',
        image: `images/${i}-${n}.png`,
      })),
    };
  }
  const IA = loadSources({ index, shards });
  const source = IA.sourceById.get('cosmos-local');
  const first = await source.fetch({ cursor: {}, query: 'common', signal: null });
  assert.equal(first.items.length, 200);
  assert.equal(first.exhausted, false);
  assert.deepEqual(JSON.parse(JSON.stringify(first.cursor)), { shard: 2, offset: 0, left: 4 });

  const second = await source.fetch({ cursor: first.cursor, query: 'common', signal: null });
  assert.equal(second.items.length, 200);
  assert.equal(second.exhausted, false);
  assert.deepEqual(JSON.parse(JSON.stringify(second.cursor)), { shard: 4, offset: 0, left: 2 });

  const third = await source.fetch({ cursor: second.cursor, query: 'common', signal: null });
  assert.equal(third.items.length, 200);
  assert.equal(third.exhausted, true);
});

test('cosmos-local search from a nonzero cursor wraps without skipping shards', async () => {
  const index = { shards: [] };
  const shards = {};
  for (let i = 0; i < 6; i++) {
    const file = `shard-${String(i).padStart(5, '0')}.json`;
    index.shards.push({ file, count: 100 });
    shards[file] = {
      items: Array.from({ length: 100 }, (_, n) => ({
        ...general,
        media_id: `wrap-${i}-${n}`,
        caption: 'wrap motif',
        image: `images/${i}-${n}.png`,
      })),
    };
  }
  const IA = loadSources({ index, shards });
  const source = IA.sourceById.get('cosmos-local');
  const first = await source.fetch({ cursor: { shard: 5, offset: 0 }, query: 'wrap', signal: null });
  assert.equal(first.items.length, 200);
  assert.equal(first.exhausted, false);
  assert.deepEqual(JSON.parse(JSON.stringify(first.cursor)), { shard: 1, offset: 0, left: 4 });

  let cursor = first.cursor;
  let pages = 1;
  let total = first.items.length;
  while (pages < 10) {
    const res = await source.fetch({ cursor, query: 'wrap', signal: null });
    total += res.items.length;
    pages += 1;
    if (res.exhausted) break;
    cursor = res.cursor;
  }
  assert.equal(total, 600);
  assert.equal(pages, 3);
});

test('cosmos-local adapter is inert when the mirror is absent', async () => {
  const IA = loadSources({ missing: true });
  const source = IA.sourceById.get('cosmos-local');
  const res = await source.fetch({ cursor: {}, query: '', signal: null });
  assert.equal(res.items.length, 0);
  assert.equal(res.exhausted, true);
});

