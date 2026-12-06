'use strict';
// Terminal side of Number Intelligence. The same engine powers the dashboard's Numbers tab.
const { runLookup } = require('./number-intelligence-lookup');
const { runtime } = require('./number-intelligence-runtime');
const { PROVIDERS } = require('./number-intelligence-providers');
const { openInBrowser } = require('./dashboard-server');

const LINE = { mobile: 'Mobile', fixed_line: 'Fixed line', fixed_or_mobile: 'Fixed or mobile (not distinguishable offline)', voip: 'VoIP', toll_free: 'Toll-free', premium_rate: 'Premium rate', shared_cost: 'Shared cost', personal: 'Personal number', unknown: 'Unknown' };
const LEVEL = { confirmed_direct: 'observed', multi_independent: 'corroborated by independent kinds of source', plausible: 'single source', conflicting: 'CONFLICTING', unknown: 'unknown' };
const when = (ms) => (ms ? new Date(ms).toISOString().replace('T', ' ').slice(0, 16) + ' UTC' : 'never');

async function investigate(ctx) {
  const ui = ctx.ui;
  const raw = await ctx.ask.text('Phone number (start with + and the country code, e.g. +49 30 901820)', { step: 'numbers.number' });
  if (!raw) return;
  let region = ctx.config.get('numbers.defaultRegion') || '';
  if (!raw.trim().startsWith('+') && !region) region = (await ctx.ask.text('Which country is the number from? (two letters, e.g. BD, US, GB)', { step: 'numbers.region', allowEmpty: true })) || '';
  ui.blank();
  const seen = {};
  const out = await runLookup(ctx, raw, { defaultRegion: region || undefined, onProgress: (p) => { for (const s of p.steps) { const k = `${s.id}:${s.status}`; if (seen[s.id] !== k && ['done', 'error', 'skipped'].includes(s.status)) { seen[s.id] = k; ui.note(`${s.label}: ${s.status}${s.detail ? ` (${s.detail})` : ''}`); } } } });
  if (!out.ok) { ui.warn(out.error.message); return; }
  const v = out.view; const n = v.number;
  ui.heading(v.e164);
  ui.kv('Country', n.countryName || 'not determined');
  ui.kv('International', n.international);
  ui.kv('Valid?', n.valid === true ? 'fits the national numbering plan' : n.valid === false ? 'does NOT fit the numbering plan' : 'cannot be checked offline for this country');
  for (const a of v.attributes.filter((x) => !['country', 'validity'].includes(x.attribute))) ui.kv(a.attribute.replace(/_/g, ' '), `${a.values.map((x) => `${a.attribute === 'line_type' ? LINE[x.value] || x.value : x.value} [${LEVEL[x.level]}]`).join('  vs  ')}${a.conflict ? '  (sources disagree)' : ''}`);
  ui.note(n.portability.note);
  if (v.listings.length) { ui.blank(); ui.print('Organisations this number is listed for:'); for (const l of v.listings) ui.print(`  - ${l.org} [${LEVEL[l.level]}]`); }
  if (v.reports.length) { ui.blank(); ui.print('Publicly reported as:'); for (const r of v.reports) ui.print(`  - ${r.category} [${LEVEL[r.level]}]${r.official.length ? ` (official complaints: ${r.official.map((o) => o.count).join('+')})` : ''}${r.crowd.length ? ` (crowd-sourced pages: ${r.crowdSites.length})` : ''}`); ui.note('A report is an allegation, and caller ID can be spoofed.'); }
  ui.blank();
  ui.print(`${v.references.length} public page(s) carry this number. ${out.added} new finding(s) saved to the investigation.`);
  if (v.contradictions.length) ui.warn(`${v.contradictions.length} conflict(s) between sources. Open the dashboard (Numbers tab) to see both sides.`);
  ui.note('Absence of results is not proof of absence. A phone number never reveals where someone is.');
  ui.note('Full detail, sources and export: choose "Open the dashboard" in this menu.');
}

