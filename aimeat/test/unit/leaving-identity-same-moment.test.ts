/**
 * @file test/unit/leaving-identity-same-moment.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an identity that ends does to rows somebody else changes or keeps (security review
 *   portion 58): an agent is deleted while its work is delivered or disputed (F-45d03b20b2), an identity
 *   is taken off an organism, a board and a sharing group while another member is added (F-bb41d1ed84),
 *   and an account is erased after an agent that read another person's classified content was removed
 *   (F-f6a955a43e). On SQLite and, when DATABASE_URL is set, on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/leaving-identity-same-moment.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-25 — A dispute resolved while the agent is deleted.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, settledOrWaiting, now, NODE, type People, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { settlePayment, takeBackFromProvider } from '../../src/services/morsel/morsel.js';
import { resolveDisputeOnce, type DisputeClosing } from '../../src/services/disputes-record/audit.js';
import type { ClassificationAuditRow, WorkRecord } from '../../src/storage/interface.js';

requirePostgresWhenAsked('leaving-identity-same-moment');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const configOf = (): AimeatConfig => ({ ...loadConfig().config, nodeId: NODE });

/** Run `change` in a transaction that is still open while `other` starts, then let both finish. */
async function whileOpen(s: TestStorage, change: () => Promise<unknown>, other: () => Promise<unknown>): Promise<void> {
  let release!: () => void;
  const released = new Promise<void>(r => { release = r; });
  let changed!: () => void;
  const began = new Promise<void>(r => { changed = r; });
  const first = s.transaction(async () => { await change(); changed(); await released; });
  await Promise.race([began, first]);
  const second = other();
  await settledOrWaiting(second);
  release();
  await Promise.all([first, second]);
}

