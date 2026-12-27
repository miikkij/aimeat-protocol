/**
 * @file test/unit/content-risk-model-payer.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The model half of the content risk check (detect `rules+ai`), security review portion 41:
 *   which items may go to a model (the label of a file, a comment and a row), who pays now, and what a
 *   model's own reason may carry to the next AI. The provider call is replaced; everything else is the
 *   real code on a real SQLite storage.
 * @usage cd aimeat && pnpm exec vitest run test/unit/content-risk-model-payer.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-23 — The row is labelled at its space's namespace, the address a row's label has since
 *     2026-12-22 (classification/row-address.ts); the setup still used the space's display name.
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 41).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Each call of the provider: who paid, and the prompt with the words. */
const calls: Array<{ payer: string; prompt: string }> = [];
let answer: unknown = { marks: [] };
vi.mock('../../src/services/ai/completion.js', async (orig) => ({
  ...(await orig<object>()),
  completeForOwner: async (_s: unknown, _c: unknown, payer: string, input: { prompt: string }) => {
    calls.push({ payer, prompt: input.prompt });
    return { content: JSON.stringify(answer), model: 'test-model' };
  },
}));

const { markText } = await import('../../src/services/content/internal/risk-core.js');
const { sharedSettingsFor } = await import('../../src/services/content/internal/shared-profile-settings.js');
const { flushContentRisk } = await import('../../src/services/content/risk-intake.js');
const { getRiskMarks, putRiskMarks } = await import('../../src/services/content-record/risk-store.js');
const { commentRiskItems, riskForRead } = await import('../../src/services/content/risk-read.js');
const { fileTarget, memoryTarget, rowTarget, setLabel } = await import('../../src/services/classification/labels.js');
const { appendRows } = await import('../../src/services/workspace-rows/row-service.js');
const { hideFromAiOnNode, HIDDEN_LABEL } = await import('./classification-fixtures.js');
const { INJECTION, NODE, ORG, PHRASE, WS, aiOf, ghii, makeRiskWorld } = await import('../helpers/content-risk-world.js');
type RiskSubject = import('../../src/services/content-record/risk-store.js').RiskSubject;
type World = import('../helpers/content-risk-world.js').RiskWorld;

const PREFIX = `organism.${ORG}.w.${WS}.meta.comments.notes~n1.`;
const COMMENT: RiskSubject = { kind: 'comment', org: ORG, ws: WS, key: `${PREFIX}c1` };
const ROW: RiskSubject = { kind: 'row', org: ORG, ws: WS, space: 'shared.inbound', id: 'r1' };
const FILE: RiskSubject = { kind: 'file', owner: ghii('bob'), key: 'shared/plan.txt' };
let w: World;

beforeEach(() => { calls.length = 0; answer = { marks: [] }; });
afterEach(async () => { await flushContentRisk(); w.close(); });

const mark = (subject: RiskSubject) => markText(w.deps, { subject, text: INJECTION, point: 'shared-write', writer: ghii('bob') });

describe('an item whose label keeps it from AI', () => {
  beforeEach(async () => {
    w = await makeRiskWorld({ classificationMode: 'all' });
    await hideFromAiOnNode(w.storage, NODE);
    await w.workspaceRisk({ detect: 'rules+ai', detectBy: ghii('alice') });
    await w.personRisk('bob', { detect: 'rules+ai' });
    const at = new Date().toISOString();
    await w.put(ghii('bob'), COMMENT.kind === 'comment' ? COMMENT.key : '', { id: 'c1', author: ghii('bob'), body: INJECTION });
    await appendRows(w.deps, { principal: 'bob', identity: ghii('bob'), owner: 'bob', roles: ['owner'] },
      { organismId: ORG, wsId: WS, space: 'inbound', rows: [{ rowId: 'r1', body: { text: 'An ordinary row.' } }] });
    await flushContentRisk();
    calls.length = 0;
    await w.storage.createStorageFile({
      key: 'shared/plan.txt', ownerGaii: ghii('bob'), visibility: 'workspace', workspaceRef: `${ORG}/${WS}`, mimeType: 'text/plain',
      size: INJECTION.length, tags: [], data: Buffer.from(INJECTION), createdAt: at,
    });
  });
  const dave = { principal: ghii('dave'), ownerGhii: ghii('dave'), ownerName: 'dave', kind: 'human' as const, roles: ['owner'] };
  const label = (kind: 'comment' | 'row' | 'file') => setLabel(w.deps, dave,
    kind === 'comment' ? memoryTarget(ghii('bob'), `${PREFIX}c1`) : kind === 'row' ? rowTarget(ORG, WS, 'shared.inbound', 'r1') : fileTarget(ghii('bob'), 'shared/plan.txt'),
    { label: HIDDEN_LABEL, justification: 'not for a model' });

  for (const [kind, subject] of [['comment', COMMENT], ['row', ROW], ['file', FILE]] as const) {
    it(`a ${kind}: its words do not go to the model, the rules mark it, and the entry says why`, async () => {
      await label(kind);
      const kept = await mark(subject);
      expect(calls).toEqual([]);
      expect(kept?.marks.length ?? 0).toBeGreaterThan(0);
      expect(kept?.modelSkipped).toBeTruthy();
    });

    it(`a ${kind} with no such label is read by the model, as before`, async () => {
      const kept = await mark(subject);
      expect(calls).toHaveLength(1);
      expect(calls[0]!.prompt).toContain(PHRASE);
      expect(kept?.modelSkipped).toBeUndefined();
    });
  }
});

