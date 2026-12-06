'use strict';
// Real-browser test of Number Intelligence: the investigation tab and the consent workflow from BOTH sides,
// each in its own phone-sized browser. Geolocation is emulated by the browser. Skipped if Playwright is absent.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { createRequire } = require('module');
const { makeCtx } = require('./tests-helpers-ctx');
const { runtime } = require('./number-intelligence-runtime');

function loadPlaywright() {
  if (!process.env.PLAYWRIGHT_BROWSERS_PATH && fs.existsSync('/opt/pw-browsers')) process.env.PLAYWRIGHT_BROWSERS_PATH = '/opt/pw-browsers';
  for (const base of [__filename, '/opt/npm-tools/node_modules/']) { try { return createRequire(base)('playwright'); } catch { /* next */ } }
  return null;
}
const ddgLink = (u) => `//duckduckgo.com/l/?uddg=${encodeURIComponent(u)}`;
const ddg = (items) => `<html><body>${items.map(([u, t, s]) => `<a class="result__a" href="${ddgLink(u)}">${t}</a><a class="result__snippet">${s}</a>`).join('')}</body></html>`;
const routes = {
  'api.ftc.gov/v0/dnc-complaints': { json: { data: [{ attributes: { 'company-phone-number': '2025550123', 'violation-date': '2026-03-01', subject: 'Imposter calls (IRS)', 'recorded-message-or-robocall': 'Y' } }], meta: { 'records-total': 1 } } },
  'query.wikidata.org/sparql': { json: { results: { bindings: [{ item: { value: 'http://www.wikidata.org/entity/Q42' }, itemLabel: { value: 'Acme Corp' } }] } } },
  'html.duckduckgo.com/html': { body: ddg([['https://www.acme-corp.example/contact', 'Acme Corp', 'Call (202) 555-0123'], ['https://whocalledme.example/num/2025550123', 'Who called', '202-555-0123 scam'], ['https://www.spokeo.com/202-555-0123', 'Spokeo', 'people']]) },
  'www.acme-corp.example/contact': { body: '<head><title>Acme Corp</title><script type="application/ld+json">{"@type":"Organization","name":"Acme Corp","telephone":"+1 202 555 0123"}</script></head><body><a href="tel:+12025550123">(202) 555-0123</a></body>' },
  'whocalledme.example/num': { body: '<title>who</title><p>(202) 555-0123 is a scam, they pretend to be the IRS. Reported 14 times.</p>' },
};

