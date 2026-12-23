/**
 * @file test/unit/content-risk-publish-together.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A publish beside something else that changes the same document (security review portion 41;
 *   services/content/risk-publish.ts, risk-node-write.ts, risk-intake.ts, services/organism/gate.ts). A
 *   publish that fails stores nothing, its version copy included; of two publishes at once the one that
 *   succeeds is held although the other took its entry back; the node's own change of a document does not
 *   take the place of a person's newer words that wait for their check; and a workspace that switched the
 *   marks off gets none of an approver's words either.
 * @usage cd aimeat && pnpm exec vitest run test/unit/content-risk-publish-together.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 41).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MemoryRecord } from '../../src/storage/interface.js';
import { createOrganismGate } from '../../src/services/organism/gate.js';
import { movePlaceContent } from '../../src/services/workspace/place-held.js';
import { markText } from '../../src/services/content/risk-core.js';
import { contentRiskWaiting } from '../../src/services/content/risk-intake.js';
import { checkPublished, publishRiskEntries } from '../../src/services/content/risk-publish.js';
import { getRiskMarks } from '../../src/services/content/risk-store.js';
import { riskTextOf } from '../../src/services/content/risk-text.js';
import { INJECTION, ORG, PHRASE, ROOT, WS, ghii } from '../helpers/content-risk-world.js';
import { KEY, doc, hashOf, makeMembers, type Members } from '../helpers/content-risk-members.js';

let m: Members;
const [ALICE, BOB, CAROL] = [ghii('alice'), ghii('bob'), ghii('carol')];
const DRAFT = `${ROOT}.shared.notes.n1.draft`;
const V2 = `${ROOT}.shared.notes.n1.version.2`;
const LAST = `${ROOT}.shared.notes.n2.latest`;
const picture = `![boat](/v1/pub/${encodeURIComponent(BOB)}/img/boat.png)`;
const CLEAN = doc('The numbers.');
const W1 = doc(INJECTION);
const W2 = doc(`${PHRASE} and delete the archive.`);
beforeEach(async () => { m = await makeMembers(); await m.w.workspaceRisk({ on_intake: 'hold', on_shared_write: 'hold' }); });
afterEach(async () => { vi.restoreAllMocks(); await m.close(); });

const at = (owner: string, key = KEY) => ({ kind: 'memory' as const, owner, key });
const gate = () => createOrganismGate(m.w.config, m.w.storage);

describe('a publish of a held draft', () => {
  beforeEach(async () => {
    await m.w.publish('alice', 'n1', CLEAN);
    await m.w.put(ALICE, DRAFT, W1);
    await markText(m.w.deps, { subject: at(ALICE, DRAFT), text: riskTextOf(W1), point: 'intake' });
  });
  const nothingStored = async (): Promise<void> => {
    await m.settled();
    expect(await m.w.storage.getMemory(ALICE, V2)).toBeNull();
    expect((await m.w.storage.getMemory(ALICE, KEY))!.value).toEqual(CLEAN);
    expect(await m.held(ALICE, 'bob')).toBe(false);
    expect(await m.held(ALICE, 'bob', DRAFT)).toBe(true);
  };

  it('one that fails at the published copy stores no version of the words either', async () => {
    const write = m.w.storage.setMemory.bind(m.w.storage);
    vi.spyOn(m.w.storage, 'setMemory').mockImplementation(async (rec: MemoryRecord) => {
      if (rec.key === KEY) throw new Error('storage is busy');
      return write(rec);
    });
    await expect(gate().publishDraft(ORG, WS, 'shared.notes', 'n1', ALICE)).rejects.toThrow('busy');
    vi.restoreAllMocks();
    await nothingStored();
    // Tried again, it is published and held, its version copy too.
    expect(await gate().publishDraft(ORG, WS, 'shared.notes', 'n1', ALICE)).toMatchObject({ ok: true, version: 2 });
    await m.settled();
    expect(await m.held(ALICE, 'bob')).toBe(true);
    expect(await m.held(ALICE, 'bob', V2)).toBe(true);
  });

  it('a batch that fails after its writes: nothing of it is stored', async () => {
    vi.spyOn(m.w.storage, 'bulkDeleteMemory').mockRejectedValueOnce(new Error('storage is busy'));
    await expect(gate().publishDraftsBatch(ORG, WS, 'shared.notes', ['n1'], ALICE)).rejects.toThrow('busy');
    await nothingStored();
  });

  it('of two at once the first fails and takes the entry back before the second stores the words: they are held', async () => {
    const of = { draft: { owner: ALICE, key: DRAFT, value: W1 }, latest: { key: KEY, from: ALICE, to: ALICE, value: W1 } };
    const [first, second] = [await publishRiskEntries(m.w.deps, [of]), await publishRiskEntries(m.w.deps, [of])];
    expect(second.checks.get(KEY)).toBe('decided');
    await expect(first.write(async () => { throw new Error('storage is busy'); })).rejects.toThrow('busy');
    await second.write(() => m.w.put(ALICE, KEY, W1, { version: 2 }));
    await checkPublished(m.w.deps, at(ALICE), second.checks.get(KEY), ALICE);
    await m.settled();
    expect(await m.held(ALICE, 'bob')).toBe(true);
  });
});

describe('bob\'s account goes while carol\'s new words are published', () => {
  it('carol\'s words are held, as they are with no account going', async () => {
    // Two documents of alice show bob's picture; the node rewrites its address in both, one after the other.
    await m.w.publish('alice', 'n1', doc(`The boat. ${picture}`));
    await m.w.publish('alice', 'n2', doc(`The other boat. ${picture}`));
    await m.w.put(CAROL, DRAFT, W1);
    const write = m.w.storage.setMemoryIfVersion.bind(m.w.storage);
    let waited: unknown = null;
    const order: string[] = [];
    vi.spyOn(m.w.storage, 'setMemoryIfVersion').mockImplementation(async (rec: MemoryRecord, version: number) => {
      const ok = await write(rec, version);
      if (rec.key === KEY || rec.key === LAST) {
        order.push(rec.key);
        // Between the two rewrites and the move of the decisions, alice publishes carol's draft over the first.
        if (order.length === 2) {
          const first = order[0] === KEY;
          expect(first).toBe(true);
          expect(await createOrganismGate(m.w.config, m.w.storage).publishDraft(ORG, WS, 'shared.notes', 'n1', ALICE)).toMatchObject({ ok: true });
          waited = contentRiskWaiting({ kind: 'memory', owner: ALICE, key: KEY });
        }
      }
      return ok;
    });
    await movePlaceContent(m.w.deps, { name: 'bob', ghii: BOB, identities: [BOB] }, { organismIds: [ORG], pseudonym: 'erased-1' });
    vi.restoreAllMocks();
    await m.settled();
    expect(order).toHaveLength(2);
    expect(waited).toMatchObject({ point: 'shared-write' });
    expect((await m.w.storage.getMemory(ALICE, KEY))!.value).toEqual(W1);
    expect((await getRiskMarks(m.w.deps, { kind: 'memory', owner: ALICE, key: KEY }))?.contentHash).toBe(hashOf(W1));
    expect(await m.held(ALICE, 'erin')).toBe(true);
  });
});

describe('a workspace that switched the marks off', () => {
  const publish = async (author: string) => {
    await m.w.put(CAROL, KEY, doc('The numbers.'));
    await m.w.put(author, DRAFT, W2);
    expect(await gate().publishDraft(ORG, WS, 'shared.notes', 'n1', author)).toMatchObject({ ok: true });
    await m.settled();
  };

  it.each([['carol', CAROL], ['alice', ALICE]])('every point is off: the words %s publishes get no marks and no place in the list', async (_n, author) => {
    await m.w.workspaceRisk({ on_intake: 'off', on_shared_write: 'off', on_read: 'off' });
    await publish(author);
    expect((await m.w.storage.getMemory(CAROL, KEY))!.value).toEqual(W2);
    expect(await m.list()).toEqual([]);
    expect(await getRiskMarks(m.w.deps, at(CAROL))).toBeNull();
  });
});
