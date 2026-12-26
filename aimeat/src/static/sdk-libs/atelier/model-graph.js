/**
 * @file atelier/model-graph.js
 * @description The relations of a data model as a diagram. The records are the nodes and the ref fields
 *   between them are the lines, so the app names the kinds and draws nothing. Records that only connect
 *   two others, such as a loan between a thing and a person, become lines with `between`.
 *
 *   The places are worked out once and the same way every time: the same records stand in the same places
 *   on every device, and nothing moves while it is looked at.
 * @structure layout(nodes, edges) → { nodes with x and y, frame } · boundGraph(spec, draw)
 * @usage AIMEAT.atelier.graph({ target: '#who', from: [{ from: model.item }, { from: model.loan, between: ['item', 'who'] }] });
 * @version-history
 *   v0.83.1 — 2026-12-26 — A ref to a record of a public kind leads to the id the record is listed under.
 *   v0.81.0 — 2026-12-25 — `onPick: 'select'` and the chosen node.
 *   v0.80.0 — 2026-12-25 — Initial (wish-atelier-taso-2-loputkin-komponentit-lukevat-tietomallia-1-9-).
 */
import { drawn } from './model-host.js';
import { chosenId, pick, toneBy } from './model-bind.js';
import { sourcesOf } from './model-waits.js';
import { pillWidth } from './graph.js';
import { openRecord } from './detail.js';

/** The most nodes one diagram draws; more than this is not read as a picture. */
const MOST = 160;
/** The frame up to this many nodes; past it the frame grows with them. */
const FEW = 12;
const FRAME = { width: 720, height: 420 };
const ROUNDS = 260;
/** The room a node keeps round itself, beside the width of its name. */
const ROOM = { x: 18, y: 16 };
const PILL_H = 34;

/**
 * A place for every node: neighbours near each other, the rest apart, and no name on another.
 * @param {{ id: string, label: string }[]} nodes @param {{ from: string, to: string }[]} edges
 * @returns {{ nodes: any[], frame: { width: number, height: number } }}
 */
