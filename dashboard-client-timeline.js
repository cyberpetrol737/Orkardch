import { h, svg, S, ext, badge, empty, panel, fmtTime, fmtDay } from '/js/core.js';
import { showFinding, showSource } from '/js/views.js';

const KIND = { published: ['published (claimed)', 'info'], retrieved: ['retrieved', 'ok'], archive: ['archive', 'info'], registration: ['registry', 'warn'], certificate: ['certificate', ''], note: ['note', 'acc'], created: ['created', ''] };
let newestFirst = true;
const hidden = new Set();

export function renderTimeline(root) {
  const all = (S.data.views && S.data.views.timeline) || [];
  if (all.length < 2 && !all.some((e) => e.kind !== 'created')) { root.append(empty('No dated events yet. Dates appear when saved sources state a publication date, when pages are retrieved, when archive copies are saved, and for registry and certificate records.')); return; }
  const strip = h('div', {});
  const list = h('div', {});
  const draw = () => {
    const ev = all.filter((e) => !hidden.has(e.kind));
    if (ev.length) {
      const t0 = new Date(ev[0].at).getTime(); const t1 = new Date(ev[ev.length - 1].at).getTime();
      const daily = t1 - t0 < 70 * 86400000;
      const key = (iso) => (daily ? iso.slice(0, 10) : iso.slice(0, 7));
      const counts = new Map();
      for (const e of ev) counts.set(key(e.at), (counts.get(key(e.at)) || 0) + 1);
      const keys = [...counts.keys()].sort();
      const max = Math.max(...counts.values());
      const bw = Math.max(4, Math.min(24, 700 / keys.length));
      strip.replaceChildren(svg('svg', { viewBox: `0 0 ${Math.max(300, keys.length * (bw + 2))} 54`, width: '100%', height: 54, role: 'img', 'aria-label': 'Events over time' }, ...keys.map((k, i) => svg('rect', { x: i * (bw + 2), y: 46 - (counts.get(k) / max) * 40, width: bw, height: Math.max(2, (counts.get(k) / max) * 40), fill: '#1c8b99' }, svg('title', {}, `${k}: ${counts.get(k)} event(s)`))), svg('text', { x: 0, y: 53, fill: '#5d6a75', 'font-size': 9, 'font-family': 'monospace' }, keys[0]), svg('text', { x: Math.max(300, keys.length * (bw + 2)), y: 53, fill: '#5d6a75', 'font-size': 9, 'font-family': 'monospace', 'text-anchor': 'end' }, keys[keys.length - 1])));
    } else strip.replaceChildren();
    const ordered = newestFirst ? ev.slice().reverse() : ev;
    const rows = [];
    let day = '';
    for (const e of ordered) {
      const d = fmtDay(e.at);
      if (d !== day) { day = d; rows.push(h('div', { class: 'tl-day', text: d })); }
      const [kl, kk] = KIND[e.kind] || [e.kind, ''];
      const click = e.findingId ? () => (S.data.views.sources.some((s) => s.id === e.findingId) ? showSource(e.findingId) : showFinding(e.findingId)) : null;
      rows.push(h('div', { class: `row${click ? ' click' : ''}`, on: click ? { click } : {} }, h('span', { class: 'mono dim', text: fmtTime(e.at).slice(11, 16) }), badge(kl, kk), h('div', { class: 'main' }, h('span', { class: 't', text: e.label }), h('span', { class: 'm', text: e.basis || '' })), e.url ? ext(e.url, 'Open', { class: 'btn sm' }) : null));
    }
    list.replaceChildren(...(rows.length ? rows : [empty('Every event type is switched off.')]));
  };
  const kinds = [...new Set(all.map((e) => e.kind))];
  root.append(h('section', { class: 'panel' }, h('h3', {}, h('span', { text: `Timeline (${all.length} events)` }), h('button', { class: 'btn sm', text: newestFirst ? 'Newest first' : 'Oldest first', on: { click: (ev) => { newestFirst = !newestFirst; ev.target.textContent = newestFirst ? 'Newest first' : 'Oldest first'; draw(); } } })),
    h('div', { class: 'body' }, h('div', { class: 'chips' }, kinds.map((k) => h('button', { class: 'chip', 'aria-pressed': !hidden.has(k), text: (KIND[k] || [k])[0], on: { click: (e) => { if (hidden.has(k)) hidden.delete(k); else hidden.add(k); e.target.setAttribute('aria-pressed', !hidden.has(k)); draw(); } } }))), strip),
    list,
    h('p', { class: 'note body', text: 'Times are UTC. "Published (claimed)" is what a page says about itself; "retrieved" and "archive" times are when Orkardch or the Internet Archive actually saw the page.' })));
  draw();
}
