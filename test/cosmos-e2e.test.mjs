import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const PORT = 8147;
const ORIGIN = `http://127.0.0.1:${PORT}`;

// 1x1 transparent PNG
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);

function adapterIds() {
  const src = fs.readFileSync(path.join(root, 'js/sources.js'), 'utf8');
  return [...src.matchAll(/^\s{4}id: '([^']+)',$/gm)].map((m) => m[1]);
}

async function waitForServer(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {}
    await sleep(200);
  }
  throw new Error('server did not start');
}

test('cosmos-local mirror renders in the art board', { timeout: 60000 }, async (t) => {
  let chromium;
  try {
    ({ chromium } = await import('playwright-core'));
  } catch {
    t.skip('playwright-core is not installed (run npm install --prefix test)');
    return;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ia-cosmos-e2e-'));
  for (const entry of ['index.html', 'css', 'js', 'server.mjs']) {
    fs.cpSync(path.join(root, entry), path.join(tmp, entry), { recursive: true });
  }
  const manifestDir = path.join(tmp, 'cosmos-mirror', 'manifest');
  const imageDir = path.join(tmp, 'cosmos-mirror', 'images');
  fs.mkdirSync(manifestDir, { recursive: true });
  fs.mkdirSync(imageDir, { recursive: true });
  fs.writeFileSync(path.join(imageDir, 'pixel.png'), PIXEL);
  fs.writeFileSync(path.join(tmp, 'cosmos-mirror', 'mirror.db'), 'private');
  fs.writeFileSync(
    path.join(manifestDir, 'index.json'),
    JSON.stringify({
      version: 1,
      total: 1,
      shards: [{ file: 'shard-00000.json', count: 1 }],
    })
  );
  fs.writeFileSync(
    path.join(manifestDir, 'shard-00000.json'),
    JSON.stringify({
      items: [
        {
          media_id: 'e2e-cosmos-1',
          element_id: '1',
          caption: 'E2E Cosmos Fixture',
          source_url: 'https://www.metmuseum.org/art/collection/search/1',
          source_title: '',
          owner: '',
          share_url: '',
          created_at: '2024-01-01T00:00:00Z',
          width: 1,
          height: 1,
          image_url: 'https://cdn.cosmos.so/e2e-cosmos-1',
          image: 'images/pixel.png',
          public_domain: true,
          institution: 'The Metropolitan Museum of Art',
          origin: 'e2e',
        },
      ],
    })
  );

  const server = spawn(process.execPath, ['server.mjs'], {
    cwd: tmp,
    env: { ...process.env, PORT: String(PORT) },
    stdio: 'ignore',
  });
  let browser;
  try {
    await waitForServer(ORIGIN);
    const dbRes = await fetch(`${ORIGIN}/cosmos-mirror/mirror.db`);
    assert.equal(dbRes.status, 404, 'mirror database must not be web-accessible');
    try {
      browser = await chromium.launch({ headless: true });
    } catch {
      browser = await chromium.launch({
        headless: true,
        ...(process.env.CHROME_PATH
          ? { executablePath: process.env.CHROME_PATH }
          : { channel: 'chrome' }),
      });
    }
    const page = await browser.newPage();
    await page.route('**/*', (route) => {
      const url = route.request().url();
      if (url.startsWith(ORIGIN)) return route.continue();
      return route.abort();
    });
    const disabled = adapterIds().filter((id) => id !== 'cosmos-local');
    await page.addInitScript((disabledIds) => {
      localStorage.setItem(
        'infinite-archive:settings',
        JSON.stringify({ keys: {}, disabled: disabledIds })
      );
    }, disabled);
    await page.goto(ORIGIN, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll('a.tile')].some(
          (a) =>
            (a.getAttribute('aria-label') || '').includes('Cosmos · Local Mirror') &&
            a.querySelector('img')?.naturalWidth > 0
        ),
      null,
      { timeout: 30000 }
    );
    const label = await page.$eval(
      'a.tile[aria-label*="Cosmos · Local Mirror"]',
      (a) => a.getAttribute('aria-label')
    );
    assert.match(label, /E2E Cosmos Fixture/);
  } finally {
    if (browser) await browser.close();
    server.kill();
    await sleep(500);
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
