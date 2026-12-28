/**
 * @file data/model-origin.js
 * @description Who wrote a record, from what, and who checked it, and what an AI or an agent proposes
 *   before a person accepts it. A kind takes part when it declares who may write it:
 *   `"writers": ["person", "ai", "agent"]`. Any other kind is stored exactly as before.
 *
 *   THE RECORD KEEPS IT UNDER ONE KEY, `origin`: { by, who, at, source, checked: { who, at },
 *   changed: { by, who, at, source }, proposed: true, of: '<id>' }. The first author stays; `changed` is the
 *   last change made by somebody else.
 *
 *   A PROPOSAL IS A RECORD THAT NO LIST SHOWS. It has `proposed`, and with `of` it proposes a change of the
 *   record of that id and holds only the fields it would change. It may be incomplete: the model's checks
 *   and the app's rule run when a person accepts it.
 *
 *   THE ORIGIN IS MADE FROM THE RECORD AS STORED NOW, never from the copy on the screen, because another
 *   tab or an agent may have written in between. A check and an acceptance say that the person saw the
 *   values, so they are refused when those are no longer the ones that were shown.
 * @structure isProposal(rec) · putOrigin(next, old, rows, by) · originText(rec) · check(col, rec, on) · propose(col, recs, by) ·
 *   proposalsOf(col) · changesOf(col, rec) · accept(col, rec, values) · unaccept(col, rec) · forgetTaken(col)
 * @usage
 *   await model.cost.propose(answer.costs, { by: 'ai', source: 'receipt.jpg' });
 *   AIMEAT.atelier.proposals({ target: '#new', from: model.cost });
 * @version-history
 *   v1.2.0 — 2026-12-28 — A proposal that becomes a record gets the kind's defaults, as a new record does.
 *   v1.1.0 — 2026-12-26 — A proposal takes texts in several languages, several choices, times, lines and objects; a change
 *     in a language the page does not show is listed by its language.
 *   v1.0.1 — 2026-12-25 — forgetTaken(col): an acceptance is undone by the person who made it, not by the
 *     next one on the page (security review portion 56).
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { id as newId } from '../_core/id.js';
import { heldLang } from '../_core/lang.js';
import { FROM_NOW } from '../_core/condition.js';
import { calendar } from '../_core/format.js';
import { parseAmount } from '../commerce/amount.js';
import { given, toView, patchBetween, say } from './model-fields.js';
import { langObject, manyOf, typeWrong } from './model-types.js';
import { nameOnly } from './model-rules.js';
import { myName } from './model-stores.js';
import { viewOf } from './model-view.js';

/** A proposed change whose record is gone is deleted when it is older than this; until then Undo may bring the record back. */
const LOST_MS = 24 * 60 * 60 * 1000;

const WORDS = {
  en: { author: 'Written by', source: 'Source', checked: 'Checked by', changed: 'Changed by', ai: 'AI', agent: 'agent', me: 'you' },
  fi: { author: 'Tekijä', source: 'Lähde', checked: 'Tarkistanut', changed: 'Muuttanut', ai: 'tekoäly', agent: 'agentti', me: 'sinä' },
  es: { author: 'Autor', source: 'Fuente', checked: 'Verificado por', changed: 'Modificado por', ai: 'IA', agent: 'agente', me: 'tú' },
};
const word = (/** @type {string} */ k) => (/** @type {any} */ (WORDS)[heldLang()] || WORDS.en)[k];
const now = () => new Date().toISOString();

/** Whether a record is only proposed. @param {any} rec @returns {boolean} */
export function isProposal(rec) { return !!(rec && rec.origin && rec.origin.proposed); }

/** The signed-in person as the one who checked, now. */
export function checkedNow() { return { who: myName(), at: now() }; }

/** @param {any} [by] */
function author(by) {
  const kind = (by && by.by) || 'person';
  /** @type {any} */
  const out = { by: kind, at: now() };
  const who = (by && by.who) || (kind === 'person' ? myName() : '');
  if (who) out.who = String(who);
  if (by && by.source) out.source = String(by.source);
  return out;
}

/** The origin a record has after somebody changed it. A check stands for what was checked, so a change by an AI or an agent ends it. @param {any} old @param {any} [by] */
function stampOf(old, by) {
  const me = author(by);
  if (!old) return me;
  const out = Object.assign({}, old);
  if (me.by !== 'person') delete out.checked;
  // Somebody who changes their own record leaves no second name on it.
  if (!old.changed && old.by === me.by && (old.who || '') === (me.who || '')) return me.source ? Object.assign(out, { source: me.source }) : out;
  return Object.assign(out, { changed: me });
}

