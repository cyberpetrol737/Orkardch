import { h, S, api, toast, openSheet, fmtTime, fmtDay, ext, badge, levelBadge, empty, panel, kv, withKey, load } from '/js/core.js';
import { mapWidget } from '/js/map.js';

const N = { cfg: null, number: '', region: '', providers: true, web: true, run: null, e164: null, view: null, poll: null, ui: {}, sel: null, widget: null, invite: null, timer: null };
const clip = (s, n = 200) => (String(s).length > n ? `${String(s).slice(0, n - 1)}…` : String(s));
const CLASS = { first_party: 'the organisation\'s own site', public_record: 'public record', directory: 'business directory', crowd_reports: 'crowd-sourced report site', official: 'official complaint data', offline: 'Orkardch offline numbering data', mention: 'a page that mentions it' };
const ATTR = { country: 'Country', validity: 'Valid number?', line_type: 'Line type', carrier_name: 'Carrier (reported by a provider)', original_carrier_allocation: 'Carrier (original prefix allocation)', numbering_region_offline: 'Numbering region (offline table)' };
const attrLabel = (a) => ATTR[a] || (a.startsWith('numbering_region_') ? `Numbering region (${a.slice(17)})` : a.replace(/_/g, ' '));
const className = (c) => CLASS[c] || (c && c.startsWith('provider:') ? `${c.slice(9)} (provider)` : c || 'source');
const LINE = { mobile: 'Mobile', fixed_line: 'Fixed line', fixed_or_mobile: 'Fixed or mobile (not distinguishable)', voip: 'VoIP', toll_free: 'Toll-free', premium_rate: 'Premium rate', shared_cost: 'Shared cost', personal: 'Personal number', unknown: 'Unknown' };
const nice = (a, v) => (a === 'line_type' ? LINE[v] || v : v);
const stBadge = (s) => badge(s, s === 'ok' || s === 'done' ? 'ok' : s === 'error' ? 'bad' : s === 'running' ? 'acc' : '');
const FRESH = { current: ['Current', 'ok'], stale: ['Stale', 'warn'], waiting: ['Waiting for first update', 'info'], 'not-active': ['Not active', ''] };
const SESS = { pending: ['Waiting for an answer', 'info'], active: ['Active', 'ok'], stopped: ['Stopped by the person', ''], expired: ['Expired', ''], revoked: ['Ended by you', ''], declined: ['Declined', 'warn'], 'invite-expired': ['Invitation expired', ''] };
const ago = (s) => (s === null || s === undefined ? 'never' : s < 90 ? `${s} s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`);

async function loadView() {
  N.view = null;
  if (!N.e164 || !S.data.active) return;
  try { N.view = await api('GET', `/api/number/view?e164=${encodeURIComponent(N.e164)}`); } catch { N.view = null; }
}

export async function renderNumbers(root) {
  clearInterval(N.timer);
  try { N.cfg = await api('GET', '/api/number/config'); } catch (e) { root.append(h('div', { class: 'warn-box', text: e.message })); return; }
  if (!N.region) N.region = N.cfg.defaultRegion || '';
  if (!N.e164 && S.data.active) { try { const l = await api('GET', '/api/number/list'); if (l.numbers.length) N.e164 = l.numbers[l.numbers.length - 1].e164; } catch { /* none yet */ } }
  await loadView();
  N.ui = {};
  root.append(h('div', { class: 'grid' }, intro(), lookupPanel(), N.run ? progressPanel() : null, ...(N.view && N.view.found ? resultPanels(N.view) : [N.e164 ? empty('No saved evidence for this number in the open investigation yet.') : null]), locationPanel(), settingsPanel()));
  refreshConsent();
  N.timer = setInterval(() => { if (S.tab !== 'numbers') { clearInterval(N.timer); return; } refreshConsent(); }, 5000);
}
document.addEventListener('orkardch-consent', () => { if (S.tab === 'numbers') refreshConsent(); });

// ------------------------------------------------------------------ lookup
const intro = () => h('div', { class: 'arch-box' }, h('b', { text: 'Public sources only. ' }), 'Number Intelligence reports what open, legal sources say about a phone number and how strong that evidence is. A phone number alone never reveals where anyone is. Location needs the person\'s own consent (see Location sharing below).');

