/**
 * @file embed/ops.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One request of a framed application, answered: the shape check, the per-frame rate
 *   limit, the capability gate (sign in first, then the person's permission) and the six operations
 *   of msc-host/1 (hello, identity, data.get, data.set, data.list, data.remove). Every operation
 *   reads or writes the ONE record of the frame's own origin (`frame.key`, set from the src the host
 *   gave); nothing in a request names a key, so an application cannot reach any other record.
 *   "Not now" is kept for this page load per application and capability; two requests waiting for
 *   the same permission share one dialog and its answer.
 * @structure handleRequest(frame, data, now?) · forgetDeclines(origin) · FrameState (typedef)
 * @usage import { handleRequest } from './ops.js';  port.postMessage(await handleRequest(frame, e.data));
 * @version-history
 *   v1.0.0 - 2026-12-15 - Initial: the host side of msc-host/1.
 */
import {
  OPS, CAPS, LIMITS, HOST_NAME, EMBED_VERSION, EmbedError,
  validName, jsonBytes, cleanValue, cleanAsk, okAnswer, errorAnswer,
} from './rules.js';
import { readRecord, changeRecord } from './record.js';
import { askConsent, askSignIn } from './consent.js';

/**
 * What the host knows of one mounted frame.
 * @typedef {Object} FrameState
 * @property {string} origin   The application's origin, from the src the host set.
 * @property {string} key      Its memory key, embed.<host>.
 * @property {string} [title]  The title the host page gave.
 * @property {string} [maker]  The maker the host page gave.
 * @property {string[]} ask    The capabilities the application said it will use.
 * @property {{ take: (now: number) => boolean }} limiter
 */

/** @typedef {import('./record.js').AppRecord} AppRecord */

/** "Not now" answers of this page load: origin → the capabilities declined. */
/** @type {Map<string, Set<string>>} */
const declined = new Map();

/** The permission dialog open per origin: the capabilities it shows and its answer. */
/** @type {Map<string, { caps: string[], answer: Promise<boolean> }>} */
const asking = new Map();

/**
 * Forget the "Not now" answers of one origin (used by tests; a page reload does the same).
 * @param {string} [origin]  every origin when left out
 */
export function forgetDeclines(origin) {
  if (origin) declined.delete(origin); else declined.clear();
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
  let s = a.getSession();
  if (s) return s;
  try {
    s = await a.login();
  } catch (e) {
    // No silent sign-in: the person is asked next, so this is said, not thrown.
    console.info('aimeat-embed: no silent sign-in, asking the person', e);
    s = null;
  }
  if (s) return s;
  const ok = await askSignIn(frame.origin, async () => !!(await a.signIn()));
  s = ok ? a.getSession() : null;
  if (!s) throw new EmbedError('not_signed_in', 'The person is not signed in.');
  return s;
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
 * Make sure the person allowed `cap` for this application: ask to sign in, then ask once.
 * @param {FrameState} frame
 * @param {string} cap
 * @returns {Promise<{ session: any, record: AppRecord }>}
 */
async function gate(frame, cap) {
  const session = await signedIn(frame);
  for (;;) {
    const no = declined.get(frame.origin);
    if (no && no.has(cap)) throw new EmbedError('denied', 'The person did not allow this.');
    const record = ownRecord(frame, (await readRecord(frame.key)).record);
    if (record && record.granted.indexOf(cap) >= 0) return { session, record };
    const open = asking.get(frame.origin);
    if (open) {
      // A dialog for this application is open: its answer is this request's answer when it asks for
      // the same capability, and the next turn otherwise.
      await open.answer;
      continue;
    }
    const have = record ? record.granted : [];
    const caps = CAPS.filter((c) => (c === cap || frame.ask.indexOf(c) >= 0) && have.indexOf(c) < 0
      && !(no && no.has(c)));
    const answer = askConsent({ origin: frame.origin, title: frame.title, maker: frame.maker, caps })
      .then(async (yes) => {
        if (!yes) {
          const set = declined.get(frame.origin) || new Set();
          for (const c of caps) set.add(c);
          declined.set(frame.origin, set);
          return false;
        }
        await changeRecord(frame.key, (current) => {
          const rec = ownRecord(frame, current) || {
            app: frame.origin, id: crypto.randomUUID(), granted: [], grantedAt: '', items: {},
          };
          rec.granted = CAPS.filter((c) => rec.granted.indexOf(c) >= 0 || caps.indexOf(c) >= 0);
          rec.grantedAt = new Date().toISOString();
          return { record: rec, result: true };
        });
        return true;
      })
      .finally(() => { asking.delete(frame.origin); });
    asking.set(frame.origin, { caps, answer });
    await answer;
  }
}

/**
 * The record after the gate, read again inside a change, still allowing `cap`; otherwise denied
 * (the person revoked it in between).
 * @param {FrameState} frame
 * @param {AppRecord|null} current
 * @param {string} cap
 * @returns {AppRecord}
 */
function stillAllowed(frame, current, cap) {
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
    await gate(frame, 'data');
    const rec = stillAllowed(frame, (await readRecord(frame.key)).record, 'data');
    const item = Object.prototype.hasOwnProperty.call(rec.items, name) ? rec.items[name] : null;
    return item ? item.value : null;
  },

  async 'data.set'(frame, args) {
    const name = nameOf(args);
    if (!Object.prototype.hasOwnProperty.call(args, 'value')) throw new EmbedError('bad_request', 'value is missing.');
    const value = cleanValue(args.value);
    const bytes = jsonBytes(value);
    if (bytes > LIMITS.valueBytes) throw new EmbedError('too_large', 'One value may be at most 256 kB as JSON.');
    await gate(frame, 'data');
    return changeRecord(frame.key, (current) => {
      const rec = stillAllowed(frame, current, 'data');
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
    await gate(frame, 'data');
    const rec = stillAllowed(frame, (await readRecord(frame.key)).record, 'data');
    return Object.keys(rec.items).map((n) => ({ name: n, bytes: jsonBytes(rec.items[n].value), updatedAt: rec.items[n].updatedAt }));
  },

  async 'data.remove'(frame, args) {
    const name = nameOf(args);
    await gate(frame, 'data');
    return changeRecord(frame.key, (current) => {
      const rec = stillAllowed(frame, current, 'data');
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
