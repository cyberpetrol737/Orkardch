import { h, svg, S, api, act, toast, openSheet, fmtTime, ext, badge, empty, panel, kv } from '/js/core.js';

// Web Mercator map. No basemap is bundled: by default points sit on a latitude/longitude grid.
// Optional OpenStreetMap tiles (Settings, off by default, never in offline mode) add a real map.
const TILE = 256; const MAXLAT = 85.0511;
let W = 800; let H = 520; // the canvas shape follows the screen: tall on a phone held upright, wide otherwise
const size = (z) => TILE * 2 ** z;
const project = (lat, lon, z) => { const la = Math.max(-MAXLAT, Math.min(MAXLAT, lat)); const s = size(z); const sin = Math.sin((la * Math.PI) / 180); return [((lon + 180) / 360) * s, (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * s]; };
const V = { z: 2, cx: size(2) / 2, cy: size(2) / 2, fitted: '' };

function fit(points) {
  if (!points.length) { V.z = 1; V.cx = size(1) / 2; V.cy = size(1) / 2; return; }
  const lats = points.map((p) => p.lat); const lons = points.map((p) => p.lon);
  const box = [Math.min(...lats), Math.max(...lats), Math.min(...lons), Math.max(...lons)];
  let z = points.length === 1 ? 5 : 10;
  while (z > 1) {
    const [x0, y1] = project(box[0], box[2], z); const [x1, y0] = project(box[1], box[3], z);
    if (Math.abs(x1 - x0) < W - 120 && Math.abs(y1 - y0) < H - 120) break;
    z -= 1;
  }
  const [ax, ay] = project((box[0] + box[1]) / 2, (box[2] + box[3]) / 2, z);
  V.z = z; V.cx = ax; V.cy = ay;
}

const showPoint = (p) => openSheet(p.name, h('div', {},
  h('div', { class: 'chips' }, badge(p.kind, 'acc'), badge(p.statementType === 'claim' ? 'claimed by a source' : p.statementType, 'warn')),
  kv([['Coordinates', `${p.lat.toFixed(4)}, ${p.lon.toFixed(4)}`], ['Basis', p.basis], ['Source', p.sourceUrl ? ext(p.sourceUrl) : p.sourceNote], ['Recorded', fmtTime(p.retrievedAt)]]),
  p.sourceUrl ? h('p', {}, ext(p.sourceUrl, 'Open original source (new tab)', { class: 'btn primary' })) : null,
  h('p', { class: 'note', text: 'This location is what a public source states for an organisation, place or event. It has not been independently verified.' })));

export function renderMap(root) {
  H = window.innerHeight > window.innerWidth * 1.1 ? 960 : 520;
  const points = (S.data.views && S.data.views.geo) || [];
  const tiles = Boolean(S.data.session.tiles);
  const key = points.map((p) => p.id).join();
  if (V.fitted !== key) { fit(points); V.fitted = key; }
  const wrap = h('div', { class: 'svgwrap map', style: { '--ar': `${W} / ${H}` } });
  const draw = () => {
    const g = svg('g', {});
    g.append(svg('rect', { x: 0, y: 0, width: W, height: H, fill: '#080a0c' }));
    const px = (wx) => wx - V.cx + W / 2; const py = (wy) => wy - V.cy + H / 2;
    if (tiles) {
      const n = 2 ** V.z;
      for (let tx = Math.floor((V.cx - W / 2) / TILE); tx <= Math.floor((V.cx + W / 2) / TILE); tx++) {
        for (let ty = Math.floor((V.cy - H / 2) / TILE); ty <= Math.floor((V.cy + H / 2) / TILE); ty++) {
          if (ty < 0 || ty >= n) continue;
          g.append(svg('image', { href: `https://tile.openstreetmap.org/${V.z}/${((tx % n) + n) % n}/${ty}.png`, x: px(tx * TILE), y: py(ty * TILE), width: TILE, height: TILE }));
        }
      }
    } else {
      const step = V.z <= 2 ? 30 : V.z <= 4 ? 10 : V.z <= 6 ? 5 : V.z <= 8 ? 1 : 0.5;
      for (let lat = -80; lat <= 80; lat += step) { const y = py(project(lat, 0, V.z)[1]); if (y < -5 || y > H + 5) continue; g.append(svg('line', { class: `grat${lat === 0 ? ' major' : ''}`, x1: 0, x2: W, y1: y, y2: y }), svg('text', { class: 'glabel', x: 5, y: y - 3 }, `${lat}°`)); }
      for (let lon = -180; lon <= 180; lon += step) { const x = px(project(0, lon, V.z)[0]); if (x < -5 || x > W + 5) continue; g.append(svg('line', { class: `grat${lon === 0 ? ' major' : ''}`, x1: x, x2: x, y1: 0, y2: H }), svg('text', { class: 'glabel', x: x + 4, y: 13 }, `${lon}°`)); }
    }
    for (const p of points) {
      const [wx, wy] = project(p.lat, p.lon, V.z); const x = px(wx); const y = py(wy);
      if (x < -20 || x > W + 20 || y < -20 || y > H + 20) continue;
      const pt = svg('g', { class: 'pt', transform: `translate(${x} ${y})`, tabindex: 0, role: 'button', 'aria-label': p.name }, svg('circle', { class: 'halo', r: 13 }), svg('circle', { r: 6 }), svg('text', { x: 11, y: 4 }, p.name.length > 28 ? `${p.name.slice(0, 27)}…` : p.name));
      pt.addEventListener('click', () => showPoint(p));
      pt.addEventListener('keydown', (e) => { if (e.key === 'Enter') showPoint(p); });
      g.append(pt);
    }
    const el = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Map of sourced locations', preserveAspectRatio: 'xMidYMid meet' }, g);
    const toView = (cx, cy) => { const r = el.getBoundingClientRect(); return [((cx - r.left) / r.width) * W, ((cy - r.top) / r.height) * H]; };
    let drag = null;
    el.addEventListener('pointerdown', (e) => { if (e.target.closest('.pt')) return; el.setPointerCapture(e.pointerId); drag = { x: e.clientX, y: e.clientY, cx: V.cx, cy: V.cy }; });
    el.addEventListener('pointermove', (e) => { if (!drag) return; const r = el.getBoundingClientRect(); V.cx = drag.cx - ((e.clientX - drag.x) * W) / r.width; V.cy = Math.max(0, Math.min(size(V.z), drag.cy - ((e.clientY - drag.y) * W) / r.width)); draw(); });
    el.addEventListener('pointerup', () => { drag = null; }); el.addEventListener('pointercancel', () => { drag = null; });
    const zoom = (dz, cx, cy) => { const z = Math.max(1, Math.min(tiles ? 18 : 12, V.z + dz)); if (z === V.z) return; const [vx, vy] = cx === undefined ? [W / 2, H / 2] : toView(cx, cy); const wx = V.cx + vx - W / 2; const wy = V.cy + vy - H / 2; const k = 2 ** (z - V.z); V.cx = wx * k - (vx - W / 2); V.cy = wy * k - (vy - H / 2); V.z = z; draw(); };
    el.addEventListener('wheel', (e) => { e.preventDefault(); zoom(e.deltaY < 0 ? 1 : -1, e.clientX, e.clientY); }, { passive: false });
    wrap.replaceChildren(el, h('div', { class: 'ctl' }, h('button', { class: 'btn', 'aria-label': 'Zoom in', text: '+', on: { click: () => zoom(1) } }), h('button', { class: 'btn', 'aria-label': 'Zoom out', text: '-', on: { click: () => zoom(-1) } }), h('button', { class: 'btn', 'aria-label': 'Fit all points', text: 'o', on: { click: () => { fit(points); draw(); } } })), h('div', { class: 'attr', text: tiles ? '© OpenStreetMap contributors' : 'No basemap bundled: latitude/longitude grid' }));
  };
  const name = h('input', { class: 'input', placeholder: 'Name of the organisation, place or event' });
  const lat = h('input', { class: 'input', placeholder: 'Latitude, e.g. 48.8584', inputmode: 'decimal' });
  const lon = h('input', { class: 'input', placeholder: 'Longitude, e.g. 2.2945', inputmode: 'decimal' });
  const kind = h('select', { class: 'select' }, ['organization', 'event', 'place'].map((k) => h('option', { value: k, text: k })));
  const src = h('input', { class: 'input', placeholder: 'Public source address' });
  const note = h('input', { class: 'input', placeholder: 'Or describe the public source' });
  const attest = h('input', { type: 'checkbox' });
  root.append(h('div', { class: 'grid' },
    points.length ? h('section', { class: 'panel' }, h('h3', {}, h('span', { text: `Sourced locations (${points.length})` })), h('div', { class: 'body' }, wrap, h('p', { class: 'note', text: `${tiles ? 'OpenStreetMap tiles are ON: the tiles you view are requested from tile.openstreetmap.org.' : 'No basemap is bundled, so points sit on a latitude/longitude grid. Tiles can be enabled in Settings (this contacts tile.openstreetmap.org).'} Drag to pan; wheel or + / - to zoom. Only public locations of organisations, places and events with a recorded source are plotted. Photo GPS, IP-address locations and people are never plotted.` }))) : empty('No sourced locations yet. A location appears when a saved source gives coordinates for an organisation, place or event (for example a Wikipedia article or a page\'s structured data), or when you add one below with its public source.'),
    points.length ? panel('Locations', h('div', {}, points.map((p) => h('div', { class: 'row click', on: { click: () => showPoint(p) } }, badge(p.kind, 'acc'), h('div', { class: 'main' }, h('span', { class: 't', text: p.name }), h('span', { class: 'm', text: `${p.lat.toFixed(4)}, ${p.lon.toFixed(4)} - ${p.basis}` })))))) : null,
    S.data.active ? panel('Add a sourced location', h('div', { class: 'body' }, h('label', { class: 'f' }, 'Name', name), h('div', { class: 'grid cols2' }, h('label', { class: 'f' }, 'Latitude', lat), h('label', { class: 'f' }, 'Longitude', lon)), h('label', { class: 'f' }, 'Type', kind), h('label', { class: 'f' }, 'Source', src, note),
      h('label', { class: 'chk' }, attest, h('span', { text: 'This is the public location of an organisation, place or event. It is not where a private person lives or is.' })),
      h('button', { class: 'btn primary', text: 'Add location', on: { click: () => act(() => api('POST', '/api/location', { name: name.value, lat: lat.value, lon: lon.value, kind: kind.value, sourceUrl: src.value, sourceNote: note.value, attest: attest.checked }), 'Location added.') } }))) : null));
  if (points.length) draw();
}