function lookupPanel() {
  const region = h('select', { class: 'select', 'aria-label': 'Country', on: { change: (e) => { N.region = e.target.value; } } }, h('option', { value: '', text: 'Country: from the + code' }), ...N.cfg.countries.map((c) => h('option', { value: c.iso, selected: N.region === c.iso, text: `${c.name} (+${c.cc})` })));
  const num = h('input', { class: 'input', type: 'tel', inputmode: 'tel', placeholder: 'Phone number, e.g. +49 30 901820', value: N.number, 'aria-label': 'Phone number', on: { input: (e) => { N.number = e.target.value; }, keydown: (e) => { if (e.key === 'Enter') go(); } } });
  const btn = h('button', { class: 'btn primary', text: 'Investigate', on: { click: () => go() } });
  const go = async () => {
    if (!N.number.trim()) { toast('Enter a phone number first.', 'bad'); return; }
    btn.disabled = true;
    try {
      const r = await api('POST', '/api/number/lookup', { number: N.number, region: N.region, providers: N.providers, web: N.web });
      N.e164 = r.e164; N.run = { id: r.runId, done: false, progress: null };
      clearInterval(N.poll);
      N.poll = setInterval(async () => {
        try { N.run = await api('GET', `/api/number/run?id=${N.run.id}`); } catch { clearInterval(N.poll); return; }
        drawProgress();
        if (N.run.done) { clearInterval(N.poll); if (N.run.error) toast(N.run.error.message, 'bad'); await load(); }
      }, 700);
      await load();
    } catch (e) { toast(e.message, 'bad'); btn.disabled = false; }
  };
  const recent = h('div', {});
  api('GET', '/api/number/list').then((l) => { if (l.numbers.length) recent.replaceChildren(h('div', { class: 'chips', style: { 'margin-top': '8px' } }, h('span', { class: 'muted', text: 'In this investigation:' }), l.numbers.map((x) => h('button', { class: 'chip', 'aria-pressed': x.e164 === N.e164, text: x.e164, on: { click: async () => { N.e164 = x.e164; N.run = null; await load(); } } })))); }).catch(() => {});
  const off = N.cfg.offline;
  return panel('Phone number', h('div', { class: 'body' },
    h('label', { class: 'f' }, 'Country (only needed if you type the number without +)', region),
    h('label', { class: 'f' }, 'Number', num),
    h('div', { class: 'chips' },
      h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: N.providers, on: { change: (e) => { N.providers = e.target.checked; } } }), h('span', { text: 'Providers and public records' })),
      h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: N.web, on: { change: (e) => { N.web = e.target.checked; } } }), h('span', { text: 'Search the open web' }))),
    off ? h('div', { class: 'warn-box', text: 'Offline mode is ON. Only the offline identification can run.' }) : null,
    btn, recent,
    h('p', { class: 'note', text: 'Results are saved as evidence in the open investigation (a new one is created if none is open). Orkardch does not use people-search, caller-ID or social-network sites.' })));
}

function progressPanel() {
  const box = h('div', {});
  N.ui.progress = box;
  drawProgress();
  return panel('Investigation progress', box);
}
function drawProgress() {
  const box = N.ui.progress;
  if (!box || !N.run) return;
  const steps = (N.run.progress && N.run.progress.steps) || [];
  box.replaceChildren(...(steps.length ? steps.map((s) => h('div', { class: 'step' }, stBadge(s.status), h('div', { class: 'main' }, h('span', { class: 't', text: s.label }), s.detail ? h('span', { class: 'm', text: s.detail }) : null))) : [h('div', { class: 'step' }, 'Starting...')]), N.run.error ? h('div', { class: 'warn-box', text: N.run.error.message }) : null);
}

