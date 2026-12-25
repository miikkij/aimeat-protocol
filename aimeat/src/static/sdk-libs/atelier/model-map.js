/**
 * @file atelier/model-map.js
 * @description The map of a data model: a pin for each record that has a place, in the tone the model gives
 *   it. A place is two number fields. The view stays where the person moved it while the records change, pins
 *   that would lie on each other are gathered, and with `add` a new record gets its place by a press.
 * @structure boundMap(spec, draw)
 * @usage AIMEAT.atelier.map({ target: '#map', from: model.site, fields: { lat: 'lat', lon: 'lon' }, add: true });
 * @version-history
 *   v0.81.0 — 2026-12-25 — `onPick: 'select'` and the chosen pin.
 *   v0.80.0 — 2026-12-25 — Initial (wish-atelier-taso-2-loputkin-komponentit-lukevat-tietomallia-1-9-).
 */
import { el, resolve } from './dom.js';
import { chosenId, follow, pick, standIn, toneBy } from './model-bind.js';
import { records } from './records.js';
import { dialog } from './dialog.js';
import { editRecord } from './model-form.js';
import { openRecord } from './detail.js';
import { tb } from './model-i18n.js';

/** The names an app gives the two numbers of a place. */
const LAT = ['lat', 'latitude'];
const LON = ['lon', 'lng', 'long', 'longitude'];
/** A place to five decimals is a metre, and a longer number only fills the form. @param {number} n */
const metre = (n) => Math.round(n * 1e5) / 1e5;

/**
 * @param {any} spec  map()'s own, with `from`, `where` and `fields` ({ lat, lon, title, mark }; the two numbers are
 *   found by the names lat and lon). `mark` is a field or a function for a short text in place of the pin, `tone`
 *   as in calendar(), `areas` a list or a function of the records, `actions` for the opened record, and
 *   `add` offers a new record whose place is pressed on the map
 * @param {(spec: any) => any} draw  the map that takes `data`
 */
export function boundMap(spec, draw) {
  const conf = Object.assign({}, spec);
  const col = conf.from;
  const f = Object.assign({}, conf.fields);
  const found = function (/** @type {string[]} */ names) { return Object.keys(col.fields).find(function (n) { return names.indexOf(n.toLowerCase()) >= 0; }); };
  f.lat = f.lat || found(LAT);
  f.lon = f.lon || found(LON);
  if (!col.fields[f.lat] || !col.fields[f.lon]) console.warn('aimeat-atelier: map({ from }) needs two number fields for the place: fields: { lat, lon }');
  const root = el('div', { class: 'ak-bound ak-bound--stack' });
  if (conf.look) root.setAttribute('data-ak-look', conf.look);
  if (conf.target) resolve(conf.target).appendChild(root);
  let placing = false;
  /** @type {any} */
  let waits = null;

  const said = el('p', { class: 'ak-mapadd__said', role: 'status' });
  const own = conf.add && typeof conf.add === 'object' ? conf.add : {};
  const button = el('button', { type: 'button', class: 'ak-btn ak-btn--primary', 'data-ak-act': 'add', 'data-ak-noguard': true, on: { click: function () { place(!placing); } } });
  const word = own.label || (typeof conf.add === 'string' ? conf.add : '') || tb('add');
  const tools = el('div', { class: 'ak-records__tools ak-mapadd' }, [said, button]);
  function place(/** @type {boolean} */ on) {
    placing = on;
    button.textContent = on ? tb('leave') : word;
    said.textContent = on ? tb('placeHere') : '';
    root.classList.toggle('is-placing', on);
  }
  if (conf.add) root.appendChild(tools);

  function data() {
    const tone = toneBy(col, conf.tone, ' ');
    const rows = col.items({ where: conf.where });
    return {
      center: conf.center,
      markers: rows.filter(function (/** @type {any} */ r) { return typeof r[f.lat] === 'number' && typeof r[f.lon] === 'number'; }).map(function (/** @type {any} */ r) {
        return {
          lat: r[f.lat], lon: r[f.lon], rec: r, chosen: chosenId(col) === String(r.id), tone: tone(r).trim() || undefined,
          label: (typeof f.title === 'function' ? f.title(r) : col.text(r, f.title || col.title)) || col.label,
          mark: !f.mark ? undefined : typeof f.mark === 'function' ? f.mark(r) : col.text(r, f.mark),
        };
      }),
      areas: typeof conf.areas === 'function' ? conf.areas(rows) : conf.areas,
    };
  }
  const open = function (/** @type {any} */ rec) { if (conf.onPick === 'select') pick(col, rec); else if (conf.onPick) conf.onPick(rec); else openRecord(col, col.get(rec.id) || rec, { actions: conf.actions || ['moves', 'edit', 'remove'], related: conf.related }); };

  const world = draw(Object.assign({ group: true }, conf, {
    target: root, data: data(), keepView: true, popup: false,
    onPick: function (/** @type {any} */ m, /** @type {any[]} */ all) {
      if (all.length < 2) { open(m.rec); return; }
      // Several at one and the same place are listed, and each opens from there.
      const ids = all.map(function (x) { return x.rec.id; });
      /** @type {any} */
      let list = null;
      const box = dialog({ title: tb('points', { n: all.length }), size: 'roomy',
        body: function (host) { list = records({ target: host, from: col, where: function (/** @type {any} */ r) { return ids.indexOf(r.id) >= 0; }, actions: conf.actions, onPick: conf.onPick === 'select' ? function (/** @type {any} */ r) { pick(col, r); box.close('picked'); } : 'open' }); },
        onClose: function () { if (list) list.destroy(); } });
    },
    onPlace: conf.add ? function (/** @type {{ lat: number, lon: number }} */ at) {
      if (!placing) return;
      place(false);
      const asked = own.fields || col.formFields || Object.keys(col.fields).filter(function (n) { return !col.fields[n].readonly; });
      editRecord(col, null, Object.assign({ title: own.label }, own, {
        // The place came from the map, so the form does not ask it again as two numbers.
        fields: asked.filter(function (/** @type {any} */ x) { return [f.lat, f.lon].indexOf(x.name || x) < 0; }),
        values: Object.assign({}, own.values, { [f.lat]: metre(at.lat), [f.lon]: metre(at.lon) }),
      }));
    } : undefined,
  }));

  function paint() {
    if (waits) { waits.destroy(); waits = null; }
    const ready = col.state === 'ready';
    world.el.hidden = !ready;
    tools.hidden = !ready;
    // An empty map is still a map: the first place is put on it.
    if (ready) world.set({ data: data() }); else waits = standIn(col, root, conf.empty);
  }
  place(false);
  const off = follow(col, paint, conf.with, root);
  paint();
  return {
    el: root,
    set: function (/** @type {any} */ patch) { Object.assign(conf, patch || {}); off.lift(); Object.assign(f, conf.fields); paint(); },
    destroy: function () { off(); if (waits) waits.destroy(); world.destroy(); root.remove(); },
  };
}
