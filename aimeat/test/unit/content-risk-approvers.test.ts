/**
 * @file test/unit/content-risk-approvers.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The people who decide a workspace's held items (security review portion 41): a workspace
 *   creator who was removed from the organism decides nothing and is told nothing, and a new hold on
 *   words that a read had marked first is told once. In a file of its own because each process counts
 *   the notices a person gets in an hour. On a real SQLite storage (test/helpers/content-risk-world.ts).
 * @usage cd aimeat && pnpm exec vitest run test/unit/content-risk-approvers.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 41).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { commentRiskItems, riskForRead } from '../../src/services/content/risk-read.js';
import { approversOf, isApprover, markText } from '../../src/services/content/internal/risk-core.js';
import { flushContentRisk } from '../../src/services/content/risk-intake.js';
import { acceptRiskFor, releaseHeldFor, unacceptRiskFor } from '../../src/services/content/internal/risk-hold.js';
import { getRiskMarks, type RiskSubject } from '../../src/services/content-record/risk-store.js';
import { INJECTION, ORG, WS, aiOf, ghii, makeRiskWorld, type RiskWorld } from '../helpers/content-risk-world.js';

let w: RiskWorld;
beforeEach(async () => {
  w = await makeRiskWorld();
  await w.workspaceRisk({ on_shared_write: 'hold' });
});
afterEach(async () => { await flushContentRisk(); w.close(); });

const HOME = { kind: 'workspace' as const, org: ORG, ws: WS };
const PREFIX = `organism.${ORG}.w.${WS}.meta.comments.notes~n1.`;
const subjectOf = (id: string): RiskSubject => ({ kind: 'comment', org: ORG, ws: WS, key: `${PREFIX}${id}` });
const refOf = (id: string): string => `w:${ORG}:${WS}:comment:${PREFIX}${id}`;
const write = (id: string) => markText(w.deps, { subject: subjectOf(id), text: INJECTION, point: 'shared-write', writer: ghii('bob') });
const codeOf = async (p: Promise<unknown>): Promise<string> => { try { await p; return 'OK'; } catch (e) { return String((e as { code?: unknown }).code ?? e); } };

describe('a workspace creator who was removed from the organism', () => {
  it('decides nothing there any more, and hears of no new hold', async () => {
    await write('c1');
    await w.storage.deleteMembership('m-alice');
    expect(await isApprover(w.deps, HOME, ghii('alice'))).toBe(false);
    expect(await approversOf(w.deps, HOME)).toEqual([ghii('dave')]);
    for (const act of [releaseHeldFor, acceptRiskFor, unacceptRiskFor]) expect(await codeOf(act(w.deps, w.decider('alice'), refOf('c1')))).toBe('NOT_FOUND');
    expect((await getRiskMarks(w.deps, subjectOf('c1')))?.hold?.status).toBe('held');
    const before = (await w.notices('alice', 'content_risk_held')).length;
    await write('c2');
    expect(await w.notices('alice', 'content_risk_held')).toHaveLength(before);
    expect(await w.notices('dave', 'content_risk_held')).toHaveLength(2);
    const read = await riskForRead(w.deps, aiOf('alice'), commentRiskItems(ORG, WS, PREFIX, [{ id: 'c1', author: ghii('bob'), body: INJECTION }]));
    expect(read.items[0]?.held).toBeTruthy();
  });

  it('decides while a member, without being an organism admin', async () => {
    await write('c1');
    expect(await approversOf(w.deps, HOME)).toEqual(expect.arrayContaining([ghii('alice'), ghii('dave')]));
    expect(await codeOf(releaseHeldFor(w.deps, w.decider('alice'), refOf('c1')))).toBe('OK');
    expect((await getRiskMarks(w.deps, subjectOf('c1')))?.hold?.status).toBe('released');
  });
});

describe('the notice of a new hold', () => {
  it('goes out when a read had marked the same words first, and once', async () => {
    await markText(w.deps, { subject: subjectOf('c1'), text: INJECTION, point: 'read' });
    expect(await w.notices('dave', 'content_risk_held')).toHaveLength(0);
    await write('c1');
    expect(await w.notices('dave', 'content_risk_held')).toHaveLength(1);
    await write('c1');
    expect(await w.notices('dave', 'content_risk_held')).toHaveLength(1);
  });
});