describe.each(names)('an identity that ends: %s', which => {
  beforeEach(() => setThisNodeId(NODE));

  const work = async (s: TestStorage, p: People, provider: string, status: string): Promise<WorkRecord> => {
    const at = now();
    return s.createWork({
      trackingCode: `tc-${randomUUID().slice(0, 12)}`, status, actionId: 'a', providerGaii: provider, requesterGaii: p.star, input: {},
      cost: { toll: 10, networkFee: 1, total: 11, inEscrow: 11 }, ttlExpiresAt: new Date(Date.now() + 86_400_000).toISOString(), createdAt: at, updatedAt: at,
    } as unknown as WorkRecord);
  };
  const balance = async (s: TestStorage, ghii: string) => (await s.getGHII(ghii))?.morselBalance ?? 0;
  const returned = async (s: TestStorage, ghii: string) => (await s.getTransactions(ghii)).filter(t => t.type === 'escrow_return').map(t => t.trackingCode);

  describe('its work', () => {
    it('stays delivered and pays once when the requester\'s agent is deleted during the delivery', async () => {
      const s = storageOf(which);
      const p = await people(s);
      const w = await work(s, p, p.bobGhii, 'accepted');
      const [mine, theirs] = [await balance(s, p.aliceGhii), await balance(s, p.bobGhii)];
      await whileOpen(s, async () => {
        expect(await s.transitionWorkStatus(w.trackingCode, ['accepted', 'in_progress'], 'delivered', now())).toBe(true);
        await settlePayment(s, configOf(), w);
      }, () => s.deleteAgent(p.star));
      expect((await s.getWork(w.trackingCode))?.status).toBe('delivered');
      expect(await balance(s, p.bobGhii)).toBe(theirs + 10);
      expect(await balance(s, p.aliceGhii), 'what the delivery paid is not returned as well').toBe(mine);
      expect(await returned(s, p.aliceGhii)).toEqual([]);
      expect(await s.getAgent(p.star)).toBeNull();
    }, 60_000);

    it('keeps the status another change gave it while the agent was deleted', async () => {
      const s = storageOf(which);
      const p = await people(s);
      const w = await work(s, p, p.bobGhii, 'delivered');
      await whileOpen(s, () => s.transitionWorkStatus(w.trackingCode, ['delivered'], 'disputed', now()), () => s.deleteAgent(p.star));
      expect((await s.getWork(w.trackingCode))?.status).toBe('disputed');
    }, 60_000);

    /** Alice's agent has open work, and delivered work in dispute that bob, who provided it, refunds in full. */
    const disputed = async (s: TestStorage, p: People) => {
      const open = await work(s, p, p.bobGhii, 'pending');
      const w = await work(s, p, p.bobGhii, 'disputed');
      const at = now();
      const id = `dsp-${randomUUID().slice(0, 12)}`;
      await s.createDispute({ id, trackingCode: w.trackingCode, status: 'open', openedBy: p.star, reason: 'late', createdAt: at, updatedAt: at });
      await s.creditBalance(p.bobGhii, 10);
      const closing: DisputeClosing = {
        event: 'accept_fault', actor: p.bobGhii, data: { full_refund: true, refund_morsels: 10 }, providerGaii: p.bobGhii,
        ruling: { ruling: 'requester_wins', distribution: { toRequester: 10, toProvider: 0, burned: 0 }, reason: 'accepted' } as DisputeClosing['ruling'],
      };
      return { open, w, id, closing };
    };

    // The resolution takes the balance and then the work, the deletion the work and then the balance.
    // The deletion waits past PostgreSQL's deadlock check (1 s) first, so the resolution is the one ended.
    it('its dispute is resolved once when the resolution loses a deadlock with the deletion', async () => {
      const s = storageOf(which);
      const p = await people(s);
      const { open, w, id, closing } = await disputed(s, p);
      const [mine, theirs] = [await balance(s, p.aliceGhii), await balance(s, p.bobGhii)];
      let runs = 0;
      let release!: () => void;
      const released = new Promise<void>(r => { release = r; });
      let paid!: () => void;
      const refunded = new Promise<void>(r => { paid = r; });
      const resolved = resolveDisputeOnce(s, id, w.trackingCode, async () => {
        runs++;
        const moved = await takeBackFromProvider(s, w, { toRequester: 10 });
        paid();
        await released;
        return moved;
      }, closing);
      await Promise.race([refunded, resolved]);
      const deleted = s.deleteAgent(p.star);
      await settledOrWaiting(deleted);
      if (which !== 'sqlite') await new Promise(r => setTimeout(r, 1_500));
      release();
      const [outcome, gone] = await Promise.all([resolved, deleted]);
      expect({ outcome, gone }).toEqual({ outcome: 'resolved', gone: true });
      if (which !== 'sqlite') expect(runs, 'the resolution was ended once and ran again').toBe(2);
      expect((await s.getDispute(id))?.status).toBe('resolved');
      expect((await s.getWork(w.trackingCode))?.status).toBe('settled');
      expect((await s.getWork(open.trackingCode))?.status).toBe('cancelled');
      expect(await balance(s, p.bobGhii), 'the refund is taken once').toBe(theirs - 10);
      expect(await balance(s, p.aliceGhii), 'the refund and the escrow of the open work, once each').toBe(mine + 10 + 11);
      expect((await s.getDisputeAuditLog(id)).filter(e => e.event === 'accept_fault')).toHaveLength(1);
    }, 60_000);

    it('use kept: a provider whose balance is short, or a dispute already resolved, is answered at the first run', async () => {
      const s = storageOf(which);
      const p = await people(s);
      const { w, id, closing } = await disputed(s, p);
      let runs = 0;
      const refund = (toRequester: number) => () => { runs++; return takeBackFromProvider(s, w, { toRequester }); };
      expect(await resolveDisputeOnce(s, id, w.trackingCode, refund(1_000_000), closing)).toBe('short');
      expect((await s.getDispute(id))?.status).toBe('open');
      expect(await resolveDisputeOnce(s, id, w.trackingCode, refund(10), closing)).toBe('resolved');
      expect(await resolveDisputeOnce(s, id, w.trackingCode, refund(10), closing)).toBe('closed');
      expect(runs).toBe(2);
    });

    it('use kept: open work is cancelled and its escrow comes back once, and finished work stays', async () => {
      const s = storageOf(which);
      const p = await people(s);
      const open = [await work(s, p, p.bobGhii, 'pending'), await work(s, p, p.bobGhii, 'in_progress')];
      const done = await work(s, p, p.bobGhii, 'delivered');
      const before = await balance(s, p.aliceGhii);
      expect(await s.deleteAgent(p.star)).toBe(true);
      for (const w of open) expect((await s.getWork(w.trackingCode))?.status).toBe('cancelled');
      expect((await s.getWork(done.trackingCode))?.status).toBe('delivered');
      expect(await balance(s, p.aliceGhii)).toBe(before + 22);
      expect((await returned(s, p.aliceGhii)).sort()).toEqual(open.map(w => w.trackingCode).sort());
    });
  });

  describe('the lists of others that name it', () => {
    const lists = async (s: TestStorage, p: People, members: string[]) => {
      const at = now();
      const id = randomUUID();
      const member = (identifier: string) => ({ identifier, identifierType: 'gaii', permissions: { read: true, write: identifier === p.scout }, addedAt: at, addedBy: p.bobGhii });
      await s.createOrganism({
        id: `org-${id}`, name: 'Org', description: 'x', type: 'project', interests: [], creatorGhii: p.bob, createdBy: p.bob, owners: [p.bob], admins: [], members: [p.bob],
        agentGaiis: members, boardId: `b-${id}`, joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
        moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.org-${id}`, createdAt: at, updatedAt: at,
      } as never);
      await s.createBoard({ id: `board-${id}`, name: 'Talk', visibility: 'shared', ownerGaii: p.bobGhii, allowedGaiis: members, createdAt: at });
      await s.createSharingGroup({
        id: `group-${id}`, name: `Group ${id}`, ownerGaii: p.bobGhii, defaultPermissions: { read: true, write: false }, createdAt: at, updatedAt: at, members: members.map(member),
      } as never);
      return {
        /** One more member on each of the three lists. */
        add: async (who: string) => {
          await s.updateOrganism(`org-${id}`, { agentGaiis: [...members, who] });
          await s.changeBoardMembers(`board-${id}`, { add: [who], remove: [], max: 100 });
          await s.updateSharingGroup(`group-${id}`, { members: [...members, who].map(member) } as never);
        },
        read: async () => ({
          organism: (await s.getOrganism(`org-${id}`))?.agentGaiis,
          board: (await s.getBoard(`board-${id}`))?.allowedGaiis,
          group: (await s.getSharingGroup(`group-${id}`))?.members,
        }),
      };
    };

    it('keep the member somebody added while it was taken off', async () => {
      const s = storageOf(which);
      const p = await people(s);
      const l = await lists(s, p, [p.star, p.scout]);
      const helper = `helper#${p.bobGhii}`;
      await whileOpen(s, () => l.add(helper), () => s.clearGrantsToIdentity(p.star));
      const after = await l.read();
      expect(after.organism).toEqual([p.scout, helper]);
      expect(after.board).toEqual([p.scout, helper]);
      expect(after.group?.map(m => m.identifier)).toEqual([p.scout, helper]);
    }, 60_000);

    it('use kept: only it leaves, the others keep their place and their permissions, and the counts say so', async () => {
      const s = storageOf(which);
      const p = await people(s);
      const near = `star#${p.bobGhii}`;
      const l = await lists(s, p, [near, p.star, p.scout]);
      const other = await lists(s, p, [near]);
      const alone = await lists(s, p, [p.star]);
      expect(await s.clearGrantsToIdentity(p.star)).toMatchObject({ organisms: 2, boards: 2, sharingGroups: 2 });
      expect(await l.read()).toMatchObject({ organism: [near, p.scout], board: [near, p.scout] });
      expect((await l.read()).group?.map(m => [m.identifier, m.permissions])).toEqual([[near, { read: true, write: false }], [p.scout, { read: true, write: true }]]);
      expect((await other.read()).group?.map(m => m.identifier)).toEqual([near]);
      expect(await alone.read()).toEqual({ organism: [], board: [], group: [] });
    });
  });

  describe('the classification audit of another person', () => {
    const read = (reader: string, owner: string, key: string): ClassificationAuditRow => {
      const at = now();
      const minute = `${at.slice(0, 16)}:00.000Z`;
      return { id: randomUUID(), minute, scope: owner, ownerGaii: owner, kind: 'memory', key, label: 'secret', reader, readerKind: 'ai', action: 'shown', purpose: null, count: 1, firstAt: at, lastAt: at };
    };

    it('names nobody of an erased account, also not the agents removed before it', async () => {
      const s = storageOf(which);
      const p = await people(s);
      // One item, read by everybody in the same minute: only the reader keeps the rows apart.
      const namesake = `star#x${p.aliceGhii}`;
      const readers = [p.aliceGhii, p.star, p.scout, `helper#${p.bobGhii}`, namesake];
      await s.addClassificationAudit(readers.map(r => read(r, p.bobGhii, 'notes.one')));
      expect(await s.deleteAgent(p.star)).toBe(true);
      const kept = (await s.listClassificationAudit({ ownerGaii: p.bobGhii })).map(r => r.reader);
      expect(kept, 'the removal of one agent keeps the reader for the content\'s owner').toContain(p.star);

      expect(await s.deleteOwner(p.alice)).toBe(true);
      const after = (await s.listClassificationAudit({ ownerGaii: p.bobGhii })).map(r => r.reader);
      expect(after).toHaveLength(readers.length);
      expect(after.filter(r => r.startsWith('erased:'))).toHaveLength(3);
      expect(new Set(after).size, 'every reader still has a value of its own').toBe(readers.length);
      expect(after.filter(r => !r.startsWith('erased:')).sort()).toEqual([`helper#${p.bobGhii}`, namesake].sort());
    });
  });
});