const pw = loadPlaywright();
test('Number Intelligence in real phone-sized browsers: lookup, consent from both sides, decline, revoke', { skip: pw ? false : 'Playwright is not installed', timeout: 240000 }, async (tctx) => {
  let browser;
  try { browser = await pw.chromium.launch(); } catch (e) { tctx.skip(`Chromium could not start: ${String(e.message).split('\n')[0]}`); return; }
  const t = makeCtx({ config: { 'dashboard.enabled': true }, routes });
  const rt = runtime(t.ctx);
  const dinfo = await t.ctx.dashboard.start();
  const shots = process.env.ORKARDCH_SHOTS;
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
  const here = { latitude: 48.8584, longitude: 2.2945, accuracy: 25 };
  const errors = [];
  const watch = (page, who) => { page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource.*(40[0-9]|410|429)/.test(m.text())) errors.push(`${who}: ${m.text()}`); }); page.on('pageerror', (e) => errors.push(`${who} pageerror: ${e.message}`)); };
  const text = (page, sel) => page.textContent(sel);
  const shot = async (page, name) => { if (shots) await page.screenshot({ path: `${shots}/${name}.png` }); };
  // Diagnostic only: the dashboard re-renders when data changes, so retry if the element is replaced mid-capture.
  const elShot = async (page, sel, name) => { if (!shots) return; for (let i = 0; i < 5; i++) { try { await page.locator(sel).first().screenshot({ path: `${shots}/${name}.png`, scale: 'css', timeout: 4000 }); return; } catch { await page.waitForTimeout(500); } } };
  const wait = async (fn, ms = 12000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };
  const newInvite = async (label = 'Case officer', purpose = 'Checking you arrived safely') => {
    const r = await rt.server.start();
    assert.equal(r.ok, true);
    const c = rt.consent.createInvite({ label, purpose, durationMinutes: 30 });
    return { id: c.id, url: rt.server.inviteUrl(c.token) };
  };
  try {
    // ---------------------------------------------------------------- the investigator's dashboard
    const adminCtx = await browser.newContext(phone);
    const admin = await adminCtx.newPage();
    watch(admin, 'dashboard');
    await admin.goto(dinfo.url);
    await admin.waitForSelector('#tabs button');
    await admin.click('#tabs button:text-is("Numbers")');
    await admin.waitForSelector('input[type=tel]');
    assert.match(await text(admin, '#view'), /never reveals where anyone is/i);
    await admin.fill('input[type=tel]', '+1 202 555 0123');
    await admin.click('#view button.primary:text-is("Investigate")');
    await admin.waitForSelector('text=Spam and scam intelligence', { timeout: 15000 });
    const view = await text(admin, '#view');
    for (const must of ['Number identification', 'United States', 'Public intelligence', 'Acme Corp', 'Publicly reported as: scam fraud', 'Sources and attribution', 'FTC Do Not Call complaints', 'Wikidata', 'Evidence and confidence', 'Limitations', 'Caller ID can be spoofed']) assert.ok(view.includes(must), `the page shows "${must}"`);
    assert.ok(!view.includes('spokeo'), 'a people-search site is not shown as a source');
    await shot(admin, 'n1-lookup');
    await elShot(admin, '#view', 'n1b-results');
    await elShot(admin, '.panel:has-text("Public intelligence")', 'n1c-public');
    await elShot(admin, '.panel:has-text("Sources and attribution")', 'n1d-sources');
    assert.ok((await admin.locator('#view a:text-is("Open original")').count()) >= 2, 'every public reference links to its original');

    // ---------------------------------------------------------------- recipient approves and shares
    const inv = await newInvite();
    const guest = await (await browser.newContext({ ...phone, geolocation: here, permissions: ['geolocation'] })).newPage();
    watch(guest, 'recipient');
    await guest.goto(inv.url);
    await guest.waitForSelector('button:text-is("Share my location")');
    const ask = await text(guest, '#app');
    for (const must of ['Someone is asking to see your location', 'Case officer', 'Checking you arrived safely', 'latitude and longitude', 'Not shared: your name, phone number', 'Nothing is shared until you tap', 'close this page. Nothing has been shared']) assert.ok(ask.includes(must), `the request says "${must}"`);
    assert.equal(rt.consent.list().find((s) => s.id === inv.id).status, 'pending', 'nothing is approved before the person acts');
    assert.equal(rt.consent.details(inv.id).points.length, 0, 'no location exists before consent');
    await shot(guest, 'n2-request');
    await guest.click('button:text-is("Share my location")');
    await guest.waitForSelector('text=SHARING ACTIVE', { timeout: 15000 });
    assert.ok(await wait(() => rt.consent.details(inv.id).points.length >= 1), 'the first location arrives');
    const d = rt.consent.details(inv.id);
    assert.deepEqual([d.status, d.points[0].lat, d.points[0].lon, d.points[0].accuracy], ['active', 48.8584, 2.2945, 25]);
    assert.match(await text(guest, '#app'), /Stop sharing now/);
    await shot(guest, 'n3-active');

    // ---------------------------------------------------------------- the investigator watches it live
    await admin.reload();
    await admin.waitForSelector('#tabs button');
    await admin.click('#tabs button:text-is("Numbers")');
    await admin.waitForSelector('.sess');
    await admin.waitForSelector('.sess:has-text("Active")');
    assert.match(await text(admin, '.sess'), /Last update:/);
    await admin.click('.sess button:text-is("View on map")');
    await admin.waitForSelector('.svgwrap.map svg .pt', { timeout: 10000 });
    const facts = await text(admin, '#consent-facts');
    assert.match(facts, /Current/);
    assert.match(facts, /± 25 m/);
    assert.match(facts, /48\.85840, 2\.29450/);
    await shot(admin, 'n4-live-map');
    await elShot(admin, '.svgwrap.map', 'n4b-map');
    await elShot(admin, '.panel:has-text("Location sharing")', 'n4c-location-panel');

    // ---------------------------------------------------------------- recipient stops
    await guest.click('button:text-is("Stop sharing now")');
    await guest.waitForSelector('text=Sharing has stopped');
    assert.equal(rt.consent.list().find((s) => s.id === inv.id).status, 'stopped');
    assert.equal((await guest.evaluate(async () => 1)), 1);
    await shot(guest, 'n5-stopped');

    // ---------------------------------------------------------------- an invitation works once
    const reuse = await (await browser.newContext({ ...phone, geolocation: here, permissions: ['geolocation'] })).newPage();
    await reuse.goto(inv.url);
    await reuse.waitForSelector('h1');
    assert.doesNotMatch(await text(reuse, '#app'), /Share my location/, 'a used invitation offers no way to share');

    // ---------------------------------------------------------------- declining: no location is obtained
    const inv2 = await newInvite('Case officer', 'Quick check-in please');
    const decline = await (await browser.newContext({ ...phone, geolocation: here, permissions: ['geolocation'] })).newPage();
    await decline.goto(inv2.url);
    await decline.click('button:text-is("No thanks")');
    await decline.waitForSelector('text=Nothing was shared');
    const s2 = rt.consent.list().find((s) => s.id === inv2.id);
    assert.deepEqual([s2.status, s2.updates, rt.consent.details(inv2.id).points.length], ['declined', 0, 0]);

    // ---------------------------------------------------------------- browser permission denied: nothing is obtained
    const inv3 = await newInvite('Case officer', 'Another honest reason');
    const denied = await (await browser.newContext({ ...phone })).newPage();
    await denied.goto(inv3.url);
    await denied.click('button:text-is("Share my location")');
    await denied.waitForSelector('text=No location was shared', { timeout: 40000 });
    const s3 = rt.consent.list().find((s) => s.id === inv3.id);
    assert.deepEqual([s3.status, s3.updates, rt.consent.details(inv3.id).points.length], ['declined', 0, 0]);
    await shot(denied, 'n6-denied');

    // ---------------------------------------------------------------- the investigator revokes while sharing
    const inv4 = await newInvite('Case officer', 'Revocation test reason');
    const live = await (await browser.newContext({ ...phone, geolocation: here, permissions: ['geolocation'] })).newPage();
    await live.goto(inv4.url);
    await live.click('button:text-is("Share my location")');
    await live.waitForSelector('text=SHARING ACTIVE', { timeout: 15000 });
    await wait(() => rt.consent.details(inv4.id).points.length >= 1);
    rt.consent.revoke(inv4.id);
    await live.waitForSelector('text=Sharing has stopped', { timeout: 20000 });
    assert.match(await text(live, '#app'), /person who invited you ended the session/);

    // ---------------------------------------------------------------- a made-up link
    const bogus = await (await browser.newContext(phone)).newPage();
    await bogus.goto(`${rt.server.info().local}/s/${'a'.repeat(43)}`);
    await bogus.waitForSelector('text=This invitation is not valid');

    assert.deepEqual(errors, [], `no unexpected console errors: ${errors.join(' | ')}`);
  } finally {
    await browser.close();
    await rt.server.stop();
    await t.ctx.dashboard.stop();
    t.cleanup();
  }
});
