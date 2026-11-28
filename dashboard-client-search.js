import { h, S, api, act, go, toast, openSheet, fmtTime, fmtDay, hostOf, ext, badge, empty, panel, kv, load } from '/js/core.js';
import { highlight, archivePanel } from '/js/views.js';

// Form and filter state survives live refreshes (the page redraws when the terminal changes something).
const Q = { query: '', sources: null, dateFrom: '', dateTo: '', include: '', exclude: '', fresh: false, f: { text: '', provider: '', status: '', minRel: '', noDate: false }, sort: 'relevance', sel: new Set(), busy: false };
const clip = (s, n = 140) => (String(s).length > n ? `${String(s).slice(0, n - 1)}…` : String(s));
const REL = { high: 'ok', medium: 'warn', low: 'dim' };
const dateOf = (r) => (r.dates.published || r.dates.providerSeen || r.dates.lastModified || {}).value || null;
const dateLabel = (r) => (r.dates.published ? `published ${fmtDay(r.dates.published.value)} (claimed)` : r.dates.providerSeen ? `first seen ${fmtDay(r.dates.providerSeen.value)}` : r.dates.lastModified ? `edited ${fmtDay(r.dates.lastModified.value)}` : 'no date');
const savedUrls = () => new Set(((S.data.views && S.data.views.sources) || []).map((s) => s.url));
const qterms = () => (Q.query || (S.data.search && S.data.search.query) || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((t) => t.length >= 3);

async function runSearch() {
  if (!Q.query.trim() || Q.busy) return;
  Q.busy = true;
  Q.sel.clear();
  await load();
  try {
    const sources = (Q.sources || S.data.session.providers.filter((p) => p.enabled).map((p) => p.id));
    const r = await api('POST', '/api/search', { query: Q.query, providers: sources, dateFrom: Q.dateFrom, dateTo: Q.dateTo, includeDomains: Q.include, excludeDomains: Q.exclude, fresh: Q.fresh });
    S.data.search = r.search;
    const bad = r.search.providers.filter((p) => p.status === 'error');
    if (bad.length) toast(`${bad.length} source(s) could not answer. See the source status below.`, 'bad');
  } catch (e) { toast(e.message, 'bad'); }
  Q.busy = false;
  await load();
}

function showResult(id, fresh) {
  const r = (S.data.search ? S.data.search.records : []).find((x) => x.id === id);
  if (!r) return;
  const ts = qterms();
  const text = fresh && fresh.text;
  const body = h('div', {},
    h('div', { class: 'chips' }, badge(r.status === 'fetched' ? 'page opened' : r.status === 'blocked-by-robots' ? 'blocked by robots.txt' : r.status === 'fetch-failed' ? 'could not open' : 'listed only', r.status === 'fetched' ? 'ok' : r.status === 'listed' ? 'warn' : 'bad'), ...r.foundBy.map((f) => badge(f.provider, 'acc')), savedUrls().has(r.url) ? badge('saved', 'ok') : null),
    kv([['Address', ext(r.url)], ['Website', r.host], ['Publisher', r.pagePublisher || r.publisher], ['Published', r.dates.published ? `${fmtDay(r.dates.published.value)} (${r.dates.published.basis}; the page says this itself)` : null], ['First seen', r.dates.providerSeen ? `${fmtDay(r.dates.providerSeen.value)} (${r.dates.providerSeen.basis})` : null], ['Last edited', r.dates.lastModified ? fmtDay(r.dates.lastModified.value) : null], [r.status === 'listed' ? 'Listed' : 'Retrieved', r.status === 'listed' ? `${fmtTime(r.dates.retrieved)} (when a search source listed it; the page itself has not been fetched)` : `${fmtTime(r.dates.retrieved)} (when Orkardch got it)`], ['Relevance', `${r.relevance.label}: ${r.relevance.basis}`], ['Status', r.statusDetail], ['robots.txt', r.robots ? `${r.robots.allowed ? 'allowed' : 'NOT allowed'} - ${r.robots.note || ''}` : null]]),
    r.summary ? h('div', {}, h('h4', { text: `Summary (${r.summary.method})` }), h('p', {}, highlight(r.summary.text, ts))) : null,
    r.geo ? h('div', {}, h('h4', { text: 'Location' }), h('p', { class: 'note', text: `${r.geo.lat.toFixed(4)}, ${r.geo.lon.toFixed(4)} - ${r.geo.basis}. Saved as a sourced location on the Map.` })) : null,
    h('div', { class: 'toolbar' }, ext(r.url, 'Open original source (new tab)', { class: 'btn primary' }),
      r.status === 'fetched' ? null : h('button', { class: 'btn', text: 'Open page and extract text', on: { click: async (e) => { e.target.disabled = true; e.target.textContent = 'Fetching...'; try { const o = await api('POST', '/api/result/open', { id: r.id }); await load(); showResult(r.id, o); } catch (er) { toast(er.message, 'bad'); e.target.disabled = false; e.target.textContent = 'Open page and extract text'; } } } }),
      h('button', { class: 'btn', text: 'Save to investigation', on: { click: () => act(() => api('POST', '/api/save', { ids: [r.id] }), 'Saved to the investigation.') } })),
    (text || r.hasText) ? h('div', {}, h('h4', { text: 'Evidence: extracted text (matching words highlighted)' }),
      r.excerpts.length ? r.excerpts.map((x) => h('p', { class: 'note' }, `${x.location}: "`, highlight(x.text, ts), '"')) : null,
      h('div', { class: 'textbox' }, text ? highlight(text, ts) : 'Loading...'),
      h('p', { class: 'note', text: `Retrieved ${fmtTime(r.dates.retrieved)}. The text is what the page said then; it is kept only if you save the result. ${r.textChars} characters.` })) : null,
    r.links && r.links.length ? h('div', {}, h('h4', { text: 'Websites this page links to (observed in its HTML)' }), h('div', { class: 'chips' }, r.links.slice(0, 15).map((l) => badge(`${l.host} x${l.count}`)))) : null,
    r.documents && r.documents.length ? h('div', {}, h('h4', { text: 'Documents it links to' }), r.documents.map((d) => h('div', {}, ext(d, clip(d, 80))))) : null,
    r.uncertainty.length ? h('div', {}, h('h4', { text: 'Be careful about' }), h('ul', { class: 'note' }, r.uncertainty.map((u) => h('li', { text: u })))) : null,
    h('h4', { text: 'Internet Archive' }), archivePanel(r.url));
  openSheet(clip(r.title, 90), body);
  if (r.hasText && !text) api('GET', `/api/result?id=${r.id}`).then((d) => { if (d.text) showResult(r.id, { text: d.text }); }).catch(() => {});
}

function filtered(records) {
  const f = Q.f;
  const out = records.filter((r) => (!f.provider || r.foundBy.some((x) => x.provider === f.provider)) && (!f.status || r.status === f.status)
    && (!f.minRel || ({ high: 3, medium: 2, low: 1 }[r.relevance.label] >= Number(f.minRel))) && (!f.noDate || dateOf(r))
    && (!f.text || `${r.title} ${r.url} ${r.summary ? r.summary.text : ''}`.toLowerCase().includes(f.text.toLowerCase())));
  if (Q.sort === 'date') out.sort((a, b) => String(dateOf(b) || '').localeCompare(String(dateOf(a) || '')));
  else if (Q.sort === 'website') out.sort((a, b) => String(a.host).localeCompare(String(b.host)));
  else out.sort((a, b) => b.relevance.score - a.relevance.score);
  return out;
}

export function renderSearch(root) {
  const d = S.data;
  const pre = sessionStorage.getItem('orkardch-prefill');
  if (pre) { Q.query = pre; sessionStorage.removeItem('orkardch-prefill'); }
  if (!Q.query && d.search) Q.query = d.search.query;
  const enabled = d.session.providers.filter((p) => p.enabled && (!p.needsKey || p.hasKey));
  if (!Q.sources) Q.sources = enabled.map((p) => p.id);
  const input = (key, ph, type) => h('input', { class: 'input', placeholder: ph, type: type || 'text', value: Q[key], on: { input: (e) => { Q[key] = e.target.value; } } });
  const q = h('input', { class: 'input', type: 'search', placeholder: 'What do you want to research? (a company, a website, a public event...)', value: Q.query, 'aria-label': 'Search query', on: { input: (e) => { Q.query = e.target.value; }, keydown: (e) => { if (e.key === 'Enter') runSearch(); } } });
  const go_ = h('button', { class: 'btn primary', text: Q.busy ? 'Searching...' : 'Search', disabled: Q.busy || d.session.offline, on: { click: runSearch } });
  const hist = [...new Map([...d.history.map((x) => [x.query, x.ranAt]), ...d.searches.map((x) => [x.query, x.ranAt])]).keys()].slice(0, 8);
  const s = d.search;
  const providersRow = s ? h('div', { class: 'body' }, s.providers.map((p) => h('div', { class: 'note', title: p.error && p.error.hint ? p.error.hint : '' }, badge(p.status, p.status === 'ok' ? 'ok' : p.status === 'error' ? 'bad' : ''), ` ${p.label}: ${p.status === 'ok' ? `${p.count} result(s)${p.fromCache ? ' (cached)' : ''}` : p.status === 'error' ? `${p.error && p.error.message}${p.error && p.error.hint ? ` ${p.error.hint}` : ''}` : p.status === 'skipped' ? p.reason : 'turned off'}`)), s.dropped && (s.dropped.domain || s.dropped.date) ? h('div', { class: 'note', text: `Filters removed ${s.dropped.domain} result(s) by website and ${s.dropped.date} by date.` }) : null) : null;
  const list = h('div', {});
  const drawList = () => {
    const recs = s ? filtered(s.records) : [];
    const saved = savedUrls();
    list.replaceChildren(...(recs.length ? recs.map((r) => h('div', { class: 'res' },
      h('input', { type: 'checkbox', checked: Q.sel.has(r.id), 'aria-label': 'Select result', on: { change: (e) => { if (e.target.checked) Q.sel.add(r.id); else Q.sel.delete(r.id); } } }),
      h('div', {}, h('button', { class: 'linkbtn', text: clip(r.title, 130), on: { click: () => showResult(r.id) } }),
        h('div', { class: 'm muted', text: `${r.host || ''} - ${dateLabel(r)} - ${r.status === 'listed' ? 'listed' : 'retrieved'} ${fmtTime(r.dates.retrieved)}` }),
        r.summary ? h('div', { class: 'sum', text: r.summary.text }) : null,
        h('div', { class: 'chips', style: { 'margin-top': '5px', 'align-items': 'center' } },
          h('span', { class: 'rel', title: r.relevance.basis }, 'relevance', h('div', { class: `bar ${REL[r.relevance.label]}` }, h('i', { style: { '--w': `${Math.max(6, Math.round(r.relevance.score * 100))}%` } })), r.relevance.label),
          badge(r.status === 'fetched' ? 'opened' : r.status === 'blocked-by-robots' ? 'robots.txt' : r.status === 'fetch-failed' ? 'failed' : 'listed', r.status === 'fetched' ? 'ok' : r.status === 'listed' ? '' : 'bad'),
          ...r.foundBy.map((f) => badge(f.provider, 'acc')), saved.has(r.url) ? badge('saved', 'ok') : null, r.geo ? badge('location', 'info') : null,
          ext(r.url, 'Open original', { class: 'btn sm' }))))) : [empty(s ? (s.records.length ? 'No result matches the result filters.' : 'No results. The sources answered with nothing for these words and filters.') : 'No search yet. Type a query above, or search in the terminal and the results appear here.')]));
  };
  const filt = (key, el, evt) => { el.addEventListener(evt || 'input', (e) => { Q.f[key] = e.target.type === 'checkbox' ? e.target.checked : e.target.value; drawList(); }); return el; };
  const provSel = h('select', { class: 'select' }, h('option', { value: '', text: 'Any source' }), ...d.session.providers.map((p) => h('option', { value: p.id, selected: Q.f.provider === p.id, text: p.label })));
  const stSel = h('select', { class: 'select' }, h('option', { value: '', text: 'Any status' }), ...['listed', 'fetched', 'fetch-failed', 'blocked-by-robots'].map((x) => h('option', { value: x, selected: Q.f.status === x, text: x })));
  const relSel = h('select', { class: 'select' }, h('option', { value: '', text: 'Any relevance' }), h('option', { value: '3', selected: Q.f.minRel === '3', text: 'High only' }), h('option', { value: '2', selected: Q.f.minRel === '2', text: 'Medium or high' }));
  const sortSel = h('select', { class: 'select', on: { change: (e) => { Q.sort = e.target.value; drawList(); } } }, ['relevance', 'date', 'website'].map((x) => h('option', { value: x, selected: Q.sort === x, text: `Sort: ${x}` })));
  const txt = h('input', { class: 'input', placeholder: 'Filter results', value: Q.f.text });
  const noDate = h('input', { type: 'checkbox', checked: Q.f.noDate });
  filt('text', txt); filt('provider', provSel, 'change'); filt('status', stSel, 'change'); filt('minRel', relSel, 'change'); filt('noDate', noDate, 'change');
  drawList();
  root.append(h('div', { class: 'grid' },
    panel('Public web search', h('div', { class: 'body' },
      h('div', { class: 'toolbar', style: { padding: '0 0 8px', border: '0' } }, q, go_),
      d.session.offline ? h('div', { class: 'warn-box', text: 'Offline mode is ON. Searching is disabled, but saved results below stay available.' }) : null,
      h('details', {}, h('summary', { class: 'muted', text: 'Sources and filters' }),
        h('div', { style: { 'margin-top': '8px' } }, h('div', { class: 'chips' }, d.session.providers.map((p) => h('button', { class: 'chip', 'aria-pressed': Q.sources.includes(p.id), disabled: !p.enabled || (p.needsKey && !p.hasKey), title: !p.enabled ? 'Turned off in Settings' : p.needsKey && !p.hasKey ? 'Needs a key (terminal Settings)' : '', text: p.label, on: { click: (e) => { Q.sources = Q.sources.includes(p.id) ? Q.sources.filter((x) => x !== p.id) : [...Q.sources, p.id]; e.target.setAttribute('aria-pressed', Q.sources.includes(p.id)); } } }))),
          h('div', { class: 'grid cols2', style: { 'margin-top': '8px' } }, h('label', { class: 'f' }, 'From date', input('dateFrom', '', 'date')), h('label', { class: 'f' }, 'To date', input('dateTo', '', 'date')), h('label', { class: 'f' }, 'Only these websites', input('include', 'example.com, other.org')), h('label', { class: 'f' }, 'Leave out websites', input('exclude', 'spam.example'))),
          h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: Q.fresh, on: { change: (e) => { Q.fresh = e.target.checked; } } }), h('span', { text: 'Ignore remembered answers (fetch fresh results)' })),
          h('p', { class: 'note', text: 'Date and website filters are applied to what comes back; sources that support them are also asked to filter. Results without a known date are kept.' }))),
      hist.length ? h('div', { class: 'chips', style: { 'margin-top': '8px' } }, h('span', { class: 'muted', text: 'History:' }), hist.map((x) => h('button', { class: 'chip', text: clip(x, 30), on: { click: () => { Q.query = x; q.value = x; runSearch(); } } }))) : null)),
    s ? panel(`Where results came from${s.ranAt ? ` (${fmtTime(s.ranAt)})` : ''}`, providersRow) : null,
    h('section', { class: 'panel' }, h('h3', {}, h('span', { text: `Results${s ? ` (${s.records.length})` : ''}` }), h('span', { class: 'muted', text: s ? `"${clip(s.query, 40)}"` : '' })),
      h('div', { class: 'toolbar' }, txt, sortSel),
      h('details', { class: 'body', style: { 'border-bottom': '1px solid var(--line)' } }, h('summary', { class: 'muted', text: 'More result filters' }), h('div', { class: 'toolbar', style: { padding: '8px 0 0', border: '0' } }, provSel, stSel, relSel, h('label', { class: 'chk', style: { margin: 0 } }, noDate, h('span', { text: 'Hide undated' })))),
      list,
      s && s.records.length ? h('div', { class: 'toolbar', style: { 'border-top': '1px solid var(--line)', 'border-bottom': '0' } },
        h('button', { class: 'btn sm', text: 'Select all', on: { click: () => { filtered(s.records).forEach((r) => Q.sel.add(r.id)); drawList(); } } }),
        h('button', { class: 'btn sm primary', text: 'Save selected to investigation', on: { click: () => (Q.sel.size ? act(() => api('POST', '/api/save', { ids: [...Q.sel] }), 'Saved to the investigation.') : toast('Tick the results you want to save first.', 'bad')) } }),
        h('button', { class: 'btn sm', text: 'Open Sources', on: { click: () => go('sources') } })) : null),
    h('p', { class: 'note', text: 'Search results are pointers, not verified facts. Relevance is a keyword-overlap hint, not a measure of truth. Pages are fetched only where robots.txt allows.' })));
}
