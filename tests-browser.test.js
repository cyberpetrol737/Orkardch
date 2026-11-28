'use strict';
// Real-browser test: drives the dashboard in headless Chromium at a Galaxy A14-sized viewport.
// Provider data is mocked (no internet). Skipped automatically when Playwright or Chromium is not installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { createRequire } = require('module');
const { makeCtx } = require('./tests-helpers-ctx');

function loadPlaywright() {
  if (!process.env.PLAYWRIGHT_BROWSERS_PATH && fs.existsSync('/opt/pw-browsers')) process.env.PLAYWRIGHT_BROWSERS_PATH = '/opt/pw-browsers';
  for (const base of [__filename, '/opt/npm-tools/node_modules/']) { try { return createRequire(base)('playwright'); } catch { /* try the next place */ } }
  return null;
}

const PAGE = `<!doctype html><html lang="en"><head><title>Acme expands with new plant - Example News</title>
<meta name="description" content="Acme Corporation announced a new plant in Lyon, expanding its solar panel production.">
<meta property="og:site_name" content="Example News">
<script type="application/ld+json">{"@type":"NewsArticle","datePublished":"2026-02-09T08:00:00Z","publisher":{"@type":"Organization","name":"Example News"}}</script></head>
<body><article><p>Acme Corporation announced on Monday that it will open a new plant in Lyon to expand its solar panel production, creating several hundred jobs.</p>
<p>Analysts say the Acme expansion follows a record year; see the <a href="https://blog.example.net/acme-review">independent review</a> and the <a href="/files/annual-report.pdf">annual report</a>. More at <a href="https://en.wikipedia.org/wiki/Acme_Corporation">Wikipedia</a>.</p></article></body></html>`;
const WIKI = { json: { query: { search: [{ title: 'Acme Corporation', snippet: 'Acme Corporation is a fictional <span class="searchmatch">company</span> making solar panels', timestamp: '2026-01-02T03:04:05Z' }, { title: 'Acme Labs', snippet: 'Research arm of Acme', timestamp: '2025-12-01T00:00:00Z' }] } } };
const COORDS = { json: { query: { pages: { 1: { title: 'Acme Corporation', coordinates: [{ lat: 45.764, lon: 4.8357, primary: '' }] } } } } };
const CDX = JSON.stringify([['timestamp', 'original', 'statuscode', 'mimetype', 'digest'], ['20190102030405', 'https://news.example.com/acme-expands', '200', 'text/html', 'AAA'], ['20250611101500', 'https://news.example.com/acme-expands', '301', 'text/html', 'BBB']]);
const routes = {
  'wikipedia.org/w/api.php': (u) => (u.includes('prop=coordinates') ? COORDS : WIKI),
  'en.wikipedia.org/wiki/': { body: '<html><head><title>Acme Corporation - Wikipedia</title></head><body><article><p>Acme Corporation is a fictional company that manufactures solar panels and related equipment, founded in 1949.</p></article></body></html>' },
  'api.gdeltproject.org': { json: { articles: [{ url: 'https://news.example.com/acme-expands', title: 'Acme expands with new plant', seendate: '20260210T120000Z', domain: 'news.example.com', language: 'English' }, { url: 'https://blog.example.net/acme-review', title: 'Acme solar panels: an independent review', seendate: '20260115T090000Z', domain: 'blog.example.net' }] } },
  'html.duckduckgo.com': { status: 202, body: 'anomaly-modal' },
  'news.example.com/acme-expands': { body: PAGE },
  'blog.example.net/acme-review': { body: '<html><head><title>Acme review</title></head><body><article><p>An independent review of Acme solar panels and their real world efficiency across many installations.</p></article></body></html>' },
  'web.archive.org/cdx': { body: CDX },
};

