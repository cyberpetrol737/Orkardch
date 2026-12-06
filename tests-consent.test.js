'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const { makeCtx } = require('./tests-helpers-ctx');
const { runtime } = require('./number-intelligence-runtime');

const START = Date.parse('2026-12-01T10:00:00Z');
function setup(config = {}, routes = {}) {
  const t = makeCtx({ config: { 'dashboard.enabled': true, ...config }, routes });
  const clock = { t: START };
  t.ctx.services.now = () => clock.t;
  const rt = runtime(t.ctx);
  return { t, ctx: t.ctx, clock, mgr: rt.consent, server: rt.server, done: async () => { await rt.server.stop(); await t.ctx._dashboard && t.ctx._dashboard.stop(); t.cleanup(); } };
}
const invite = (mgr, o = {}) => mgr.createInvite({ label: 'Case officer', purpose: 'Checking you arrived safely', durationMinutes: 30, ...o });
const pt = (lat = 48.8584, lon = 2.2945, accuracy = 18) => ({ lat, lon, accuracy, ts: START });
const fails = (fn, code) => assert.throws(fn, (e) => (code ? e.code === code : true), code);

test('lifecycle: pending, approved by the recipient, updates, stopped by the recipient', async () => {
  const s = setup();
  try {
    const inv = s.ctx.store.create('Case'); s.ctx.setActiveInvestigation(inv.id);
    const { id, token, session } = invite(s.mgr, { investigationId: inv.id });
    assert.equal(session.status, 'pending');
    assert.deepEqual(s.mgr.inviteInfo(token), { status: 'pending', label: 'Case officer', purpose: 'Checking you arrived safely', durationMinutes: 30, inviteExpiresAt: START + 30 * 60000, now: START });
    assert.equal(s.mgr.inviteInfo('x'.repeat(43)), null, 'an unknown token reveals nothing');
    const ap = s.mgr.approve(token);
    assert.equal(ap.endsAt, START + 30 * 60000);
    fails(() => s.mgr.approve(token), 'NOT_PENDING');
    assert.equal(s.mgr.details(id).points.length, 0, 'nothing is held before the first update');
    assert.equal(s.mgr.list()[0].freshness, 'waiting');
    s.clock.t += 3000; s.mgr.submit(ap.sessionToken, pt());
    s.clock.t += 3000; s.mgr.submit(ap.sessionToken, pt(48.8590, 2.2950, 12));
    const d = s.mgr.details(id);
    assert.deepEqual(d.points.map((p) => [p.lat, p.lon, p.accuracy]), [[48.8584, 2.2945, 18], [48.859, 2.295, 12]]);
    assert.equal(d.updates, 2);
    assert.equal(s.mgr.status(ap.sessionToken).active, true);
    s.mgr.stop(ap.sessionToken);
    assert.equal(s.mgr.list()[0].status, 'stopped');
    assert.equal(s.mgr.list()[0].endReason, 'stopped');
    s.clock.t += 5000;
    assert.throws(() => s.mgr.submit(ap.sessionToken, pt()), (e) => e.code === 'ENDED' && e.reason === 'stopped');
    const audit = s.ctx.store.load(inv.id).findings.find((f) => f.type === 'consent_session');
    assert.equal(audit.value, 'stopped');
    assert.doesNotMatch(JSON.stringify(audit), /48\.85|2\.29/, 'the audit record carries no coordinates');
  } finally { await s.done(); }
});

test('an invitation cannot be created without a clear sender, reason and sane times; abuse is capped', async () => {
  const s = setup();
  try {
    fails(() => invite(s.mgr, { label: '' }), 'BAD_LABEL');
    fails(() => invite(s.mgr, { purpose: 'hi' }), 'BAD_PURPOSE');
    fails(() => invite(s.mgr, { durationMinutes: 2 }), 'BAD_DURATION');
    fails(() => invite(s.mgr, { durationMinutes: 9999 }), 'BAD_DURATION');
    fails(() => invite(s.mgr, { inviteMinutes: 1 }), 'BAD_INVITE');
    for (let i = 0; i < 10; i++) invite(s.mgr);
    fails(() => invite(s.mgr), 'TOO_MANY');
  } finally { await s.done(); }
});

