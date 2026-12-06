'use strict';
// Configurable data providers for Number Intelligence. None is required; each has attribution; each fails on its own.
// Keys come from Settings (never hard-coded) and are never put in a cache, a log or a finding.
// Field mappings follow each provider's public documentation and were verified only against mocked responses.
const { mapLimit } = require('./core-concurrency');

const LINE = { fixed_line: 'fixed_line', fixedline: 'fixed_line', landline: 'fixed_line', fixed: 'fixed_line', mobile: 'mobile', cell: 'mobile', voip: 'voip', fixedvoip: 'voip', nonfixedvoip: 'voip', toll_free: 'toll_free', tollfree: 'toll_free', premium: 'premium_rate', premium_rate: 'premium_rate', premiumrate: 'premium_rate', shared_cost: 'shared_cost', sharedcost: 'shared_cost', fixed_line_or_mobile: 'fixed_or_mobile', fixed_or_mobile: 'fixed_or_mobile', personal: 'personal', pager: 'pager', uan: 'uan', voicemail: 'voicemail', unknown: 'unknown' };
const lineType = (s) => { const k = String(s || '').toLowerCase().trim().replace(/[\s-]+/g, '_'); if (!k) return null; return LINE[k] || LINE[k.replace(/_/g, '')] || `other:${k.slice(0, 30)}`; };
const clean = (s, n = 120) => { const v = String(s == null ? '' : s).replace(/[\u0000-\u001f]/g, ' ').trim(); return v ? v.slice(0, n) : null; };
const fact = (attribute, value, detail) => (value === null || value === undefined || value === '' ? null : { attribute, value: String(value), ...(detail ? { detail } : {}) });
const nowIso = (ctx) => new Date(ctx.services.now()).toISOString();

function failure(ctx, p, res) {
  const e = (res && res.error) || {};
  const st = res && res.status;
  let kind = e.kind || 'http';
  let message = e.message ? String(e.message).replace(/https?:\/\/\S+/g, '[address]').slice(0, 160) : `The service answered with HTTP ${st || '?'}.`;
  for (const sec of ctx.config.secrets()) if (sec && String(sec).length > 3) message = message.split(String(sec)).join('[key]');
  let hint = e.hint || null;
  if (st === 401 || st === 403) { kind = 'auth'; message = `${p.label} rejected the credentials (HTTP ${st}).`; hint = 'Check the key in Settings > Number Intelligence.'; }
  else if (st === 402) { kind = 'quota'; message = `${p.label} says the plan or credit is used up (HTTP 402).`; hint = 'Top up the account or turn this provider off.'; }
  else if (st === 429 || e.kind === 'rate-limited') { kind = 'rate-limited'; message = `${p.label} is limiting requests.`; const ra = res && res.headers && res.headers['retry-after']; hint = ra ? `It asked to retry after about ${ra} seconds.` : 'Wait a few minutes and try again.'; }
  else if (st >= 500) { kind = 'provider-down'; message = `${p.label} had a server problem (HTTP ${st}).`; hint = 'Try again later. Every other source is unaffected.'; }
  else if (e.kind === 'timeout') hint = hint || 'The service was slow. Try again later.';
  return { id: p.id, label: p.label, kind: p.kind, status: 'error', error: { kind, message, hint }, retrievedAt: (res && res.retrievedAt) || nowIso(ctx), facts: [], reports: [], listings: [], attribution: p.attribution };
}
const ok = (ctx, p, res, extra) => ({ id: p.id, label: p.label, kind: p.kind, status: 'ok', retrievedAt: res.retrievedAt || nowIso(ctx), facts: [], reports: [], listings: [], attribution: p.attribution, ...extra });
const unexpected = (ctx, p, res, why) => ({ id: p.id, label: p.label, kind: p.kind, status: 'error', error: { kind: 'unexpected-response', message: `${p.label} answered, but not in the expected format (${why}).`, hint: 'The provider may have changed its service. Its answer was not used.' }, retrievedAt: res.retrievedAt || nowIso(ctx), facts: [], reports: [], listings: [], attribution: p.attribution });

