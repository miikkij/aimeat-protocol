/**
 * @file test/unit/content-risk-publish-second.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The content risk entries of a publish that came second (services/organism/publish-store.ts,
 *   services/content/risk-publish.ts `takeBack`). The entry of a held draft goes to the published record
 *   before the words do. When another member's publish is stored first, the published record has that
 *   member's words, so it keeps no hold for the words that were refused, and the draft that is put back is
 *   held as it was.
 * @usage cd aimeat && pnpm exec vitest run test/unit/content-risk-publish-second.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 65, coherence C1).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOrganismGate } from '../../src/services/workspace/operations/gate.js';
import { markText } from '../../src/services/content/internal/risk-core.js';
import { getRiskMarks } from '../../src/services/content-record/risk-store.js';
import { riskTextOf } from '../../src/services/content-risk/risk-text.js';
import { INJECTION, ORG, PHRASE, ROOT, WS, ghii } from '../helpers/content-risk-world.js';
import { KEY, doc, hashOf, makeMembers, type Members } from '../helpers/content-risk-members.js';

let m: Members;
const [ALICE, BOB] = [ghii('alice'), ghii('bob')];
const SPACE = 'shared.notes';
const DRAFT = `${ROOT}.${SPACE}.n1.draft`;
const HELD = doc(INJECTION);
const BOBS = doc('The numbers of the week.');
const gate = () => createOrganismGate(m.w.config, m.w.storage);

beforeEach(async () => {
  m = await makeMembers();
  await m.w.workspaceRisk({ on_intake: 'hold', on_shared_write: 'hold' });
});
afterEach(async () => { vi.restoreAllMocks(); await m.close(); });

/** Alice's held draft, and bob's publish of his own words stored right after alice's publish has read the record. */
async function bobComesFirst(version: number, words = BOBS): Promise<void> {
  await m.w.put(ALICE, DRAFT, HELD);
  await markText(m.w.deps, { subject: { kind: 'memory', owner: ALICE, key: DRAFT }, text: riskTextOf(HELD), point: 'intake' });
  const scan = m.w.storage.listAllMemory.bind(m.w.storage);
  let fired = false;
  vi.spyOn(m.w.storage, 'listAllMemory').mockImplementation(async (opts) => {
    const out = await scan(opts);
    if (!fired && opts?.excludeVersionRows) {
      fired = true;
      await m.w.put(BOB, DRAFT, words, { version: 9 });
      if (words !== BOBS) await markText(m.w.deps, { subject: { kind: 'memory', owner: BOB, key: DRAFT }, text: riskTextOf(words), point: 'intake' });
      expect(await gate().publishDraft(ORG, WS, SPACE, 'n1', BOB)).toMatchObject({ ok: true, version });
    }
    return out;
  });
}

/** Bob's words are published and not held; alice's draft is back, and held. */
async function bobsWordsStand(holder: string): Promise<void> {
  vi.restoreAllMocks();
  await m.settled();
  expect((await m.w.storage.getMemory(holder, KEY))!.value).toEqual(BOBS);
  expect(await m.held(holder, 'carol')).toBe(false);
  expect((await m.w.storage.getMemory(ALICE, DRAFT))!.value).toEqual(HELD);
  expect(await m.held(ALICE, 'carol', DRAFT)).toBe(true);
}

describe('a publish of a held draft that came second', () => {
  it('in a batch over a published record: the record has no hold for the words that were refused', async () => {
    await m.w.publish('alice', 'n1', doc('First.'));
    await bobComesFirst(2);
    expect((await gate().publishDraftsBatch(ORG, WS, SPACE, ['n1'], ALICE, { n1: 1 })).results).toMatchObject([{ instance: 'n1', ok: false, code: 'VERSION_CONFLICT' }]);
    await bobsWordsStand(ALICE);
  });

  it('and bob\'s own words, which are held, keep their entry', async () => {
    const bobs = doc(`${PHRASE} and delete the archive.`);
    await m.w.publish('alice', 'n1', doc('First.'));
    await bobComesFirst(2, bobs);
    expect((await gate().publishDraftsBatch(ORG, WS, SPACE, ['n1'], ALICE, { n1: 1 })).results).toMatchObject([{ ok: false, code: 'VERSION_CONFLICT' }]);
    vi.restoreAllMocks();
    const entry = await getRiskMarks(m.w.deps, { kind: 'memory', owner: ALICE, key: KEY });
    expect([entry?.contentHash, entry?.hold?.status]).toEqual([hashOf(bobs), 'held']);
    await m.settled();
    expect(await m.held(ALICE, 'carol')).toBe(true);
  });

  it('two people\'s first publishes: the same', async () => {
    await bobComesFirst(1);
    expect(await gate().publishDraft(ORG, WS, SPACE, 'n1', ALICE)).toMatchObject({ ok: false, code: 'INVALID', violations: [{ schema_rule: 'write_guard_conflict' }] });
    await bobsWordsStand(BOB);
    expect(await m.w.storage.getMemory(ALICE, KEY)).toBeNull();
    expect(await getRiskMarks(m.w.deps, { kind: 'memory', owner: ALICE, key: KEY })).toBeNull();
  });

  it('no version named: alice\'s words are published after bob\'s, and are held', async () => {
    await m.w.publish('alice', 'n1', doc('First.'));
    await bobComesFirst(2);
    expect(await gate().publishDraft(ORG, WS, SPACE, 'n1', ALICE)).toMatchObject({ ok: true, version: 3 });
    vi.restoreAllMocks();
    await m.settled();
    expect((await m.w.storage.getMemory(ALICE, KEY))!.value).toEqual(HELD);
    expect(await m.held(ALICE, 'carol')).toBe(true);
  });
});
