/**
 * @file atelier/map.js
 * @description The map — the REAL one: Leaflet over OpenStreetMap tiles, the way this
 *   platform's apps have always been told they may build ("External CDN libraries are OK —
 *   Chart.js, Leaflet"), now as one clean kit component so no app hand-wires it again.
 *   Leaflet is served by this node (/lib/leaflet@1/, BSD-2); the tiles come from
 *   OpenStreetMap with the attribution their licence requires. The chrome is the kit's card
 *   and nothing more; pins and popups ride the look's tokens; dark mode re-tones the tiles.
 *
 *   Data: { markers: [{ label?, lon, lat, tone? }], center?: { lon, lat }, zoom? }.
 *   With two or more markers the view fits them; with one it centres there; with none it
 *   shows center/zoom or the whole world. All motion is the hand's — Leaflet idles silent.
 * @structure map(spec) → { el, set, destroy }
 * @usage
 *   AIMEAT.atelier.map({ target: host, data: { markers: [
 *     { label: 'Espoo office', lon: 24.66, lat: 60.21 } ] } });
 * @version-history
 *   v0.81.0 — 2026-12-25 — `chosen` on a marker: it is marked, drawn on top, and brought into view. The pins
 *     are fitted to the size the map has when it is shown; one that waited for its data showed one pin alone.
 *   v0.80.0 — 2026-12-25 — Areas, an own mark in place of the pin, pins gathered by their number, further
 *     base maps, a press on the map, and the view kept when new data comes. Each only when asked for.
 *   v0.34.0 — 2026-08-29 — Initial (the developer's words: a real map, like the apps already
 *     used — not an abstraction of one).
 */
import { el, clear, resolve, reducedMotion, keepFocus } from './dom.js';
import { NODE_URL } from '../_core/config.js';
import { t } from './i18n.js';
import { skeleton, emptyState } from './state.js';

/** One shared load of Leaflet (script + stylesheet), whoever asks first. */
let leafletPromise = null;
function ensureLeaflet() {
  if (window.L && window.L.map) return Promise.resolve(window.L);
  if (leafletPromise) return leafletPromise;
  leafletPromise = new Promise(function (ok, fail) {
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = NODE_URL + '/lib/leaflet@1/leaflet.css';
    document.head.appendChild(css);
    const s = document.createElement('script');
    s.src = NODE_URL + '/lib/leaflet@1/leaflet.js';
    s.onload = function () { ok(window.L); };
    s.onerror = function () { leafletPromise = null; fail(new Error('leaflet failed to load')); };
    document.head.appendChild(s);
  });
  return leafletPromise;
}

const TONES = ['ok', 'warn', 'err'];
/** Pins nearer than this to each other, in pixels, are gathered when the spec asks for it. */
const GROUP_PX = 40;

/**
 * The map.
 * @param {{
 *   target?: string|Element, title?: string, zoom?: number,
 *   data?: { markers?: Array<{ label?: string, lon: number, lat: number, tone?: string, mark?: string, chosen?: boolean }>,
 *            areas?: Array<{ label?: string, tone?: string, points?: Array<{ lat: number, lon: number }>, lat?: number, lon?: number, radius?: number }>,
 *            center?: { lon: number, lat: number }, zoom?: number }|null,
 *   empty?: { title?: string, hint?: string }, onPick?: (marker: any, all?: any[]) => void, popup?: boolean,
 *   onPlace?: (place: { lat: number, lon: number }) => void, group?: boolean, keepView?: boolean,
 *   layers?: Array<{ label: string, url: string, attribution: string, maxZoom?: number }>,
 * }} spec  `mark` is a short text in place of the pin; an area is an outline (`points`) or a circle with a
 *   `radius` in metres. `group` gathers pins that would lie on each other into one with their number,
 *   `keepView` leaves the view where the person moved it when new data comes, `layers` are further base maps
 *   to choose from, `popup: false` leaves the pin's bubble out, `onPick` also gets every pin gathered in one, and `onPlace` answers a press on the map
 * @returns {{ el: HTMLElement, set: (patch: { data: object|null }) => void, destroy: () => void }}
 */
