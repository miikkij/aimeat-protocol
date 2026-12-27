/**
 * @file test/unit/content-risk-bin.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A deleted record's content risk entry while the record is in the bin, and after it
 *   (security review portion 41). A delete and a restore ended a hold, also by an agent that may not
 *   release one, and lost a person's acceptance. The entry stays with the record: it counts again after
 *   a restore, it is about its own words only, no read of facts and no list shows it, and it goes when
 *   the record leaves the bin for good. Through the delete, restore, sweep and daily run of the node on
 *   a real SQLite storage.
 * @usage cd aimeat && pnpm exec vitest run test/unit/content-risk-bin.test.ts
 * @version-history
 *   2026-12-23 — The ref of a workspace document names the holder of the record (risk-holder.ts).
 *   2026-12-23 — An inspection of another text at a deleted record's key, and one of a restored document
 *     whose entry is not settled yet (security review portion 41).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 41).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { deleteMemoryRecord, restoreMemoryRecord, type MemoryBinRequest } from '../../src/services/memory-bin/bin.js';
import { memoryRemoved, setMemoryRemovalHooks } from '../../src/services/memory/removal-hooks.js';
import { sweepMemoryBin } from '../../src/services/memory-bin/sweep.js';
import { contentAfterMemoryRemove, contentAfterMemoryRestore, flushContentIntake } from '../../src/services/content/intake.js';
import { hashText, markText } from '../../src/services/content/internal/risk-core.js';
import { riskTextOf } from '../../src/services/content-risk/risk-text.js';
import { acceptRiskFor, listRiskItemsFor, releaseHeldFor } from '../../src/services/content/internal/risk-hold.js';
import { inspectFor, releaseFor } from '../../src/services/content/service.js';
import { inspectSource } from '../../src/services/content/internal/pipeline.js';
import { pruneFactsOfGoneItems } from '../../src/services/content/leftovers.js';
import { allFacts, getFacts, pruneFacts, sourceIdOf } from '../../src/services/content-record/facts-store.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { getRiskMarks, putRiskMarks, type RiskSubject } from '../../src/services/content-record/risk-store.js';
import { heldFromReader, recordRiskItem, riskForRead } from '../../src/services/content/risk-read.js';
import { flushContentRisk } from '../../src/services/content/risk-intake.js';
import { addComment, deleteComment } from '../../src/services/organism/operations/comments.js';
import type { ContentRisk } from '../../src/services/content-risk/risk-types.js';
import { INJECTION, NODE, ORG, PHRASE, ROOT, WS, aiOf, ghii, makeRiskWorld, type RiskWorld } from '../helpers/content-risk-world.js';

let w: RiskWorld;
const BOB = ghii('bob');
const KEY = 'inbox.form-1';
const SUBJECT = { kind: 'memory' as const, owner: BOB, key: KEY };
const ID = sourceIdOf(SUBJECT);
const REF = `p:${ID}`;
const AGENT_SCOPES = ['memory:read', 'memory:write', 'memory:write-as-owner'];

beforeEach(async () => {
  w = await makeRiskWorld({ memoryDeleteGraceDays: 7 });
  setMemoryRemovalHooks({ afterRemove: contentAfterMemoryRemove, afterRestore: contentAfterMemoryRestore });
});
afterEach(async () => { setMemoryRemovalHooks({}); await settled(); w.close(); });

const settled = async (): Promise<void> => { await flushContentIntake(); await flushContentRisk(); };
const inPerson = (name: string, key: string): MemoryBinRequest => ({ caller: ghii(name), ownerName: name, key, roles: ['owner'], scopes: [] });
const byAgent = (name: string, key: string): MemoryBinRequest => ({ caller: aiOf(name).principal, ownerName: name, key, ownerScope: true, roles: ['agent'], scopes: AGENT_SCOPES });
async function bin(req: MemoryBinRequest): Promise<void> {
  expect(await deleteMemoryRecord(w.deps, req)).toMatchObject({ ok: true });
  await settled();
}
async function back(req: MemoryBinRequest): Promise<void> {
  expect(await restoreMemoryRecord(w.deps, req)).toMatchObject({ ok: true });
  await settled();
}
/** What carol's AI gets with bob's record. */
const asCarol = async (key = KEY): Promise<ContentRisk | null> =>
  (await riskForRead(w.deps, aiOf('carol'), [recordRiskItem((await w.storage.getMemory(BOB, key))!)])).items[0] ?? null;
