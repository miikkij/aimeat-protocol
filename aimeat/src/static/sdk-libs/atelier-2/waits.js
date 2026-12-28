/**
 * @file atelier-2/waits.js
 * @description What of an app's records waits for a person: a step that only a person takes, a proposal of an
 *   AI, and a condition the model gives the tone of a warning or an error. The overview of one project and the
 *   page of all projects ask the same functions, so both say the same.
 *
 *   A step only a person takes counts while the record can take it now. One with the tone "quiet" or "danger"
 *   is something a person may do, such as opening a finished task again, so it waits for nobody.
 *   A step with `"for": "asked"` waits only for the person that field names, and for everybody while it is empty. The
 *   others may still take it: this says whom the page asks, and refuses nobody.
 *   What the step before it wrote stands on the row beside the button, so nobody confirms a decision or approves a
 *   result without seeing it.
 * @structure ASKING · personStep(col, rec) · askedOf(col) · broughtBy(col, rec) · asks(col, rec) · waitOf(col, rec) · hasPersonSteps(col) ·
 *   takesProposals(col) · holderOf(col) · asksOf(move)
 * @usage const w = waitOf(model.task, rec); if (w) show(w.word, w.tone);
 * @version-history
 *   v2.0.1 — 2026-12-28 — broughtBy(): the words that a waiting step is about. A step may wait for one named person (`for`).
 *   v2.0.0 — 2026-12-28 — Initial.
 */
import { stageField } from '../atelier/model-steps.js';
import { t2, isMine } from './words.js';

/** The tones of a condition that asks for something. */
export const ASKING = ['err', 'warn'];

const waited = (/** @type {any} */ m) => m.by === 'person' && m.tone !== 'quiet' && m.tone !== 'danger';

/** Whether the step waits for the signed-in person: it names nobody, or them. @param {any} m @param {any} rec */
const forMe = (m, rec) => !m.for || !rec[m.for] || isMine(rec[m.for]);

/** The step of the record that waits for the signed-in person, or undefined. @param {any} col @param {any} rec */
export function personStep(col, rec) { return col.moves(rec).find(function (/** @type {any} */ m) { return waited(m) && forMe(m, rec); }); }

/** The field that names whom a step waits for, or ''. @param {any} col @returns {string} */
export function askedOf(col) {
  const m = col.moves().find(function (/** @type {any} */ x) { return x.for; });
  if (m && !col.fields[m.for]) console.warn('[aimeat-atelier] the step "' + m.id + '" of ' + col.name + ' is "for": "' + m.for + '", and the kind has no such field');
  return m && col.fields[m.for] ? m.for : '';
}

/** Whether the kind has steps that wait for a person at all. @param {any} col */
export function hasPersonSteps(col) { return col.moves().some(waited); }

/** The first condition of the record that asks for something, or undefined. @param {any} col @param {any} rec */
export function asks(col, rec) { return col.conditions.find(function (/** @type {any} */ c) { return ASKING.includes(c.tone) && col.is(rec, c.id); }); }

/** The fields a step asks for, each a name or `{ name, required }` in the block. @param {any} m @returns {{ name: string, must: boolean }[]} */
export function asksOf(m) { return (m.ask || []).map(function (/** @type {any} */ a) { return a && typeof a === 'object' ? { name: String(a.name), must: a.required === true } : { name: String(a), must: false }; }); }

/** How much of a long text stands on a row; the record itself shows all of it. */
const BROUGHT_MAX = 320;
/** The field types whose words a row can show. */
const WORDS = ['text', 'longtext', 'markdown'];

/**
 * What the steps that lead to the record's state asked and the record now holds: "Answer: At most 2 000 euros".
 * This is what the next step confirms, approves or answers. '' when they brought no words.
 * @param {any} col @param {any} rec @returns {string}
 */
export function broughtBy(col, rec) {
  const stage = stageField(col);
  if (!stage) return '';
  const now = rec[stage] ?? col.fields[stage].default;
  const names = new Set(col.moves().filter(function (/** @type {any} */ m) { return m.field === stage && m.to === now; }).flatMap(function (/** @type {any} */ m) { return asksOf(m).map(function (a) { return a.name; }); }));
  const said = Array.from(names).filter(function (n) { return col.fields[n] && WORDS.includes(col.fields[n].type) && rec[n]; }).map(function (n) {
    // Cut first: only the start is shown, and the marks of a very long text would hold the page up.
    const raw = String(col.text(rec, n)).trimStart().slice(0, BROUGHT_MAX * 4);
    // A row has no headings or bold: their marks would only be in the way.
    const text = (col.fields[n].type === 'markdown' ? raw.replace(/^[ \t]*(#+|>)[ \t]+/gm, '').replace(/\*\*/g, '') : raw).replace(/\s+/g, ' ').trim();
    return col.fields[n].label + ': ' + text;
  }).join(' · ');
  return said.length > BROUGHT_MAX ? said.slice(0, BROUGHT_MAX).trimEnd() + '…' : said;
}

/** Whether an AI or an agent proposes records of the kind for a person to accept. @param {any} col */
export function takesProposals(col) { return (col.raw.tools || []).includes('propose') && (col.raw.writers || []).some(function (/** @type {string} */ w) { return w !== 'person'; }); }

/** Why the record waits for a person: `{ word, tone }`, or null. @param {any} col @param {any} rec @returns {{ word: string, tone: string }|null} */
export function waitOf(col, rec) {
  if (rec.origin && rec.origin.proposed) return { word: t2('proposedWord'), tone: 'warn' };
  const c = asks(col, rec);
  if (c) return { word: c.label, tone: c.tone };
  const step = personStep(col, rec);
  return step ? { word: step.label, tone: 'warn' } : null;
}

/** The field that says whose a record is: the one a step fills with "me", else the first person field. @param {any} col */
export function holderOf(col) {
  const taken = col.moves().map(function (/** @type {any} */ m) { return Object.keys(m.set || {}).find(function (n) { return m.set[n] === 'me'; }); }).find(Boolean);
  return taken || Object.keys(col.fields).find(function (n) { return col.fields[n].type === 'person'; }) || '';
}
