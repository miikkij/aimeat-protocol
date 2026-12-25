/**
 * @file atelier/model-proposals.js
 * @description What an AI or an agent proposes, for a person to accept, correct or reject. The proposals of
 *   a data model are in no other list and in no sum (AIMEAT.data, model-origin.js); this is where they are
 *   seen. Every field a proposal has is shown with who proposed it and from what, a proposed change says
 *   what stands now and what would stand, and several are accepted at once.
 *
 *   It stands on the page only while something waits.
 * @parts proposals root · group · title · changes · change
 * @use proposals act · list · status
 * @tokens proposals --ak-records-gap · --ak-records-pad-y
 * @fork proposals Do not fork it for a look: set `look` or `layout`. It is records() of `model.<kind>.proposals`, so for another shape give that collection to any component.
 * @structure proposals(spec) → { el, set, destroy }
 * @usage
 *   await model.cost.propose(answer.costs, { by: 'ai', source: 'receipt.jpg' });
 *   AIMEAT.atelier.proposals({ target: '#new', from: model.cost });
 * @version-history
 *   v0.81.0 — 2026-12-25 — Initial.
 */
import { el } from './dom.js';
import { isCollection } from './model-bind.js';
import { boundQueue } from './model-waits.js';
import { tb } from './model-i18n.js';

/** Every field of the kind, in the model's order: a person accepts what they have seen. @param {any} col */
function everyField(col) {
  const show = function (/** @type {string} */ n) {
    // A proposed change says its fields as before and after, so they are not repeated here.
    return { from: n, show: function (/** @type {any} */ rec) { return rec.origin && rec.origin.of ? '' : col.text(rec, n); } };
  };
  const names = Object.keys(col.fields).filter(function (n) { return n !== col.title && col.fields[n].type !== 'picture'; });
  const picture = Object.keys(col.fields).find(function (n) { return col.fields[n].type === 'picture'; });
  return Object.assign({ title: col.title, more: names.map(show) }, picture ? { picture: picture } : {});
}

/** What a proposed change would change, or null for a new record. @param {any} kind @param {any} rec */
function changesNode(kind, rec) {
  if (!rec.origin || !rec.origin.of || !kind.stored.has(String(rec.id))) return null;
  const all = kind.changesOf(rec);
  if (!all.length) return null;
  return el('dl', { class: 'ak-changes', 'data-ak-part': 'changes' }, all.map(function (/** @type {any} */ c) {
    return el('div', { class: 'ak-changes__one', 'data-ak-part': 'change', 'data-ak-field': c.field }, [
      el('dt', {}, c.label),
      el('dd', {}, [c.before ? el('del', {}, c.before) : null, c.before ? ' → ' : null, el('ins', {}, c.after)].filter(Boolean)),
    ]);
  }));
}

/**
 * The proposals of one kind or of several.
 * @param {{
 *   target?: string|Element, from: any, actions?: any[], fields?: any, layout?: 'rows'|'cards'|'table', bulk?: boolean|any[],
 *   title?: string, onCount?: (n: number) => void, with?: any[], look?: string, parts?: Record<string, any>,
 * }} spec  `from` is a collection of AIMEAT.data.model() or a list of them, or of `{ from, title, fields, actions }`.
 *   `actions` are 'accept', 'edit' (the person corrects it and it is accepted) and 'reject', all three unless
 *   said. `fields` are records()'s own; left out, every field is shown. `onCount(n)` hears how many wait
 * @returns {{ el: HTMLElement, set: (patch: Record<string, any>) => void, destroy: () => void }}
 */
export function proposals(spec) {
  /** @param {any} conf */
  const bind = function (conf) {
    const given = Array.isArray(conf.from) ? conf.from : [conf.from];
    const sources = given.map(function (/** @type {any} */ g) {
      const one = isCollection(g) ? { from: g } : g;
      const kind = one.from;
      if (!isCollection(kind) || !kind.proposals) { console.warn('aimeat-atelier: proposals({ from }) takes a collection of AIMEAT.data.model(), such as model.cost'); return null; }
      if (!(kind.raw.writers || []).some(function (/** @type {string} */ w) { return w !== 'person'; })) console.warn('aimeat-atelier: "' + kind.name + '" does not say that an AI or an agent writes it, so nothing is proposed. Add "writers": ["person", "ai"] to it in the aimeat-model block.');
      const actions = one.actions || conf.actions || ['accept', 'edit', 'reject'];
      return Object.assign({ layout: conf.layout || 'rows', mark: 'none', onPick: null }, one, {
        from: kind.proposals, title: one.title || conf.title || tb('proposed', { what: kind.label }), fields: one.fields || conf.fields || everyField(kind),
        actions: actions, origin: true,
        bulk: conf.bulk === false ? undefined : Array.isArray(conf.bulk) ? conf.bulk : ['accept', 'reject'],
        parts: Object.assign({ extra: function (/** @type {any} */ rec) { return changesNode(kind, rec); } }, conf.parts, one.parts),
      });
    }).filter(Boolean);
    return Object.assign({}, conf, { from: sources, title: undefined, empty: false });
  };
  const conf = Object.assign({}, spec);
  const inner = boundQueue(bind(conf));
  inner.el.classList.add('ak-proposals');
  return {
    el: inner.el,
    set(patch) { Object.assign(conf, patch || {}); inner.set(bind(conf)); },
    destroy() { inner.destroy(); },
  };
}