test('declining, revoking, and running out of time all end sharing; the recipient is told why', async () => {
  const s = setup();
  try {
    const a = invite(s.mgr); assert.equal(s.mgr.decline(a.token), true);
    assert.equal(s.mgr.list().find((x) => x.id === a.id).status, 'declined');
    fails(() => s.mgr.approve(a.token), 'NOT_PENDING');
    const b = invite(s.mgr); const apb = s.mgr.approve(b.token);
    s.clock.t += 3000; s.mgr.submit(apb.sessionToken, pt());
    assert.equal(s.mgr.revoke(b.id).status, 'revoked');
    s.clock.t += 3000;
    assert.throws(() => s.mgr.submit(apb.sessionToken, pt()), (e) => e.code === 'ENDED' && e.reason === 'revoked');
    assert.deepEqual(s.mgr.status(apb.sessionToken), { active: false, reason: 'revoked', endsAt: apb.endsAt, updates: 1 });
    const c = invite(s.mgr, { inviteMinutes: 10 });
    s.clock.t += 11 * 60000;
    assert.equal(s.mgr.inviteInfo(c.token).status, 'invite-expired');
    fails(() => s.mgr.approve(c.token), 'NOT_PENDING');
    const d = invite(s.mgr, { durationMinutes: 15, inviteMinutes: 60 }); const apd = s.mgr.approve(d.token);
    s.clock.t += 16 * 60000;
    assert.throws(() => s.mgr.submit(apd.sessionToken, pt()), (e) => e.code === 'ENDED' && e.reason === 'expired');
    assert.equal(s.mgr.list().find((x) => x.id === d.id).status, 'expired');
  } finally { await s.done(); }
});

test('freshness: waiting, current, then stale when updates stop', async () => {
  const s = setup();
  try {
    const { id, token } = invite(s.mgr); const ap = s.mgr.approve(token);
    const f = () => s.mgr.list().find((x) => x.id === id).freshness;
    assert.equal(f(), 'waiting');
    s.clock.t += 3000; s.mgr.submit(ap.sessionToken, pt());
    s.clock.t += 30000; assert.equal(f(), 'current');
    s.clock.t += 80000; assert.equal(f(), 'stale');
    assert.equal(s.mgr.list().find((x) => x.id === id).secondsSinceUpdate, 110);
  } finally { await s.done(); }
});

test('location values are validated and updates are throttled', async () => {
  const s = setup();
  try {
    const { token } = invite(s.mgr); const ap = s.mgr.approve(token);
    s.clock.t += 3000;
    for (const bad of [{ lat: 91, lon: 0 }, { lat: 0, lon: 181 }, { lat: 'x', lon: 1 }, { lat: NaN, lon: 1 }, { lat: 1, lon: 1, accuracy: -5 }, { lat: 1, lon: 1, accuracy: 1e9 }, null, {}, { lat: null, lon: null }, { lat: '', lon: '' }, { lat: true, lon: false }, { lat: [], lon: [] }]) fails(() => s.mgr.submit(ap.sessionToken, bad), 'BAD_POINT');
    s.mgr.submit(ap.sessionToken, pt());
    s.clock.t += 500;
    fails(() => s.mgr.submit(ap.sessionToken, pt()), 'TOO_FAST');
    fails(() => s.mgr.submit('y'.repeat(43), pt()), 'INVALID');
  } finally { await s.done(); }
});

