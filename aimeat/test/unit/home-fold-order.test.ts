/**
 * @file home-fold-order.test.ts
 * @description The home's sections in the person's own order (public/views/surface/home-order.js,
 *   home.prefs `sectionOrder`): the sections move, and a block the person never placed keeps its
 *   place at the top, at the end, or after the block it follows in the layout.
 * @usage pnpm exec vitest run test/unit/home-fold-order.test.ts
 * @version-history
 *   2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   2026-12-02 — Initial (wish-koti-osiot-voi-taittaa-kiinni-ja-kiinni-oleva-osio-kertoo-ly).
 */
import { describe, expect, it } from 'vitest';
// @ts-expect-error a browser module under public/ with no declaration file
import { orderBlocks } from '../../public/views/surface/home-order.js';

const layout = ['nameplate', 'waiting', 'overview', 'fleet', 'agents', 'feed', 'trust'].map((key) => ({ key }));
const keys = (blocks: Array<{ key: string }>) => blocks.map((b) => b.key);

describe('the home in the person\'s order', () => {
  it('keeps the layout when the person chose no order', () => {
    expect(keys(orderBlocks(layout, []))).toEqual(keys(layout));
    expect(keys(orderBlocks(layout, ['gone', 'also-gone']))).toEqual(keys(layout));
  });

  it('moves the last section first and leaves the blocks around it where they belong', () => {
    // The person put the events first. The nameplate stays on top, the AI-content note at the end,
    // and the agents' line stays under the Overview.
    const order = ['feed', 'waiting', 'overview', 'agents'];
    expect(keys(orderBlocks(layout, order))).toEqual(['nameplate', 'feed', 'waiting', 'overview', 'fleet', 'agents', 'trust']);
  });

  it('passes over a key the layout no longer has and a key named twice', () => {
    const order = ['agents', 'removed', 'agents', 'waiting'];
    expect(keys(orderBlocks(layout, order))).toEqual(['nameplate', 'agents', 'waiting', 'overview', 'fleet', 'feed', 'trust']);
  });

  it('returns every block once', () => {
    const out = keys(orderBlocks(layout, ['feed', 'agents', 'overview', 'waiting']));
    expect(out.slice().sort()).toEqual(keys(layout).sort());
  });
});
