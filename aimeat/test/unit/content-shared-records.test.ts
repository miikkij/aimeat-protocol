/**
 * @file test/unit/content-shared-records.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The content records a workspace's people share, on a real SQLite storage (security review
 *   portion 41): a held document's fingerprint and an AI (F-b52be63584), two people who write one
 *   fingerprint at the same time (F-b9768ed797), who changes a workspace's settings after leaving it
 *   (F-dd7130aed4), the names that stay after an account erasure (F-167fe0c0a3), the record's key when a
 *   name holds the separator (u007), and the label of a file shared into a workspace when a model reads
 *   it as a register extract (u004). The provider call is replaced.
 * @usage cd aimeat && pnpm exec vitest run test/unit/content-shared-records.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const prompts: string[] = [];
let answer: unknown = {};
let during: () => Promise<void> = async () => undefined;
vi.mock('../../src/services/ai/completion.js', async (orig) => ({
  ...(await orig<object>()),
  completeForOwner: async (_s: unknown, _c: unknown, _payer: string, input: { prompt: string }) => {
    prompts.push(input.prompt);
    const now = during;
    during = async () => undefined;
    await now();
    return { content: JSON.stringify(answer), model: 'test-model' };
  },
}));

const { loadWorkspaceContent } = await import('../../src/services/workspace-read/content.js');
const { factsViewFor, inspectFor, listFactsFor, correctFor, settingsFor, updateSettingsFor } = await import('../../src/services/content/service.js');
const { sharedProfileKeyOf } = await import('../../src/services/place/shared-profile-key.js');
const { eraseOwner } = await import('../../src/services/owner/erasure.js');
const { flushContentRisk } = await import('../../src/services/content/risk-intake.js');
const { markText } = await import('../../src/services/content/internal/risk-core.js');
const { getRiskMarks } = await import('../../src/services/content-record/risk-store.js');
const { riskTextOf } = await import('../../src/services/content-risk/risk-text.js');
const { callerFromAuth } = await import('../../src/services/caller-context.js');
const { createCompany } = await import('../../src/services/company/company-service.js');
const { proposeSignatories } = await import('../../src/services/company-verification/signatories.js');
const { fileTarget, setLabel } = await import('../../src/services/classification/labels.js');
const { hideFromAiOnNode, HIDDEN_LABEL } = await import('./classification-fixtures.js');
const { makeRiskWorld, ghii, INJECTION, NODE, ORG, WS, ROOT, SYSTEM } = await import('../helpers/content-risk-world.js');
type World = import('../helpers/content-risk-world.js').RiskWorld;

const TEXT = '# Plan\n\n## One\nThe first part says what the group will build this year, and why it matters to them all.\n\n## Two\nThe second part lists the dates, the people and the money that the work takes from the group.';
const modelSays = (kind: string) => ({
  kind, topics: ['work'], sections: [1, 2, 3].map((n) => ({ n, heading: `H${n}`, claim: `Claim ${n}`, genre: 'F', trust: '?', certainty: 0.5, topic: 0, axes: {} })),
});
let w: World;
let key: string;

const aiFor = (name: string, ...more: string[]) => callerFromAuth({
  sub: `claude#${ghii(name)}`, owner: name, roles: ['agent'], scopes: ['memory:read', 'memory:read-as-owner', 'memory:write', 'organism:read', 'storage:read', 'ai:use', ...more],
}, NODE, w.storage);
const profileOf = (who: ReturnType<typeof aiFor>, k = key) => factsViewFor(w.deps, who, { kind: 'memory', key: k }, { withProfile: true });
const make = (who: ReturnType<typeof aiFor>, force = false) => inspectFor(w.deps, who, { source: { kind: 'memory', key }, stages: ['profile'], force });
const stored = async (k = sharedProfileKeyOf(ORG, WS, 'shared.notes', 'plan')) => (await w.storage.getMemory(SYSTEM, k))?.value as
  { madeBy: string; profile: { kind: string; corrected?: { by: string } }; readFrom: string } | undefined;

beforeEach(async () => {
  prompts.length = 0; answer = modelSays('plan'); during = async () => undefined;
  w = await makeRiskWorld({ decideEnabled: false });
  key = await w.publish('bob', 'plan', { title: 'Plan', markdown: TEXT });
});
afterEach(async () => { await flushContentRisk(); w.close(); });

describe('the fingerprint of a held document (F-b52be63584)', () => {
  const hold = async () => {
    await w.workspaceRisk({ on_shared_write: 'hold' });
    key = await w.publish('bob', 'plan', { title: 'Plan', markdown: `${TEXT}\n\n${INJECTION}` });
    const value = (await w.storage.getMemory(ghii('bob'), key))!.value;
    const subject = { kind: 'memory' as const, owner: ghii('bob'), key };
    await markText(w.deps, { subject, text: riskTextOf(value), point: 'shared-write', writer: ghii('bob') } as never);
    expect((await getRiskMarks(w.deps, subject))?.hold?.status).toBe('held');
  };

  it('is not given to another member\'s AI, and is not made or corrected by it', async () => {
    await hold();
    await make(w.decider('alice'));
    expect((await stored())?.profile.kind).toBe('plan');
    prompts.length = 0;
    const seen = await profileOf(aiFor('carol'));
    expect(JSON.stringify(seen)).not.toContain('Claim 1');
    expect(seen.facts.profile).toBeUndefined();
    expect((seen as { content_risk?: { held?: unknown } }).content_risk?.held).toBeTruthy();
    const made = await make(aiFor('carol'), true).catch((e: { code?: string }) => ({ refused: e.code }));
    expect(prompts).toEqual([]);
    expect(JSON.stringify(made)).not.toContain('Claim 1');
    await expect(correctFor(w.deps, aiFor('carol'), { source: { kind: 'memory', key }, profile: { sections: [{ n: 1, mark: '+' }] } })).rejects.toMatchObject({ code: 'CONTENT_HELD', status: 409 });
    const listed = await listFactsFor(w.deps, aiFor('carol'), { prefix: `${ROOT}.` }, loadWorkspaceContent);
    expect(JSON.stringify(listed)).not.toContain('Claim 1');
    expect((listed.items as Array<{ profile: unknown }>).map((i) => i.profile)).toEqual([null]);
  });

  it('use kept: the writer\'s own AI and the people get it', async () => {
    await hold();
    await make(w.decider('alice'));
    for (const who of [aiFor('bob'), w.decider('carol'), w.decider('alice')]) {
      expect((await profileOf(who)).profile_sections?.[0]?.claim).toBe('Claim 1');
    }
  });

  it('use kept: with no hold another member\'s AI makes it and reads it', async () => {
    expect((await make(aiFor('carol'))).ran).toEqual(['profile']);
    expect((await profileOf(aiFor('dave'))).profile_sections?.[0]?.claim).toBe('Claim 1');
  });
});

describe('two people and one fingerprint (F-b9768ed797)', () => {
  it('a slow run does not replace what another person made of the same words meanwhile', async () => {
    during = async () => { answer = modelSays('by dave'); await make(w.decider('dave')); answer = modelSays('by alice'); };
    const r = await make(w.decider('alice'));
    expect(await stored()).toMatchObject({ madeBy: ghii('dave'), profile: { kind: 'by dave' } });
    expect(r.ran).toEqual([]);
    expect(r.skipped.profile).toContain('Someone else made');
  });

  it('a run on words that changed meanwhile, and one on a document that was removed, store nothing', async () => {
    during = async () => { await w.publish('bob', 'plan', { title: 'Plan', markdown: `${TEXT}\n\nThree. A new part.` }, 2); };
    expect((await make(w.decider('alice'))).ran).toEqual([]);
    expect(await stored()).toBeUndefined();
    during = async () => {
      for (const n of [1, 2]) await w.storage.deleteMemory(ghii('bob'), `${ROOT}.shared.notes.plan.version.${n}`);
      await w.storage.deleteMemory(ghii('bob'), key);
    };
    await expect(make(w.decider('alice'))).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
    expect(await stored()).toBeUndefined();
  });

  it('use kept: a new version of the document gets a new fingerprint, and a correction stays on the same words', async () => {
    await make(w.decider('alice'));
    await correctFor(w.deps, w.decider('bob'), { source: { kind: 'memory', key }, profile: { sections: [{ n: 1, mark: '+' }] } });
    await make(w.decider('bob'), true);
    expect((await stored())?.profile.corrected?.by).toBe(ghii('bob'));
    const before = (await stored())!.readFrom;
    await w.publish('bob', 'plan', { title: 'Plan', markdown: `${TEXT}\n\nThree. A new part.` }, 2);
    expect((await make(w.decider('dave'))).ran).toEqual(['profile']);
    expect((await stored())!.readFrom).not.toBe(before);
  });
});

describe('a workspace\'s content settings', () => {
  const target = { organismId: ORG, ws: WS };
  it('F-dd7130aed4: a creator who left the organism changes nothing', async () => {
    await updateSettingsFor(w.deps, w.decider('alice'), { autoProfile: false }, target);
    await w.storage.deleteMembership('m-alice');
    await expect(updateSettingsFor(w.deps, w.decider('alice'), { autoProfile: true }, target)).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 });
    expect((await w.storage.getMemory(SYSTEM, `${ROOT}.meta.contentclass`))?.value).toMatchObject({ autoProfile: false });
  });

  it('use kept: the creator who is a member and an organism admin change them; another member does not', async () => {
    expect(await updateSettingsFor(w.deps, w.decider('alice'), { autoProfile: true }, target)).toMatchObject({ auto_profile: true });
    expect(await updateSettingsFor(w.deps, w.decider('dave'), { autoProfile: false }, target)).toMatchObject({ auto_profile: false });
    await expect(updateSettingsFor(w.deps, w.decider('bob'), { autoProfile: true }, target)).rejects.toMatchObject({ code: 'ACCESS_DENIED', status: 403 });
    expect(await settingsFor(w.deps, w.decider('bob'), target)).toMatchObject({ auto_profile: false });
  });
});

it('F-167fe0c0a3: an account erasure takes the name out of the shared fingerprints and the settings, and the place keeps them', async () => {
  await make(w.decider('dave'));
  await correctFor(w.deps, w.decider('bob'), { source: { kind: 'memory', key }, profile: { sections: [{ n: 1, mark: '+' }] } });
  await updateSettingsFor(w.deps, w.decider('alice'), { risk: { detect: 'rules+ai' } }, { organismId: ORG, ws: WS });
  await updateSettingsFor(w.deps, w.decider('dave'), { autoProfile: true }, { organismId: ORG, ws: WS });
  await eraseOwner(w.storage, NODE, 'alice', w.config);
  await eraseOwner(w.storage, NODE, 'bob', w.config);

  const settings = (await w.storage.getMemory(SYSTEM, `${ROOT}.meta.contentclass`))!.value as { by: string; autoProfile: boolean; risk: { detect: string; by: string; detectBy: string } };
  expect(JSON.stringify(settings)).not.toContain(ghii('alice'));
  // The one who chose rules+ai is a pseudonym now, never the person who changed the record after them.
  expect(settings).toMatchObject({ by: ghii('dave'), autoProfile: true, risk: { detect: 'rules+ai' } });
  expect(settings.risk.detectBy).toBeTruthy();
  expect(settings.risk.detectBy).not.toBe(ghii('dave'));
  const print = (await stored())!;
  expect(print.madeBy).toBe(ghii('dave'));
  expect(print.profile.corrected?.by).toBeTruthy();
  expect(JSON.stringify(print)).not.toContain(ghii('bob'));
});

it('u007: two documents whose namespace or id holds the separator have a fingerprint each; every other key is as before', () => {
  expect(sharedProfileKeyOf(ORG, WS, 'shared.a~b', 'c')).not.toBe(sharedProfileKeyOf(ORG, WS, 'shared.a', 'b~c'));
  expect(sharedProfileKeyOf(ORG, WS, 'shared.a', 'b~c')).not.toBe(sharedProfileKeyOf(ORG, WS, 'shared.a', 'b%7Ec'));
  expect(sharedProfileKeyOf(ORG, WS, 'shared.notes', 'doc-1')).toBe(`${ROOT}.meta.fingerprint.shared.notes~doc-1`);
});

describe('a register extract that is shared into a workspace (u004)', () => {
  const read = async (labelled: boolean) => {
    w.close();
    w = await makeRiskWorld({ decideEnabled: false, classificationMode: 'all' });
    await hideFromAiOnNode(w.storage, NODE);
    await w.storage.createStorageFile({
      key: 'extract.pdf', ownerGaii: ghii('alice'), visibility: 'workspace', workspaceRef: `${ORG}/${WS}`, mimeType: 'application/pdf',
      size: 8, tags: [], data: Buffer.from('%PDF-1.4'), createdAt: new Date().toISOString(),
    } as never);
    if (labelled) {
      await setLabel(w.deps, { principal: ghii('dave'), ownerGhii: ghii('dave'), ownerName: 'dave', kind: 'human', roles: ['owner'] } as never,
        fileTarget(ghii('alice'), 'extract.pdf', `${ORG}/${WS}`), { label: HIDDEN_LABEL, justification: 'not for a model' });
    }
    answer = { signatories: [{ name: 'Carol Cole', role: 'chair', rule: 'alone' }] };
    prompts.length = 0;
    const co = await createCompany(w.storage, ghii('alice'), { name: 'Alice Salon' } as never);
    return proposeSignatories(w.deps as never, w.decider('alice'), co.id, { storage_key: 'extract.pdf' });
  };

  it('is not sent to a model when the organism\'s label keeps it from AI', async () => {
    const out = await read(true);
    expect(prompts).toEqual([]);
    expect(out.signatories.proposal?.entries).toEqual([]);
    expect(out.signatories.proposal?.note).toContain('No model may read this file');
  });

  it('use kept: with no such label the model reads it', async () => {
    expect((await read(false)).signatories.proposal?.entries).toEqual([{ name: 'Carol Cole', role: 'chair', rule: 'alone' }]);
  });
});
