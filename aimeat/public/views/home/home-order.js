/**
 * @file public/views/home/home-order.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The home's blocks in the order the person chose (home.prefs `sectionOrder`). No
 *   imports, so the rule is tested on its own (test/unit/home-fold-order.test.ts); the fold itself is
 *   views/home/home-fold.js.
 * @structure orderBlocks(blocks, order) · FOCUS_FIRST · focusLayout(layout)
 * @usage const shown = orderBlocks(layout.blocks, prefs.sectionOrder ?? []);
 * @version-history
 *   v1.1.0 — 2026-12-26 — FOCUS_FIRST and focusLayout: the order the new view starts with.
 *   2026-12-27 — Moved from views/surface/ (folder boundaries).
 *   v1.0.0 — 2026-12-02 — Initial (wish-koti-osiot-voi-taittaa-kiinni-ja-kiinni-oleva-osio-kertoo-ly).
 */

/**
 * The blocks the new view of the home starts with (Jouni, 2026-12-26): who the person is, the account
 * at a glance, what waits for them, and what happened.
 */
export const FOCUS_FIRST = ['home.nameplate', 'home.overview', 'home.waiting', 'home.feed'];

/**
 * The home's layout in the new view's order: the blocks of FOCUS_FIRST, then every other block in the
 * layout's order. A block the layout does not have is not added, and one inside a group stays there.
 * @template {{ blocks?: Array<{ id: string, key: string }> } | null} L
 * @param {L} layout
 * @returns {L}
 */
export function focusLayout(layout) {
  if (!layout || !Array.isArray(layout.blocks)) return layout;
  const first = FOCUS_FIRST.flatMap((id) => layout.blocks.filter((b) => b.id === id));
  return { ...layout, blocks: [...first, ...layout.blocks.filter((b) => !first.includes(b))] };
}

/**
 * The layout's blocks in the person's order. The person orders the sections they see; a block they
 * never placed (one with no heading, or one that draws nothing today) keeps its place: before the
 * layout's first placed block it stays at the top (the nameplate), after the last one it stays at
 * the end (the AI-content note), and between two it follows the block before it in the layout (the
 * agents' line under the Overview). A key the layout no longer has is passed over.
 * @template {{ key: string }} B
 * @param {B[]} blocks
 * @param {string[]} order
 * @returns {B[]}
 */
export function orderBlocks(blocks, order) {
  if (!Array.isArray(order) || order.length === 0) return blocks;
  const byKey = new Map(blocks.map((b) => [b.key, b]));
  const placed = [];
  for (const key of order) if (byKey.has(key) && !placed.includes(byKey.get(key))) placed.push(byKey.get(key));
  if (placed.length === 0) return blocks;
  const first = blocks.findIndex((b) => placed.includes(b));
  const last = blocks.length - 1 - [...blocks].reverse().findIndex((b) => placed.includes(b));
  const head = blocks.slice(0, first).filter((b) => !placed.includes(b));
  const tail = blocks.slice(last + 1).filter((b) => !placed.includes(b));
  const out = [...placed];
  for (let i = first + 1; i < last; i += 1) {
    const b = blocks[i];
    if (out.includes(b)) continue;
    let at = out.length;
    for (let j = i - 1; j >= 0; j -= 1) {
      const idx = out.indexOf(blocks[j]);
      if (idx >= 0) { at = idx + 1; break; }
    }
    out.splice(at, 0, b);
  }
  return [...head, ...out, ...tail];
}
