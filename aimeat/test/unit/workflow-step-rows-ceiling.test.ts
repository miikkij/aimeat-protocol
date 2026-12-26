/**
 * @file test/unit/workflow-step-rows-ceiling.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The rows a workflow step collects over its calls have a ceiling
 *   (services/workflow/engine-step-rows.ts STEP_ROWS_MAX_CHARS): the step ends at the answer that takes
 *   them past it and makes no further call, paged or once per value. Usage kept: a full row space of
 *   ordinary rows is collected whole.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-step-rows-ceiling.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 78).
 */
import { describe, expect, it } from 'vitest';
import { runForEach, runPaged } from '../../src/services/workflow/engine-step-rows.js';

/** One row of 4 million characters: eight of them come to more than 32 million with their JSON around them. */
const BIG_ROW = { text: 'x'.repeat(4_000_000) };
const answer = (items: unknown[], more: object = {}) => ({ result: { items, ...more }, reads: [], writes: [] });
const paging = (page_size: number, max_pages: number): Parameters<typeof runPaged>[0] =>
  ({ offset_param: 'offset', page_size, items_at: 'items', max_pages });

describe('the rows one workflow step collects', () => {
  it('paged: the step ends at the page that takes them past 32 million characters, and calls no further page', async () => {
    let calls = 0;
    const run = runPaged(paging(1, 20), {}, async () => { calls++; return answer([BIG_ROW]); });
    await expect(run).rejects.toThrow(/^paging: the rows collected up to page 8 .*at most 32 million/);
    expect(calls).toBe(8);
  });

  it('once per value: the step ends at the value that takes them past it, and names the value', async () => {
    let calls = 0;
    const run = runForEach({ param: 'id', values: Array.from({ length: 20 }, (_, i) => `v${i + 1}`), items_at: 'items' }, {}, {}, async () => { calls++; return answer([BIG_ROW]); });
    await expect(run).rejects.toThrow(/^for_each: the rows collected up to id=v8 .*at most 32 million/);
    expect(calls).toBe(8);
  });

  it('kept: a full row space of 50 000 rows at 600 characters a row is collected whole', async () => {
    const row = { text: 'x'.repeat(585) };
    const out = await runPaged({ ...paging(10_000, 10), total_at: 'total' }, {}, async () => answer(Array.from({ length: 10_000 }, () => row), { total: 50_000 }));
    expect(out.result).toMatchObject({ pagesFetched: 5, complete: true });
    expect((out.result as { items: unknown[] }).items).toHaveLength(50_000);
  });

  it('kept: ten values with ordinary answers are merged', async () => {
    const out = await runForEach({ param: 'id', values: Array.from({ length: 10 }, (_, i) => `v${i}`), items_at: 'items' }, {}, {}, async input => answer([{ id: input.id }]));
    expect(out.result).toMatchObject({ callsMade: 10, complete: true });
  });
});
