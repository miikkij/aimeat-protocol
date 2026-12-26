/**
 * @file atelier/model-board.js
 * @description The board of a data model: a column for each value of a choice field, or for each record a
 *   ref field points at, and a card for each record. A card that is moved is saved at once with an Undo.
 *
 *   WHERE A CARD MAY GO comes from the model. A choice field that declares `moves` allows those and no
 *   others, asks what a move asks, and stores what it sets; without `moves` a card goes anywhere. A move
 *   the rules refuse brings the card back and says why.
 *
 *   ON A PHONE a card is pressed open, and the moves it can make are buttons there.
 * @structure boundKanban(spec, draw)
 * @usage AIMEAT.atelier.kanban({ target: '#work', from: model.task, by: 'state', fields: { sub: 'who' }, add: true });
 * @version-history
 *   v0.83.1 — 2026-12-26 — A ref to a record of a public kind finds its column by the id the record is listed under.
 *   v0.82.0 — 2026-12-25 — The first 30 cards of a column are drawn, and a button shows the next ones (`page`); the badge has
 *     the tone the model gives it.
 *   v0.81.0 — 2026-12-25 — `onPick: 'select'` and the chosen card.
 *   v0.80.0 — 2026-12-25 — Initial (wish-atelier-taso-2-loputkin-komponentit-lukevat-tietomallia-1-9-).
 */
import { el } from './dom.js';
import { drawn } from './model-host.js';
import { boundActions, chosenId, pick, toneBy } from './model-bind.js';
import { stageField } from './model-steps.js';
import { addButton } from './fact-parts.js';
import { actionFault, tr } from './records-i18n.js';
import { editRecord } from './model-form.js';
import { openRecord } from './detail.js';
import { toast } from './parts-ui.js';
import { tb } from './model-i18n.js';
import { moreButton, pageSize, partOf } from './model-more.js';

/** The column of the records that hold nothing in the field: a column needs an id. */
const NONE = '-';
/** How many cards of a column are drawn at first. */
const PAGE = 30;

/**
 * @param {any} spec  kanban()'s own, with `from`, `where`, `sort`, `by` (the field of the columns), `columns`
 *   (their values, when not all are shown), `fields` ({ title, sub, badge }: a name each, and `badge` also a
 *   condition or a list as in records()), `tone`, `page` (how many cards of a column are drawn at first: 30, `false` for all), `actions` for the opened record and `add`
 * @param {(spec: any) => any} draw  the board that takes `data`
 */