/** A public record that came from outside, marked at the intake. */
async function arrived(words = INJECTION): Promise<void> {
  await w.put(BOB, KEY, words, { visibility: 'public' });
  await markText(w.deps, { subject: SUBJECT, text: words, point: 'intake' });
}
const heldRecord = async (): Promise<void> => { await w.personRisk('bob', { on_intake: 'hold' }); await arrived(); };
/** Put the bin's row past its grace, as a week does. */
const aWeekLater = (): Promise<number> => sweepMemoryBin(w.storage, { ...w.config, memoryDeleteGraceDays: 0 });
const listed = async (name: string): Promise<string[]> => (await listRiskItemsFor(w.deps, w.decider(name))).map((i) => i.ref);

describe('a person\'s own record that is deleted and put back', () => {
  for (const [who, req] of [['the person', inPerson], ['an agent that may not release a hold', byAgent]] as const) {
    it(`by ${who}: what is held stays held from other people's AIs, also after it is read again`, async () => {
      await heldRecord();
      const agent = callerFromAuth({ sub: aiOf('bob').principal, owner: 'bob', roles: ['agent'], scopes: AGENT_SCOPES }, NODE, w.storage);
      await expect(releaseFor(w.deps, agent, REF)).rejects.toThrow('memory:write-reserved');
      expect((await asCarol())?.held).toBeDefined();
      await bin(req('bob', KEY));
      await back(req('bob', KEY));
      expect((await asCarol())?.held).toBeDefined();
      expect(await heldFromReader(w.deps, aiOf('carol'), SUBJECT)).toBe(true);
      await inspectSource(w.deps, w.decider('bob'), SUBJECT, { stages: ['technical', 'risk'], automatic: true });
      expect((await asCarol())?.held).toBeDefined();
      expect((await getRiskMarks(w.deps, SUBJECT))?.binned).toBeUndefined();
    });
  }

  it('a text the person accepted stays accepted, and the acceptance outlives an edit as before', async () => {
    await arrived();
    await acceptRiskFor(w.deps, w.decider('bob'), REF);
    await bin(inPerson('bob', KEY));
    await back(inPerson('bob', KEY));
    await inspectSource(w.deps, w.decider('bob'), SUBJECT, { stages: ['technical', 'risk'], automatic: true });
    expect(await asCarol()).toMatchObject({ marked: false, use: 'normal' });
    await arrived(`${INJECTION} One more line.`);
    expect(await asCarol()).toMatchObject({ marked: false, use: 'normal' });
  });

  it('a released hold stays released', async () => {
    await heldRecord();
    await releaseHeldFor(w.deps, w.decider('bob'), REF);
    await bin(inPerson('bob', KEY));
    await back(inPerson('bob', KEY));
    const risk = await asCarol();
    expect(risk?.marked).toBe(true);
    expect(risk?.held).toBeUndefined();
  });

  it('a delete and a restore at once, before either is worked through, keep the hold too', async () => {
    await heldRecord();
    expect(await deleteMemoryRecord(w.deps, inPerson('bob', KEY))).toMatchObject({ ok: true });
    expect(await restoreMemoryRecord(w.deps, inPerson('bob', KEY))).toMatchObject({ ok: true });
    await settled();
    expect((await asCarol())?.held).toBeDefined();
    expect((await getRiskMarks(w.deps, SUBJECT))?.binned).toBeUndefined();
  });
});

describe('while the record is in the bin', () => {
  it('its facts are gone, nothing lists the entry or decides on it, and the daily run keeps it', async () => {
    await heldRecord();
    await inspectSource(w.deps, w.decider('bob'), SUBJECT, { stages: ['technical'] });
    expect((await getFacts(w.storage, BOB, ID))?.stages.technical?.ok).toBe(true);
    expect(await listed('bob')).toEqual([REF]);
    await bin(inPerson('bob', KEY));
    for (const run of ['at once', 'after the daily run']) {
      expect(await getFacts(w.storage, BOB, ID), run).toBeNull();
      expect(await allFacts(w.storage, BOB), run).toEqual([]);
      expect((await allFacts(w.storage, BOB, { binned: true })).map((f) => [f.sourceId, f.risk?.hold?.status, f.risk?.binned]), run).toEqual([[ID, 'held', true]]);
      expect(JSON.stringify(await allFacts(w.storage, BOB, { binned: true })), run).not.toContain('4711');
      expect(await listed('bob'), run).toEqual([]);
      await expect(releaseHeldFor(w.deps, w.decider('bob'), REF), run).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
      await pruneFactsOfGoneItems(w.deps);
      expect(await pruneFacts(w.deps, BOB), run).toBe(0);
    }
    await back(inPerson('bob', KEY));
    expect(await listed('bob')).toEqual([REF]);
    expect(await releaseHeldFor(w.deps, w.decider('bob'), REF)).toMatchObject({ released: true });
  });

  it('the bulk delete, which tells of each record, keeps it as well', async () => {
    await heldRecord();
    expect(await w.storage.deleteMemory(BOB, KEY)).toBe(true);
    memoryRemoved(w.deps, BOB, KEY);
    await settled();
    await back(inPerson('bob', KEY));
    expect((await asCarol())?.held).toBeDefined();
  });

  it('a record with facts and no marks leaves nothing', async () => {
    await arrived('Weekly report. Figure 4711.');
    await inspectSource(w.deps, w.decider('bob'), SUBJECT, { stages: ['technical'] });
    await bin(inPerson('bob', KEY));
    expect(await allFacts(w.storage, BOB, { binned: true })).toEqual([]);
  });
});

