/**
 * @file embed/ops.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One request of a framed application, answered: the shape check, the per-frame rate
 *   limit, the capability gate (sign in first, then the person's permission) and the six operations
 *   of msc-host/1 (hello, identity, data.get, data.set, data.list, data.remove). Every operation
 *   reads or writes the ONE record of the frame's own origin (`frame.key`, set from the src the host
 *   gave); nothing in a request names a key, so an application cannot reach any other record.
 *
 *   ONE QUESTION PER APPLICATION. Every request that waits for the person shares the application's one
 *   open question (sign in first, or the permission) and its answer. "Not now" to a permission is kept
 *   for this page load per capability, and "Not now" to the sign-in until somebody signs in. A question
 *   nobody waits for any more (its frames were destroyed) goes away.
 *
 *   AN ANSWER BELONGS TO THE PERSON WHO GAVE IT. When another person, or nobody, is signed in, the
 *   kept answers and the open question are dropped, and a request that began with the earlier person
 *   stops: it answers not_signed_in when nobody is signed in, and failed otherwise.
 * @structure handleRequest(frame, data, now?) · dropFrame(frame) · followPerson() ·
 *   forgetDeclines(origin) · FrameState (typedef)
 * @usage import { handleRequest } from './ops.js';  port.postMessage(await handleRequest(frame, e.data));
 * @version-history
 *   v1.1.0 - 2026-12-25 - One shared sign-in question, kept answers and open questions that end with the
 *     person or the frame they belong to (security review portion 57).
 *   v1.0.0 - 2026-12-15 - Initial: the host side of msc-host/1.
 */
import {
  OPS, CAPS, LIMITS, HOST_NAME, EMBED_VERSION, EmbedError,
  validName, jsonBytes, cleanValue, cleanAsk, okAnswer, errorAnswer,
} from './rules.js';
import { readRecord, changeRecord } from './record.js';
import { askConsent, askSignIn } from './consent.js';
import { accountNow, onPersonChange } from '../_core/account-change.js';

/**
 * What the host knows of one mounted frame.
 * @typedef {Object} FrameState
 * @property {string} origin   The application's origin, from the src the host set.
 * @property {string} key      Its memory key, embed.<host>.
 * @property {string} [title]  The title the host page gave.
 * @property {string} [maker]  The maker the host page gave.
 * @property {string[]} ask    The capabilities the application said it will use.
 * @property {{ take: (now: number) => boolean }} limiter
 * @property {boolean} [gone]  The host page destroyed it: nothing is asked for it any more.
 */

/**
 * The one question open for an application, and the frames whose requests wait for its answer.
 * @typedef {{ kind: 'sign-in'|'allow', frames: Set<FrameState>, control: AbortController, answer: Promise<unknown> }} Ask
 */

/** @typedef {import('./record.js').AppRecord} AppRecord */

/** "Not now" answers of this page load: origin → the capabilities declined. */
/** @type {Map<string, Set<string>>} */
const declined = new Map();

/** The origins whose sign-in question got "Not now", until somebody signs in. */
/** @type {Set<string>} */
const signInDeclined = new Set();

/** The question open or waiting its turn, per origin. */
/** @type {Map<string, Ask>} */
const asking = new Map();

/**
 * Forget the "Not now" answers of one origin (used by tests; a page reload does the same).
 * @param {string} [origin]  every origin when left out
 */
export function forgetDeclines(origin) {
  if (origin) { declined.delete(origin); signInDeclined.delete(origin); } else { declined.clear(); signInDeclined.clear(); }
}

/**
 * Put the application's one question to the person; requests that come while it is open join it.
 * @param {FrameState} frame
 * @param {Ask['kind']} kind
 * @param {(signal: AbortSignal) => Promise<unknown>} put
 * @returns {Promise<unknown>}
 */
function ask(frame, kind, put) {
  const control = new AbortController();
  /** @type {Ask} */
  const mine = { kind, frames: new Set([frame]), control, answer: Promise.resolve() };
  asking.set(frame.origin, mine);
  mine.answer = put(control.signal).finally(() => {
    if (asking.get(frame.origin) === mine) asking.delete(frame.origin);
  });
  return mine.answer;
}

