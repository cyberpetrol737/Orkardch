import { h, svg, S, ext, badge, empty, BASIS, openSheet } from '/js/core.js';
import { showEntity } from '/js/views.js';

const TYPE_COLOR = { website: '#2bbfd1', organization: '#6a9fd6', document: '#d9a441', topic: '#4fae7b', location: '#c08fd0', ip: '#8794a0', asn: '#8794a0', project: '#6a9fd6', event: '#d4645c', entity: '#5d6a75' };
const BASIS_COLOR = { observed: '#4fae7b', declared: '#6a9fd6', exact: '#4fae7b', structural: '#6a9fd6', inferred: '#d9a441' };

/** Force-directed layout for connected nodes; unconnected ones are parked in a tidy grid below (stable between refreshes). */
export function layout(nodes, edges, W = 800, H = 560) {
  const n = nodes.length;
  const idx = new Map(nodes.map((nd, i) => [nd.id, i]));
  const deg = new Array(n).fill(0);
  for (const e of edges) { const a = idx.get(e.from); const b = idx.get(e.to); if (a !== undefined && b !== undefined) { deg[a]++; deg[b]++; } }
  const conn = nodes.map((_, i) => i).filter((i) => deg[i] > 0);
  const iso = nodes.map((_, i) => i).filter((i) => deg[i] === 0);
  const pos = new Array(n);
  const m = conn.length;
  const local = new Map(conn.map((gi, li) => [gi, li]));
  const P = conn.map((_, i) => ({ x: Math.cos((i / Math.max(m, 1)) * Math.PI * 2) * W * 0.28, y: Math.sin((i / Math.max(m, 1)) * Math.PI * 2) * H * 0.28 }));
  const k = Math.max(40, Math.sqrt((W * H) / Math.max(m, 1)) * 0.5);
  let t = W / 8;
  for (let it = 0; m > 1 && it < 260; it++) {
    const dx = new Float64Array(m); const dy = new Float64Array(m);
    for (let i = 0; i < m; i++) {
      for (let j = i + 1; j < m; j++) {
        let ax = P[i].x - P[j].x; let ay = P[i].y - P[j].y;
        const d = Math.hypot(ax, ay) || 0.01; const f = (k * k) / d;
        ax /= d; ay /= d; dx[i] += ax * f; dy[i] += ay * f; dx[j] -= ax * f; dy[j] -= ay * f;
      }
    }
    for (const e of edges) {
      const a = local.get(idx.get(e.from)); const b = local.get(idx.get(e.to));
      if (a === undefined || b === undefined) continue;
      let ax = P[a].x - P[b].x; let ay = P[a].y - P[b].y;
      const d = Math.hypot(ax, ay) || 0.01; const f = (d * d) / k;
      ax /= d; ay /= d; dx[a] -= ax * f; dy[a] -= ay * f; dx[b] += ax * f; dy[b] += ay * f;
    }
    for (let i = 0; i < m; i++) {
      dx[i] -= P[i].x * 0.6; dy[i] -= P[i].y * 0.6;
      const d = Math.hypot(dx[i], dy[i]) || 0.01; const s = Math.min(d, t);
      P[i].x += (dx[i] / d) * s; P[i].y += (dy[i] / d) * s;
    }
    t *= 0.975;
  }
  conn.forEach((gi, li) => { pos[gi] = P[li]; });
  const maxY = conn.length ? Math.max(...P.map((p) => p.y)) : -60;
  const cols = Math.max(1, Math.min(3, Math.ceil(Math.sqrt(iso.length))));
  iso.forEach((gi, i) => { pos[gi] = { x: (i % cols - (cols - 1) / 2) * 200, y: maxY + 90 + Math.floor(i / cols) * 38 }; });
  return pos;
}