export function layout(nodes, edges) {
  const n = nodes.length;
  const grow = Math.max(1, Math.sqrt(n / FEW));
  const frame = { width: Math.round(FRAME.width * grow), height: Math.round(FRAME.height * grow) };
  const index = new Map(nodes.map(function (x, i) { return [x.id, i]; }));
  const lines = edges.map(function (e) { return [index.get(e.from), index.get(e.to)]; }).filter(function (p) { return p[0] !== undefined && p[1] !== undefined && p[0] !== p[1]; });
  // The start is a sunflower: evenly spread, and the same for the same records.
  const at = nodes.map(function (_x, i) {
    const r = Math.sqrt((i + 0.5) / n);
    const a = i * 2.399963;
    return { x: Math.cos(a) * r, y: Math.sin(a) * r };
  });
  const wide = nodes.map(function (x) { return pillWidth(x.label); });
  // The forces work on an open plane where the whole lies within about one; the frame comes after.
  const ideal = 1 / Math.sqrt(Math.max(n, 1));
  for (let round = 0; round < ROUNDS && n > 1; round++) {
    const heat = (1 - round / ROUNDS) * ideal * 0.35;
    const push = at.map(function () { return { x: 0, y: 0 }; });
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const dx = at[i].x - at[j].x || 1e-4 * (i - j);
        const dy = at[i].y - at[j].y || 1e-4;
        const d2 = Math.max(dx * dx + dy * dy, 1e-4);
        const f = (ideal * ideal) / d2;
        push[i].x += dx * f; push[i].y += dy * f;
        push[j].x -= dx * f; push[j].y -= dy * f;
      }
      // The pull to the middle keeps what has no lines in the picture.
      push[i].x -= at[i].x;
      push[i].y -= at[i].y;
    }
    lines.forEach(function (p) {
      const a = /** @type {number} */ (p[0]);
      const b = /** @type {number} */ (p[1]);
      const dx = at[a].x - at[b].x;
      const dy = at[a].y - at[b].y;
      const f = Math.hypot(dx, dy) / ideal;
      push[a].x -= dx * f; push[a].y -= dy * f;
      push[b].x += dx * f; push[b].y += dy * f;
    });
    at.forEach(function (p, i) {
      const len = Math.max(Math.hypot(push[i].x, push[i].y), 1e-6);
      p.x += (push[i].x / len) * Math.min(len, heat);
      p.y += (push[i].y / len) * Math.min(len, heat);
    });
  }
  // Stretched to the frame, with room at the sides for half a name.
  const widest = Math.max.apply(null, wide.concat(0));
  const fit = function (/** @type {'x'|'y'} */ side, /** @type {number} */ size, /** @type {number} */ edge) {
    const all = at.map(function (p) { return p[side]; });
    const low = Math.min.apply(null, all);
    const span = Math.max.apply(null, all) - low;
    at.forEach(function (p) { p[side] = span > 1e-6 ? edge + ((p[side] - low) / span) * (size - edge * 2) : size / 2; });
  };
  fit('x', frame.width, Math.min(widest / 2 + 12, frame.width / 2 - 4));
  fit('y', frame.height, 46);
  // Names that still lie on each other are moved apart, along the way that is shorter.
  for (let round = 0; round < 300; round++) {
    let hit = false;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const dx = at[i].x - at[j].x;
      const dy = at[i].y - at[j].y;
      const ox = (wide[i] + wide[j]) / 2 + ROOM.x - Math.abs(dx);
      const oy = PILL_H + ROOM.y - Math.abs(dy);
      if (ox <= 0 || oy <= 0) continue;
      hit = true;
      if (oy < ox) { const s = (dy < 0 ? -1 : 1) * oy / 2; at[i].y += s; at[j].y -= s; } else { const s = (dx < 0 ? -1 : 1) * ox / 2; at[i].x += s; at[j].x -= s; }
      [i, j].forEach(function (k) {
        at[k].x = Math.min(Math.max(at[k].x, wide[k] / 2 + 8), frame.width - wide[k] / 2 - 8);
        at[k].y = Math.min(Math.max(at[k].y, 26), frame.height - 26);
      });
    }
    if (!hit) break;
  }
  // graph() takes places from 0 to 100 inside its own margin, so they are given in that measure.
  const padX = Math.min(Math.max(46, widest / 2 + 4), frame.width / 2 - 4);
  return { frame: frame, nodes: nodes.map(function (x, i) {
    return Object.assign({}, x, { x: ((at[i].x - padX) / (frame.width - padX * 2)) * 100, y: ((at[i].y - 46) / (frame.height - 92)) * 100 });
  }) };
}

/**
 * @param {any} spec  graph()'s own, with `from`: a collection, or a list of `{ from, where, title, tone, links, between,
 *   label }`. `links` names the fields that make lines (every ref that points at a kind in the picture); a person,
 *   a choice or a text named there becomes a node of its own. `between: ['item', 'who']` makes the records
 *   lines instead, `label(rec)` its words. A press opens the record with `actions`
 * @param {(spec: any) => any} draw  the graph that takes `data`
 */