/**
 * Put the origin on a record that is about to be stored, from the one stored now. A copy the app held for a
 * while carries an old origin, so what comes with a record that is there is never used. A new record keeps
 * the one it has: that is how a deleted one comes back. `by.as` makes the origin of a step (check, accept,
 * Undo) and may refuse it.
 * @param {any} next @param {any} old @param {any[]} rows @param {any} [by]
 */
export function putOrigin(next, old, rows, by) {
  const was = old ? old.origin : undefined;
  const given = next.origin;
  if (old) next.origin = was;
  if (by && by.as) next.origin = by.as(was, old, rows);
  else if (old ? Object.keys(patchBetween(old, next)).length : by || !given) next.origin = stampOf(was, by);
  if (!next.origin) delete next.origin;
}

/** A name without the node's: "alice", "claude". The signed-in person is "you". @param {any} who */
function called(who) {
  if (!who) return '';
  return who === myName() ? word('me') : String(who).split(/[@#]/)[0];
}

/** @param {any} a  `{ by, who }` */
function authorText(a) {
  const name = called(a.who);
  if (a.by === 'ai') return name ? word('ai') + ' (' + name + ')' : word('ai');
  if (a.by === 'agent') return name ? word('agent') + ' ' + name : word('agent');
  return name;
}

/** The parts of a record's origin with a sentence of them, or null for a record that has none. @param {any} rec */
export function originText(rec) {
  const o = rec && rec.origin;
  if (!o || typeof o !== 'object') return null;
  const day = (/** @type {any} */ at) => (at ? ' ' + calendar(String(at)) : '');
  const parts = [];
  const add = (/** @type {string} */ key, /** @type {string} */ text) => { if (text) parts.push({ key: key, label: word(key), text: text }); };
  if (o.by) add('author', authorText(o));
  add('source', o.source ? String(o.source) : '');
  if (o.changed) add('changed', (authorText(o.changed) + day(o.changed.at)).trim());
  if (o.checked) add('checked', (called(o.checked.who) + day(o.checked.at)).trim());
  if (!parts.length) return null;
  return Object.assign({}, o, { parts: parts, text: parts.map(function (p) { return p.label + ': ' + p.text; }).join(' · ') });
}

const isObject = (/** @type {any} */ v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** The values of an object or of a line that its fields can hold, or undefined when there are none. @param {any} col @param {any} f @param {any} v @param {boolean} line */
function cleanInside(col, f, v, line) {
  if (!isObject(v)) return undefined;
  /** @type {any} */
  const out = line && v.id != null ? { id: String(v.id) } : {};
  Object.keys(v).forEach(function (k) {
    const clean = f.fields[k] && v[k] !== null && v[k] !== '' ? cleanValue(col, k, v[k], f.fields) : undefined;
    if (clean !== undefined) out[k] = clean;
  });
  return Object.keys(out).length ? out : undefined;
}

/** One value as its field stores it, or undefined when it cannot be read as one. @param {any} col @param {string} name @param {any} v @param {any} [fields] @returns {any} */
function cleanValue(col, name, v, fields) {
  const f = (fields || col.fields)[name];
  const text = String(v).trim();
  if (f.languages) {
    if (!isObject(v)) return text || undefined;
    const said = Object.keys(v).filter(function (l) { return f.languages.indexOf(l) >= 0 && typeof v[l] === 'string' && v[l].trim(); });
    return said.length ? Object.fromEntries(said.map(function (l) { return [l, v[l].trim()]; })) : undefined;
  }
  if (f.many) {
    const one = Object.assign({}, f, { many: false });
    const all = [].concat(v).map(function (x) { return cleanValue(col, name, x, { [name]: one }); }).filter(function (x) { return x !== undefined; });
    return all.length ? manyOf(f, all) : undefined;
  }
  switch (f.type) {
    case 'object': return cleanInside(col, f, v, false);
    case 'lines': {
      const lines = Array.isArray(v) ? v.map(function (l) { return cleanInside(col, f, l, true); }).filter(Boolean) : [];
      return lines.length ? lines : undefined;
    }
    case 'monthday': return Number.isInteger(Number(text)) && !typeWrong(f, Number(text), null) ? Number(text) : undefined;
    case 'time': case 'month': case 'zone': return typeWrong(f, text, null) ? undefined : text;
    case 'localtime': return typeWrong(f, text.slice(0, 16), null) && typeWrong(Object.assign({}, f, { allDay: 'x' }), text, { x: true }) ? undefined : text.slice(0, 16);
    case 'ref': {
      const to = col.model[f.to];
      if (to.get(text)) return text;
      const named = to.items().find(function (/** @type {any} */ r) { return nameOnly(r[to.title]) === nameOnly(text); });
      return named ? String(named.id) : undefined;
    }
    case 'choice': {
      const o = f.options.find(function (/** @type {any} */ x) { return x.value === v || nameOnly(String(x.value)) === nameOnly(text) || nameOnly(x.label) === nameOnly(text); });
      return o ? o.value : undefined;
    }
    case 'number': case 'money': {
      const n = parseAmount(v);
      return n === null ? undefined : n;
    }
    case 'yesno': return typeof v === 'boolean' ? v : /^(true|yes|1)$/i.test(text) || nameOnly(text) === nameOnly(say('yes')) ? true
      : /^(false|no|0)$/i.test(text) || nameOnly(text) === nameOnly(say('no')) ? false : undefined;
    case 'date': return text === 'today' ? text : /^\d{4}-\d{2}-\d{2}/.test(text) && !Number.isNaN(new Date(text.slice(0, 10)).getTime()) ? text.slice(0, 10) : undefined;
    case 'datetime': return FROM_NOW.test(text) ? text : Number.isNaN(new Date(text).getTime()) ? undefined : new Date(text).toISOString();
    case 'list': return Array.isArray(v) ? v.map(String) : [text];
    default: return typeof v === 'object' ? undefined : text;
  }
}

/** What an AI answered as this kind stores it: only its fields, each a value that field can hold. @param {any} col @param {any} rec */
function cleaned(col, rec) {
  /** @type {any} */
  const out = {};
  Object.keys(rec || {}).forEach(function (name) {
    const v = rec[name];
    if (name === 'id' || name === 'origin' || v === undefined || v === null || v === '') return;
    if (name === 'workspace' && col.workspaces && col.workspaces.length) { out[name] = v; return; }
    const clean = col.fields[name] ? cleanValue(col, name, v) : undefined;
    if (clean === undefined) console.warn('[aimeat-data] propose("' + col.name + '"): ' + (col.fields[name] ? '"' + name + '" cannot hold ' + JSON.stringify(v) : 'there is no field "' + name + '"') + ', so it was left out.');
    else out[name] = clean;
  });
  return col.dated(out);
}

/** Every collection whose records are needed to read this one's refs, read. @param {any} col */
async function ready(col) {
  const all = [col].concat(Object.keys(col.fields).filter(function (n) { return col.fields[n].type === 'ref'; }).map(function (n) { return col.model[col.fields[n].to]; }));
  await Promise.all(all.map(function (c) { return c.state === 'ready' ? c : c.load(); }));
  if (col.state !== 'ready') throw col.error || new Error('The records of "' + col.name + '" could not be read, so nothing was proposed.');
}

/** @param {any} col @param {any} recs @param {any} [by] @returns {Promise<any[]>} */
export async function propose(col, recs, by) {
  const from = author(Object.assign({ by: 'ai' }, by));
  if (from.by === 'person' || (col.raw.writers || []).indexOf(from.by) < 0) {
    throw new Error('propose("' + col.name + '"): the kind does not say that ' + (from.by === 'agent' ? 'an agent' : 'an AI') + ' writes it. Add "writers": ["person", "' + (from.by === 'agent' ? 'agent' : 'ai') + '"] to it in the aimeat-model block.');
  }
  await ready(col);
  /** @type {Record<string, any>} */
  const made = {};
  [].concat(recs || []).forEach(function (/** @type {any} */ rec) {
    const target = rec && rec.id != null ? col.get(rec.id) : null;
    let values = cleaned(col, rec);
    if (target && !isProposal(target)) {
      const shown = target;
      values = Object.fromEntries(Object.entries(values).filter(function (e) { return JSON.stringify(e[1]) !== JSON.stringify(shown[e[0]]); }));
    }
    if (!Object.keys(values).length) return;
    // One language or one value of an object is proposed on what is there, and a new line gets its id now.
    values = given(col.fields, target && !isProposal(target) ? target : null, values);
    // A person field that begins with "me" names the one who proposes; the other defaults come at the acceptance.
    if (!target) Object.keys(col.fields).forEach(function (n) { if (col.fields[n].default === 'me' && col.fields[n].type === 'person' && values[n] === undefined) values[n] = 'me'; });
    values = col.dated(values);
    // An id the AI made up names nothing here, and used again later it would name another record.
    const id = newId();
    made[id] = Object.assign(values, { id: id, origin: Object.assign({}, from, { proposed: true }, target && !isProposal(target) ? { of: String(target.id) } : {}) });
  });
  const lost = lostOnes(col);
  await col.putAll(made);
  for (const r of lost) await col.remove(r.id);
  const count = Object.keys(made).length;
  if (col.byApp && count) {
    await col.model.reload();
    // The app's server code gives its own ids, so what it kept is counted by the moment written on it.
    const kept = Array.from(col.stored.values()).filter(function (r) { return isProposal(r) && r.origin.at === from.at; });
    if (kept.length < count) throw new Error('propose("' + col.name + '"): the app\'s server code did not keep "origin" on the records, so they are not proposals. Store that field and give it back with each record.');
    return kept.map(function (r) { return seen(col, r); });
  }
  return col.proposals.items({ where: function (/** @type {any} */ r) { return !!made[r.id]; } });
}

/** Proposed changes of records that were deleted long enough ago. @param {any} col */
function lostOnes(col) {
  return Array.from(col.stored.values()).filter(function (/** @type {any} */ r) {
    return isProposal(r) && r.origin.of && !col.stored.has(r.origin.of) && Date.now() - new Date(r.origin.at).getTime() > LOST_MS;
  });
}

/** A proposal as a person sees it: a change is shown on the record it would change. Null when that is gone. @param {any} col @param {any} raw */
function seen(col, raw) {
  const own = toView(raw, col.fields);
  if (!own.origin.of) return own;
  const target = col.get(own.origin.of);
  return target ? Object.assign({}, target, own) : null;
}

/** What waits, as a collection: items, the count and the figures are of the proposals. @param {any} col @returns {any} */
export function proposalsOf(col) {
  const all = function () { return Array.from(col.stored.values()).filter(isProposal).map(function (r) { return seen(col, r); }).filter(Boolean); };
  const own = {
    items(/** @type {any} */ opts) { return col.listed(all(), opts); },
    get(/** @type {any} */ id) { const r = col.stored.get(String(id)); return isProposal(r) ? seen(col, r) : null; },
    get proposed() { return true; },
    on(/** @type {(c: any) => void} */ fn) { return col.on(function () { fn(view); }); },
  };
  /** @type {any} */
  const view = viewOf(new Proxy(col, {
    get: function (target, key) {
      if (Object.prototype.hasOwnProperty.call(own, key)) return /** @type {any} */ (own)[key];
      const v = target[key];
      return typeof v === 'function' ? v.bind(target) : v;
    },
  }));
  return view;
}

/** @param {any} col @param {any} rec @returns {any} the proposal as stored */
function proposalOf(col, rec) {
  const raw = col.stored.get(String(rec && typeof rec === 'object' ? rec.id : rec));
  if (!isProposal(raw)) throw gone();
  return toView(raw, col.fields);
}

/** @param {any} col @param {any} rec @returns {{ field: string, label: string, before: string, after: string }[]} */
export function changesOf(col, rec) {
  const p = proposalOf(col, rec);
  const target = p.origin.of && col.get(p.origin.of);
  if (!target) return [];
  return Object.keys(col.fields).filter(function (n) { return n in p; }).flatMap(function (n) {
    const f = col.fields[n];
    if (!f.languages) return [{ field: n, label: f.label, before: col.text(target, n), after: col.text(p, n) }];
    const was = langObject(f, target[n]);
    const now = langObject(f, p[n]);
    return f.languages.map(function (/** @type {string} */ l) { return { field: n, label: f.label + ' (' + l + ')', before: was[l] || '', after: now[l] || '' }; });
  }).filter(function (c) { return c.before !== c.after; });
}

const gone = () => Object.assign(new Error(say('gone')), { code: 'RECORD_GONE' });

/** A test that a record still holds what the person saw, for a step that says they looked at it. @param {any} col @param {string} id */
function asSeen(col, id) {
  const values = function (/** @type {any} */ raw) {
    const v = toView(raw || {}, col.fields);
    return JSON.stringify(Object.keys(col.fields).map(function (n) { return v[n] === undefined ? null : v[n]; }));
  };
  const shown = values(col.stored.get(id));
  return function (/** @type {any} */ stored) {
    if (values(stored) !== shown) throw Object.assign(new Error(say('moved')), { code: 'RECORD_CHANGED' });
  };
}

/**
 * A save whose origin is made from the newest stored record. Refused because that is gone or was changed,
 * the records are read again, so the person sees what is there now.
 * @param {any} col @param {any} rec @param {(origin: any, stored: any, rows: any[]) => any} as
 */
async function step(col, rec, as) {
  try { return await col.save(rec, { as: as }); } catch (e) {
    if (['RECORD_GONE', 'RECORD_CHANGED'].indexOf(/** @type {any} */ (e).code) >= 0) await col.load();
    throw e;
  }
}

/** The signed-in person has looked at a record, or takes that back. @param {any} col @param {any} rec @param {boolean} [on] */
export function check(col, rec, on) {
  const id = String(rec.id);
  const same = asSeen(col, id);
  const mark = checkedNow();
  return step(col, { id: id }, function (origin, stored) {
    const out = Object.assign({}, origin);
    delete out.checked;
    if (on === false) return out;
    same(stored);
    return Object.assign(out, { checked: mark });
  });
}

/** What each acceptance changed, for its Undo in this page. @type {WeakMap<any, Map<string, any>>} */
const taken = new WeakMap();
/** @param {any} col @param {string} id @param {any} what */
function hold(col, id, what) {
  const of = taken.get(col) || new Map();
  taken.set(col, of.set(id, what));
}
/** The person who accepted is gone from the page. @param {any} col */
export function forgetTaken(col) { taken.delete(col); }

/** The proposal becomes a record, or its change is made, and it carries who checked it. @param {any} col @param {any} rec @param {any} [values] */
export async function accept(col, rec, values) {
  const p = proposalOf(col, rec);
  const id = String(p.id);
  const mine = Object.assign({}, values);
  delete mine.id;
  delete mine.origin;
  // A form gives every field back; only what the person changed is theirs.
  const shown = seen(col, p) || p;
  Object.keys(mine).forEach(function (n) {
    if (JSON.stringify(mine[n] ?? null) === JSON.stringify(shown[n] ?? null)) delete mine[n];
  });
  const corrected = Object.keys(patchBetween(p, Object.assign({}, p, col.dated(mine)))).length > 0;
  const mark = checkedNow();
  const me = author();
  if (!p.origin.of) {
    const same = asSeen(col, id);
    const whole = col.fresh(Object.assign({}, p, mine));
    // What the proposal left out begins as in any new record.
    const begun = Object.fromEntries(Object.keys(whole).filter(function (n) { return !!col.fields[n] && p[n] === undefined && mine[n] === undefined; }).map(function (n) { return [n, whole[n]]; }));
    const made = await step(col, Object.assign({}, begun, mine, { id: p.id }), function (origin, stored) {
      if (!isProposal(stored)) throw gone();
      same(stored);
      const out = Object.assign({}, origin, { checked: mark }, corrected ? { changed: me } : {});
      delete out.proposed;
      return out;
    });
    hold(col, id, { proposal: p, fields: Object.keys(begun).concat(Object.keys(mine)) });
    return made;
  }
  const target = col.get(p.origin.of);
  if (!target) throw gone();
  const same = asSeen(col, String(target.id));
  const fields = Object.assign({}, p, mine);
  delete fields.origin;
  // A value the person corrected is the person's.
  const changed = corrected ? me : JSON.parse(JSON.stringify({ by: p.origin.by, at: p.origin.at, who: p.origin.who, source: p.origin.source }));
  const saved = await step(col, Object.assign(fields, { id: target.id }), function (origin, stored, rows) {
    // Somebody rejected it, or accepted it, on another device.
    if (!rows.some(function (r) { return String(r.id) === id && isProposal(r); })) throw gone();
    same(stored);
    return Object.assign({}, origin, { changed: changed, checked: mark });
  });
  await col.remove(p.id);
  hold(col, id, { proposal: p, fields: Object.keys(fields).filter(function (n) { return !!col.fields[n]; }), before: target, changed: changed, mark: mark });
  return saved;
}

/** Only what the acceptance changed goes back: what somebody stored on the record after it stays. @param {any} col @param {any} rec */
export async function unaccept(col, rec) {
  const id = String(rec.id);
  const was = (taken.get(col) || new Map()).get(id);
  if (!was) throw gone();
  const from = was.before || was.proposal;
  /** @type {any} */
  const back = { id: from.id };
  was.fields.forEach(function (/** @type {string} */ n) { back[n] = from[n] === undefined ? null : from[n]; });
  /** @type {any} */
  let answer = await step(col, back, function (origin) {
    if (!was.before) return was.proposal.origin;
    const now = origin || {};
    if (now.changed && now.changed.at === was.changed.at && now.changed.by === was.changed.by) return from.origin;
    // Somebody changed the record after the acceptance: their name stays, and the check of the acceptance goes.
    const out = Object.assign({}, now);
    if (now.checked && now.checked.at === was.mark.at) delete out.checked;
    return out;
  });
  if (was.before) answer = await col.save(was.proposal);
  /** @type {Map<string, any>} */ (taken.get(col)).delete(id);
  return answer;
}
