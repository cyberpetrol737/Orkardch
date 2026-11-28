'use strict';
// Shared research state and logic used by BOTH the terminal and the dashboard, so they stay in sync.
const { searchAll } = require('./web-intelligence-providers');
const { makeRecord, dedupeRecords, publicRecord } = require('./web-intelligence-sources');
const { sourceFindings } = require('./web-intelligence-findings');
const { queryTerms } = require('./web-intelligence-extract');
const { dedupeKey, urlHost } = require('./utils-validate');
const { uid, sha256Hex } = require('./utils-format');
const { OrkardchError } = require('./core-errors');

const MAX_RECORDS = 600;

function workspace(ctx) {
  if (!ctx._web) ctx._web = { current: null, records: new Map(), history: [] };
  return ctx._web;
}

const validDate = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) && !Number.isNaN(new Date(`${d}T00:00:00Z`).getTime()) ? String(d) : null);
const lower = (s) => String(s || '').toLowerCase();

function parseDomains(v) {
  const list = Array.isArray(v) ? v : String(v || '').split(/[\s,;]+/);
  return [...new Set(list.map((d) => lower(d).trim().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '')).filter((d) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)))].slice(0, 10);
}
const hostMatches = (host, d) => host === d || host.endsWith(`.${d}`);

const recordDate = (r) => (r.dates.published || r.dates.providerSeen || r.dates.lastModified || {}).value || null;

function applyFilters(records, { dateFrom, dateTo, includeDomains = [], excludeDomains = [] } = {}) {
  const dropped = { domain: 0, date: 0 };
  const kept = records.filter((r) => {
    const host = lower(urlHost(r.url) || '');
    if (includeDomains.length && !includeDomains.some((d) => hostMatches(host, d))) { dropped.domain++; return false; }
    if (excludeDomains.some((d) => hostMatches(host, d))) { dropped.domain++; return false; }
    const when = recordDate(r);
    if (when && (dateFrom || dateTo)) {
      const day = String(when).slice(0, 10);
      if ((dateFrom && day < dateFrom) || (dateTo && day > dateTo)) { dropped.date++; return false; }
    }
    return true;
  });
  return { kept, dropped };
}

/** A transparent keyword-overlap indicator. It is NOT a measure of truth or importance. */
function relevance(rec, terms) {
  const title = lower(rec.title);
  const body = lower([(rec.summary && rec.summary.text) || '', rec.textSample || '', rec.url].join(' '));
  const inTitle = terms.filter((t) => title.includes(t));
  const inBody = terms.filter((t) => !inTitle.includes(t) && body.includes(t));
  const providers = new Set((rec.foundBy || []).map((f) => f.provider)).size;
  const score = terms.length ? 0.6 * (inTitle.length / terms.length) + 0.3 * (inBody.length / terms.length) + 0.1 * Math.min(1, (providers - 1) / 2) : 0;
  return {
    score: Number(score.toFixed(2)), label: score >= 0.6 ? 'high' : score >= 0.3 ? 'medium' : 'low',
    matchedTerms: [...inTitle, ...inBody], totalTerms: terms.length, providers,
    basis: `${inTitle.length + inBody.length} of ${terms.length} search words found in title or text; found by ${providers} source${providers === 1 ? '' : 's'}`,
  };
}
const termsOf = (query) => { const t = queryTerms(query); return t.length ? t : lower(query).split(/\s+/).filter(Boolean); };

const normProviders = (list) => (list || []).map((p) => ({
  id: p.id, label: p.label, status: p.status, count: p.count != null ? p.count : (p.results || []).length,
  error: p.error || null, reason: p.reason || null, fromCache: Boolean(p.fromCache),
}));

/** Remember a search (from the terminal or the dashboard) so both can show it. */
function remember(ctx, state) {
  const ws = workspace(ctx);
  if (!state.id) state.id = uid('s_');
  const terms = termsOf(state.query);
  for (const r of state.records) { if (!r.relevance) r.relevance = relevance(r, terms); ws.records.set(r.id, r); }
  state.providers = normProviders(state.providers);
  ws.current = state;
  ws.history = [{ id: state.id, query: state.query, ranAt: state.ranAt, count: state.records.length }, ...ws.history.filter((h) => h.id !== state.id)].slice(0, 30);
  while (ws.records.size > MAX_RECORDS) ws.records.delete(ws.records.keys().next().value);
  if (ctx._dashboard) ctx._dashboard.emit('search', { id: state.id, query: state.query, count: state.records.length });
  return state;
}