// ------------------------------------------------------------------ results
function resultPanels(v) {
  const n = v.number;
  const lookup = v.lookups[0] ? v.lookups[0] : null;
  const ident = panel('Number identification', h('div', { class: 'body' },
    kv([['E.164', h('span', { class: 'mono', text: v.e164 })], ['International', n.international], ['National', n.national], ['Country', n.countryName], ['Valid number?', n.valid === true ? badge('fits the numbering plan', 'ok') : n.valid === false ? badge('does not fit', 'bad') : badge('cannot be checked offline', 'warn')], ['Basis', n.validityBasis], ['Extension', n.extension ? `${n.extension} (ignored in lookups)` : null]]),
    (n.notes || []).map((t) => h('p', { class: 'note', text: t }))));
  const lineRows = v.attributes.filter((a) => a.attribute !== 'country' && a.attribute !== 'validity');
  const carrier = panel('Carrier and line', h('div', {},
    lineRows.length ? lineRows.map((a) => h('div', { class: 'row' }, h('div', { class: 'main' }, h('span', { class: 'm', text: attrLabel(a.attribute) }), a.values.map((x) => h('div', {}, h('span', { class: 't', text: nice(a.attribute, x.value) }), ' ', levelBadge({ level: x.level, label: '' }), ' ', ...x.sources.map((s) => badge(className(s.class || s.publisher), ''))))), a.conflict ? badge('sources disagree', 'bad') : null)) : empty('No line or carrier information could be determined for this number.'),
    h('p', { class: 'note body', text: (n.portability && n.portability.note) || '' })));
  return [ident, carrier, publicPanel(v), spamPanel(v, lookup), sourcesPanel(v, lookup), evidencePanel(v), exportPanel(v)];
}

function publicPanel(v) {
  const refs = v.references;
  const by = (role) => refs.filter((r) => r.role === role);
  const card = (r) => h('div', { class: 'row' }, h('div', { class: 'main' },
    h('span', { class: 't', text: r.title ? clip(r.title, 90) : r.host }),
    h('span', { class: 'm', text: `${r.host} - retrieved ${fmtTime(r.retrievedAt)} - match: ${r.matchQuality || 'unknown'}${r.status === 'snippet-only' ? ' (search snippet only)' : ''}` }),
    (r.contexts || []).slice(0, 1).map((c) => h('div', { class: 'snip', text: `"${clip(c, 240)}"` })),
    r.org ? h('span', { class: 'm', text: `Organisation named on the page: ${r.org.name}${r.org.locality ? `, ${r.org.locality}` : ''}` }) : null),
    h('div', { class: 'chips' }, badge(r.role.replace('-', ' '), r.role === 'report' ? 'warn' : r.role === 'business-listing' ? 'ok' : ''), ext(r.url, 'Open original', { class: 'btn sm' })));
  const sections = [['business-listing', 'Business listings'], ['report', 'Spam and scam reports'], ['mention', 'Other mentions']];
  const listings = v.listings.length ? h('div', {}, h('div', { class: 'tl-day', text: 'Organisations this number is listed for' }), v.listings.map((l) => h('div', { class: 'row' }, h('div', { class: 'main' }, h('span', { class: 't', text: l.org }), h('span', { class: 'm', text: `${l.sources.length} source(s): ${l.classes.map(className).join(' + ')}` })), levelBadge({ level: l.level, label: '' })))) : null;
  return panel(`Public intelligence (${refs.length} page${refs.length === 1 ? '' : 's'})`, h('div', {}, listings, v.orgConflict ? h('div', { class: 'warn-box', text: 'Different organisations are listed for this number. Orkardch shows both and does not pick one.' }) : null,
    refs.length ? sections.map(([role, label]) => (by(role).length ? h('div', {}, h('div', { class: 'tl-day', text: `${label} (${by(role).length})` }), by(role).map(card)) : null)) : empty('No public web page carrying this number was found or opened. That does not prove none exist.'),
    h('p', { class: 'note body', text: 'Only the short text around the number is kept. People-search, caller-ID and social-network sites are never used.' })));
}

