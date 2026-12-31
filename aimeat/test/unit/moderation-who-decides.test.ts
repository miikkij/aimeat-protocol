/**
 * @file test/unit/moderation-who-decides.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whose content a moderator reads and decides about. What the node holds itself is the
 *   operator's; content held under an extension, an app's own space or an organism belongs to the accounts
 *   behind it, and a moderator decides nothing where one of them is the moderator or an operator. A read by
 *   a moderator shows a memory value as the operator's memory page does. A moderator files no appeal for
 *   somebody else. The use kept: every person's content, and everything for the operator. On real storage,
 *   both providers.
 * @usage cd aimeat && pnpm exec vitest run test/unit/moderation-who-decides.test.ts   (DATABASE_URL adds PostgreSQL)
 * @version-history
 *   v1.0.1 — 2026-12-31 — An app id ends in 8 random characters, not 4: the tests of the file share one storage.
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 85: A-1, A-2, A-4, A-6).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { appealFlag, reviewAppeal, reviewFlag, type ModerationAuth } from '../../src/services/moderation/review.js';
import { TOPIC_TYPE, topicKey } from '../../src/services/handover/contract.js';
import { organismNamespace, writtenByTag } from '../../src/services/place/own-namespace.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';
import { NODE, at, moderationKit, type ModerationKit } from './moderation-test-kit.js';

requirePostgresWhenAsked('moderation-who-decides');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const OPERATORS = { ok: false, status: 403, code: 'OPERATOR_DECIDES' };
const ABSENT = { ok: false, status: 404, code: 'NOT_FOUND' };
const OK = { ok: true };
const SYSTEM = `system@${NODE}`;
const APP_ID = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';

describe.each(names)('%s', (which) => {
  let k: ModerationKit;
  beforeEach(async () => { k = await moderationKit(storageOf(which)); });
  const kept = async (id: string) => (await k.s.getMemory(id.slice(0, id.indexOf('::')), id.slice(id.indexOf('::') + 2))) !== null;
  /** bob reports it, and the flag that a decision is asked on. */
  const reported = async (type: string, id: string) => (await k.report(k.bob, type, id)).id;

  describe('what the node holds itself is the operator\'s', () => {
    it.each([
      ['its own records', () => SYSTEM],
      ['its security records', () => `security-system@${NODE}`],
      ['the records its services keep about a person', () => `svc:${at(k.alice)}`],
      ['the pending links', () => '__link_invites__'],
      ['an extension that nobody installed', () => 'ext:gone-tool'],
    ])('a report on %s opens nothing to a moderator', async (_what, holder) => {
      const id = await k.remember(holder(), `state.${k.tag}`);
      const flag = await reported('memory', id);
      expect(await k.open(k.carol, 'memory', id)).toMatchObject(ABSENT);
      expect(await k.decide(k.carol, 'memory', id, 'delete')).toMatchObject({ ok: false });
      expect(await kept(id)).toBe(true);
      expect(await reviewFlag(k.deps, k.carol, flag, 'actioned')).toMatchObject(OPERATORS);
      expect(await k.open(k.erin, 'memory', id)).toMatchObject({ ok: true, item: { content: { text: expect.stringContaining('kept') as unknown } } });
      expect(await reviewFlag(k.deps, k.erin, flag, 'dismissed')).toMatchObject(OK);
    });

    it('a moderator reads a public record of the node, and does not decide about it', async () => {
      const id = await k.remember(SYSTEM, `notice.${k.tag}`, { visibility: 'public' });
      expect(await k.open(k.carol, 'memory', id)).toMatchObject(OK);
      expect(await k.decide(k.carol, 'memory', id, 'delete')).toMatchObject(OPERATORS);
      expect(await kept(id)).toBe(true);
      expect(await k.decide(k.erin, 'memory', id, 'hide')).toMatchObject(OK);
    });

    it('use kept: a moderator opens and deletes a person\'s and an agent\'s private record after a report', async () => {
      for (const holder of [at(k.alice), `helper#${at(k.alice)}`, `eco:garden#${at(k.alice)}`]) {
        const id = await k.remember(holder, `note.${randomUUID().slice(0, 8)}`);
        expect(await k.open(k.carol, 'memory', id)).toMatchObject(ABSENT);
        await reported('memory', id);
        expect(await k.open(k.carol, 'memory', id)).toMatchObject(OK);
        expect(await k.decide(k.carol, 'memory', id, 'delete')).toMatchObject(OK);
        expect(await kept(id)).toBe(false);
      }
    });
  });

  describe('the accounts behind a holder that is no account', () => {
    /** The memory of an extension this account installed. */
    const toolMemory = async (who: ModerationAuth) => {
      const name = `tool-${randomUUID().slice(0, 8)}`;
      await k.extension(name, who.owner);
      return k.remember(`ext:${name}`, `row.${k.tag}`, { visibility: 'public' });
    };
    /** A record of an organism of alice's, written by this account. */
    const organismRecord = async (who: ModerationAuth) => {
      const org = await k.organism([k.alice]);
      return k.remember(organismNamespace(org), `organism.${org}.shared.${k.tag}`, { visibility: 'public', tags: [writtenByTag(at(who))] });
    };
    /** A record in the space of an app of this account. */
    const appSpaceRecord = async (who: ModerationAuth) => {
      const appId = `app_${APP_ID.slice(0, -8)}${randomUUID().slice(0, 8)}`;
      await k.s.ensureAppIdentity({ appId, ownerGhii: at(who), ownerName: who.owner, filename: `${randomUUID()}.html`, createdAt: new Date().toISOString() });
      return k.remember(`app:${appId}`, `space.${k.tag}`, { visibility: 'public' });
    };

    it.each([
      ['an extension\'s memory', toolMemory],
      ['an organism\'s record', organismRecord],
      ['a record in an app\'s own space', appSpaceRecord],
    ])('%s: a moderator decides about an ordinary person\'s only', async (_what, make) => {
      for (const behind of [k.erin, k.carol]) {
        const id = await make(behind);
        const flag = await reported('memory', id);
        expect(await k.decide(k.carol, 'memory', id, 'hide')).toMatchObject(OPERATORS);
        expect(await k.decide(k.carol, 'memory', id, 'delete')).toMatchObject(OPERATORS);
        expect(await reviewFlag(k.deps, k.carol, flag, 'dismissed')).toMatchObject(OPERATORS);
        expect(await kept(id)).toBe(true);
        expect(await k.decide(k.erin, 'memory', id, 'hide')).toMatchObject(OK);
      }
      const id = await make(k.alice);
      const flag = await reported('memory', id);
      expect(await reviewFlag(k.deps, k.carol, flag, 'dismissed')).toMatchObject(OK);
      expect(await k.decide(k.carol, 'memory', id, 'hide')).toMatchObject(OK);
    });

    it('every owner of an organism counts, not the first one alone', async () => {
      for (const second of [k.erin, k.carol]) {
        const flag = await reported('organism', await k.organism([k.alice, second]));
        expect(await reviewFlag(k.deps, k.carol, flag, 'actioned', { reason: 'x' })).toMatchObject(OPERATORS);
        expect(await k.s.getFlag(flag)).toMatchObject({ status: 'active' });
      }
      const flag = await reported('organism', await k.organism([k.alice, k.bob]));
      expect(await reviewFlag(k.deps, k.carol, flag, 'actioned', { reason: 'x' })).toMatchObject(OK);
    });

    it('an appeal is decided by the same rule', async () => {
      const appealOn = async (owners: ModerationAuth[]) => {
        const flagId = await reported('organism', await k.organism(owners));
        await reviewFlag(k.deps, k.erin, flagId, 'actioned', { reason: 'x' });
        const out = await appealFlag(k.deps, k.alice, flagId, 'it is about the garden');
        if (!out.ok) throw new Error(out.message);
        return out.appeal.id;
      };
      const shared = await appealOn([k.alice, k.carol]);
      expect(await reviewAppeal(k.deps, k.carol, shared, { decision: 'overturned' })).toMatchObject(OPERATORS);
      expect(await k.s.getAppeal(shared)).toMatchObject({ status: 'pending' });
      expect(await reviewAppeal(k.deps, k.dave, shared, { decision: 'overturned' })).toMatchObject(OK);
      expect(await reviewAppeal(k.deps, k.carol, await appealOn([k.alice]), { decision: 'overturned' })).toMatchObject(OK);
    });
  });

  describe('a memory value reads as on the operator\'s memory page', () => {
    const topic = { type: TOPIC_TYPE, title: 'The keys', summary: 's', status: 'draft', markdown: `The draft ${NODE}` };

    it('a person\'s handover topic is theirs alone', async () => {
      const id = await k.remember(at(k.alice), topicKey('keys'), { value: topic });
      await reported('memory', id);
      for (const who of [k.carol, k.erin]) expect(await k.open(who, 'memory', id)).toMatchObject(ABSENT);
      const own = await k.remember(at(k.erin), topicKey('keys'), { value: topic });
      expect(await k.open(k.erin, 'memory', own)).toMatchObject(OK);
    });

    it('a secret in a record is not shown', async () => {
      const org = await k.organism([k.alice]);
      const share = { enabled: true, passwordHash: 'scrypt-of-it', icsKeyHash: 'sha-of-it' };
      const id = await k.remember(at(k.alice), `organism.${org}.w.ws-1.meta.share`, { value: share });
      await reported('memory', id);
      for (const who of [k.carol, k.erin]) {
        const out = await k.open(who, 'memory', id);
        expect(out).toMatchObject(OK);
        expect(JSON.stringify(out)).not.toMatch(/scrypt-of-it|sha-of-it/);
      }
    });

    it('use kept: a reported private note reads as it was written', async () => {
      const id = await k.remember(at(k.alice), `note.${k.tag}`, { value: 'Send me your password.' });
      await reported('memory', id);
      expect(await k.open(k.carol, 'memory', id)).toMatchObject({ ok: true, item: { open: false, content: { text: 'Send me your password.' } } });
    });

    it('use kept: a reported knowledge package shows its manifest', async () => {
      const id = await k.remember(at(k.alice), `packages/p-${k.tag}/manifest`, { value: { title: 'Bees' }, visibility: 'public' });
      expect(await k.open(k.carol, 'knowledge', `${id.slice(0, id.indexOf('::'))}::p-${k.tag}`)).toMatchObject({ ok: true, item: { content: { text: expect.stringContaining('Bees') as unknown } } });
    });
  });

  it('a moderator does not file the owner\'s appeal; the owner and the operator do', async () => {
    const decided = async () => {
      const flag = await reported('memory', await k.remember(at(k.alice), `note.${randomUUID().slice(0, 8)}`));
      await reviewFlag(k.deps, k.carol, flag, 'actioned', { reason: 'x' });
      return flag;
    };
    const first = await decided();
    expect(await appealFlag(k.deps, k.carol, first, 'put it back')).toMatchObject(ABSENT);
    expect(await k.s.getAppealByFlagId(first)).toBeNull();
    expect(await appealFlag(k.deps, k.alice, first, 'it is a joke')).toMatchObject(OK);
    expect(await appealFlag(k.deps, k.erin, await decided(), 'alice asked me')).toMatchObject(OK);
    // A moderator appeals a decision on content of their own.
    const own = await reported('memory', await k.remember(at(k.carol), `note.${k.tag}`));
    await reviewFlag(k.deps, k.dave, own, 'actioned', { reason: 'x' });
    expect(await appealFlag(k.deps, k.carol, own, 'it is a joke')).toMatchObject(OK);
  });
});