test('at rest: tokens are only hashed, coordinates are encrypted, and tampering is detected', async () => {
  const s = setup();
  try {
    const { id, token } = invite(s.mgr); const ap = s.mgr.approve(token);
    s.clock.t += 3000; s.mgr.submit(ap.sessionToken, pt(48.858412, 2.294512, 18));
    const raw = fs.readFileSync(s.mgr.file, 'utf8');
    assert.ok(!raw.includes(token) && !raw.includes(ap.sessionToken), 'no token is stored');
    assert.ok(!/48\.858|2\.2945/.test(raw), 'no readable coordinates are stored');
    assert.match(raw, /"inviteHash": ?"[0-9a-f]{64}"/);
    if (process.platform !== 'win32') { assert.equal(fs.statSync(s.mgr.file).mode & 0o077, 0); assert.equal(fs.statSync(s.mgr.keyFile).mode & 0o077, 0); }
    const data = JSON.parse(raw);
    const enc = data.sessions[id].points[0].enc;
    data.sessions[id].points[0].enc = `${enc.slice(0, -6)}AAAAAA`;
    fs.writeFileSync(s.mgr.file, JSON.stringify(data));
    const d = s.mgr.details(id);
    assert.equal(d.points.length, 0, 'a tampered point is never trusted');
    assert.equal(d.tampered, true);
    const other = setup();
    try { other.mgr.dir = s.mgr.dir; other.mgr.file = s.mgr.file; other.mgr.keyFile = `${s.mgr.keyFile}.other`; assert.equal(other.mgr.details(id).points.length, 0, 'the wrong key reads nothing'); } finally { await other.done(); }
  } finally { await s.done(); }
});

test('retention: points are deleted after the configured hours, or at once when set to zero', async () => {
  const s = setup({ 'numbers.consent.retentionHours': 2 });
  try {
    const { id, token } = invite(s.mgr); const ap = s.mgr.approve(token);
    s.clock.t += 3000; s.mgr.submit(ap.sessionToken, pt());
    s.mgr.stop(ap.sessionToken);
    assert.equal(s.mgr.list().find((x) => x.id === id).pointsKept, 1);
    s.clock.t += 61 * 60000; assert.equal(s.mgr.list().find((x) => x.id === id).pointsKept, 1, 'still held within the retention period');
    s.clock.t += 61 * 60000; assert.equal(s.mgr.list().find((x) => x.id === id).pointsKept, 0, 'deleted after it');
    s.ctx.config.set('numbers.consent.retentionHours', 0);
    const z = invite(s.mgr); const apz = s.mgr.approve(z.token);
    s.clock.t += 3000; s.mgr.submit(apz.sessionToken, pt());
    s.mgr.stop(apz.sessionToken);
    assert.equal(s.mgr.list().find((x) => x.id === z.id).pointsKept, 0, 'zero means delete the moment sharing ends');
    s.mgr.remove(id);
    fails(() => s.mgr.details(id), 'NOT_FOUND');
  } finally { await s.done(); }
});

// ---------------------------------------------------------------- the consent server over real HTTP
function call(port, method, path, { body, raw, host, headers, bearer } = {}) {
  return new Promise((resolve) => {
    const data = raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : null;
    const req = http.request({ host: '127.0.0.1', port, path, method, headers: { host: host || `127.0.0.1:${port}`, ...(data !== null ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}), ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...(headers || {}) } }, (res) => { let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => { let j = null; try { j = JSON.parse(b); } catch { /* html */ } resolve({ status: res.statusCode, headers: res.headers, text: b, json: j }); }); });
    req.on('error', (e) => resolve({ error: e.code }));
    if (data !== null) req.write(data);
    req.end();
  });
}

test('consent server: exposes only the invitation page and consent API, with strict headers', async () => {
  const s = setup();
  try {
    const info = await s.server.start();
    assert.equal(info.ok, true);
    assert.equal(s.server.server.address().address, '127.0.0.1');
    const { token } = invite(s.mgr);
    const page = await call(info.port, 'GET', `/s/${token}`);
    assert.equal(page.status, 200);
    assert.match(page.headers['content-security-policy'], /default-src 'none'; script-src 'self'/);
    assert.doesNotMatch(page.headers['content-security-policy'], /unsafe-inline|unsafe-eval/);
    assert.match(page.headers['permissions-policy'], /geolocation=\(self\)/);
    assert.equal(page.headers['referrer-policy'], 'no-referrer');
    assert.match(page.headers['x-robots-tag'], /noindex/);
    assert.doesNotMatch(page.text, /<script(?![^>]*src=)|style=|onclick=/i);
    assert.equal((await call(info.port, 'GET', '/s/' + 'z'.repeat(43))).status, 200, 'the page is identical for unknown tokens (nothing to probe)');
    for (const p of ['/', '/api/state', '/api/ping', '/api/events', '/package.json', '/orkardch.js', '/../package.json', '/dashboard-api.js', '/s/short']) assert.equal((await call(info.port, 'GET', p)).status, 404, p);
    assert.equal((await call(info.port, 'GET', '/share.js')).status, 200);
    assert.equal((await call(info.port, 'GET', '/share.css')).status, 200);
    assert.equal((await call(info.port, 'GET', '/api/invite/info', {})).status, 404);
    assert.equal((await call(info.port, 'PUT', '/api/invite/info', { body: {} })).status, 404);
    assert.equal((await call(info.port, 'GET', '/', { host: 'evil.example' })).status, 421, 'wrong Host');
    assert.equal((await call(info.port, 'POST', '/api/invite/info', { raw: '{"token":"x"}', headers: { 'content-type': 'text/plain' } })).status, 415);
    assert.equal((await call(info.port, 'POST', '/api/invite/info', { raw: 'x'.repeat(5000) })).status, 413);
    assert.equal((await call(info.port, 'POST', '/api/invite/info', { raw: '{nope' })).status, 400);
  } finally { await s.done(); }
});

