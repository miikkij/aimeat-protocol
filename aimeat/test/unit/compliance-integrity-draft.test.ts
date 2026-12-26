/**
 * @file test/unit/compliance-integrity-draft.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The draft of the use-case register (services/compliance/internal/draft.ts): that a person reviewed
 *   the public content is stated with how much of it was reviewed, and an agent or an AI function
 *   is left out of the draft by its identity, never by a name its account chose. Security review portion 52
 *   (F-bb44c2fc69, F-5726d50de2).
 * @usage cd aimeat && pnpm exec vitest run test/unit/compliance-integrity-draft.test.ts
 * @version-history
 *   2026-12-25 — Some of the public items reviewed leaves the question open (security review, item 52.1).
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 52).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { draftRegisterFromActivity } from '../../src/services/compliance/internal/draft.js';
import { UseCaseSchema, readUseCases, type ComplianceUseCase } from '../../src/services/compliance/register.js';
import { replaceUseCases } from '../../src/services/compliance/usecase-write.js';
import { patchUseCase } from '../../src/services/compliance/usecase-patch.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AiProvenanceActivity } from '../../src/storage/types/ai-provenance.js';
import { NODE, node, type TestNode } from './compliance-integrity-fixture.js';

/** The AI functions of the node, as the draft reads them. */
const functions = vi.hoisted(() => ({ rows: [] as unknown[] }));
vi.mock('../../src/services/ai-functions/register-feed.js', () => ({ functionRegisterRows: async () => functions.rows }));
beforeEach(() => { functions.rows = []; });

const REVIEWS ='q-human-reviews-before-publish';
const PUBLISHES = 'q-publishes-publicly';
const OP = { by: `op@${NODE}`, forSomeone: false };
const LONG_AGO = '2026-01-01T00:00:00.000Z';

interface AgentUse { gaii: string; title: string; createdAt?: string }
const group = (principal: string, reviewed: boolean, count: number): AiProvenanceActivity => ({ principal, pipeline: null, model: null, publiclyLinked: true, reviewed, count });