export function boundKanban(spec, draw) {
  const conf = Object.assign({}, spec);
  const col = conf.from;
  const by = function () { return conf.by && col.fields[conf.by] ? conf.by : stageField(col, conf.by); };
  const keyOf = function (/** @type {any} */ rec) {
    const v = rec[by()];
    if (v == null || v === '') return NONE;
    const def = col.fields[by()];
    return def && def.type === 'ref' ? col.model[def.to].idOf(v) : String(v);
  };

  /** How many cards each column draws, and the cards moved or added here, which are drawn wherever they stand. @type {Map<string, number>} */
  const drawnTo = new Map();
  const kept = new Set();

  function columns(/** @type {any[]} */ rows) {
    const def = col.fields[by()];
    if (!def) { console.warn('aimeat-atelier: a board needs `by`, a choice or a ref field of ' + col.name); return []; }
    // Beside toned columns, one without a tone is the ordinary one.
    const toned = (def.options || []).some(function (/** @type {any} */ o) { return o.tone; });
    let all = def.type === 'choice' ? def.options.map(function (/** @type {any} */ o) { return { id: String(o.value), label: o.label, tone: o.tone || (toned ? 'quiet' : undefined) }; })
      : def.type === 'ref' ? col.model[def.to].items({ sort: col.model[def.to].title }).map(function (/** @type {any} */ r) { return { id: String(r.id), label: col.model[def.to].text(r, col.model[def.to].title) }; })
        : Array.from(new Set(rows.map(keyOf))).filter(function (k) { return k !== NONE; }).sort().map(function (k) { return { id: k, label: k }; });
    if (conf.columns) all = conf.columns.map(function (/** @type {string} */ id) { return all.find(function (/** @type {any} */ c) { return c.id === String(id); }); }).filter(Boolean);
    if (rows.some(function (r) { return keyOf(r) === NONE; })) all.unshift({ id: NONE, label: tb('none') });
    return all;
  }

  /** Whether the model says itself how this field moves. */
  const declared = function () { return col.moves().some(function (/** @type {any} */ m) { return m.field === by(); }); };
  const openers = { edit: function (/** @type {any} */ r, /** @type {any} */ o) { editRecord(col, r, o); }, open: function (/** @type {any} */ r, /** @type {any} */ o) { openRecord(col, r, o || undefined); } };

  /** Every step to another column as an action, whether the model declares it or any is allowed. */
  function steps() {
    const own = by();
    if (declared()) return ['moves'];
    return columns(col.items({ where: conf.where })).filter(function (/** @type {any} */ c) { return c.id !== NONE; }).map(function (/** @type {any} */ c) {
      return { id: 'to-' + c.id, label: tb('moveTo', { to: c.label }), tone: 'quiet', to: c.id, set: { [own]: c.id }, when: function (/** @type {any} */ rec) { return keyOf(rec) !== c.id; } };
    });
  }
  /** The action that takes this record to that column, or null. */
  function stepTo(/** @type {any} */ rec, /** @type {string} */ to) {
    const own = by();
    return boundActions(col, steps(), openers).find(function (/** @type {any} */ a) {
      return (a.move ? a.move.field === own && String(a.move.to) === to : a.to === to) && (!a.when || a.when(rec));
    }) || null;
  }
  const back = function () { const b = board.inner(); if (b) b.set(read()); };

  async function move(/** @type {string} */ id, /** @type {string} */ to) {
    const rec = col.get(id);
    const a = rec && stepTo(rec, to);
    if (!a) { back(); return; }
    kept.add(id);
    try {
      if (await a.run(rec) === false) { back(); return; }
      const c = columns([]).find(function (/** @type {any} */ x) { return x.id === to; });
      const said = typeof a.done === 'function' ? a.done(rec) : a.done;
      toast({ title: said || tb('moved', { to: c ? c.label : to }), tone: 'ok', action: !a.undo ? undefined : { label: tr('undo'), onPick: function () {
        Promise.resolve(a.undo(rec)).catch(function (/** @type {any} */ e) { toast({ title: actionFault('kanban', a.id, e), tone: 'err' }); });
      } } });
    } catch (e) {
      back();
      toast({ title: actionFault('kanban', a.id, e), tone: 'err' });
    }
  }

  function read() {
    const f = conf.fields || {};
    const tone = toneBy(col, conf.tone || function () { return ''; }, ' ');
    const rows = col.items({ where: conf.where, sort: conf.sort });
    const cols = columns(rows);
    const words = function (/** @type {any} */ rec, /** @type {any} */ name) {
      return typeof name === 'function' ? name(rec) : [].concat(name || []).map(function (n) { return col.text(rec, n); }).filter(Boolean).join(', ');
    };
    const usual = pageSize(conf.page, PAGE);
    const here = chosenId(col);
    /** @type {any[]} */
    const cards = [];
    cols.forEach(function (/** @type {any} */ c) {
      const all = rows.filter(function (/** @type {any} */ rec) { return keyOf(rec) === c.id; });
      const part = partOf(all, drawnTo.get(c.id) || usual, function (/** @type {any} */ rec) { const id = String(rec.id); return id === here || kept.has(id); });
      c.count = all.length;
      c.left = part.left;
      cards.push.apply(cards, part.rows);
    });
    return { data: { columns: cols, cards: cards.map(function (/** @type {any} */ rec) {
      const s = f.badge ? col.sign(rec, f.badge) : null;
      return { id: String(rec.id), column: keyOf(rec), title: words(rec, f.title || col.title) || col.label, sub: words(rec, f.sub) || undefined, badge: s ? s.text : undefined, badgeTone: (s && s.tone) || undefined, chosen: chosenId(col) === String(rec.id), tone: tone(rec).trim() || undefined, rec: rec };
    }) } };
  }

  const board = drawn(conf, [col], {
    read: function () { const d = read(); return d.data.columns.length ? d : null; },
    make: function (given, host) {
      if (conf.add) host.appendChild(el('div', { class: 'ak-records__tools' }, addButton(col, conf.add, { cls: 'ak-btn--primary', saved: function (/** @type {any} */ made) { if (made && made.id) { kept.add(String(made.id)); back(); } } })));
      const made = draw(Object.assign({}, conf, given, {
        target: host,
        parts: Object.assign({ colfoot: function (/** @type {any} */ c) {
          if (!c.left) return null;
          const more = moreButton(function () { const n = pageSize(conf.page, PAGE); drawnTo.set(c.id, (drawnTo.get(c.id) || n) + n); back(); });
          more.set(c.left);
          return more.el;
        } }, conf.parts),
        mayMove: function (/** @type {any} */ card, /** @type {string} */ to) { const rec = col.get(card.id); return !!rec && col.owns(rec) && !!stepTo(rec, to); },
        onMove: conf.readonly ? undefined : move,
        onOpen: conf.onPick === 'select' ? function (/** @type {any} */ card) { pick(col, card.rec); } : conf.onOpen ? function (/** @type {any} */ card) { conf.onOpen(card.rec); } : function (/** @type {any} */ card) {
          const rec = col.get(card.id);
          if (rec) openRecord(col, rec, { fields: conf.shows, related: conf.related, actions: conf.actions || (conf.readonly ? [] : steps().concat('edit', 'remove')) });
        },
      }));
      return { set: made.set, destroy: function () { made.destroy(); while (host.firstChild) host.removeChild(host.firstChild); } };
    },
  });
  return board;
}
