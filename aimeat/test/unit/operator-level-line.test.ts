/**
 * @file test/unit/operator-level-line.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An operator who changes a person's verification level by hand leaves a line the person reads:
 *   the time, the level before and after, and that the operator did it (Jouni, 2026-12-24, item 20). The line
 *   is in the person's own verification history (GET /v1/kyc/me, the account export) and on their account
 *   feed. It gives no reason and names no customer due diligence, because an operator's act must not tell a
 *   person of a suspicion (AMLR art. 73). The router and the storage are the real ones.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/operator-level-line.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startAdminNode, type AdminNode } from './admin-node-harness.js';
import { adminFeaturesRouter } from '../../src/routes/admin/features.js';
import { kycMine } from '../../src/services/kyc/overview.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { latestStrongVerification, recordVerification } from '../../src/services/account/verification-history.js';
import { memoryPages } from '../../src/services/owner-export/account-sections.js';
import { serviceNamespaceOf } from '../../src/utils/service-namespace.js';

let node: AdminNode;
let alice: string;
const mine = async (name = 'alice') => (await kycMine(node, callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, node.nodeId, node.storage))).verifications;
const setLevel = (verificationLevel: number, who = alice) => node.call('PUT', `/v1/admin/ghii/${encodeURIComponent(who)}`, node.opToken, { verificationLevel });

beforeEach(async () => {
  node = await startAdminNode('levelline', (config, storage) => [adminFeaturesRouter(config, storage, {} as never)]);
  alice = `alice@${node.nodeId}`;
});
afterEach(async () => { await node.stop(); });

describe('the operator changes a person\'s verification level by hand', () => {
  it('the person reads the time, the level before and after, and that the operator did it', async () => {
    const from = Date.now() - 1000;
    expect((await setLevel(2)).status).toBe(200);
    expect((await setLevel(1)).status).toBe(200);
    const lines = await mine();
    expect(lines.map(l => [l.previousLevel, l.level, l.method])).toEqual([[0, 2, 'operator'], [2, 1, 'operator']]);
    for (const l of lines) expect(Date.parse(l.at)).toBeGreaterThan(from);
    expect(lines[0]!.by).toBe(node.opGhii);
    // Nobody else's history got a line, the operator's own included.
    expect(await mine('bob')).toEqual([]);
    expect(await mine('opal')).toEqual([]);
  });

  it('the account feed names both levels too, and so does the account export', async () => {
    await setLevel(2);
    const [event] = await node.actedOn('alice', 'identity');
    expect(event!.data).toMatchObject({ action: 'verification-level', previous: '0', level: '2' });
    const exported: unknown[] = [];
    const reader = { show: async (records: unknown[]) => records } as never;
    for await (const r of memoryPages(node.storage, reader, serviceNamespaceOf(alice), () => {})) exported.push(r);
    expect(JSON.stringify(exported)).toContain('"previousLevel":0');
  });

  it('clearing the e-mail sets the level to 0, which is a line too, and it ends no strong verification', async () => {
    await setLevel(1);
    await recordVerification(node.storage, alice, { level: 3, method: 'ftn', issuer: 'https://bank.example' });
    await node.storage.updateGHII(alice, { verificationLevel: 3 });
    expect((await node.call('DELETE', `/v1/admin/ghii/${encodeURIComponent(alice)}/email`, node.opToken)).status).toBe(200);
    const last = (await mine()).at(-1);
    expect(last).toMatchObject({ previousLevel: 3, level: 0, method: 'operator', cause: 'email-cleared' });
    // As before this change: the e-mail's removal says nothing against the bank identification.
    expect(await latestStrongVerification(node.storage, alice)).toMatchObject({ method: 'ftn' });
    // A second clear changes no level, so it writes no line.
    await node.call('DELETE', `/v1/admin/ghii/${encodeURIComponent(alice)}/email`, node.opToken);
    expect((await mine()).filter(l => l.cause === 'email-cleared')).toHaveLength(1);
  });

  it('the line holds only the levels, the time and who did it: no reason, and no word of a check or a suspicion', async () => {
    await setLevel(1);
    const [line] = await mine();
    expect(Object.keys(line!).sort()).toEqual(['at', 'by', 'eidasLevel', 'level', 'method', 'previousLevel']);
    const [event] = await node.actedOn('alice', 'identity');
    expect(Object.keys(event!.data).sort()).toEqual(['action', 'area', 'level', 'operator', 'previous']);
    expect(JSON.stringify([line, event])).not.toMatch(/suspic|kyc|sanction|laundering/i);
  });

  it('use kept: lowering an account ends its strong verification, and an unknown account or level is refused with no line', async () => {
    await recordVerification(node.storage, alice, { level: 3, method: 'ftn', issuer: 'https://bank.example' });
    await setLevel(0);
    expect(await latestStrongVerification(node.storage, alice)).toBeNull();
    expect((await setLevel(3)).status).toBe(400);
    expect((await setLevel(1, `nobody@${node.nodeId}`)).status).toBe(404);
    expect(await mine()).toHaveLength(2);
  });
});
