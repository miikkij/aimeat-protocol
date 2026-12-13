/**
 * @file src/services/app/function-use.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The AI functions an app says it uses, read from its meta at publish:
 *   `<meta name="aimeat-functions" content="aifn:alice/rate-offer aifn:alice/summarise">`.
 *   The publish answer then tells the owner which functions people who use the app run through it,
 *   and which of them are not bound to the app yet (spec section 14: the node says it at publish).
 *   A function runs for another person through the app only when the function itself binds the app
 *   (its visibility.bindings, which only the function's owner writes): the meta tells, the binding allows.
 * @structure appFunctionIds(html) · functionUseHints(storage, appRef, html)
 * @version-history
 *   v1.0.1 — 2026-12-13 — The meta tag is found by scanning, not by one pattern over the page, which ran in
 *     quadratic time on a publisher's crafted HTML (code scanning #1880).
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 3).
 */
import type { Storage } from '../../storage/interface.js';
import { loadFunctionForRow } from '../ai-functions/store.js';
import { withDefaults } from '../ai-functions/definition.js';

const NAME_RE = /\bname\s*=\s*["']aimeat-functions["']/i;
const CONTENT_RE = /\bcontent\s*=\s*["']([^"']*)["']/i;
const ID_RE = /^aifn:[a-z0-9][a-z0-9-]{0,63}\/[a-z0-9][a-z0-9-]{1,59}$/;

/**
 * The first `<meta …>` tag naming aimeat-functions. The HTML is the publisher's input, so the tags are
 * found by scanning, each character read once, and the patterns above run on one tag only: a single
 * pattern over the whole page ran in quadratic time on a `<meta ` with no closing `>` (code scanning #1880).
 */
function functionsMetaTag(html: string): string | null {
  const lower = html.toLowerCase();
  let at = lower.indexOf('<meta');
  while (at !== -1) {
    const end = html.indexOf('>', at);
    if (end === -1) return null;
    const tag = html.slice(at, end + 1);
    if (/^<meta\s/i.test(tag) && NAME_RE.test(tag)) return tag;
    at = lower.indexOf('<meta', end + 1);
  }
  return null;
}

/** The function ids the app's meta names, at most 20. */
export function appFunctionIds(html: string): string[] {
  const tag = functionsMetaTag(html);
  const content = tag ? CONTENT_RE.exec(tag)?.[1] ?? '' : '';
  return [...new Set(content.split(/[\s,]+/).filter(id => ID_RE.test(id)))].slice(0, 20);
}

/** What the publish answer says about them: which run through the app, and which are not bound to it yet. */
export async function functionUseHints(storage: Storage, appRef: string, html: string): Promise<string[]> {
  const ids = appFunctionIds(html);
  if (ids.length === 0) return [];
  const bound: string[] = [];
  const unbound: string[] = [];
  for (const id of ids) {
    const cap = await storage.getCapability(id);
    const rec = cap ? await loadFunctionForRow(storage, cap) : null;
    const cur = rec?.versions.find(v => v.version === rec.current)?.def;
    const binds = cur ? withDefaults(cur).visibility.bindings.some(b => 'app' in b && b.app === appRef) : false;
    (binds ? bound : unbound).push(id);
  }
  const out: string[] = [];
  if (bound.length) out.push(`The app uses these AI functions: ${bound.join(', ')}. People who use the app can run them through the app, on the payer each function names, and cannot call them anywhere else unless the function allows it.`);
  if (unbound.length) out.push(`The app names AI functions that are not bound to it: ${unbound.join(', ')}. A person other than you can run one through the app only when the function's owner binds it to ${appRef} (function.visibility.bindings).`);
  return out;
}