function spamPanel(v, lookup) {
  const ftc = lookup && lookup.providers.find((p) => p.id === 'ftc');
  const status = [];
  if (ftc) status.push(ftc.status === 'ok' ? (ftc.checked ? 'FTC complaint data was checked.' : '') : `FTC complaint data: ${ftc.status === 'skipped' ? ftc.reason : (ftc.error && ftc.error.message) || ftc.status}`);
  const rows = v.reports.map((r) => h('div', { class: 'row' }, h('div', { class: 'main' },
    h('span', { class: 't', text: `Publicly reported as: ${r.category}` }),
    r.official.map((o) => h('div', {}, h('span', { class: 'm', text: `${o.publisher}: ${o.count} complaint(s)${o.firstDate ? `, ${o.firstDate} to ${o.lastDate}` : ''}${o.subjects && o.subjects.length ? `. Topics: ${o.subjects.join('; ')}` : ''}` }), o.caution ? h('div', { class: 'snip', text: o.caution }) : null)),
    r.crowd.length ? h('span', { class: 'm', text: `Crowd-sourced pages: ${r.crowdSites.join(', ')}. These sites often copy one another, so they count as one origin.` }) : null), levelBadge({ level: r.level, label: '' })));
  return panel('Spam and scam intelligence', h('div', {}, rows.length ? rows : empty('No public spam, scam or fraud report was found in the sources Orkardch could read.'), status.filter(Boolean).map((t) => h('p', { class: 'note body', text: t })), h('p', { class: 'note body', text: 'A report is an allegation by the person who made it. Caller ID can be spoofed, so a report may describe someone else using this number.' })));
}

function sourcesPanel(v, lookup) {
  if (!lookup) return null;
  const d = lookup;
  const prov = d.providers.map((p) => h('div', { class: 'row' }, h('div', { class: 'main' },
    h('span', { class: 't', text: p.label }),
    h('span', { class: 'm', text: p.status === 'ok' ? `${p.facts} fact(s), ${p.listings} listing(s), ${p.reports} report group(s)${p.note ? `. ${p.note}` : ''}` : p.status === 'error' ? `${p.error.message}${p.error.hint ? ` ${p.error.hint}` : ''}` : p.reason || p.status }),
    p.attribution ? h('span', { class: 'm' }, 'Source: ', ext(p.attribution.url, p.attribution.name), ` - ${p.attribution.note}`) : null), stBadge(p.status)));
  const web = d.searches.map((s) => h('div', { class: 'row' }, h('div', { class: 'main' }, h('span', { class: 't', text: `Web search ${s.query}` }), s.providers.map((p) => h('span', { class: 'm', text: `${p.label}: ${p.status === 'ok' ? `${p.count} result(s)` : p.error ? p.error.message : p.reason || p.status}` })))));
  const sk = d.skipped;
  return panel(`Sources and attribution (${fmtTime(d.finishedAt)})`, h('div', {}, prov, web,
    sk ? h('p', { class: 'note body', text: `Pages not used: ${sk.blocked.length} from people-search, caller-ID or social sites; ${sk.robots} forbidden by robots.txt; ${sk.failed} could not be opened; ${sk.noMatch} opened but did not contain the number.` }) : null));
}

function evidencePanel(v) {
  return panel('Evidence and confidence', h('div', { class: 'body' },
    h('ul', { class: 'note' }, [['Observed', 'Orkardch saw or computed it directly (for example the country calling code).'], ['Corroborated', 'Two or more independent kinds of source agree (for example the organisation\'s own site plus a public registry).'], ['Single source', 'One source, or several of the same kind (many crowd-sourced sites count as one).'], ['Conflicting', 'Sources disagree. Both sides are shown; nothing is picked for you.']].map(([a, b]) => h('li', {}, h('b', { text: `${a}: ` }), b))),
    v.contradictions.length ? v.contradictions.map((c) => h('div', { class: 'warn-box', text: `Conflict on ${c.attribute || 'a fact'}: ${c.sides.map((s) => `"${s.value}"`).join(' vs ')}. ${c.note || ''}` })) : h('p', { class: 'note', text: 'No conflicting statements were found.' }),
    h('h4', { class: 'muted', text: 'Limitations' }), h('ul', { class: 'note' }, v.limitations.map((t) => h('li', { text: t })))));
}

