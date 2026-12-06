'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeCtx } = require('./tests-helpers-ctx');
const { parseNumber, searchVariants } = require('./number-intelligence-parse');
const { runProviders, PROVIDERS } = require('./number-intelligence-providers');
const { extractNumberEvidence, classifyReference, blockReason, collectWebEvidence, makeMatcher } = require('./number-intelligence-osint');
const { runLookup } = require('./number-intelligence-lookup');
const { numberView, assignIndependence } = require('./number-intelligence-correlate');
const { buildViews } = require('./dashboard-views');
const { analyze } = require('./evidence-correlator-analysis');

const urlsOf = (t) => t.calls.map((c) => (typeof c === 'string' ? c : c.url));
const ddgLink = (u) => `//duckduckgo.com/l/?uddg=${encodeURIComponent(u)}`;
const ddg = (items) => `<html><body>${items.map(([u, t, s]) => `<a class="result__a" href="${ddgLink(u)}">${t}</a><a class="result__snippet">${s}</a>`).join('')}</body></html>`;

test('parser: E.164, country, validity and line type for real-world shaped numbers', () => {
  const cases = [
    ['+1 202 555 0123', { e164: '+12025550123', regionIso: 'US', valid: true, lineType: 'fixed_or_mobile' }],
    ['+44 20 7946 0958', { e164: '+442079460958', regionIso: 'GB', valid: true, lineType: 'fixed_line' }],
    ['+44 7400 123456', { e164: '+447400123456', regionIso: 'GB', lineType: 'mobile' }],
    ['+49 30 901820', { e164: '+4930901820', regionIso: 'DE', valid: true, lineType: 'fixed_line' }],
    ['+49 151 23456789', { regionIso: 'DE', lineType: 'mobile' }],
    ['+33 1 23 45 67 89', { regionIso: 'FR', lineType: 'fixed_line' }],
    ['+91 98765 43210', { regionIso: 'IN', valid: true, lineType: 'mobile' }],
    ['+880 1712-345678', { e164: '+8801712345678', regionIso: 'BD', valid: true, lineType: 'mobile' }],
    ['+92 300 1234567', { regionIso: 'PK', lineType: 'mobile' }],
    ['+61 412 345 678', { regionIso: 'AU', lineType: 'mobile' }],
    ['+86 138 0013 8000', { regionIso: 'CN', lineType: 'mobile' }],
    ['+1 800 555 0199', { regionIso: null, lineType: 'toll_free', valid: true }],
    ['+1 416 555 0100', { regionIso: 'CA', valid: true }],
    ['+7 701 123 4567', { regionIso: 'KZ' }],
  ];
  for (const [input, want] of cases) { const r = parseNumber(input); assert.equal(r.ok, true, input); for (const [k, v] of Object.entries(want)) assert.equal(r[k], v, `${input} ${k}`); }
  assert.equal(parseNumber('+880 1712-345678').carrierHint.name, 'Grameenphone');
  assert.match(parseNumber('+880 1712-345678').carrierHint.note, /portab|ORIGINAL|original/i);
  assert.equal(parseNumber('+92 300 1234567').carrierHint.name, 'Jazz');
  assert.equal(parseNumber('+1 202 555 0123').areaRegion.name.startsWith('DC'), true);
  assert.match(parseNumber('+1 202 555 0123').areaRegion.basis, /NOT where the number is used today/);
});

test('parser: national input uses the chosen country; trunk prefixes; extensions; ambiguity is explained', () => {
  assert.equal(parseNumber('01712345678', { defaultRegion: 'BD' }).e164, '+8801712345678');
  assert.equal(parseNumber('0171 2345678', { defaultRegion: 'DE' }).e164, '+4917123456 78'.replace(' ', ''));
  assert.equal(parseNumber('(212) 555-0100', { defaultRegion: 'US' }).e164, '+12125550100');
  assert.equal(parseNumber('4915123456789', { defaultRegion: 'DE' }).e164, '+4915123456789');
  assert.match(parseNumber('4915123456789', { defaultRegion: 'DE' }).notes[0], /read as international/);
  assert.equal(parseNumber('442079460958', { defaultRegion: 'GB' }).e164, '+442079460958');
  assert.equal(parseNumber('+49 30 901820 ext 12').extension, '12');
  assert.equal(parseNumber('+1 (202) 555-0123 x45').e164, '+12025550123');
  assert.equal(parseNumber('00 49 30 901820').e164, '+4930901820');
  const v = searchVariants(parseNumber('+49 30 901820'));
  assert.ok(v.includes('+4930901820') && v.some((x) => /^030/.test(x)));
});

