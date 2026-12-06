'use strict';
// Dashboard routes for the Number Intelligence extension. They are registered into the dashboard's route table,
// so this extension stays in its own files and the dashboard does not need to know its internals.
const crypto = require('crypto');
const { parseNumber } = require('./number-intelligence-parse');
const { COUNTRIES, BY_ISO } = require('./number-intelligence-data');
const { runLookup } = require('./number-intelligence-lookup');
const { numberView } = require('./number-intelligence-correlate');
const { PROVIDERS } = require('./number-intelligence-providers');
const { runtime } = require('./number-intelligence-runtime');
const { redactDeep } = require('./security-redact');

function register(H, h) {
  const { ApiError, bad, activeInv, changed, str } = h;
  const rt = (dash) => runtime(dash.ctx);

  const statusView = (dash) => {
    const r = rt(dash);
    return { enabled: Boolean(dash.ctx.config.get('numbers.consent.enabled')), server: { running: r.server.running, ...(r.server.running ? r.server.info() : { reach: null }) }, sessions: r.consent.list(), limits: { maxDurationMinutes: Number(dash.ctx.config.get('numbers.consent.maxDurationMinutes')), defaultDurationMinutes: Number(dash.ctx.config.get('numbers.consent.defaultDurationMinutes')), inviteMinutes: Number(dash.ctx.config.get('numbers.consent.inviteMinutes')), retentionHours: Number(dash.ctx.config.get('numbers.consent.retentionHours')) } };
  };

  H['GET /api/number/config'] = async (dash) => {
    const { ctx } = dash;
    return { json: { countries: COUNTRIES, defaultRegion: ctx.config.get('numbers.defaultRegion') || '', offline: ctx.net.offline, providers: PROVIDERS.map((p) => ({ id: p.id, label: p.label, kind: p.kind, needsKey: p.needsKey, hasKey: p.needsKey ? Boolean(ctx.config.get(p.keyName)) : null, enabled: Boolean(ctx.config.get(`numbers.providers.${p.id}`)), attribution: p.attribution })), search: { duckduckgo: Boolean(ctx.config.get('providers.duckduckgo')), brave: Boolean(ctx.config.get('providers.brave') && ctx.config.get('apiKeys.brave')) }, maxPages: ctx.config.get('numbers.maxPages'), consent: statusView(dash) } };
  };

  H['POST /api/number/lookup'] = async (dash, { body }) => {
    const { ctx } = dash;
    const number = str(body.number, 60);
    if (!number) throw bad('Enter a phone number.');
    const region = str(body.region, 2).toUpperCase() || ctx.config.get('numbers.defaultRegion') || undefined;
    const parsed = parseNumber(number, { defaultRegion: region });
    if (!parsed.ok) throw bad(parsed.error.message, 'Start the number with + and the country code, or choose its country.');
    const r = rt(dash);
    const id = `nr_${crypto.randomBytes(5).toString('hex')}`;
    const run = { id, e164: parsed.e164, startedAt: new Date(ctx.services.now()).toISOString(), progress: null, done: false, error: null, result: null };
    r.runs.set(id, run);
    if (r.runs.size > 20) r.runs.delete(r.runs.keys().next().value);
    (async () => {
      try {
        const out = await runLookup(ctx, number, { defaultRegion: region, sources: { providers: body.providers !== false, web: body.web !== false }, onProgress: (p) => { run.progress = p; } });
        run.progress = out.progress;
        if (out.ok) run.result = { e164: out.parsed.e164, added: out.added, invId: out.invId };
        else run.error = out.error;
      } catch (e) { run.error = { code: 'ERROR', message: 'The lookup failed unexpectedly.' }; ctx.log.error('numbers.lookup', { message: String(e && e.message).slice(0, 150) }); }
      run.done = true;
      changed(dash);
    })();
    return { json: { runId: id, e164: parsed.e164 } };
  };
  H['GET /api/number/run'] = async (dash, { query }) => {
    const run = rt(dash).runs.get(str(query.id, 30));
    if (!run) throw new ApiError(404, 'NOT_FOUND', 'That lookup is no longer in memory.');
    return { json: { id: run.id, e164: run.e164, done: run.done, progress: run.progress, error: run.error, result: run.result } };
  };
  H['GET /api/number/list'] = async (dash) => {
    const inv = activeInv(dash.ctx);
    if (!inv) return { json: { numbers: [] } };
    const nums = inv.findings.filter((f) => f.type === 'phone_number').map((f) => ({ e164: f.value, country: f.data && f.data.countryName, valid: f.data && f.data.valid, observedAt: f.firstObserved }));
    return { json: { numbers: nums } };
  };
  H['GET /api/number/view'] = async (dash, { query }) => {
    const inv = activeInv(dash.ctx);
    if (!inv) throw new ApiError(409, 'NO_INVESTIGATION', 'No investigation is open.', 'Run a lookup first, or open an investigation in the Workspace.');
    return { json: numberView(inv, dash.ctx.services.now, str(query.e164, 20)) };
  };
  H['GET /api/number/export'] = async (dash, { query }) => {
    const { ctx } = dash;
    const inv = activeInv(ctx);
    if (!inv) throw new ApiError(409, 'NO_INVESTIGATION', 'No investigation is open.');
    const e164 = str(query.e164, 20);
    const out = { exportedAt: new Date(ctx.services.now()).toISOString(), generator: `Orkardch ${ctx.version} Number Intelligence`, notice: 'Public-source evidence only. A phone number does not reveal anyone\'s location. Confidence reflects evidence quality, not certainty.', ...numberView(inv, ctx.services.now, e164) };
    return { raw: JSON.stringify(redactDeep(out, ctx.config.secrets()), null, 2), type: 'application/json; charset=utf-8', headers: { 'Content-Disposition': `attachment; filename="number-${e164.replace(/\D/g, '')}.json"` } };
  };

  // ---- consent-based location sharing
  H['GET /api/consent/status'] = async (dash) => ({ json: statusView(dash) });
  H['POST /api/consent/server'] = async (dash, { body }) => {
    const r = rt(dash);
    if (body.action === 'stop') await r.server.stop();
    else { const i = await r.server.start(); if (!i.ok) throw new ApiError(500, i.error.code, i.error.message); }
    changed(dash);
    return { json: statusView(dash) };
  };
  H['POST /api/consent/invite'] = async (dash, { body }) => {
    const { ctx } = dash;
    const r = rt(dash);
    if (!ctx.config.get('numbers.consent.enabled')) throw new ApiError(409, 'DISABLED', 'Consent-based location sharing is turned off in Settings.');
    if (body.agreed !== true) throw bad('Confirm that the person has agreed to receive this request.', 'Orkardch does not send the link. You send it yourself, only to someone who knows why.');
    const started = await r.server.start();
    if (!started.ok) throw new ApiError(500, started.error.code, started.error.message);
    const reach = r.server.reachability();
    if (reach.kind === 'invalid' || reach.kind === 'insecure') throw new ApiError(409, 'NOT_REACHABLE', reach.note, 'Fix the public address in Settings > Number Intelligence.');
    const inv = activeInv(ctx);
    let created;
    try { created = r.consent.createInvite({ label: body.label, purpose: body.purpose, durationMinutes: body.durationMinutes, inviteMinutes: body.inviteMinutes, note: str(body.e164, 20) || null, investigationId: inv ? inv.id : null }); } catch (e) { throw bad(e.message); }
    changed(dash);
    return { json: { session: created.session, inviteUrl: r.server.inviteUrl(created.token), reach } };
  };
  H['GET /api/consent/link'] = async (dash, { query }) => {
    const r = rt(dash);
    const token = r.consent.tokenFor(str(query.id, 20));
    if (!token) throw new ApiError(404, 'NOT_FOUND', 'The link is only kept in memory while it is waiting for an answer. Revoke this invitation and create a new one.');
    return { json: { inviteUrl: r.server.inviteUrl(token), reach: r.server.running ? r.server.reachability() : null } };
  };
  H['GET /api/consent/session'] = async (dash, { query }) => {
    try { return { json: rt(dash).consent.details(str(query.id, 20), { points: Math.min(Number(query.points) || 100, 600) }) }; } catch (e) { throw new ApiError(404, 'NOT_FOUND', e.message); }
  };
  H['POST /api/consent/revoke'] = async (dash, { body }) => {
    try { const s = rt(dash).consent.revoke(str(body.id, 20)); changed(dash); return { json: { session: s } }; } catch (e) { throw new ApiError(404, 'NOT_FOUND', e.message); }
  };
  H['POST /api/number/settings'] = async (dash, { body }) => {
    const { ctx } = dash;
    const set = (k, v) => { const r = ctx.config.set(k, v); if (!r.ok) throw bad(r.error); };
    const ints = { maxPages: 'numbers.maxPages', port: 'numbers.consent.port', defaultDurationMinutes: 'numbers.consent.defaultDurationMinutes', maxDurationMinutes: 'numbers.consent.maxDurationMinutes', inviteMinutes: 'numbers.consent.inviteMinutes', retentionHours: 'numbers.consent.retentionHours' };
    const bools = { storeSnippets: 'numbers.storeSnippets', consentEnabled: 'numbers.consent.enabled' };
    for (const [k, p] of Object.entries(ints)) if (body[k] !== undefined && body[k] !== '') set(p, Math.round(Number(body[k])));
    for (const [k, p] of Object.entries(bools)) if (body[k] !== undefined) set(p, Boolean(body[k]));
    if (body.defaultRegion !== undefined) {
      const rg = String(body.defaultRegion).trim().toUpperCase();
      if (rg && !BY_ISO.has(rg)) throw bad(`"${rg.slice(0, 5)}" is not a known two-letter country code (examples: BD, US, GB, IN).`);
      set('numbers.defaultRegion', rg);
    }
    if (body.publicBaseUrl !== undefined) set('numbers.consent.publicBaseUrl', String(body.publicBaseUrl).trim().replace(/\/+$/, ''));
    if (body.providers && typeof body.providers === 'object') for (const [id, on] of Object.entries(body.providers)) if (PROVIDERS.some((p) => p.id === id)) set(`numbers.providers.${id}`, Boolean(on));
    if (body.apiKeys && typeof body.apiKeys === 'object') for (const id of ['veriphone', 'abstract', 'twilio', 'ftc']) if (body.apiKeys[id] !== undefined) set(`apiKeys.${id}`, body.apiKeys[id] === null ? '' : str(body.apiKeys[id], 200));
    try { ctx.config.save(); } catch (e) { throw new ApiError(500, 'SAVE_FAILED', `Settings could not be saved (${e.code || e.message}).`); }
    changed(dash);
    return { json: { ok: true } };
  };
  H['POST /api/consent/delete'] = async (dash, { body }) => {
    try { rt(dash).consent.remove(str(body.id, 20)); changed(dash); return { json: { ok: true } }; } catch (e) { throw new ApiError(404, 'NOT_FOUND', e.message); }
  };
}

module.exports = { register };