/**
 * Take a question back: its dialog closes, or never opens, and nobody's answer is kept from it.
 * @param {string} origin
 * @param {Ask} open
 */
function withdraw(origin, open) {
  asking.delete(origin);
  open.control.abort();
}

/**
 * The host page destroyed a frame: a question that only its requests waited for goes with it.
 * @param {FrameState} frame
 */
export function dropFrame(frame) {
  frame.gone = true;
  const open = asking.get(frame.origin);
  if (!open || !open.frames.delete(frame)) return;
  if (!open.frames.size) withdraw(frame.origin, open);
}

/** Whether the sign-in is followed. */
let following = false;

/** Drop every kept answer and open question when another person, or nobody, is signed in. */
export function followPerson() {
  if (following) return;
  following = true;
  onPersonChange(() => {
    forgetDeclines();
    for (const [origin, open] of [...asking]) withdraw(origin, open);
  });
}

/**
 * Stop a request that began with `who` when that person is not the one signed in now, or when its
 * frame is gone.
 * @param {FrameState} frame
 * @param {string} who
 */
function sameHere(frame, who) {
  if (frame.gone) throw new EmbedError('failed', 'The page removed this application.');
  const now = accountNow();
  if (now === who) return;
  if (!now) throw new EmbedError('not_signed_in', 'The person signed out.');
  throw new EmbedError('failed', 'Another person signed in. Ask again.');
}

/** @returns {any} AIMEAT.auth, which the host page loads before this library. */
function auth() {
  const a = window.AIMEAT && window.AIMEAT.auth;
  if (!a) throw new EmbedError('failed', 'This page has not loaded aimeat-auth.js.');
  return a;
}

/**
 * The signed-in session: the current one, a restored one, or the one the person signs in with when
 * asked. Declined: not_signed_in.
 * @param {FrameState} frame
 * @returns {Promise<any>}
 */
async function signedIn(frame) {
  const a = auth();
  const refused = () => new EmbedError('not_signed_in', 'The person is not signed in.');
  let silent = false;
  for (;;) {
    const s = a.getSession();
    if (s) return s;
    if (frame.gone || signInDeclined.has(frame.origin)) throw refused();
    const open = asking.get(frame.origin);
    if (open) {
      open.frames.add(frame);
      await open.answer;
      if (open.kind === 'sign-in' && !a.getSession()) throw refused();
      continue;
    }
    if (!silent) {
      silent = true;
      try {
        const restored = await a.login();
        if (restored) return restored;
      } catch (e) {
        // No silent sign-in: the person is asked next, so this is said, not thrown.
        console.info('aimeat-embed: no silent sign-in, asking the person', e);
      }
      continue;
    }
    await ask(frame, 'sign-in', async (signal) => {
      let pressed = false;
      const ok = await askSignIn(frame.origin, async () => {
        pressed = true;
        return !!(await a.signIn());
      }, { signal, known: () => (a.getSession() ? true : undefined) });
      // A sign-in the person began and did not finish is no "Not now": the next request asks again.
      if (!ok && !pressed && !signal.aborted) signInDeclined.add(frame.origin);
    });
    if (!a.getSession()) throw refused();
  }
}

/**
 * The record when it belongs to this frame's origin; a record of another origin under the same key
 * (http and https of one development host) is refused rather than shared.
 * @param {FrameState} frame
 * @param {AppRecord|null} record
 * @returns {AppRecord|null}
 */
function ownRecord(frame, record) {
  if (record && record.app !== frame.origin) {
    throw new EmbedError('failed', 'The record ' + frame.key + ' belongs to ' + record.app + '.');
  }
  return record;
}

/**
 * Refuse a capability the person answered "Not now" to on this page load.
 * @param {FrameState} frame
 * @param {string} cap
 */
function notDeclined(frame, cap) {
  const no = declined.get(frame.origin);
  if (no && no.has(cap)) throw new EmbedError('denied', 'The person did not allow this.');
}