/** Drag to pan, wheel or buttons to zoom. */
export function panZoom(svgEl, g, { min = 0.25, max = 10 } = {}) {
  const st = { x: 0, y: 0, k: 1 };
  const apply = () => g.setAttribute('transform', `translate(${st.x} ${st.y}) scale(${st.k})`);
  let drag = null;
  const toSvg = (cx, cy) => { const pt = svgEl.createSVGPoint(); pt.x = cx; pt.y = cy; return pt.matrixTransform(svgEl.getScreenCTM().inverse()); };
  svgEl.addEventListener('pointerdown', (e) => { if (e.target.closest('.node,.hit,.pt')) return; svgEl.setPointerCapture(e.pointerId); drag = { x: e.clientX, y: e.clientY, sx: st.x, sy: st.y }; svgEl.style.cursor = 'grabbing'; });
  svgEl.addEventListener('pointermove', (e) => { if (!drag) return; const r = svgEl.getBoundingClientRect(); const s = svgEl.viewBox.baseVal.width / r.width; st.x = drag.sx + (e.clientX - drag.x) * s; st.y = drag.sy + (e.clientY - drag.y) * s; apply(); });
  const end = () => { drag = null; svgEl.style.cursor = 'grab'; };
  svgEl.addEventListener('pointerup', end); svgEl.addEventListener('pointercancel', end);
  const zoomAt = (cx, cy, f) => { const p = toSvg(cx, cy); const nk = Math.min(max, Math.max(min, st.k * f)); const r = nk / st.k; st.x = p.x - (p.x - st.x) * r; st.y = p.y - (p.y - st.y) * r; st.k = nk; apply(); };
  svgEl.addEventListener('wheel', (e) => { e.preventDefault(); zoomAt(e.clientX, e.clientY, e.deltaY < 0 ? 1.2 : 1 / 1.2); }, { passive: false });
  const center = (f) => { const r = svgEl.getBoundingClientRect(); zoomAt(r.left + r.width / 2, r.top + r.height / 2, f); };
  return { zoomIn: () => center(1.3), zoomOut: () => center(1 / 1.3), reset: () => { st.x = 0; st.y = 0; st.k = 1; apply(); }, st };
}

const showEdge = (e, name) => openSheet(`${name(e.from)} - ${e.relation} - ${name(e.to)}`, h('div', {},
  h('div', { class: 'chips' }, badge(BASIS[e.basis][0], BASIS[e.basis][1])),
  h('p', { class: 'note', text: e.basis === 'inferred' ? 'INFERRED: this is only a similarity hint. It is not evidence that the two things are the same or related.' : 'This connection is backed by the evidence below. It shows what a source contains or declares; it does not mean the underlying claim is true.' }),
  h('h4', { text: 'Evidence' }),
  e.evidence.map((x) => h('div', { class: 'row' }, h('div', { class: 'main' }, h('span', { class: 't', text: x.description || e.relation }), x.url ? h('span', { class: 'm' }, ext(x.url)) : null))),
  e.caution ? h('p', { class: 'warn-box', text: e.caution }) : null));