const PROVIDERS = [
  {
    id: 'veriphone', label: 'Veriphone', kind: 'validation', needsKey: true, keyName: 'apiKeys.veriphone',
    attribution: { name: 'Veriphone', url: 'https://veriphone.io', note: 'Commercial phone validation API, used with your own key.' },
    async run(ctx, p, n, { signal }) {
      const res = await ctx.net.getJson(`https://api.veriphone.io/v2/verify?phone=${encodeURIComponent(n.e164)}&key=${encodeURIComponent(ctx.config.get(p.keyName))}`, { useCache: false, signal, purpose: 'Veriphone lookup', retries: 0 });
      if (!res.ok) return failure(ctx, p, res);
      const j = res.json;
      if (!j || typeof j !== 'object' || !('phone_valid' in j)) return unexpected(ctx, p, res, 'no phone_valid field');
      return ok(ctx, p, res, { facts: [fact('validity', j.phone_valid ? 'valid' : 'invalid'), fact('line_type', lineType(j.phone_type)), fact('carrier', clean(j.carrier)), fact('region', clean(j.phone_region)), fact('country', clean(j.country))].filter(Boolean) });
    },
  },
  {
    id: 'abstract', label: 'AbstractAPI Phone Validation', kind: 'validation', needsKey: true, keyName: 'apiKeys.abstract',
    attribution: { name: 'Abstract API', url: 'https://www.abstractapi.com/api/phone-validation-verification-api', note: 'Commercial phone validation API, used with your own key.' },
    async run(ctx, p, n, { signal }) {
      const res = await ctx.net.getJson(`https://phonevalidation.abstractapi.com/v1/?api_key=${encodeURIComponent(ctx.config.get(p.keyName))}&phone=${encodeURIComponent(n.e164.slice(1))}`, { useCache: false, signal, purpose: 'AbstractAPI lookup', retries: 0 });
      if (!res.ok) return failure(ctx, p, res);
      const j = res.json;
      if (!j || typeof j !== 'object' || !('valid' in j)) return unexpected(ctx, p, res, 'no valid field');
      return ok(ctx, p, res, { facts: [fact('validity', j.valid ? 'valid' : 'invalid'), fact('line_type', lineType(j.type)), fact('carrier', clean(j.carrier)), fact('region', clean(j.location)), fact('country', clean(j.country && j.country.name))].filter(Boolean) });
    },
  },
  {
    id: 'twilio', label: 'Twilio Lookup', kind: 'validation', needsKey: true, keyName: 'apiKeys.twilio',
    attribution: { name: 'Twilio Lookup', url: 'https://www.twilio.com/docs/lookup/v2-api', note: 'Commercial carrier and line-type lookup (billed per request by Twilio), used with your own credentials. Caller-name lookup is deliberately NOT requested.' },
    async run(ctx, p, n, { signal }) {
      const cred = String(ctx.config.get(p.keyName) || '');
      if (!cred.includes(':')) return { id: p.id, label: p.label, kind: p.kind, status: 'error', error: { kind: 'auth', message: 'The Twilio credentials must look like AccountSID:AuthToken.', hint: 'Fix them in Settings > Number Intelligence.' }, retrievedAt: nowIso(ctx), facts: [], reports: [], listings: [], attribution: p.attribution };
      const res = await ctx.net.getJson(`https://lookups.twilio.com/v2/PhoneNumbers/${encodeURIComponent(n.e164)}?Fields=line_type_intelligence`, { useCache: false, signal, purpose: 'Twilio lookup', retries: 0, headers: { authorization: `Basic ${Buffer.from(cred).toString('base64')}` } });
      if (!res.ok) return failure(ctx, p, res);
      const j = res.json;
      if (!j || typeof j !== 'object' || !('valid' in j)) return unexpected(ctx, p, res, 'no valid field');
      const lti = j.line_type_intelligence || {};
      return ok(ctx, p, res, { facts: [fact('validity', j.valid ? 'valid' : 'invalid'), fact('line_type', lineType(lti.type)), fact('carrier', clean(lti.carrier_name)), fact('country', clean(j.country_code))].filter(Boolean) });
    },
  },
  {
    id: 'ftc', label: 'FTC Do Not Call complaints', kind: 'public-record', needsKey: false, keyName: 'apiKeys.ftc', regions: ['US'],
    attribution: { name: 'U.S. Federal Trade Commission, Do Not Call reported calls', url: 'https://www.ftc.gov/policy-notices/open-government/data-sets/do-not-call-data', note: 'US government open data published through api.data.gov. Complaints name the number SHOWN on caller ID, which can be spoofed.' },
    async run(ctx, p, n, { signal }) {
      const key = ctx.config.get(p.keyName) || 'DEMO_KEY';
      const ten = n.variants.digits.nsn;
      const res = await ctx.net.getJson(`https://api.ftc.gov/v0/dnc-complaints?api_key=${encodeURIComponent(key)}&company_phone_number=${ten}&items_per_page=50`, { useCache: false, signal, purpose: 'FTC Do Not Call complaints', retries: 0 });
      if (!res.ok) return failure(ctx, p, res);
      const j = res.json;
      if (!j || typeof j !== 'object' || !Array.isArray(j.data)) return unexpected(ctx, p, res, 'no data list');
      const attrs = (r) => (r && (r.attributes || r)) || {};
      const numOf = (r) => String(attrs(r)['company-phone-number'] || attrs(r).company_phone_number || '').replace(/\D/g, '');
      const rows = j.data.filter((r) => numOf(r) === ten);
      if (j.data.length && !rows.length) return unexpected(ctx, p, res, 'it returned records for other numbers, so the number filter was not applied');
      const meta = j.meta || {};
      const total = Number(meta['records-total'] ?? meta.records_total ?? rows.length) || rows.length;
      if (!rows.length) return ok(ctx, p, res, { checked: true, note: 'The FTC data holds no Do Not Call complaints naming this number.' });
      const dates = rows.map((r) => String(attrs(r)['violation-date'] || attrs(r).violation_date || attrs(r)['created-date'] || attrs(r).created_date || '').slice(0, 10)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
      const subjects = new Map();
      let robo = 0;
      for (const r of rows) { const s = clean(attrs(r).subject, 80); if (s) subjects.set(s, (subjects.get(s) || 0) + 1); if (String(attrs(r)['recorded-message-or-robocall'] || attrs(r).recorded_message_or_robocall || '').toUpperCase().startsWith('Y')) robo++; }
      const top = [...subjects].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([s]) => s);
      const scammy = top.some((s) => /imposter|impersonat|irs|social security|tech support|government|prize|lottery|sweepstakes/i.test(s));
      return ok(ctx, p, res, { reports: [{ category: scammy ? 'scam/fraud' : robo ? 'robocall/telemarketing' : 'unsolicited calls', count: total, firstDate: dates[0] || null, lastDate: dates[dates.length - 1] || null, subjects: top, robocalls: robo, class: 'official', publisher: 'U.S. Federal Trade Commission (Do Not Call reported calls)', url: p.attribution.url, caution: 'Complaints name the number shown on caller ID. Caller ID can be spoofed, so these may describe someone else using this number.' }] });
    },
  },
  {
    id: 'wikidata', label: 'Wikidata public listings', kind: 'public-record', needsKey: false,
    attribution: { name: 'Wikidata (CC0)', url: 'https://www.wikidata.org', note: 'Public, openly licensed structured data about organisations and places. People (instances of human) are excluded.' },
    async run(ctx, p, n, { signal }) {
      const plain = n.e164.slice(1);
      const q = `SELECT ?item ?itemLabel ?itemDescription WHERE { ?item wdt:P1329 ?n . FILTER(REPLACE(STR(?n), "[^0-9+]", "") IN ("${n.e164}", "${plain}")) FILTER NOT EXISTS { ?item wdt:P31 wd:Q5 } SERVICE wikibase:label { bd:serviceParam wikibase:language "en". } } LIMIT 10`;
      const res = await ctx.net.getJson(`https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(q)}`, { signal, purpose: 'Wikidata lookup', retries: 0, timeoutMs: 30000 });
      if (!res.ok) return failure(ctx, p, res);
      const b = res.json && res.json.results && res.json.results.bindings;
      if (!Array.isArray(b)) return unexpected(ctx, p, res, 'no results list');
      const listings = b.map((x) => {
        const id = /Q\d+$/.exec((x.item && x.item.value) || '');
        const name = clean(x.itemLabel && x.itemLabel.value, 120);
        if (!id || !name || /^Q\d+$/.test(name)) return null;
        return { org: name, description: clean(x.itemDescription && x.itemDescription.value, 160), url: `https://www.wikidata.org/wiki/${id[0]}`, class: 'public_record', publisher: 'Wikidata' };
      }).filter(Boolean);
      return ok(ctx, p, res, { listings, checked: true, note: listings.length ? null : 'Wikidata holds no organisation or place with this number.' });
    },
  },
];

