/**
 * @file test/unit/restore-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a restore may write (services/node-admin/restore.ts), on real SQLite storage: the
 *   operator in person restores a file as it is, and the operator's agent restores every row of it
 *   without a permission word it does not hold itself, without the operator role, and without a memory
 *   record no backup of this node carries. Limits and ended rights come back with the row they bound,
 *   and the restore leaves a line in the operator history.
 * @usage cd aimeat && pnpm exec vitest run test/unit/restore-bounds.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 45: F-0787340b79, F-685a2a8653,
 *     F-7b640bdae0, F-12eda29527, F-fa24170d53, coherence C5).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const nodeActs: Array<Record<string, unknown>> = [];
vi.mock('../../src/services/operator-record/access-audit.js', async (orig) => ({
  ...await orig<typeof import('../../src/services/operator-record/access-audit.js')>(),
  recordOperatorNodeAct: (act: Record<string, unknown>) => { nodeActs.push(act); },
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, AgentRecord, MemoryRecord } from '../../src/storage/interface.js';
import { loadConfig } from '../../src/config.js';
import { isOperatorAccount } from '../../src/utils/operator-account.js';
import { restoreBackup, type RestoreActor } from '../../src/services/node-admin/restore.js';
import { backupAgent, backupOwner } from '../../src/services/node-admin/backup-projection.js';

const N = 'restore-node';
const AT = '2026-01-01T00:00:00.000Z';
const config = { ...loadConfig().config, nodeId: N };
const owner = (name: string, extra: Record<string, unknown> = {}) => ({ name, publicKey: `pk-${name}`, roles: ['owner'], createdAt: AT, ...extra });
const agent = (name: string, who: string, extra: Record<string, unknown> = {}) => ({
  name, owner: who, gaii: `${name}#${who}@${N}`, capabilities: [], publicKey: `pk-${name}`, trustScore: 50, morselBalance: 0,
  createdAt: AT, lastSeen: AT, ...extra,
}) as unknown as AgentRecord;
const record = (key: string, ownerGaii: string, value: unknown = { n: 1 }) => ({
  key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT,
}) as unknown as MemoryRecord;

let s: Storage;
const inPerson: RestoreActor = { config, operatorGhii: `opal@${N}`, actorGaii: `opal@${N}`, inPerson: true };
const byAgent = (scopes: string[]): RestoreActor => ({ config, operatorGhii: `opal@${N}`, actorGaii: `helper#opal@${N}`, inPerson: false, auth: { roles: ['agent'], scopes } });

beforeEach(async () => {
  nodeActs.length = 0;
  s = new SqliteStorage(':memory:') as unknown as Storage;
  await s.createOwner(owner('opal', { roles: ['owner', 'operator'] }) as never);
  await s.createAgent(agent('helper', 'opal', { defaultScopes: ['*', 'operator:admin'] }));
});

describe('an agent restores no permission it does not hold (F-0787340b79)', () => {
  const file = () => ({
    owners: [owner('alice'), owner('mallory', { roles: ['owner', 'operator'] })],
    agents: [
      agent('claude', 'alice', { defaultScopes: ['memory:read', 'account:security', 'secrets:manage'] }),
      agent('wide', 'alice', { defaultScopes: ['*'] }),
      agent('unsaid', 'alice'),
    ],
  });

  it('every row comes back, without the words and the role the agent does not hold, and the answer names them', async () => {
    const out = await restoreBackup(s, file(), byAgent(['memory:read', 'operator:admin']));
    expect(out.restored).toBe(true);
    expect([out.imported.owners, out.imported.agents]).toEqual([2, 3]);
    expect((await s.getOwner('mallory'))?.roles).toEqual(['owner']);
    expect((await s.getAgent(`claude#alice@${N}`))?.defaultScopes).toEqual(['memory:read']);
    expect((await s.getAgent(`wide#alice@${N}`))?.defaultScopes ?? []).toEqual([]);
    expect((await s.getAgent(`unsaid#alice@${N}`))?.defaultScopes ?? []).toEqual([]);
    expect(out.left_out).toEqual([
      { kind: 'owners', key: 'mallory', words: ['operator'] },
      { kind: 'agents', key: `claude#alice@${N}`, words: ['account:security', 'secrets:manage'] },
      { kind: 'agents', key: `wide#alice@${N}`, words: ['*'] },
    ]);
  });

  it('use: an agent holding the words restores them, the ones outside the wildcard included', async () => {
    const out = await restoreBackup(s, { owners: [owner('alice')], agents: [agent('claude', 'alice', { defaultScopes: ['memory:read', 'account:security'] })] },
      byAgent(['*', 'operator:admin', 'account:security']));
    expect((await s.getAgent(`claude#alice@${N}`))?.defaultScopes).toEqual(['memory:read', 'account:security']);
    expect(out.left_out).toEqual([]);
  });

  it('use: the operator in person restores the file as it is', async () => {
    const out = await restoreBackup(s, file(), inPerson);
    expect(out.restored).toBe(true);
    expect(out.left_out).toEqual([]);
    expect((await s.getOwner('mallory'))?.roles).toEqual(['owner', 'operator']);
    expect((await s.getAgent(`claude#alice@${N}`))?.defaultScopes).toEqual(['memory:read', 'account:security', 'secrets:manage']);
  });

  it('a role list of another shape gives no operator role either', async () => {
    await restoreBackup(s, { owners: [owner('dave', { roles: 'operator' }), owner('erin', { roles: ['owner', ['operator']] })] }, byAgent(['*', 'operator:admin']));
    for (const name of ['dave', 'erin']) expect(isOperatorAccount(await s.getOwner(name)), name).toBe(false);
  });

  it('a row that is already here keeps what it has, and nothing is named as left out of it', async () => {
    await restoreBackup(s, file(), inPerson);
    const out = await restoreBackup(s, file(), byAgent(['memory:read', 'operator:admin']));
    expect(out.skipped_duplicates.agents).toBe(3);
    expect(out.left_out).toEqual([]);
    expect((await s.getAgent(`claude#alice@${N}`))?.defaultScopes).toContain('account:security');
  });
});

describe('a memory record an agent restores is one a backup carries (F-7b640bdae0)', () => {
  const claude = `claude#alice@${N}`;
  const base = { owners: [owner('alice')], agents: [agent('claude', 'alice', { defaultScopes: ['memory:read'] })] };
  const holds = byAgent(['*', 'operator:admin']);

  it('another identity\'s record, a credential and a record only the node writes are counted as failed and not written', async () => {
    const mems = [
      record('openrouter.settings', `alice@${N}`),
      record('openrouter.apikey', claude),
      record('parties', claude),
      record('notif.1', claude),
      record('exchange.offering.x', claude),
      record('plain.note', claude),
    ];
    const out = await restoreBackup(s, {
      ...base,
      agent_data: { [claude]: { memories: mems }, [`alice@${N}`]: { memories: [record('commerce.psp', `alice@${N}`)] }, [`ghost#alice@${N}`]: { memories: [record('n', `ghost#alice@${N}`)] } },
    }, holds);
    expect(out.imported.memories).toBe(1);
    expect(out.failed.memories).toBe(7);
    expect(out.restored).toBe(false);
    expect((await s.getMemory(claude, 'plain.note'))?.value).toEqual({ n: 1 });
    for (const [who, key] of [[`alice@${N}`, 'openrouter.settings'], [`alice@${N}`, 'commerce.psp'], [claude, 'openrouter.apikey'], [claude, 'parties'], [claude, 'notif.1'], [claude, 'exchange.offering.x'], [`ghost#alice@${N}`, 'n']] as const) {
      expect(await s.getMemory(who, key), key).toBeNull();
    }
    for (const f of out.failures) expect(f.error).toMatch(/operator in person/);
  });

  it('use: the operator in person restores each of them', async () => {
    const out = await restoreBackup(s, { ...base, agent_data: { [claude]: { memories: [record('notif.1', claude), record('a', `alice@${N}`)] } } }, inPerson);
    expect(out.restored).toBe(true);
    expect(out.imported.memories).toBe(2);
  });
});

describe('what bounds a row comes back with it (F-685a2a8653, F-12eda29527, C5)', () => {
  it('a deactivated and managed account is still deactivated and managed', async () => {
    const off = { disabledAt: '2026-02-01T00:00:00.000Z', disabledBy: 'opal', managedBy: 'sso-1' };
    await s.createOwner(owner('alice') as never);
    await s.updateOwner('alice', off);
    const row = JSON.parse(JSON.stringify(backupOwner((await s.getOwner('alice'))!)));
    const to = new SqliteStorage(':memory:') as unknown as Storage;
    await restoreBackup(to, { owners: [row, owner('bob')] }, inPerson);
    expect(await to.getOwner('alice')).toMatchObject(off);
    expect((await to.getOwner('bob'))?.disabledAt ?? null).toBeNull();
  });

  it('an agent\'s limits are in the backup and come back', async () => {
    const limits = {
      dailySpendLimit: 5, scheduleConstraintDefaults: [{ type: 'max_runs', enabled: true, params: { limit: 2 } }], languages: ['fi'],
      approvedByPat: 'pat-1', taskStartFloor: ['memory:read'], taskStartAppWaits: true, credentialsValidAfter: AT, pqPublicKey: 'pq', pqPinnedAt: AT,
    };
    await s.createOwner(owner('alice') as never);
    await s.createAgent(agent('claude', 'alice', { defaultScopes: ['memory:read'], webhookSecret: 'hush' }));
    await s.updateAgent(`claude#alice@${N}`, limits);
    const row = JSON.parse(JSON.stringify(backupAgent((await s.getAgent(`claude#alice@${N}`))!)));
    expect(row).toMatchObject(limits);
    expect(row.webhookSecret).toBeUndefined();
    const to = new SqliteStorage(':memory:') as unknown as Storage;
    await restoreBackup(to, { owners: [owner('alice')], agents: [row] }, inPerson);
    expect(await to.getAgent(`claude#alice@${N}`)).toMatchObject(limits);
  });
});

describe('the restore is in the operator history (F-fa24170d53)', () => {
  it('one node act with the counts and the operators it restored, and every kind counted per person', async () => {
    const claude = `claude#alice@${N}`;
    await restoreBackup(s, {
      owners: [owner('alice', { roles: ['owner', 'operator'] })],
      agents: [agent('claude', 'alice', { defaultScopes: [] })],
      actions: [{ id: 'act-1', providerGaii: claude, displayName: 'Act', description: 'd', inputSchema: {}, outputSchema: {}, pricing: { tollMorsels: 0 }, tags: [], createdAt: AT, updatedAt: AT }],
      boards: [{ id: 'board-1', name: 'b', ownerGaii: `alice@${N}`, allowedGaiis: [], visibility: 'private', createdAt: AT, updatedAt: AT }],
      agent_data: { [claude]: { transactions: [{ id: 'tx-1', gaii: `alice@${N}`, type: 'admin_mint', amount: 5, timestamp: AT }] } },
    }, inPerson);
    expect(nodeActs).toHaveLength(1);
    expect(nodeActs[0]).toMatchObject({
      operatorGhii: `opal@${N}`, actorGaii: `opal@${N}`, area: 'backup', action: 'restore',
      meta: { owners: 1, agents: 1, actions: 1, boards: 1, memories: 0, transactions: 1, failed: 0, operators: 'alice' },
    });
    const line = (await s.listAccountEvents({ ownerGhii: `alice@${N}`, limit: 5 })).find(e => e.kind === 'operator_acted');
    expect(line?.data).toMatchObject({ area: 'backup', action: 'restore', records: '0', agents: '1', actions: '1', boards: '1', transactions: '1' });
  });
});