async function createInvite(ctx) {
  const ui = ctx.ui; const r = runtime(ctx);
  if (!ctx.config.get('numbers.consent.enabled')) { ui.warn('Consent-based location sharing is turned off in Settings.'); return; }
  ui.para('You will ask someone to share their location. They read your request, approve it, and allow their browser\'s location question. You send the link yourself, only to a person who knows why.');
  const label = await ctx.ask.text('Who is asking? (shown to them)', { step: 'numbers.consent.label', default: 'Orkardch investigator' });
  const purpose = await ctx.ask.text('Why are you asking? (shown to them, one sentence)', { step: 'numbers.consent.purpose' });
  if (!label || !purpose) return;
  const max = Number(ctx.config.get('numbers.consent.maxDurationMinutes'));
  const dur = Number(await ctx.ask.text(`How many minutes should sharing last? (5 to ${max})`, { step: 'numbers.consent.duration', default: String(ctx.config.get('numbers.consent.defaultDurationMinutes')) }));
  if (!(await ctx.ask.confirm('Has this person agreed to receive this request, and will you send the link only to them?', { def: false, step: 'numbers.consent.agreed' }))) { ui.note('Nothing was created.'); return; }
  const started = await r.server.start();
  if (!started.ok) { ui.warn(started.error.message); return; }
  const reach = r.server.reachability();
  if (reach.kind === 'invalid' || reach.kind === 'insecure') { ui.warn(reach.note); return; }
  const inv = ctx.activeInvestigation();
  let created;
  try { created = r.consent.createInvite({ label, purpose, durationMinutes: dur, investigationId: inv ? inv.id : null }); } catch (e) { ui.warn(e.message); return; }
  ui.ok('Invitation created. It can be used once and expires at ' + when(created.session.inviteExpiresAt) + '.');
  ui.print(`  ${r.server.inviteUrl(created.token)}`);
  if (reach.kind !== 'public-https') ui.warn(reach.note);
  ui.note('Orkardch does not send this link. Send it yourself. Watch the session in the dashboard (Numbers tab) or from "List sessions".');
}

function sessionLines(ctx, list) {
  const ui = ctx.ui;
  if (!list.length) { ui.note('No invitations yet.'); return; }
  for (const s of list) ui.print(`  ${s.id}  ${s.status.padEnd(15)} ${s.status === 'active' ? `${s.freshness}, last update ${s.secondsSinceUpdate === null ? 'none yet' : `${s.secondsSinceUpdate}s ago`}${s.lastAccuracy !== null ? `, accuracy ${s.lastAccuracy} m` : ''}` : `${s.updates} update(s)`}  - ${s.label}: ${s.purpose.slice(0, 50)}`);
}

async function pickSession(ctx, filter, title, step, act) {
  const list = runtime(ctx).consent.list().filter(filter);
  if (!list.length) { ctx.ui.note('Nothing to choose from.'); return; }
  await ctx.ask.menu({ title, step, items: list.map((s, i) => ({ key: String(i + 1), label: `${s.id} (${s.status}) ${s.label}`, run: async () => { await act(s); return 'done'; } })) });
}

async function consentMenu(ctx) {
  const ui = ctx.ui; const r = runtime(ctx);
  await ctx.ask.menu({
    title: 'Location sharing (consent-based)', step: 'numbers.consent',
    items: [
      { key: '1', label: 'Create an invitation', run: () => createInvite(ctx) },
      { key: '2', label: 'List sessions', run: async () => sessionLines(ctx, r.consent.list()) },
      { key: '3', label: 'Show the latest shared location as text', run: () => pickSession(ctx, (s) => s.pointsKept > 0, 'Which session?', 'numbers.consent.pick', async (s) => { const d = r.consent.details(s.id, { points: 1 }); const p = d.points[0]; if (!p) ui.note('No location points are held.'); else { ui.kv('Position', `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}`); ui.kv('Accuracy', p.accuracy === null ? 'not reported' : `+/- ${p.accuracy} m`); ui.kv('Received', `${when(p.at)} (${d.freshness})`); ui.note('The interactive map is in the dashboard (Numbers tab).'); } }) },
      { key: '4', label: 'Stop sharing or revoke an invitation now', run: () => pickSession(ctx, (s) => ['pending', 'active'].includes(s.status), 'Which one?', 'numbers.consent.pick', async (s) => { r.consent.revoke(s.id); ui.ok('Ended. Nothing more can be sent.'); }) },
      { key: '5', label: 'Delete a session and its location data', run: () => pickSession(ctx, () => true, 'Delete which session?', 'numbers.consent.delete', async (s) => { if (await ctx.ask.confirm(`Delete ${s.id} and any location points it holds?`, { def: false, step: 'numbers.consent.delete' })) { r.consent.remove(s.id); ui.ok('Deleted.'); } }) },
      { key: '6', label: r.server.running ? 'Stop the consent page' : 'Start the consent page', run: async () => { if (r.server.running) { await r.server.stop(); ui.ok('The consent page is stopped. No invitation can be opened.'); } else { const i = await r.server.start(); if (!i.ok) ui.warn(i.error.message); else { ui.ok(`Running on ${i.local}`); ui.note(i.reach.note); } } } },
    ],
  });
}

