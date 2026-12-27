/**
 * @file test/unit/agreements-changed-party.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a changed party or contact address of the data processing agreements does (security review, items 52.2, 52.4, 52.5).
 * @usage cd aimeat && pnpm exec vitest run test/unit/agreements-changed-party.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { nodeOnlyGaps } from '../../src/services/compliance/scope-gaps.js';
import { writeDoc } from '../../src/services/compliance-record/docs.js';
import { A, startAgreementsNode, type AgreementsNode } from './agreements-fixture.js';

let n: AgreementsNode;
beforeAll(async () => { n = await startAgreementsNode('agreements-changed-party'); }, 120_000);
afterAll(async () => { await n.stop(); });

describe('the gap "a processor without an agreement" while a new version is a draft for another company', () => {
  it('stays open for the company the draft names, and closed for the company the version in force is with', async () => {
    const id = await n.inForce({ ourRole: 'controller', counterparty: n.counterparty({ name: 'Bob Print Oy' }) });
    await writeDoc(n.storage, n.nodeId, 'processors', { kind: 'node' }, { items: [
      { id: 'bob-print', name: 'Bob Print Oy', service: 'other', country: 'FI' },
      { id: 'carol-print', name: 'Carol Print Oy', service: 'other', country: 'FI' },
    ] } as never, n.opGhii);
    const open = async () => (await nodeOnlyGaps(n.deps)).filter(g => g.kind === 'processor-without-dpa').map(g => g.evidence?.processor)
      .filter(p => p === 'bob-print' || p === 'carol-print');
    expect(await open()).toEqual(['carol-print']);
    expect((await n.op('POST', `${A}/${id}/versions`)).status).toBe(200);
    expect((await n.op('PATCH', `${A}/${id}`, { counterparty: { name: 'Carol Print Oy', contactEmail: 'carol@example.test' } })).status).toBe(200);
    expect(await open()).toEqual(['carol-print']);
  });
});

describe('a draft beside an agreement in force', () => {
  it('is not told to the counterparty by the refusal of a signed copy', async () => {
    const id = await n.inForce();
    await n.storage.createStorageFile({ ownerGaii: `alice@${n.nodeId}`, key: 'c.png', data: Buffer.from('scan'), size: 4, mimeType: 'image/png', visibility: 'private', tags: [], createdAt: new Date().toISOString() } as never);
    const send = async () => (await n.alice('POST', `${A}/${id}/signed-copy`, { storage_key: 'c.png', kind: 'scan' })).body.error;
    const before = await send();
    expect((await n.op('POST', `${A}/${id}/versions`)).status).toBe(200);
    expect(await send()).toEqual(before);
  });
});

describe('the contact e-mail corrected twice while a draft renames the company', () => {
  it('is the address of the version in force too', async () => {
    const id = await n.inForce();
    expect((await n.op('POST', `${A}/${id}/versions`)).status).toBe(200);
    const party = { ...n.counterparty({ name: 'Alice Group Oy' }) };
    expect((await n.op('PATCH', `${A}/${id}`, { counterparty: party })).status).toBe(200);
    for (const contactEmail of ['b@example.test', 'c@example.test']) {
      expect((await n.op('PATCH', `${A}/${id}`, { counterparty: { name: 'Alice Group Oy', contactEmail } })).status).toBe(200);
    }
    n.mails.length = 0;
    await n.op('POST', `${A}/breach-notice`, { agreements: [id], title: 'Log open', discovered_at: new Date().toISOString(), summary: 'One.' });
    expect(n.mails.map(m => m.to).filter(t => /^[abc]\w*@example\.test$/.test(t))).toEqual(['c@example.test']);
  });
});