/**
 * Make sure the person allowed `cap` for this application: ask to sign in, then ask once. `who` is
 * the full name of the person who allowed it, for the reads and writes that follow.
 * @param {FrameState} frame
 * @param {string} cap
 * @returns {Promise<{ session: any, record: AppRecord, who: string }>}
 */
async function gate(frame, cap) {
  const session = await signedIn(frame);
  const who = accountNow();
  for (;;) {
    sameHere(frame, who);
    notDeclined(frame, cap);
    const record = ownRecord(frame, (await readRecord(frame.key)).record);
    sameHere(frame, who);
    if (record && record.granted.indexOf(cap) >= 0) return { session, record, who };
    const open = asking.get(frame.origin);
    if (open) {
      // A dialog for this application is open: its answer is this request's answer when it asks for
      // the same capability, and the next turn otherwise.
      open.frames.add(frame);
      await open.answer;
      continue;
    }
    // The question may have been put and answered while the record was read.
    notDeclined(frame, cap);
    const no = declined.get(frame.origin);
    const have = record ? record.granted : [];
    const caps = CAPS.filter((c) => (c === cap || frame.ask.indexOf(c) >= 0) && have.indexOf(c) < 0
      && !(no && no.has(c)));
    await ask(frame, 'allow', async (signal) => {
      const yes = await askConsent({ origin: frame.origin, title: frame.title, maker: frame.maker, caps },
        { signal, known: () => (accountNow() === who ? undefined : false) });
      // Withdrawn, or answered in front of another person: that is nobody's answer.
      if (signal.aborted || accountNow() !== who) return;
      if (!yes) {
        const set = declined.get(frame.origin) || new Set();
        for (const c of caps) set.add(c);
        declined.set(frame.origin, set);
        return;
      }
      await changeRecord(frame.key, (current) => {
        // Read after the last wait before the write, so the permission lands with the person who gave it.
        if (accountNow() !== who) throw new EmbedError('failed', 'Another person signed in. Ask again.');
        const rec = ownRecord(frame, current) || {
          app: frame.origin, id: crypto.randomUUID(), granted: [], grantedAt: '', items: {},
        };
        rec.granted = CAPS.filter((c) => rec.granted.indexOf(c) >= 0 || caps.indexOf(c) >= 0);
        rec.grantedAt = new Date().toISOString();
        return { record: rec, result: true };
      });
    });
  }
}

/**
 * The record after the gate, read again inside a change, still the record of `who` and still allowing
 * `cap`; otherwise denied (the person revoked it in between).
 * @param {FrameState} frame
 * @param {AppRecord|null} current
 * @param {string} cap
 * @param {string} who
 * @returns {AppRecord}
 */
function stillAllowed(frame, current, cap, who) {
  sameHere(frame, who);
  const rec = ownRecord(frame, current);
  if (!rec || rec.granted.indexOf(cap) < 0) throw new EmbedError('denied', 'The person did not allow this.');
  return rec;
}

/**
 * The item name of a request, or bad_request.
 * @param {Record<string, any>} args
 * @returns {string}
 */
function nameOf(args) {
  if (!validName(args.name)) throw new EmbedError('bad_request', 'name must be 1 to 64 characters of a-z A-Z 0-9 . _ -');
  return args.name;
}

