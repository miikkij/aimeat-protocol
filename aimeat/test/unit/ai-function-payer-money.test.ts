/**
 * @file test/unit/ai-function-payer-money.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A function that runs on its owner's AI, called by another account when the owner's AI budget
 *   is used up: the caller learns that it did not run, and neither the amount nor when it is full again
 *   (services/ai-functions/run.ts, run-error.ts payersMoneyError). The owner's own call says both.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-function-payer-money.test.ts
 * @version-history
 *   2026-12-29 — Initial (security reading of the AI money notices).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { AiUnitNode } from '../helpers/ai-unit-node.js';
import { goneNode } from '../helpers/account-gone.js';
import { principalCaller } from '../../src/services/caller-facts.js';
import { checkDefinition, type AiFunctionRecord } from '../../src/services/ai-functions-record/definition.js';
import { functionRecords, rowFor, upsertRow } from '../../src/services/ai-functions-record/store.js';
import { runAiFunction } from '../../src/services/ai-functions/run.js';

let node: AiUnitNode;
beforeEach(async () => { node = await goneNode('aimeat-payer-money', {}); });
afterEach(() => node.close());

async function plant(): Promise<AiFunctionRecord> {
    const r = checkDefinition({
        title: 'T', summary: 'S', name: 'shout', version: '1.0.0', prompt: 'Say it louder.', openness: 'open',
        input: { type: 'object', properties: { text: { type: 'string' } } }, output: { type: 'object', properties: { upper: { type: 'string' } }, required: ['upper'] },
        payers: { allowed: ['owner'], default: 'owner' },
    });
    if (!r.ok) throw new Error(r.message);
    const at = new Date().toISOString();
    const rec: AiFunctionRecord = {
        spec: 'aimeat.ai-function/v1', name: 'shout', ownerGhii: node.owner, current: '1.0.0', createdAt: at, updatedAt: at,
        versions: [{ version: '1.0.0', def: r.value, publishedAt: at, publishedBy: node.owner }],
    };
    await functionRecords(node.storage).put(node.owner, 'shout', rec);
    await upsertRow(node.storage, rowFor('alice', node.owner, r.value, { visibility: 'public', status: 'active', now: at }));
    return rec;
}
const as = (who: string) => ({ session: { principal: who, ownerGhii: who, payer: principalCaller(who).payer, visitor: false, anonymous: false }, ai: { caller: 'owner' as const }, aiAllowed: true });
const refusal = async (who: string, rec: AiFunctionRecord) => {
    try { await runAiFunction(node, as(who), rec, { text: 'hei' }); } catch (err) { return err as { code: string; message: string; details?: Record<string, unknown> }; }
    throw new Error('it ran');
};

describe('a function whose payer has no AI budget left', () => {
    it('tells another account that it did not run, without the amount, and tells the payer all of it', async () => {
        const rec = await plant();
        await node.record('openrouter.settings', { daily_budget_usd: 0 });
        await node.storage.createOwner({ name: 'bob', displayName: 'bob', publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() } as never);
        const [mine, theirs] = [await refusal(node.owner, rec), await refusal(`bob@${node.config.nodeId}`, rec)];
        expect(mine.code).toBe('QUOTA_EXHAUSTED');
        expect(mine.message).toMatch(/\$|USD/);
        expect(theirs.code).toBe('QUOTA_EXHAUSTED');
        expect(theirs.message).not.toMatch(/\$|USD|\d\.\d/);
        expect(theirs.details ?? {}).toEqual({});
    });
});
