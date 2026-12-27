/**
 * @file home-fold-order.test.ts
 * @description The home's sections in the person's own order (public/views/home/home-order.js,
 *   home.prefs `sectionOrder`): the sections move, and a block the person never placed keeps its
 *   place at the top, at the end, or after the block it follows in the layout.
 * @usage pnpm exec vitest run test/unit/home-fold-order.test.ts
 * @version-history
 *   2026-12-26 — The order the new view starts with (focusLayout).
 *   2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   2026-12-02 — Initial (wish-koti-osiot-voi-taittaa-kiinni-ja-kiinni-oleva-osio-kertoo-ly).
 */
import { describe, expect, it } from 'vitest';
// @ts-expect-error a browser module under public/ with no declaration file
import { FOCUS_FIRST, focusLayout, orderBlocks } from '../../public/views/home/home-order.js';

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

describe('the order the new view starts with', () => {
  const block = (id: string) => ({ id, key: id });
  const ids = (l: any) => l.blocks.map((b: any) => b.id);

  it('puts the glance, what waits and what happened first, and keeps the rest in the layout\'s order', () => {
    const l = { contentsMenu: false, blocks: ['home.nameplate', 'home.waiting', 'home.chat-door', 'home.overview', 'home.agents', 'home.feed', 'home.trust'].map(block) };
    const out = focusLayout(l);
    expect(ids(out)).toEqual([...FOCUS_FIRST, 'home.chat-door', 'home.agents', 'home.trust']);
    expect(out.contentsMenu).toBe(false);
    expect(ids(l)[1]).toBe('home.waiting');
  });

  it('adds nothing the operator took off, and leaves a block that is inside a group there', () => {
    const l = { blocks: [block('home.agents'), { ...block('common.band'), children: [block('home.feed')] }, block('home.waiting')] };
    const out = focusLayout(l);
    expect(ids(out)).toEqual(['home.waiting', 'home.agents', 'common.band']);
    expect(out.blocks[2].children).toHaveLength(1);
    expect(focusLayout(null)).toBeNull();
  });

  it('gives way to the order the person chose', () => {
    const l = focusLayout({ blocks: ['home.nameplate', 'home.waiting', 'home.overview', 'home.feed'].map(block) });
    expect(orderBlocks(l.blocks, ['home.feed', 'home.waiting', 'home.overview']).map((b: any) => b.id))
      .toEqual(['home.nameplate', 'home.feed', 'home.waiting', 'home.overview']);
  });
});