test('parser: bad input is rejected with a plain reason, never guessed', () => {
  const bad = { '': 'EMPTY', 'abc': 'LETTERS', '1-800-FLOWERS': 'LETTERS', '+': 'EMPTY', '+999 123456': 'UNKNOWN_CC', '+49 1': 'TOO_SHORT', '+49 30 9018201234567890': 'TOO_LONG', '12 345 678': 'NO_COUNTRY', '+49+30': 'BAD_PLUS', '+49 30 901820 <script>': 'LETTERS' };
  for (const [input, code] of Object.entries(bad)) { const r = parseNumber(input); assert.equal(r.ok, false, input); assert.equal(r.error.code, code, input); assert.ok(r.error.message.length > 10); }
  assert.equal(parseNumber('+1 123 456 7890').valid, false, 'NANP area codes cannot start with 1');
  assert.equal(parseNumber('+880 1112345678').valid, false);
  assert.equal(parseNumber('+49 30 901820', { defaultRegion: 'ZZ' }).error.code, 'BAD_REGION');
  const unknownRules = parseNumber('+256 712345678');
  assert.equal(unknownRules.valid, null);
  assert.match(unknownRules.validity.basis, /no detailed numbering rules/);
  assert.equal(unknownRules.lineType, 'unknown');
  assert.match(unknownRules.lineBasis, /cannot be determined offline/);
});

const parsedUS = () => parseNumber('+1 202 555 0123');
function provCtx(routes, keys = {}) {
  const t = makeCtx({ routes });
  for (const [k, v] of Object.entries(keys)) t.ctx.config.set(`apiKeys.${k}`, v);
  return t;
}

test('providers: successful answers become attributed facts; keys never leak', async () => {
  const t = provCtx({ 'api.veriphone.io': { json: { status: 'success', phone_valid: true, phone_type: 'mobile', carrier: 'T-Mobile', phone_region: 'California', country: 'United States' } }, 'phonevalidation.abstractapi.com': { json: { valid: true, type: 'landline', carrier: 'Lumen', location: 'DC', country: { name: 'United States' } } }, 'lookups.twilio.com': { json: { valid: true, country_code: 'US', line_type_intelligence: { type: 'nonFixedVoip', carrier_name: 'Bandwidth' } } }, 'api.ftc.gov': { json: { data: [], meta: { 'records-total': 0 } } }, 'query.wikidata.org': { json: { results: { bindings: [] } } } }, { veriphone: 'KEY-VERIPHONE-1', abstract: 'KEY-ABSTRACT-2', twilio: 'ACabc:TOKEN-TWILIO-3' });
  try {
    const res = await runProviders(t.ctx, parsedUS());
    const by = Object.fromEntries(res.map((r) => [r.id, r]));
    assert.deepEqual(res.map((r) => r.id), PROVIDERS.map((p) => p.id), 'a fixed, complete list');
    assert.ok(Object.values(by).every((r) => r.status === 'ok' && r.attribution && r.attribution.url));
    assert.deepEqual(by.veriphone.facts.map((f) => `${f.attribute}=${f.value}`), ['validity=valid', 'line_type=mobile', 'carrier=T-Mobile', 'region=California', 'country=United States']);
    assert.equal(by.abstract.facts.find((f) => f.attribute === 'line_type').value, 'fixed_line', 'landline maps to fixed_line');
    assert.equal(by.twilio.facts.find((f) => f.attribute === 'line_type').value, 'voip');
    assert.equal(by.ftc.checked, true);
    assert.match(by.ftc.note, /no Do Not Call complaints/);
    const auth = t.calls.find((c) => c.url.includes('lookups.twilio.com')).headers.authorization;
    assert.match(auth, /^Basic /);
    assert.ok(!JSON.stringify(res).match(/KEY-VERIPHONE|KEY-ABSTRACT|TOKEN-TWILIO/), 'no key in any result');
    assert.ok(t.calls.every((c) => !/caller_name|CallerName/i.test(c.url)), 'caller-name lookup is never requested');
    const wd = decodeURIComponent(t.calls.find((c) => c.url.includes('wikidata')).url);
    assert.match(wd, /wd:Q5/, 'people are excluded from Wikidata');
  } finally { t.cleanup(); }
});

