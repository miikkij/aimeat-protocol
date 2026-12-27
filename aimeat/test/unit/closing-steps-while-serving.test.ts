/**
 * @file test/unit/closing-steps-while-serving.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A closing start step that failed is tried again while the node serves
 *   (server-bootstrap/closing-step.ts), so a person may change a record between the step's read of it and
 *   its write. What the person removed, closed, blocked or stored in that moment stays: the step writes and
 *   deletes only on what it read, and decides again when that changed. SQLite in memory, and PostgreSQL when
 *   DATABASE_URL is set. The data map step has its case in data-map-from-publish.test.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/closing-steps-while-serving.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-26 — A removed agent's record, a knowledge package's entries and its audience.
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { SchemaRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { startProcessLease } from '../../src/services/process-lease.js';
import { runOnceOnlyKeepSteps } from '../../src/server-bootstrap/once-only-keep-steps.js';
import { onceOnlyStepState } from '../../src/services/once-only-step.js';
import { deleteFrom, updateMemoryRecord, UNCHANGED } from '../../src/services/record-cas.js';
import { deleteOwnerProviderKey } from '../../src/services/ai/provider-store.js';
import { appendRequest } from '../../src/services/compliance-record/docs.js';
import { CREDENTIAL_SEARCH_REINDEX_KEY, reindexCredentialSearchTextOnce } from '../../src/services/credentials/credential-search-reindex.js';
import { SHARE_SEARCH_REINDEX_KEY } from '../../src/services/share/search-reindex.js';
import { moveErasedLockHoldersOnce } from '../../src/services/csm/erased-lock-holders.js';
import { moveManifestEntryValues } from '../../src/services/knowledge-record/manifest-entry-values.js';
import { narrowRestrictedAudiencesOnce } from '../../src/services/knowledge/restrict-audience-keep.js';
import { engagementKey, forgetAgentEngagements } from '../../src/services/workspace/engagements.js';
import { clearErasedGroupMembersOnce } from '../../src/services/conversation/erased-members.js';
import { settleCommerceOfOlderErasuresOnce } from '../../src/commerce/commerce-erasure.js';
import { putSplit, readSplit } from '../../src/commerce/beneficiary-split.js';
import { PLANS_KEY } from '../../src/commerce/subscriptions.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';

requirePostgresWhenAsked('closing-steps-while-serving');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const LONG_AGO = '2026-01-01T00:00:00.000Z';
const now = () => new Date().toISOString();
const pause = () => new Promise(r => { setTimeout(r, 15); });

describe.each(names)('a start step that runs while the node serves: %s', (provider) => {
  let storage: Storage;
  let config: AimeatConfig;
  let node = '', alice = '', bob = '', carol = '';
  const at = (name: string) => `${name}@${node}`;

  beforeEach(() => {
    storage = storageOf(provider);
    const tag = randomUUID().slice(0, 8);
    node = `cw-${tag}`; alice = `alice${tag}`; bob = `bob${tag}`; carol = `carol${tag}`;
    config = { ...loadConfig().config, nodeId: node, aiProvenance: false } as AimeatConfig;
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  const put = (ownerGaii: string, key: string, value: unknown, updatedAt = now()) => storage.setMemory({
    key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: updatedAt, updatedAt,
  });
  const account = async (name: string, createdAt = now()): Promise<void> => {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt });
    await storage.createGHII({ username: name, nodeId: node, ghii: at(name), displayName: name, verificationLevel: 0, ownerName: name, createdAt, updatedAt: createdAt } as never);
  };

  /** Run `request` once, to its end, before the first call of `methods` goes on to the store. Answers how often it ran. */
  function meanwhile(methods: string | string[], request: () => Promise<unknown>): () => number {
    const target = storage as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
    let ran = 0;
    for (const method of [methods].flat()) {
      const real = target[method]!.bind(storage);
      vi.spyOn(target, method).mockImplementation(async (...args) => {
        if (ran === 0) { ran++; await request(); }
        return real(...args);
      });
    }
    return () => ran;
  }

  /** One start whose first read of `prefix` fails, and the minute after it: the step runs again, and `request` comes right after its read. */
  async function startAndServe(prefix: string, step: string, request: () => Promise<void>): Promise<void> {
    const list = storage.listAllMemory.bind(storage);
    let reads = 0;
    vi.spyOn(storage, 'listAllMemory').mockImplementation(async (q) => {
      if (q?.prefix !== prefix) return list(q);
      if (++reads === 1) throw new Error('connection lost');
      const page = await list(q);
      if (reads === 2) await request();
      return page;
    });
    await startProcessLease(storage, config);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await runOnceOnlyKeepSteps(storage, config);
    expect(await onceOnlyStepState(storage, `system@${node}`, step)).toBe('open');
    await vi.advanceTimersByTimeAsync(61_000);
    vi.useRealTimers();
    await vi.waitFor(async () => expect(await onceOnlyStepState(storage, `system@${node}`, step)).toBe('done'), { timeout: 20_000, interval: 50 });
    expect(reads).toBeGreaterThan(1);
  }

  it('leaves every provider key removed that its owner removes meanwhile', async () => {
    const key = 'ai.apikey.provider.mistral';
    const people = Array.from({ length: 40 }, (_, i) => at(`p${String(i).padStart(3, '0')}`));
    for (const p of [...people, at(carol)]) await put(p, key, { encrypted: `enc:${p}`, set_at: now() });
    let removed = 0;
    await startAndServe('ai.apikey.', CREDENTIAL_SEARCH_REINDEX_KEY, async () => {
      for (const p of people) if (await deleteOwnerProviderKey(storage, p, 'mistral')) removed++;
    });
    expect(removed).toBe(people.length);
    const back: string[] = [];
    for (const p of people) if (await storage.getMemory(p, key)) back.push(p);
    expect(back.length, 'removed keys that are stored again').toBe(0);
    expect((await storage.getMemory(at(carol), key))?.value).toMatchObject({ encrypted: `enc:${at(carol)}` });
  }, 60_000);

  it('leaves a workspace share closed that is closed meanwhile', async () => {
    const org = `org-${randomUUID()}`;
    await storage.createOrganism({
      id: org, name: 'Club', description: '', type: 'group', interests: [], creatorGhii: at(alice), createdBy: at(alice), owners: [], admins: [],
      members: [at(alice)], agentGaiis: [], boardId: '', joinPolicy: 'invite', maxMembers: 10, visibility: 'private', memberVisibility: 'members', moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false },
      memoryNamespace: `organism.${org}`, createdAt: now(), updatedAt: now(),
    } as never);
    await put(at(alice), `organism.${org}.meta.workspaces`, { workspaces: [{ id: 'ws1', name: 'Plans', createdBy: alice }] });
    const key = `organism.${org}.w.ws1.meta.share`;
    await put(at(alice), key, { access: 'open', docs: { 'pages/p1': true }, spaces: {} });
    const closed = { access: 'organism', docs: {}, spaces: {} };
    await startAndServe(key, SHARE_SEARCH_REINDEX_KEY, async () => {
      // As services/workspace/share.ts stores a share: on the version it read.
      expect(await updateMemoryRecord(storage, at(alice), key, rec => (rec ? { value: closed } : UNCHANGED))).toBeTruthy();
    });
    expect((await storage.getMemory(at(alice), key))?.value).toEqual(closed);
  }, 60_000);

  it('stays open when a record changes at every try, and finishes at the next', async () => {
    await put(at(alice), 'ai.apikey.provider.mistral', { encrypted: 'enc:a', set_at: now() });
    const write = storage.setMemoryIfVersion.bind(storage);
    const busy = vi.spyOn(storage, 'setMemoryIfVersion').mockImplementation(async (r, v) => (r.ownerGaii === at(alice) ? null : write(r, v)));
    await expect(reindexCredentialSearchTextOnce(storage, config)).rejects.toThrow('changed under every one');
    expect(await onceOnlyStepState(storage, `system@${node}`, CREDENTIAL_SEARCH_REINDEX_KEY)).toBe('open');
    busy.mockRestore();
    expect(await reindexCredentialSearchTextOnce(storage, config)).toBeGreaterThanOrEqual(1);
    expect((await storage.getMemory(at(alice), 'ai.apikey.provider.mistral'))?.value).toMatchObject({ encrypted: 'enc:a' });
  });

  it('leaves a schema lock removed or taken over that is changed meanwhile', async () => {
    const lock = (keyPattern: string, lockedBy: string): SchemaRecord => ({
      keyPattern, applyTo: 'prefix', schemaJson: { type: 'object' }, schemaMode: 'open', lockedBy, setAt: LONG_AGO, updatedAt: LONG_AGO,
    });
    const [removed, taken, old] = ['removed', 'taken', 'zold'].map(n => `cw.${node}.${n}`) as [string, string, string];
    for (const p of [removed, taken, old]) await storage.setSchema(lock(p, alice));
    // Before the step's first write of a lock, whichever of the storage's two methods that is.
    const ran = meanwhile(['setSchema', 'setSchemaHolder'].filter(m => m in storage), async () => {
      await storage.deleteSchema(removed, 'prefix');
      await storage.deleteSchema(taken, 'prefix');
      await storage.setSchema(lock(taken, at(carol)));
    });
    await moveErasedLockHoldersOnce(storage, config);
    expect(ran()).toBe(1);
    expect(await storage.getSchema(removed, 'prefix')).toBeNull();
    expect((await storage.getSchema(taken, 'prefix'))?.lockedBy).toBe(at(carol));
    expect((await storage.getSchema(old, 'prefix'))?.lockedBy).toMatch(/^erased:/);
    for (const p of [taken, old]) await storage.deleteSchema(p, 'prefix');
  });

  it('leaves a contact blocked, or accepted again for the present account, that is changed meanwhile', async () => {
    await account(bob, LONG_AGO); await account(carol, LONG_AGO);
    for (const owner of [bob, carol]) await storage.setContactState(at(owner), at(alice), 'accepted');
    const ran = meanwhile('deleteContact', async () => {
      await storage.setContactState(at(bob), at(alice), 'blocked');
      await account(alice);
      await pause();
      await storage.setContactState(at(carol), at(alice), 'accepted');
    });
    await clearErasedGroupMembersOnce(storage, config);
    expect(ran()).toBe(1);
    expect((await storage.getContact(at(bob), at(alice)))?.state).toBe('blocked');
    expect((await storage.getContact(at(carol), at(alice)))?.state).toBe('accepted');
  });

  it('leaves the account in a group that took a free name meanwhile and was added', async () => {
    await account(bob, LONG_AGO); await account(carol, LONG_AGO);
    // The step finds alice's name free here, before it reads the groups.
    await storage.setContactState(at(bob), at(alice), 'accepted');
    const id = randomUUID();
    await storage.createConversation({ id, kind: 'group', createdBy: at(bob), participants: [at(bob), at(carol)], createdAt: now(), updatedAt: now() } as never);
    const ran = meanwhile('listConversationRecords', async () => {
      await account(alice);
      await storage.updateConversation(id, { participants: [at(bob), at(carol), at(alice)] });
    });
    await clearErasedGroupMembersOnce(storage, config);
    expect(ran()).toBe(1);
    expect((await storage.getConversation(id))?.participants).toContain(at(alice));
  });

  it('leaves a new agent at work in the workspace it got while the removed one of the name is cleared', async () => {
    const [fresh, old] = ['ws1', 'ws2'].map(ws => engagementKey('org1', ws, alice, 'scout', '')) as [string, string];
    for (const key of [fresh, old]) await put(at(alice), key, { state: 'retired' }, LONG_AGO);
    const removedAt = now();
    await pause();
    // After the step's list, before what it does with the first row.
    const ran = meanwhile(['getMemory', 'deleteMemory'], () => put(at(alice), fresh, { state: 'active' }));
    await forgetAgentEngagements(storage, at(alice), 'scout', removedAt);
    expect(ran()).toBe(1);
    expect((await storage.getMemory(at(alice), fresh))?.value).toEqual({ state: 'active' });
    expect(await storage.getMemory(at(alice), old)).toBeNull();
  });

  it('leaves a record that the next agent of a name gets while the removed one\'s is deleted', async () => {
    const [fresh, old] = ['agents.scout.fresh', 'agents.scout.old'];
    for (const key of [fresh, old]) await put(at(alice), key, 'the removed agent', LONG_AGO);
    const removedAt = now();
    await pause();
    const ran = meanwhile(['deleteMemory', 'deleteMemoryIfVersion'], () => put(at(alice), fresh, 'the new agent'));
    for (const key of [fresh, old]) await deleteFrom(storage, at(alice), key, removedAt);
    expect(ran()).toBe(1);
    expect((await storage.getMemory(at(alice), fresh))?.value).toBe('the new agent');
    expect(await storage.getMemory(at(alice), old)).toBeNull();
  });

  it('leaves no entry record of a knowledge package that is deleted meanwhile', async () => {
    const lines = ['a', 'b'].map(k => ({ key: `packages/p1/${k}`, title: k, visibility: 'private', value: { text: `private ${k}` } }));
    const manifest = { type: 'knowledge-package', name: 'Notes', entries: lines };
    for (const name of [alice, bob]) await put(at(name), 'packages/p1/manifest', manifest);
    const ran = meanwhile('createMemoryIfAbsent', () => storage.deleteMemory(at(alice), 'packages/p1/manifest'));
    expect(await moveManifestEntryValues(storage, at(alice), 'packages/p1/manifest')).toMatchObject({ moved: 0, created: 0 });
    expect(ran()).toBe(1);
    expect((await storage.listMemory(at(alice), { prefix: 'packages/p1/' })).map(r => r.key)).toEqual([]);
    // A package that stays gets both records.
    expect(await moveManifestEntryValues(storage, at(bob), 'packages/p1/manifest')).toMatchObject({ moved: 2, created: 2 });
    expect((await storage.getMemory(at(bob), 'packages/p1/b'))?.value).toEqual({ text: 'private b' });
  });

  it('leaves the audience of a restricted package that an operator approves meanwhile', async () => {
    const keyOf = (id: string) => `packages/${id}-${node}/manifest`;
    const review = (id: string, action: 'restrict' | 'approve', timestamp: string) => storage.createReview({
      id: randomUUID(), packageId: keyOf(id), subjectGaii: at(alice), operatorGaii: at(carol), reason: 'routine_review', action, timestamp,
    });
    for (const id of ['approved', 'held']) {
      await put(at(alice), keyOf(id), { type: 'knowledge-package', name: id, entries: [], sharing: { audience: 'members' } }, LONG_AGO);
      await review(id, 'restrict', LONG_AGO);
    }
    // As POST /v1/admin/knowledge/:id/review: the review, then the manifest on the version it read.
    const list = storage.listReviews.bind(storage);
    let ran = 0;
    vi.spyOn(storage, 'listReviews').mockImplementation(async (key) => {
      const found = await list(key);
      if (key === keyOf('approved') && ran++ === 0) {
        await review('approved', 'approve', now());
        const rec = (await storage.getMemory(at(alice), key))!;
        await storage.setMemoryIfVersion({ ...rec, flagCount: 0, version: rec.version + 1, updatedAt: now() }, rec.version);
      }
      return found;
    });
    await narrowRestrictedAudiencesOnce(storage, config);
    expect(ran).toBeGreaterThan(0);
    const audience = async (id: string) => ((await storage.getMemory(at(alice), keyOf(id)))?.value as { sharing: { audience: string } }).sharing.audience;
    expect(await audience('approved')).toBe('members');
    expect(await audience('held')).toBe('owner');
  });

  it('leaves the splits and the plans that the present sellers store meanwhile', async () => {
    const coord = { ext: 'paidext', action: 'run' };
    const share = (name: string) => ({ ghii: at(name), weight: 1, note: '' });
    const plans = { plans: [{ id: 'p1', title: 'Monthly', beneficiaries: [share(bob)] }] };
    const shop = `ext:shop-${node}`;
    await account(carol, LONG_AGO);
    // bob's erasure is in the node's list; alice's is not.
    await putSplit(storage, { providerGhii: at(bob), ...coord, poolPercent: 40, createdBy: at(bob) });
    await putSplit(storage, { providerGhii: at(alice), ...coord, poolPercent: 40, createdBy: at(alice) });
    await putSplit(storage, { providerGhii: at(carol), ...coord, poolPercent: 40, createdBy: at(carol), beneficiaries: [share(bob)] });
    await put(shop, PLANS_KEY, plans);
    await pause();
    const closedAt = now();
    await appendRequest(storage, node, { kind: 'node' }, { kind: 'erasure', subject: bob, receivedAt: closedAt, status: 'done', closedAt, channel: 'node', auto: true });
    await pause();
    await account(alice); await account(bob);
    await pause();
    // Each seller stores the same record again right after the step's read of it: the new bob's own split,
    // carol's with the new bob in it, the plans with the new bob in them, and then the new alice's own.
    const ran: string[] = [];
    const list = storage.listAllMemoryByKeyShape.bind(storage);
    vi.spyOn(storage, 'listAllMemoryByKeyShape').mockImplementation(async (prefix, suffix, opts) => {
      const rows = await list(prefix, suffix, opts);
      if (prefix === 'bensplit.' && opts?.valueContains === at(bob)) {
        ran.push('bob');
        await putSplit(storage, { providerGhii: at(bob), ...coord, poolPercent: 10, createdBy: at(bob) });
        await putSplit(storage, { providerGhii: at(carol), ...coord, poolPercent: 10, createdBy: at(carol), beneficiaries: [share(bob)] });
      } else if (prefix === PLANS_KEY) {
        ran.push('plans');
        await updateMemoryRecord(storage, shop, PLANS_KEY, () => ({ value: plans }));
      } else if (prefix === 'bensplit.') {
        ran.push('alice');
        await putSplit(storage, { providerGhii: at(alice), ...coord, poolPercent: 10, createdBy: at(alice) });
      }
      return rows;
    });
    await settleCommerceOfOlderErasuresOnce(storage, config);
    expect(ran).toEqual(['bob', 'plans', 'alice']);
    expect((await readSplit(storage, at(bob), coord.ext, coord.action))?.poolPercent).toBe(10);
    expect((await readSplit(storage, at(carol), coord.ext, coord.action))?.beneficiaries.map(b => b.ghii)).toEqual([at(bob)]);
    expect((await storage.getMemory(shop, PLANS_KEY))?.value).toEqual(plans);
    expect((await readSplit(storage, at(alice), coord.ext, coord.action))?.poolPercent).toBe(10);
  });
});
