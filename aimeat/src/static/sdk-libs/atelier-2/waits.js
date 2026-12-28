/**
 * @file atelier-2/waits.js
 * @description What of an app's records waits for a person: a step that only a person takes, a proposal of an
 *   AI, and a condition the model gives the tone of a warning or an error. The overview of one project and the
 *   page of all projects ask the same functions, so both say the same.
 *
 *   A step only a person takes counts while the record can take it now. One with the tone "quiet" or "danger"
 *   is something a person may do, such as opening a finished task again, so it waits for nobody.
 * @structure ASKING · personStep(col, rec) · asks(col, rec) · waitOf(col, rec) · hasPersonSteps(col) ·
 *   takesProposals(col) · holderOf(col) · asksOf(move)
 * @usage const w = waitOf(model.task, rec); if (w) show(w.word, w.tone);
 * @version-history
 *   v2.0.0 — 2026-12-28 — Initial.
 */
import { t2 } from './words.js';

/** The tones of a condition that asks for something. */
export const ASKING = ['err', 'warn'];

const waited = (/** @type {any} */ m) => m.by === 'person' && m.tone !== 'quiet' && m.tone !== 'danger';

/** The step of the record that waits for a person, or undefined. @param {any} col @param {any} rec */
export function personStep(col, rec) { return col.moves(rec).find(waited); }

/** Whether the kind has steps that wait for a person at all. @param {any} col */
export function hasPersonSteps(col) { return col.moves().some(waited); }

/** The first condition of the record that asks for something, or undefined. @param {any} col @param {any} rec */
export function asks(col, rec) { return col.conditions.find(function (/** @type {any} */ c) { return ASKING.includes(c.tone) && col.is(rec, c.id); }); }

/** The fields a step asks for, each a name or `{ name, required }` in the block. @param {any} m @returns {{ name: string, must: boolean }[]} */
export function asksOf(m) { return (m.ask || []).map(function (/** @type {any} */ a) { return a && typeof a === 'object' ? { name: String(a.name), must: a.required === true } : { name: String(a), must: false }; }); }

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
