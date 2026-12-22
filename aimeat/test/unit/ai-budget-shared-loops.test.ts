/**
 * @file test/unit/ai-budget-shared-loops.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The work that takes owners or messages in turn inside one loop: a living document's
 *   pulse, the fixing agent and a mail batch. Their model calls neither wait for the owner's calls in
 *   flight, which would stop the loop for everyone after them, nor are refused for those calls: they
 *   are planned on what is really spent today (services/ai/budget-hold.ts, `besideRunning`). A budget
 *   that is really spent refuses them as before. The monthly answer test is in ai-budget-wait-ends.test.ts.
 *
 *   The provider is a function of the test and the store is real SQLite. Only the mailbox is replaced.
 * @structure the harness (whileHeld) · a pulse · the fixing agent · a mail batch
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-budget-shared-loops.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-22 — A mail batch beside a call that does not wait itself (round 6).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, round 5).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
    const { providerNet } = await import('../helpers/ai-unit-node.js');
    return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});
vi.mock('../../src/services/connections/access.js', async (importOriginal) => ({ ...await importOriginal<object>(), requireOwnConnection: async () => ({ id: 'box' }) }));
vi.mock('../../src/services/connections/read.js', async (importOriginal) => ({
    ...await importOriginal<object>(),
    readResource: async (_deps: unknown, _id: string, _resource: string, params: { id?: string }) =>
        ({ ok: true, data: { id: params.id, snippet: 'Your invoice is attached.', payload: { headers: [{ name: 'Subject', value: 'Invoice' }, { name: 'From', value: 'shop@example.test' }] } } }),
}));

import { jsonAnswer, providerNet, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { goneNode, says } from '../helpers/account-gone.js';
import { pause, sentWith } from '../helpers/budget-busy.js';
import { holdBudget } from '../../src/services/ai/budget-hold.js';
import { completeForOwner } from '../../src/services/ai/completion.js';
import { pulseInstanceServer } from '../../src/services/living/pulse.js';
import { runBehaviourFix } from '../../src/services/visibility/behaviour-fixer.js';
import { runBatch, type RunState } from '../../src/services/refinery/pipeline.js';
import { BEHAVIOUR_SETTINGS_KEY, behaviourAppKey, emptyBehaviourDay } from '../../src/models/behaviour-schemas.js';
import { dayOf } from '../../src/models/signal-schemas.js';

const CAP = 5;
let node: AiUnitNode;
let n = 0;
beforeEach(async () => {
    node = await goneNode(`aimeat-loops-${n++}`, {
        aiVisibilityEnabled: true, behaviourEnabled: true,
        decideEnabled: true, decideInstanceKey: 'ts-node', decideProviderId: 'typesafe', decideProviderKind: 'hosted', decidePricePerMtok: 1,
    } as never);
    await node.record('openrouter.settings', { daily_budget_usd: CAP });
});
afterEach(() => node.close());

/** Run `work` while alice's calls in flight hold her whole budget. Its answer, or 'still waiting'. */
async function whileHeld<T>(work: () => Promise<T>): Promise<T | 'still waiting'> {
    const held = holdBudget({ account: node.owner, spentUsd: 0, capUsd: CAP, holdUsd: CAP });
    try {
        // The hold is a real one: a person's own call is refused beside it.
        await expect(completeForOwner(node.storage, node.config, node.owner, { prompt: 'Hei', caller: 'owner' } as never)).rejects.toMatchObject({ code: 'QUOTA_EXHAUSTED' });
        return await Promise.race([work(), pause(4000).then(() => 'still waiting' as const)]);
    } finally { held.release(); }
}