test('providers: each failure is reported on its own, with a hint, and the others carry on', async () => {
  const t = provCtx({ 'api.veriphone.io': { status: 401, json: { status: 'error' } }, 'phonevalidation.abstractapi.com': { status: 429, headers: { 'retry-after': '30' }, json: {} }, 'lookups.twilio.com': { status: 503, body: 'down' }, 'api.ftc.gov': { json: { surprise: true } }, 'query.wikidata.org': { json: { results: { bindings: [{ item: { value: 'http://www.wikidata.org/entity/Q42' }, itemLabel: { value: 'Acme Corp' } }, { item: { value: 'http://www.wikidata.org/entity/Q99' }, itemLabel: { value: 'Q99' } }] } } } }, { veriphone: 'BAD', abstract: 'K', twilio: 'nocolon' });
  try {
    const by = Object.fromEntries((await runProviders(t.ctx, parsedUS())).map((r) => [r.id, r]));
    assert.equal(by.veriphone.error.kind, 'auth');
    assert.match(by.veriphone.error.hint, /Settings/);
    assert.equal(by.abstract.error.kind, 'rate-limited');
    assert.match(by.abstract.error.hint, /30 seconds/);
    assert.equal(by.twilio.status, 'error');
    assert.match(by.twilio.error.message, /AccountSID:AuthToken/);
    assert.equal(by.ftc.error.kind, 'unexpected-response');
    assert.equal(by.wikidata.status, 'ok');
    assert.deepEqual(by.wikidata.listings.map((l) => l.org), ['Acme Corp'], 'unlabelled items are dropped');
    assert.ok(!JSON.stringify(by).includes('BAD'), 'the key is not echoed');
  } finally { t.cleanup(); }
});

test('providers: skipped and disabled are told apart; FTC only for US numbers; offline asks nothing', async () => {
  const t = provCtx({ 'query.wikidata.org': { json: { results: { bindings: [] } } } });
  try {
    const by = Object.fromEntries((await runProviders(t.ctx, parseNumber('+49 30 901820'))).map((r) => [r.id, r]));
    assert.equal(by.veriphone.status, 'skipped');
    assert.match(by.veriphone.reason, /No key/);
    assert.equal(by.ftc.status, 'skipped');
    assert.match(by.ftc.reason, /US/);
    t.ctx.config.set('numbers.providers.wikidata', false);
    assert.equal((await runProviders(t.ctx, parseNumber('+49 30 901820'))).find((r) => r.id === 'wikidata').status, 'disabled');
    t.ctx.config.set('numbers.providers.wikidata', true);
    t.ctx.config.set('apiKeys.veriphone', 'K');
    t.ctx.config.set('offline', true);
    const before = t.calls.length;
    const off = await runProviders(t.ctx, parsedUS());
    assert.ok(off.every((r) => r.status === 'skipped' || r.status === 'disabled'));
    assert.equal(t.calls.length, before, 'offline: no request');
  } finally { t.cleanup(); }
});

test('providers: the FTC guard refuses a result that does not match the number asked about', async () => {
  const row = (n) => ({ attributes: { 'company-phone-number': n, 'violation-date': '2026-01-05', subject: 'Reducing your debt' } });
  const t = provCtx({ 'api.ftc.gov': { json: { data: [row('2025550123'), row('2025550123'), row('9995550000')], meta: { 'records-total': 2 } } } });
  try {
    const ftc = (await runProviders(t.ctx, parsedUS())).find((r) => r.id === 'ftc');
    assert.equal(ftc.status, 'ok', 'matching rows are used');
    assert.equal(ftc.reports[0].count, 2);
    assert.match(ftc.reports[0].caution, /spoofed/);
  } finally { t.cleanup(); }
  const t2 = provCtx({ 'api.ftc.gov': { json: { data: [row('9995550000')], meta: {} } } });
  try {
    const ftc = (await runProviders(t2.ctx, parsedUS())).find((r) => r.id === 'ftc');
    assert.equal(ftc.status, 'error', 'rows for other numbers mean the filter was ignored, so no conclusion is drawn');
    assert.match(ftc.error.message, /not in the expected format/);
  } finally { t2.cleanup(); }
});