export function map(spec) {
  const root = el('figure', { class: 'ak-root ak-map' });
  if (spec.target) resolve(spec.target).appendChild(root);
  if (spec.title) root.appendChild(el('figcaption', { class: 'ak-map__title' }, spec.title));
  const stage = el('div', { class: 'ak-map__stage' });
  root.appendChild(stage);
  const wait = skeleton({ target: stage, rows: 3 });

  let destroyed = false;
  let world = null; // { leaflet, layer, pins }
  /** The pins on the map, so that a new zoom can gather them again. */
  let drawnPins = null;
  let fitted = false;
  /** The view was chosen while the map had no size, as in a tab that is not open: it is chosen again when it has one. */
  let blind = false;
  let sizes = null;
  let pending = spec.data === undefined ? null : spec.data;

  ensureLeaflet().then(function (L) {
    if (destroyed) return;
    wait.destroy();
    const leaflet = L.map(stage, { zoomControl: true, attributionControl: true });
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      // The licence's condition, and simple honesty about whose map this is.
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      maxZoom: 19,
    }).addTo(leaflet);
    const layer = L.layerGroup().addTo(leaflet);
    world = { L: L, leaflet: leaflet, layer: layer };
    if (Array.isArray(spec.layers) && spec.layers.length) {
      const base = {};
      leaflet.eachLayer(function (l) { if (l instanceof L.TileLayer) base['OpenStreetMap'] = l; });
      spec.layers.forEach(function (l) { base[l.label] = L.tileLayer(l.url, { attribution: l.attribution, maxZoom: l.maxZoom || 19 }); });
      L.control.layers(base).addTo(leaflet);
    }
    if (spec.onPlace) leaflet.on('click', function (ev) { spec.onPlace({ lat: ev.latlng.lat, lon: ev.latlng.lng }); });
    if (spec.group) leaflet.on('zoomend', function () { if (drawnPins) keepFocus(root, function () { drawPins(drawnPins); }); });
    // A map made in a part that was hidden or narrow has the wrong size until it is told.
    if (typeof ResizeObserver === 'function') {
      sizes = new ResizeObserver(function () { leaflet.invalidateSize({ pan: false }); if (blind && leaflet.getSize().x) render(pending); });
      sizes.observe(stage);
    }
    render(pending);
  }).catch(function () {
    if (destroyed) return;
    wait.destroy();
    emptyState({
      target: stage,
      title: (spec.empty && spec.empty.title) || t('atlasDown'),
      hint: (spec.empty && spec.empty.hint) || '',
    });
  });

  function pinIcon(L, tone, mark, chosen) {
    const cls = TONES.indexOf(tone) >= 0 ? ' ak-map__pin--' + tone : '';
    const wrap = 'ak-map__pinwrap' + (chosen ? ' ak-map__pinwrap--chosen' : '');
    if (mark) {
      // The app's own text goes in as text, never as markup.
      const own = el('span', { class: 'ak-map__own' + (cls ? ' ak-map__own--' + tone : '') }, String(mark).slice(0, 4));
      return L.divIcon({ className: wrap + ' ak-map__pinwrap--own', html: own.outerHTML, iconSize: [34, 34], iconAnchor: [17, 17], popupAnchor: [0, -16] });
    }
    // The icon BOX is the touch target: 24px is WCAG 2.2's floor and the bench's rule.
    return L.divIcon({
      className: wrap,
      html: '<span class="ak-map__pin' + cls + '"></span>',
      iconSize: [26, 32],
      iconAnchor: [13, 30],
      popupAnchor: [0, -28],
    });
  }

  /** Pins that would lie on each other at this zoom, gathered. @param {any[]} markers @returns {any[][]} */
  function gathered(markers) {
    if (!spec.group) return markers.map(function (m) { return [m]; });
    /** @type {{ x: number, y: number, all: any[] }[]} */
    const out = [];
    markers.forEach(function (m) {
      const p = world.leaflet.project([m.lat, m.lon], world.leaflet.getZoom());
      const near = out.find(function (g) { return Math.hypot(g.x - p.x, g.y - p.y) < GROUP_PX; });
      if (near) near.all.push(m); else out.push({ x: p.x, y: p.y, all: [m] });
    });
    return out.map(function (g) { return g.all; });
  }

  /** The place of the pin chosen last. */
  let aimedAt = '';

  function drawPins(markers) {
    drawnPins = markers;
    const L = world.L;
    world.pins = world.pins || L.layerGroup().addTo(world.layer);
    world.pins.clearLayers();
    gathered(markers).forEach(function (all) {
      const m = all[0];
      if (all.length > 1) {
        const many = L.marker([m.lat, m.lon], { icon: pinIcon(L, null, String(all.length), all.some(function (x) { return x.chosen; })), title: all.map(function (x) { return x.label; }).filter(Boolean).slice(0, 5).join(', ') });
        many.on('click', function () {
          const box = L.latLngBounds(all.map(function (x) { return [x.lat, x.lon]; }));
          // Points at one and the same place never come apart, so the first is opened instead.
          if (box.getNorthEast().equals(box.getSouthWest()) || world.leaflet.getZoom() >= 18) { if (spec.onPick) spec.onPick(m, all); } else world.leaflet.fitBounds(box, { padding: [36, 36] });
        });
        many.addTo(world.pins);
        return;
      }
      const pin = L.marker([m.lat, m.lon], { icon: pinIcon(L, m.tone, m.mark, m.chosen), zIndexOffset: m.chosen ? 1000 : 0, title: spec.popup === false ? m.label : undefined, alt: m.label });
      if (m.label && spec.popup !== false) pin.bindPopup(el('span', {}, String(m.label)));
      if (spec.onPick) pin.on('click', function () { spec.onPick(m, [m]); });
      pin.addTo(world.pins);
      if (pin.getElement()) pin.getElement().setAttribute('data-ak-key', [m.label, m.lat, m.lon].join('|'));
    });
  }

  function drawArea(a) {
    const L = world.L;
    const look = { className: 'ak-map__area' + (TONES.indexOf(a.tone) >= 0 ? ' ak-map__area--' + a.tone : '') };
    const shape = Array.isArray(a.points) ? L.polygon(a.points.map(function (p) { return [p.lat, p.lon]; }), look) : L.circle([a.lat, a.lon], Object.assign({ radius: a.radius || 100 }, look));
    if (a.label) shape.bindTooltip(el('span', {}, String(a.label)));
    shape.addTo(world.layer);
    return shape;
  }

  function render(data) {
    if (!world) { pending = data; return; }
    const L = world.L;
    world.layer.clearLayers();
    world.pins = null;
    drawnPins = null;
    const areas = ((data && Array.isArray(data.areas)) ? data.areas : []).map(drawArea);
    const markers = (data && Array.isArray(data.markers)) ? data.markers
      .filter(function (m) { return typeof m.lon === 'number' && typeof m.lat === 'number'; }) : [];
    // New data redraws the pins; the view the person has moved to stays, once there has been something to show.
    if (spec.keepView && fitted) {
      // A pin chosen elsewhere on the page is brought into the map when it is outside it.
      const chosen = markers.find(function (m) { return m.chosen; });
      const at = chosen ? chosen.lat + ' ' + chosen.lon : '';
      if (chosen && at !== aimedAt && !world.leaflet.getBounds().contains([chosen.lat, chosen.lon])) world.leaflet.panTo([chosen.lat, chosen.lon], { animate: !reducedMotion() });
      aimedAt = at;
      drawPins(markers);
      return;
    }
    // A map that was hidden until now measured itself as nothing, and that would fit the pins to the closest zoom.
    world.leaflet.invalidateSize({ pan: false });
    blind = !world.leaflet.getSize().x;
    fitted = !blind && (markers.length > 0 || areas.length > 0);
    if (areas.length) {
      const all = L.latLngBounds(markers.map(function (m) { return [m.lat, m.lon]; }));
      areas.forEach(function (a) { all.extend(a.getBounds()); });
      world.leaflet.fitBounds(all, { padding: [36, 36] });
    } else if (markers.length > 1) {
      world.leaflet.fitBounds(L.latLngBounds(markers.map(function (m) { return [m.lat, m.lon]; })), { padding: [36, 36] });
    } else if (markers.length === 1) {
      world.leaflet.setView([markers[0].lat, markers[0].lon], (data && data.zoom) || spec.zoom || 12);
    } else if (data && data.center) {
      world.leaflet.setView([data.center.lat, data.center.lon], data.zoom || spec.zoom || 10);
    } else {
      world.leaflet.setView([30, 10], 2);
    }
    drawPins(markers);
  }

  return {
    el: root,
    set: function (patch) {
      if (!patch || !('data' in patch)) return;
      pending = patch.data;
      keepFocus(root, function () { render(patch.data); });
    },
    destroy: function () {
      destroyed = true;
      if (sizes) sizes.disconnect();
      if (world) world.leaflet.remove();
      root.remove();
      clear(stage);
    },
  };
}
