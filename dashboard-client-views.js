import { h, S, api, act, go, toast, openSheet, fmtTime, fmtDay, hostOf, ext, badge, levelBadge, LEVELS, BASIS, empty, bars, panel, kv, withKey } from '/js/core.js';

const D = () => S.data;
const views = () => D().views;
const terms = () => ((D().search && D().search.query) || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((t) => t.length >= 3);
const clip = (s, n = 120) => (String(s).length > n ? `${String(s).slice(0, n - 1)}…` : String(s));

export function highlight(text, ts) {
  const frag = document.createDocumentFragment();
  if (!ts.length) { frag.append(text); return frag; }
  const re = new RegExp(`(${ts.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
  let last = 0;
  for (const m of text.matchAll(re)) { frag.append(text.slice(last, m.index)); frag.append(h('mark', { text: m[0] })); last = m.index + m[0].length; }
  frag.append(text.slice(last));
  return frag;
}
const row = ({ title, meta, right, click, lead }) => h('div', { class: `row${click ? ' click' : ''}`, on: click ? { click } : {} }, lead || null, h('div', { class: 'main' }, h('span', { class: 't', text: title }), meta ? h('span', { class: 'm', text: meta }) : null), right || null);
const needInv = (body) => (D().active ? body : empty('No investigation is open. Create or open one in the Workspace tab.', h('div', { style: { 'margin-top': '10px' } }, h('button', { class: 'btn primary', on: { click: () => go('workspace') }, text: 'Open Workspace' }))));

// ------------------------------------------------------------------ shared detail sheets
export function archivePanel(url) {
  const box = h('div', {});
  const run = async () => {
    box.replaceChildren(h('p', { class: 'note', text: 'Asking the Internet Archive...' }));
    try {
      const r = await api('POST', '/api/archive', { url });
      box.replaceChildren(
        h('div', { class: 'arch-box', text: 'ARCHIVED COPIES show what the page looked like when the Internet Archive saved it. They are not the current page and may differ from it.' }),
        r.snapshots.length ? h('div', { class: 'panel' }, r.snapshots.slice().reverse().map((s) => h('div', { class: 'row' }, badge('ARCHIVED', 'info'), h('div', { class: 'main' }, h('span', { class: 't mono', text: fmtTime(s.timestamp) }), h('span', { class: 'm', text: `HTTP ${s.statusCode} - ${s.mimeType}` })), ext(s.archiveUrl, 'Open archived copy')))) : empty(r.note),
        h('div', { class: 'row' }, badge('CURRENT', 'ok'), h('div', { class: 'main' }, h('span', { class: 't', text: 'Live page (today)' }), h('span', { class: 'm', text: 'What the website serves now.' })), ext(r.liveUrl, 'Open current page')),
        r.snapshots.length ? h('button', { class: 'btn', text: 'Save these captures to the investigation', on: { click: () => act(() => api('POST', '/api/archive/save', { url, snapshots: r.snapshots }), 'Captures saved.') } }) : null,
        h('p', { class: 'note', text: `${r.source}. Retrieved ${fmtTime(r.retrievedAt)}. ${r.note}` }));
    } catch (e) { box.replaceChildren(h('div', { class: 'warn-box', text: `${e.message}${e.info && e.info.hint ? ` ${e.info.hint}` : ''}` }), h('button', { class: 'btn', text: 'Try again', on: { click: run } })); }
  };
  return h('div', {}, h('button', { class: 'btn', text: 'Look up Internet Archive copies', on: { click: run } }), box);
}

function tagsEditor(f) {
  const input = h('input', { class: 'input', value: (f.tags || []).join(', '), placeholder: 'tag, another tag', 'aria-label': 'Tags' });
  return h('div', { class: 'toolbar' }, input, h('button', { class: 'btn sm', text: 'Save tags', on: { click: () => act(() => api('POST', '/api/tags', { findingId: f.id, tags: input.value }), 'Tags saved.') } }));
}

export function showFinding(id) {
  const f = D().findings.find((x) => x.id === id);
  if (!f) { toast('That item is no longer in this investigation.', 'bad'); return; }
  const s = f.source;
  const verSel = h('select', { class: 'select', 'aria-label': 'Verification' }, ['unverified', 'verified-by-user', 'disputed'].map((v) => h('option', { value: v, selected: f.verification === v, text: v })));
  const verNote = h('input', { class: 'input', placeholder: 'How did you check? (required for "verified")' });
  const indSel = h('select', { class: 'select', 'aria-label': 'Independence' }, ['unknown', 'independent', 'derived'].map((v) => h('option', { value: v, selected: f.independence.status === v, text: v })));
  const noteIn = h('textarea', { class: 'input', placeholder: 'Add a note (your notes never change the evidence)' });
  const others = D().findings.filter((x) => x.id !== f.id && !x.sensitive).slice(0, 80);
  const linkSel = h('select', { class: 'select' }, others.map((x) => h('option', { value: x.id, text: clip(`${x.type}: ${x.value}`, 60) })));
  const linkKind = h('select', { class: 'select' }, h('option', { value: 'supporting', text: 'supports this' }), h('option', { value: 'contradicting', text: 'contradicts this' }));
  const body = h('div', {},
    h('div', { class: 'chips' }, levelBadge(f.assessment), badge(f.statementType === 'claim' ? 'claim by a source' : f.statementType, f.statementType === 'observation' ? 'ok' : 'warn'), f.sensitive ? badge('sensitive: withheld', 'bad') : null, ...(f.tags || []).map((t) => badge(t, 'acc'))),
    h('h4', { text: 'Value' }), h('div', { class: 'mono', text: f.value }),
    f.subject ? kv([['About', f.subject], ['Property', f.attribute]]) : null,
    h('h4', { text: 'Where it came from (provenance)' }),
    kv([['Module', `${s.module || '?'}${s.provider ? ` via ${s.provider}` : ''}`], ['Address', s.url ? ext(s.url) : null], ['Publisher', s.publisher], ['File', s.file ? `${s.file.name || '?'} - SHA-256 ${s.file.sha256 || '?'}` : null], ['Note', s.description], ['Import', s.importNote], ['Retrieved', s.retrievedAt ? fmtTime(s.retrievedAt) : null], ['First seen', fmtTime(f.firstObserved)], ['Last seen', fmtTime(f.lastObserved)]]),
    h('h4', { text: 'Confidence' }),
    h('ul', { class: 'note' }, f.assessment.reasons.map((r) => h('li', { text: r }))),
    s.url ? h('p', {}, ext(s.url, 'Open original source (new tab)', { class: 'btn primary' })) : null,
    f.hasText ? h('p', {}, h('button', { class: 'btn', text: 'Show extracted text', on: { click: async (e) => { const r = await api('GET', `/api/text?id=${f.id}`); const t = r.texts[r.texts.length - 1]; if (t) e.target.replaceWith(h('div', {}, h('p', { class: 'note', text: `Retrieved ${fmtTime(t.retrievedAt)} - SHA-256 ${t.sha256.slice(0, 16)}...` }), h('div', { class: 'textbox' }, highlight(t.text, terms())))); } } })) : null,
    h('h4', { text: 'Your assessment' }),
    h('div', { class: 'toolbar' }, verSel, verNote, h('button', { class: 'btn sm', text: 'Save', on: { click: () => act(() => api('POST', '/api/verify', { findingId: f.id, status: verSel.value, note: verNote.value }), 'Verification saved.') } })),
    f.statementType !== 'observation' ? h('div', { class: 'toolbar' }, h('span', { class: 'muted', text: 'Source independence:' }), indSel, h('button', { class: 'btn sm', text: 'Save', on: { click: () => act(() => api('POST', '/api/independence', { findingId: f.id, status: indSel.value }), 'Saved.') } })) : null,
    h('h4', { text: 'Tags' }), tagsEditor(f),
    h('h4', { text: 'Notes' }),
    f.notes.length ? h('div', { class: 'panel' }, f.notes.map((n) => row({ title: n.text, meta: fmtTime(n.at) }))) : h('p', { class: 'note', text: 'No notes yet.' }),
    noteIn, h('p', {}, h('button', { class: 'btn sm', text: 'Add note', on: { click: () => noteIn.value.trim() && act(() => api('POST', '/api/notes', { findingId: f.id, text: noteIn.value }), 'Note added.') } })),
    h('h4', { text: 'Supporting and contradicting evidence' }),
    [...f.supporting.map((r) => ['supports', r]), ...f.contradicting.map((r) => ['contradicts', r])].map(([k, r]) => h('div', { class: 'note', text: `${k}: ${r.description || r.findingId}` })),
    others.length ? h('div', { class: 'toolbar' }, linkKind, linkSel, h('button', { class: 'btn sm', text: 'Link', on: { click: () => act(() => api('POST', '/api/link', { findingId: f.id, otherFindingId: linkSel.value, kind: linkKind.value }), 'Linked.') } })) : null,
    h('p', {}, ext(withKey(`/api/evidence/export?id=${f.id}`), 'Export this evidence (JSON)', { class: 'btn', download: '' })));
  openSheet(`${f.type}: ${clip(f.value, 70)}`, body);
}

export function showSource(id) {
  const src = views().sources.find((x) => x.id === id);
  if (!src) return;
  const hist = D().retrievals.filter((r) => r.findingId === id);
  const f = D().findings.find((x) => x.id === id);
  const body = h('div', {},
    h('div', { class: 'chips' }, levelBadge(f && f.assessment), badge(src.status || 'saved', src.status === 'fetched' ? 'ok' : src.status === 'blocked-by-robots' ? 'bad' : 'warn'), ...src.providers.map((p) => badge(p, 'acc'))),
    kv([['Address', ext(src.url)], ['Website', src.host], ['Declared publisher', src.publisher], ['Published', src.publishedClaim ? `${fmtDay(src.publishedClaim.value)} (claimed: ${src.publishedClaim.basis || 'by the page'})` : 'not found'], ['Retrieved', fmtTime(src.retrievedAt)], ['Status', src.statusDetail], ['robots.txt', src.robots ? `${src.robots.allowed ? 'allowed' : 'NOT allowed'}${src.robots.note ? ` - ${src.robots.note}` : ''}` : 'not checked yet (the page has only been listed, not fetched)']]),
    src.summary ? h('div', {}, h('h4', { text: `Summary (${src.summary.method})` }), h('p', { text: src.summary.text })) : null,
    h('p', {}, ext(src.url, 'Open original source (new tab)', { class: 'btn primary' })),
    h('h4', { text: 'Internet Archive' }), archivePanel(src.url),
    h('h4', { text: 'Retrieval history' }),
    hist.length ? h('div', { class: 'panel' }, hist.map((r) => row({ title: `${fmtTime(r.at)} - ${r.status}${r.httpStatus ? ` (HTTP ${r.httpStatus})` : ''}`, meta: r.chars ? `${r.chars} characters of text${r.textSha256 ? `, SHA-256 ${r.textSha256.slice(0, 12)}...` : ''}` : 'no text kept' }))) : h('p', { class: 'note', text: 'This page has not been retrieved yet, only listed.' }),
    src.hasText ? h('div', {}, h('h4', { text: 'Extracted text' }), h('button', { class: 'btn', text: 'Show extracted text', on: { click: async (e) => { const r = await api('GET', `/api/text?id=${id}`); const t = r.texts[r.texts.length - 1]; e.target.replaceWith(h('div', {}, h('p', { class: 'note', text: `Retrieved ${fmtTime(t.retrievedAt)}. This is what the page said then; it may have changed.` }), h('div', { class: 'textbox' }, highlight(t.text, terms())))); } } })) : null,
    src.links.length ? h('div', {}, h('h4', { text: 'Websites this page links to (observed)' }), h('div', { class: 'chips' }, src.links.map((l) => badge(`${l.host} x${l.count}`)))) : null,
    src.documents.length ? h('div', {}, h('h4', { text: 'Documents it links to' }), src.documents.map((d) => h('div', {}, ext(d, clip(d, 80))))) : null,
    src.geo ? h('div', {}, h('h4', { text: 'Location' }), h('p', { class: 'note', text: `${src.geo.lat.toFixed(4)}, ${src.geo.lon.toFixed(4)} - ${src.geo.basis}` })) : null,
    src.uncertainty.length ? h('div', {}, h('h4', { text: 'Be careful about' }), h('ul', { class: 'note' }, src.uncertainty.map((u) => h('li', { text: u })))) : null,
    h('h4', { text: 'Tags' }), f ? tagsEditor(f) : null,
    h('p', {}, h('button', { class: 'btn', text: 'Open as evidence (notes, verification, export)', on: { click: () => showFinding(id) } })));
  openSheet(clip(src.title, 80), body);
}

export function showEntity(id) {
  const e = views().entities.find((x) => x.id === id);
  if (!e) return;
  const edges = views().graph.edges.filter((r) => r.from === id || r.to === id);
  const name = (eid) => (views().entities.find((x) => x.id === eid) || { name: '?' }).name;
  const body = h('div', {},
    h('div', { class: 'chips' }, badge(e.type, 'acc'), e.declared ? badge('declared by a page', 'info') : null),
    kv([['Name', e.name], ['First seen', fmtTime(e.firstSeen)], ['Last seen', fmtTime(e.lastSeen)], ['Findings', String(e.findingIds.length)], ['Location', e.geo ? `${e.geo.lat.toFixed(4)}, ${e.geo.lon.toFixed(4)}` : null]]),
    h('h4', { text: 'Sources' }),
    e.sources.length ? e.sources.map((u) => h('div', {}, ext(u, clip(u, 80)))) : h('p', { class: 'note', text: 'No web source (for example an entity you added or a record from a lookup).' }),
    h('h4', { text: 'Findings that mention it' }),
    h('div', { class: 'panel' }, e.findingIds.slice(0, 20).map((fid) => { const f = D().findings.find((x) => x.id === fid); return f ? row({ title: `${f.type}: ${clip(f.value, 70)}`, meta: f.source.url || f.source.module, right: levelBadge(f.assessment), click: () => showFinding(fid) }) : null; })),
    h('h4', { text: 'Connections' }),
    edges.length ? h('div', { class: 'panel' }, edges.map((r) => row({ title: `${r.from === id ? '' : `${name(r.from)} `}${r.relation} ${r.to === id ? '' : name(r.to)}`.trim(), meta: r.evidence.map((x) => x.description).join(' '), right: badge(BASIS[r.basis][0], BASIS[r.basis][1]) }))) : h('p', { class: 'note', text: 'No connections found yet.' }),
    h('p', { class: 'note', text: 'Connections show what a source contains or declares. They are not verified facts, and "inferred" ones are only similarity hints.' }));
  openSheet(e.name, body);
}

// ------------------------------------------------------------------ tabs
export function renderOverview(root) {
  const d = D();
  if (!d.active) { root.append(startPanel()); return; }
  const v = views();
  const c = v.overview.counts;
  const kpi = (label, n, tab) => h('button', { class: 'stat', style: { 'text-align': 'left', cursor: 'pointer' }, on: { click: () => go(tab) } }, h('b', { text: n }), h('span', { text: label }));
  root.append(h('div', { class: 'grid' },
    h('div', { class: 'grid kpis' }, kpi('Sources', c.sources, 'sources'), kpi('Findings', c.findings, 'evidence'), kpi('Entities', c.entities, 'entities'), kpi('Relations', c.relationships, 'graph'), kpi('Locations', c.locations, 'map'), kpi('Conflicts', c.contradictions, 'evidence'), kpi('Searches', c.searches, 'search'), kpi('Notes', c.notes, 'workspace')),
    h('div', { class: 'grid cols2' },
      panel('Confidence of findings', bars(v.stats.byConfidence.map((x) => ({ label: x.label, display: (LEVELS[x.label] || [x.label])[0], count: x.count, kind: (LEVELS[x.label] || [0, 'dim'])[1] })))),
      panel('Sources by website', bars(v.stats.byDomain))),
    h('div', { class: 'grid cols2' },
      panel('Next steps', h('div', {}, d.analysis.nextSteps.map((s) => row({ title: s })))),
      panel('Recent activity', d.methods.length ? h('div', {}, d.methods.slice(0, 8).map((m) => row({ title: m.description, meta: `${fmtTime(m.at)} - ${m.module}` }))) : empty('No activity logged yet.'))),
    c.findings ? null : empty('This investigation is empty. Use Search to collect public sources, or attach a source in the Workspace.', h('div', { style: { 'margin-top': '10px' } }, h('button', { class: 'btn primary', on: { click: () => go('search') }, text: 'Go to Search' }))),
    h('p', { class: 'note', text: `Data window: ${v.overview.firstObserved ? `${fmtTime(v.overview.firstObserved)} to ${fmtTime(v.overview.lastObserved)}` : 'nothing observed yet'}. Every number on this page is counted from the saved findings.` })));
}

function startPanel() {
  const t = h('input', { class: 'input', placeholder: 'For example: Acme Corp public filings' });
  const list = D().investigations;
  return h('div', { class: 'grid cols2' },
    panel('Start an investigation', h('div', { class: 'body' }, h('label', { class: 'f' }, 'Title', t), h('button', { class: 'btn primary', text: 'Create', on: { click: () => t.value.trim() && act(() => api('POST', '/api/investigations', { title: t.value }), 'Investigation created.') } }), h('p', { class: 'note', text: 'Investigations are kept separate from each other. They are stored only on this device.' }))),
    panel('Open an earlier one', list.length ? h('div', {}, list.map((i) => row({ title: i.title, meta: `${i.findings} findings - updated ${fmtDay(i.updatedAt)}`, click: () => act(() => api('POST', '/api/investigations/open', { id: i.id })) }))) : empty('No investigations yet.')));
}

export function renderWorkspace(root) {
  const d = D();
  const title = h('input', { class: 'input', placeholder: 'New investigation title' });
  const rename = h('input', { class: 'input', value: d.active ? d.active.title : '' });
  const url = h('input', { class: 'input', placeholder: 'https://example.com/page', inputmode: 'url' });
  const note = h('input', { class: 'input', placeholder: 'Optional note about this source' });
  const fetchIt = h('input', { type: 'checkbox', checked: true });
  const noteBox = h('textarea', { class: 'input', placeholder: 'Write a note for this investigation' });
  const grid = h('div', { class: 'grid cols2' });
  grid.append(
    panel('Investigations', h('div', {}, d.investigations.length ? d.investigations.map((i) => row({ title: i.title, meta: `${i.findings} findings - updated ${fmtDay(i.updatedAt)}`, right: d.active && d.active.id === i.id ? badge('open', 'acc') : h('button', { class: 'btn sm', text: 'Open', on: { click: (e) => { e.stopPropagation(); act(() => api('POST', '/api/investigations/open', { id: i.id })); } } }) })) : empty('None yet.'), h('div', { class: 'body' }, h('label', { class: 'f' }, 'New investigation', title), h('button', { class: 'btn primary', text: 'Create', on: { click: () => title.value.trim() && act(() => api('POST', '/api/investigations', { title: title.value }), 'Created.') } })))),
    d.active ? panel('This investigation', h('div', { class: 'body' }, h('label', { class: 'f' }, 'Rename', rename), h('button', { class: 'btn', text: 'Save name', on: { click: () => rename.value.trim() && act(() => api('POST', '/api/investigations/rename', { title: rename.value }), 'Renamed.') } }), h('p', { class: 'note', text: `Created ${fmtTime(d.active.createdAt)}. Isolated from every other investigation.` }))) : null,
    d.active ? panel('Attach a public source', h('div', { class: 'body' }, h('label', { class: 'f' }, 'Web address', url), h('label', { class: 'f' }, 'Note', note), h('label', { class: 'chk' }, fetchIt, h('span', { text: 'Fetch the page now and keep its text (respects robots.txt)' })), h('button', { class: 'btn primary', text: 'Attach', on: { click: () => url.value.trim() && act(() => api('POST', '/api/attach', { url: url.value, note: note.value, fetch: fetchIt.checked }), 'Source attached.') } }))) : null,
    d.active ? panel('Notes', h('div', {}, d.notes.length ? d.notes.slice().reverse().map((n) => row({ title: n.text, meta: fmtTime(n.at) })) : empty('No notes yet.'), h('div', { class: 'body' }, noteBox, h('p', {}, h('button', { class: 'btn', text: 'Add note', on: { click: () => noteBox.value.trim() && act(() => api('POST', '/api/notes', { text: noteBox.value }), 'Note added.') } }))))) : null,
    d.active ? comparePanel() : null,
    d.active ? entityPanel() : null,
    d.active ? panel('Search history', d.searches.length ? h('div', {}, d.searches.map((s) => row({ title: s.query, meta: `${fmtTime(s.ranAt)} - ${s.resultCount} results`, right: h('button', { class: 'btn sm', text: 'Re-run', on: { click: () => { sessionStorage.setItem('orkardch-prefill', s.query); go('search'); } } }) }))) : empty('No saved searches. Save results from a search to keep it here.')) : null);
  root.append(grid);
}

function comparePanel() {
  const fs = D().findings.filter((f) => !f.sensitive);
  const a = h('select', { class: 'select' }, fs.map((f) => h('option', { value: f.id, text: clip(`${f.type}: ${f.value}`, 60) })));
  const b = h('select', { class: 'select' }, fs.map((f, i) => h('option', { value: f.id, selected: i === 1, text: clip(`${f.type}: ${f.value}`, 60) })));
  const compare = async () => {
    try {
      const r = await api('POST', '/api/compare', { a: a.value, b: b.value });
      const rows = r.rows.map((x) => h('div', { class: 'row' },
        h('div', { class: 'main' }, h('span', { class: 'm', text: x.field }), h('span', { class: 't', text: x.a || '-' })),
        h('div', { class: 'main' }, h('span', { class: 'm', text: x.same ? 'same' : 'differs' }), h('span', { class: 't', text: x.b || '-' }))));
      const overlap = r.text ? h('div', {}, h('h4', { text: 'Text overlap (a hint, not a fact check)' }), h('p', { class: 'note', text: `${Math.round(r.text.overlap * 100)}% shared main words, based on ${r.text.basis}. Shared: ${r.text.sharedTerms.join(', ') || 'none'}.` })) : null;
      openSheet('Comparison', h('div', {}, h('div', { class: 'panel' }, rows), overlap));
    } catch (e) { toast(e.message, 'bad'); }
  };
  const body = h('div', { class: 'body' }, h('label', { class: 'f' }, 'First', a), h('label', { class: 'f' }, 'Second', b), h('button', { class: 'btn primary', text: 'Compare', on: { click: compare } }));
  return panel('Compare two findings', fs.length < 2 ? empty('Save at least two findings to compare them.') : body);
}

function entityPanel() {
  const name = h('input', { class: 'input', placeholder: 'Name' });
  const type = h('select', { class: 'select' }, ['organization', 'website', 'project', 'event', 'document', 'topic'].map((t) => h('option', { value: t, text: t })));
  const src = h('input', { class: 'input', placeholder: 'Public source address (optional)' });
  const desc = h('input', { class: 'input', placeholder: 'Or describe the source' });
  return panel('Add an entity by hand', h('div', { class: 'body' }, h('label', { class: 'f' }, 'Name', name), h('label', { class: 'f' }, 'Type', type), h('label', { class: 'f' }, 'Source', src, desc), h('button', { class: 'btn', text: 'Add', on: { click: () => name.value.trim() && act(() => api('POST', '/api/entity', { name: name.value, entityType: type.value, sourceUrl: src.value, sourceNote: desc.value, statementType: 'claim' }), 'Entity added.') } }), h('p', { class: 'note', text: 'Organisations, websites, projects, events and documents only. People are deliberately not tracked here.' })));
}

export function renderSources(root) {
  if (!D().active) { root.append(needInv()); return; }
  const v = views();
  const q = h('input', { class: 'input', placeholder: 'Filter sources', 'aria-label': 'Filter sources' });
  const st = h('select', { class: 'select' }, h('option', { value: '', text: 'Any status' }), ...['fetched', 'listed', 'fetch-failed', 'blocked-by-robots'].map((s) => h('option', { value: s, text: s })));
  const list = h('div', {});
  const draw = () => {
    const items = v.sources.filter((s) => (!st.value || s.status === st.value) && (!q.value || `${s.title} ${s.url} ${s.publisher || ''} ${s.tags.join(' ')}`.toLowerCase().includes(q.value.toLowerCase())));
    list.replaceChildren(...(items.length ? items.map((s) => row({ title: clip(s.title, 110), meta: `${s.host} - ${s.publishedClaim ? `published ${fmtDay(s.publishedClaim.value)} (claimed)` : 'no date'} - ${s.status === 'listed' ? 'listed' : 'retrieved'} ${fmtDay(s.retrievedAt)}${s.tags.length ? ` - ${s.tags.join(', ')}` : ''}`, right: h('div', { class: 'chips' }, badge(s.status || 'saved', s.status === 'fetched' ? 'ok' : s.status === 'blocked-by-robots' ? 'bad' : 'warn')), click: () => showSource(s.id) })) : [empty(v.sources.length ? 'No source matches these filters.' : 'No sources saved yet. Search, then save results (or attach a source in the Workspace).')]));
  };
  q.addEventListener('input', draw); st.addEventListener('change', draw);
  draw();
  root.append(h('div', { class: 'grid' }, panel('Sources by website', bars(v.stats.byDomain)), v.stats.byProvider.length ? panel('Found by', bars(v.stats.byProvider)) : null, v.stats.byYear.length ? panel('Pages by claimed publication year', bars(v.stats.byYear)) : null, h('section', { class: 'panel' }, h('h3', {}, h('span', { text: `Sources (${v.sources.length})` })), h('div', { class: 'toolbar' }, q, st), list)));
}

export function renderEvidence(root) {
  if (!D().active) { root.append(needInv()); return; }
  const d = D();
  const q = h('input', { class: 'input', placeholder: 'Filter evidence', 'aria-label': 'Filter evidence' });
  const type = h('select', { class: 'select' }, h('option', { value: '', text: 'Any type' }), ...[...new Set(d.findings.map((f) => f.type))].sort().map((t) => h('option', { value: t, text: t })));
  const lvl = h('select', { class: 'select' }, h('option', { value: '', text: 'Any confidence' }), ...Object.entries(LEVELS).map(([k, [t]]) => h('option', { value: k, text: t })));
  const kind = h('select', { class: 'select' }, h('option', { value: '', text: 'Observed or claimed' }), ...['observation', 'claim', 'inference'].map((k) => h('option', { value: k, text: k })));
  const list = h('div', {});
  const draw = () => {
    const items = d.findings.filter((f) => (!type.value || f.type === type.value) && (!lvl.value || f.assessment.level === lvl.value) && (!kind.value || f.statementType === kind.value) && (!q.value || `${f.type} ${f.value} ${f.subject || ''} ${f.tags.join(' ')} ${f.source.url || ''}`.toLowerCase().includes(q.value.toLowerCase())));
    list.replaceChildren(...(items.length ? items.map((f) => row({ title: `${f.type}: ${clip(f.value, 100)}`, meta: `${f.statementType} - ${f.source.url ? hostOf(f.source.url) : f.source.module} - seen ${fmtDay(f.firstObserved)}${f.tags.length ? ` - ${f.tags.join(', ')}` : ''}`, right: levelBadge(f.assessment), click: () => showFinding(f.id) })) : [empty(d.findings.length ? 'No evidence matches these filters.' : 'No evidence yet. Save sources from Search, or run lookups in the terminal.')]));
  };
  q.addEventListener('input', draw);
  for (const el of [type, lvl, kind]) el.addEventListener('change', draw);
  draw();
  const contr = d.analysis.contradictions;
  root.append(h('div', { class: 'grid' },
    contr.length ? panel(`Contradictions (${contr.length})`, h('div', {}, contr.map((c) => h('div', { class: 'row' }, h('div', { class: 'main' }, h('span', { class: 't', text: `${c.subject} / ${c.attribute}` }), h('span', { class: 'm', text: c.note }), h('div', { class: 'chips' }, c.sides.map((s) => badge(`"${clip(s.value, 40)}" x${s.findings.length}`, 'bad')))), badge(c.kind, 'warn'))))) : null,
    h('section', { class: 'panel' }, h('h3', {}, h('span', { text: `Evidence (${d.findings.length})` })), h('div', { class: 'toolbar' }, q, type, lvl, kind), list)));
}

export function renderEntities(root) {
  if (!D().active) { root.append(needInv()); return; }
  const ents = views().entities;
  const q = h('input', { class: 'input', placeholder: 'Filter entities' });
  let only = '';
  const chips = h('div', { class: 'chips' });
  const list = h('div', {});
  const types = [...new Set(ents.map((e) => e.type))].sort();
  const draw = () => {
    chips.replaceChildren(h('button', { class: 'chip', 'aria-pressed': only === '', text: `all (${ents.length})`, on: { click: () => { only = ''; draw(); } } }), ...types.map((t) => h('button', { class: 'chip', 'aria-pressed': only === t, text: `${t} (${ents.filter((e) => e.type === t).length})`, on: { click: () => { only = t; draw(); } } })));
    const items = ents.filter((e) => (!only || e.type === only) && (!q.value || e.name.toLowerCase().includes(q.value.toLowerCase()))).sort((a, b) => b.degree - a.degree || b.findingIds.length - a.findingIds.length);
    list.replaceChildren(...(items.length ? items.map((e) => row({ title: e.name, meta: `${e.findingIds.length} finding(s) - ${e.degree} connection(s) - first seen ${fmtDay(e.firstSeen)}`, lead: badge(e.type, 'acc'), click: () => showEntity(e.id) })) : [empty(ents.length ? 'No entity matches.' : 'No entities yet. They appear as you save sources (websites, declared publishers, documents) and lookups.')]));
  };
  q.addEventListener('input', draw);
  draw();
  root.append(h('section', { class: 'panel' }, h('h3', {}, h('span', { text: 'Entity explorer' })), h('div', { class: 'toolbar' }, q), h('div', { class: 'body' }, chips), list, h('p', { class: 'note body', text: 'Entities are organisations, websites, documents, topics, locations and technical identifiers found in saved sources. People are deliberately not extracted.' })));
}

export function renderReports(root) {
  if (!D().active) { root.append(needInv()); return; }
  const list = h('div', {});
  const refresh = async () => { try { const r = await api('GET', '/api/reports'); list.replaceChildren(...(r.files.length ? r.files.map((f) => row({ title: f.name, meta: `${fmtTime(f.modified)} - ${Math.round(f.bytes / 1024) || 1} KB` })) : [empty('No reports written yet.')]), h('p', { class: 'note body', text: `Folder on this device: ${r.dir}/reports` })); } catch (e) { list.replaceChildren(empty(e.message)); } };
  const make = (fmt) => h('div', { class: 'row' }, h('div', { class: 'main' }, h('span', { class: 't', text: { md: 'Markdown notes', html: 'Standalone web page with graph', txt: 'Plain text', json: 'JSON for other programs' }[fmt] }), h('span', { class: 'm', text: `.${fmt}` })), h('button', { class: 'btn sm', text: 'Save on device', on: { click: async () => { try { const r = await api('POST', '/api/report', { format: fmt }); toast(`Saved ${r.name}`, 'ok'); refresh(); } catch (e) { toast(e.message, 'bad'); } } } }), ext(withKey(`/api/report/download?format=${fmt}`), 'Download', { class: 'btn sm primary', download: '' }));
  root.append(h('div', { class: 'grid cols2' }, panel('Export a report', h('div', {}, ['md', 'html', 'txt', 'json'].map(make), h('p', { class: 'note body', text: 'Reports contain the summary, search methods, findings, provenance, contradictions, limitations and next steps. GPS positions, personal metadata and local paths are withheld. API keys are never included. Reports work offline.' }))), panel('Reports already on this device', list)));
  refresh();
}

export function renderSettings(root) {
  const d = D();
  const s = d.session;
  const post = (body, msg) => act(() => api('POST', '/api/settings', body), msg);
  const prov = s.providers.map((p) => h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: p.enabled, on: { change: (e) => post({ providers: { [p.id]: e.target.checked } }, 'Saved.') } }), h('span', {}, p.label, p.needsKey ? h('span', { class: 'muted', text: p.hasKey ? ' (key set in the terminal)' : ' (needs a key: add one in the terminal Settings)' }) : null)));
  const tiles = h('input', { type: 'checkbox', checked: s.settings.mapTiles, on: { change: (e) => post({ mapTiles: e.target.checked }, 'Saved. Reload the Map tab.') } });
  root.append(h('div', { class: 'grid cols2' },
    panel('This dashboard', h('div', { class: 'body' }, kv([['Version', `Orkardch ${s.version}`], ['Address', `127.0.0.1:${s.server.port} (this device only)`], ['Started', fmtTime(s.server.startedAt)], ['Process', `${s.server.pid}${s.server.reused ? ' (shared session)' : ''}`], ['Reports go to', s.outputDir]]), h('p', { class: 'note', text: 'The dashboard listens on the local loopback address only, needs a private key, and loads nothing from the internet. The terminal and this page share the same investigation files.' }), h('button', { class: 'btn danger', text: 'Stop the dashboard', on: { click: async () => { if (confirm('Stop the dashboard server? The terminal keeps working. You can start it again from the Public Web Intelligence menu.')) { try { await api('POST', '/api/shutdown', {}); } catch { /* it is going away */ } document.body.replaceChildren(h('p', { class: 'locked', text: 'The dashboard was stopped. Start it again from the terminal.' })); } } } }))),
    panel('Network', h('div', { class: 'body' }, h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: s.offline, on: { change: (e) => post({ offline: e.target.checked }, e.target.checked ? 'Offline mode ON.' : 'Offline mode off.') } }), h('span', { text: 'Offline mode (blocks every network request Orkardch would make)' })), h('h4', { class: 'muted', text: 'Search sources' }), prov, h('label', { class: 'chk' }, tiles, h('span', { text: 'Show OpenStreetMap tiles on the map. This contacts tile.openstreetmap.org and reveals the area you view. Off by default; never used in offline mode.' })), h('label', { class: 'f' }, 'Open in the browser automatically', h('select', { class: 'select', on: { change: (e) => post({ autoOpen: e.target.value }, 'Saved.') } }, ['ask', 'on', 'off'].map((v) => h('option', { value: v, selected: s.settings.autoOpen === v, text: v })))))),
    panel('Public-source research only', h('div', { class: 'body' }, h('ul', { class: 'note' }, ['Orkardch collects publicly available information about organisations, websites, documents and events.', 'It respects robots.txt, rate limits and each source\'s terms. It does not bypass logins, CAPTCHAs or access controls.', 'It does not collect credentials, access private accounts or devices, track private individuals, or aggregate personal data. People are not extracted as entities, and photo GPS or personal metadata is never plotted or shown here.', 'Search results are pointers, not verified facts. Dates are what pages say about themselves unless marked as observed.'].map((t) => h('li', { text: t }))))),
    panel('Source terms', h('div', { class: 'body' }, h('ul', { class: 'note' }, ['Wikipedia text is available under CC BY-SA and the Wikimedia Terms of Use.', 'GDELT, the Internet Archive, RIPEstat, RDAP and crt.sh are public services used through their documented interfaces.', 'Brave Search (optional) is used with your own key under Brave\'s API terms.', 'OpenStreetMap tiles (optional) follow the OpenStreetMap tile usage policy; data © OpenStreetMap contributors.'].map((t) => h('li', { text: t })))))));
}
