'use strict';
// Turns collected evidence into findings (the same evidence model the rest of Orkardch uses) and explains the confidence.
// Independence rule: sources count as independent only when they are different KINDS of origin (the organisation itself,
// a public registry, a commercial database, crowd-sourced report sites, official complaints). Many crowd-sourced sites
// repeating one report still count as ONE origin, because they copy each other.
const { analyze } = require('./evidence-correlator-analysis');
const { normalizeUrl } = require('./utils-validate');

const MODULE = 'number-intelligence';
const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
const LEGAL = /\b(gmbh|inc|llc|ltd|limited|corp|corporation|co|company|sa|ag|plc|bv|nv|srl|pty|pvt|private|the)\b/g;
const normOrg = (s) => String(s || '').toLowerCase().replace(LEGAL, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
const iso = (ctx) => new Date(ctx.services.now()).toISOString();

function build(ctx, n, run) {
  const at = iso(ctx);
  const subject = n.e164;
  const keep = ctx.config.get('numbers.storeSnippets') !== false;
  const out = [];
  const local = { module: MODULE, publisher: 'Orkardch offline numbering data', retrievedAt: at };
  out.push({ type: 'phone_number', value: n.e164, statementType: 'observation', source: { ...local, description: 'Parsed and formatted locally. No network request was made for this.' }, data: { input: n.input, countryCode: n.countryCode, countryName: n.countryName, regionIso: n.regionIso, nsn: n.nsn, international: n.international, national: n.national, extension: n.extension || null, valid: n.valid, validityBasis: n.validity.basis, notes: n.notes || [], portability: n.portability } });
  const attr = (a, v, source, extra) => { if (v === null || v === undefined || v === '') return; out.push({ type: 'phone_attribute', subject, attribute: a, value: String(v), statementType: 'claim', source, data: { evidenceClass: extra && extra.cls, detail: extra && extra.detail } }); };
  if (n.countryName && n.regionIso) out.push({ type: 'phone_attribute', subject, attribute: 'country', value: n.countryName, statementType: 'observation', source: { ...local, description: `From the ITU-T E.164 country calling code +${n.countryCode}.` }, data: { evidenceClass: 'offline' } });
  if (n.valid !== null) attr('validity', n.valid ? 'valid' : 'invalid', { ...local, description: n.validity.basis }, { cls: 'offline' });
  if (n.lineType && !['unknown', 'fixed_or_mobile'].includes(n.lineType)) attr('line_type', n.lineType, { ...local, description: n.lineBasis }, { cls: 'offline' });
  if (n.carrierHint) attr('original_carrier_allocation', n.carrierHint.name, { ...local, description: `${n.carrierHint.basis}. ${n.portability.note}` }, { cls: 'offline' });
  if (n.areaRegion) attr('numbering_region_offline', n.areaRegion.name, { ...local, description: n.areaRegion.basis }, { cls: 'offline' });
  for (const p of run.providers) {
    if (p.status !== 'ok') continue;
    const src = { module: MODULE, provider: p.id, publisher: p.label, url: null, description: `${p.label} API response. ${p.attribution ? p.attribution.url : ''}`.trim(), retrievedAt: p.retrievedAt || at };
    for (const f of p.facts) attr(f.attribute === 'carrier' ? 'carrier_name' : f.attribute === 'region' ? `numbering_region_${p.id}` : f.attribute, f.value, src, { cls: `provider:${p.id}` });
    for (const l of p.listings) out.push({ type: 'phone_listing', subject, attribute: 'associated_organization', value: l.org, statementType: 'claim', source: { module: MODULE, provider: p.id, publisher: l.publisher, url: l.url, retrievedAt: p.retrievedAt || at, description: l.description || null }, data: { evidenceClass: l.class, structured: true } });
    for (const r of p.reports) out.push({ type: 'phone_report', subject, attribute: `reported_as_${slug(r.category)}`, value: 'reported', statementType: 'claim', source: { module: MODULE, provider: p.id, publisher: r.publisher, url: r.url, retrievedAt: p.retrievedAt || at, description: `${r.count} complaint(s)${r.firstDate ? `, ${r.firstDate} to ${r.lastDate}` : ''}` }, data: { evidenceClass: r.class, count: r.count, firstDate: r.firstDate, lastDate: r.lastDate, subjects: r.subjects, robocalls: r.robocalls, caution: r.caution } });
  }
  const seen = new Set();
  for (const ref of (run.web && run.web.references) || []) {
    const key = normalizeUrl(ref.url) || ref.url;
    if (seen.has(key)) continue;
    seen.add(key);
    const src = { module: MODULE, provider: (ref.foundBy || []).join(',') || null, publisher: ref.host, url: ref.url, retrievedAt: ref.retrievedAt || at, description: ref.status === 'snippet-only' ? 'Only the search engine\'s snippet was available.' : null };
    out.push({ type: 'phone_reference', value: ref.url, statementType: 'observation', source: src, data: { title: ref.title || null, status: ref.status, role: ref.role, evidenceClass: ref.class, category: ref.category, signals: ref.signals, matchQuality: ref.matchQuality, matchKinds: ref.matchKinds, contexts: keep ? ref.contexts : [], org: ref.org || null, robots: ref.robots || null, httpStatus: ref.httpStatus || null, note: ref.note || null, number: n.e164 } });
    if (ref.role === 'business-listing' && ref.orgName) out.push({ type: 'phone_listing', subject, attribute: 'associated_organization', value: ref.orgName, statementType: 'claim', source: { ...src, publisher: ref.host }, data: { evidenceClass: ref.class, structured: Boolean(ref.org && ref.org.structured), referenceUrl: ref.url } });
    if (ref.role === 'report' && ref.category) out.push({ type: 'phone_report', subject, attribute: `reported_as_${slug(ref.category)}`, value: 'reported', statementType: 'claim', source: { ...src, publisher: ref.host }, data: { evidenceClass: 'crowd_reports', signals: ref.signals, referenceUrl: ref.url } });
  }
  out.push({ type: 'phone_lookup', value: `lookup ${n.e164} ${at}`, statementType: 'observation', source: { ...local, description: 'Record of what was asked of each source and what each answered.' }, data: { providers: run.providers.map((p) => ({ id: p.id, label: p.label, status: p.status, reason: p.reason || null, error: p.error || null, checked: Boolean(p.checked), note: p.note || null, facts: p.facts.length, listings: p.listings.length, reports: p.reports.length, attribution: p.attribution })), searches: (run.web && run.web.searches) || [], skipped: run.web ? run.web.skipped : null, limitations: run.limitations || [], offline: Boolean(run.web && run.web.offline), startedAt: run.startedAt, finishedAt: run.finishedAt } });
  return assignIndependence(out);
}

/** Within each group of identical claims, the first claim of each evidence CLASS is marked independent. Same-class copies are not. */
function assignIndependence(findings) {
  const groups = new Map();
  for (const f of findings) {
    if (f.statementType !== 'claim') continue;
    const v = f.attribute === 'associated_organization' ? normOrg(f.value) : String(f.value).toLowerCase();
    const k = `${f.attribute}|${v}`;
    if (!groups.has(k)) groups.set(k, new Map());
    const cls = (f.data && f.data.evidenceClass) || f.source.publisher || 'unknown';
    if (!groups.get(k).has(cls)) { groups.get(k).set(cls, f); f.independence = { status: 'independent' }; }
  }
  return findings;
}

const keyOf = (f) => [f.type, f.subject || '', f.attribute || '', f.type === 'phone_lookup' ? f.value : String(f.value).toLowerCase(), (f.source && (f.source.url || f.source.publisher)) || ''].join('|');
/** Only findings the investigation does not already hold, so repeating a lookup never duplicates evidence. */
function onlyNew(inv, list) {
  const have = new Set(inv.findings.map(keyOf));
  return list.filter((f) => !have.has(keyOf(f)));
}

const LEVEL_ORDER = ['confirmed_direct', 'multi_independent', 'plausible', 'conflicting', 'unknown'];
const LEVEL_TEXT = { confirmed_direct: 'Observed', multi_independent: 'Corroborated', plausible: 'Single source', conflicting: 'Conflicting', unknown: 'Unknown' };

/** Everything the Numbers tab and the reports show, computed fresh from the saved findings. */
function numberView(inv, now, e164) {
  const analysis = analyze(inv, { now });
  const F = inv.findings.filter((f) => String(f.type).startsWith('phone_') && (f.type === 'phone_number' ? f.value === e164 : f.type === 'phone_reference' ? (f.data && f.data.number === e164) : f.type === 'phone_lookup' ? String(f.value).startsWith(`lookup ${e164} `) : f.subject === e164));
  const lvl = (f) => { const a = analysis.assessments[f.id]; return a ? { level: a.level, label: a.label, reasons: a.reasons } : { level: 'unknown', label: '', reasons: [] }; };
  const srcOf = (f) => ({ id: f.id, publisher: f.source.publisher || null, provider: f.source.provider || null, url: f.source.url || null, retrievedAt: f.source.retrievedAt || f.firstObserved, class: (f.data && f.data.evidenceClass) || null });
  const numberF = F.find((f) => f.type === 'phone_number');
  const attrs = new Map();
  for (const f of F.filter((x) => x.type === 'phone_attribute')) {
    if (!attrs.has(f.attribute)) attrs.set(f.attribute, new Map());
    const m = attrs.get(f.attribute);
    const k = String(f.value).toLowerCase();
    if (!m.has(k)) m.set(k, { value: f.value, sources: [], ...lvl(f) });
    m.get(k).sources.push({ ...srcOf(f), basis: f.source.description });
  }
  const attributes = [...attrs].map(([attribute, vals]) => ({ attribute, values: [...vals.values()], conflict: vals.size > 1 }));
  const group = (type, keyFn) => { const g = new Map(); for (const f of F.filter((x) => x.type === type)) { const k = keyFn(f); if (!g.has(k)) g.set(k, { key: k, items: [] }); g.get(k).items.push(f); } return [...g.values()]; };
  const listings = group('phone_listing', (f) => normOrg(f.value)).map((g) => {
    const classes = [...new Set(g.items.map((f) => (f.data && f.data.evidenceClass) || 'unknown'))];
    return { org: g.items[0].value, ...lvl(g.items[0]), classes, sources: g.items.map(srcOf), names: [...new Set(g.items.map((f) => f.value))] };
  });
  const orgConflict = listings.length > 1;
  const reports = group('phone_report', (f) => f.attribute).map((g) => {
    const official = g.items.filter((f) => f.data && f.data.evidenceClass === 'official');
    const crowd = g.items.filter((f) => f.data && f.data.evidenceClass === 'crowd_reports');
    return { category: g.items[0].attribute.replace(/^reported_as_/, '').replace(/_/g, ' '), ...lvl(g.items[0]), official: official.map((f) => ({ ...srcOf(f), count: f.data.count, firstDate: f.data.firstDate, lastDate: f.data.lastDate, subjects: f.data.subjects, caution: f.data.caution })), crowd: crowd.map((f) => ({ ...srcOf(f), signals: f.data.signals })), crowdSites: [...new Set(crowd.map((f) => f.source.publisher))] };
  });
  const references = F.filter((x) => x.type === 'phone_reference').map((f) => ({ id: f.id, url: f.value, host: f.source.publisher, retrievedAt: f.source.retrievedAt, ...f.data, level: lvl(f).level }));
  const lookups = F.filter((x) => x.type === 'phone_lookup').sort((a, b) => String(b.firstObserved).localeCompare(String(a.firstObserved)));
  const mine = new Set(F.map((f) => f.id));
  const contradictions = analysis.contradictions.filter((c) => c.findingIds.some((id) => mine.has(id)));
  const counts = { references: references.length, listings: listings.length, reports: reports.length, official: reports.reduce((a, r) => a + r.official.length, 0), providersAnswered: lookups[0] ? lookups[0].data.providers.filter((p) => p.status === 'ok').length : 0 };
  const limitations = [
    'A phone number does not reveal where anyone is. Nothing here is a live or current location.',
    'Absence of results is not proof of absence: Orkardch can only see what public sources show and allow it to read.',
    'Carrier and region derived from a number\'s prefix are the ORIGINAL allocation. Portability and roaming can make them out of date.',
    'Caller ID can be spoofed, so a report about a number may describe someone else using it.',
    ...(lookups[0] ? lookups[0].data.limitations || [] : []),
  ];
  return { e164, found: Boolean(numberF), number: numberF ? { ...numberF.data, id: numberF.id, observedAt: numberF.firstObserved } : null, attributes, listings, orgConflict, reports, references, lookups: lookups.map((f) => ({ id: f.id, at: f.firstObserved, ...f.data })), contradictions, counts, limitations: [...new Set(limitations)], levelText: LEVEL_TEXT };
}

module.exports = { build, onlyNew, numberView, assignIndependence, normOrg, slug, LEVEL_ORDER, LEVEL_TEXT, MODULE };