/** Run a search across the enabled sources. No printing: returns data. */
async function searchCore(ctx, params, { signal } = {}) {
  const query = String(params.query || '').trim().slice(0, 300);
  if (!query) throw new OrkardchError('EMPTY_QUERY', 'Type something to research first.');
  const filters = { dateFrom: validDate(params.dateFrom), dateTo: validDate(params.dateTo), includeDomains: parseDomains(params.includeDomains), excludeDomains: parseDomains(params.excludeDomains) };
  const only = Array.isArray(params.providers) && params.providers.length ? params.providers : undefined;
  ctx.net.bypassCache = Boolean(params.fresh);
  let providers;
  try { providers = await searchAll(ctx, query, { signal, only, filters }); } finally { ctx.net.bypassCache = false; }
  const at = new Date(ctx.services.now()).toISOString();
  const raw = [];
  for (const p of providers) for (const r of p.results) raw.push(makeRecord(r, { provider: p.id, query, retrievedAt: p.retrievedAt || at }));
  const { kept, dropped } = applyFilters(dedupeRecords(raw), filters);
  const state = { id: uid('s_'), kind: 'search', query, filters, providers, records: kept, ranAt: at, dropped };
  remember(ctx, state);
  kept.sort((a, b) => b.relevance.score - a.relevance.score);
  return state;
}

/** The copy sent to the browser: no bulky page text. */
function clientRecord(rec) {
  const r = publicRecord(rec);
  r.hasText = Boolean(rec.textSample);
  r.textChars = rec.textSample ? rec.textSample.length : 0;
  r.host = urlHost(rec.url);
  return r;
}

/**
 * Save records into an investigation. Evidence is write-once: a source that is already saved only gains
 * a retrieval-history entry and any NEW description/date claims; nothing existing is overwritten.
 */
function saveSourceRecords(ctx, invId, recs, { query, providers } = {}) {
  const store = ctx.store;
  const inv = store.load(invId);
  const byUrl = new Map(inv.findings.filter((f) => f.type === 'source').map((f) => [dedupeKey(f.value) || f.value, f]));
  const out = { added: 0, updated: 0, skipped: 0, findingIds: [] };
  for (const rec of recs) {
    const key = dedupeKey(rec.canonicalUrl || rec.url) || rec.url;
    const existing = byUrl.get(key);
    const all = sourceFindings(rec);
    let src = existing;
    if (existing) {
      const fresh = store.load(invId).findings;
      const toAdd = all.filter((f) => f.type !== 'source' && !fresh.some((g) => g.type === f.type && g.subject === f.subject && g.attribute === f.attribute && g.value === f.value));
      if (toAdd.length) store.addFindings(invId, toAdd, { module: 'web-intelligence' });
      out.updated++;
    } else {
      const res = store.addFindings(invId, all, { module: 'web-intelligence' });
      src = res.added.find((f) => f.type === 'source');
      if (!src) { out.skipped++; continue; }
      byUrl.set(key, src);
      out.added++;
    }
    out.findingIds.push(src.id);
    if (['fetched', 'fetch-failed', 'blocked-by-robots', 'fetched-not-analysed'].includes(rec.status)) {
      store.addRetrieval(invId, { url: rec.url, findingId: src.id, at: rec.dates.retrieved, status: rec.status, httpStatus: rec.http ? rec.http.status || null : null, chars: rec.textSample ? rec.textSample.length : 0, textSha256: rec.textSample ? sha256Hex(rec.textSample) : null });
    }
    if (rec.status === 'fetched' && rec.textSample) store.saveText(invId, src.id, { text: rec.textSample, retrievedAt: rec.dates.retrieved, sha256: sha256Hex(rec.textSample) });
  }
  const okProviders = (providers || []).filter((p) => p.status === 'ok').map((p) => p.id);
  store.logMethod(invId, { module: 'web-intelligence', description: `Saved ${out.added} new and ${out.updated} existing source(s)${query ? ` from the search "${String(query).slice(0, 80)}"` : ''}${okProviders.length ? ` (${okProviders.join(', ')})` : ''}.` });
  if (query) store.addSearch(invId, { query, providers: okProviders, resultCount: recs.length, urls: recs.slice(0, 50).map((r) => r.url) });
  return out;
}

module.exports = { workspace, remember, searchCore, applyFilters, relevance, parseDomains, validDate, clientRecord, saveSourceRecords, termsOf };