function exportPanel(v) {
  return panel('Export', h('div', { class: 'body' }, h('div', { class: 'chips' },
    ...['md', 'html', 'txt', 'json'].map((f) => ext(withKey(`/api/report/download?format=${f}`), `Investigation report .${f}`, { class: 'btn sm', download: '' })),
    ext(withKey(`/api/number/export?e164=${encodeURIComponent(v.e164)}`), 'This number only (JSON)', { class: 'btn sm primary', download: '' })),
  h('p', { class: 'note', text: 'Reports contain sources, retrieval times, confidence and limitations. Shared coordinates are never included in reports.' })));
}

// ------------------------------------------------------------------ consent-based location
function locationPanel() {
  const c = N.cfg.consent;
  const list = h('div', {});
  N.ui.sessions = list;
  N.ui.detail = h('div', {});
  const label = h('input', { class: 'input', value: 'Orkardch investigator', maxlength: 60 });
  const why = h('textarea', { class: 'input', placeholder: 'Why are you asking? The person reads this before deciding. For example: "Checking you arrived safely"', maxlength: 300 });
  const dur = h('select', { class: 'select' }, [15, 30, 60, 120, 240, 480, 1440].filter((m) => m <= c.limits.maxDurationMinutes).map((m) => h('option', { value: m, selected: m === c.limits.defaultDurationMinutes, text: m < 60 ? `${m} minutes` : `${m / 60} hour${m === 60 ? '' : 's'}` })));
  const agreed = h('input', { type: 'checkbox' });
  const out = h('div', {});
  const create = async () => {
    try {
      const r = await api('POST', '/api/consent/invite', { label: label.value, purpose: why.value, durationMinutes: Number(dur.value), agreed: agreed.checked, e164: N.e164 });
      N.invite = r;
      showInvite(out, r);
      agreed.checked = false;
      refreshConsent();
    } catch (e) { toast(e.message, 'bad'); }
  };
  return panel('Location sharing (consent-based)', h('div', { class: 'body' },
    h('div', { class: 'arch-box' }, 'This is separate from the phone-number lookup and works only with the person\'s own consent. They open your invitation, read who is asking and why, approve, and then allow their browser\'s location question. They see a clear "sharing active" banner and can stop at once. It works only while their page stays open and ends by itself. If they decline, no location is obtained.'),
    h('div', { style: { padding: '10px 0', 'border-bottom': '1px solid var(--line)', 'margin-bottom': '6px' } },
      h('div', { class: 'chips', style: { 'align-items': 'center' } },
        h('b', { text: c.server.running ? `Consent page running on 127.0.0.1:${c.server.port}` : 'Consent page not running' }),
        c.server.running ? badge(c.server.reach.kind === 'public-https' ? 'reachable by others' : 'this device only', c.server.reach.kind === 'public-https' ? 'ok' : 'warn') : null,
        h('button', { class: 'btn sm', text: c.server.running ? 'Stop' : 'Start', on: { click: async () => { try { await api('POST', '/api/consent/server', { action: c.server.running ? 'stop' : 'start' }); await load(); } catch (e) { toast(e.message, 'bad'); } } } })),
      h('p', { class: 'note', text: c.server.running && c.server.reach ? c.server.reach.note : 'It starts automatically when you create an invitation. Links open only on this phone until you set a public https address (see Number Intelligence settings below).' })),
    c.enabled ? h('div', {}, h('h4', { class: 'muted', text: 'New invitation' }),
      h('label', { class: 'f' }, 'Who is asking (shown to them)', label), h('label', { class: 'f' }, 'Reason (shown to them)', why), h('label', { class: 'f' }, 'How long they would share', dur),
      h('label', { class: 'chk' }, agreed, h('span', { text: 'This person has agreed to receive this request. I will send the link myself, and only to them.' })),
      h('button', { class: 'btn primary', text: 'Create invitation', on: { click: create } }), out) : h('div', { class: 'warn-box', text: 'Consent-based location sharing is turned off (Settings below).' }),
    h('h4', { class: 'muted', text: 'Sessions' }), list, N.ui.detail,
    h('p', { class: 'note', text: `Location points are encrypted on this phone and deleted ${c.limits.retentionHours ? `${c.limits.retentionHours} hour(s) after sharing ends` : 'as soon as sharing ends'}. Reports never include coordinates.` })));
}