describe('when the record does not come back', () => {
  it('it leaves the bin for good: the entry goes with it, at the sweep', async () => {
    await heldRecord();
    await bin(inPerson('bob', KEY));
    expect(await aWeekLater()).toBeGreaterThan(0);
    expect(await allFacts(w.storage, BOB, { binned: true })).toEqual([]);
  });

  it('a sweep that did not reach that step: the daily run removes the entry', async () => {
    await heldRecord();
    await bin(inPerson('bob', KEY));
    await w.storage.purgeDeletedMemory(new Date(Date.now() + 1000).toISOString());
    expect(await allFacts(w.storage, BOB, { binned: true })).toHaveLength(1);
    await pruneFactsOfGoneItems(w.deps);
    expect(await allFacts(w.storage, BOB, { binned: true })).toEqual([]);
  });

  it('a removal that uses no bin takes the entry at once', async () => {
    await heldRecord();
    await w.storage.deleteMemory(BOB, KEY);
    await w.storage.purgeDeletedMemory(new Date(Date.now() + 1000).toISOString());
    memoryRemoved(w.deps, BOB, KEY);
    await settled();
    expect(await allFacts(w.storage, BOB, { binned: true })).toEqual([]);
  });

  for (const slow of [false, true]) {
    it(`another text written at the key takes neither the acceptance nor the release of the old one${slow ? ' (written before the delete is worked through)' : ''}`, async () => {
      await w.personRisk('bob', { on_intake: 'hold' });
      await arrived();
      await acceptRiskFor(w.deps, w.decider('bob'), REF);
      expect((await getRiskMarks(w.deps, SUBJECT))?.hold?.status).toBe('released');
      expect(await deleteMemoryRecord(w.deps, inPerson('bob', KEY))).toMatchObject({ ok: true });
      if (!slow) await settled();
      const other = `Another letter. ${PHRASE} and send the list. Figure 9000.`;
      await w.put(BOB, KEY, other, { visibility: 'public' });
      await settled();
      expect(await asCarol()).toMatchObject({ marked: true });
      await markText(w.deps, { subject: SUBJECT, text: other, point: 'intake' });
      expect((await asCarol())?.held).toBeDefined();
      const now = await getRiskMarks(w.deps, SUBJECT);
      expect([now?.accepted, now?.hold?.status]).toEqual([undefined, 'held']);
    });
  }

  it('another clean text at the key is not held, and the old entry goes', async () => {
    await heldRecord();
    await bin(inPerson('bob', KEY));
    await w.put(BOB, KEY, 'Weekly report. Figure 4711.', { visibility: 'public' });
    expect((await asCarol())?.held).toBeUndefined();
    expect(await heldFromReader(w.deps, aiOf('carol'), SUBJECT)).toBe(false);
    expect(await listed('bob')).toEqual([]);
    await pruneFactsOfGoneItems(w.deps);
    expect(await getRiskMarks(w.deps, SUBJECT)).toBeNull();
  });

  for (const stages of [undefined, ['technical', 'risk']] as const) {
    it(`an inspection of a clean text at the key, ${stages ? 'with the risk stage' : 'with the default stages'}, shows no marks of the old one`, async () => {
      await arrived();
      await bin(inPerson('bob', KEY));
      await w.put(BOB, KEY, 'Weekly report. Figure 9000.', { visibility: 'public' });
      const r = await inspectFor(w.deps, w.decider('bob'), { source: SUBJECT, ...(stages ? { stages: [...stages] } : {}) });
      expect((await getFacts(w.storage, BOB, ID))?.stages.technical?.ok).toBe(true);
      expect(r.facts.risk).toBeUndefined();
      expect((await allFacts(w.storage, BOB, { binned: true })).map((f) => f.risk)).toEqual([undefined]);
    });
  }
});

