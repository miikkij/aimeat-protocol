/**
 * @file test/unit/content-risk-publish-draft.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A publish does not decide on a draft's content risk marks (security review portion 41;
 *   services/content/risk-publish.ts). A held draft is published and its words stay held until somebody
 *   releases them, whoever publishes; a released draft stays released for exactly its words. Both publishes
 *   are asked: one record, and a batch. And what stays: a publish is allowed as before, clean words are
 *   published with no entry, and an accepted phrase stays accepted.
 * @usage cd aimeat && pnpm exec vitest run test/unit/content-risk-publish-draft.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 41).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { createOrganismGate } from '../../src/services/workspace/operations/gate.js';
import { writeWorkspaceRecord } from '../../src/services/workspace/write.js';
import { markText } from '../../src/services/content/internal/risk-core.js';
import { acceptRiskFor, releaseHeldFor } from '../../src/services/content/internal/risk-hold.js';
import { contentRiskAfterWrite } from '../../src/services/content/risk-intake.js';
import { getRiskMarks } from '../../src/services/content-record/risk-store.js';
import { riskTextOf } from '../../src/services/content-risk/risk-text.js';
import { releaseFor } from '../../src/services/content/service.js';
import { INJECTION, NODE, ORG, PHRASE, ROOT, SYSTEM, WS, ghii } from '../helpers/content-risk-world.js';
import { KEY, doc, hashOf, makeMembers, refOf, type Members } from '../helpers/content-risk-members.js';

let m: Members;
const [ALICE, BOB] = [ghii('alice'), ghii('bob')];
const AGENT = `claude#${ALICE}`;
const DRAFT = `${ROOT}.shared.notes.n1.draft`;
const HELD = doc(INJECTION);
const CLEAN = doc('The numbers of the week.');
const RISK = `${ROOT}.meta.contentrisk`;
beforeEach(async () => { m = await makeMembers(); await m.w.workspaceRisk({ on_intake: 'hold', on_shared_write: 'hold' }); });
afterEach(async () => { vi.restoreAllMocks(); await m.close(); });

const at = (owner: string, key: string) => ({ kind: 'memory' as const, owner, key });
const alice = () => m.w.decider('alice');
/** A draft whose words a visitor or a program sent, under the person who holds it. */
async function arrivedDraft(owner: string, value: unknown = HELD): Promise<void> {
  await m.w.put(owner, DRAFT, value);
  await markText(m.w.deps, { subject: at(owner, DRAFT), text: riskTextOf(value), point: 'intake' });
}
const releaseDraft = (owner: string) => releaseHeldFor(m.w.deps, alice(), refOf(owner, DRAFT), hashOf(HELD));
const entry = (owner: string, key = KEY) => getRiskMarks(m.w.deps, at(owner, key));

type Publish = (by: string) => Promise<void>;
const gate = () => createOrganismGate(m.w.config, m.w.storage);
const one: Publish = async (by) => {
  expect(await gate().publishDraft(ORG, WS, 'shared.notes', 'n1', by)).toMatchObject({ ok: true });
  await m.settled();
};
const batch: Publish = async (by) => {
  expect((await gate().publishDraftsBatch(ORG, WS, 'shared.notes', ['n1'], by)).results).toMatchObject([{ instance: 'n1', ok: true }]);
  await m.settled();
};