/** The node with these agents' AI use of the period, and these groups of provenance records. */
function withUse(n: TestNode, uses: AgentUse[], groups: AiProvenanceActivity[] = []): TestNode {
  const given: Record<string, unknown> = {
    queryUsageDailyAllOwners: async () => uses.map(u => ({
      date: '2026-12-01', agentGaii: u.gaii, ownerGhii: u.gaii.split('#')[1], apiKeyScope: 'owner', model: 'm/one', provider: 'x', organismId: '',
      workspaceId: '', promptTokens: 1, completionTokens: 1, costUsd: 0, calls: 1, unpricedCalls: 0,
    })),
    listAgents: async () => uses.map(u => ({
      gaii: u.gaii, name: u.gaii.split('#')[0], displayName: u.title, owner: 'x', publicKey: '', trustScore: 0, morselBalance: 0,
      createdAt: u.createdAt ?? LONG_AGO, lastSeen: '', capabilities: [],
    })),
    aiProvenanceActivity: async () => groups,
  };
  const storage = new Proxy(n.storage, {
    get(target, prop) {
      if (typeof prop === 'string' && Object.hasOwn(given, prop)) return given[prop];
      const v = (target as unknown as Record<string | symbol, unknown>)[prop];
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  }) as Storage;
  return { storage, config: n.config, deps: { storage, config: n.config } };
}

const stored = (over: Partial<ComplianceUseCase>): ComplianceUseCase => ({ id: 'uc-assistant', title: 'Assistant', ...over });
const ASSISTANT = `helper#alice@${NODE}`;

describe('that a person reviews the content before it is published', () => {
  const draftOf = async (groups: AiProvenanceActivity[]) => {
    const n = withUse(await node(), [{ gaii: ASSISTANT, title: 'Assistant' }], groups);
    const [entry] = (await draftRegisterFromActivity(n.storage, n.config)).usecases;
    return entry!;
  };

  it('says how many of the public items were reviewed when a person reviewed one of a thousand (F-bb44c2fc69)', async () => {
    const entry = await draftOf([group(ASSISTANT, true, 1), group(ASSISTANT, false, 999)]);
    expect(entry.answers?.[PUBLISHES]).toBe(true);
    expect(entry.answerNotes?.[REVIEWS]).toContain('1 of the 1000');
    expect(UseCaseSchema.safeParse(entry).success).toBe(true);
  });

  it('leaves the question open when a person reviewed all but one of them, and counts it as open (item 52.1)', async () => {
    const n = withUse(await node(), [{ gaii: ASSISTANT, title: 'Assistant' }], [group(ASSISTANT, true, 999), group(ASSISTANT, false, 1)]);
    const draft = await draftRegisterFromActivity(n.storage, n.config);
    const entry = draft.usecases[0]!;
    expect(entry.answers).not.toHaveProperty(REVIEWS);
    expect(entry.answerSources).not.toHaveProperty(REVIEWS);
    expect(entry.risk.unanswered).toContain(REVIEWS);
    expect(draft.counts.answeredFromEvidence).toBe(1);
    expect(entry.answerNotes?.[REVIEWS]).toContain('999 of the 1000');
    // Taken into the register as it is, the question is still open there and the note is beside it.
    await replaceUseCases(n.deps, { usecases: [entry] }, OP);
    const [kept] = await readUseCases(n.storage, NODE);
    expect([kept!.answers?.[PUBLISHES], kept!.answers?.[REVIEWS], kept!.answerNotes?.[REVIEWS]]).toEqual([true, undefined, entry.answerNotes?.[REVIEWS]]);
  });

  it('is still answered from the record when every public item was reviewed, or none was', async () => {
    const every = await draftOf([group(ASSISTANT, true, 3)]);
    expect([every.answers?.[REVIEWS], every.answerSources?.[REVIEWS], every.answerNotes]).toEqual([true, 'evidence', undefined]);
    const none = await draftOf([group(ASSISTANT, false, 3)]);
    expect([none.answers?.[REVIEWS], none.answerSources?.[REVIEWS]]).toEqual([false, 'evidence']);
  });
});

describe('which AI use the draft leaves out because the register holds it', () => {
  it('shows an agent of another account that has the title of a stored entry (F-5726d50de2)', async () => {
    const base = await node();
    const n = withUse(base, [{ gaii: `worker#bob@${NODE}`, title: 'Assistant' }]);
    await replaceUseCases(n.deps, { usecases: [stored({ ownerGhii: `alice@${NODE}`, callers: [ASSISTANT] })] }, OP);
    const draft = await draftRegisterFromActivity(n.storage, n.config);
    expect(draft.usecases.map(u => [u.title, u.ownerGhii, u.callers, u.sameTitleAs])).toEqual([
      ['Assistant', `bob@${NODE}`, [`worker#bob@${NODE}`], 'uc-assistant'],
    ]);
  });

  it('shows it beside an older entry that names no caller, and says which entry has the title', async () => {
    const n = withUse(await node(), [{ gaii: `worker#bob@${NODE}`, title: 'Assistant' }]);
    await replaceUseCases(n.deps, { usecases: [stored({ ownerGhii: null })] }, OP);
    const draft = await draftRegisterFromActivity(n.storage, n.config);
    expect(draft.usecases[0]).toMatchObject({ title: 'Assistant', sameTitleAs: 'uc-assistant' });
    expect(draft.notes.join(' ')).toContain('has the same name as a stored entry');
  });

  it('shows a second agent of the same account with the title, and one made after the older entry was stored', async () => {
    const twin = `second#alice@${NODE}`;
    const n = withUse(await node(), [{ gaii: ASSISTANT, title: 'Assistant' }, { gaii: twin, title: 'Assistant' }]);
    await replaceUseCases(n.deps, { usecases: [stored({ ownerGhii: `alice@${NODE}`, callers: [ASSISTANT] })] }, OP);
    expect((await draftRegisterFromActivity(n.storage, n.config)).usecases.map(u => u.callers)).toEqual([[twin]]);

    const later = withUse(await node(), [{ gaii: twin, title: 'Assistant', createdAt: '2027-06-01T00:00:00.000Z' }]);
    await replaceUseCases(later.deps, { usecases: [stored({ ownerGhii: `alice@${NODE}` })] }, OP);
    expect((await draftRegisterFromActivity(later.storage, later.config)).usecases.map(u => u.callers)).toEqual([[twin]]);
  });

  it('shows an AI function whose title a stored entry of something else has', async () => {
    const n = await node();
    functions.rows = [{ id: 'alice/summary', title: 'Assistant', ownerGhii: `alice@${NODE}`, models: ['m/one'], personalData: [] }];
    await replaceUseCases(n.deps, { usecases: [stored({ ownerGhii: null })] }, OP);
    const draft = await draftRegisterFromActivity(n.storage, n.config);
    expect(draft.usecases.map(u => [u.title, u.callers, u.sameTitleAs])).toEqual([['Assistant', ['alice/summary'], 'uc-assistant']]);
    // Stored from the draft, with its caller or as an entry from before the caller was kept, it is not drafted again.
    const before = { ...draft.usecases[0]!, callers: undefined };
    for (const entry of [draft.usecases[0]!, before]) {
      await replaceUseCases(n.deps, { usecases: [{ ...entry, title: 'Renamed' }] }, OP);
      expect((await draftRegisterFromActivity(n.storage, n.config)).usecases).toEqual([]);
    }
  });

  it('knows an older entry of an AI function by its id after a person renamed it and named another system', async () => {
    const n = await node();
    const fn = (id: string) => ({ id, title: 'Summary', ownerGhii: `alice@${NODE}`, models: ['m/one'], personalData: [] });
    functions.rows = [fn('alice/a.b')];
    const drafted = (await draftRegisterFromActivity(n.storage, n.config)).usecases[0]!;
    const older = { ...drafted, callers: undefined, title: 'Meeting summaries' };
    await replaceUseCases(n.deps, { usecases: [{ ...older, systems: ['OpenRouter'] }] }, OP);
    expect((await draftRegisterFromActivity(n.storage, n.config)).usecases).toEqual([]);
    // Another function whose name gives the same id is drafted while the entry names the first one.
    functions.rows = [fn('alice/a.b'), fn('alice/a-b')];
    await replaceUseCases(n.deps, { usecases: [older] }, OP);
    expect((await draftRegisterFromActivity(n.storage, n.config)).usecases.map(u => u.callers)).toEqual([['alice/a-b']]);
  });

  it('leaves out what the register holds: by its caller after a rename, and an older entry of the same account', async () => {
    const n = withUse(await node(), [{ gaii: ASSISTANT, title: 'A new name' }]);
    await replaceUseCases(n.deps, { usecases: [stored({ callers: [ASSISTANT] })] }, OP);
    expect((await draftRegisterFromActivity(n.storage, n.config)).usecases).toEqual([]);

    const older = withUse(await node(), [{ gaii: ASSISTANT, title: 'Assistant' }]);
    await replaceUseCases(older.deps, { usecases: [stored({ ownerGhii: `alice@${NODE}` })] }, OP);
    expect((await draftRegisterFromActivity(older.storage, older.config)).usecases).toEqual([]);
  });

  it('takes a drafted entry in by its id, with its caller, and does not draft it again', async () => {
    const n = withUse(await node(), [{ gaii: ASSISTANT, title: 'Assistant' }]);
    const [entry] = (await draftRegisterFromActivity(n.storage, n.config)).usecases;
    await patchUseCase(n.storage, n.config, { id: entry!.id, set: { purpose: 'Answers mail.' }, by: OP.by });
    expect(await readUseCases(n.storage, NODE)).toMatchObject([{ id: entry!.id, callers: [ASSISTANT], purpose: 'Answers mail.' }]);
    expect((await draftRegisterFromActivity(n.storage, n.config)).usecases).toEqual([]);
  });
});