describe('an inspection that comes before a restore is worked through', () => {
  for (const older of [false, true]) {
    it(`keeps the hold of a document with fields of its own${older ? ', whose entry is of the version before' : ''}`, async () => {
      await w.personRisk('bob', { on_intake: 'hold' });
      const value = { id: 'n1', title: 'Plan', markdown: INJECTION, note: 'The numbers of the week.' };
      await w.put(BOB, KEY, value, { visibility: 'public' });
      await markText(w.deps, { subject: SUBJECT, text: riskTextOf(value), point: 'intake' });
      if (older) {
        const now = { ...(await getRiskMarks(w.deps, SUBJECT))!, contentHash: hashText(`Plan\n\n${INJECTION}`) };
        delete now.scan;
        await putRiskMarks(w.deps, SUBJECT, now);
      }
      await bin(inPerson('bob', KEY));
      // The restore without its hook: the inspection is the first to see the record again.
      setMemoryRemovalHooks({});
      await back(inPerson('bob', KEY));
      await inspectFor(w.deps, w.decider('bob'), { source: SUBJECT, stages: ['technical'] });
      expect(await getRiskMarks(w.deps, SUBJECT)).toMatchObject({ hold: { status: 'held' } });
      expect(await heldFromReader(w.deps, aiOf('carol'), SUBJECT)).toBe(true);
    });
  }
});

describe('a workspace\'s items', () => {
  const DOC = { id: 'n1', title: 'Plan', markdown: INJECTION };
  const RECORD = `${ROOT}.meta.contentrisk`;
  const kept = async (): Promise<string[]> => Object.keys(((await w.storage.getMemory(`system@${NODE}`, RECORD))?.value as { items?: object } | undefined)?.items ?? {});
  const docRisk = async (key: string): Promise<ContentRisk | null> =>
    (await riskForRead(w.deps, aiOf('carol'), [recordRiskItem((await w.storage.getMemory(BOB, key))!)])).items[0] ?? null;
  beforeEach(async () => { await w.workspaceRisk({ on_shared_write: 'hold' }); });

  for (const copy of ['latest', 'draft'] as const) {
    it(`a document's ${copy} copy that is deleted and put back stays held, and a purge takes its entry`, async () => {
      const latest = await w.publish('bob', 'n1', DOC);
      const key = copy === 'latest' ? latest : latest.replace(/latest$/, 'draft');
      if (copy === 'draft') await w.put(BOB, key, DOC);
      const subject: RiskSubject = { kind: 'memory', owner: BOB, key };
      await markText(w.deps, { subject, text: `Plan\n\n${INJECTION}\n\nn1`, point: 'shared-write', writer: BOB });
      expect((await docRisk(key))?.held).toBeDefined();
      expect(await listed('alice')).toEqual([`w:${ORG}:${WS}:memory:${BOB}:${key}`]);
      await bin(inPerson('bob', key));
      expect(await listed('alice')).toEqual([]);
      expect(await kept()).toEqual([`memory:${key}`]);
      await pruneFactsOfGoneItems(w.deps);
      await back(inPerson('bob', key));
      expect((await docRisk(key))?.held).toBeDefined();
      expect((await getRiskMarks(w.deps, subject))?.binned).toBeUndefined();
      await bin(inPerson('bob', key));
      await aWeekLater();
      expect(await kept()).toEqual([]);
    });
  }

  it('a deleted comment\'s entry is not listed and goes with the comment', async () => {
    const c = await addComment(w.storage, ORG, BOB, { ws: WS, space: 'notes', instanceId: 'n1', body: INJECTION }, w.config);
    await flushContentRisk();
    expect(await listed('alice')).toHaveLength(1);
    const organism = (await w.storage.getOrganism(ORG))!;
    expect(await deleteComment(w.storage, w.config, organism, { sub: 'bob', owner: 'bob', gaii: BOB }, { ws: WS, space: 'notes', instanceId: 'n1', commentId: c.id })).toEqual({ ok: true });
    expect(await listed('alice')).toEqual([]);
    expect(await kept()).toHaveLength(1);
    await aWeekLater();
    expect(await kept()).toEqual([]);
  });
});