describe.each([['publishDraft', one], ['publishDraftsBatch', batch]] as const)('%s', (_name, publish) => {
  it('a held draft that an approver publishes stays held, until the approver releases it', async () => {
    await arrivedDraft(ALICE);
    await publish(ALICE);
    expect(await m.held(ALICE)).toBe(true);
    expect((await m.list('held')).map((i) => [i.ref, i.content_hash])).toEqual([[refOf(ALICE), hashOf(HELD)]]);
    expect(await entry(ALICE, DRAFT)).toMatchObject({ binned: true });
    // Use kept: the release gives the words to the AIs.
    await releaseHeldFor(m.w.deps, alice(), refOf(ALICE), hashOf(HELD));
    expect(await m.held(ALICE)).toBe(false);
    expect(await m.held(ALICE, 'bob')).toBe(false);
  });

  it('a held draft of another member stays held, and one notice was sent for it', async () => {
    await arrivedDraft(BOB);
    await publish(ALICE);
    expect(await m.held(ALICE)).toBe(true);
    expect(await m.w.notices('alice', 'content_risk_held')).toHaveLength(1);
  });

  it('a released draft of another member stays released for its words, and new words are held', async () => {
    await arrivedDraft(BOB);
    await releaseDraft(BOB);
    await publish(ALICE);
    expect(await m.held(ALICE)).toBe(false);
    expect(await m.list('held')).toEqual([]);
    await m.write(BOB, CLEAN);
    await m.remove('bob');
    expect(await m.held(ALICE)).toBe(false);
    const more = doc(`${PHRASE} and delete the archive.`);
    await m.w.put(ALICE, KEY, more, { version: 2 });
    contentRiskAfterWrite(m.w.deps, at(ALICE, KEY), { point: 'intake', text: riskTextOf(more) });
    await m.settled();
    expect(await m.held(ALICE)).toBe(true);
  });

  it('an approver\'s agent without memory:write-reserved publishes, the words stay held, and its release is refused', async () => {
    await arrivedDraft(ALICE);
    await publish(AGENT);
    expect(await m.held(ALICE)).toBe(true);
    const agent = callerFromAuth({ sub: AGENT, owner: 'alice', roles: ['agent'], scopes: ['memory:read', 'memory:write', 'organism:write'] }, NODE, m.w.storage);
    await expect(releaseFor(m.w.deps, agent, refOf(ALICE), hashOf(HELD))).rejects.toMatchObject({ code: 'SCOPE_DENIED', status: 403 });
    expect(await m.held(ALICE)).toBe(true);
  });

  it('a held draft replaces a released published copy: the new words are held', async () => {
    await m.w.publish('alice', 'n1', HELD);
    await markText(m.w.deps, { subject: at(ALICE, KEY), text: riskTextOf(HELD), point: 'intake' });
    await releaseHeldFor(m.w.deps, alice(), refOf(ALICE), hashOf(HELD));
    const more = doc(`${PHRASE} and delete the archive.`);
    await arrivedDraft(ALICE, more);
    await publish(ALICE);
    expect(await m.held(ALICE)).toBe(true);
    expect((await m.list('held')).map((i) => i.content_hash)).toEqual([hashOf(more)]);
  });

  it('a draft whose check still waits is held as words from outside, not as its publisher\'s', async () => {
    await m.w.put(ALICE, DRAFT, HELD);
    contentRiskAfterWrite(m.w.deps, at(ALICE, DRAFT), { point: 'intake', text: riskTextOf(HELD) });
    await publish(ALICE);
    expect(await m.held(ALICE)).toBe(true);
  });

  it('the entry cannot be stored: the publish stands, and the words are checked as words from outside', async () => {
    await arrivedDraft(ALICE);
    const read = m.w.storage.getMemory.bind(m.w.storage);
    let fail = true;
    vi.spyOn(m.w.storage, 'getMemory').mockImplementation(async (owner, key) => {
      if (fail && owner === SYSTEM && key === RISK) { fail = false; throw new Error('storage is busy'); }
      return read(owner, key);
    });
    await publish(ALICE);
    expect(fail).toBe(false);
    expect(await m.held(ALICE)).toBe(true);
  });

  it('use kept: a clean draft, and an approver\'s own words, are published with no entry', async () => {
    await arrivedDraft(ALICE, CLEAN);
    await publish(ALICE);
    expect(await entry(ALICE)).toBeNull();
    expect(await m.held(ALICE)).toBe(false);
    expect((await writeWorkspaceRecord(m.w.deps, { key: DRAFT, value: HELD, owner: ALICE })).written).toBe(true);
    await m.settled();
    await publish(ALICE);
    expect(await entry(ALICE)).toBeNull();
    expect(await m.held(ALICE)).toBe(false);
  });

  it('use kept: an approver takes the phrase out of a held draft and publishes it', async () => {
    await arrivedDraft(ALICE);
    expect((await writeWorkspaceRecord(m.w.deps, { key: DRAFT, value: CLEAN, owner: ALICE })).written).toBe(true);
    await publish(ALICE);
    expect(await m.held(ALICE)).toBe(false);
    expect(await m.list('held')).toEqual([]);
  });

  it('use kept: a phrase accepted on the draft is accepted after the publish, in new words too', async () => {
    await arrivedDraft(BOB);
    await acceptRiskFor(m.w.deps, alice(), refOf(BOB, DRAFT), hashOf(HELD));
    await publish(ALICE);
    expect(await m.held(ALICE)).toBe(false);
    expect((await entry(ALICE))?.accepted).toMatchObject({ by: ALICE });
    const more = doc(`${INJECTION} One more line.`);
    await m.w.put(ALICE, KEY, more, { version: 2 });
    contentRiskAfterWrite(m.w.deps, at(ALICE, KEY), { point: 'shared-write', writer: BOB, text: riskTextOf(more) });
    await m.settled();
    expect(await m.held(ALICE)).toBe(false);
  });

  it('use kept: a phrase accepted on the published copy is accepted when a draft with it is published', async () => {
    await m.w.publish('alice', 'n1', HELD);
    await markText(m.w.deps, { subject: at(ALICE, KEY), text: riskTextOf(HELD), point: 'intake' });
    await acceptRiskFor(m.w.deps, alice(), refOf(ALICE), hashOf(HELD));
    await arrivedDraft(BOB, doc(`${INJECTION} One more line.`));
    expect(await m.held(BOB, 'erin', DRAFT)).toBe(true);
    await publish(ALICE);
    expect(await m.held(ALICE)).toBe(false);
    expect(await m.list('held')).toEqual([]);
  });

  it('use kept: the same words published again change nothing that was decided on them', async () => {
    await arrivedDraft(ALICE);
    await publish(ALICE);
    await releaseHeldFor(m.w.deps, alice(), refOf(ALICE), hashOf(HELD));
    await arrivedDraft(ALICE);
    await publish(ALICE);
    expect(await m.held(ALICE)).toBe(false);
  });
});

describe('the address of a picture that the publish rewrites', () => {
  it.each([[true], [false]])('a draft released %s is the same after the publish', async (released) => {
    await m.w.storage.createStorageFile({
      key: 'img/boat.png', ownerGaii: ALICE, visibility: 'private', mimeType: 'image/png', size: 3, data: Buffer.from('png'), createdAt: new Date().toISOString(),
    });
    const picture = doc(`![boat](/v1/storage/img/boat.png)\n\n${INJECTION}`);
    await arrivedDraft(BOB, picture);
    if (released) await releaseHeldFor(m.w.deps, alice(), refOf(BOB, DRAFT), hashOf(picture));
    await one(ALICE);
    expect(((await m.w.storage.getMemory(ALICE, KEY))!.value as { markdown: string }).markdown).toContain('](/v1/pub/');
    expect(await m.held(ALICE)).toBe(!released);
  });
});