/** @type {Record<string, (frame: FrameState, args: Record<string, any>) => Promise<unknown>>} */
const HANDLERS = {
  async hello(frame, args) {
    if (args.ask !== undefined) frame.ask = cleanAsk(args.ask);
    const a = auth();
    const session = a.getSession();
    /** @type {string[]} */
    let granted = [];
    if (session) {
      try {
        const rec = (await readRecord(frame.key)).record;
        if (rec && rec.app === frame.origin) granted = CAPS.filter((c) => rec.granted.indexOf(c) >= 0);
      } catch (e) {
        // hello only reports; a request that needs the record reads it again and answers `failed` itself.
        console.warn('aimeat-embed: the application\'s record could not be read for hello', e);
        granted = [];
      }
    }
    return { host: { name: HOST_NAME, version: EMBED_VERSION }, ops: OPS.slice(), signedIn: !!session, granted };
  },

  async identity(frame) {
    const { session, record } = await gate(frame, 'identity');
    return { name: (session && typeof session.displayName === 'string') ? session.displayName : '', id: record.id };
  },

  async 'data.get'(frame, args) {
    const name = nameOf(args);
    const { who } = await gate(frame, 'data');
    const rec = stillAllowed(frame, (await readRecord(frame.key)).record, 'data', who);
    const item = Object.prototype.hasOwnProperty.call(rec.items, name) ? rec.items[name] : null;
    return item ? item.value : null;
  },

  async 'data.set'(frame, args) {
    const name = nameOf(args);
    if (!Object.prototype.hasOwnProperty.call(args, 'value')) throw new EmbedError('bad_request', 'value is missing.');
    const value = cleanValue(args.value);
    const bytes = jsonBytes(value);
    if (bytes > LIMITS.valueBytes) throw new EmbedError('too_large', 'One value may be at most 256 kB as JSON.');
    const { who } = await gate(frame, 'data');
    return changeRecord(frame.key, (current) => {
      const rec = stillAllowed(frame, current, 'data', who);
      const names = Object.keys(rec.items);
      if (names.indexOf(name) < 0 && names.length >= LIMITS.items) {
        throw new EmbedError('too_large', 'An application may keep at most ' + LIMITS.items + ' items.');
      }
      let total = bytes;
      for (const n of names) if (n !== name) total += jsonBytes(rec.items[n].value);
      if (total > LIMITS.totalBytes) throw new EmbedError('too_large', 'All items of an application may be at most 900 kB together.');
      const updatedAt = new Date().toISOString();
      rec.items[name] = { value, updatedAt };
      return { record: rec, result: { name, bytes, updatedAt } };
    });
  },

  async 'data.list'(frame) {
    const { who } = await gate(frame, 'data');
    const rec = stillAllowed(frame, (await readRecord(frame.key)).record, 'data', who);
    return Object.keys(rec.items).map((n) => ({ name: n, bytes: jsonBytes(rec.items[n].value), updatedAt: rec.items[n].updatedAt }));
  },

  async 'data.remove'(frame, args) {
    const name = nameOf(args);
    const { who } = await gate(frame, 'data');
    return changeRecord(frame.key, (current) => {
      const rec = stillAllowed(frame, current, 'data', who);
      if (!Object.prototype.hasOwnProperty.call(rec.items, name)) return { record: null, result: { removed: false } };
      delete rec.items[name];
      return { record: rec, result: { removed: true } };
    });
  },
};

/**
 * Answer one message from a frame's port. Null when the message has no usable id, because an answer
 * cannot name a request it cannot point to.
 * @param {FrameState} frame
 * @param {any} data
 * @param {number} [now]
 * @returns {Promise<object|null>}
 */
export async function handleRequest(frame, data, now) {
  if (!data || typeof data !== 'object' || typeof data.id !== 'string' || !data.id || data.id.length > LIMITS.idChars) return null;
  const id = data.id;
  if (!frame.limiter.take(typeof now === 'number' ? now : Date.now())) {
    return errorAnswer(id, 'too_many', 'More than ' + LIMITS.requests + ' requests a second from one frame.');
  }
  if (typeof data.op !== 'string') return errorAnswer(id, 'bad_request', 'op must be a string.');
  if (OPS.indexOf(data.op) < 0) return errorAnswer(id, 'not_supported', 'Unknown op: ' + data.op.slice(0, 64));
  const args = data.args === undefined || data.args === null ? {} : data.args;
  if (typeof args !== 'object' || Array.isArray(args)) return errorAnswer(id, 'bad_request', 'args must be an object.');
  try {
    return okAnswer(id, await HANDLERS[data.op](frame, args));
  } catch (e) {
    if (e instanceof EmbedError) return errorAnswer(id, e.code, e.message);
    return errorAnswer(id, 'failed', (e && /** @type {Error} */ (e).message) || 'The host could not answer.');
  }
}