function showInvite(box, r) {
  const input = h('input', { class: 'input', readonly: true, value: r.inviteUrl, 'aria-label': 'Invitation link' });
  box.replaceChildren(h('div', { style: { 'margin-top': '10px' } },
    r.reach.kind !== 'public-https' ? h('div', { class: 'warn-box', text: r.reach.note }) : null,
    h('p', { class: 'note', text: 'Send this link yourself (message, email). It can be used once, and expires. Orkardch does not send it for you.' }),
    h('div', { class: 'linkbox' }, input, h('button', { class: 'btn sm primary', text: 'Copy', on: { click: async () => { try { await navigator.clipboard.writeText(r.inviteUrl); toast('Link copied.', 'ok'); } catch { input.select(); toast('Select and copy the link.', 'bad'); } } } }), navigator.share ? h('button', { class: 'btn sm', text: 'Share', on: { click: () => navigator.share({ title: 'Location sharing request', text: 'Please read this request before deciding:', url: r.inviteUrl }).catch(() => {}) } }) : null)));
}

async function refreshConsent() {
  if (!N.ui.sessions) return;
  let st;
  try { st = await api('GET', '/api/consent/status'); } catch { return; }
  N.cfg.consent = st;
  N.ui.sessions.replaceChildren(...(st.sessions.length ? st.sessions.map(sessionCard) : [empty('No invitations yet.')]));
  if (N.sel) drawDetail();
}
async function showLinkSheet(id) {
  try {
    const r = await api('GET', `/api/consent/link?id=${id}`);
    const b = h('div', {});
    showInvite(b, { inviteUrl: r.inviteUrl, reach: r.reach || { kind: 'public-https', note: '' } });
    openSheet('Invitation link', b);
  } catch (e) { toast(e.message, 'bad'); }
}
function sessionCard(s) {
  const [sl, sk] = SESS[s.status] || [s.status, ''];
  const [fl, fk] = FRESH[s.freshness] || ['', ''];
  return h('div', { class: `sess${N.sel === s.id ? ' sel' : ''}` },
    h('div', { class: 'chips' }, badge(sl, sk), s.status === 'active' ? badge(fl, fk) : null, h('span', { class: 'muted', text: `${s.label}: ${clip(s.purpose, 70)}` })),
    h('div', { class: 'note', text: s.status === 'pending' ? `Invitation valid until ${fmtTime(s.inviteExpiresAt)}.` : s.status === 'active' ? `Approved ${fmtTime(s.approvedAt)}, ends ${fmtTime(s.endsAt)}. Last update: ${ago(s.secondsSinceUpdate)}${s.lastAccuracy !== null ? ` (accuracy ± ${s.lastAccuracy} m)` : ''}.` : `${s.updates} update(s)${s.endedAt ? `, ended ${fmtTime(s.endedAt)}` : ''}.${s.pointsKept ? '' : ' Location points deleted.'}` }),
    h('div', { class: 'chips' },
      s.pointsKept || s.status === 'active' ? h('button', { class: 'btn sm', text: 'View on map', on: { click: () => { N.sel = s.id; N.widget = null; refreshConsent(); } } }) : null,
      s.status === 'pending' ? h('button', { class: 'btn sm', text: 'Show link', on: { click: () => showLinkSheet(s.id) } }) : null,
      ['pending', 'active'].includes(s.status) ? h('button', { class: 'btn sm danger', text: s.status === 'active' ? 'Stop sharing now' : 'Revoke', on: { click: async () => { try { await api('POST', '/api/consent/revoke', { id: s.id }); toast('Ended.', 'ok'); refreshConsent(); } catch (e) { toast(e.message, 'bad'); } } } }) : null,
      h('button', { class: 'btn sm', text: 'Delete data', on: { click: async () => { if (!confirm('Delete this session and any location points it holds?')) return; try { await api('POST', '/api/consent/delete', { id: s.id }); if (N.sel === s.id) { N.sel = null; N.ui.detail.replaceChildren(); } refreshConsent(); } catch (e) { toast(e.message, 'bad'); } } } })));
}
async function drawDetail() {
  let d;
  try { d = await api('GET', `/api/consent/session?id=${N.sel}&points=200`); } catch { N.sel = null; N.ui.detail.replaceChildren(); return; }
  const last = d.points[d.points.length - 1];
  const pts = d.points.map((p, i) => ({ lat: p.lat, lon: p.lon, accuracy: p.accuracy, label: i === d.points.length - 1 ? `${new Date(p.at).toISOString().slice(11, 19)} UTC` : '' }));
  if (!N.widget) { N.widget = mapWidget({ points: pts, tiles: Boolean(S.data.session.tiles) }); N.ui.detail.replaceChildren(h('h4', { class: 'muted', text: 'Shared location' }), N.widget.el, h('div', { id: 'consent-facts' })); } else N.widget.update(pts);
  const [fl, fk] = FRESH[d.freshness] || ['', ''];
  const facts = N.ui.detail.querySelector('#consent-facts');
  if (facts) facts.replaceChildren(kv([['Status', badge((SESS[d.status] || [d.status])[0], (SESS[d.status] || ['', ''])[1])], ['Freshness', d.status === 'active' ? badge(fl, fk) : 'not active'], ['Last update', last ? `${fmtTime(last.at)} (${ago(d.secondsSinceUpdate)})` : 'none yet'], ['Accuracy', last && last.accuracy !== null ? `± ${last.accuracy} m` : 'not reported'], ['Position', last ? `${last.lat.toFixed(5)}, ${last.lon.toFixed(5)}` : null], ['Updates received', String(d.updates)]]), d.freshness === 'stale' ? h('div', { class: 'warn-box', text: 'No update for over 90 seconds. The shown position may be out of date: the person may have closed the page or lost signal.' }) : null, !d.points.length ? empty(d.status === 'active' ? 'Waiting for the first location update.' : 'No location points are held for this session.') : null);
}

