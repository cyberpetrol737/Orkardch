'use strict';
// The dashboard's JSON API. It uses the SAME store, search workspace and report code as the terminal,
// so the two always agree. Every handler validates its input; nothing here reaches outside localhost
// except through the existing, offline-aware network client.
const fs = require('fs');
const path = require('path');
const { analyze } = require('./evidence-correlator-analysis');
const { buildViews, publicFinding } = require('./dashboard-views');
const { workspace, searchCore, clientRecord, saveSourceRecords } = require('./web-intelligence-workspace');
const { makeRecord, analyzePage, compareSources } = require('./web-intelligence-sources');
const { listSnapshots } = require('./web-intelligence-archive');
const { archiveFindings } = require('./web-intelligence-findings');
const { PROVIDERS } = require('./web-intelligence-providers');
const { writeReports } = require('./reports-index');
const { redactDeep } = require('./security-redact');
const { normalizeUrl, urlHost } = require('./utils-validate');
const { OrkardchError } = require('./core-errors');

class ApiError extends Error {
  constructor(status, code, message, hint) { super(message); this.status = status; this.code = code; this.hint = hint || null; }
}
const bad = (m, hint) => new ApiError(400, 'BAD_REQUEST', m, hint);
const OFFLINE = () => new ApiError(409, 'OFFLINE_MODE', 'Offline mode is ON, so nothing was sent anywhere.', 'Turn offline mode off in Settings (here or in the terminal) to search or open pages.');
const ENTITY_TYPES = ['organization', 'website', 'project', 'event', 'document', 'topic', 'location'];

const activeInv = (ctx) => {
  const id = ctx.state.get('activeInvestigationId');
  if (!id) return null;
  try { return ctx.store.load(id); } catch { return null; }
};
const needInv = (ctx) => {
  const inv = activeInv(ctx);
  if (!inv) throw new ApiError(409, 'NO_INVESTIGATION', 'No investigation is open.', 'Create or open one in the Workspace tab.');
  return inv;
};
const needOnline = (ctx) => { if (ctx.net.offline) throw OFFLINE(); };
const nowIso = (ctx) => new Date(ctx.services.now()).toISOString();
const str = (v, max = 300) => String(v == null ? '' : v).trim().slice(0, max);

function sessionInfo(dash) {
  const { ctx } = dash;
  return {
    version: ctx.version, offline: ctx.net.offline, now: nowIso(ctx),
    server: { port: dash.reused ? dash.reused.port : dash.port, startedAt: dash.startedAt, pid: process.pid, reused: Boolean(dash.reused) },
    providers: PROVIDERS.map((p) => ({ id: p.id, label: p.label, enabled: Boolean(ctx.config.get(`providers.${p.id}`)), needsKey: p.id === 'brave', hasKey: p.id === 'brave' ? Boolean(ctx.config.get('apiKeys.brave')) : null })),
    settings: { autoOpen: ctx.config.get('dashboard.autoOpen'), mapTiles: Boolean(ctx.config.get('dashboard.mapTiles')) },
    tiles: Boolean(ctx.config.get('dashboard.mapTiles')) && !ctx.net.offline, outputDir: ctx.config.outputDir(),
  };
}

function searchView(s) {
  return { id: s.id, kind: s.kind, query: s.query, filters: s.filters || {}, ranAt: s.ranAt, providers: s.providers, dropped: s.dropped || null, records: s.records.map(clientRecord) };
}

function buildState(dash) {
  const { ctx } = dash;
  const inv = activeInv(ctx);
  const ws = workspace(ctx);
  let views = null;
  let analysis = null;
  if (inv) { analysis = analyze(inv, { now: ctx.services.now }); views = buildViews(inv, analysis); }
  return {
    session: sessionInfo(dash), investigations: ctx.store.list(),
    active: inv ? { id: inv.id, title: inv.title, description: inv.description, createdAt: inv.createdAt, updatedAt: inv.updatedAt } : null,
    views, analysis: analysis ? { contradictions: analysis.contradictions.map((c) => ({ ...c, sides: c.sides })), counts: analysis.counts, nextSteps: analysis.nextSteps } : null,
    findings: inv ? inv.findings.map((f) => publicFinding(f, analysis, inv)) : [],
    notes: inv ? inv.notes : [], searches: inv ? inv.searches.slice(-30).reverse() : [], methods: inv ? inv.methods.slice(-30).reverse() : [], retrievals: inv ? inv.retrievals.slice(-60).reverse() : [],
    search: ws.current ? searchView(ws.current) : null, history: ws.history,
  };
}

