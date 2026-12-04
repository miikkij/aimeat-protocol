/**
 * @file src/services/cultivar/promise-page.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The page a part's promises run in, and the small test harness on it. A part's
 *   promises are tests; this is what lets the node run them itself.
 *
 *   A PROMISE SCRIPT IS BROWSER CODE that calls three globals the harness gives it:
 *     promise(since, name, fn)   one promise. `since` is the number of the version it holds from
 *                                (1 for the first version offered). `fn` may be async; a thrown
 *                                error is a failed promise, and a returned string is its note.
 *     assert                     assert(value, message), and assert.equal, notEqual, deepEqual,
 *                                throws, doesNotThrow, rejects, doesNotReject.
 *     fixture(name)              the bytes of a file offered with the promises, as a Uint8Array.
 *     cannotJudge(reason)        ends a promise that THIS MACHINE cannot judge: a frame time on a
 *                                server with no graphics card, a sensor it does not have. The
 *                                promise then counts neither as kept nor as broken, and the card
 *                                names it with the reason. It is for what the machine lacks,
 *                                never for a promise the part does not keep.
 *   The part's own text is loaded before the script, as a classic script, so its top-level
 *   functions are globals. `cultivar.version` is the number of the version under test.
 *
 *   WHY A BROWSER AND NOT THE NODE'S OWN PROCESS. A part is somebody's script. Run inside the
 *   node's process it would have the node's files, keys and network. It runs in the headless
 *   browser instead, on a page that has nothing of the node's: an address of its own that is not
 *   the node's origin, the response header `sandbox allow-scripts` (an origin with no storage and
 *   no cookies), a content policy that allows no connection, and the headless guard, which lets a
 *   page fetch only the node's own public libraries, with no credential. A part is also browser
 *   code, so this is where its promises mean something.
 *
 *   The part's text and the promise script are served as script resources of that address, never
 *   written into the page's markup, so no character in them can end a script element early.
 * @structure BENCH_ORIGIN · benchResources(input) · HARNESS_LIMITS · PromisePageInput
 * @usage
 *   const files = benchResources({ text, script, fixtures, libs, label, nodeOrigin });
 *   // answer a request for `${BENCH_ORIGIN}${path}` with files.get(path)
 * @version-history
 *   v1.1.0 — 2026-12-04 — cannotJudge(reason): on a server with no graphics card a part's
 *     frame-time promise failed, so the node handed out no version of a part that works.
 *   v1.0.0 — 2026-12-04 — Initial.
 */

/** The page's own address. `.invalid` never resolves (RFC 2606), and the route answers it first. */
export const BENCH_ORIGIN = 'https://cultivar-bench.invalid';

export const HARNESS_LIMITS = {
  /** How many promises one script may register. */
  promises: 200,
  /** How long one promise may take before it counts as failed. */
  perPromiseMs: 20_000,
  /** The longest name and note kept. */
  nameChars: 300,
  noteChars: 600,
} as const;

/** A node library a part may need loaded before it: a served script under /lib or /v1/libs. */
export const LIB_PATH_RE = /^\/(?:lib|v1\/libs)\/[A-Za-z0-9@._-]{1,80}\.js$/;

export interface PromisePageInput {
  /** The text under test: a version of the part, or an app's copy of it. */
  text: string;
  /** The promise script. */
  script: string;
  /** Files the promises read with fixture(name): name to base64. */
  fixtures: Record<string, string>;
  /** Node library paths loaded before the part (LIB_PATH_RE). */
  libs: string[];
  /** The number of the version under test, or 0 for a text that is no stored version. */
  label: number;
  /** The node's own origin, where the libraries are served. */
  nodeOrigin: string;
}

export interface BenchResource { contentType: string; body: string; headers?: Record<string, string> }