// ------------------------------------------------------------------ settings (keys are write-only)
function settingsPanel() {
  const cfg = N.cfg;
  const pub = h('input', { class: 'input', placeholder: 'https://your-tunnel.example', value: '' });
  const region = h('input', { class: 'input', maxlength: 2, placeholder: 'e.g. BD', value: cfg.defaultRegion });
  const keys = {};
  const keyInputs = ['veriphone', 'abstract', 'twilio', 'ftc'].map((id) => { keys[id] = h('input', { class: 'input', type: 'password', autocomplete: 'off', placeholder: id === 'twilio' ? 'AccountSID:AuthToken' : 'leave blank to keep' }); return h('label', { class: 'f' }, `${({ veriphone: 'Veriphone', abstract: 'AbstractAPI', twilio: 'Twilio Lookup', ftc: 'FTC (api.data.gov)' })[id]} key ${cfg.providers.find((p) => p.id === id).hasKey || (id === 'ftc') ? '(a key is set)' : '(not set)'}`, keys[id]); });
  const save = async () => {
    const body = { defaultRegion: region.value };
    if (pub.value.trim()) body.publicBaseUrl = pub.value.trim();
    body.apiKeys = {}; for (const id of Object.keys(keys)) if (keys[id].value.trim()) body.apiKeys[id] = keys[id].value.trim();
    try { await api('POST', '/api/number/settings', body); toast('Saved.', 'ok'); await load(); } catch (e) { toast(e.message, 'bad'); }
  };
  return h('details', { class: 'panel' }, h('summary', { text: 'Number Intelligence settings' }), h('div', { class: 'body' },
    h('label', { class: 'f' }, 'Default country for numbers typed without +', region),
    h('label', { class: 'f' }, 'Public https address of the consent page (from your tunnel)', pub),
    h('p', { class: 'note', text: 'API keys are optional and write-only: they are never shown again or sent back to this page.' }), keyInputs,
    h('div', { class: 'chips' }, ...cfg.providers.map((p) => h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: p.enabled, on: { change: async (e) => { try { await api('POST', '/api/number/settings', { providers: { [p.id]: e.target.checked } }); } catch (er) { toast(er.message, 'bad'); } } } }), h('span', { text: p.label })))),
    h('button', { class: 'btn primary', text: 'Save', on: { click: save } })));
}
