/**
 * @file embed/rules.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The fixed parts of the host bridge protocol `msc-host/1` on the host side: the
 *   protocol name, the operations, the capabilities, the limits, the address check for a frame's
 *   src, the memory key of an application, the name and value checks, the answer shapes and the
 *   per-frame rate limit. A PURE module: no DOM, no network, no clock of its own, so a unit test
 *   reads the same rules the browser runs.
 * @structure PROTOCOL · HOST_NAME · EMBED_VERSION · OPS · CAPS · LIMITS · EmbedError ·
 *   checkSrc(src) · keyOf(origin) · validName(name) · jsonBytes(value) · cleanValue(value) ·
 *   cleanAsk(ask) · okAnswer(id, result) · errorAnswer(id, code, message) · rateLimiter(max, windowMs)
 * @usage import { checkSrc, keyOf, LIMITS } from './rules.js';
 * @version-history
 *   v1.0.0 - 2026-12-15 - Initial: the host side of msc-host/1.
 */

/** The protocol name every handshake message carries. */
export const PROTOCOL = 'msc-host/1';

/** The host's name in the hello answer. */
export const HOST_NAME = 'AIMEAT';

/** The version of this library, in the hello answer. */
export const EMBED_VERSION = '1.0.0';

/** The operations an application may send over the port. */
export const OPS = ['hello', 'identity', 'data.get', 'data.set', 'data.list', 'data.remove'];

/** The capabilities a person can allow an application. */
export const CAPS = ['identity', 'data'];

/** The limits of the protocol. */
export const LIMITS = {
  /** Items one application may keep. */
  items: 20,
  /** Bytes of one stored value as JSON. */
  valueBytes: 256 * 1024,
  /** Bytes of all the items of one application together. */
  totalBytes: 900 * 1024,
  /** Requests from one frame in one window. */
  requests: 30,
  /** The window of the rate limit, in ms. */
  windowMs: 1000,
  /** Characters of a request id. */
  idChars: 200,
};

/** The memory key prefix of the application records. */
export const KEY_PREFIX = 'embed.';

/**
 * A refusal with one of the protocol's error codes.
 */
export class EmbedError extends Error {
  /**
   * @param {string} code     bad_request · not_signed_in · denied · not_supported · too_large · too_many · failed
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * Check the src of a frame and give its parsed URL, its origin and its memory key. Only https, and
 * http for localhost and *.localhost; no user name or password in the address.
 * @param {unknown} src
 * @returns {{ url: URL, origin: string, key: string }}
 */
export function checkSrc(src) {
  if (typeof src !== 'string' || !src) throw new Error('AIMEAT.embed.mount: src must be an https address.');
  /** @type {URL} */
  let url;
  try { url = new URL(src); } catch { throw new Error('AIMEAT.embed.mount: src is not an address: ' + src); }
  const host = url.hostname.toLowerCase();
  const local = host === 'localhost' || host.endsWith('.localhost');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new Error('AIMEAT.embed.mount: src must be https (http only for localhost and *.localhost): ' + src);
  }
  if (url.username || url.password) throw new Error('AIMEAT.embed.mount: src must not carry a user name or a password.');
  return { url, origin: url.origin, key: keyOf(url.origin) };
}

/**
 * The memory key of an application's record: `embed.<host>`, the host with its port when the
 * address names one (embed.powersticks.aimeat.app, embed.localhost:5173).
 * @param {string} origin
 * @returns {string}
 */
export function keyOf(origin) {
  return KEY_PREFIX + new URL(origin).host.toLowerCase();
}

/**
 * Whether a stored item's name is 1 to 64 characters of a-z A-Z 0-9 . _ -.
 * @param {unknown} name
 * @returns {boolean}
 */
export function validName(name) {
  return typeof name === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(name);
}

/**
 * The UTF-8 size of a value as JSON.
 * @param {unknown} value
 * @returns {number}
 */
export function jsonBytes(value) {
  const s = JSON.stringify(value);
  return s === undefined ? 0 : new TextEncoder().encode(s).length;
}

/**
 * A value as JSON keeps it: the value read back from its JSON text, or a bad_request refusal for
 * undefined, a function, a cycle or a BigInt.
 * @param {unknown} value
 * @returns {unknown}
 */
export function cleanValue(value) {
  /** @type {string|undefined} */
  let s;
  try {
    s = JSON.stringify(value);
  } catch (e) {
    // A cycle or a BigInt: JSON cannot hold it, which is the caller's error, said as such.
    throw new EmbedError('bad_request', 'value must be a JSON value: ' + (e instanceof Error ? e.message : String(e)));
  }
  if (s === undefined) throw new EmbedError('bad_request', 'value must be a JSON value.');
  return JSON.parse(s);
}

/**
 * The capabilities of an `ask` list that this host knows, each once.
 * @param {unknown} ask
 * @returns {string[]}
 */
export function cleanAsk(ask) {
  if (!Array.isArray(ask)) return [];
  return CAPS.filter((c) => ask.indexOf(c) >= 0);
}

/**
 * @param {string} id
 * @param {unknown} result
 * @returns {{ id: string, ok: true, result: unknown }}
 */
export function okAnswer(id, result) {
  return { id, ok: true, result };
}

/**
 * @param {string} id
 * @param {string} code
 * @param {string} message
 * @returns {{ id: string, ok: false, error: { code: string, message: string } }}
 */
export function errorAnswer(id, code, message) {
  return { id, ok: false, error: { code, message } };
}

/**
 * A sliding-window rate limit: `take(now)` is true while fewer than `max` requests came in the last
 * `windowMs` milliseconds, and records this one.
 * @param {number} max
 * @param {number} windowMs
 * @returns {{ take: (now: number) => boolean }}
 */
export function rateLimiter(max, windowMs) {
  /** @type {number[]} */
  const times = [];
  return {
    take(now) {
      while (times.length && now - times[0] >= windowMs) times.shift();
      if (times.length >= max) return false;
      times.push(now);
      return true;
    },
  };
}
