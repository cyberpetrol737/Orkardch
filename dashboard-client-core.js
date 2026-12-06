// Dashboard core: DOM helpers, API access, live sync with the terminal, and the tab shell.
// No inline scripts or styles and no external loads: this page makes requests only to its own server.
export const S = { token: null, data: null, tab: 'overview', conn: 'connecting', stale: false };
export const TABS = [['overview', 'Overview'], ['workspace', 'Workspace'], ['sources', 'Sources'], ['evidence', 'Evidence'], ['entities', 'Entities'], ['graph', 'Graph'], ['map', 'Map'], ['timeline', 'Timeline'], ['search', 'Search'], ['numbers', 'Numbers'], ['reports', 'Reports'], ['settings', 'Settings']];
const MODULES = {
  overview: ['/js/views.js', 'renderOverview'], workspace: ['/js/views.js', 'renderWorkspace'], sources: ['/js/views.js', 'renderSources'], evidence: ['/js/views.js', 'renderEvidence'],
  entities: ['/js/views.js', 'renderEntities'], reports: ['/js/views.js', 'renderReports'], settings: ['/js/views.js', 'renderSettings'],
  search: ['/js/search.js', 'renderSearch'], numbers: ['/js/numbers.js', 'renderNumbers'], graph: ['/js/graph.js', 'renderGraph'], map: ['/js/map.js', 'renderMap'], timeline: ['/js/timeline.js', 'renderTimeline'],
};

const append = (el, kids) => { for (const k of kids.flat(Infinity)) { if (k == null || k === false) continue; el.append(k.nodeType ? k : document.createTextNode(String(k))); } };
export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'on') for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
    else if (k === 'style') for (const [sk, sv] of Object.entries(v)) el.style.setProperty(sk, sv);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  append(el, kids);
  return el;
}
export function svg(tag, attrs, ...kids) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v != null && v !== false) el.setAttribute(k, v);
  append(el, kids);
  return el;
}
export const $ = (s, r = document) => r.querySelector(s);

// ---- formatting
export const pad = (n) => String(n).padStart(2, '0');
export const fmtTime = (iso) => { if (!iso) return 'unknown'; const d = new Date(iso); return Number.isNaN(d.getTime()) ? String(iso) : `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`; };
export const fmtDay = (iso) => (iso ? String(iso).slice(0, 10) : 'unknown');
export const hostOf = (u) => { try { return new URL(u).hostname; } catch { return ''; } };
export const LEVELS = { confirmed_direct: ['Observed', 'ok'], multi_independent: ['Multi-source', 'info'], plausible: ['Unverified', 'warn'], conflicting: ['Conflict', 'bad'], unknown: ['Unknown', 'dim'] };
export const badge = (text, kind) => h('span', { class: `badge ${kind || ''}`, text });
export const levelBadge = (a) => { const [t, k] = LEVELS[(a && a.level) || 'unknown'] || LEVELS.unknown; return h('span', { class: `badge ${k}`, title: a ? a.label : '', text: t }); };
export const BASIS = { observed: ['Observed in source', 'ok'], declared: ['Declared by source', 'info'], structural: ['Derived from records', 'info'], exact: ['Exact match', 'ok'], inferred: ['Inferred (hint only)', 'warn'] };
export const empty = (text, ...more) => h('div', { class: 'empty' }, text, ...more);
export const ext = (url, label, props) => h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', ...props }, label || url);

export function bars(items, { kind, max } = {}) {
  if (!items || !items.length) return empty('Nothing collected yet.');
  const top = max || Math.max(...items.map((i) => i.count), 1);
  return h('div', { class: 'body' }, items.map((i) => h('div', { class: 'bar-row' }, h('span', { class: 'l', title: i.label, text: (i.display || i.label) }), h('div', { class: `bar ${i.kind || kind || ''}` }, h('i', { style: { '--w': `${Math.max(2, Math.round((i.count / top) * 100))}%` } })), h('span', { class: 'mono', text: i.count }))));
}
export const panel = (title, body, right) => h('section', { class: 'panel' }, h('h3', {}, h('span', { text: title }), right || null), body);
export const kv = (pairs) => h('dl', { class: 'kv' }, pairs.filter(([, v]) => v != null && v !== '').map(([k, v]) => [h('dt', { text: k }), h('dd', {}, v)]));

// ---- toast + bottom sheet
export function toast(msg, kind) {
  const box = $('#toast');
  const el = h('div', { class: kind || '', text: msg });
  box.append(el);
  setTimeout(() => el.remove(), kind === 'bad' ? 6000 : 3200);
}
export function openSheet(title, body, actions) {
  const sheet = $('#sheet');
  sheet.replaceChildren(h('div', { class: 'sheet-h' }, h('h2', { text: title }), actions || null, h('button', { class: 'btn sm', on: { click: closeSheet }, text: 'Close' })), h('div', { class: 'sheet-b' }, body));
  sheet.hidden = false;
  sheet.scrollTop = 0;
}
export function closeSheet() { $('#sheet').hidden = true; $('#sheet').replaceChildren(); }
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });

