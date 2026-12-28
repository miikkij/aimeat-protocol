/**
 * @file test/unit/moderation-target-names.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The name somebody reports a thing by, and the thing a decision lands on. An extension or a
 *   cortex is found by its short name, its full name and its stored name; a short name that several accounts
 *   have names nobody's, and the answer lists the full ones. The address that the content review gives for a
 *   piece of content reads back as that content. A memory id without its holder reads no list of keys. On real
 *   storage, both providers.
 * @usage cd aimeat && pnpm exec vitest run test/unit/moderation-target-names.test.ts   (DATABASE_URL adds PostgreSQL)
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 85: H-2, H-10, A-7).
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useComponentNaming } from '../../src/services/component-address/name-context.js';
import { recordDecision } from '../../src/services/moderation/decision.js';
import { createModerationFlag } from '../../src/services/moderation/flags.js';
import { receivePublicReport } from '../../src/services/moderation/public-report.js';
import { appealFlag, reviewFlag, type ModerationAuth } from '../../src/services/moderation/review.js';
import { targetOfLink } from '../../src/services/moderation/target.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';
import { NODE, at, moderationKit, type ModerationKit } from './moderation-test-kit.js';

requirePostgresWhenAsked('moderation-target-names');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const OK = { ok: true };

describe.each(names)('%s', (which) => {
  let k: ModerationKit;
  beforeEach(async () => { k = await moderationKit(storageOf(which), { hideClosedContent: true }); });
  afterEach(() => { useComponentNaming(() => 'shared'); });
  const flagsOn = (type: string, id: string) => k.s.getFlagsByTarget(type, id);

  describe.each(['extension', 'cortex'] as const)('%s', (type) => {
    let notes = '';
    beforeEach(() => { notes = `notes-${k.tag}`; });
    const install = (name: string, who: ModerationAuth, more = {}) => (type === 'extension' ? k.extension(name, who.owner, more) : k.cortex(name, who.owner, more));
    const refusedReport = (who: ModerationAuth, id: string) => createModerationFlag(k.deps, who.sub, { targetType: type, targetId: id, reason: 'spam' });

    it('a report by the short name lands on the one that has it, and so does the decision', async () => {
      useComponentNaming(() => 'own');
      const stored = `${k.alice.owner}/${notes}`;
      await install(stored, k.alice, { nameSince: new Date().toISOString() });
      const flag = await k.report(k.bob, type, notes);
      expect(flag).toMatchObject({ targetId: stored, contentOwner: at(k.alice) });
      expect(await k.open(k.carol, type, notes)).toMatchObject({ ok: true, item: { id: stored, owner: at(k.alice), reports: [{ id: flag.id }] } });
      expect(await k.decide(k.carol, type, notes, 'hide')).toMatchObject({ ok: true, id: stored });
      expect((await flagsOn(type, stored)).some(f => f.status === 'actioned')).toBe(true);
      expect((await k.told(k.alice)).filter(n => n.type === 'flag_actioned')).toHaveLength(1);
    });

    it('a report by the full name of a plain one lands on it', async () => {
      await install(notes, k.bob);
      for (const [who, id] of [[k.alice, `${k.bob.owner}/${notes}`], [k.dave, `${at(k.bob)}/${notes}`]] as const) {
        expect(await k.report(who, type, id)).toMatchObject({ targetId: notes, contentOwner: at(k.bob) });
      }
    });

    it('a short name that two accounts have is refused with both full names', async () => {
      await install(notes, k.bob);
      await install(`${k.alice.owner}/${notes}`, k.alice);
      const out = await refusedReport(k.dave, notes);
      expect(out).toMatchObject({ ok: false, status: 409, code: 'SEVERAL_HOLDERS' });
      for (const full of [`${k.bob.owner}/${notes}`, `${k.alice.owner}/${notes}`]) expect((out as { message: string }).message).toContain(full);
      expect(await flagsOn(type, notes)).toEqual([]);
      const asked = await k.decide(k.carol, type, notes, 'hide');
      expect(asked).toMatchObject({ ok: false, status: 409, code: 'SEVERAL_HOLDERS' });
      // Either is reported and decided about by its full name.
      expect(await k.report(k.dave, type, `${k.bob.owner}/${notes}`)).toMatchObject({ targetId: notes, contentOwner: at(k.bob) });
      expect(await k.report(k.dave, type, `${k.alice.owner}/${notes}`)).toMatchObject({ targetId: `${k.alice.owner}/${notes}`, contentOwner: at(k.alice) });
      expect(await k.decide(k.carol, type, `${k.alice.owner}/${notes}`, 'hide')).toMatchObject(OK);
      expect((await flagsOn(type, notes)).some(f => f.status === 'actioned')).toBe(false);
      // The id as the list of reports shows it is the stored one.
      expect(await k.open(k.carol, type, notes)).toMatchObject({ ok: true, item: { id: notes, owner: at(k.bob) } });
    });

    it('a report without an account says nothing of it, and decides nothing by a name that several have', async () => {
      await install(notes, k.bob);
      await install(`${k.alice.owner}/${notes}`, k.alice);
      const sent = [];
      for (const id of [notes, `missing-${notes}`]) sent.push(await receivePublicReport(k.deps, { type, id, reason: 'spam' }));
      expect(sent.map(o => Object.keys(o).sort())).toEqual([['ok', 'reference'], ['ok', 'reference']]);
      const [flag] = await flagsOn(type, notes);
      expect(flag!.contentOwner).toBeUndefined();
      expect(await reviewFlag(k.deps, k.carol, flag!.id, 'actioned')).toMatchObject({ ok: false, status: 409, code: 'SEVERAL_HOLDERS' });
      expect(await k.s.getFlag(flag!.id)).toMatchObject({ status: 'active' });
      expect(await reviewFlag(k.deps, k.carol, flag!.id, 'dismissed')).toMatchObject(OK);
    });

    it('a decision on an older report under the short name reaches the one that has it', async () => {
      const stored = `${k.alice.owner}/${notes}`;
      await install(stored, k.alice);
      const id = `flag-${randomUUID()}`;
      await k.s.createFlag({ id, targetType: type, targetId: notes, flaggedBy: k.bob.sub, reason: 'spam', status: 'active', createdAt: new Date().toISOString() });
      expect(await reviewFlag(k.deps, k.carol, id, 'actioned')).toMatchObject(OK);
      expect((await flagsOn(type, stored)).map(f => [f.id, f.status, f.contentOwner])).toEqual([[id, 'actioned', at(k.alice)]]);
      expect((await k.told(k.alice)).filter(n => n.type === 'flag_actioned')).toHaveLength(1);
    });

    it('use kept: a report by the stored name, and a decision after the thing is deleted', async () => {
      await install(notes, k.alice);
      const flag = await k.report(k.bob, type, notes);
      expect(flag).toMatchObject({ targetId: notes, contentOwner: at(k.alice) });
      expect(await reviewFlag(k.deps, k.carol, flag.id, 'actioned')).toMatchObject(OK);
      const gone = `${k.alice.owner}/gone-${k.tag}`;
      await install(`gone-${k.tag}`, k.bob);
      expect(await recordDecision(k.deps, k.erin, { type, id: gone }, { reason: 'x', effect: 'deleted', owner: k.alice.owner })).toMatchObject({ ok: true, flag: { targetId: gone, contentOwner: at(k.alice) } });
    });
  });

  it('a private cortex of somebody else is not named to a reporter', async () => {
    const notes = `notes-${k.tag}`;
    await k.cortex(`${k.alice.owner}/${notes}`, k.alice.owner, { visibility: 'private' });
    await k.cortex(notes, k.bob.owner);
    expect(await k.report(k.dave, 'cortex', notes)).toMatchObject({ targetId: notes, contentOwner: at(k.bob) });
    const hidden = `hidden-${k.tag}`;
    await k.cortex(`${k.alice.owner}/${hidden}`, k.alice.owner, { visibility: 'private' });
    expect(await k.report(k.dave, 'cortex', hidden)).toMatchObject({ targetId: hidden });
    expect(await k.report(k.alice, 'cortex', hidden)).toMatchObject({ targetId: `${k.alice.owner}/${hidden}` });
  });

  describe('an address of this node', () => {
    const read = (link: string) => targetOfLink(k.s, k.config, link);

    it('that the content review gives for a piece of content reads back as it', async () => {
      const made = new Date().toISOString();
      const memory = await k.remember(at(k.alice), `recipes/summer ${k.tag}`, { visibility: 'public' });
      const agents = await k.remember(`helper#${at(k.alice)}`, `note.${k.tag}`, { visibility: 'public' });
      const extension = await k.remember(`ext:tool-${k.tag}`, `row.${k.tag}`, { visibility: 'public' });
      await k.s.createStorageFile({ key: `pics/cat ${k.tag}.png`, ownerGaii: at(k.alice), data: Buffer.from('x'), mimeType: 'image/png', size: 1, visibility: 'public', createdAt: made, updatedAt: made } as never);
      await k.s.createApp({
        ownerGaii: at(k.alice), ownerName: k.alice.owner, filename: `game-${k.tag}.html`, data: Buffer.from('<p>x</p>'), mimeType: 'text/html', size: 8, versionNumber: 1,
        manifest: { name: 'Game' }, createdAt: made, updatedAt: made,
      } as never);
      let read_ = 0;
      for (const [type, id] of [
        ['memory', memory], ['memory', agents], ['memory', extension], ['file', `${at(k.alice)}::pics/cat ${k.tag}.png`], ['app', `${k.alice.owner}/game-${k.tag}.html`],
      ] as const) {
        const out = await k.open(k.erin, type, id);
        if (!out.ok || !out.item.url) throw new Error(`${type} ${id} has no address`);
        expect(await read(out.item.url), out.item.url).toEqual({ type, id });
        read_++;
      }
      expect(read_).toBe(5);
    });

    it('of a data package, a portfolio, a board post and a knowledge package reads as that', async () => {
      const own = at(k.alice);
      for (const [path, target] of [
        [`/v1/datapackages/${k.alice.owner}/tides`, { type: 'data_package', id: `${own}::tides` }],
        [`/v1/portfolio/${k.alice.owner}`, { type: 'portfolio', id: own }],
        ['/v1/boards/b1/posts/p1', { type: 'board_post', id: 'p1' }],
        ['/v1/knowledge/bees', { type: 'knowledge', id: 'bees' }],
      ] as const) expect(await read(path), path).toEqual(target);
    });

    it('use kept: an address of no content stays a link', async () => {
      for (const path of ['/v1/memory/some-key', '/v1/memory/some-key/versions', `/v1/memory/${at(k.alice)}/a/b`, '/v1/boards/b1', '/v1/knowledge/organism/x', '/v1/knowledge/import', '/v1/profile']) {
        expect((await read(path))?.type, path).toBe('link');
      }
    });
  });

  it('a report on a memory key without its holder reads no list of keys, and its owner still appeals', async () => {
    const key = `plain.${k.tag}`;
    await k.remember(`helper#${at(k.alice)}`, key);
    await k.remember(`helper#${at(k.alice)}`, `${key}.longer`);
    const listed: string[] = [];
    const real = k.s.listMemoryKeysByPrefix.bind(k.s);
    k.s.listMemoryKeysByPrefix = async prefix => { listed.push(prefix); return real(prefix); };
    try {
      expect(await receivePublicReport(k.deps, { type: 'memory', id: key, reason: 'spam' })).toMatchObject(OK);
      const flag = await k.report(k.bob, 'memory', key);
      expect(await appealFlag(k.deps, k.alice, flag.id, 'it is my note')).toMatchObject(OK);
      expect(await appealFlag(k.deps, k.bob, (await flagsOn('memory', key))[0]!.id, 'not mine')).toMatchObject({ ok: false, code: 'NOT_FOUND' });
      expect(listed).toEqual([]);
    } finally { delete (k.s as Partial<typeof k.s>).listMemoryKeysByPrefix; }
    expect(NODE).toBe(k.config.nodeId);
  });
});