function activeFor(ctx, p, n) {
  if (!ctx.config.get(`numbers.providers.${p.id}`)) return { run: false, status: 'disabled', reason: 'Turned off in Settings.' };
  if (p.needsKey && !ctx.config.get(p.keyName)) return { run: false, status: 'skipped', reason: 'No key set. This provider is optional.' };
  if (ctx.net.offline) return { run: false, status: 'skipped', reason: 'Offline mode is on.' };
  if (p.regions && !p.regions.includes(n.regionIso)) return { run: false, status: 'skipped', reason: `Only covers numbers from: ${p.regions.join(', ')}.` };
  return { run: true };
}

/** Run every usable provider independently. Never throws. Returns one result per provider, in a fixed order. */
async function runProviders(ctx, n, { signal, onProgress } = {}) {
  let done = 0;
  const results = await mapLimit(PROVIDERS, 2, async (p) => {
    const a = activeFor(ctx, p, n);
    let r;
    if (!a.run) r = { id: p.id, label: p.label, kind: p.kind, status: a.status, reason: a.reason, facts: [], reports: [], listings: [], attribution: p.attribution };
    else {
      try { r = await p.run(ctx, p, n, { signal }); } catch (e) { r = { id: p.id, label: p.label, kind: p.kind, status: 'error', error: { kind: 'internal', message: `${p.label} failed unexpectedly.`, hint: null }, facts: [], reports: [], listings: [], attribution: p.attribution }; ctx.log.warn('numbers.provider', { id: p.id }); }
    }
    done++;
    if (onProgress) onProgress({ phase: 'providers', done, total: PROVIDERS.length, text: `${p.label}: ${r.status}` });
    return r;
  });
  return results.map((r, i) => (r && r.status ? r : { id: PROVIDERS[i].id, label: PROVIDERS[i].label, status: 'error', error: { kind: 'internal', message: 'Failed unexpectedly.' }, facts: [], reports: [], listings: [], attribution: PROVIDERS[i].attribution }));
}

module.exports = { PROVIDERS, runProviders, lineType, activeFor };