function ensureInvestigation(ctx, title) {
  let inv = activeInv(ctx);
  if (!inv) { inv = ctx.store.create(str(title || 'Research', 120)); ctx.setActiveInvestigation(inv.id); }
  return inv;
}

const changed = (dash, text) => { dash.emit('change', {}); if (text) dash.ctx.notify(`Dashboard: ${text}`); };

// ------------------------------------------------------------------ handlers
const H = {};

H['GET /api/state'] = async (dash) => ({ json: buildState(dash) });

H['POST /api/investigations'] = async (dash, { body }) => {
  const inv = dash.ctx.store.create(str(body.title, 120), { description: str(body.description, 1000) });
  dash.ctx.setActiveInvestigation(inv.id);
  changed(dash, `created investigation "${inv.title}".`);
  return { json: { id: inv.id, title: inv.title } };
};
H['POST /api/investigations/open'] = async (dash, { body }) => {
  const inv = dash.ctx.store.load(str(body.id, 60));
  if (!inv) throw new ApiError(404, 'NOT_FOUND', 'That investigation no longer exists.');
  dash.ctx.setActiveInvestigation(inv.id);
  changed(dash, `opened investigation "${inv.title}".`);
  return { json: { id: inv.id, title: inv.title } };
};
H['POST /api/investigations/rename'] = async (dash, { body }) => {
  const inv = needInv(dash.ctx);
  dash.ctx.store.rename(inv.id, body.title);
  changed(dash, `renamed the investigation to "${str(body.title, 120)}".`);
  return { json: { ok: true } };
};

H['POST /api/search'] = async (dash, { body }) => {
  const { ctx } = dash;
  needOnline(ctx);
  const state = await searchCore(ctx, body);
  ctx.notify(`Dashboard: searched "${state.query}" - ${state.records.length} result(s), ${state.providers.filter((p) => p.status === 'ok').length} source(s) answered.`);
  return { json: { search: searchView(state) } };
};

H['GET /api/result'] = async (dash, { query }) => {
  const rec = workspace(dash.ctx).records.get(str(query.id, 60));
  if (!rec) throw new ApiError(404, 'NOT_FOUND', 'That result is no longer in memory. Run the search again.');
  return { json: { record: clientRecord(rec), text: rec.textSample || null } };
};
H['POST /api/result/open'] = async (dash, { body }) => {
  const { ctx } = dash;
  needOnline(ctx);
  const ws = workspace(ctx);
  const rec = ws.records.get(str(body.id, 60));
  if (!rec) throw new ApiError(404, 'NOT_FOUND', 'That result is no longer in memory. Run the search again.');
  await analyzePage(ctx, rec, { query: ws.current && ws.current.query });
  if (rec.pageTitle && rec.status === 'fetched') rec.title = rec.pageTitle;
  dash.emit('search', { id: ws.current && ws.current.id });
  return { json: { record: clientRecord(rec), text: rec.textSample || null } };
};

H['POST /api/save'] = async (dash, { body }) => {
  const { ctx } = dash;
  const ws = workspace(ctx);
  const recs = (Array.isArray(body.ids) ? body.ids : []).map((id) => ws.records.get(str(id, 60))).filter(Boolean);
  if (!recs.length) throw new ApiError(404, 'NOT_FOUND', 'Those results are no longer in memory. Run the search again.');
  const inv = ensureInvestigation(ctx, body.title || `Research: ${ws.current ? ws.current.query : 'untitled'}`);
  const saved = saveSourceRecords(ctx, inv.id, recs, { query: ws.current && ws.current.query, providers: ws.current && ws.current.providers });
  changed(dash, `saved ${saved.added} new and ${saved.updated} existing source(s) to "${inv.title}".`);
  return { json: { saved, active: { id: inv.id, title: inv.title } } };
};

H['POST /api/attach'] = async (dash, { body }) => {
  const { ctx } = dash;
  const url = normalizeUrl(str(body.url, 2000));
  if (!url) throw bad('Enter a full web address that starts with http:// or https://');
  const doFetch = body.fetch !== false;
  if (doFetch) needOnline(ctx);
  const rec = makeRecord({ title: url, url, publisher: urlHost(url), sourceType: 'web page' }, { provider: 'direct address', query: url, retrievedAt: nowIso(ctx) });
  rec.uncertainty = [];
  if (doFetch) { await analyzePage(ctx, rec, {}); if (rec.pageTitle) rec.title = rec.pageTitle; } else rec.statusDetail = 'Attached by address only. The page has not been fetched.';
  workspace(ctx).records.set(rec.id, rec);
  const inv = ensureInvestigation(ctx, `Research: ${urlHost(url)}`);
  const saved = saveSourceRecords(ctx, inv.id, [rec], {});
  if (body.note && saved.findingIds[0]) ctx.store.addFindingNote(inv.id, saved.findingIds[0], str(body.note, 2000));
  changed(dash, `attached ${url} to "${inv.title}" (${rec.status}).`);
  return { json: { saved, record: clientRecord(rec) } };
};

