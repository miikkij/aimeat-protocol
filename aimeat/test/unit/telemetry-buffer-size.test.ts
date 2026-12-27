/**
 * @file test/unit/telemetry-buffer-size.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How much memory the telemetry events the node keeps may take (services/activity/telemetry-buffer.ts):
 *   a large event is kept with its figures and without the rest, all events together have a limit, and
 *   the agent that holds the most gives way first. No report is refused, and what is counted from a
 *   report is counted from the whole of it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/telemetry-buffer-size.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portions 62 and 67, F-f105b0c79f and F-6b8ceb1907).
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Storage, TelemetryEvent } from '../../src/storage/interface.js';
import {
  initTelemetryBuffer, pushTelemetry, listTelemetryBuffered, bufferedTelemetryCount, evictAgentTelemetry,
  flushTelemetryBuffer, holdTelemetryForErasure, keptTelemetryBytes, MAX_EVENT_DATA_BYTES, MAX_KEPT_BYTES,
} from '../../src/services/activity/telemetry-buffer.js';
import { appendAgentTelemetry } from '../../src/services/agent/telemetry-append.js';

const used: string[] = [];
const agent = (name: string): string => { const g = `${name}#alice@node`; if (!used.includes(g)) used.push(g); return g; };
let n = 0;
const event = (agentGaii: string, data: Record<string, unknown>, type: TelemetryEvent['type'] = 'agent_report'): TelemetryEvent =>
  ({ id: `e${++n}`, agentGaii, type, data, createdAt: new Date(1_800_000_000_000 + n).toISOString() });

afterEach(() => { for (const g of used.splice(0)) evictAgentTelemetry(g); });

describe('the size of the events kept', () => {
  it('one agent\'s two hundred large reports do not stay in memory', () => {
    const g = agent('big');
    for (let i = 0; i < 200; i++) pushTelemetry(event(g, { note: `run ${i}`, log: 'x'.repeat(200_000) }));
    const kept = listTelemetryBuffered(g, { limit: 200 });
    expect(kept).toHaveLength(200);
    expect(JSON.stringify(kept).length).toBeLessThan(200 * 1000);
  });

  it('all agents together stay under the limit, and the agent that holds the most gives way', () => {
    const quiet = agent('quiet');
    pushTelemetry(event(quiet, { text: 'the first report of a quiet agent' }));
    const full = { log: 'y'.repeat(MAX_EVENT_DATA_BYTES - 100) };
    const needed = Math.ceil(MAX_KEPT_BYTES / MAX_EVENT_DATA_BYTES) + 300;
    for (let i = 0; i < needed; i++) pushTelemetry(event(agent(`loud${i % 12}`), full));
    expect(keptTelemetryBytes()).toBeLessThanOrEqual(MAX_KEPT_BYTES);
    expect(bufferedTelemetryCount(quiet)).toBe(1);
    // The newest event of a busy agent is kept, its oldest are not.
    const loud = listTelemetryBuffered(agent(`loud${(needed - 1) % 12}`), { limit: 200 });
    expect(loud[0].id).toBe(`e${n}`);
  });

  it('nothing is counted for an agent that is gone', async () => {
    const before = keptTelemetryBytes();
    pushTelemetry(event(agent('gone'), { text: 'x'.repeat(5000) }));
    pushTelemetry(event('gone2#bob@node', { text: 'x'.repeat(5000) }));
    expect(keptTelemetryBytes()).toBeGreaterThan(before + 10_000);
    evictAgentTelemetry(agent('gone'));
    const release = await holdTelemetryForErasure({ name: 'bob', ghii: 'bob@node' });
    pushTelemetry(event('gone2#bob@node', { text: 'x'.repeat(5000) }));
    release();
    expect(keptTelemetryBytes()).toBe(before);
  });

  it('more than two hundred events of one agent keep the newest two hundred', () => {
    const g = agent('many');
    const before = keptTelemetryBytes();
    for (let i = 0; i < 260; i++) pushTelemetry(event(g, { i }));
    const kept = listTelemetryBuffered(g, { limit: 200 });
    expect(kept).toHaveLength(200);
    expect(kept.map(e => e.data.i)).toEqual(Array.from({ length: 200 }, (_, i) => 259 - i));
    expect(keptTelemetryBytes() - before).toBeLessThan(200 * 400);
  });
});

describe('what an agent reported', () => {
  it('is kept as it was sent up to the limit of one event', () => {
    const g = agent('usual');
    const reports = [
      { model: 'some/model', tokens_in: 1200, tokens_out: 80, duration_ms: 900, cost: 0.002 },
      { summary: 'Read 14 documents.', steps: [{ name: 'read', ok: true }, { name: 'write', ok: false, error: { code: 'X' } }], tags: ['a', 'b'] },
      {},
      { long: 'z'.repeat(20_000), nested: { deep: { deeper: [1, 2, 3] } } },
    ];
    for (const data of reports) pushTelemetry(event(g, data));
    expect(listTelemetryBuffered(g, {}).map(e => e.data).reverse()).toEqual(reports);
  });

  it('keeps its figures and names when the rest is too large, and says so', () => {
    const g = agent('large');
    pushTelemetry(event(g, { model: 'some/model', tokens_in: 1200, tokens_out: 80, cost: 0.5, ok: true, prompt: 'p'.repeat(100_000), steps: [1, 2] }, 'llm_call'));
    expect(listTelemetryBuffered(g, {})[0].data).toEqual({ model: 'some/model', tokens_in: 1200, tokens_out: 80, cost: 0.5, ok: true, data_truncated: true });
  });

  it('is measured in bytes, and many small fields are no way past the limit', () => {
    const g = agent('wide');
    pushTelemetry(event(g, Object.fromEntries(Array.from({ length: 50_000 }, (_, i) => [`k${i}`, i]))));
    pushTelemetry(event(g, { text: '日'.repeat(MAX_EVENT_DATA_BYTES / 2) }));
    pushTelemetry(event(g, { ['k'.repeat(100_000)]: 1 }));
    for (const e of listTelemetryBuffered(g, {})) {
      expect(e.data.data_truncated).toBe(true);
      expect(Buffer.byteLength(JSON.stringify(e.data))).toBeLessThan(MAX_EVENT_DATA_BYTES);
    }
  });

  it('is counted from the whole report: the answer, the tokens and the calls are the same', async () => {
    const activity: Array<{ metric: string; value: number }> = [];
    const usage: Array<Record<string, unknown>> = [];
    const storage = new Proxy({
      async recordActivity(r: { metric: string; value: number }) { activity.push(r); },
      async getAgent() { return { gaii: agent('ledger'), activityStats: undefined }; },
      async updateAgent() { return {}; },
      async appendUsageEvent(e: Record<string, unknown>) { usage.push(e); return e; },
    }, { get: (t, k) => (k in t ? t[k as keyof typeof t] : k === 'then' ? undefined : async () => null) }) as unknown as Storage;
    initTelemetryBuffer(storage);
    const id = await appendAgentTelemetry({ storage, config: { nodeId: 'node' } }, { gaii: agent('ledger'), owner: 'alice' },
      { type: 'llm_call', data: { log: 'x'.repeat(300_000), tokens_in: 700, tokens_out: 30 }, ownerInPerson: false });
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    await flushTelemetryBuffer();
    expect(activity.find(a => a.metric === 'tokens_used')?.value).toBe(730);
    expect(activity.find(a => a.metric === 'ai_calls')?.value).toBe(1);
  });
});
