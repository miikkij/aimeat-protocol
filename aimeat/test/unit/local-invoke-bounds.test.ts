/**
 * @file test/unit/local-invoke-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The serve daemon's invoke queue (src/cli/connect/mcp/local-invoke.ts InvokeChannel)
 *   bounds what a tunnel `invoke` frame from the node may ask of it:
 *   - a `timeout_ms` past INVOKE_TIMEOUT_MAX_MS (30 minutes, the longest the node's own settings let a
 *     crew call wait) is held to that limit;
 *   - at most INVOKE_PENDING_MAX (1000) invokes are pending at once; the next is answered at once as
 *     QUEUE_FULL and is not queued;
 *   - the use kept: a timeout_ms inside the limit is kept as the node sent it, and a slot freed by an
 *     answer takes a new invoke.
 * @usage cd aimeat && pnpm exec vitest run test/unit/local-invoke-bounds.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review U7, decision item 8, lead 172).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { InvokeChannel, INVOKE_PENDING_MAX, INVOKE_TIMEOUT_MAX_MS } from '../../src/cli/connect/mcp/local-invoke.js';

function channel() {
  const replies: Array<{ id: string; ok: boolean; result: unknown }> = [];
  const ch = new InvokeChannel((id, ok, result) => replies.push({ id, ok, result }));
  return { ch, replies };
}

afterEach(() => { vi.useRealTimers(); });

describe('the daemon bounds a tunnel invoke (U7 item 8)', () => {
  it('the limits are 30 minutes for one invoke and 1000 pending invokes', () => {
    expect(INVOKE_TIMEOUT_MAX_MS).toBe(1_800_000);
    expect(INVOKE_PENDING_MAX).toBe(1000);
  });

  it('a timeout_ms past the limit is held to it, and the invoke goes when the limit passes', async () => {
    vi.useFakeTimers();
    const { ch } = channel();
    await ch.next(0);
    ch.handleInvoke({ id: 'long', capability: 'crew.try', input: {}, timeout_ms: 365 * 24 * 3600 * 1000 });
    expect(ch.pendingCount()).toBe(1);
    vi.advanceTimersByTime(INVOKE_TIMEOUT_MAX_MS + 1);
    expect(ch.pendingCount()).toBe(0);
    expect(ch.result('long', true, {})).toBe(false);
  });

  it('the consumer is told the limited timeout, not the one the node sent', async () => {
    const { ch } = channel();
    await ch.next(0);
    ch.handleInvoke({ id: 'big', capability: 'crew.try', input: {}, timeout_ms: Number.MAX_SAFE_INTEGER });
    const item = await ch.next(0);
    expect(item?.timeout_ms).toBe(INVOKE_TIMEOUT_MAX_MS);
    ch.drainWaiters();
  });

  it('past 1000 pending invokes the next is refused at once as QUEUE_FULL and is not queued', async () => {
    const { ch, replies } = channel();
    await ch.next(0);
    for (let i = 0; i < INVOKE_PENDING_MAX; i++) ch.handleInvoke({ id: `i${i}`, capability: 'crew.validate', input: {} });
    expect(ch.pendingCount()).toBe(INVOKE_PENDING_MAX);
    expect(replies).toEqual([]);
    ch.handleInvoke({ id: 'over', capability: 'crew.validate', input: {} });
    expect(ch.pendingCount()).toBe(INVOKE_PENDING_MAX);
    expect(replies).toHaveLength(1);
    expect(replies[0].id).toBe('over');
    expect(replies[0].ok).toBe(false);
    expect((replies[0].result as { code: string }).code).toBe('QUEUE_FULL');
    expect(ch.result('over', true, {})).toBe(false);
    ch.drainWaiters();
  });

  it('use kept: a timeout_ms inside the limit is kept, and a freed slot takes a new invoke', async () => {
    const { ch, replies } = channel();
    await ch.next(0);
    for (let i = 0; i < INVOKE_PENDING_MAX; i++) ch.handleInvoke({ id: `i${i}`, capability: 'crew.validate', input: {}, timeout_ms: 300_000 });
    const first = await ch.next(0);
    expect(first?.timeout_ms).toBe(300_000);
    expect(ch.result(first!.id, true, { errors: [] })).toBe(true);
    ch.handleInvoke({ id: 'after', capability: 'crew.validate', input: {} });
    expect(ch.pendingCount()).toBe(INVOKE_PENDING_MAX);
    expect(replies.map(r => r.id)).toEqual([first!.id]);
    ch.drainWaiters();
  });
});
