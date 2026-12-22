/**
 * @file test/unit/ai-callers-account-gone.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Work that calls a model more than once, or goes on after a call that failed, stops when
 *   its account is erased meanwhile (security review portion 31, src/services/ai/account-watch.ts
 *   mustBeThere). The call itself stored nothing under the freed name, and its callers did: they took
 *   ACCOUNT_GONE for an ordinary failure and wrote that failure, or sent the next call of their loop
 *   for a name with no account, which paid from a new starter allowance under that name.
 *
 *   Each kind of work is erased at two moments, during a call and between two calls, and is run once
 *   with the account in place (KEPT). The other callers are in ai-callers-account-gone-2.test.ts.
 * @structure the watch · one call · a living document · the answer test · the fixing agent · a schedule ·
 *   the classifier
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-callers-account-gone.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial, with the fix.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
    const { providerNet } = await import('../helpers/ai-unit-node.js');
    return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});
import { jsonAnswer, providerNet, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { erasedAfterCall, erasedDuringCall, goneNode, leftOf, says } from '../helpers/account-gone.js';
import { ACCOUNT_GONE, watchAccount } from '../../src/services/ai/account-watch.js';
import { completeForOwner } from '../../src/services/ai/completion.js';
import { nodeKeyStanding } from '../../src/services/ai/allowance.js';
import { pulseInstanceServer } from '../../src/services/living/pulse.js';
import { runBehaviourFix, listBehaviourRuns } from '../../src/services/visibility/behaviour-fixer.js';
import { runAnswerTest } from '../../src/services/visibility/answer-test.js';
import { createCompany } from '../../src/services/company/company-service.js';
import { buildFactsValue, publicFactsKey } from '../../src/services/company-public/facts.js';
import { BEHAVIOUR_SETTINGS_KEY, behaviourAppKey, emptyBehaviourDay } from '../../src/models/behaviour-schemas.js';
import { dayOf } from '../../src/models/signal-schemas.js';
import { VISIBILITY_SETTINGS_KEY } from '../../src/models/visibility-schemas.js';
import { Scheduler } from '../../src/services/scheduler.js';
import { runAiJob } from '../../src/services/schedule/ai-job.js';
import { classifyText, drainQueue, enqueue, readQueue } from '../../src/services/classification-run/classifier.js';
import { scanContent } from '../../src/services/classification-run/scan.js';
import { defaultPolicy } from '../../src/services/classification/defaults.js';
import { memoryTarget } from '../../src/services/classification/labels.js';

let node: AiUnitNode;
let n = 0;
beforeEach(async () => {
    node = await goneNode(`aimeat-callers-${n++}`, {
        aiVisibilityEnabled: true, answerTestEnabled: true, behaviourEnabled: true, companyPublicEnabled: true, classificationMode: 'all',
    } as never);
});
afterEach(() => node.close());
/** The provider refuses, as when it is down. */
const down = () => jsonAnswer({ error: { message: 'The provider is down.' } }, 500);
const newAlice = () => node.storage.createOwner({ name: 'alice', displayName: 'Another Alice', publicKey: 'pk2', roles: ['owner'], createdAt: new Date(Date.now() + 1000).toISOString() } as never);

describe('the watch', () => {
    it('stops work for an account that was erased, or that somebody else registered since', async () => {
        const watch = watchAccount(node.storage, node.owner);
        await expect(watch.mustBeThere()).resolves.toBeUndefined();
        const second = watchAccount(node.storage, `scout#${node.owner}`);
        await second.mustBeThere();
        await node.storage.deleteOwner('alice');
        await expect(watch.mustBeThere()).rejects.toMatchObject({ code: ACCOUNT_GONE, status: 410 });
        await newAlice();
        await expect(second.mustBeThere()).rejects.toMatchObject({ code: ACCOUNT_GONE });
    });

    it.each(['carol@other-node-001', 'carol@mynode', 'system@NODE', 'dave@NODE'])('KEPT: %s has no account row here and goes on', async (who) => {
        const watch = watchAccount(node.storage, who.replace('NODE', node.config.nodeId));
        await expect(watch.mustBeThere()).resolves.toBeUndefined();
        await expect(watch.mustBeThere()).resolves.toBeUndefined();
    });
});