const pw = loadPlaywright();
test('dashboard in a real phone-sized browser: research flow, evidence, graph, map, timeline, sync, offline', { skip: pw ? false : 'Playwright is not installed', timeout: 180000 }, async (tctx) => {
  let browser;
  try { browser = await pw.chromium.launch(); } catch (e) { tctx.skip(`Chromium could not start: ${String(e.message).split('\n')[0]}`); return; }
  const t = makeCtx({ config: { 'dashboard.enabled': true }, routes });
  const info = await t.ctx.dashboard.start();
  const shots = process.env.ORKARDCH_SHOTS;
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, acceptDownloads: true });
  const page = await ctx.newPage();
  const errors = [];
  const hosts = new Set();
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('request', (r) => hosts.add(new URL(r.url()).host));
  const shot = async (n) => { if (shots) await page.screenshot({ path: `${shots}/${n}.png` }); };
  const tab = (n) => page.click(`#tabs button:text-is("${n}")`);
  const text = (sel) => page.textContent(sel);
  try {
    await page.goto(info.url);
    await page.waitForSelector('#tabs button');
    await page.waitForTimeout(400);
    assert.match(await text('#view'), /Start an investigation/, 'empty state with no investigation');
    assert.ok(!page.url().includes('k='), 'the private key is removed from the address bar');
    await shot('01-overview-empty');

    await tab('Search');
    await page.fill('input[type=search]', 'acme solar panels');
    await page.click('#view button.primary:text-is("Search")');
    await page.waitForSelector('.res', { timeout: 8000 });
    const n = await page.locator('.res').count();
    assert.ok(n >= 3, `real results (${n})`);
    const urls = await page.locator('.res a:text("Open original")').evaluateAll((as) => as.map((a) => a.href));
    assert.ok(urls.includes('https://news.example.com/acme-expands') && urls.includes('https://en.wikipedia.org/wiki/Acme_Corporation'), 'original URLs are kept');
    assert.match(await text('#view'), /bot check/i, 'a failing source is reported honestly');
    assert.equal(await page.locator('.rel').count(), n, 'every result has a relevance indicator');
    await shot('02-search-results');

    await page.click('.res button.linkbtn:has-text("Acme expands")');
    await page.waitForSelector('#sheet:not([hidden])');
    await page.click('#sheet button:text-is("Open page and extract text")');
    await page.waitForSelector('#sheet mark', { timeout: 8000 });
    assert.ok((await page.locator('#sheet mark').count()) > 0, 'matching words are highlighted in the evidence viewer');
    assert.match(await text('#sheet'), /the page says this itself/, 'a published date is labelled as the page\'s own claim');
    await shot('03-evidence-sheet');
    await page.click('#sheet button:text-is("Look up Internet Archive copies")');
    await page.waitForSelector('#sheet .badge:text-is("ARCHIVED")', { timeout: 8000 });
    assert.match(await text('#sheet'), /not the current page/);
    assert.equal(await page.locator('#sheet .badge:text-is("CURRENT")').count(), 1, 'archived copies are distinguished from the current page');
    await shot('04-archive');
    await page.click('#sheet button:text-is("Close")');

    await page.click('button:text-is("Select all")');
    await page.click('button:text-is("Save selected to investigation")');
    await page.waitForFunction(() => /Research/.test((document.querySelector('.inv') || {}).textContent || ''), null, { timeout: 8000 });
    assert.match(await text('.inv'), /Research: acme solar panels/);

    await tab('Overview'); await page.waitForTimeout(500); await shot('05-overview');
    assert.equal(await page.locator('.stat b').first().textContent(), String(n), 'overview counts come from the saved findings');
    await tab('Sources'); await page.waitForTimeout(200); await shot('06-sources');
    assert.ok((await page.locator('#view .row.click').count()) >= 3);
    await page.click('#view .row.click:has-text("Acme expands")'); await page.waitForSelector('#sheet:not([hidden])');
    assert.match(await text('#sheet'), /Retrieval history/);
    assert.match(await text('#sheet'), /robots/i);
    await page.click('#sheet button:text-is("Close")');
    await tab('Evidence'); await page.waitForTimeout(200); await shot('07-evidence');
    await page.click('#view .row.click >> nth=0'); await page.waitForSelector('#sheet:not([hidden])');
    await page.fill('#sheet input[placeholder="tag, another tag"]', 'to-check, key-source');
    await page.click('#sheet button:text-is("Save tags")');
    await page.waitForTimeout(500);
    assert.ok((await text('#view')).includes('key-source') || (await text('#sheet')).includes('key-source'), 'tags are saved');
    await page.click('#sheet button:text-is("Close")');
    await tab('Entities'); await page.waitForTimeout(200); await shot('08-entities');
    assert.ok((await page.locator('#view .row.click').count()) >= 3, 'entities are listed');
    await tab('Graph'); await page.waitForSelector('svg .node', { timeout: 5000 });
    assert.ok((await page.locator('svg .node').count()) >= 3 && (await page.locator('svg line.edge').count()) >= 1, 'graph draws nodes and source-backed links');
    await shot('09-graph');
    await page.locator('svg .node').first().dispatchEvent('click'); await page.waitForSelector('#sheet:not([hidden])');
    await page.click('#sheet button:text-is("Close")');
    await page.locator('svg line.hit').first().dispatchEvent('click'); await page.waitForSelector('#sheet:not([hidden])');
    assert.match(await text('#sheet'), /Evidence/);
    assert.match(await text('#sheet'), /Observed|Declared|Exact|Derived|Inferred/, 'a link states its basis');
    await page.click('#sheet button:text-is("Close")');
    await tab('Map'); await page.waitForSelector('svg .pt', { timeout: 5000 });
    assert.equal(await page.locator('svg .pt').count(), 1, 'only the sourced location is plotted');
    await shot('10-map');
    await page.locator('svg .pt').first().dispatchEvent('click'); await page.waitForSelector('#sheet:not([hidden])');
    assert.match(await text('#sheet'), /Wikipedia/, 'a point shows its source and basis');
    await page.click('#sheet button:text-is("Close")');
    await tab('Timeline'); await page.waitForTimeout(300); await shot('11-timeline');
    assert.ok((await page.locator('#view .row').count()) >= 3, 'dated events are listed');
    await tab('Workspace'); await page.waitForTimeout(200); await shot('12-workspace');
    await tab('Reports'); await page.waitForTimeout(300);
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), page.locator('#view a:text-is("Download")').first().click()]);
    assert.match(dl.suggestedFilename(), /\.md$/, 'a report downloads');
    await shot('13-reports');
    await tab('Settings'); await page.waitForTimeout(200); await shot('14-settings');

    const inv = t.ctx.activeInvestigation();
    t.ctx.store.addNote(inv.id, 'Note written from the terminal side');
    await tab('Workspace');
    await page.waitForFunction(() => document.body.textContent.includes('Note written from the terminal side'), null, { timeout: 6000 });

    await page.evaluate(async () => { const k = sessionStorage.getItem('orkardch-key'); await fetch('/api/settings', { method: 'POST', headers: { 'x-orkardch-key': k, 'content-type': 'application/json' }, body: JSON.stringify({ offline: true }) }); });
    await page.waitForSelector('#banner:not([hidden])', { timeout: 6000 });
    assert.match(await text('#banner'), /Offline mode is ON/);
    await tab('Search'); await page.waitForTimeout(300);
    assert.ok(await page.locator('#view button.primary:text-is("Search")').isDisabled(), 'search is disabled offline');
    await shot('15-offline');
    const noErrorsYet = errors.slice();
    const before = t.calls.length;
    const status = await page.evaluate(async () => { const k = sessionStorage.getItem('orkardch-key'); return (await fetch('/api/search', { method: 'POST', headers: { 'x-orkardch-key': k, 'content-type': 'application/json' }, body: JSON.stringify({ query: 'x' }) })).status; });
    assert.equal(status, 409);
    assert.equal(t.calls.length, before, 'offline: no outside request was made');
    assert.deepEqual(noErrorsYet, [], `no console or page errors: ${noErrorsYet.join(' | ')}`);
    assert.deepEqual([...hosts], [`127.0.0.1:${info.port}`], 'the browser only ever talked to the local server');
  } finally {
    await browser.close();
    await t.ctx.dashboard.stop();
    t.cleanup();
  }
});
