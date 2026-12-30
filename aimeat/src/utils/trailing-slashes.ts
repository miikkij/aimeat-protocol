/**
 * @file src/utils/trailing-slashes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Takes the trailing slashes off an address or a folder name. Its own file, importing
 *   nothing, because the configuration needs it at start: utils/url-validator.ts loads the logger, DNS
 *   and the guarded dispatcher, and a unit test that replaces that module loads the configuration while
 *   the replacement is still being made. url-validator.ts exports the function too, for its callers.
 * @structure stripTrailingSlashes(url)
 * @usage `${stripTrailingSlashes(baseUrl)}/v1/info`
 * @version-history
 *   v1.0.0 — 2026-12-30 — Moved from utils/url-validator.ts unchanged.
 */

/**
 * A base URL with its trailing slashes off, ready to have a path appended.
 *
 * A scan rather than `replace(/\/+$/, '')`: that pattern makes the engine retry from every slash in
 * a run before it can fail, so an address someone else supplied ending in thousands of slashes
 * costs quadratic time. Same answer, one pass, whatever arrives.
 */
export function stripTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url.charCodeAt(end - 1) === 47 /* '/' */) end -= 1;
  return url.slice(0, end);
}