describe('one call that fails after its account was erased', () => {
    const call = () => completeForOwner(node.storage, node.config, node.owner, { prompt: 'Hei', caller: 'owner' } as never);

    it('DENIAL: says that the account is gone, whatever the provider answered', async () => {
        const { out } = await erasedDuringCall(node, call, { answer: down });
        expect(out).toMatchObject({ code: ACCOUNT_GONE });
        expect(await leftOf(node)).toEqual([]);
    });

    it.each([true, false])('sends the call to the next provider only while the account is there (erased: %s)', async (erase) => {
        node.config.aiProviders = JSON.stringify(['one', 'two'].map(id => ({
            id, type: 'openai-compatible', title: id, baseUrl: `https://${id}.test/v1`, auth: { type: 'none' }, capabilities: { text: { enabled: true, model: 'some/model' } },
        })));
        await node.record('ai.routing.owner', { version: 1, defaults: { text: ['one', 'two'] }, rules: { fallback: true, maxAttempts: 2, fallbackOn: ['server_error'] } });
        const { out } = await erasedDuringCall(node, call, { erase, answer: c => (c.url.startsWith('https://one.test') ? down() : says('Hei')) });
        expect(providerNet.sent.map(c => new URL(c.url).host)).toEqual(erase ? ['one.test'] : ['one.test', 'two.test']);
        if (erase) expect(out).toMatchObject({ code: ACCOUNT_GONE });
        else expect(out).toMatchObject({ content: 'Hei' });
    });

    it('KEPT: of an account that is there, says what the provider answered', async () => {
        const { out } = await erasedDuringCall(node, call, { answer: down, erase: false });
        expect(out).toBeInstanceOf(Error);
        expect((out as { code?: string }).code).not.toBe(ACCOUNT_GONE);
    });
});

describe('a pulse of a living document', () => {
    const loc = { orgId: 'org1', wsId: 'ws1', docId: 'doc1' };
    const root = 'organism.org1.w.ws1';
    const pulse = async (charter: object = { scope: 'x' }) => {
        const cfg = { type: 'living-config', title: 'Plans of alice', charter, template: [{ slot: 's1', section: 'One' }, { slot: 's2', section: 'Two' }], status: {} };
        await node.record(`${root}.living.doc1.latest`, cfg);
        await node.record(`${root}.living-src.doc1__a.latest`, { id: 'a', slot: 's1', text: 'a private fact', active: true });
        await node.record(`${root}.living-src.doc1__b.latest`, { id: 'b', slot: 's2', text: 'another private fact', active: true });
        return pulseInstanceServer(node.storage, node.config, node.owner, loc, cfg);
    };

    it('DENIAL: erased during the first section, it writes neither the failure nor the document back', async () => {
        const { out, after } = await erasedDuringCall(node, pulse);
        expect(await leftOf(node)).toEqual([]);
        expect(after).toBe(0);
        expect(out).toMatchObject({ code: ACCOUNT_GONE });
    });

    it('DENIAL: erased between two sections, the second is not sent', async () => {
        const { after } = await erasedAfterCall(node, pulse);
        expect(after).toBe(0);
        expect(await leftOf(node)).toEqual([]);
    });

    it('DENIAL: erased while the stop condition is judged, it writes no status', async () => {
        await erasedDuringCall(node, () => pulse({ scope: 'x', stop: [], stop_when: 'it is good' }), { at: 3 });
        expect(await leftOf(node)).toEqual([]);
    });

    it('KEPT: the document of an account that is there is written, a failed section too', async () => {
        let i = 0;
        const { out } = await erasedDuringCall(node, pulse, { erase: false, answer: () => (++i === 1 ? down() : says('Two is written.')) });
        expect(out).toMatchObject({ derived: 1, retired: false });
        expect(await leftOf(node)).toContain(`${node.owner} ${root}.living.doc1.latest`);
    });
});

