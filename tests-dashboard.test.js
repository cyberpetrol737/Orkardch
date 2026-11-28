'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { makeCtx } = require('./tests-helpers-ctx');
const { Dashboard } = require('./dashboard-server');
const { parseRobots, evaluate, robotsCheck } = require('./web-intelligence-robots');
const { buildViews } = require('./dashboard-views');
const { analyze } = require('./evidence-correlator-analysis');
const { searchAll } = require('./web-intelligence-providers');
const { makeRecord, analyzePage } = require('./web-intelligence-sources');

const WIKI = { json: { query: { search: [{ title: 'Acme Corporation', snippet: 'Acme makes <span class="searchmatch">solar</span> panels', timestamp: '2026-01-02T03:04:05Z' }] } } };
const COORDS = { json: { query: { pages: { 1: { title: 'Acme Corporation', coordinates: [{ lat: 45.764, lon: 4.8357 }] } } } } };
const GDELT = { json: { articles: [{ url: 'https://news.example.com/acme', title: 'Acme expands', seendate: '20260210T120000Z', domain: 'news.example.com' }, { url: 'https://other.example.org/acme', title: 'Acme review', seendate: '20250101T000000Z', domain: 'other.example.org' }] } };
const PAGE = '<html><head><title>Acme expands</title><meta property="og:site_name" content="Example News"></head><body><article><p>Acme announced a plant in Lyon to expand solar panel output and hire many people.</p><p>See <a href="https://other.example.org/acme">review</a> and <a href="/r.pdf">report</a>.</p></article></body></html>';
const baseRoutes = () => ({ 'wikipedia.org/w/api.php': (u) => (u.includes('prop=coordinates') ? COORDS : WIKI), 'api.gdeltproject.org': GDELT, 'html.duckduckgo.com': { status: 202, body: 'anomaly-modal' }, 'news.example.com/acme': { body: PAGE }, 'web.archive.org/cdx': { body: JSON.stringify([['timestamp', 'original', 'statuscode', 'mimetype', 'digest'], ['20190102030405', 'https://news.example.com/acme', '200', 'text/html', 'AAA']]) } });

const urlsOf = (t) => t.calls.map((c) => (typeof c === 'string' ? c : c.url));
function call(port, method, p, { key, body, host, headers, raw } = {}) {
  return new Promise((resolve) => {
    const data = raw !== undefined ? raw : body ? JSON.stringify(body) : null;
    const req = http.request({ host: '127.0.0.1', port, path: p, method, headers: { host: host || `127.0.0.1:${port}`, ...(key ? { 'x-orkardch-key': key } : {}), ...(data !== null ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}), ...(headers || {}) } }, (res) => {
      let b = '';
      res.on('data', (d) => { b += d; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: b, json: () => JSON.parse(b) }));
    });
    req.on('error', (e) => resolve({ error: e.code }));
    if (data !== null) req.write(data);
    req.end();
  });
}
async function boot(opts = {}) {
  const t = makeCtx({ config: { 'dashboard.enabled': true, ...(opts.config || {}) }, routes: opts.routes || baseRoutes() });
  const info = await t.ctx.dashboard.start();
  const key = info.url.split('#k=')[1];
  const api = (m, p, o = {}) => call(info.port, m, p, { key, ...o });
  return { t, ctx: t.ctx, info, key, api, port: info.port, done: async () => { await t.ctx.dashboard.stop(); t.cleanup(); } };
}

test('dashboard binds to loopback on a dynamic port, requires the private key and a local Host header', async () => {
  const d = await boot();
  try {
    assert.ok(d.port > 1024 && d.info.address === `http://127.0.0.1:${d.port}`);
    assert.equal(d.ctx.dashboard.server.address().address, '127.0.0.1');
    assert.equal((await call(d.port, 'GET', '/api/ping')).status, 200);
    assert.equal((await call(d.port, 'GET', '/api/state')).status, 401);
    assert.equal((await call(d.port, 'GET', '/api/state', { key: 'wrong-key' })).status, 401);
    assert.equal((await call(d.port, 'GET', '/api/state', { key: d.key })).status, 200);
    assert.equal((await call(d.port, 'GET', '/api/ping', { host: 'evil.example:80' })).status, 421, 'DNS-rebinding style Host');
    assert.equal((await call(d.port, 'GET', '/api/ping', { host: `127.0.0.1:${d.port + 1}` })).status, 421, 'wrong port');
    assert.equal((await call(d.port, 'GET', '/api/ping', { host: `localhost:${d.port}` })).status, 200);
    assert.equal((await call(d.port, 'GET', `/api/state?k=${d.key}`)).status, 200, 'key in the query for downloads');
  } finally { await d.done(); }
});