describe('a pulse of a living document', () => {
    const loc = { orgId: 'org1', wsId: 'ws1', docId: 'doc1' };
    const root = 'organism.org1.w.ws1';
    const pulse = async () => {
        const cfg = { type: 'living-config', title: 'Plans of alice', charter: { scope: 'x', stop: [], stop_when: 'it is good' }, template: [{ slot: 's1', section: 'One' }], status: {} };
        await node.record(`${root}.living.doc1.latest`, cfg);
        await node.record(`${root}.living-src.doc1__a.latest`, { id: 'a', slot: 's1', text: 'a fact', active: true });
        return pulseInstanceServer(node.storage, node.config, node.owner, loc, cfg);
    };

    it('KEPT: the section is written and its stop condition is judged while other calls run', async () => {
        providerNet.answer = (c) => says(JSON.stringify(c.body).includes('Stop condition') ? 'YES' : 'One is written.');
        expect(await whileHeld(pulse)).toMatchObject({ derived: 1, retired: true });
    });

    it('DENIAL: a budget that is really spent writes no section and sends nothing', async () => {
        providerNet.answer = () => says('Hei');
        // One call of 0.1 USD is more than the day's budget.
        await completeForOwner(node.storage, node.config, node.owner, { prompt: 'Hei', caller: 'owner' } as never);
        await node.record('openrouter.settings', { daily_budget_usd: 0.05 });
        const before = providerNet.sent.length;
        expect(await pulse()).toMatchObject({ derived: 0 });
        expect(providerNet.sent.length).toBe(before);
    });
});

describe('the fixing agent', () => {
    it('KEPT: it asks the model while other calls run', async () => {
        providerNet.answer = () => says('No file here.');
        const html = '<!doctype html><html><body><button id="buyNow" class="primary big">Buy</button></body></html>';
        node.storage.getApp = (async (_o: string, f: string) => (f === 'shop.html' ? { mimeType: 'text/html', data: Buffer.from(html), manifest: {} } : null)) as never;
        await node.record(BEHAVIOUR_SETTINGS_KEY, { offApps: [], fixer: true, updatedAt: '' });
        await node.record(behaviourAppKey('shop.html'), {
            type: 'aimeat.behaviour.app', app: 'shop.html', updatedAt: '',
            days: { [dayOf(new Date().toISOString())]: { ...emptyBehaviourDay(), views: 30, dead: { 'phone|button#buynow.primary': 14 }, rage: {} } },
        });
        const run = await whileHeld(() => runBehaviourFix(node.storage, node.config, node.owner, 'shop.html', 'weekly'));
        expect(run).toMatchObject({ note: expect.stringMatching(/did not answer with a complete HTML file/) });
    });
});

describe('a mail batch', () => {
    /** Two messages, read by the model. The workspace of the rows does not exist here, so the batch may end refused: what counts is what was asked. */
    async function batch(): Promise<() => Promise<unknown>> {
        providerNet.answer = (c) => {
            const questions = c.body.questions as Record<string, { type: string; criteria?: unknown }> | undefined;
            if (!questions) return says('{"total":"10"}');
            const answers = Object.fromEntries(Object.entries(questions).map(([id, q]) => {
                const options = Array.isArray(q.criteria) ? q.criteria.map(String) : Object.keys((q.criteria ?? {}) as object);
                return [id, q.type === 'noul' ? { type: 'noul', noul: 0.9 } : { type: 'choice', choice: options[0], confidence: 0.95, probabilities: { [options[0]!]: 0.95 } }];
            }));
            return jsonAnswer({ model: 'jev', answers, usage: { input_tokens: 10, output_tokens: 1 }, request_id: 'r1' });
        };
        await node.record('mail.config', { connectionId: 'box', provider: 'gmail', since: '2026-12-01', organismId: 'org-1', workspaceId: 'ws-1', classes: ['invoice'] });
        const run = {
            id: 'run-1', prefix: 'mail', status: 'running', startedAt: new Date().toISOString(), n: 0, i: 0, step: '', subject: '',
            counts: { seen: 0, clear: 0, unclear: 0, bad: 0, skip: 0, skipped_seen: 0 }, rows: [], by: node.owner,
        } as RunState;
        const caller = { ownerGhii: node.owner, owner: 'alice', principal: node.owner, roles: ['owner'], scopes: [], isOwner: true };
        return () => runBatch(node, caller, 'mail', { run, messageIds: ['m1', 'm2'] }).catch((e: unknown) => e);
    }

    it('KEPT: the fields of every message are read while other calls run', async () => {
        await whileHeld(await batch());
        expect(sentWith('"messages"')).toBe(2);
    });

    it('KEPT: also when a call that does not wait, a workflow check for one, holds the budget for a moment', async () => {
        const work = await batch();
        const check = holdBudget({ account: node.owner, spentUsd: 0, capUsd: CAP, holdUsd: CAP, beside: true });
        setTimeout(() => check.release(), 2000);
        await work();
        expect(sentWith('"messages"')).toBe(2);
    }, 40_000);
});