H['POST /api/archive'] = async (dash, { body }) => {
  const { ctx } = dash;
  needOnline(ctx);
  const url = str(body.url, 2000);
  if (!/^https?:\/\/\S+$/i.test(url)) throw bad('Enter a full web address that starts with http:// or https://');
  const r = await listSnapshots(ctx, url, { all: true, max: 60 });
  if (!r.ok) throw new ApiError(502, 'ARCHIVE_FAILED', (r.error && r.error.message) || 'The Internet Archive lookup failed.', r.error && r.error.hint);
  return { json: { url, liveUrl: url, snapshots: r.snapshots.map((s) => ({ ...s, kind: 'archived' })), note: r.note, source: r.source, retrievedAt: r.retrievedAt } };
};
H['POST /api/archive/save'] = async (dash, { body }) => {
  const { ctx } = dash;
  const url = str(body.url, 2000);
  const snaps = (Array.isArray(body.snapshots) ? body.snapshots : []).filter((s) => /^https:\/\/web\.archive\.org\/web\/\d{14}\//.test(String(s.archiveUrl || ''))).slice(0, 60);
  if (!snaps.length) throw bad('Nothing to save.');
  const inv = ensureInvestigation(ctx, `Research: ${urlHost(url) || 'archive'}`);
  const res = ctx.store.addFindings(inv.id, archiveFindings(url, snaps.map((s) => ({ ...s, timestamp: str(s.timestamp, 30), archiveUrl: str(s.archiveUrl, 2000), original: str(s.original, 2000), statusCode: str(s.statusCode, 5), mimeType: str(s.mimeType, 60), digest: str(s.digest, 60) })), nowIso(ctx)), { module: 'web-intelligence' });
  ctx.store.logMethod(inv.id, { module: 'web-intelligence', description: `Saved ${res.added.length} Internet Archive capture(s) of ${url}.` });
  changed(dash, `saved ${res.added.length} archive capture(s) to "${inv.title}".`);
  return { json: { added: res.added.length } };
};

H['POST /api/notes'] = async (dash, { body }) => {
  const inv = needInv(dash.ctx);
  const text = str(body.text, 2000);
  if (!text) throw bad('A note cannot be empty.');
  if (body.findingId) dash.ctx.store.addFindingNote(inv.id, str(body.findingId, 40), text); else dash.ctx.store.addNote(inv.id, text);
  changed(dash);
  return { json: { ok: true } };
};
H['POST /api/tags'] = async (dash, { body }) => {
  const inv = needInv(dash.ctx);
  const tags = dash.ctx.store.setTags(inv.id, str(body.findingId, 40), body.tags);
  changed(dash);
  return { json: { tags } };
};
H['POST /api/verify'] = async (dash, { body }) => {
  const inv = needInv(dash.ctx);
  if (body.status === 'verified-by-user' && !str(body.note)) throw bad('Say how you checked it (a short note).');
  dash.ctx.store.setVerification(inv.id, str(body.findingId, 40), str(body.status, 30), str(body.note, 500));
  changed(dash);
  return { json: { ok: true } };
};
H['POST /api/independence'] = async (dash, { body }) => {
  const inv = needInv(dash.ctx);
  dash.ctx.store.setIndependence(inv.id, str(body.findingId, 40), { status: str(body.status, 20), derivedFrom: body.derivedFrom ? str(body.derivedFrom, 40) : null });
  changed(dash);
  return { json: { ok: true } };
};
H['POST /api/link'] = async (dash, { body }) => {
  const inv = needInv(dash.ctx);
  dash.ctx.store.addReference(inv.id, str(body.findingId, 40), str(body.kind, 20), { otherFindingId: str(body.otherFindingId, 40), description: str(body.description, 300) });
  changed(dash);
  return { json: { ok: true } };
};

H['POST /api/entity'] = async (dash, { body }) => {
  const { ctx } = dash;
  const inv = ensureInvestigation(ctx, 'Research');
  const type = str(body.entityType, 20);
  if (!ENTITY_TYPES.includes(type)) throw bad(`Choose a type: ${ENTITY_TYPES.join(', ')}.`);
  const name = str(body.name, 160);
  if (!name) throw bad('An entity needs a name.');
  const url = str(body.sourceUrl, 2000);
  if (url && !/^https?:\/\//i.test(url)) throw bad('The source address must start with http:// or https://');
  const kind = ['claim', 'inference'].includes(body.statementType) ? body.statementType : 'claim';
  const f = ctx.store.addFinding(inv.id, { type: 'entity', value: name, statementType: kind, source: { module: 'manual', url: url || null, description: str(body.sourceNote, 300) || (url ? null : 'entered by the analyst'), retrievedAt: nowIso(ctx) }, data: { entityType: type, description: str(body.description, 500) } }, { module: 'manual' });
  changed(dash, `added ${type} "${name}".`);
  return { json: { id: f.id } };
};

H['POST /api/location'] = async (dash, { body }) => {
  const { ctx } = dash;
  if (body.attest !== true) throw bad('Confirm that this is the public location of an organisation or event, not a private person.');
  const lat = Number(body.lat);
  const lon = Number(body.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) throw bad('Latitude must be between -90 and 90, and longitude between -180 and 180.');
  const name = str(body.name, 160);
  const url = str(body.sourceUrl, 2000);
  const note = str(body.sourceNote, 300);
  if (!name) throw bad('A location needs a name.');
  if (!url && !note) throw bad('Say where this location comes from (a public web address or a short description).');
  if (url && !/^https?:\/\//i.test(url)) throw bad('The source address must start with http:// or https://');
  const inv = ensureInvestigation(ctx, 'Research');
  const kind = ['organization', 'event', 'place'].includes(body.kind) ? body.kind : 'place';
  const f = ctx.store.addFinding(inv.id, { type: 'location', value: `${lat.toFixed(4)},${lon.toFixed(4)}`, subject: name, attribute: 'location', statementType: 'claim', source: { module: 'manual', url: url || null, description: note || null, retrievedAt: nowIso(ctx) }, data: { geo: { lat, lon }, kind, basis: 'analyst entry from a public source' } }, { module: 'manual' });
  changed(dash, `added location "${name}".`);
  return { json: { id: f.id } };
};

H['POST /api/compare'] = async (dash, { body }) => {
  const { ctx } = dash;
  const inv = needInv(ctx);
  const analysis = analyze(inv, { now: ctx.services.now });
  const a = inv.findings.find((f) => f.id === body.a);
  const b = inv.findings.find((f) => f.id === body.b);
  if (!a || !b) throw new ApiError(404, 'NOT_FOUND', 'Choose two findings from this investigation.');
  const pa = publicFinding(a, analysis, inv);
  const pb = publicFinding(b, analysis, inv);
  const row = (field, x, y) => ({ field, a: x == null ? '' : String(x), b: y == null ? '' : String(y), same: String(x) === String(y) });
  const rows = [
    row('Type', pa.type, pb.type), row('Value', pa.value, pb.value), row('Kind', pa.statementType, pb.statementType), row('About', pa.subject, pb.subject), row('Property', pa.attribute, pb.attribute),
    row('Confidence', pa.assessment.label, pb.assessment.label), row('Verification', pa.verification, pb.verification), row('Source', pa.source.url || pa.source.description || pa.source.module, pb.source.url || pb.source.description || pb.source.module),
    row('Source website', urlHost(pa.source.url || ''), urlHost(pb.source.url || '')), row('First seen', pa.firstObserved, pb.firstObserved), row('Last seen', pa.lastObserved, pb.lastObserved), row('Tags', pa.tags.join(', '), pb.tags.join(', ')),
  ];
  let text = null;
  const ta = (inv.texts[a.id] || []).slice(-1)[0];
  const tb = (inv.texts[b.id] || []).slice(-1)[0];
  if (a.type === 'source' && b.type === 'source') text = compareSources({ title: a.value, url: a.value, textSample: ta && ta.text, summary: null }, { title: b.value, url: b.value, textSample: tb && tb.text, summary: null });
  return { json: { a: pa, b: pb, rows, text } };
};

H['GET /api/text'] = async (dash, { query }) => {
  const inv = needInv(dash.ctx);
  return { json: { texts: dash.ctx.store.getTexts(inv.id, str(query.id, 40)) } };
};

H['GET /api/evidence/export'] = async (dash, { query }) => {
  const { ctx } = dash;
  const inv = needInv(ctx);
  const analysis = analyze(inv, { now: ctx.services.now });
  const f = inv.findings.find((x) => x.id === query.id);
  if (!f) throw new ApiError(404, 'NOT_FOUND', 'Finding not found.');
  const out = { exportedAt: nowIso(ctx), generator: `Orkardch ${ctx.version}`, investigation: { id: inv.id, title: inv.title }, finding: publicFinding(f, analysis, inv), retrievals: inv.retrievals.filter((r) => r.findingId === f.id), extractedText: f.sensitive ? [] : (inv.texts[f.id] || []), notice: 'Sensitive values are withheld. Extracted text is what the page said when it was retrieved; it may have changed since.' };
  return { raw: JSON.stringify(redactDeep(out, ctx.config.secrets()), null, 2), type: 'application/json; charset=utf-8', headers: { 'Content-Disposition': `attachment; filename="evidence-${f.id}.json"` } };
};

const REPORT_TYPES = { md: 'text/markdown; charset=utf-8', html: 'text/html; charset=utf-8', txt: 'text/plain; charset=utf-8', json: 'application/json; charset=utf-8' };
const makeReport = (ctx, fmt) => {
  if (!REPORT_TYPES[fmt]) throw bad('Choose md, html, txt or json.');
  const inv = needInv(ctx);
  return writeReports(ctx, inv, [fmt], { gps: 'exclude', personal: false, paths: false })[0];
};
H['POST /api/report'] = async (dash, { body }) => {
  const r = makeReport(dash.ctx, str(body.format, 5));
  dash.ctx.notify(`Dashboard: wrote a ${r.format} report: ${r.file}`);
  return { json: { format: r.format, file: r.file, name: path.basename(r.file), bytes: r.bytes, sha256: r.sha256 } };
};
H['GET /api/report/download'] = async (dash, { query }) => {
  const r = makeReport(dash.ctx, str(query.format, 5));
  return { raw: fs.readFileSync(r.file), type: REPORT_TYPES[r.format], headers: { 'Content-Disposition': `attachment; filename="${path.basename(r.file)}"` } };
};
H['GET /api/reports'] = async (dash) => {
  const dir = path.join(dash.ctx.config.outputDir(), 'reports');
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => /\.(md|html|txt|json)$/.test(f)).map((f) => { const s = fs.statSync(path.join(dir, f)); return { name: f, bytes: s.size, modified: s.mtime.toISOString() }; })
      .sort((a, b) => b.modified.localeCompare(a.modified)).slice(0, 30);
  } catch { /* no reports yet */ }
  return { json: { dir, files } };
};

H['POST /api/settings'] = async (dash, { body }) => {
  const { ctx } = dash;
  const set = (key, value) => { const r = ctx.config.set(key, value); if (!r.ok) throw bad(r.error); };
  if (body.offline !== undefined) set('offline', Boolean(body.offline));
  if (body.autoOpen !== undefined) set('dashboard.autoOpen', body.autoOpen);
  if (body.mapTiles !== undefined) set('dashboard.mapTiles', Boolean(body.mapTiles));
  if (body.providers && typeof body.providers === 'object') for (const [id, on] of Object.entries(body.providers)) if (PROVIDERS.some((p) => p.id === id)) set(`providers.${id}`, Boolean(on));
  try { ctx.config.save(); } catch (e) { throw new ApiError(500, 'SAVE_FAILED', `Settings could not be saved (${e.code || e.message}).`); }
  changed(dash, body.offline !== undefined ? `offline mode is now ${ctx.config.get('offline') ? 'ON' : 'off'}.` : 'settings changed.');
  return { json: { session: sessionInfo(dash) } };
};

H['POST /api/shutdown'] = async (dash) => {
  dash.ctx.notify('Dashboard: stopped from the browser.');
  setImmediate(() => { dash.stop(); });
  return { json: { ok: true } };
};

// Extensions add their own routes without touching the code above.
require('./number-intelligence-api').register(H, { ApiError, bad, activeInv, needInv, ensureInvestigation, changed, str });

async function handleApi(dash, req) {
  const fn = H[`${req.method === 'HEAD' ? 'GET' : req.method} ${req.path}`];
  if (!fn) return { status: 404, json: { error: { code: 'NOT_FOUND', message: 'Unknown dashboard request.' } } };
  try {
    const r = await fn(dash, req);
    if (r.json !== undefined) r.json = redactDeep(r.json, dash.ctx.config.secrets());
    return r;
  } catch (e) {
    if (e instanceof ApiError) return { status: e.status, json: { error: { code: e.code, message: e.message, hint: e.hint } } };
    if (e instanceof OrkardchError) return { status: e.code === 'NOT_FOUND' ? 404 : 400, json: { error: { code: e.code, message: e.message, hint: e.hint } } };
    dash.ctx.log.error('dashboard.api', { path: req.path, message: e.message });
    return { status: 500, json: { error: { code: 'SERVER_ERROR', message: 'Something went wrong while handling that request.' } } };
  }
}

module.exports = { handleApi, buildState, ApiError };
