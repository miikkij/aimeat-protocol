/**
 * @file src/services/app/internal/declared-needs.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a published page SAYS it needs, and the proof that follows from saying it.
 *   A page built on the Atelier kit can declare an area's needs with
 *   `AIMEAT.atelier.requires({ needs: ['session', …] })` (static/sdk-libs/atelier/requires.js)
 *   instead of checking them by hand. The kit then stamps the area's state on its root element
 *   (`data-ak-state`: the stop that stands, or `ready`), which a builder sees in the open app.
 *   So a declared need comes with its own acceptance criteria and the element that proves each, and
 *   this module words them for the publish answer: ready to write, never written for the builder.
 *
 *   Only `session` gets a pair today, because it is the one need whose two sides a builder can
 *   always reach: signed out and signed in. `ai` and `member:<cap>` depend on a setting or a role
 *   the builder's own account may not have.
 *
 *   The read is a text match on the page source, like the scope and register reads beside it
 *   (artifact-lint.ts). A page that builds its `needs` list at run time declares nothing here and
 *   is offered nothing, which is the honest answer.
 * @structure needsLists(html) · declaredNeedsOf(html) · needsProof(owner, filename, html, criteria)
 * @usage import { needsProof } from './declared-needs.js';
 * @version-history
 *   2026-12-16 — The `needs` lists are read in linear time (needsLists): the pattern took 3.5 s on
 *     1 MB of `requires({needs:[` at publish (secaudit 2026-12, F-b0cdee167c). Same answers.
 *   v1.1.0 — 2026-11-28 — The ready-made proof is the two criteria and the element to look for; the
 *     scenarios went with the node's playtest (Jouni, 2026-11-28).
 *   v1.0.0 — 2026-11-27 — Initial (wish-atelier-contextual-templates-pyynt-lohko-ask).
 */
import type { AppCriterion } from '../acceptance-criteria.js';

/** The needs the kit knows; `member:<cap>` is matched by its prefix. */
const KNOWN = new Set(['session', 'ai', 'online']);

/** The ids of the ready-made pair, so a publish that already has them offers nothing twice. */
export const NEEDS_SIGNED_OUT = 'needs-signed-out';
export const NEEDS_SIGNED_IN = 'needs-signed-in';

/** How far after `requires({` its `needs: [` may start, and how long the list may be. */
const CALL_WINDOW = 2000;
const LIST_MAX = 400;

/**
 * The text of each `needs: [ … ]` list a `requires({` call holds, in order: the captures of
 * `/\brequires\s*\(\s*\{[\s\S]{0,2000}?\bneeds\s*:\s*\[([^\]]{0,400})\]/g`, read in linear time.
 * That pattern tried 2000 places after every `requires({` and up to 400 characters at every
 * `needs: [` among them, so 1 MB of `requires({needs:[` took 3.5 s at publish (secaudit 2026-12,
 * F-b0cdee167c). Here every list that closes within 400 characters is found once, and each call
 * takes the first one starting within 2000 characters of its `{`, as the pattern did.
 */
function needsLists(html: string): string[] {
  const lists: Array<{ at: number; end: number; body: string }> = [];
  const open = /\bneeds\s*:\s*\[/g;
  let close = -2; // the first `]` after the last list opened; -1 when there is none
  for (let m = open.exec(html); m; m = open.exec(html)) {
    const from = m.index + m[0].length;
    if (close < from) close = html.indexOf(']', from);
    if (close === -1) break;
    if (close - from <= LIST_MAX) lists.push({ at: m.index, end: close + 1, body: html.slice(from, close) });
  }
  const out: string[] = [];
  const call = /\brequires\s*\(\s*\{/g;
  let next = 0;
  for (let m = call.exec(html); m; m = call.exec(html)) {
    const from = m.index + m[0].length;
    while (next < lists.length && lists[next].at < from) next++;
    const list = lists[next];
    if (!list) break;
    if (list.at - from > CALL_WINDOW) continue;
    out.push(list.body);
    call.lastIndex = list.end;
  }
  return out;
}

/**
 * The needs a page declares in literal `requires({ … needs: [ … ] … })` calls, in the order first
 * seen, without repeats. Unknown words are left out: the kit says those on the page itself.
 */
export function declaredNeedsOf(html: string): string[] {
  const found: string[] = [];
  for (const list of needsLists(html)) {
    for (const item of list.split(',')) {
      const word = item.trim().replace(/^['"`]|['"`]$/g, '');
      const ok = KNOWN.has(word) || /^member:[A-Za-z0-9_.-]{1,40}$/.test(word);
      if (ok && !found.includes(word)) found.push(word);
    }
  }
  return found;
}

/**
 * The publish answer's line about declared needs: empty when the page declares none, when it
 * does not declare `session`, or when both ready-made criteria are already in the spec.
 */
export function needsProof(
  ownerName: string, filename: string, html: string, criteria?: readonly AppCriterion[],
): Record<string, unknown> {
  const needs = declaredNeedsOf(html);
  if (!needs.includes('session')) return {};
  const have = new Set((criteria ?? []).map(c => c.id));
  if (have.has(NEEDS_SIGNED_OUT) && have.has(NEEDS_SIGNED_IN)) return {};
  const ready = {
    criteria: [
      { id: NEEDS_SIGNED_OUT, text: 'A visitor who is not signed in sees the sign-in stop in place of the area.', check: 'scenario' },
      { id: NEEDS_SIGNED_IN, text: 'A signed-in person sees the area\'s own content.', check: 'scenario' },
    ],
    // What to look for in the open app, one element per criterion: the kit stamps the state there.
    look_for: {
      [NEEDS_SIGNED_OUT]: '[data-ak-requires][data-ak-state="signIn"]',
      [NEEDS_SIGNED_IN]: '[data-ak-requires][data-ak-state="ready"]',
    },
  };
  return {
    declared_needs: needs,
    needs_proof: `This page declares what it needs with AIMEAT.atelier.requires (${needs.join(', ')}), and the kit stamps the area's state on its element, so the proof is ready-made. Add the two criteria in \`needs_proof_ready.criteria\` to this app's list with aimeat_app_manage { action: "criteria_set", owner: "${ownerName}", filename: "${filename}" }. Open the app in a browser of your own, once signed out and once signed in, and see the element \`needs_proof_ready.look_for\` names for each; then set each line evidenced with what you saw.`,
    needs_proof_ready: ready,
  };
}
