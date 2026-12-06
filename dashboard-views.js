'use strict';
// Pure functions that turn an investigation into the data the dashboard shows. Nothing is invented:
// every item points back to the findings and sources it came from. Sensitive values are always withheld.
const crypto = require('crypto');
const { normalizeUrl, urlHost } = require('./utils-validate');

const WITHHELD = '[withheld: sensitive]';
const sha1 = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 10);
const lc = (s) => String(s || '').toLowerCase();
const DOC_RE = /\.(pdf|docx?|xlsx?|pptx?|odt|ods|odp|csv)(\?|#|$)/i;
const fileName = (u) => { try { return decodeURIComponent(new URL(u).pathname.split('/').filter(Boolean).pop() || u); } catch { return u; } };

function publicFinding(f, analysis, inv) {
  const sens = Boolean(f.sensitive);
  const s = f.source || {};
  return {
    id: f.id, type: f.type, value: sens ? WITHHELD : f.value, statementType: f.statementType, subject: f.subject, attribute: f.attribute,
    source: { module: s.module, provider: s.provider, url: s.url, publisher: s.publisher, retrievedAt: s.retrievedAt, description: s.description, importNote: s.importNote, file: s.file ? { name: s.file.name, sha256: s.file.sha256, size: s.file.size } : null },
    firstObserved: f.firstObserved, lastObserved: f.lastObserved, verification: f.verification, independence: f.independence,
    tags: f.tags || [], notes: f.notes || [], supporting: f.supporting || [], contradicting: f.contradicting || [],
    sensitive: sens ? f.sensitive : null, assessment: analysis.assessments[f.id], hasText: Boolean((inv.texts[f.id] || []).length),
  };
}

function buildEntities(inv, analysis) {
  const byKey = new Map();
  const primary = new Map(); // finding id -> entity id (used to map relationships)
  const add = (type, name, f, extra = {}) => {
    const nm = String(name || '').trim().slice(0, 160);
    if (!nm) return null;
    const key = `${type}|${lc(nm)}`;
    let e = byKey.get(key);
    if (!e) { e = { id: `e_${sha1(key)}`, type, name: nm, firstSeen: f.firstObserved, lastSeen: f.lastObserved, findingIds: [], sources: [], ...extra }; byKey.set(key, e); }
    if (!e.findingIds.includes(f.id)) e.findingIds.push(f.id);
    if (f.firstObserved < e.firstSeen) e.firstSeen = f.firstObserved;
    if (f.lastObserved > e.lastSeen) e.lastSeen = f.lastObserved;
    const url = f.source && f.source.url;
    if (url && !e.sources.includes(url) && e.sources.length < 12) e.sources.push(url);
    return e;
  };
  const edges = [];
  const pendingLinks = [];
  for (const f of inv.findings) {
    if (f.sensitive) continue; // never build entities from sensitive values
    const d = f.data || {};
    switch (f.type) {
      case 'source': {
        const host = lc(urlHost(f.value) || '');
        const site = host ? add('website', host, f) : null;
        if (site) primary.set(f.id, site.id);
        const pub = d.pagePublisher;
        if (site && pub && lc(pub) !== host) {
          const org = add('organization', pub, f, { declared: true });
          edges.push({ from: site.id, to: org.id, relation: 'declared publisher', basis: 'declared', evidence: [{ url: f.value, description: `The page itself names "${pub}" as its publisher or site name.` }] });
        }
        if (/wikipedia/i.test(d.publisher || host) && d.title) add('topic', d.title, f);
        if (DOC_RE.test(f.value) || /pdf|officedocument|msword/i.test((d.http && d.http.contentType) || '')) {
          const doc = add('document', d.title && d.title !== f.value ? d.title : fileName(f.value), f, { url: f.value });
          if (site && doc) edges.push({ from: site.id, to: doc.id, relation: 'hosts document', basis: 'observed', evidence: [{ url: f.value, description: 'The document address is on this website.' }] });
        }
        for (const doc of d.documents || []) {
          const e = add('document', fileName(doc), f, { url: doc });
          if (site && e) edges.push({ from: site.id, to: e.id, relation: 'links to document', basis: 'observed', evidence: [{ url: f.value, description: `The page links to this document: ${doc}` }] });
        }
        for (const l of d.links || []) pendingLinks.push({ site, host: lc(l.host), count: l.count, url: f.value });
        break;
      }
      case 'phone_number': { const e = add('phone', f.value, f); if (e) primary.set(f.id, e.id); break; }
      case 'phone_reference': { const num = d.number && add('phone', d.number, f); const host = lc(urlHost(f.value) || ''); const site = host ? add('website', host, f) : null; if (num && site && num.id !== site.id) edges.push({ from: num.id, to: site.id, relation: 'appears on', basis: 'observed', evidence: [{ url: f.value, description: `The page carried this number when Orkardch opened it (${d.role || 'mention'}, match: ${d.matchQuality || 'unknown'}).` }] }); break; }
      case 'phone_listing': { const num = f.subject && add('phone', f.subject, f); const org = add('organization', f.value, f, { declared: true }); if (num && org) edges.push({ from: num.id, to: org.id, relation: 'listed for', basis: 'declared', evidence: [{ url: f.source && f.source.url, description: `${(f.source && f.source.publisher) || 'A source'} lists this number for ${f.value}.` }] }); break; }
      case 'domain': case 'subdomain': { const e = add('website', lc(f.value), f); if (e) primary.set(f.id, e.id); break; }
      case 'ip': { const e = add('ip', f.value, f); if (e) primary.set(f.id, e.id); break; }
      case 'asn': { const e = add('asn', f.value, f); if (e) primary.set(f.id, e.id); break; }
      case 'organization': case 'organisation': { const e = add('organization', f.value, f); if (e) primary.set(f.id, e.id); break; }
      case 'location': { const e = add('location', f.subject || f.value, f, d.geo ? { geo: d.geo } : {}); if (e) primary.set(f.id, e.id); break; }
      case 'entity': { const e = add(d.entityType || 'entity', f.value, f); if (e) primary.set(f.id, e.id); break; }
      default: break;
    }
  }
  const sites = new Map([...byKey.values()].filter((e) => e.type === 'website').map((e) => [e.name, e]));
  for (const l of pendingLinks) {
    const target = sites.get(l.host);
    if (l.site && target && target.id !== l.site.id) edges.push({ from: l.site.id, to: target.id, relation: 'links to', basis: 'observed', evidence: [{ url: l.url, description: `The page contains ${l.count} link${l.count === 1 ? '' : 's'} to ${l.host}.` }] });
  }
  // relationships found by the correlator (exact / structural / fuzzy), mapped onto entities
  for (const r of analysis.relationships) {
    const a = primary.get(r.from);
    const b = primary.get(r.to);
    if (!a || !b || a === b) continue;
    edges.push({ from: a, to: b, relation: r.relation, basis: r.match === 'fuzzy' ? 'inferred' : r.match, caution: r.caution || null, evidence: [{ description: r.basis }] });
  }
  return { entities: [...byKey.values()], edges, primary };
}

function dedupeEdges(edges) {
  const seen = new Map();
  for (const e of edges) {
    const k = `${e.from}|${e.to}|${e.relation}|${e.basis}`;
    if (seen.has(k)) { seen.get(k).evidence.push(...e.evidence.filter((x) => !seen.get(k).evidence.some((y) => y.url === x.url && y.description === x.description))); } else seen.set(k, { ...e, evidence: [...e.evidence] });
  }
  return [...seen.values()].map((e, i) => ({ ...e, id: `r_${i}` }));
}

function buildViews(inv, analysis) {
  const { entities, edges: rawEdges } = buildEntities(inv, analysis);
  const edges = dedupeEdges(rawEdges);
  const degree = new Map();
  for (const e of edges) { degree.set(e.from, (degree.get(e.from) || 0) + 1); degree.set(e.to, (degree.get(e.to) || 0) + 1); }
  const rank = (e) => (degree.get(e.id) || 0) * 3 + e.findingIds.length;
  const nodes = [...entities].sort((a, b) => rank(b) - rank(a)).slice(0, 120);
  const keep = new Set(nodes.map((n) => n.id));
  const graph = {
    nodes: nodes.map((n) => ({ id: n.id, type: n.type, label: n.name, count: n.findingIds.length, degree: degree.get(n.id) || 0 })),
    edges: edges.filter((e) => keep.has(e.from) && keep.has(e.to)),
    truncated: entities.length > nodes.length,
  };
  const sourcesF = inv.findings.filter((f) => f.type === 'source');
  const dateClaims = new Map();
  for (const f of inv.findings) if (f.type === 'source_date') dateClaims.set(f.subject, f);
  const retrievalCount = new Map();
  for (const r of inv.retrievals) retrievalCount.set(r.findingId, (retrievalCount.get(r.findingId) || 0) + 1);
  const sources = sourcesF.map((f) => {
    const d = f.data || {};
    const claim = dateClaims.get(normalizeUrl(f.value) || f.value);
    return {
      id: f.id, url: f.value, host: urlHost(f.value), title: d.pageTitle || d.title || f.value, publisher: d.pagePublisher || d.publisher || null,
      publishedClaim: claim ? { value: claim.value, basis: claim.data && claim.data.basis } : (d.dates && d.dates.published ? { value: d.dates.published.value, basis: d.dates.published.basis } : null),
      retrievedAt: f.source.retrievedAt || f.firstObserved, status: d.status, statusDetail: d.statusDetail, httpStatus: d.http ? d.http.status : null,
      providers: [...new Set((d.foundBy || []).map((x) => x.provider))], tags: f.tags || [], hasText: Boolean((inv.texts[f.id] || []).length), retrievals: retrievalCount.get(f.id) || 0,
      links: (d.links || []).slice(0, 8), documents: d.documents || [], robots: d.robots || null, summary: d.summary || null, geo: d.geo || null,
      confidence: analysis.assessments[f.id].level, uncertainty: d.uncertainty || [],
    };
  });
  const geo = inv.findings.filter((f) => f.type === 'location' && !f.sensitive && f.data && f.data.geo).map((f) => ({
    id: f.id, name: f.subject || f.value, lat: f.data.geo.lat, lon: f.data.geo.lon, kind: f.data.kind || 'place', basis: f.data.basis || 'analyst entry',
    statementType: f.statementType, sourceUrl: f.source.url || null, sourceNote: f.source.description || null, retrievedAt: f.source.retrievedAt || f.firstObserved,
  }));

  const ev = [];
  const push = (at, kind, label, extra = {}) => { const t = new Date(at); if (at && !Number.isNaN(t.getTime())) ev.push({ at: t.toISOString(), kind, label, ...extra }); };
  push(inv.createdAt, 'created', 'Investigation created', { basis: 'record' });
  for (const f of inv.findings) {
    if (f.sensitive) continue;
    const d = f.data || {};
    if (f.type === 'source_date') push(f.value, 'published', `Page says it was published: ${fileName(f.subject)}`, { findingId: f.id, url: f.subject, basis: 'claimed by the page' });
    else if (f.type === 'archive_capture') push(d.captured || f.firstObserved, 'archive', `Internet Archive copy captured: ${fileName(f.subject)}`, { findingId: f.id, url: f.value, basis: 'archive record' });
    else if (f.type === 'domain_registration' && /date/.test(f.attribute || '')) push(f.value, 'registration', `${f.subject}: ${String(f.attribute).replace('_', ' ')}`, { findingId: f.id, basis: 'registry (RDAP)' });
    else if (f.type === 'certificate' && d.notBefore) push(d.notBefore, 'certificate', `Certificate valid from (${(d.names || [])[0] || f.value})`, { findingId: f.id, basis: 'certificate log' });
  }
  for (const r of inv.retrievals) push(r.at, 'retrieved', `Page retrieved (${r.status}): ${fileName(r.url)}`, { findingId: r.findingId, url: r.url, basis: 'observed by Orkardch' });
  for (const n of inv.notes) push(n.at, 'note', `Note: ${n.text.slice(0, 80)}`, { basis: 'analyst' });
  ev.sort((a, b) => a.at.localeCompare(b.at));

  const tally = (items, keyFn, n = 10) => {
    const m = new Map();
    for (const it of items) { const k = keyFn(it); if (k) m.set(k, (m.get(k) || 0) + 1); }
    return [...m].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]))).slice(0, n).map(([label, count]) => ({ label, count }));
  };
  const stats = {
    byDomain: tally(sources, (s) => s.host), byProvider: tally(sources.flatMap((s) => s.providers.map((p) => ({ p }))), (x) => x.p),
    byYear: tally(inv.findings.filter((f) => f.type === 'source_date'), (f) => String(f.value).slice(0, 4), 12).sort((a, b) => a.label.localeCompare(b.label)),
    byConfidence: Object.entries(analysis.counts).map(([label, count]) => ({ label, count })), byType: tally(inv.findings, (f) => f.type, 12),
  };
  const overview = {
    counts: { sources: sources.length, findings: inv.findings.length, entities: entities.length, relationships: edges.length, contradictions: analysis.contradictions.length, searches: inv.searches.length, notes: inv.notes.length, locations: geo.length },
    firstObserved: inv.findings.reduce((m, f) => (!m || f.firstObserved < m ? f.firstObserved : m), null),
    lastObserved: inv.findings.reduce((m, f) => (!m || f.lastObserved > m ? f.lastObserved : m), null),
    nextSteps: analysis.nextSteps, recentMethods: inv.methods.slice(-8).reverse(),
  };
  return { overview, sources, entities: entities.map((e) => ({ ...e, degree: degree.get(e.id) || 0 })), graph, geo, timeline: ev, stats };
}

module.exports = { buildViews, buildEntities, publicFinding, WITHHELD, fileName };