test('consent server: the whole flow, one-time approval, revocation reaches the recipient, nothing leaks', async () => {
  const s = setup();
  try {
    const { port } = await s.server.start();
    const { id, token } = invite(s.mgr);
    const same = await call(port, 'POST', '/api/invite/info', { body: { token: 'q'.repeat(43) } });
    const malformed = await call(port, 'POST', '/api/invite/info', { body: { token: '<script>' } });
    assert.deepEqual([same.status, malformed.status], [404, 404]);
    assert.deepEqual(same.json, malformed.json, 'unknown and malformed tokens look identical');
    const info = await call(port, 'POST', '/api/invite/info', { body: { token } });
    assert.deepEqual([info.status, info.json.status, info.json.label], [200, 'pending', 'Case officer']);
    assert.equal((await call(port, 'POST', '/api/invite/approve', { body: { token } })).status, 400, 'approval must be explicit');
    assert.equal((await call(port, 'POST', '/api/invite/approve', { body: { token, confirm: 'yes' } })).status, 400);
    const ap = await call(port, 'POST', '/api/invite/approve', { body: { token, confirm: true } });
    assert.equal(ap.status, 200);
    assert.equal((await call(port, 'POST', '/api/invite/approve', { body: { token, confirm: true } })).status, 409, 'an invitation works once');
    const sess = ap.json.sessionToken;
    assert.equal((await call(port, 'POST', '/api/session/location', { body: pt() })).status, 404, 'no bearer token');
    assert.equal((await call(port, 'POST', '/api/session/location', { body: pt(), bearer: token })).status, 404, 'the invitation token cannot send locations');
    s.clock.t += 3000;
    const ok = await call(port, 'POST', '/api/session/location', { body: { lat: 48.8584, lon: 2.2945, accuracy: 20, ts: 1 }, bearer: sess });
    assert.deepEqual([ok.status, ok.json.active, ok.json.updates], [200, true, 1]);
    assert.equal((await call(port, 'POST', '/api/session/location', { body: { lat: 200, lon: 0 }, bearer: sess })).status, 400);
    assert.equal((await call(port, 'POST', '/api/session/status', { body: {}, bearer: sess })).json.active, true);
    s.mgr.revoke(id);
    s.clock.t += 3000;
    const gone = await call(port, 'POST', '/api/session/location', { body: pt(), bearer: sess });
    assert.deepEqual([gone.status, gone.json.active, gone.json.reason], [410, false, 'revoked']);
    assert.equal((await call(port, 'POST', '/api/session/status', { body: {}, bearer: sess })).json.reason, 'revoked');
    assert.ok(!JSON.stringify(gone.json).match(/48\.85|Case officer/), 'an ended session gives back nothing');
    const again = await call(port, 'POST', '/api/invite/info', { body: { token } });
    assert.equal(again.json.status, 'active' === again.json.status ? 'active' : again.json.status);
    assert.notEqual(again.json.status, 'pending');
  } finally { await s.done(); }
});