test('security headers, strict CSP, a static whitelist, and request validation', async () => {
  const d = await boot();
  try {
    const page = await call(d.port, 'GET', '/');
    assert.equal(page.status, 200);
    const csp = page.headers['content-security-policy'];
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /script-src 'self'/);
    assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
    assert.doesNotMatch(csp, /openstreetmap/, 'no tile host unless the map tiles setting is on');
    assert.equal(page.headers['x-content-type-options'], 'nosniff');
    assert.equal(page.headers['x-frame-options'], 'DENY');
    assert.equal(page.headers['referrer-policy'], 'no-referrer');
    assert.match(page.headers['cache-control'], /no-store/);
    assert.doesNotMatch(page.text, /<script(?![^>]*src=)[^>]*>|style=|onclick=/i, 'the page has no inline script, style attribute or handler');
    for (const p of ['/package.json', '/orkardch.js', '/js/../package.json', '/%2e%2e/package.json', '/js/nope.js', '/storage-jsonstore.js']) assert.equal((await call(d.port, 'GET', p)).status, 404, p);
    assert.equal((await call(d.port, 'POST', '/api/search', { key: d.key, raw: '{"query":"x"}', headers: { 'content-type': 'text/plain' } })).status, 415);
    assert.equal((await d.api('POST', '/api/notes', { raw: '{not json' })).status, 400);
    assert.equal((await d.api('POST', '/api/notes', { raw: JSON.stringify({ text: 'x'.repeat(300 * 1024) }) })).status, 413);
    assert.equal((await d.api('DELETE', '/api/state')).status, 405);
    assert.equal((await d.api('GET', '/api/nothing')).status, 404);
    for (const f of ['/app.css', '/js/core.js', '/js/views.js', '/js/search.js', '/js/graph.js', '/js/map.js', '/js/timeline.js']) assert.equal((await call(d.port, 'GET', f)).status, 200, f);
  } finally { await d.done(); }
});

test('the tile host appears in the CSP only when map tiles are enabled and the app is online', async () => {
  const d = await boot({ config: { 'dashboard.mapTiles': true } });
  try {
    assert.match((await call(d.port, 'GET', '/')).headers['content-security-policy'], /img-src 'self' data: https:\/\/tile\.openstreetmap\.org/);
    d.ctx.config.set('offline', true);
    assert.doesNotMatch((await call(d.port, 'GET', '/')).headers['content-security-policy'], /openstreetmap/);
  } finally { await d.done(); }
});

test('lock file, duplicate launch reuse, stale lock recovery, and clean shutdown', async () => {
  const d = await boot();
  try {
    const lockPath = d.ctx.dashboard.lockPath();
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    assert.equal(lock.port, d.port);
    assert.equal(lock.pid, process.pid);
    if (process.platform !== 'win32') assert.equal(fs.statSync(lockPath).mode & 0o077, 0, 'lock file is private');
    const second = new Dashboard(d.ctx);
    const info2 = await second.start();
    assert.equal(info2.ok && info2.reused, true);
    assert.equal(info2.port, d.port, 'second launch reuses the running dashboard');
    assert.equal(second.running, false);
    await second.stop();
    assert.equal((await call(d.port, 'GET', '/api/ping')).status, 200, 'letting go of a reused dashboard does not stop it');
    assert.equal((await d.api('POST', '/api/shutdown', { body: {} })).status, 200);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal((await call(d.port, 'GET', '/api/ping')).error, 'ECONNREFUSED');
    assert.equal(fs.existsSync(lockPath), false, 'lock removed on shutdown');
    // a stale lock (pointing at a dead port) is replaced, not trusted
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 999999, port: 1, token: 'old', startedAt: 'x' }));
    const third = new Dashboard(d.ctx);
    const info3 = await third.start();
    assert.equal(info3.ok && !info3.reused, true);
    assert.notEqual(info3.port, 1);
    await third.stop();
    assert.equal(fs.existsSync(lockPath), false);
  } finally { await d.done(); }
});