test('evidence engine: exact matching, no look-alikes, no fax, no persons, masked context', () => {
  const n = parseNumber('+49 30 901820');
  const biz = '<head><title>Acme GmbH</title><meta property="og:site_name" content="Acme"><script type="application/ld+json">{"@type":"LocalBusiness","name":"Acme GmbH","telephone":"+49 30 901820","address":{"addressLocality":"Berlin"}}</script></head><body>Call <a href="tel:+4930901820">+49 30 901820</a>. Mail info@acme.example, other line +49 30 555555.</body>';
  const e = extractNumberEvidence(biz, n);
  assert.equal(e.quality, 'exact');
  assert.deepEqual([...e.kinds].sort(), ['page-text', 'structured-data', 'tel-link']);
  assert.equal(e.org.name, 'Acme GmbH');
  assert.equal(e.org.locality, 'Berlin');
  assert.ok(e.contexts[0].includes('[email]') && e.contexts[0].includes('[number]'), 'other contact details are masked');
  assert.doesNotMatch(e.contexts.join(' '), /info@acme|555555/);
  assert.equal(extractNumberEvidence('<p>ids +49 30 9018201234 and 4930901820123</p>', n).found, false, 'a longer number is not this number');
  assert.equal(extractNumberEvidence('<p>Fax +49 30 901820</p>', n).found, false);
  const person = extractNumberEvidence('<script type="application/ld+json">{"@type":"Person","name":"Jane Roe","telephone":"+49 30 901820"}</script>', n);
  assert.deepEqual([person.found, person.org, person.personNodes], [false, null, 1], 'a person is never named');
  assert.equal(extractNumberEvidence('<p>Tel: 030 901820</p>', n).quality, 'national-format');
  assert.equal(extractNumberEvidence('<p>ref 030901820</p>', n).found, false, 'a bare digit run without a phone word is not accepted');
  assert.equal(extractNumberEvidence('<p>Tel 030901820</p>', n).found, true);
  const m = makeMatcher(n);
  assert.equal(m('+49 30 901820'), 'exact');
  assert.equal(m('+49 30 901821'), null);
});

test('evidence engine: roles are decided by visible rules; blocked sites are named and refused', () => {
  const n = parseNumber('+1 202 555 0123');
  const scam = extractNumberEvidence('<title>202-555-0123</title><p>(202) 555-0123 is a scam, they pretend to be the IRS. Reported 14 times.</p>', n);
  const c = classifyReference({ url: 'https://whocalledme.com/Phone/2025550123', evidence: scam });
  assert.deepEqual([c.role, c.class, c.category], ['report', 'crowd_reports', 'scam/fraud']);
  assert.ok(c.signals.includes('scam') && c.signals.includes('known report site'));
  const mention = extractNumberEvidence('<p>Tel (202) 555-0123 for the team picnic.</p>', n);
  assert.equal(classifyReference({ url: 'https://example.org/news', evidence: mention }).role, 'mention');
  const co = extractNumberEvidence('<script type="application/ld+json">{"@type":"Organization","name":"Acme Corp","telephone":"+1 202 555 0123"}</script>', n);
  assert.deepEqual([classifyReference({ url: 'https://acme-corp.example/', evidence: co }).class, classifyReference({ url: 'https://directory.example/acme', evidence: co }).class], ['first_party', 'directory']);
  assert.match(blockReason('https://www.spokeo.com/x'), /people-search/);
  assert.match(blockReason('https://m.facebook.com/x'), /social/);
  assert.equal(blockReason('https://acme-corp.example/'), null);
});