describe('the answer test', () => {
    const test = async () => {
        const co = await createCompany(node.storage, node.owner, { name: 'Alice Salon' } as never);
        const at = new Date().toISOString();
        await node.storage.setMemory({
            key: publicFactsKey(co.slug), ownerGaii: node.owner, visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
            value: buildFactsValue(co, { time_zone: 'Europe/Helsinki', opening_hours: { mon: [{ from: '09:00', to: '17:00' }] }, contact: { phone: '+358 1 234', address: 'Street 1, Town' } } as never,
                { offered: false, approval: 'auto', min_notice_minutes: 0, max_days_ahead: 1 } as never, at),
        } as never);
        await node.record(VISIBILITY_SETTINGS_KEY, { answerTest: true });
        return runAnswerTest(node.storage, node.config, node.owner, 'owner');
    };
    const signals = async () => (await node.storage.listMemory(node.owner, {})).map(r => r.key).filter(k => k.startsWith('signals.'));

    it('DENIAL: erased during the first questions, it sends no other and keeps no record', async () => {
        const { out, after } = await erasedDuringCall(node, test);
        expect(await leftOf(node)).toEqual([]);
        expect(after).toBe(0);
        expect(out).toMatchObject({ code: ACCOUNT_GONE });
    });

    it('DENIAL: the next holder of the name has a whole allowance and none of the records', async () => {
        await erasedDuringCall(node, test);
        await newAlice();
        expect((await nodeKeyStanding(node.storage, node.config, node.owner)).headroomUsd).toBe(50);
        expect(await signals()).toEqual([]);
    });

    it('DENIAL: erased while the answers are compared, it keeps no record', async () => {
        // The comparison is the one call after every service answered every question.
        const asked = (await erasedDuringCall(node, test, { erase: false })).out as { totals: { asked: number } };
        await node.close();
        node = await goneNode(`aimeat-callers-${n++}`, { aiVisibilityEnabled: true, answerTestEnabled: true, companyPublicEnabled: true } as never);
        await erasedDuringCall(node, test, { at: asked.totals.asked + 1 });
        expect(await leftOf(node)).toEqual([]);
    });

    it('KEPT: a failed answer of an account that is there is kept as failed, and the run goes on to its record', async () => {
        let i = 0;
        const { out } = await erasedDuringCall(node, test, { erase: false, answer: () => (++i === 1 ? down() : says('No information.')) });
        const { questions } = out as { questions: Array<{ answers: Array<{ verdict: string; note: string | null }> }> };
        expect(questions.flatMap(q => q.answers).filter(a => /provider is down/i.test(a.note ?? ''))).toMatchObject([{ verdict: 'failed' }]);
        expect((await signals()).length).toBeGreaterThan(1);
    });
});

describe('the fixing agent', () => {
    const fix = async () => {
        const html = '<!doctype html><html><body><button id="buyNow" class="primary big">Buy</button></body></html>';
        node.storage.getApp = (async (_o: string, f: string) => (f === 'shop.html' ? { mimeType: 'text/html', data: Buffer.from(html), manifest: {} } : null)) as never;
        await node.record(BEHAVIOUR_SETTINGS_KEY, { offApps: [], fixer: true, updatedAt: '' });
        await node.record(behaviourAppKey('shop.html'), {
            type: 'aimeat.behaviour.app', app: 'shop.html', updatedAt: '',
            days: { [dayOf(new Date().toISOString())]: { ...emptyBehaviourDay(), views: 30, dead: { 'phone|button#buynow.primary': 14 }, rage: {} } },
        });
        return runBehaviourFix(node.storage, node.config, node.owner, 'shop.html', 'owner');
    };

    it.each([['answers', () => says('<!doctype html><html>new</html>')], ['fails', down]])('DENIAL: erased while the model works, it keeps no run (the model %s)', async (_how, answer) => {
        const { out } = await erasedDuringCall(node, fix, { answer });
        expect(await leftOf(node)).toEqual([]);
        expect(out).toMatchObject({ code: ACCOUNT_GONE });
    });

    it('DENIAL: erased when the model has answered, it writes no draft and no run', async () => {
        await erasedAfterCall(node, fix, { answer: () => says('<!doctype html><html>new</html>') });
        expect(await leftOf(node)).toEqual([]);
        expect(await node.storage.getAppDraft(node.owner, 'shop.html')).toBeNull();
    });

    it('KEPT: a run of an account that is there says why the model could not run', async () => {
        const { out } = await erasedDuringCall(node, fix, { answer: down, erase: false });
        expect(out).toMatchObject({ draft: false, note: expect.stringMatching(/^Your AI could not run/) });
        expect(await listBehaviourRuns(node.storage, node.owner)).toHaveLength(1);
    });
});

