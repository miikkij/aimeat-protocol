/**
 * @file test/unit/atelier-chart-names.test.ts
 * @description The names under a vertical chart keep to their own column: a name wider than it goes on
 *   two or three lines, and a word that still does not fit ends in an ellipsis. Seen red first in a
 *   browser: seven stages with their counts were written over each other.
 * @usage cd aimeat && pnpm exec vitest run test/unit/atelier-chart-names.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { describe, it, expect } from 'vitest';

const core = '../../src/static/sdk-libs/atelier/' + 'chart-core.js';

describe('a name on the axis', () => {
  it('stays on one line when it fits, and breaks at a space or a middle dot when it does not', async () => {
    const { inLines } = await import(core);
    expect(inLines('Offer', 9)).toEqual(['Offer']);
    expect(inLines('Negotiation · 42', 11)).toEqual(['Negotiation', '42']);
    expect(inLines('Need · 14', 7)).toEqual(['Need', '14']);
    expect(inLines('Waiting for the customer', 9)).toEqual(['Waiting', 'for the', 'customer']);
  });
  it('is at most three lines, each inside the column', async () => {
    const { inLines } = await import(core);
    const lines = inLines('One two three four fives sixes', 5);
    expect(lines).toHaveLength(3);
    expect(lines.every((l: string) => l.length <= 5)).toBe(true);
    expect(inLines('Implementation', 6)).toEqual(['Imple…']);
  });
});