export function boundGraph(spec, draw) {
  const conf = Object.assign({}, spec);
  const sources = function () { return sourcesOf(conf) || []; };
  const cols = Array.from(new Set(sources().map(function (/** @type {any} */ s) { return s.from; })));

  function data() {
    /** @type {Map<string, any>} */
    const nodes = new Map();
    /** @type {any[]} */
    const edges = [];
    const kinds = new Map();
    sources().filter(function (/** @type {any} */ s) { return !s.between; }).forEach(function (/** @type {any} */ s) { kinds.set(s.from.name, s); });
    kinds.forEach(function (s) {
      const col = s.from;
      const tone = toneBy(col, s.tone, 'plain');
      col.items({ where: s.where, sort: s.sort }).forEach(function (/** @type {any} */ rec) {
        nodes.set(col.name + '/' + rec.id, { id: col.name + '/' + rec.id, label: (s.title ? s.title(rec) : col.text(rec, col.title)) || col.label, tone: tone(rec), rec: rec, source: s, chosen: chosenId(col) === String(rec.id) });
      });
    });
    /** The node a field leads to; a value that is not a record gets a node of its own. @param {any} col @param {any} rec @param {string} name */
    const end = function (col, rec, name) {
      const def = col.fields[name];
      const v = rec[name];
      if (!def || v == null || v === '') return null;
      if (def.type === 'ref') {
        const id = def.to + '/' + col.model[def.to].idOf(v);
        // A kind that no source names is still drawn when a line leads to it.
        if (!nodes.has(id) && !kinds.has(def.to) && col.text(rec, name)) nodes.set(id, { id: id, label: col.text(rec, name), tone: 'plain', rec: col.model[def.to].get(v), source: { from: col.model[def.to] } });
        return nodes.has(id) ? id : null;
      }
      const id = '=' + name + '/' + v;
      if (!nodes.has(id)) nodes.set(id, { id: id, label: col.text(rec, name), tone: 'accent' });
      return id;
    };
    sources().forEach(function (/** @type {any} */ s) {
      const col = s.from;
      col.items({ where: s.where }).forEach(function (/** @type {any} */ rec) {
        if (s.between) {
          const a = end(col, rec, s.between[0]);
          const b = end(col, rec, s.between[1]);
          if (a && b) edges.push({ from: a, to: b, label: s.label ? s.label(rec) : undefined });
          return;
        }
        const names = s.links || Object.keys(col.fields).filter(function (n) { return col.fields[n].type === 'ref' && kinds.has(col.fields[n].to); });
        names.forEach(function (/** @type {string} */ n) { const b = end(col, rec, n); if (b) edges.push({ from: col.name + '/' + rec.id, to: b }); });
      });
    });
    let all = Array.from(nodes.values());
    if (all.length > MOST) {
      console.warn('aimeat-atelier: ' + all.length + ' nodes are too many to read; the ' + MOST + ' with the most lines are drawn. Give the sources a `where`.');
      const lines = new Map();
      edges.forEach(function (e) { [e.from, e.to].forEach(function (id) { lines.set(id, (lines.get(id) || 0) + 1); }); });
      all = all.slice().sort(function (a, b) { return (lines.get(b.id) || 0) - (lines.get(a.id) || 0); }).slice(0, MOST);
    }
    return { nodes: all, edges: edges };
  }

  let laid = '';
  /** @type {any} */
  let held = null;
  return drawn(conf, cols, {
    read: function () {
      const d = data();
      if (!d.nodes.length) return null;
      // Only another set of names or lines is laid out again: a new tone leaves every place as it is.
      const shape = JSON.stringify([d.nodes.map(function (n) { return [n.id, n.label]; }), d.edges.map(function (e) { return [e.from, e.to]; })]);
      if (shape !== laid) { laid = shape; held = layout(d.nodes, d.edges); }
      const place = new Map(held.nodes.map(function (/** @type {any} */ n) { return [n.id, n]; }));
      return { data: { frame: held.frame, edges: d.edges, nodes: d.nodes.map(function (n) { const p = place.get(n.id); return Object.assign({}, n, { x: p.x, y: p.y }); }) } };
    },
    make: function (given, host) {
      return draw(Object.assign({ zoom: true }, conf, given, { target: host, onPick: function (/** @type {any} */ node) {
        if (conf.onPick === 'select') { if (node.rec) pick(node.source.from, node.rec); return; }
        if (conf.onPick) { conf.onPick(node.rec || node, node); return; }
        if (node.rec) openRecord(node.source.from, node.rec, { actions: node.source.actions, related: node.source.related });
      } }));
    },
  });
}