describe('a schedule', () => {
    const once = [{ type: 'max_runs', enabled: true, params: { limit: 1 } }];
    const run = (constraints?: unknown[]) => async () => {
        const now = new Date().toISOString();
        await node.storage.createScheduledJob({
            id: 'sched:one', name: 'daily', displayName: 'Notes of alice, daily', type: 'ai', cron: '0 0 1 1 *', enabled: true, ownerScope: node.owner, createdBy: node.owner,
            createdAt: now, updatedAt: now, input: { prompt: 'Hei', output_key: 'notes.daily' }, ...(constraints ? { constraints } : {}),
        } as never);
        const s = new Scheduler(node.config, node.storage);
        s.registerKindExecutor('ai', j => runAiJob(node.storage, node.config, j));
        return s.triggerNow('sched:one');
    };

    it.each([['every day', undefined], ['once', once]])('DENIAL: erased while it runs, it leaves no notice, no run log and no schedule (%s)', async (_when, constraints) => {
        const { out } = await erasedDuringCall(node, run(constraints));
        expect(await leftOf(node)).toEqual([]);
        expect(out).toMatchObject({ code: 'stopped' });
    });

    it('DENIAL: erased when the model has answered, the answer is not written', async () => {
        await erasedAfterCall(node, run(once));
        expect(await leftOf(node)).toEqual([]);
    });

    it('KEPT: the owner of a schedule that failed is told, and the run log has it', async () => {
        const { out } = await erasedDuringCall(node, run(), { answer: down, erase: false });
        expect(out).toMatchObject({ code: 'error' });
        expect((await leftOf(node)).filter(r => r.startsWith('run log'))).toHaveLength(1);
        expect((await leftOf(node)).some(r => r.includes('notif'))).toBe(true);
    });

    it('KEPT: a run that succeeds writes its answer and its log', async () => {
        const { out } = await erasedDuringCall(node, run(), { erase: false });
        expect(out).toMatchObject({ code: 'ran' });
        expect(await leftOf(node)).toContain('run log daily');
    });
});

describe('the classifier', () => {
    const policy = { ...defaultPolicy(), classifier: { ...defaultPolicy().classifier, type: 'llm' } } as never;
    const deps = () => ({ storage: node.storage, config: node.config });
    const target = () => memoryTarget(node.owner, 'notes.plan');
    const classify = async () => { await node.record('notes.plan', 'text'); return classifyText(deps(), target(), 'The contract with the supplier', { policy }); };
    const queued = async () => (await readQueue(node.storage, node.config.nodeId)).filter(i => JSON.stringify(i).includes('alice'));
    const askPolicy = () => node.record('classification.policy.node', { policy, history: [], proposal: null },`system@${node.config.nodeId}`);

    it('DENIAL: erased while the model reads, the content does not go back into the queue', async () => {
        const { out } = await erasedDuringCall(node, classify);
        expect(await queued()).toEqual([]);
        expect(await leftOf(node)).toEqual([]);
        expect(out).toMatchObject({ code: ACCOUNT_GONE });
    });

    it('DENIAL: a queued item whose account is erased while it is read leaves the queue', async () => {
        await askPolicy();
        await enqueue(deps(), target());
        await erasedDuringCall(node, () => drainQueue(deps(), async () => 'The contract with the supplier'));
        expect(await queued()).toEqual([]);
        expect(await leftOf(node)).toEqual([]);
    });

    it('DENIAL: a scan of named keys sends no further key and queues none', async () => {
        await askPolicy();
        const keys = ['notes.a', 'notes.b', 'notes.c', 'notes.d'];
        for (const k of keys) await node.record(k, 'The contract with the supplier');
        const actor = { principal: node.owner, ownerGhii: node.owner, ownerName: 'alice', kind: 'owner' } as never;
        const { after } = await erasedAfterCall(node, () => scanContent(deps(), actor, { keys }));
        expect(after).toBe(0);
        expect(await queued()).toEqual([]);
        expect(await leftOf(node)).toEqual([]);
    });

    it('KEPT: content of an account that is there waits in the queue when the model fails', async () => {
        const { out } = await erasedDuringCall(node, classify, { answer: down, erase: false });
        expect(out).toMatchObject({ skipped: 'FAILED', retry: true });
        expect(await queued()).toHaveLength(1);
    });
});