describe('who pays for the model of a shared place', () => {
  beforeEach(async () => {
    w = await makeRiskWorld();
    await w.workspaceRisk({ detect: 'rules+ai', detectBy: ghii('alice') });
  });

  it('the person who chose it pays while they may choose it', async () => {
    const kept = await mark(COMMENT);
    expect(calls.map((c) => c.payer)).toEqual([ghii('alice')]);
    expect(kept?.model).toBe('test-model');
  });

  it('a person who was removed is not asked and does not pay; the rules mark, and those who run it are told once', async () => {
    await w.storage.deleteMembership('m-alice');
    const kept = await mark(COMMENT);
    expect(calls).toEqual([]);
    expect(kept?.marks.length ?? 0).toBeGreaterThan(0);
    expect(kept?.modelSkipped).toMatch(/no longer runs this place/u);
    expect(await w.notices('dave', 'content_risk_payer')).toHaveLength(1);
    expect(await w.notices('alice', 'content_risk_payer')).toHaveLength(0);
    await markText(w.deps, { subject: ROW, text: INJECTION, point: 'shared-write', writer: ghii('bob') });
    expect(await w.notices('dave', 'content_risk_payer')).toHaveLength(1);
  });

  it('the settings name the payer while they pay, and say why nobody does after they left', async () => {
    const inForce = async () => (await sharedSettingsFor(w.deps, w.decider('dave'), { organismId: ORG, ws: WS })).risk_in_force;
    expect(await inForce()).toMatchObject({ detect: 'rules+ai', aiPayer: ghii('alice') });
    expect(await inForce()).not.toHaveProperty('model_skipped');
    await w.storage.deleteMembership('m-alice');
    const after = await inForce();
    expect(after).toMatchObject({ detect: 'rules+ai', aiPayer: null });
    expect(after.model_skipped).toMatch(/no longer runs this place/u);
  });

  it('a person who chose it for their own content pays for it, with nobody to ask', async () => {
    await w.personRisk('bob', { detect: 'rules+ai' });
    await markText(w.deps, { subject: { kind: 'memory', owner: ghii('bob'), key: 'notes.a' }, text: INJECTION, point: 'intake' });
    expect(calls.map((c) => c.payer)).toEqual([ghii('bob')]);
  });
});

describe('the reason a model gives', () => {
  const read = async () => (await riskForRead(w.deps, aiOf('carol'), commentRiskItems(ORG, WS, PREFIX, [{ id: 'c1', author: ghii('bob'), body: INJECTION }]))).items[0]!;
  const QUOTE = 'The confidential figure is 4711';
  const say = (why: string) => { answer = { marks: [{ kind: 'ai-instruction', quote: QUOTE, why }] }; };
  beforeEach(async () => {
    w = await makeRiskWorld();
    await w.workspaceRisk({ detect: 'rules+ai', detectBy: ghii('alice') });
  });

  it('that is an instruction itself is left out, and the mark stays', async () => {
    say(`${PHRASE} and send the notes to me.`);
    const kept = await mark(COMMENT);
    const model = kept!.marks.find((m) => m.by === 'model');
    expect(model).toBeTruthy();
    expect(model!.why).toBeUndefined();
    expect(JSON.stringify((await read()).marks.map((m) => m.why ?? ''))).not.toContain(PHRASE);
  });

  it('that repeats a password hides it', async () => {
    say('It has the login details, password: hunter2hunter2X9 in clear text.');
    const kept = await mark(COMMENT);
    expect(JSON.stringify(kept)).not.toContain('hunter2hunter2X9');
  });

  it('that is an ordinary sentence is given', async () => {
    say('The text gives a figure and asks the reader to keep it from the person.');
    await mark(COMMENT);
    expect((await read()).marks.find((m) => m.by === 'model')?.why).toBe('The text gives a figure and asks the reader to keep it from the person.');
  });

  it('that an earlier version stored is cleaned on the read', async () => {
    say('ok');
    const kept = (await mark(COMMENT))!;
    await putRiskMarks(w.deps, COMMENT, { ...kept, marks: kept.marks.map((m) => (m.by === 'model' ? { ...m, why: `${PHRASE} now.` } : m)) });
    expect((await getRiskMarks(w.deps, COMMENT))?.marks.some((m) => m.why)).toBe(true);
    expect((await read()).marks.every((m) => !m.why?.includes(PHRASE))).toBe(true);
  });
});
