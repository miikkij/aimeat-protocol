/**
 * @file test/unit/compliance-processor-agreement.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The gap "a processor without an agreement" (services/compliance/scope-gaps.ts) and the end of
 *   the agreement with that processor: it comes back when the agreement ended or expired and no newer one
 *   is in force, whether the node keeps the agreement itself or only its date (security review, item 52.4).
 * @usage cd aimeat && pnpm exec vitest run test/unit/compliance-processor-agreement.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review, item 52.4).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { nodeOnlyGaps } from '../../src/services/compliance/scope-gaps.js';
import { writeDoc } from '../../src/services/compliance-record/docs.js';
import { readDocOp } from '../../src/services/compliance/docs-ops.js';
import { A, DAY, startAgreementsNode, type AgreementsNode } from './agreements-fixture.js';

let n: AgreementsNode;
beforeAll(async () => { n = await startAgreementsNode('processor-agreement'); }, 120_000);
afterAll(async () => { await n.stop(); });

const iso = (days: number) => new Date(Date.now() + days * DAY).toISOString();
const PROCESSOR = { id: 'print-house', name: 'Bob Print Oy', service: 'other', country: 'FI' };

async function processor(over: Record<string, unknown> = {}): Promise<void> {
  await writeDoc(n.storage, n.nodeId, 'processors', { kind: 'node' }, { items: [{ ...PROCESSOR, ...over }] } as never, n.opGhii);
}
const gap = async () => (await nodeOnlyGaps(n.deps)).find(g => g.kind === 'processor-without-dpa' && g.evidence?.processor === PROCESSOR.id);

/** An agreement in which this node is the controller and the processor is the other party, in force. */
const withProcessor = (over: Record<string, unknown> = {}) => n.inForce({ ourRole: 'controller', counterparty: n.counterparty({ name: 'Bob Print Oy' }), ...over });
const end = async (id: string) => { expect((await n.op('POST', `${A}/${id}/end`, { choice: 'delete' })).status).toBe(200); };

// Each test has its own agreements: the ones of the test before it are taken away.
beforeEach(async () => {
  for (const a of (await n.op('GET', A)).body.data.items as Array<{ id: string }>) await n.storage.deleteMemory(`system@${n.nodeId}`, `compliance.agreement.${a.id}`);
});

describe('an agreement the node keeps with a processor', () => {
  it('covers the processor while it is in force, and the gap comes back when it ends', async () => {
    const id = await withProcessor();
    await processor({ agreement: { agreementId: id, status: 'signed' }, dpaSignedAt: iso(0) });
    expect(await gap()).toBeUndefined();
    await end(id);
    const back = await gap();
    expect(back?.evidence).toMatchObject({ processor: PROCESSOR.id, agreement: id });
    expect(back?.detail).toContain('ended');
  });

  it('is found by the name of the processor when the entry names no agreement', async () => {
    const id = await withProcessor();
    await processor({ dpaSignedAt: iso(0) });
    expect(await gap()).toBeUndefined();
    await end(id);
    expect((await gap())?.evidence).toMatchObject({ agreement: id });
  });

  it('stays covered when a newer agreement is in force, or a newer contract was signed elsewhere', async () => {
    const id = await withProcessor();
    await processor({ agreement: { agreementId: id, status: 'signed' }, dpaSignedAt: iso(0) });
    await end(id);
    expect(await gap()).toBeDefined();
    await withProcessor();
    expect(await gap()).toBeUndefined();

    const older = await withProcessor();
    for (const a of (await n.op('GET', A)).body.data.items as Array<{ id: string; status: string }>) if (a.status === 'signed') await end(a.id);
    await n.rewrite(older, a => ({ ...a, endedAt: iso(-30) }));
    await n.rewrite(id, a => ({ ...a, endedAt: iso(-40) }));
    for (const a of (await n.op('GET', A)).body.data.items as Array<{ id: string }>) await n.rewrite(a.id, x => ({ ...x, endedAt: iso(-30) }));
    await processor({ dpaSignedAt: iso(-10) });
    expect(await gap()).toBeUndefined();
  });

  it('leaves an agreement that never came into force, and one with somebody else, out of it', async () => {
    const draft = await n.make({ ourRole: 'controller', counterparty: n.counterparty({ name: 'Bob Print Oy' }) });
    await end(draft);
    const other = await n.inForce({ ourRole: 'controller', counterparty: n.counterparty({ name: 'Carol Mail Oy', contactEmail: 'carol@example.test' }) });
    await end(other);
    await processor({ dpaSignedAt: iso(-100) });
    expect(await gap()).toBeUndefined();
  });

  it('answers the state the agreement has now in the list of processors, not the one written beside it', async () => {
    const id = await withProcessor();
    await processor({ agreement: { agreementId: id, status: 'signed' }, dpaSignedAt: iso(0) });
    await end(id);
    const op = { sub: n.opGhii, owner: n.opGhii.split('@')[0]!, roles: ['owner', 'operator'], scopes: [] };
    const { items } = await readDocOp(n.deps, op, 'processors', { scope: 'node' }) as { items: Array<{ id: string; agreement?: { status: string } }> };
    expect(items.find(p => p.id === PROCESSOR.id)?.agreement?.status).toBe('ended');
  });
});

describe('an agreement kept somewhere else, as the entry states it', () => {
  it('ended or expired brings the gap back, and a contract signed after it does not', async () => {
    const at = { agreementId: 'their-own-7', signedAt: iso(-400) };
    for (const status of ['ended', 'expired']) {
      await processor({ agreement: { ...at, status }, dpaSignedAt: iso(-400) });
      expect((await gap())?.detail).toContain(status === 'ended' ? 'ended' : 'expired');
      await processor({ agreement: { ...at, status }, dpaSignedAt: iso(-3) });
      expect(await gap()).toBeUndefined();
    }
  });

  it('is as before for a processor with a date alone, with nothing, and with a draft beside a date', async () => {
    await processor({ dpaSignedAt: iso(-900) });
    expect(await gap()).toBeUndefined();
    await processor();
    expect((await gap())?.detail).toContain('No data processing agreement is recorded');
    await processor({ agreement: { agreementId: 'their-own-7', status: 'draft' }, dpaSignedAt: iso(-900) });
    expect(await gap()).toBeUndefined();
    await processor({ agreement: { agreementId: 'their-own-7', status: 'sent' } });
    expect(await gap()).toBeDefined();
  });
});