// ---- API
export class ApiErr extends Error { constructor(message, status, info) { super(message); this.status = status; this.info = info || null; } }
export async function api(method, path, body) {
  let res;
  try {
    res = await fetch(path, { method, headers: { 'x-orkardch-key': S.token || '', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  } catch { setConn('offline'); throw new ApiErr('The dashboard server is not reachable. Is Orkardch still running in the terminal?', 0); }
  let data = null;
  try { data = await res.json(); } catch { /* not JSON */ }
  if (!res.ok) {
    if (res.status === 401) showLocked();
    throw new ApiErr((data && data.error && data.error.message) || `Request failed (${res.status}).`, res.status, data && data.error);
  }
  if (S.conn === 'offline') setConn('live');
  return data;
}
export const withKey = (path) => `${path}${path.includes('?') ? '&' : '?'}k=${encodeURIComponent(S.token || '')}`;
export async function act(fn, okMsg) {
  try { const r = await fn(); if (okMsg) toast(okMsg, 'ok'); await load(); return r; } catch (e) { toast(e.message, 'bad'); return null; }
}

function showLocked() {
  $('#view').replaceChildren(h('div', { class: 'locked' }, h('b', { text: 'This dashboard is locked. ' }), 'Open the full link that Orkardch printed in the terminal. It ends with a private key (the part after #k=) and only works on this device while Orkardch is running.'));
}

// ---- shell
const setConn = (c) => { S.conn = c; drawHeader(); };
export const go = (tab) => { location.hash = `#/${tab}`; };
function drawHeader() {
  const d = S.data;
  $('#top').replaceChildren(
    h('div', { class: 'brand' }, 'ORKARDCH', h('span', { class: 'sub', text: 'PUBLIC-SOURCE WORKSTATION' })),
    h('button', { class: 'inv', title: 'Open the Workspace', on: { click: () => go('workspace') }, text: d && d.active ? d.active.title : 'No investigation open' }),
    h('div', { class: 'pills' }, h('span', { class: `pill ${S.conn === 'live' ? 'ok' : 'warn'}`, text: S.conn === 'live' ? 'LIVE' : S.conn.toUpperCase() }), d && d.session.offline ? h('span', { class: 'pill warn', text: 'OFFLINE' }) : null),
  );
  const b = $('#banner');
  b.hidden = !(d && d.session.offline);
  b.textContent = 'Offline mode is ON: searching and opening pages are disabled. Everything already saved stays available.';
  $('#tabs').replaceChildren(...TABS.map(([id, label]) => h('button', { 'aria-current': S.tab === id ? 'page' : null, on: { click: () => go(id) }, text: label })));
  const cur = $('#tabs [aria-current]');
  if (cur && cur.scrollIntoView) cur.scrollIntoView({ inline: 'center', block: 'nearest' });
}
const typing = () => { const a = document.activeElement; return a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && $('#view').contains(a); };
export async function render() {
  drawHeader();
  const view = $('#view');
  if (!S.data) return;
  const [file, fn] = MODULES[S.tab] || MODULES.overview;
  try {
    const mod = await import(file);
    const next = h('div', {});
    await mod[fn](next, S);
    view.replaceChildren(next);
  } catch (e) { view.replaceChildren(h('div', { class: 'warn-box', text: `This section could not be drawn: ${e.message}` })); }
}
let timer = null;
export function scheduleLoad() { clearTimeout(timer); timer = setTimeout(() => (typing() ? (S.stale = true) : load()), 250); }
document.addEventListener('focusout', () => { if (S.stale) { S.stale = false; setTimeout(() => { if (!typing()) load(); }, 150); } });
export async function load() {
  try { S.data = await api('GET', '/api/state'); setConn('live'); } catch (e) { if (e.status !== 401) toast(e.message, 'bad'); return; }
  await render();
}
function startEvents() {
  const es = new EventSource(`/api/events?k=${encodeURIComponent(S.token)}`);
  es.addEventListener('hello', () => { setConn('live'); });
  es.addEventListener('change', scheduleLoad);
  es.addEventListener('search', scheduleLoad);
  es.addEventListener('consent', () => document.dispatchEvent(new CustomEvent('orkardch-consent')));
  es.onerror = () => setConn('reconnecting');
}
function route() { const m = /^#\/(\w+)/.exec(location.hash); S.tab = m && MODULES[m[1]] ? m[1] : S.tab; closeSheet(); render(); }

(async function boot() {
  const m = /[#&]k=([\w-]+)/.exec(location.hash);
  if (m) { S.token = m[1]; try { sessionStorage.setItem('orkardch-key', S.token); } catch { /* private mode */ } } else { try { S.token = sessionStorage.getItem('orkardch-key'); } catch { /* ignore */ } }
  if (!S.token) { showLocked(); return; }
  history.replaceState(null, '', `${location.pathname}#/${S.tab}`);
  window.addEventListener('hashchange', route);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) scheduleLoad(); });
  drawHeader();
  await load();
  const first = (S.data && S.data.search && S.data.search.records.length) ? 'search' : 'overview';
  S.tab = first;
  history.replaceState(null, '', `${location.pathname}#/${first}`);
  await render();
  startEvents();
})();
