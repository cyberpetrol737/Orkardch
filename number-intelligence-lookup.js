'use strict';
// Runs one complete public-OSINT lookup: identify, ask providers and public records, search the open web,
// open the pages that are allowed, correlate, and save the evidence into the active investigation.
const { parseNumber } = require('./number-intelligence-parse');
const { runProviders } = require('./number-intelligence-providers');
const { collectWebEvidence } = require('./number-intelligence-osint');
const { build, onlyNew, numberView } = require('./number-intelligence-correlate');

const STEPS = [['parse', 'Identify the number'], ['providers', 'Providers and public records'], ['web', 'Search the open web'], ['pages', 'Open pages the sites allow'], ['correlate', 'Correlate and save evidence']];

async function runLookup(ctx, input, { defaultRegion, signal, onProgress, sources = {} } = {}) {
  const progress = { steps: STEPS.map(([id, label]) => ({ id, label, status: 'pending', detail: '' })) };
  const set = (id, status, detail) => { const s = progress.steps.find((x) => x.id === id); s.status = status; if (detail !== undefined) s.detail = detail; if (onProgress) onProgress(JSON.parse(JSON.stringify(progress))); };
  set('parse', 'running');
  const region = defaultRegion || ctx.config.get('numbers.defaultRegion') || undefined;
  const n = parseNumber(input, { defaultRegion: region });
  if (!n.ok) { set('parse', 'error', n.error.message); return { ok: false, error: n.error, progress }; }
  set('parse', 'done', `${n.e164}${n.countryName ? ` (${n.countryName})` : ''}`);
  const run = { startedAt: new Date(ctx.services.now()).toISOString(), providers: [], web: null, limitations: [] };

  if (sources.providers === false) set('providers', 'skipped', 'Turned off for this lookup');
  else {
    set('providers', 'running');
    run.providers = await runProviders(ctx, n, { signal, onProgress: (p) => set('providers', 'running', p.text) });
    set('providers', 'done', `${run.providers.filter((p) => p.status === 'ok').length} of ${run.providers.length} answered`);
  }
  if (sources.web === false) { set('web', 'skipped', 'Turned off for this lookup'); set('pages', 'skipped', ''); run.web = { searches: [], references: [], skipped: { blocked: [], robots: 0, failed: 0, noMatch: 0 }, limitations: [] }; }
  else {
    set('web', 'running');
    run.web = await collectWebEvidence(ctx, n, { signal, onProgress: (p) => (p.phase === 'web-search' ? set('web', 'running', p.text) : set('pages', 'running', `${p.text} (${p.done}/${p.total})`)) });
    if (run.web.offline) { set('web', 'skipped', 'Offline mode'); set('pages', 'skipped', ''); }
    else { set('web', run.web.searches.some((s) => s.providers.some((p) => p.status === 'ok')) ? 'done' : 'error', `${run.web.searches.length} search(es)`); set('pages', 'done', `${run.web.references.length} page(s) carry the number`); }
    run.limitations.push(...run.web.limitations);
  }
  run.finishedAt = new Date(ctx.services.now()).toISOString();

  set('correlate', 'running');
  let inv = ctx.activeInvestigation();
  if (!inv) { inv = ctx.store.create(`Number: ${n.e164}`); ctx.setActiveInvestigation(inv.id); }
  const fresh = onlyNew(ctx.store.load(inv.id), build(ctx, n, run));
  const res = ctx.store.addFindings(inv.id, fresh, { module: 'number-intelligence' });
  const answered = run.providers.filter((p) => p.status === 'ok').map((p) => p.id);
  ctx.store.logMethod(inv.id, { module: 'number-intelligence', description: `Looked up ${n.e164}: ${answered.length} provider(s) answered, ${run.web.references.length} public page(s) carry the number, ${res.added.length} new finding(s).` });
  ctx.store.addSearch(inv.id, { query: `number ${n.e164}`, providers: answered, resultCount: run.web.references.length, urls: run.web.references.slice(0, 50).map((r) => r.url) });
  set('correlate', 'done', `${res.added.length} new finding(s)`);
  if (ctx._dashboard) ctx._dashboard.emit('change', {});
  return { ok: true, parsed: n, run, invId: inv.id, added: res.added.length, view: numberView(ctx.store.load(inv.id), ctx.services.now, n.e164), progress };
}

module.exports = { runLookup, STEPS };
