/**
 * @file test/unit/memory-read-public-order.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_memory_read_public (mcp/memory-extended.ts) decides who may read a record before
 *   the classification reader runs, as GET /v1/memory/:gaii/:key does (services/memory/record-read.ts).
 *   Coherence review m10, C6: the tool ran the classification reader (presentMemory) on every stored
 *   record before deciding, so another account's agent probing a private key ran it on the owner's
 *   record; the reader writes every refusal into the owner's classification audit log
 *   (services/classification/reader.ts), which the REST read never does for a reader it refuses.
 *
 *   FAIL FIRST, 2026-12-14: against the source before this change, the probe test was red (one
 *   classification read before the refusal); the public read passed before and after.
 * @usage cd aimeat && pnpm exec vitest run test/unit/memory-read-public-order.test.ts
 * @version-history
 *   2026-12-14 — Initial (security review m10, C6).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';

const shown = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock('../../src/services/classification/present-memory.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/services/classification/present-memory.js')>();
  return {
    ...real,
    presentMemory: async (reader: Parameters<typeof real.presentMemory>[0], record: Parameters<typeof real.presentMemory>[1]) => {
      shown.calls.push(record.key);
      return real.presentMemory(reader, record);
    },
  };
});

const { registerMemoryExtendedTools } = await import('../../src/mcp/memory-extended.js');
const { agentSessionCaller } = await import('../../src/services/caller-context.js');

const NODE = 'read-public-node';
const ALICE = `alice@${NODE}`;
const BOB_AGENT = `helper#bob@${NODE}`;
const config = { nodeId: NODE, consentEnabled: true, classificationMode: 'off' } as unknown as AimeatConfig;
const at = new Date().toISOString();

describe('aimeat_memory_read_public', () => {
  let storage: InstanceType<typeof SqliteStorage>;
  let call: (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>;

  beforeAll(async () => {
    storage = new SqliteStorage(':memory:');
    for (const [key, visibility] of [['notes.private', 'private'], ['notes.public', 'public']] as const) {
      await storage.setMemory({ key, ownerGaii: ALICE, value: { text: key }, visibility, tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
    }
    const tools = new Map<string, typeof call>();
    const mcp = { registerTool: (name: string, _def: unknown, fn: typeof call) => { tools.set(name, fn); } };
    registerMemoryExtendedTools(mcp as never, storage as unknown as Storage, config, () => BOB_AGENT, () => undefined, () => undefined,
      () => agentSessionCaller(BOB_AGENT, 'bob', ['memory:read'], NODE, storage as unknown as Storage));
    call = tools.get('aimeat_memory_read_public')!;
  });
  afterAll(() => { storage.close(); });

  it('another account\'s agent probing a private key is answered as a missing key, with no classification read', async () => {
    shown.calls.length = 0;
    const out = await call({ gaii: ALICE, key: 'notes.private' });
    expect(out.isError).toBe(true);
    expect(out.content[0].text).toBe('Memory entry not found');
    expect(shown.calls).toEqual([]);
  });

  it('a public record is read whole, through the classification reader once', async () => {
    shown.calls.length = 0;
    const out = await call({ gaii: ALICE, key: 'notes.public' });
    expect(out.isError).toBeFalsy();
    expect(JSON.parse(out.content[0].text).value).toEqual({ text: 'notes.public' });
    expect(shown.calls).toEqual(['notes.public']);
  });
});
