/**
 * @file test/unit/publish-decision-two-processes.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One publish request decided in two node processes at the same moment (services/publish-requests/queue.ts).
 *   The second process is a second copy of the modules on the same store: its own queue in memory, its own
 *   start and its own port, as two processes have during a deploy without a gap. An approval and a decline
 *   at once carry out one of them: the other answers 409 ALREADY_DECIDED, and what is public agrees with
 *   the recorded decision.
 * @usage cd aimeat && pnpm exec vitest run test/unit/publish-decision-two-processes.test.ts
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial. Red before the queue held the lease: both decisions answered ok.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, CortexExtensionRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';

const NODE = 'n';
const ALICE = `alice@${NODE}`;
const AGENT = `claude#${ALICE}`;

/** A node process: its own copy of every module, and its own port. */
async function nodeProcess(port: number, config: AimeatConfig) {
  vi.resetModules();
  const mine = { ...config, port } as AimeatConfig;
  const [ask, decide, store, caller, lease] = await Promise.all([
    import('../../src/services/publish-requests/ask.js'),
    import('../../src/services/publish-decisions/decide.js'),
    import('../../src/services/publish-requests/store.js'),
    import('../../src/services/caller-context.js'),
    import('../../src/services/process-lease.js'),
  ]);
  const owner = () => ({ caller: caller.callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: ['*'] }, NODE, storage) });
  const ctx = { storage, config: mine };
  await lease.startProcessLease(storage, mine);
  return {
    lease, store, ctx,
    file: () => ask.fileAsk(ctx, 'alice', { principal: AGENT, kind: 'agent' as const, sub: AGENT }, {
      kind: 'cortex', target: { name: 'cx', version: '1.0.0' }, title: 'the cortex library cx', name: 'cx',
      change: { field: 'visibility', from: 'private', to: 'public' },
    }),
    decide: (id: string, decision: 'approve' | 'decline') => decide.decidePublishRequest(ctx, owner(), id, decision),
  };
}

let storage: Storage;
let a: Awaited<ReturnType<typeof nodeProcess>>;
let b: Awaited<ReturnType<typeof nodeProcess>>;

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://n.test', publishGate: 'agents', nodeProcesses: 'multiple' } as AimeatConfig;
  const now = new Date().toISOString();
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: now } as never);
  await storage.createCortexExtension({
    name: 'cx', namespace: 'alice', shortName: 'cx', apiVersion: 'cortex.aimeat.org/v1', version: '1.0.0',
    description: 'd', author: 'alice', tags: [], labels: {}, status: 'inactive', visibility: 'private', installedAt: now, installedBy: 'alice',
    manifest: 'apiVersion: cortex.aimeat.org/v1\nkind: Extension\nmetadata:\n  name: cx\n  description: d\n',
    components: [], activationArtifacts: { libFiles: [], seedDataKeys: [] } as never,
  } as CortexExtensionRecord);
  a = await nodeProcess(41001, config);
  b = await nodeProcess(41002, config);
}, 60_000);
afterEach(async () => {
  await a.lease.releaseProcessLease();
  await b.lease.releaseProcessLease();
  (storage as unknown as SqliteStorage).close();
});

const visibility = async () => (await storage.getCortexExtension('cx'))?.visibility;
const leases = async () => (await storage.listMemory(`system@${NODE}`, { prefix: 'lease.publish-requests.' })).length;

describe('one publish request decided in two processes at once', () => {
  it.each([['approve', 'decline'], ['decline', 'approve']] as const)('%s and %s: one is carried out, the other is told it is decided', async (first, second) => {
    const filed = await a.file();
    if (!filed.ok) throw new Error(filed.message);
    const outs = await Promise.all([a.decide(filed.request.id, first), b.decide(filed.request.id, second)]);
    expect(outs.filter(o => o.ok)).toHaveLength(1);
    expect(outs.find(o => !o.ok)).toMatchObject({ status: 409, code: 'ALREADY_DECIDED' });
    const settled = await a.store.readPublishRequest(storage, ALICE, filed.request.id);
    const won = outs.find(o => o.ok) as { decision: string };
    expect(settled?.state).toBe(won.decision === 'approve' ? 'approved' : 'declined');
    expect(await visibility()).toBe(won.decision === 'approve' ? 'public' : 'private');
    expect(await leases()).toBe(0);
  });

  it('two asks for the same thing in two processes are one request', async () => {
    const [x, y] = await Promise.all([a.file(), b.file()]);
    if (!x.ok || !y.ok) throw new Error('refused');
    expect(x.request.id).toBe(y.request.id);
    expect(await a.store.listPublishRequests(storage, ALICE)).toHaveLength(1);
  });

  it('KEPT: a request filed in one process is approved in the other', async () => {
    const filed = await a.file();
    if (!filed.ok) throw new Error(filed.message);
    expect(await b.decide(filed.request.id, 'approve')).toMatchObject({ ok: true });
    expect(await visibility()).toBe('public');
  });

  it('a record nothing waits on is deleted without the lease, and one that waits is settled', async () => {
    const taken = vi.spyOn(storage, 'createMemoryIfAbsent');
    expect(await a.store.settleRequestsForBinnedRecord(a.ctx, ALICE, ALICE, 'notes.x')).toBe(0);
    expect(await a.store.settleRequestsForRemovedAgent(a.ctx, ALICE, 'crew-model', { agent: 'claude' }, 'claude', AGENT)).toBe(0);
    expect(taken).not.toHaveBeenCalled();
    const now = new Date().toISOString();
    await storage.setMemory({ key: 'notes.x', ownerGaii: ALICE, value: 'v', visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now });
    const filed = await a.store.filePublishRequest(a.ctx, ALICE, {
      kind: 'memory', target: { namespace: ALICE, key: 'notes.x', version: 1 }, title: 'x', name: 'x',
      change: { field: 'visibility', from: 'private', to: 'public' }, requested_by: { principal: AGENT, kind: 'agent', sub: AGENT },
    });
    if (!filed.ok) throw new Error(filed.message);
    expect(await b.store.settleRequestsForBinnedRecord(b.ctx, ALICE, ALICE, 'notes.x')).toBe(1);
    expect((await a.store.readPublishRequest(storage, ALICE, filed.request.id))?.state).toBe('outdated');
  });
});