const FIXTURE = () => ({
  'api.ftc.gov/v0/dnc-complaints': { json: { data: [{ attributes: { 'company-phone-number': '2025550123', 'violation-date': '2026-03-01', subject: 'Imposter calls (IRS)', 'recorded-message-or-robocall': 'Y' } }], meta: { 'records-total': 1 } } },
  'query.wikidata.org/sparql': { json: { results: { bindings: [{ item: { value: 'http://www.wikidata.org/entity/Q42' }, itemLabel: { value: 'Acme Corp' } }] } } },
  'html.duckduckgo.com/html': { body: ddg([['https://www.acme-corp.example/contact', 'Acme Corp', 'Call (202) 555-0123'], ['https://whocalledme.example/num/2025550123', 'Who called', '202-555-0123 scam'], ['https://www.spokeo.com/202-555-0123', 'Spokeo', 'people'], ['https://blocked.example/p', 'Blocked', 'Number +1 202 555 0123'], ['https://noise.example/x', 'Noise', 'none']]) },
  'www.acme-corp.example/contact': { body: '<head><title>Acme Corp</title><script type="application/ld+json">{"@type":"Organization","name":"Acme Corp","telephone":"+1 202 555 0123"}</script></head><body><a href="tel:+12025550123">(202) 555-0123</a></body>' },
  'whocalledme.example/num': { body: '<title>who</title><p>(202) 555-0123 scam, they pretend to be the IRS. Reported 14 times.</p>' },
  'noise.example/x': { body: '<p>nothing 555-0199</p>' },
  'blocked.example/robots.txt': { body: 'User-agent: *\nDisallow: /' }, 'blocked.example/p': { body: 'must never be fetched' },
});

test('lookup: end to end, corroboration by independent KINDS of source, nothing forbidden is touched', async () => {
  const t = makeCtx({ routes: FIXTURE() });
  t.ctx.config.set('apiKeys.veriphone', 'SECRET-KEY-123');
  try {
    const r = await runLookup(t.ctx, '+1 202 555 0123');
    assert.equal(r.ok, true);
    const v = r.view;
    assert.equal(v.listings[0].org, 'Acme Corp');
    assert.equal(v.listings[0].level, 'multi_independent', 'a public record AND the organisation\'s own page');
    assert.deepEqual([...v.listings[0].classes].sort(), ['first_party', 'public_record']);
    const scam = v.reports.find((x) => x.category === 'scam fraud');
    assert.equal(scam.level, 'multi_independent', 'official complaints AND a crowd-sourced report');
    assert.equal(scam.official[0].count, 1);
    assert.equal(v.references.length, 3);
    assert.ok(v.references.some((x) => x.status === 'snippet-only' && x.host === 'blocked.example'), 'a forbidden page is represented only by the search snippet');
    const urls = urlsOf(t);
    assert.ok(!urls.some((u) => u.includes('spokeo.com')), 'people-search sites are never requested');
    assert.ok(!urls.some((u) => u.includes('blocked.example/p')), 'robots.txt is obeyed');
    assert.equal(r.run.web.skipped.blocked.length, 1);
    assert.ok(!JSON.stringify(t.ctx.store.load(r.invId)).includes('SECRET-KEY-123'), 'no key in the saved investigation');
    assert.ok(!v.attributes.find((a) => a.attribute === 'line_type' && a.conflict), 'a vague offline range does not conflict with a provider');
    const again = await runLookup(t.ctx, '+1 202 555 0123');
    assert.equal(again.added, 1, 'repeating a lookup stores only its own log record');
    assert.ok(v.limitations.some((l) => /does not reveal where/.test(l)));
  } finally { t.cleanup(); }
});

test('lookup: offline mode identifies the number and contacts nothing', async () => {
  const t = makeCtx({ routes: {} });
  t.ctx.config.set('offline', true);
  try {
    const r = await runLookup(t.ctx, '+880 1712345678');
    assert.equal(r.ok, true);
    assert.equal(t.calls.length, 0);
    assert.equal(r.view.number.countryName, 'Bangladesh');
    assert.ok(r.view.limitations.some((l) => /Offline mode/.test(l)));
    assert.equal(r.progress.steps.find((s) => s.id === 'web').status, 'skipped');
    const bad = await runLookup(t.ctx, 'hello');
    assert.equal(bad.ok, false);
    assert.equal(bad.error.code, 'LETTERS');
  } finally { t.cleanup(); }
});