test('consent server: stopping from the recipient side, and guessing is throttled', async () => {
  const s = setup();
  try {
    const { port } = await s.server.start();
    const { id, token } = invite(s.mgr);
    const sess = (await call(port, 'POST', '/api/invite/approve', { body: { token, confirm: true } })).json.sessionToken;
    assert.equal((await call(port, 'POST', '/api/session/stop', { body: {}, bearer: sess })).status, 200);
    assert.equal(s.mgr.list().find((x) => x.id === id).status, 'stopped');
    let last = 0;
    for (let i = 0; i < 30; i++) last = (await call(port, 'POST', '/api/invite/info', { body: { token: `${'g'.repeat(40)}${String(i).padStart(3, '0')}` } })).status;
    assert.equal(last, 429, 'repeated wrong guesses are cut off');
  } finally { await s.done(); }
});

test('reachability: an address must be https (or local), and without one links open on this phone only', async () => {
  const s = setup();
  try {
    await s.server.start();
    assert.equal(s.server.reachability().kind, 'this-device-only');
    assert.match(s.server.reachability().note, /only opens on THIS phone/);
    const check = (v) => { s.ctx.config.set('numbers.consent.publicBaseUrl', v); return s.server.reachability(); };
    assert.equal(check('http://example.com').kind, 'insecure');
    assert.equal(check('https://abc.example/path').kind, 'invalid');
    assert.equal(check('not a url').kind, 'invalid');
    const ok = check('https://abc.example');
    assert.deepEqual([ok.kind, ok.base], ['public-https', 'https://abc.example']);
    assert.equal(s.server.inviteUrl('TOKEN'), 'https://abc.example/s/TOKEN');
    assert.equal(check('http://localhost:3000').kind, 'this-device-only');
    check('https://abc.example');
    const { port } = s.server.info();
    assert.equal((await call(port, 'GET', '/share.css', { host: 'abc.example' })).status, 200, 'the tunnel\'s public host is accepted');
    assert.equal((await call(port, 'GET', '/share.css', { host: 'other.example' })).status, 421);
  } finally { await s.done(); }
});

// ---------------------------------------------------------------- the investigator side, through the dashboard
test('dashboard routes: an invitation needs an explicit confirmation and a real reason; sessions can be revoked and deleted', async () => {
  const s = setup();
  try {
    const dinfo = await s.ctx.dashboard.start();
    const key = dinfo.url.split('#k=')[1];
    const api = (m, p, body) => call(dinfo.port, m, p, { body, headers: { 'x-orkardch-key': key } });
    const good = { label: 'Case officer', purpose: 'Checking you arrived safely', durationMinutes: 30, agreed: true };
    assert.equal((await api('POST', '/api/consent/invite', { ...good, agreed: false })).status, 400);
    assert.equal((await api('POST', '/api/consent/invite', { ...good, purpose: 'hi' })).status, 400);
    s.ctx.config.set('numbers.consent.publicBaseUrl', 'http://example.com');
    assert.equal((await api('POST', '/api/consent/invite', good)).status, 409, 'an insecure public address is refused');
    s.ctx.config.set('numbers.consent.publicBaseUrl', '');
    const made = await api('POST', '/api/consent/invite', good);
    assert.equal(made.status, 200);
    assert.match(made.json.inviteUrl, /^http:\/\/127\.0\.0\.1:\d+\/s\/[A-Za-z0-9_-]{40,}$/);
    assert.equal(made.json.reach.kind, 'this-device-only');
    const id = made.json.session.id;
    assert.equal((await api('GET', `/api/consent/link?id=${id}`)).json.inviteUrl, made.json.inviteUrl, 'a pending link can be shown again');
    const st = (await api('GET', '/api/consent/status')).json;
    assert.deepEqual([st.server.running, st.sessions.length, st.sessions[0].status], [true, 1, 'pending']);
    assert.ok(!JSON.stringify(st).includes(made.json.inviteUrl.split('/s/')[1]), 'status never contains a token');
    const token = made.json.inviteUrl.split('/s/')[1];
    const ap = s.mgr.approve(token);
    assert.equal((await api('GET', `/api/consent/link?id=${id}`)).status, 404, 'once used, the link is gone');
    s.clock.t += 3000; s.mgr.submit(ap.sessionToken, pt());
    const det = (await api('GET', `/api/consent/session?id=${id}&points=10`)).json;
    assert.deepEqual([det.points.length, det.freshness, det.points[0].lat], [1, 'current', 48.8584]);
    assert.equal((await api('POST', '/api/consent/revoke', { id })).json.session.status, 'revoked');
    assert.equal((await api('POST', '/api/consent/delete', { id })).status, 200);
    assert.equal((await api('GET', `/api/consent/session?id=${id}`)).status, 404);
    s.ctx.config.set('numbers.consent.enabled', false);
    assert.equal((await api('POST', '/api/consent/invite', good)).status, 409);
    assert.equal((await api('POST', '/api/consent/server', { action: 'stop' })).json.server.running, false);
  } finally { await s.done(); }
});