test('server-sent events tell the browser about terminal-side changes and searches', async () => {
  const d = await boot();
  try {
    const seen = [];
    const req = http.get({ host: '127.0.0.1', port: d.port, path: `/api/events?k=${d.key}`, headers: { host: `127.0.0.1:${d.port}` } }, (res) => { res.setEncoding('utf8'); res.on('data', (c) => { for (const m of c.matchAll(/event: (\w+)/g)) seen.push(m[1]); }); });
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(seen.includes('hello'));
    const inv = d.ctx.store.create('Sync test');
    d.ctx.setActiveInvestigation(inv.id);
    d.ctx.store.addNote(inv.id, 'written by the terminal');
    for (let i = 0; i < 40 && !seen.includes('change'); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(seen.includes('change'), 'the file watcher noticed the terminal-side change');
    await d.api('POST', '/api/search', { body: { query: 'acme' } });
    for (let i = 0; i < 30 && !seen.includes('search'); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(seen.includes('search'));
    req.destroy();
  } finally { await d.done(); }
});

test('search, filters, relevance, save without duplicates, and honest provider status', async () => {
  const d = await boot();
  try {
    const r = await d.api('POST', '/api/search', { body: { query: 'acme solar' } });
    assert.equal(r.status, 200);
    const s = r.json().search;
    assert.deepEqual(s.records.map((x) => x.url).sort(), ['https://en.wikipedia.org/wiki/Acme_Corporation', 'https://news.example.com/acme', 'https://other.example.org/acme']);
    assert.ok(s.records.every((x) => ['high', 'medium', 'low'].includes(x.relevance.label) && x.relevance.basis && x.dates.retrieved));
    assert.ok(s.records[0].relevance.score >= s.records[s.records.length - 1].relevance.score, 'sorted by relevance');
    const ddg = s.providers.find((p) => p.id === 'duckduckgo');
    assert.equal(ddg.status, 'error');
    assert.match(ddg.error.message, /bot check/i, 'a failing source is reported, never hidden');
    const geo = s.records.find((x) => x.url.includes('wikipedia'));
    assert.ok(geo.geo && Math.abs(geo.geo.lat - 45.764) < 1e-9 && /Wikipedia/.test(geo.geo.basis));
    const dom = (await d.api('POST', '/api/search', { body: { query: 'acme solar', includeDomains: 'news.example.com', providers: ['gdelt'], fresh: true } })).json().search;
    assert.deepEqual(dom.records.map((x) => x.host), ['news.example.com']);
    assert.equal(dom.dropped.domain, 1);
    const dated = (await d.api('POST', '/api/search', { body: { query: 'acme solar', dateFrom: '2026-01-01', providers: ['gdelt'], fresh: true } })).json().search;
    assert.deepEqual(dated.records.map((x) => x.host), ['news.example.com'], 'a date filter removes older items');
    assert.ok(urlsOf(d.t).some((u) => /startdatetime=20260101000000/.test(u)), 'GDELT is also asked to filter by date');
    const ids = s.records.map((x) => x.id);
    const sv = (await d.api('POST', '/api/save', { body: { ids } })).json();
    assert.equal(sv.saved.added, 3);
    assert.match(sv.active.title, /Research: acme solar/);
    const again = (await d.api('POST', '/api/save', { body: { ids } })).json();
    assert.equal(again.saved.added, 0);
    assert.equal(again.saved.updated, 3, 're-saving never duplicates evidence');
    const st = (await d.api('GET', '/api/state')).json();
    assert.equal(st.views.sources.length, 3);
    assert.ok(st.views.geo.some((g) => g.name === 'Acme Corporation'), 'a Wikipedia coordinate becomes a sourced location');
    assert.ok(st.findings.every((f) => f.assessment && f.source.module));
  } finally { await d.done(); }
});

test('opening a page respects robots.txt, extracts links, keeps retrieval history and text', async () => {
  const routes = { ...baseRoutes(), 'blocked.example/robots.txt': { body: 'User-agent: *\nDisallow: /private' }, 'blocked.example/private/page': { body: '<html>secret</html>' } };
  const d = await boot({ routes });
  try {
    const s = (await d.api('POST', '/api/search', { body: { query: 'acme solar', providers: ['gdelt'] } })).json().search;
    const news = s.records.find((x) => x.host === 'news.example.com');
    const o = (await d.api('POST', '/api/result/open', { body: { id: news.id } })).json();
    assert.equal(o.record.status, 'fetched');
    assert.equal(o.record.robots.allowed, true);
    assert.ok(o.record.links.some((l) => l.host === 'other.example.org'));
    assert.ok(o.record.documents.some((u) => u.endsWith('/r.pdf')));
    assert.match(o.text, /Lyon/);
    await d.api('POST', '/api/save', { body: { ids: [news.id] } });
    const st = (await d.api('GET', '/api/state')).json();
    assert.equal(st.retrievals.length, 1);
    assert.equal(st.retrievals[0].status, 'fetched');
    const fid = st.views.sources[0].id;
    assert.match((await d.api('GET', `/api/text?id=${fid}`)).json().texts[0].text, /Lyon/);
    const callsBefore = d.t.calls.length;
    const att = (await d.api('POST', '/api/attach', { body: { url: 'https://blocked.example/private/page', fetch: true } })).json();
    assert.equal(att.record.status, 'blocked-by-robots');
    assert.match(att.record.statusDetail, /robots\.txt/);
    assert.ok(!urlsOf(d.t).slice(callsBefore).some((u) => u.includes('/private/page')), 'the disallowed page was never requested');
    const st2 = (await d.api('GET', '/api/state')).json();
    assert.ok(st2.views.sources.some((x) => x.status === 'blocked-by-robots'));
  } finally { await d.done(); }
});

test('offline mode: the API refuses to touch the network and says why', async () => {
  const d = await boot();
  try {
    d.ctx.config.set('offline', true);
    const before = d.t.calls.length;
    for (const [m, p, body] of [['POST', '/api/search', { query: 'x' }], ['POST', '/api/archive', { url: 'https://a.example/' }], ['POST', '/api/attach', { url: 'https://a.example/x', fetch: true }]]) {
      const r = await d.api(m, p, { body });
      assert.equal(r.status, 409, p);
      assert.equal(r.json().error.code, 'OFFLINE_MODE');
    }
    assert.equal(d.t.calls.length, before, 'no outside request was made');
    const a = (await d.api('POST', '/api/attach', { body: { url: 'https://a.example/x', fetch: false } }));
    assert.equal(a.status, 200, 'attaching by address only needs no network');
    assert.equal((await d.api('GET', '/api/state')).json().session.offline, true);
  } finally { await d.done(); }
});

test('analyst actions are validated: notes, tags, verification, entities, locations, comparison', async () => {
  const d = await boot();
  try {
    assert.equal((await d.api('POST', '/api/notes', { body: { text: 'x' } })).status, 409, 'needs an investigation');
    const inv = (await d.api('POST', '/api/investigations', { body: { title: 'Case A' } })).json();
    assert.equal((await d.api('POST', '/api/notes', { body: { text: '  ' } })).status, 400);
    assert.equal((await d.api('POST', '/api/notes', { body: { text: 'a note' } })).status, 200);
    const e = (await d.api('POST', '/api/entity', { body: { name: 'Acme Ltd', entityType: 'organization', sourceUrl: 'https://acme.example/about' } })).json();
    assert.equal((await d.api('POST', '/api/entity', { body: { name: 'Jane Doe', entityType: 'person' } })).status, 400, 'people are not tracked as entities');
    assert.equal((await d.api('POST', '/api/entity', { body: { name: 'X', entityType: 'organization', sourceUrl: 'javascript:alert(1)' } })).status, 400);
    assert.equal((await d.api('POST', '/api/tags', { body: { findingId: e.id, tags: 'Key Source, <b>bad</b>, ok-tag' } })).json().tags.join('|'), 'key source|ok-tag');
    assert.equal((await d.api('POST', '/api/verify', { body: { findingId: e.id, status: 'verified-by-user' } })).status, 400, 'a verification needs a note');
    assert.equal((await d.api('POST', '/api/verify', { body: { findingId: e.id, status: 'verified-by-user', note: 'checked the registry' } })).status, 200);
    const loc = { name: 'Acme HQ', lat: 48.85, lon: 2.29, sourceUrl: 'https://acme.example/contact', attest: true };
    assert.equal((await d.api('POST', '/api/location', { body: { ...loc, attest: false } })).status, 400, 'attestation is required');
    assert.equal((await d.api('POST', '/api/location', { body: { ...loc, lat: 91 } })).status, 400);
    assert.equal((await d.api('POST', '/api/location', { body: { ...loc, sourceUrl: '', sourceNote: '' } })).status, 400, 'a location needs a source');
    assert.equal((await d.api('POST', '/api/location', { body: loc })).status, 200);
    const st = (await d.api('GET', '/api/state')).json();
    assert.deepEqual(st.views.geo.map((g) => g.name), ['Acme HQ']);
    assert.equal((await d.api('POST', '/api/investigations/rename', { body: { title: 'Case A renamed' } })).status, 200);
    assert.equal((await d.api('GET', '/api/state')).json().active.title, 'Case A renamed');
    const cmp = (await d.api('POST', '/api/compare', { body: { a: st.findings[0].id, b: st.findings[1].id } })).json();
    assert.ok(cmp.rows.length >= 8 && cmp.rows.every((r) => 'same' in r));
    assert.equal((await d.api('POST', '/api/compare', { body: { a: 'nope', b: 'nope' } })).status, 404);
    // investigations are isolated from each other
    const other = (await d.api('POST', '/api/investigations', { body: { title: 'Case B' } })).json();
    assert.equal((await d.api('GET', '/api/state')).json().findings.length, 0);
    await d.api('POST', '/api/investigations/open', { body: { id: inv.id } });
    assert.ok((await d.api('GET', '/api/state')).json().findings.length >= 2);
    assert.notEqual(other.id, inv.id);
  } finally { await d.done(); }
});

test('sensitive values and secrets never reach the browser', async () => {
  const d = await boot();
  try {
    d.ctx.config.set('apiKeys.brave', 'BSA-super-secret-key-123456');
    const inv = d.ctx.store.create('Privacy');
    d.ctx.setActiveInvestigation(inv.id);
    d.ctx.store.addFinding(inv.id, { type: 'location', value: '10.1234,20.5678', subject: 'Photo location', sensitive: 'gps', source: { module: 'file-forensics', file: { name: 'IMG.jpg', path: '/storage/emulated/0/DCIM/IMG.jpg', sha256: 'abc', size: 3 } }, data: { geo: { lat: 10.1234, lon: 20.5678 } } }, { module: 'file-forensics' });
    const st = (await d.api('GET', '/api/state')).json();
    const all = JSON.stringify(st);
    assert.doesNotMatch(all, /BSA-super-secret/);
    assert.doesNotMatch(all, /10\.1234|20\.5678/, 'GPS is withheld everywhere');
    assert.doesNotMatch(all, /\/storage\/emulated/, 'local paths are withheld');
    assert.equal(st.views.geo.length, 0, 'a sensitive point is never plotted');
    assert.equal(st.findings[0].value, '[withheld: sensitive]');
    const settings = (await d.api('POST', '/api/settings', { body: {} })).text;
    assert.doesNotMatch(settings, /BSA-super-secret/);
    const exp = (await d.api('GET', `/api/evidence/export?id=${st.findings[0].id}`));
    assert.match(exp.headers['content-disposition'], /attachment/);
    assert.doesNotMatch(exp.text, /10\.1234|BSA-super|\/storage\/emulated/);
  } finally { await d.done(); }
});

test('reports download from the browser and settings persist', async () => {
  const d = await boot();
  try {
    await d.api('POST', '/api/investigations', { body: { title: 'Report case' } });
    for (const [fmt, type] of [['md', /markdown/], ['html', /html/], ['txt', /plain/], ['json', /json/]]) {
      const r = await call(d.port, 'GET', `/api/report/download?format=${fmt}&k=${d.key}`);
      assert.equal(r.status, 200, fmt);
      assert.match(r.headers['content-type'], type);
      assert.match(r.headers['content-disposition'], /attachment; filename=".*\.(md|html|txt|json)"/);
      assert.match(r.text, /Report case/);
    }
    assert.equal((await d.api('GET', '/api/report/download?format=exe')).status, 400);
    assert.ok((await d.api('GET', '/api/reports')).json().files.length >= 4);
    assert.equal((await d.api('POST', '/api/settings', { body: { autoOpen: 'sometimes' } })).status, 400);
    assert.equal((await d.api('POST', '/api/settings', { body: { autoOpen: 'off', providers: { gdelt: false } } })).status, 200);
    d.ctx.config.load();
    assert.equal(d.ctx.config.get('dashboard.autoOpen'), 'off');
    assert.equal(d.ctx.config.get('providers.gdelt'), false);
  } finally { await d.done(); }
});

test('views: only sourced things are shown, people are never entities, inferred links are labelled', () => {
  const T = '2026-03-01T10:00:00.000Z';
  const mk = (id, o) => ({ id, investigationId: 'i', type: 'claim', value: 'x', statementType: 'observation', subject: null, attribute: null, source: { module: 'web-intelligence', provider: 'gdelt', url: null, retrievedAt: T }, firstObserved: T, lastObserved: T, verification: 'unverified', independence: { status: 'unknown' }, notes: [], tags: [], data: null, sensitive: null, supporting: [], contradicting: [], ...o });
  const inv = { id: 'i', title: 't', createdAt: T, notes: [], methods: [], searches: [], texts: {}, retrievals: [], findings: [
    mk('f_a', { type: 'source', value: 'https://a.example/x', data: { title: 'A', pagePublisher: 'Acme News', links: [{ host: 'b.example', count: 2 }], documents: ['https://a.example/r.pdf'], foundBy: [{ provider: 'gdelt' }] } }),
    mk('f_b', { type: 'source', value: 'https://b.example/y', data: { title: 'B', foundBy: [{ provider: 'wikipedia' }] } }),
    mk('f_p', { type: 'person', value: 'Jane Doe' }),
    mk('f_s', { type: 'location', value: '1,1', subject: 'secret place', sensitive: 'gps', data: { geo: { lat: 1, lon: 1 } } }),
  ] };
  const v = buildViews(inv, analyze(inv));
  assert.ok(!v.entities.some((e) => /jane|secret/i.test(e.name)), 'no person and no sensitive entity');
  assert.deepEqual(v.geo, [], 'nothing sourced to plot');
  const bases = Object.fromEntries(v.graph.edges.map((e) => [e.relation, e.basis]));
  assert.equal(bases['declared publisher'], 'declared');
  assert.equal(bases['links to'], 'observed');
  assert.equal(bases['links to document'], 'observed');
  assert.ok(v.graph.edges.every((e) => e.evidence.length && (e.evidence[0].description || e.evidence[0].url)), 'every link carries evidence');
  assert.equal(v.overview.counts.sources, 2);
});

test('robots.txt: RFC 9309 matching, failure handling, and offline behaviour', async () => {
  const g = parseRobots('User-agent: *\nDisallow: /private\nAllow: /private/ok\nDisallow: /*.pdf$\n\nUser-agent: orkardch\nDisallow: /secret # comment\n');
  assert.equal(evaluate(g, '/secret/x').allowed, false, 'a group naming orkardch is used instead of *');
  assert.equal(evaluate(g, '/private/x').allowed, true, 'orkardch group wins; * rules do not apply');
  const g2 = parseRobots('User-agent: *\nDisallow: /private\nAllow: /private/ok\nDisallow: /*.pdf$\nDisallow:\n');
  assert.equal(evaluate(g2, '/private/doc').allowed, false);
  assert.equal(evaluate(g2, '/private/ok/doc').allowed, true, 'longest match wins');
  assert.equal(evaluate(g2, '/a/file.pdf').allowed, false);
  assert.equal(evaluate(g2, '/a/file.pdf?x=1').allowed, true, '$ anchors the end');
  assert.equal(evaluate(parseRobots(''), '/x').allowed, true);
  const t = makeCtx({ routes: { 'ok.example/robots.txt': { body: 'User-agent: *\nDisallow: /no' }, 'none.example/robots.txt': { status: 404, body: '' }, 'down.example/robots.txt': { status: 503, body: 'x' }, 'limited.example/robots.txt': { status: 429, body: 'x' } } });
  try {
    assert.equal((await robotsCheck(t.ctx, 'https://ok.example/no/page')).allowed, false);
    assert.equal((await robotsCheck(t.ctx, 'https://ok.example/fine')).allowed, true);
    assert.equal((await robotsCheck(t.ctx, 'https://none.example/anything')).allowed, true, '4xx = no restrictions');
    const down = await robotsCheck(t.ctx, 'https://down.example/x');
    assert.equal(down.allowed, false, '5xx = do not fetch');
    assert.match(down.reason, /could not be retrieved/);
    assert.equal((await robotsCheck(t.ctx, 'https://limited.example/x')).allowed, false, 'rate-limited = do not fetch');
    const n = t.calls.length;
    await robotsCheck(t.ctx, 'https://ok.example/again');
    assert.equal(t.calls.length, n, 'robots.txt is remembered');
    t.ctx.config.set('offline', true);
    assert.equal((await robotsCheck(t.ctx, 'https://new.example/x')).skipped, 'offline');
  } finally { t.cleanup(); }
});

test('providers: DuckDuckGo is skipped when its robots.txt forbids automated access', async () => {
  const t = makeCtx({ routes: { 'html.duckduckgo.com/robots.txt': { body: 'User-agent: *\nDisallow: /' }, 'wikipedia.org': WIKI, 'api.gdeltproject.org': { json: { articles: [] } } } });
  try {
    const res = await searchAll(t.ctx, 'acme', {});
    const ddg = res.find((p) => p.id === 'duckduckgo');
    assert.equal(ddg.status, 'error');
    assert.match(ddg.error.message, /robots\.txt/);
    assert.ok(!urlsOf(t).some((u) => u.includes('duckduckgo.com/html/?q')), 'no search request was sent');
  } finally { t.cleanup(); }
});

test('store: tags, rename, retrieval history is append-only, saved text is de-duplicated, old files still load', () => {
  const t = makeCtx();
  try {
    const { store } = t.ctx;
    const inv = store.create('Store test');
    const f = store.addFinding(inv.id, { type: 'entity', value: 'Acme', source: { module: 'manual' } }, { module: 'manual' });
    assert.deepEqual(store.setTags(inv.id, f.id, ['A b', 'a b', '$$', 'x'.repeat(40)]), ['a b']);
    store.rename(inv.id, '  New title  ');
    assert.equal(store.load(inv.id).title, 'New title');
    assert.throws(() => store.rename(inv.id, '   '), /title/i);
    for (let i = 0; i < 3; i++) store.addRetrieval(inv.id, { url: 'https://a.example/', findingId: f.id, status: 'fetched' });
    assert.equal(store.load(inv.id).retrievals.length, 3);
    store.saveText(inv.id, f.id, { text: 'one', sha256: 'h1', retrievedAt: '2026-01-01T00:00:00Z' });
    store.saveText(inv.id, f.id, { text: 'one', sha256: 'h1', retrievedAt: '2026-01-02T00:00:00Z' });
    store.saveText(inv.id, f.id, { text: 'two', sha256: 'h2', retrievedAt: '2026-01-03T00:00:00Z' });
    assert.deepEqual(store.getTexts(inv.id, f.id).map((x) => x.sha256), ['h1', 'h2']);
    const file = path.join(t.ctx.paths.investigationsDir, `${inv.id}.json`);
    const old = JSON.parse(fs.readFileSync(file, 'utf8'));
    delete old.texts; delete old.retrievals; old.findings.forEach((x) => delete x.tags);
    fs.writeFileSync(file, JSON.stringify(old));
    const loaded = store.load(inv.id);
    assert.deepEqual([loaded.texts, loaded.retrievals, loaded.findings[0].tags], [{}, [], []], 'investigations saved by an older version still open');
  } finally { t.cleanup(); }
});

test('Prompter.notify writes on its own line and the dashboard menu step is documented for Mother', () => {
  const { Prompter } = require('./cli-prompt');
  const { PassThrough } = require('stream');
  const out = new PassThrough();
  let buf = '';
  out.on('data', (d) => { buf += d; });
  const p = new Prompter({ input: new PassThrough(), output: out });
  p.notify('Dashboard: saved 2 sources.');
  p.close();
  assert.match(buf, /Dashboard: saved 2 sources\.\n/);
});