test('lookup: no search source answering is stated, never presented as "nothing found"', async () => {
  const t = makeCtx({ routes: { 'html.duckduckgo.com/html': { status: 202, body: 'anomaly-modal' } } });
  try {
    const r = await runLookup(t.ctx, '+49 30 901820');
    assert.ok(r.run.web.limitations.some((l) => /No web search source answered/.test(l) && /does NOT mean none exist/.test(l)));
    assert.equal(r.run.web.references.length, 0);
    assert.equal(r.progress.steps.find((s) => s.id === 'web').status, 'error');
  } finally { t.cleanup(); }
});

test('correlation: crowd sites copying each other count once; different organisations conflict; both sides stay visible', async () => {
  const sites = ['a-reports.example', 'b-reports.example', 'c-reports.example'];
  const routes = { 'html.duckduckgo.com/html': { body: ddg(sites.map((s) => [`https://${s}/n`, 'r', '(202) 555-0123 scam'])) } };
  for (const s of sites) routes[`${s}/n`] = { body: '<p>(202) 555-0123 is a scam number, reported by many.</p>' };
  const t = makeCtx({ routes });
  try {
    const v = (await runLookup(t.ctx, '+1 202 555 0123')).view;
    const rep = v.reports.find((x) => x.category === 'scam fraud');
    assert.equal(rep.crowd.length, 3);
    assert.equal(rep.level, 'plausible', 'three crowd-sourced sites are one origin, not three');
  } finally { t.cleanup(); }
  const at = '2026-03-01T10:00:00.000Z';
  const mk = (id, org, cls, host) => ({ id, investigationId: 'i', type: 'phone_listing', value: org, statementType: 'claim', subject: '+12025550123', attribute: 'associated_organization', source: { module: 'number-intelligence', publisher: host, url: `https://${host}/`, retrievedAt: at }, firstObserved: at, lastObserved: at, verification: 'unverified', independence: { status: 'unknown' }, notes: [], tags: [], data: { evidenceClass: cls }, sensitive: null, supporting: [], contradicting: [] });
  const list = assignIndependence([mk('f1', 'Acme Corp', 'first_party', 'acme.example'), mk('f2', 'Beta Ltd', 'directory', 'dir.example')]);
  const inv = { id: 'i', title: 't', createdAt: at, notes: [], methods: [], searches: [], texts: {}, retrievals: [], findings: list };
  const view = numberView(inv, () => Date.parse(at), '+12025550123');
  assert.equal(view.orgConflict, true);
  assert.deepEqual(view.listings.map((l) => l.org).sort(), ['Acme Corp', 'Beta Ltd']);
  assert.ok(view.contradictions.length >= 1);
  assert.ok(view.listings.every((l) => l.level === 'conflicting'));
});

test('entity graph: a number links to the pages it appears on and the organisation it is listed for, each with its basis', async () => {
  const t = makeCtx({ routes: FIXTURE() });
  try {
    const r = await runLookup(t.ctx, '+1 202 555 0123');
    const inv = t.ctx.store.load(r.invId);
    const v = buildViews(inv, analyze(inv));
    assert.ok(v.entities.some((e) => e.type === 'phone' && e.name === '+12025550123'));
    const rel = Object.fromEntries(v.graph.edges.map((e) => [e.relation, e.basis]));
    assert.equal(rel['appears on'], 'observed');
    assert.equal(rel['listed for'], 'declared');
    assert.ok(v.graph.edges.every((e) => e.evidence.length));
  } finally { t.cleanup(); }
});

test('maxPages limits how many pages are opened and says so', async () => {
  const items = Array.from({ length: 6 }, (_, i) => [`https://site${i}.example/p`, `t${i}`, 'Tel (202) 555-0123']);
  const routes = { 'html.duckduckgo.com/html': { body: ddg(items) } };
  items.forEach((it, i) => { routes[`site${i}.example/p`] = { body: '<p>Tel (202) 555-0123</p>' }; });
  const t = makeCtx({ routes });
  try {
    const ev = await collectWebEvidence(t.ctx, parsedUS(), { maxPages: 2 });
    assert.equal(ev.references.length, 2);
    assert.ok(ev.limitations.some((l) => /limit is 2/.test(l)));
  } finally { t.cleanup(); }
});