/** The harness: `promise`, `assert`, `fixture`, and the runner the node calls when the page has loaded. */
function harnessJs(fixtures: Record<string, string>, label: number): string {
  return `(function () {
  'use strict';
  var FIXTURES = ${JSON.stringify(fixtures)};
  var LIMITS = ${JSON.stringify(HARNESS_LIMITS)};
  var list = [], errors = [];
  function show(v) {
    try { var s = typeof v === 'string' ? JSON.stringify(v) : (v instanceof Error ? String(v) : JSON.stringify(v)); return s === undefined ? String(v) : (s.length > 120 ? s.slice(0, 120) + '...' : s); }
    catch (e) { return String(v); }
  }
  function same(a, b, depth) {
    if (Object.is(a, b)) return true;
    if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || depth > 40) return false;
    if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
    if (ArrayBuffer.isView(a) || Array.isArray(a)) {
      if (a.length !== b.length) return false;
      for (var i = 0; i < a.length; i++) if (!same(a[i], b[i], depth + 1)) return false;
      return true;
    }
    if (a instanceof Date) return a.getTime() === b.getTime();
    var ka = Object.keys(a), kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (var k = 0; k < ka.length; k++) {
      if (!Object.prototype.hasOwnProperty.call(b, ka[k]) || !same(a[ka[k]], b[ka[k]], depth + 1)) return false;
    }
    return true;
  }
  function fail(message, fallback) { throw new Error(message ? String(message) : fallback); }
  function matches(err, expected) {
    if (!expected) return true;
    var text = String(err && err.message !== undefined ? err.message : err);
    return expected instanceof RegExp ? expected.test(text) : text.indexOf(String(expected)) >= 0;
  }
  var assert = function (value, message) { if (!value) fail(message, 'the value is ' + show(value)); };
  assert.ok = assert;
  assert.equal = function (a, b, message) { if (!Object.is(a, b)) fail(message, show(a) + ' is not ' + show(b)); };
  assert.notEqual = function (a, b, message) { if (Object.is(a, b)) fail(message, 'both are ' + show(a)); };
  assert.deepEqual = function (a, b, message) { if (!same(a, b, 0)) fail(message, show(a) + ' does not equal ' + show(b)); };
  assert.throws = function (fn, expected, message) {
    var threw = false, err;
    try { fn(); } catch (e) { threw = true; err = e; }
    if (!threw) fail(message, 'nothing was thrown');
    if (!matches(err, expected)) fail(message, 'thrown: ' + show(String(err && err.message || err)) + ', expected ' + String(expected));
  };
  assert.doesNotThrow = function (fn, message) {
    try { fn(); } catch (e) { fail(message, 'thrown: ' + show(String(e && e.message || e))); }
  };
  assert.rejects = async function (work, expected, message) {
    var threw = false, err;
    try { await (typeof work === 'function' ? work() : work); } catch (e) { threw = true; err = e; }
    if (!threw) fail(message, 'nothing was refused');
    if (!matches(err, expected)) fail(message, 'refused with: ' + show(String(err && err.message || err)) + ', expected ' + String(expected));
  };
  assert.doesNotReject = async function (work, message) {
    try { await (typeof work === 'function' ? work() : work); } catch (e) { fail(message, 'refused with: ' + show(String(e && e.message || e))); }
  };
  window.assert = assert;
  window.promise = function (since, name, fn) {
    if (list.length >= LIMITS.promises) return;
    var n = Math.floor(Number(since));
    list.push({ since: n >= 1 ? n : 1, name: String(name).slice(0, LIMITS.nameChars), fn: fn });
  };
  window.fixture = function (name) {
    if (!Object.prototype.hasOwnProperty.call(FIXTURES, name)) throw new Error('no fixture named ' + show(name));
    var bin = atob(FIXTURES[name]), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  };
  // A promise about the machine (frame time, a graphics card) says so where the machine cannot show it.
  window.cannotJudge = function (reason) {
    var e = new Error(reason ? String(reason) : 'this cannot be judged on this machine');
    e.cultivarCannotJudge = true;
    throw e;
  };
  window.cultivar = { version: ${Math.max(0, Math.floor(label))} };
  addEventListener('error', function (e) { if (errors.length < 10) errors.push(String(e.message || e.error || 'script error').slice(0, LIMITS.noteChars)); });
  addEventListener('unhandledrejection', function (e) { if (errors.length < 10) errors.push(String(e.reason && e.reason.message || e.reason).slice(0, LIMITS.noteChars)); });
  window.__cultivarRun = async function () {
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var p = list[i], timer = null;
      try {
        var note = await Promise.race([
          Promise.resolve().then(p.fn),
          new Promise(function (_, reject) { timer = setTimeout(function () { reject(new Error('did not finish within ' + (LIMITS.perPromiseMs / 1000) + ' seconds')); }, LIMITS.perPromiseMs); }),
        ]);
        out.push({ name: p.name, since: p.since, ok: true, note: typeof note === 'string' ? note.slice(0, LIMITS.noteChars) : '' });
      } catch (e) {
        var result = { name: p.name, since: p.since, ok: false, note: String(e && e.message !== undefined ? e.message : e).slice(0, LIMITS.noteChars) };
        if (e && e.cultivarCannotJudge === true) result.unjudged = true;
        out.push(result);
      } finally { clearTimeout(timer); }
    }
    return { results: out, errors: errors };
  };
})();`;
}

/**
 * Every resource the bench page is made of, by its path on BENCH_ORIGIN. `/run` is the document;
 * the three scripts are `/harness.js`, `/part.js` and `/promises.js`.
 */
export function benchResources(input: PromisePageInput): Map<string, BenchResource> {
  const libs = input.libs.filter((p) => LIB_PATH_RE.test(p)).map((p) => `${input.nodeOrigin}${p}`);
  const scripts = [`${BENCH_ORIGIN}/harness.js`, ...libs, `${BENCH_ORIGIN}/part.js`, `${BENCH_ORIGIN}/promises.js`];
  const html = '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Cultivar promises</title></head><body>'
    + scripts.map((src) => `<script src="${src}"></script>`).join('')
    + '</body></html>';
  const js = 'text/javascript; charset=utf-8';
  return new Map<string, BenchResource>([
    ['/run', {
      contentType: 'text/html; charset=utf-8',
      body: html,
      headers: {
        // `sandbox` without allow-same-origin gives the page an origin of its own with no storage.
        'content-security-policy': [
          'sandbox allow-scripts',
          "default-src 'none'",
          `script-src ${BENCH_ORIGIN} ${input.nodeOrigin} 'unsafe-eval' blob:`,
          "style-src 'unsafe-inline'",
          'img-src data: blob:',
          'media-src data: blob:',
          'worker-src blob:',
          'connect-src data: blob:',
        ].join('; '),
      },
    }],
    ['/harness.js', { contentType: js, body: harnessJs(input.fixtures, input.label) }],
    ['/part.js', { contentType: js, body: input.text }],
    ['/promises.js', { contentType: js, body: input.script }],
  ]);
}
