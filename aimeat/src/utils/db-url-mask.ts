/**
 * @file src/utils/db-url-mask.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The database address (DATABASE_URL) as a text that is safe to print: protocol, host,
 *   port and database name, with the user, the password and every other secret as `*****`. The one
 *   place for it: the start log, `aimeat config` and `aimeat validate` each had a pattern of their own.
 *   The PostgreSQL driver takes a password from the query as well, and an operator may write a
 *   password that a URL needs escaped, so the text is read with doubt: a query value is shown only
 *   when its name is known to be no secret, and where a part could belong to the password it is masked.
 * @structure maskDbUrl(url) → string
 * @usage logger.info(`PostgreSQL (${maskDbUrl(config.dbUrl)})`);
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 77, F-71bbe41e9b and F-72b1a689a0).
 */

const HIDDEN = '*****';

/** The connection parameters that hold no secret and that an operator reads when a connection fails. */
const SHOWN_PARAMS = new Set([
  'host', 'port', 'db', 'ssl', 'sslmode', 'sslnegotiation', 'sslcert', 'sslrootcert', 'uselibpqcompat',
  'application_name', 'fallback_application_name', 'client_encoding', 'encoding', 'connect_timeout',
  'statement_timeout', 'keepalives',
]);

/** One `name=value` of the query, its value hidden unless the name is a known harmless one. */
function maskParam(param: string): string {
  const at = param.indexOf('=');
  if (at < 0) return param === '' ? '' : HIDDEN;
  const name = param.slice(0, at);
  return SHOWN_PARAMS.has(name) ? param : `${name}=${HIDDEN}`;
}

export function maskDbUrl(url: string): string {
  if (url === '') return '';
  const parts = /^([a-z][a-z0-9+.-]*:)?(\/.*)$/is.exec(url.trim());
  // Not an address of any form the driver takes: nothing in it is known to be harmless.
  if (!parts) return HIDDEN;
  const scheme = parts[1] ?? '';
  const rest = parts[2];
  const cut = rest.search(/[?#]/);
  const base = cut < 0 ? rest : rest.slice(0, cut);
  const tail = cut < 0 ? '' : rest.slice(cut);
  // An @ after a ? or # may be the one before the host, with the ? or # inside the password.
  if (tail.includes('@')) return `${scheme}//${HIDDEN}`;

  let shown = base.replace(/^(\/+).*@/s, `$1${HIDDEN}@`);
  if (!base.includes('@') && base.startsWith('//')) {
    // `user:password` with the host forgotten reads as a host and a port that is no number.
    const authority = /^\/\/([^/]*)/.exec(base)![1];
    if (!/^(?:\[[^\]]*\]|[^:]*)(?::\d{0,5})?$/.test(authority)) shown = `//${HIDDEN}`;
  }
  const hash = tail.indexOf('#');
  const query = tail.startsWith('?') ? tail.slice(1, hash < 0 ? undefined : hash) : null;
  return scheme + shown
    + (query === null ? '' : `?${query.split('&').map(maskParam).join('&')}`)
    + (hash < 0 ? '' : `#${HIDDEN}`);
}
