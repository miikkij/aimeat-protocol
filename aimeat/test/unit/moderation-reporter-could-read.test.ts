/**
 * @file test/unit/moderation-reporter-could-read.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A report opens private content to a moderator only when its reporter could read the target at
 *   the moment of the report, and only while the report is not dismissed (services/content-review/report.ts,
 *   reporter-read.ts and decide.ts). A report without that right still reaches the queue, and its answer tells
 *   the reporter nothing. An operator opens everything as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/moderation-reporter-could-read.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 85, A-9 and D-2).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { reportContent } from '../../src/services/content-review/report.js';
import { reviewFlag, type ModerationAuth } from '../../src/services/moderation/review.js';
import type { FlagRecord } from '../../src/storage/interface.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';
import { NODE, at, moderationKit, type ModerationKit } from './moderation-test-kit.js';

requirePostgresWhenAsked('moderation-reporter-could-read');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const ABSENT = { ok: false, status: 404, code: 'NOT_FOUND' };
const OK = { ok: true };

describe.each(names)('%s', (which) => {
  let k: ModerationKit;
  beforeEach(async () => { k = await moderationKit(storageOf(which), { consentEnabled: true, hideUnlistedAgents: true }); });

  /** The report as POST /v1/flags and aimeat_flag_report file it. */
  const report = async (by: string, type: string, id: string) => {
    const out = await reportContent(k.deps, by, { targetType: type, targetId: id, reason: 'spam' });
    if (!out.ok) throw new Error(`${out.code}: ${out.message}`);
    return out;
  };
  const stored = async (type: string, id: string) => (await k.s.getFlagsByTarget(type, id))[0]!;
  /** A flag from before the mark, or one the node files. */
  const older = (flaggedBy: string, type: string, targetId: string, more: Partial<FlagRecord> = {}) => k.s.createFlag({
    id: `flag-${randomUUID()}`, targetType: type as FlagRecord['targetType'], targetId, flaggedBy, reason: 'spam', status: 'active', createdAt: new Date().toISOString(), ...more,
  });
  const consent = (from: ModerationAuth, to: string, dataPattern: string) => k.s.createConsent({
    id: randomUUID(), ownerGaii: at(from), dataPattern, recipient: to, purpose: 'p', scope: 'local', expires: null, status: 'active',
    grantedAt: new Date().toISOString(), revokedAt: null,
  } as never);
  const file = async (holder: ModerationAuth, more: { visibility?: string } = {}) => {
    const key = `notes-${randomUUID()}.txt`, now = new Date().toISOString();
    await k.s.createStorageFile({
      key, ownerGaii: at(holder), visibility: more.visibility ?? 'private', mimeType: 'text/plain', size: 4, data: Buffer.from('text'), tags: [], createdAt: now, updatedAt: now,
    } as never);
    return `${at(holder)}::${key}`;
  };
  const app = async (holder: ModerationAuth, more: Record<string, unknown> = {}) => {
    const filename = `game-${randomUUID()}.html`, now = new Date().toISOString();
    await k.s.createApp({
      ownerGaii: at(holder), ownerName: holder.owner, filename, data: Buffer.from('<p>x</p>'), mimeType: 'text/html', size: 8, versionNumber: 1,
      manifest: { name: 'Game' }, createdAt: now, updatedAt: now, ...more,
    } as never);
    return `${holder.owner}/${filename}`;
  };
  const joined = (org: string, who: ModerationAuth, role = 'member') =>
    k.s.createMembership({ id: randomUUID(), organismId: org, ghii: who.owner, role, status: 'active', joinedAt: new Date().toISOString() } as never);

  describe('a report by somebody who cannot read it', () => {
    it.each([
      ['a private record', 'memory', () => k.remember(at(k.alice), `note.${k.tag}`)],
      ['a private file', 'file', () => file(k.alice)],
      ['an app only its owner opens', 'app', () => app(k.alice, { access: 'owner' })],
      ['an app behind a code', 'app', () => app(k.alice, { accessCode: 'sesame' })],
      ['a private skill', 'skill', async () => { await k.remember(at(k.alice), `skills.s${k.tag}.manifest`, { value: { name: `s${k.tag}`, version: '1.0.0', description: 'x', files: [] } }); return `${at(k.alice)}::s${k.tag}`; }],
      ['a private organism', 'organism', async () => { const id = await k.organism([k.alice]); await k.s.updateOrganism(id, { visibility: 'private' }); return id; }],
      ['a private cortex', 'cortex', async () => { await k.cortex(`c-${k.tag}`, k.alice.owner, { visibility: 'private' }); return `c-${k.tag}`; }],
      ['a private action', 'action', async () => {
        await k.s.createAction({ id: `act-${k.tag}`, providerGaii: at(k.alice), displayName: 'x', description: 'x', visibility: 'private', pricing: { tollMorsels: 0 }, tags: [], inputSchema: {}, outputSchema: {}, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
        return `${at(k.alice)}::act-${k.tag}`;
      }],
    ])('%s: it reaches the queue, opens nothing to a moderator and tells the reporter nothing', async (_what, type, make) => {
      const id = await make();
      const out = await report(k.bob.sub, type, id);
      expect(await k.s.getFlag(out.flag.id)).toMatchObject({ status: 'active', reporterCouldRead: false });
      expect(await k.open(k.carol, type, id)).toMatchObject(ABSENT);
      expect(await k.decide(k.carol, type, id, 'delete')).toMatchObject(ABSENT);
      expect(await k.open(k.erin, type, id)).toMatchObject(OK);
      // The answer is that of a target the reporter can read, or that does not exist.
      const readable = await report(k.bob.sub, 'memory', await k.remember(at(k.alice), `open.${randomUUID()}`, { visibility: 'public' }));
      const absent = await report(k.bob.sub, 'memory', `${at(k.alice)}::gone.${randomUUID()}`);
      for (const other of [readable, absent]) {
        const shape = (o: typeof out) => Object.keys(o.flag).filter(f => o.flag[f as keyof typeof o.flag] !== undefined).sort();
        expect(shape(out)).toEqual(shape(other));
      }
      expect(JSON.stringify(out)).not.toMatch(/reporterCouldRead|contentOwner/);
    });
  });

  describe('use kept: a report by somebody who can read it opens it', () => {
    it('a record and a file that their owner opened to the reporter', async () => {
      for (const [type, id, space] of [
        ['memory', await k.remember(at(k.alice), `garden.${k.tag}`), ''],
        ['file', await file(k.alice), 'storage:'],
      ] as const) {
        await consent(k.alice, at(k.bob), `${space}${id.slice(id.indexOf('::') + 2)}`);
        await report(k.bob.sub, type, id);
        expect(await stored(type, id)).toMatchObject({ reporterCouldRead: true });
        expect(await k.open(k.carol, type, id)).toMatchObject({ ok: true, item: { open: false } });
      }
      // The right was there when they reported: ending it afterwards closes nothing for the review.
      const id = await k.remember(at(k.alice), `later.${k.tag}`, { visibility: 'public' });
      await report(k.bob.sub, 'memory', id);
      const rec = (await k.s.getMemory(at(k.alice), `later.${k.tag}`))!;
      await k.s.setMemory({ ...rec, visibility: 'private', version: rec.version + 1 });
      expect(await k.open(k.carol, 'memory', id)).toMatchObject({ ok: true, item: { open: false } });
    });

    it('their own content, by them and by their agent', async () => {
      const own = await k.remember(at(k.bob), `own.${k.tag}`);
      await report(k.bob.sub, 'memory', own);
      expect(await k.open(k.carol, 'memory', own)).toMatchObject(OK);
      const other = await k.remember(at(k.bob), `own2.${k.tag}`);
      await report(`helper#${at(k.bob)}`, 'memory', other);
      expect(await k.open(k.carol, 'memory', other)).toMatchObject(OK);
    });

    it('a private organism and a record in its workspace, for a member', async () => {
      const org = await k.organism([k.alice]);
      await k.s.updateOrganism(org, { visibility: 'private' });
      await joined(org, k.alice, 'creator');
      await joined(org, k.bob, 'admin');
      await k.remember(at(k.alice), `organism.${org}.w.ws-1.meta.manifest`, { value: { name: 'Room' } });
      const doc = await k.remember(at(k.alice), `organism.${org}.w.ws-1.doc.one.latest`, { value: { text: 'x' } });
      for (const [type, id] of [['organism', org], ['memory', doc]] as const) {
        await report(k.dave.sub, type, id);
        expect(await k.open(k.carol, type, id)).toMatchObject(ABSENT);
        await report(k.bob.sub, type, id);
        expect(await k.open(k.carol, type, id)).toMatchObject(OK);
      }
    });

    it('a message, for the person who received it', async () => {
      const id = randomUUID(), now = new Date().toISOString();
      await k.s.createDirectMessage({
        id, ownerGhii: at(k.bob), conversationId: `c-${id}`, senderGhii: at(k.alice), recipientGhii: at(k.bob), body: 'Send me money.', direction: 'inbound', origin: 'local', originNodeId: NODE, attachments: [], status: 'delivered', createdAt: now, updatedAt: now,
      } as never);
      const out = await report(k.bob.sub, 'message', id);
      expect(await k.open(k.carol, 'message', out.flag.targetId)).toMatchObject({ ok: true, item: { content: { text: 'Send me money.' } } });
    });
  });

  describe('a report that opens nothing', () => {
    it('a dismissed one; an actioned one stays readable for the appeal', async () => {
      const id = await k.remember(at(k.alice), `garden.${k.tag}`);
      await consent(k.alice, at(k.bob), `garden.${k.tag}`);
      const { flag } = await report(k.bob.sub, 'memory', id);
      expect(await reviewFlag(k.deps, k.carol, flag.id, 'actioned')).toMatchObject(OK);
      expect(await k.open(k.dave, 'memory', id)).toMatchObject(OK);
      expect(await reviewFlag(k.deps, k.carol, flag.id, 'dismissed')).toMatchObject(OK);
      expect(await k.open(k.dave, 'memory', id)).toMatchObject(ABSENT);
      expect(await k.open(k.erin, 'memory', id)).toMatchObject(OK);
    });

    it('one by the node, by a visitor of another node, without an account, or of the moderator', async () => {
      for (const [flaggedBy, mark] of [[`system@${NODE}`, undefined], ['bob@another-node', undefined], [`visitor:${k.tag}`, undefined], [`system@${NODE}`, true], ['bob@another-node', true], [k.carol.sub, true], [`helper#${at(k.carol)}`, true]] as const) {
        const id = await k.remember(at(k.alice), `note.${randomUUID()}`);
        await consent(k.alice, 'bob@another-node', '**');
        await older(flaggedBy, 'memory', id, mark === undefined ? {} : { reporterCouldRead: mark });
        expect(await k.open(k.carol, 'memory', id), flaggedBy).toMatchObject(ABSENT);
      }
      const visiting = await k.remember(at(k.alice), `note.${randomUUID()}`, { visibility: 'public' });
      await report('bob@another-node', 'memory', visiting);
      expect(await stored('memory', visiting)).toMatchObject({ reporterCouldRead: false });
    });
  });

  it('an older flag without the mark is decided by what the reporter can read now', async () => {
    const closed = await k.remember(at(k.alice), `note.${k.tag}`), opened = await k.remember(at(k.alice), `garden.${k.tag}`);
    await consent(k.alice, at(k.bob), `garden.${k.tag}`);
    for (const id of [closed, opened]) await older(k.bob.sub, 'memory', id);
    expect((await stored('memory', closed)).reporterCouldRead).toBeUndefined();
    expect(await k.open(k.carol, 'memory', closed)).toMatchObject(ABSENT);
    expect(await k.open(k.carol, 'memory', opened)).toMatchObject(OK);
  });

  it('asking what the reporter can read writes nothing in the owner\'s history', async () => {
    const id = await k.remember(at(k.alice), `note.${k.tag}`);
    await report(k.bob.sub, 'memory', id);
    await k.open(k.carol, 'memory', id);
    expect(JSON.stringify(await k.s.listConsentAudit(at(k.alice), {}))).not.toContain(k.bob.owner);
  });

  it('the records the node\'s services keep are absent for a moderator, also a public one', async () => {
    for (const holder of [`svc:${at(k.alice)}`, `system@${NODE}`]) {
      const id = await k.remember(holder, `state.${k.tag}`);
      await older(k.bob.sub, 'memory', id, { reporterCouldRead: true });
      expect(await k.open(k.carol, 'memory', id)).toMatchObject(ABSENT);
      expect(await k.open(k.erin, 'memory', id)).toMatchObject(OK);
    }
    const shown = await k.remember(`svc:${at(k.alice)}`, `shown.${k.tag}`, { visibility: 'public' });
    expect(await k.open(k.carol, 'memory', shown)).toMatchObject(ABSENT);
  });

  it('the mark is kept through a decision', async () => {
    const id = await k.remember(at(k.alice), `note.${k.tag}`, { visibility: 'public' });
    const { flag } = await report(k.bob.sub, 'memory', id);
    await reviewFlag(k.deps, k.carol, flag.id, 'actioned');
    expect(await k.s.getFlag(flag.id)).toMatchObject({ status: 'actioned', reporterCouldRead: true });
  });
});
