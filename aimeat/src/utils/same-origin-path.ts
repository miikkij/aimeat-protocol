/**
 * @file src/utils/same-origin-path.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Is this address a path of THIS node, the way a browser reads it? The one place that
 *   answers, for every address a request names and a person's browser is then sent to or follows:
 *   the return address of a sign-in round, and the link on a notification or an account event.
 *
 *   A browser does not read an address the way startsWith('/') does. It turns a backslash into a
 *   slash, and drops a tab or a line break before it looks, so `/\evil.example` and
 *   `/<tab>/evil.example` are both `//evil.example` to it: another site. The test was written inline
 *   in seven places as `startsWith('/') && !startsWith('//')`, which admits both, and two of those
 *   did not have the second half at all.
 *
 *   A leaf module, so the notification services can ask it without importing the sign-in tree it
 *   used to live in (services/sso/external-login.ts).
 *
 *   DOT SEGMENTS. A path built from a caller's value (`/v1/ext/${encodeURIComponent(name)}/…`) keeps
 *   `.` and `..`, because encodeURIComponent leaves the dot alone, and every URL parser (a browser's
 *   fetch, undici, `new URL`) then removes them before the request is sent. So `/v1/ext/../auth/refresh`
 *   reaches POST /v1/auth/refresh, not the route the code named. hasDotSegment is asked where such a
 *   path is sent: the node's in-process request (services/request/injector.ts) and the tool dispatch
 *   client (tool-dispatch/api-client.ts); the SPA's api() asks the same rule in public/js/api.js
 *   (secaudit2026nov26). It reads a whole path: a single value about to be encoded is a dot segment
 *   only as `.` or `..`, because encodeURIComponent turns `%2e` into `%252e`.
 * @structure isSameOriginPath · safeRedirectPath · withQueryParam · isDotSegment · hasDotSegment
 * @usage res.redirect(safeRedirectPath(returnUrl, '/profile#access'));
 *        if (hasDotSegment(path)) refuse();
 * @version-history
 *   v1.3.0 — 2026-12-25 — A path that starts with two slashes once its dot parts are removed is refused,
 *     and the two federated sign-in routes ask this function in place of their own test. hasDotSegment
 *     reads a path as a URL parser does, without its tabs, line breaks and a space at its end (security
 *     review portion 55).
 *   v1.2.0 — 2026-11-27 — isDotSegment and hasDotSegment: a path whose URL parsing would remove a
 *     segment is not the path its builder named (secaudit2026nov26, aimeat_invoke and file-open).
 *   v1.1.0 — 2026-11-10 — withQueryParam: adds a query parameter before the fragment. A return
 *     address keeps the page's `#` part, and a marker appended after it was part of the fragment,
 *     so location.search never saw it: a first sign-in from a link ending in `#/` looped back to
 *     the sign-in dialog instead of asking for a username.
 *   v1.0.0 — 2026-09-24 — Moved out of services/sso/external-login.ts and hardened: a backslash or a
 *     control character anywhere refuses the address, and a caller names its own fallback.
 */

/**
 * True when `raw` is a path of this node: it starts with exactly one slash, as written and once a
 * parser has removed its dot parts, and it holds no backslash and no control character anywhere,
 * since no path of this node has either.
 */
export function isSameOriginPath(raw: unknown): raw is string {
  if (typeof raw !== 'string' || !raw.startsWith('/') || raw.startsWith('//')) return false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    // 0x5C is the backslash; below 0x20, and 0x7F, are the control characters.
    if (c === 0x5c || c < 0x20 || c === 0x7f) return false;
  }
  // `/.//other.example` is a path of this node, and it becomes `//other.example`, another site, for
  // a reader that takes the parsed pathname: the parser has removed the dot part.
  return URL.canParse(raw, 'http://node.invalid') && !new URL(raw, 'http://node.invalid').pathname.startsWith('//');
}

/**
 * A return address this node will send a browser to: `raw` when it is a path of this node, and
 * `fallback` otherwise. An empty fallback lets a caller tell "no safe address" apart from the root.
 */
export function safeRedirectPath(raw: unknown, fallback = '/'): string {
  return isSameOriginPath(raw) ? raw : fallback;
}

/**
 * True when `segment` is one a URL parser treats as `.` or `..` (WHATWG URL, path state): the dot
 * itself or its percent-encoding `%2e`, in either case, alone or twice.
 */
export function isDotSegment(segment: string): boolean {
  const s = segment.toLowerCase().replaceAll('%2e', '.');
  return s === '.' || s === '..';
}

/**
 * True when the path part of `path` (before `?` or `#`) holds a dot segment, so a URL parser would
 * send another path than the one written. A backslash separates segments too, as it does in an
 * http(s) URL.
 */
export function hasDotSegment(path: string): boolean {
  // A URL parser first removes every tab and line break, and a space or a control character at the end.
  const kept = path.replace(/[\t\n\r]/g, '');
  let last = kept.length;
  while (last > 0 && kept.charCodeAt(last - 1) <= 32) last--;
  const text = kept.slice(0, last);
  const end = text.search(/[?#]/);
  const head = end < 0 ? text : text.slice(0, end);
  return head.split(/[/\\]/).some(isDotSegment);
}

/**
 * `path` with `name=value` added to its query, before any fragment. Everything after the first `#`
 * is the fragment, which a browser keeps out of location.search, so a parameter appended to the
 * end of `/app.html#/` would be invisible to the page that reads it.
 */
export function withQueryParam(path: string, name: string, value: string): string {
  const hashAt = path.indexOf('#');
  const head = hashAt < 0 ? path : path.slice(0, hashAt);
  const fragment = hashAt < 0 ? '' : path.slice(hashAt);
  const param = `${encodeURIComponent(name)}=${encodeURIComponent(value)}`;
  const sep = !head.includes('?') ? '?' : head.endsWith('?') || head.endsWith('&') ? '' : '&';
  return `${head}${sep}${param}${fragment}`;
}