async function settingsMenu(ctx) {
  const ui = ctx.ui; const cfg = ctx.config;
  const save = () => { try { cfg.save(); } catch (e) { ui.warn(`Could not save (${e.code || e.message}).`); } };
  const setValue = (key, v) => { const x = cfg.set(key, v); if (!x.ok) ui.warn(x.error); else { save(); ui.ok('Saved.'); } };
  const keyItem = (k, id, label) => ({ key: k, get label() { return `${label} key: ${cfg.get(`apiKeys.${id}`) ? 'set' : 'not set'}`; }, run: async () => { const v = await ctx.ask.secret(`${label} key (leave empty to remove it)`, { step: 'numbers.settings.keys' }); setValue(`apiKeys.${id}`, (v || '').trim()); } });
  await ctx.ask.menu({
    title: 'Number Intelligence settings', step: 'numbers.settings',
    items: [
      { key: '1', get label() { return `Default country for numbers typed without +: ${cfg.get('numbers.defaultRegion') || 'none'}`; }, run: async () => setValue('numbers.defaultRegion', ((await ctx.ask.text('Two-letter country code (empty for none)', { step: 'numbers.region', allowEmpty: true })) || '').toUpperCase()) },
      { key: '2', get label() { return `Public https address of the consent page: ${cfg.get('numbers.consent.publicBaseUrl') || 'not set (links open on this phone only)'}`; }, run: async () => setValue('numbers.consent.publicBaseUrl', ((await ctx.ask.text('Address from your HTTPS tunnel, e.g. https://name.example (empty to clear)', { step: 'numbers.settings.public', allowEmpty: true })) || '').trim().replace(/\/+$/, '')) },
      keyItem('3', 'veriphone', 'Veriphone'), keyItem('4', 'abstract', 'AbstractAPI'), keyItem('5', 'twilio', 'Twilio (AccountSID:AuthToken)'), keyItem('6', 'ftc', 'FTC / api.data.gov'),
      { key: '7', get label() { return `Keep the text around the number from public pages: ${cfg.get('numbers.storeSnippets') ? 'on' : 'off'}`; }, run: async () => setValue('numbers.storeSnippets', !cfg.get('numbers.storeSnippets')) },
      { key: '8', get label() { return `Consent-based location sharing: ${cfg.get('numbers.consent.enabled') ? 'on' : 'off'}`; }, run: async () => setValue('numbers.consent.enabled', !cfg.get('numbers.consent.enabled')) },
      { key: '9', get label() { return `Hours to keep location points after sharing ends: ${cfg.get('numbers.consent.retentionHours')}`; }, run: async () => setValue('numbers.consent.retentionHours', Number(await ctx.ask.text('Hours (0 deletes at once, up to 720)', { step: 'numbers.settings.retention', default: String(cfg.get('numbers.consent.retentionHours')) }))) },
    ],
  });
}

async function run(ctx) {
  const ui = ctx.ui;
  ui.heading('Number Intelligence');
  ui.para('Investigate a phone number from public, legal sources, with every finding sourced and rated. A phone number alone never reveals where anyone is. Location is available only through a separate workflow in which the person consents.');
  await ctx.ask.menu({
    step: 'numbers.menu',
    items: [
      { key: '1', label: 'Investigate a phone number', aliases: ['investigate', 'lookup', 'number'], run: () => investigate(ctx) },
      { key: '2', label: 'Location sharing (consent-based)', aliases: ['location', 'consent', 'share'], run: () => consentMenu(ctx) },
      { key: '3', label: 'Open the dashboard (Numbers tab)', aliases: ['dashboard', 'web'], run: async () => { if (!ctx.config.get('dashboard.enabled')) { ui.warn('The dashboard is turned off in Settings.'); return; } const info = await ctx.dashboard.start(); if (!info.ok) { ui.warn(info.error.message); return; } const url = info.url.replace('/#k=', '/#k=').replace(/$/, ''); ui.kv('Address', info.address); ui.note('Open this full link (it contains your private key), then pick the Numbers tab:'); ui.print(`  ${url}`); const o = await openInBrowser(ctx, url); ui.note(o.ok ? `Asked the system to open it (${o.via}).` : 'Copy the link into Chrome.'); } },
      { key: '4', label: 'Settings for this tool', aliases: ['settings', 'keys'], run: () => settingsMenu(ctx) },
    ],
  });
}

module.exports = { id: 'numbers', title: 'Number Intelligence', run, investigate, consentMenu, settingsMenu, PROVIDERS };