export function renderGraph(root) {
  const v = S.data.views;
  if (!v || !v.graph.nodes.length) { root.append(empty('No entities yet. Save sources in Search; websites, declared publishers, documents and lookups become nodes here.')); return; }
  const G = v.graph;
  const name = (id) => (G.nodes.find((n) => n.id === id) || { label: '?' }).label;
  const hiddenTypes = new Set();
  const show = { backed: true, inferred: true };
  let query = '';
  const wrap = h('div', { class: 'svgwrap' });
  const legend = h('div', { class: 'legend' });
  const draw = () => {
    const nodes = G.nodes.filter((n) => !hiddenTypes.has(n.type));
    const ids = new Set(nodes.map((n) => n.id));
    const edges = G.edges.filter((e) => ids.has(e.from) && ids.has(e.to) && ((e.basis === 'inferred' && show.inferred) || (e.basis !== 'inferred' && show.backed)));
    const pos = layout(nodes, edges);
    const xs = pos.map((p) => p.x); const ys = pos.map((p) => p.y);
    const labelW = (nd) => Math.min(26, nd.label.length) * 5.6 + 22;
    const minX = Math.min(...xs.map((x) => x - 16), 0) - 24; const maxX = Math.max(...nodes.map((nd, i) => xs[i] + labelW(nd)), 0) + 24;
    const minY = Math.min(...ys, 0) - 28; const maxY = Math.max(...ys, 0) + 28;
    const idx = new Map(nodes.map((n, i) => [n.id, i]));
    const g = svg('g', {});
    for (const e of edges) {
      const a = pos[idx.get(e.from)]; const b = pos[idx.get(e.to)];
      g.append(svg('line', { class: `edge${e.basis === 'inferred' ? ' dash' : ''}`, x1: a.x, y1: a.y, x2: b.x, y2: b.y, stroke: BASIS_COLOR[e.basis], 'stroke-opacity': e.basis === 'inferred' ? 0.7 : 0.85 }));
      const hit = svg('line', { class: 'hit', x1: a.x, y1: a.y, x2: b.x, y2: b.y });
      hit.addEventListener('click', () => showEdge(e, name));
      g.append(hit);
    }
    nodes.forEach((n, i) => {
      const r = 5 + Math.min(9, Math.sqrt(n.count + n.degree) * 2.2);
      const match = query && n.label.toLowerCase().includes(query.toLowerCase());
      const node = svg('g', { class: `node${match ? ' sel' : ''}`, transform: `translate(${pos[i].x} ${pos[i].y})`, tabindex: 0, role: 'button', 'aria-label': `${n.type}: ${n.label}` },
        svg('circle', { r, fill: TYPE_COLOR[n.type] || '#5d6a75' }), svg('text', { x: r + 3, y: 3 }, n.label.length > 26 ? `${n.label.slice(0, 25)}…` : n.label));
      node.addEventListener('click', () => showEntity(n.id));
      node.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') showEntity(n.id); });
      g.append(node);
    });
    const el = svg('svg', { viewBox: `${minX} ${minY} ${maxX - minX} ${maxY - minY}`, role: 'img', 'aria-label': 'Relationship graph', preserveAspectRatio: 'xMidYMid meet' }, g);
    const pz = panZoom(el, g);
    wrap.replaceChildren(el, h('div', { class: 'ctl' }, h('button', { class: 'btn', 'aria-label': 'Zoom in', text: '+', on: { click: pz.zoomIn } }), h('button', { class: 'btn', 'aria-label': 'Zoom out', text: '-', on: { click: pz.zoomOut } }), h('button', { class: 'btn', 'aria-label': 'Reset view', text: 'o', on: { click: pz.reset } })));
    legend.replaceChildren(h('span', {}, h('i', { style: { 'border-color': BASIS_COLOR.observed } }), 'observed / exact'), h('span', {}, h('i', { style: { 'border-color': BASIS_COLOR.declared } }), 'declared / derived'), h('span', {}, h('i', { style: { 'border-color': BASIS_COLOR.inferred, 'border-top-style': 'dashed' } }), 'inferred (hint only)'));
  };
  const types = [...new Set(G.nodes.map((n) => n.type))];
  const chips = h('div', { class: 'chips' },
    ...types.map((t) => h('button', { class: 'chip', 'aria-pressed': true, on: { click: (e) => { if (hiddenTypes.has(t)) hiddenTypes.delete(t); else hiddenTypes.add(t); e.currentTarget.setAttribute('aria-pressed', !hiddenTypes.has(t)); draw(); } } }, h('i', { class: 'dot', style: { background: TYPE_COLOR[t] || '#5d6a75' } }), t)),
    h('button', { class: 'chip', 'aria-pressed': true, text: 'source-backed links', on: { click: (e) => { show.backed = !show.backed; e.target.setAttribute('aria-pressed', show.backed); draw(); } } }),
    h('button', { class: 'chip', 'aria-pressed': true, text: 'inferred links', on: { click: (e) => { show.inferred = !show.inferred; e.target.setAttribute('aria-pressed', show.inferred); draw(); } } }));
  const find = h('input', { class: 'input', placeholder: 'Find a node', on: { input: (e) => { query = e.target.value; draw(); } } });
  draw();
  root.append(h('div', { class: 'grid' },
    h('section', { class: 'panel' }, h('h3', {}, h('span', { text: `Relationship graph (${G.nodes.length} entities, ${G.edges.length} links)` })), h('div', { class: 'toolbar' }, find), h('div', { class: 'body' }, chips, legend, wrap, h('p', { class: 'note', text: 'Drag to pan, wheel or + / - to zoom. Tap a node for its details, or a line for its evidence. Lines show what a source contains or declares; none are verified facts, and dashed "inferred" lines are only similarity hints.' }))),
    G.truncated ? h('p', { class: 'note', text: 'Only the 120 best-connected entities are drawn. All of them are listed in the Entities tab.' }) : null));
}
