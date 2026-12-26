/**
 * @file test/unit/restore-removed-agent.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The import of the older JSON backup (services/node-admin/restore.ts) follows the rule of a
 *   whole restore for an agent that was removed: the agent and what it wrote are there again, and the
 *   key in the file, its post-quantum key and its older tokens open nothing until its owner connects it
 *   again. An agent of an account that this import itself brings back keeps its key, as on a new machine.
 *   Real SQLite storage.
 * @usage cd aimeat && pnpm exec vitest run test/unit/restore-removed-agent.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review, decision U3-5).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, AgentRecord, MemoryRecord } from '../../src/storage/interface.js';
import { loadConfig } from '../../src/config.js';
import { restoreBackup, type RestoreActor } from '../../src/services/node-admin/restore.js';
import { backupAgent, backupOwner } from '../../src/services/node-admin/backup-projection.js';

const N = 'restore-node';
const AT = '2026-01-01T00:00:00.000Z';
const CLAUDE = `claude#alice@${N}`;
const config = { ...loadConfig().config, nodeId: N };
const owner = (name: string, extra: Record<string, unknown> = {}) => ({ name, publicKey: `pk-${name}`, roles: ['owner'], createdAt: AT, ...extra });
const agent = (name: string, who: string, extra: Record<string, unknown> = {}) => ({
  name, owner: who, gaii: `${name}#${who}@${N}`, capabilities: [], publicKey: `pk-${name}`, trustScore: 50, morselBalance: 0,
  createdAt: AT, lastSeen: AT, defaultScopes: ['memory:read'], pqPublicKey: 'pq', pqPinnedAt: AT, ...extra,
}) as unknown as AgentRecord;
const inPerson: RestoreActor = { config, operatorGhii: `opal@${N}`, actorGaii: `opal@${N}`, inPerson: true };

let s: Storage;
beforeEach(async () => {
  s = new SqliteStorage(':memory:') as unknown as Storage;
  await s.createOwner(owner('opal', { roles: ['owner', 'operator'] }) as never);
  await s.createOwner(owner('alice') as never);
});

/** The file as GET /v1/admin/backup writes it now. */
async function fileNow() {
  const [alice, claude] = [await s.getOwner('alice'), await s.getAgent(CLAUDE)];
  return JSON.parse(JSON.stringify({
    owners: [backupOwner(alice!)], agents: [backupAgent(claude!)],
    agent_data: { [CLAUDE]: { memories: await s.listMemory(CLAUDE) } },
  })) as { owners: unknown[]; agents: Array<Record<string, unknown>>; agent_data: unknown };
}

describe('an agent removed since the backup', () => {
  it('comes back with what it wrote, and its old key and tokens open nothing', async () => {
    await s.createAgent(agent('claude', 'alice'));
    await s.setMemory({ key: 'note', ownerGaii: CLAUDE, value: { n: 1 }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT } as unknown as MemoryRecord);
    const file = await fileNow();
    await s.deleteAgent(CLAUDE);
    expect(await s.getAgent(CLAUDE)).toBeNull();

    const before = new Date().toISOString();
    const out = await restoreBackup(s, file, inPerson);
    expect(out.restored).toBe(true);
    expect(out.imported.agents).toBe(1);
    const back = await s.getAgent(CLAUDE);
    expect(back?.defaultScopes).toEqual(['memory:read']);
    expect((await s.getMemory(CLAUDE, 'note'))?.value).toEqual({ n: 1 });
    expect(back?.publicKey).not.toBe('pk-claude');
    expect(back?.publicKey).toBeTruthy();
    expect(back?.pqPublicKey ?? null).toBeNull();
    expect(back?.pqPinnedAt ?? null).toBeNull();
    expect((back?.credentialsValidAfter ?? '') >= before).toBe(true);
    expect(out.reconnect).toEqual([CLAUDE]);
  });

  it('gives an agent of an earlier holder of a name no key in the account that has the name now', async () => {
    // bob here is another account than the one in the file: the name was erased and taken again.
    await s.createOwner(owner('bob', { createdAt: '2026-06-01T00:00:00.000Z' }) as never);
    const out = await restoreBackup(s, { owners: [owner('bob')], agents: [agent('helper', 'bob')] }, inPerson);
    expect(out.skipped_duplicates.owners).toBe(1);
    expect((await s.getAgent(`helper#bob@${N}`))?.publicKey).not.toBe('pk-helper');
    expect(out.reconnect).toEqual([`helper#bob@${N}`]);
  });
});

describe('uses kept', () => {
  it('an agent that is still here keeps the key it has now, and nothing is named', async () => {
    await s.createAgent(agent('claude', 'alice'));
    const file = await fileNow();
    await s.updateAgent(CLAUDE, { publicKey: 'pk-new' });
    const out = await restoreBackup(s, file, inPerson);
    expect(out.skipped_duplicates.agents).toBe(1);
    expect(out.reconnect).toEqual([]);
    expect((await s.getAgent(CLAUDE))?.publicKey).toBe('pk-new');
  });

  it('on a new machine an account and its agents come back connected', async () => {
    await s.createAgent(agent('claude', 'alice'));
    const file = await fileNow();
    const to = new SqliteStorage(':memory:') as unknown as Storage;
    const out = await restoreBackup(to, file, inPerson);
    expect(out.reconnect).toEqual([]);
    expect(await to.getAgent(CLAUDE)).toMatchObject({ publicKey: 'pk-claude', pqPublicKey: 'pq', pqPinnedAt: AT });
  });
});