const FIX = () => ({ 'api.ftc.gov': { json: { data: [], meta: { 'records-total': 0 } } }, 'query.wikidata.org': { json: { results: { bindings: [] } } }, 'html.duckduckgo.com/html': { body: '<html></html>' } });
test('dashboard routes: lookup runs in the background, results and export are served, keys are write-only', async () => {
  const s = setup({}, FIX());
  try {
    const dinfo = await s.ctx.dashboard.start();
    const key = dinfo.url.split('#k=')[1];
    const api = (m, p, body) => call(dinfo.port, m, p, { body, headers: { 'x-orkardch-key': key } });
    assert.equal((await api('POST', '/api/number/lookup', { number: 'abc' })).status, 400);
    assert.equal((await api('POST', '/api/number/lookup', { number: '+49 30 901820', region: 'DE' })).status, 200);
    const r = (await api('POST', '/api/number/lookup', { number: '+49 30 901820' })).json;
    assert.equal(r.e164, '+4930901820');
    let run;
    for (let i = 0; i < 60; i++) { run = (await api('GET', `/api/number/run?id=${r.runId}`)).json; if (run.done) break; await new Promise((x) => setTimeout(x, 100)); }
    assert.equal(run.done, true);
    assert.equal(run.error, null);
    assert.deepEqual(run.progress.steps.map((x) => x.id), ['parse', 'providers', 'web', 'pages', 'correlate']);
    const v = (await api('GET', `/api/number/view?e164=${encodeURIComponent(r.e164)}`)).json;
    assert.equal(v.found, true);
    assert.equal(v.number.countryName, 'Germany');
    assert.ok(v.limitations.some((l) => /does not reveal where/.test(l)));
    assert.deepEqual((await api('GET', '/api/number/list')).json.numbers.map((n) => n.e164), ['+4930901820']);
    const exp = await api('GET', `/api/number/export?e164=${encodeURIComponent(r.e164)}`);
    assert.match(exp.headers['content-disposition'], /attachment; filename="number-4930901820\.json"/);
    assert.equal((await api('GET', '/api/number/run?id=nope')).status, 404);
    assert.equal((await api('POST', '/api/number/settings', { apiKeys: { veriphone: 'SECRET-ABC-123' } })).status, 200);
    assert.equal(s.ctx.config.get('apiKeys.veriphone'), 'SECRET-ABC-123');
    const cfg = await api('GET', '/api/number/config');
    assert.ok(!cfg.text.includes('SECRET-ABC-123'), 'a saved key is never sent back');
    assert.equal(cfg.json.providers.find((p) => p.id === 'veriphone').hasKey, true);
    assert.equal((await api('POST', '/api/number/settings', { defaultRegion: 'ZZZ' })).status, 400);
    assert.equal((await api('POST', '/api/number/settings', { defaultRegion: 'QQ' })).status, 400, 'a two-letter code must also be a real country');
    assert.equal((await api('POST', '/api/number/settings', { defaultRegion: 'bd' })).status, 200);
    assert.equal(s.ctx.config.get('numbers.defaultRegion'), 'BD');
    assert.equal((await api('POST', '/api/number/settings', { maxPages: 999 })).status, 400);
    assert.equal((await api('POST', '/api/number/settings', { apiKeys: { veriphone: null } })).status, 200);
    assert.equal(s.ctx.config.get('apiKeys.veriphone'), '');
  } finally { await s.done(); }
});
