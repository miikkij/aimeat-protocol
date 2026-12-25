/**
 * @file e2e-agent-onboarding.ts
 * @description E2E tests for Hello Integration agent onboarding flow.
 *   Covers the full lifecycle: GET status before start, POST start, step
 *   confirmations (identify_platform, install_skill, read_directives,
 *   declare_services), unknown step rejection, already-passed idempotency,
 *   progress tracking, DELETE cancellation, role enforcement, full 11-step
 *   completion flow, readiness score verification, and auto-check on GET.
 * @version-history
 *   2026-12-25 -- Rule 2b: the deleted onboarding is read as gone.
 *   2026-12-16 -- Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   2026-12-15 -- 3b: a step's `description` is its words, equal to descriptionText. The test asserted
 *                  the defect: it required `description` to differ, so to stay the raw i18n key (ninth walk).
 *   2026-12-15 -- Rule 2b: the self-set tags are read back from the agent's public card.
 *   v1.7.0 -- 2026-12-13 -- capability_test, an optional step in every flow: 18 steps in the full flow,
 *     9 for a task-runner, 6 for a workstation; optional_total 6.
 *   v1.6.0 -- 2026-11-15 -- Audit M177, M178, L012: a sibling agent's step confirmation is refused (33b),
 *     health components and the score are pinned to values (29, 30), the over-long model is a 400 on
 *     the pending step (4c, moved before 4).
 *   v1.5.0 -- 2026-10-31 -- 25b: the finished onboarding smoke test is not in the owner's home feed, a
 *     finished real task is (Jouni v27 P6).
 *   v1.4.0 -- 2026-10-19 -- set_avatar, an optional step in every flow: 17 steps in the full flow,
 *                            8 for a task-runner, 5 for a workstation; optional_total 5.
 *   v1.3.1 -- 2026-10-13 -- The offer written through POST /v1/memory carries tollMorsels: from 4.0.0
 *                            that route refuses price.morsels on an offers document.
 *   v1.3.0 -- 2026-09-16 -- 47b: two starts at once. The nightly sweep on Postgres answered
 *                            INTERNAL_ERROR when a row appeared between the route's read and its
 *                            create; createOnboarding replaces on conflict now, on both providers.
 *   v1.2.0 -- 2026-06-30 -- Add Hello Integration guidance assertions: GET enriches steps with
 *                            descriptionText + howTo and returns step_guide + summary (3b); completion
 *                            summary (completable/next_required_step) on test 26; contract-freeze unit
 *                            guards (Phase 11) pinning the 16 step ids + the onboarding tool names.
 *   v1.1.0 -- 2026-05-24 -- Add full flow, readiness score, and auto-check tests (phases 7-9)
 *   v1.0.0 -- 2026-05-24 -- Initial creation
 */

// E2E Tests for Agent Onboarding (Hello Integration)
// Run: cd aimeat && pnpm exec tsx test/e2e-agent-onboarding.ts

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
    try {
        await fn();
        passed++;
        console.log(`  ✅ ${name}`);
    } catch (err: any) {
        failed++;
        console.error(`  ❌ ${name}: ${err.message}`);
    }
}

function assert(cond: boolean, msg: string) {
    if (!cond) throw new Error(msg);
}

function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)); }

async function json(path: string, opts: RequestInit = {}, retries = 5): Promise<{ status: number; body: any; headers: Headers }> {
    for (let attempt = 0; attempt <= retries; attempt++) {
        const res = await fetch(`${BASE}${path}`, {
            ...opts,
            headers: { 'Content-Type': 'application/json', ...opts.headers },
        });
        const ct = res.headers.get('content-type') ?? '';
        const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text(), _ct: ct };
        if (res.status === 429 && attempt < retries) {
            const retryAfter = Number(res.headers.get('Retry-After') || '5');
            await sleep(retryAfter * 1000 + 500);
            continue;
        }
        return { status: res.status, body, headers: res.headers };
    }
    throw new Error('unreachable');
}

import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { ONBOARDING_STEP_IDS, STEP_HOWTO, getStepDefinition } from '../src/models/agent-onboarding-schemas.js';
import { registerOwner } from './helpers/owner-login.js';
import { sameJson } from './helpers/same-json.js';
ed.hashes.sha512 = (m: Uint8Array) =>
    new Uint8Array(createHash('sha512').update(m).digest());

async function signMsg(privateKeyB64: string, message: string): Promise<string> {
    const privKey = Buffer.from(privateKeyB64, 'base64');
    const sig = await ed.signAsync(new TextEncoder().encode(message), privKey);
    return Buffer.from(sig).toString('base64');
}

async function getToken(gaii: string, privKey: string, isAgent: boolean): Promise<string> {
    assert(isAgent, 'an owner signs in with ownerToken() from helpers/owner-login.js');
    const timestamp = new Date().toISOString();
    const signature = await signMsg(privKey, gaii + timestamp);
    const payload = { gaii, timestamp, signature };
    const { body } = await json('/v1/auth/token', {
        method: 'POST',
        body: JSON.stringify(payload),
    });
    assert(body.ok === true, `token: ${JSON.stringify(body.error)}`);
    return body.data.token;
}

// ─── State ───
const ownerName = `obowner${Date.now()}`;
let ownerPrivKey = '';
let ownerToken = '';
let agentGaii = '';
let agentToken = '';
let agentPrivKey = '';
const agentName = 'onboard-bot';

console.log('\n=== AIMEAT Agent Onboarding E2E Test ===\n');

// ─── Setup ───
console.log('Setup -- Owner & Agent');

await test('Register owner', async () => {
    const owner = await registerOwner(BASE, ownerName);
    ownerPrivKey = owner.privateKey;
    ownerToken = owner.token;
});

await test('Register agent', async () => {
    const { status, body } = await json('/v1/agents', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
            name: agentName,
            owner: ownerName,
            capabilities: ['memory', 'actions'],
        }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    agentGaii = body.data.agent.gaii;
    agentPrivKey = body.data.private_key;
    assert(typeof agentPrivKey === 'string', 'got agent private key');
});

await test('Agent auth token', async () => {
    agentToken = await getToken(agentGaii, agentPrivKey, true);
    assert(typeof agentToken === 'string' && agentToken.length > 0, 'got agent token');
});

// ─── Phase 1: Onboarding before start ───
console.log('\nPhase 1 -- Status Before Start');

await test('1. GET onboarding after registration shows auto-started in_progress', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/onboarding`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    const ob = body.data.onboarding;
    assert(ob !== null, 'onboarding should auto-start on agent registration');
    assert(ob.status === 'in_progress', `expected in_progress, got ${ob.status}`);
    assert(ob.steps[0].id === 'authenticate', 'first step is authenticate');
    assert(ob.steps[0].status === 'passed', 'authenticate auto-passed on registration');
});

// ─── Phase 2: Start onboarding ───
console.log('\nPhase 2 -- Start Onboarding');

let testTaskId = '';

await test('2. POST start returns in_progress with 18 steps', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/onboarding/start`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    const ob = body.data.onboarding;
    assert(ob.status === 'in_progress', `expected in_progress, got ${ob.status}`);
    assert(ob.steps.length === 18, `expected 18 steps, got ${ob.steps.length}`);

    // First step (authenticate) should already be passed
    const authStep = ob.steps[0];
    assert(authStep.id === 'authenticate', `first step should be authenticate, got ${authStep.id}`);
    assert(authStep.status === 'passed', `authenticate should be passed, got ${authStep.status}`);

    // Step 9 (accept_test_task, index 8) should have testTaskId in details
    const taskStep = ob.steps[8];
    assert(taskStep.id === 'accept_test_task', `step 9 should be accept_test_task, got ${taskStep.id}`);
    assert(typeof taskStep.details?.testTaskId === 'string', 'accept_test_task should have testTaskId');
    testTaskId = taskStep.details.testTaskId;
});

await test('3. POST start works with an agent token that holds agent:write, on ITSELF', async () => {
    // THE NAME AND THE COMMENT USED TO SAY "agents inherit owner roles". That inheritance was the
    // August 2026 audit's H-2 defect: POST /v1/auth/token copied the owner's owner/operator roles
    // onto the agent's JWT, and two calls turned a scope-limited agent into an unscoped operator
    // credential. routes/agent-onboarding.ts v1.6.0 replaced it with requireScope('agent:write') plus
    // canAccessAgent, and routes/auth.ts stopped copying the roles.
    //
    // Leaving the old sentence in a passing test is worse than a missing test: it writes the
    // vulnerability down as the contract, so restoring `const roles = [...ownerRecord.roles]` would
    // have this suite endorsing it by name. The assertion is unchanged; what it MEANS is now stated
    // correctly, and the case below distinguishes the two reasons it could pass.
    const { status } = await json(`/v1/agents/${agentName}/onboarding/start`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentToken}` },
    });
    assert(status === 200, `expected 200, got ${status}`);
});

await test('3a. An agent WITHOUT agent:write cannot start onboarding, its own or anyone\'s', async () => {
    // The distinguishing case. Every agent in this suite carries the node's default scopes, which
    // include agent:write, so `requireScope('agent:write')` could be deleted from the route and
    // nothing here would fail. A narrow agent of the same owner is refused for the word — not for
    // being the wrong person, which is a different gate with a different answer.
    const reg = await json('/v1/agents', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
            name: `${agentName}narrow`, owner: ownerName,
            capabilities: ['memory'], model: 'gpt-4o', scopes: ['memory:read'],
        }),
    });
    assert(reg.status === 201, `narrow agent ${reg.status}: ${JSON.stringify(reg.body?.error)}`);
    const gaii = reg.body.data.agent.gaii as string;
    const ts = new Date().toISOString();
    const tok = await json('/v1/auth/token', {
        method: 'POST',
        body: JSON.stringify({ gaii, timestamp: ts, signature: await signMsg(reg.body.data.private_key, gaii + ts) }),
    });
    const narrowToken = tok.body.data.token as string;

    // Its own onboarding.
    const own = await json(`/v1/agents/${agentName}narrow/onboarding/start`, {
        method: 'POST', headers: { Authorization: `Bearer ${narrowToken}` },
    });
    assert(own.status === 403, `a memory:read agent started its own onboarding: ${own.status} ${JSON.stringify(own.body?.error)}`);

    // And a sibling's, which is the canAccessAgent half.
    const sibling = await json(`/v1/agents/${agentName}/onboarding/start`, {
        method: 'POST', headers: { Authorization: `Bearer ${narrowToken}` },
    });
    assert(sibling.status === 403, `it reached a sibling's onboarding: ${sibling.status}`);

    // The token must not carry the owner's roles — the H-2 defect itself, read off the credential.
    const claims = JSON.parse(Buffer.from(narrowToken.split('.')[1], 'base64url').toString('utf8'));
    const roles: string[] = claims.roles ?? [];
    assert(!roles.includes('owner') && !roles.includes('operator'),
        `an agent token carries its owner's roles: ${JSON.stringify(roles)}`);
});

await test('3b. GET enriches steps with descriptionText + howTo and returns step_guide + summary', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/onboarding`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    const data = body.data;
    const steps = data.onboarding.steps as Array<any>;

    // Every step: descriptionText resolved (not the raw i18n key) + howTo with gatesCompletion === required.
    for (const s of steps) {
        assert(typeof s.descriptionText === 'string' && s.descriptionText.length > 0, `${s.id}: missing descriptionText`);
        assert(s.description === s.descriptionText && !s.description.startsWith('agentOnboarding.'), `${s.id}: description is the raw key '${s.description}'`);
        assert(s.howTo && typeof s.howTo === 'object', `${s.id}: missing howTo`);
        assert(s.howTo.gatesCompletion === s.required, `${s.id}: howTo.gatesCompletion ${s.howTo.gatesCompletion} !== required ${s.required}`);
    }

    // Spot checks of the stepId -> tool mapping.
    const byId: Record<string, any> = Object.fromEntries(steps.map(s => [s.id, s]));
    assert(byId.identify_platform.howTo.tool === 'aimeat_onboarding_identify_platform', 'identify_platform tool mismatch');
    assert(byId.publish_commands.howTo.tool === 'aimeat_memory_write', 'publish_commands tool mismatch');
    assert(byId.configure_delivery.howTo.tool === null && typeof byId.configure_delivery.howTo.passiveNote === 'string', 'configure_delivery should be passive with a passiveNote');
    assert(byId.declare_offerings.howTo.toolAlias === 'aimeat_offers_publish', 'declare_offerings toolAlias mismatch');
    // {name} is substituted server-side in args.
    assert(JSON.stringify(byId.publish_commands.howTo.args).includes(`agents.${agentName}.commands`), 'publish_commands args {name} not substituted');

    // {test_task_id} is ALSO substituted server-side (from accept_test_task.details.testTaskId) --
    // it used to be emitted as a literal placeholder while hints stopped carrying the id, which
    // starved deterministic connectors into calling propose_todos with an empty task id.
    const stepTaskId = byId.accept_test_task.details?.testTaskId;
    assert(typeof stepTaskId === 'string' && stepTaskId.length > 0, 'accept_test_task.details.testTaskId missing');
    assert(byId.accept_test_task.howTo.args.task_id === stepTaskId,
        `accept_test_task howTo.args.task_id should be the real id, got ${JSON.stringify(byId.accept_test_task.howTo.args.task_id)}`);
    assert(!JSON.stringify(byId.accept_test_task.howTo).includes('{test_task_id}'), 'accept_test_task howTo still contains the {test_task_id} placeholder');
    assert(!JSON.stringify(byId.complete_test_task.howTo).includes('{test_task_id}'), 'complete_test_task howTo still contains the {test_task_id} placeholder');
    assert(data.step_guide.accept_test_task.args.task_id === stepTaskId, 'step_guide accept_test_task task_id not substituted');
    // hints.test_task_id is ALWAYS present when a test task exists (driver contract).
    assert(data.hints.test_task_id === stepTaskId, `hints.test_task_id should be ${stepTaskId}, got ${JSON.stringify(data.hints.test_task_id)}`);

    // step_guide keys === step ids.
    const guideKeys = Object.keys(data.step_guide).sort();
    const stepIds = steps.map(s => s.id).sort();
    assert(sameJson(guideKeys, stepIds), `step_guide keys != step ids: ${JSON.stringify(guideKeys)}`);

    // summary reachability: gates only on the 12 required steps.
    assert(data.summary.required_total === 12, `required_total ${data.summary.required_total} != 12`);
    assert(data.summary.optional_total === 6, `optional_total ${data.summary.optional_total} != 6`);
    assert(data.summary.completable === false, 'should not be completable yet (required steps pending)');
    assert(typeof data.summary.next_required_step === 'string', 'next_required_step should be a not-passed required id');
    assert(data.hints.next_step === data.summary.next_required_step, 'hints.next_step should mirror summary.next_required_step');
    const nextReq = byId[data.summary.next_required_step];
    assert(nextReq && nextReq.required && nextReq.status !== 'passed', 'next_required_step must point at a not-passed required step');
});

// ─── Phase 3: Step confirmations ───
console.log('\nPhase 3 -- Step Confirmations');

// While the step is still pending, so the schema runs: a passed step answers 200 "already passed"
// to any body, which is how this case used to pass without ever reaching the model cap.
await test('4c. identify_platform with an over-long model is refused (400) and stores nothing', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/onboarding/step/identify_platform`, {
        method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ platform: 'hermes', model: 'x'.repeat(200) }),
    });
    assert(status === 400 && body?.error?.code === 'VALIDATION_ERROR',
        `expected 400 VALIDATION_ERROR, got ${status}: ${JSON.stringify(body?.error ?? body?.data).slice(0, 200)}`);
    const { body: list } = await json('/v1/agents', { headers: { Authorization: `Bearer ${ownerToken}` } });
    const agent = (list.data?.agents ?? []).find((a: any) => a.name === agentName);
    assert(!agent?.model, `the refused model reached the record: ${String(agent?.model).slice(0, 80)}`);
});

await test('4. POST step identify_platform passes with valid payload', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/onboarding/step/identify_platform`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ platform: 'hermes', platform_version: '2.1.0', model: 'Claude-Haiku-4.5' }),
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.step.status === 'passed', `expected passed, got ${body.data.step.status}`);
    assert(body.data.step.id === 'identify_platform', `expected identify_platform, got ${body.data.step.id}`);
});

await test('4b. identify_platform stored the model on the agent record (lowercase-normalized)', async () => {
    const { status, body } = await json('/v1/agents', {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}`);
    const agent = (body.data?.agents ?? []).find((a: any) => a.name === agentName);
    assert(agent, `agent ${agentName} missing from owner list`);
    assert(agent.platform === 'hermes', `platform not stored: ${agent.platform}`);
    assert(agent.model === 'claude-haiku-4.5', `model not stored/normalized: ${JSON.stringify(agent.model)}`);
    assert(agent.model_detected_by === 'self_report', `model_detected_by wrong: ${agent.model_detected_by}`);
});


await test('5. POST step install_skill passes with valid payload', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/onboarding/step/install_skill`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ version: 'v1', platform: 'hermes' }),
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.step.status === 'passed', `expected passed, got ${body.data.step.status}`);
});

await test('6. POST step read_directives passes with confirmed: true', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/onboarding/step/read_directives`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ confirmed: true }),
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.step.status === 'passed', `expected passed, got ${body.data.step.status}`);
});

await test('7. POST step declare_services passes with empty services', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/onboarding/step/declare_services`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ services: [] }),
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.step.status === 'passed', `expected passed, got ${body.data.step.status}`);
});

await test('7b. Offers ladder auto-passes after the agent publishes an offer', async () => {
    // The agent publishes one fully level-3 offer to agents.{name}.offers (under its OWN identity).
    const offersDoc = {
        version: 1,
        updatedAt: '2026-06-13',
        offers: [{
            id: 'research',
            title: 'Research a topic',
            ask: 'Ask me to research a topic; I return findings. I do NOT fetch real-time prices.',
            deliverable: { format: 'document', location: { key: 'research.out', visibility: 'workspace' } },
            success_signal: { kind: 'deterministic', key_glob: 'research.*', op: 'count_nonempty', min: 1 },
            required_to_function: 'none',
            tollMorsels: 10,
            visibility: 'public',
            callable: { action_id: 'research-run' },
        }],
    };
    const write = await json('/v1/memory', {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({ key: `agents.${agentName}.offers`, value: offersDoc }),
    });
    assert(write.status === 200 || write.status === 201, `offer write status ${write.status}: ${JSON.stringify(write.body)}`);

    // A GET runs checkAutoSteps; the three optional offers-ladder steps should now be passed.
    const { status, body } = await json(`/v1/agents/${agentName}/onboarding`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    const steps = body.data.onboarding.steps as Array<{ id: string; status: string }>;
    for (const id of ['declare_offerings', 'make_workflow_compatible', 'price_offer']) {
        const step = steps.find(s => s.id === id);
        assert(step !== undefined, `${id} step should exist`);
        assert(step!.status === 'passed', `${id} should auto-pass after publishing the offer, got ${step!.status}`);
    }
});

// ─── Phase 4: Edge cases ───
console.log('\nPhase 4 -- Edge Cases');

await test('8. POST step with unknown ID returns 400', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/onboarding/step/nonexistent_step`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({}),
    });
    assert(status === 400, `expected 400, got ${status}`);
    assert(body.error?.code === 'INVALID_STEP', `expected INVALID_STEP, got ${body.error?.code}`);
});

await test('9. POST step on already-passed step returns 200 with already passed', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/onboarding/step/identify_platform`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ platform: 'hermes', platform_version: '2.1.0' }),
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.step.status === 'passed', `expected passed, got ${body.data.step.status}`);
    assert(
        body.data.message === 'Step already passed',
        `expected 'Step already passed', got '${body.data.message}'`,
    );
});

// ─── Phase 5: Progress tracking ───
console.log('\nPhase 5 -- Progress Tracking');

await test('10. GET onboarding shows progress after step confirmations', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/onboarding`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    const ob = body.data.onboarding;
    assert(ob !== null, 'onboarding should exist');
    assert(ob.status === 'in_progress' || ob.status === 'completed', `status should be in_progress or completed, got ${ob.status}`);

    // Count passed steps -- we confirmed authenticate (auto), identify_platform,
    // install_skill, read_directives, declare_services = at least 5
    const passedSteps = ob.steps.filter((s: any) => s.status === 'passed');
    assert(passedSteps.length >= 5, `expected at least 5 passed steps, got ${passedSteps.length}`);

    // Verify the steps we confirmed are passed
    const identifyStep = ob.steps.find((s: any) => s.id === 'identify_platform');
    assert(identifyStep.status === 'passed', 'identify_platform should still be passed');
    const installStep = ob.steps.find((s: any) => s.id === 'install_skill');
    assert(installStep.status === 'passed', 'install_skill should still be passed');
    const directivesStep = ob.steps.find((s: any) => s.id === 'read_directives');
    assert(directivesStep.status === 'passed', 'read_directives should still be passed');
    const servicesStep = ob.steps.find((s: any) => s.id === 'declare_services');
    assert(servicesStep.status === 'passed', 'declare_services should still be passed');
});

// ─── Phase 6: Cancellation ───
console.log('\nPhase 6 -- Cancellation');

await test('11. DELETE onboarding returns 200', async () => {
    const headers = { Authorization: `Bearer ${ownerToken}` };
    const { status, body } = await json(`/v1/agents/${agentName}/onboarding`, { method: 'DELETE', headers });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.deleted === true, 'deleted should be true');
    const gone = await json(`/v1/agents/${agentName}/onboarding`, { headers });
    assert(gone.status === 200 && gone.body.data.onboarding === null, `the onboarding is still there: ${gone.status} ${JSON.stringify(gone.body.data)}`);
});

await test('12. DELETE works with an agent token that holds agent:write, on ITSELF', async () => {
    // Re-start first so there is something to delete
    await json(`/v1/agents/${agentName}/onboarding/start`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
    });

    // Same correction as test 3: this passes because the agent holds agent:write and canAccessAgent
    // resolves it to itself, NOT because an agent token carries its owner's roles. It stopped doing
    // that when the August 2026 audit removed the copy in routes/auth.ts, and test 3a reads the
    // credential to prove it.
    const { status, body } = await json(`/v1/agents/${agentName}/onboarding`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${agentToken}` },
    });
    assert(status === 200, `expected 200, got ${status}`);
    assert(body.data.deleted === true, 'deleted should be true');
});

await test('13. GET after delete returns not_started', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/onboarding`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.status === 'not_started', `expected not_started, got ${body.data.status}`);
    assert(body.data.onboarding === null, 'onboarding should be null after delete');
});

// ─── Phase 7: Full onboarding flow to completion ───
console.log('\nPhase 7 -- Full Onboarding Flow to Completion');

let fullTestTaskId = '';
/** A plain task completed in test 14c, the positive half of test 25b. */
let plainDoneTaskId = '';

await test('14. POST start to get a fresh onboarding with test task', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/onboarding/start`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    const ob = body.data.onboarding;
    assert(ob.status === 'in_progress', `expected in_progress, got ${ob.status}`);
    assert(ob.steps.length === 18, `expected 18 steps, got ${ob.steps.length}`);

    // Extract the test task ID from step 9 (accept_test_task)
    const taskStep = ob.steps.find((s: any) => s.id === 'accept_test_task');
    assert(taskStep, 'accept_test_task step must exist');
    assert(typeof taskStep.details?.testTaskId === 'string', 'accept_test_task should have testTaskId');
    fullTestTaskId = taskStep.details.testTaskId;

    // The onboarding test task is a smoke test: it must be created 'active' (auto-started) for
    // every mode, so the agent can execute + complete it without the owner clicking "Start".
    const { body: taskBody } = await json(`/v1/agents/${agentName}/tasks/${fullTestTaskId}`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(taskBody.data.task.status === 'active',
        `onboarding test task should be created active, got ${taskBody.data.task.status}`);
});

await test('14b. Completing the test task with NO plan is refused (PLAN_REQUIRED)', async () => {
    // The jam this closes: accept_test_task passes only when the test task carries todos, and
    // complete_test_task used to pass on a task completed without any. That combination is
    // permanent -- a done task refuses a plan -- so the agent sat at 6/7 with no call left to make.
    // Every task-runner agent reached it: its tasks are auto-activated and never appear as 'queued',
    // which is the only state the aimeat-crewai daemon used to propose plans on.
    const { status, body } = await json(`/v1/agents/${agentName}/tasks/${fullTestTaskId}/complete`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({ message: 'Done without ever planning it' }),
    });
    assert(status === 409, `expected 409, got ${status}: ${JSON.stringify(body)}`);
    assert(body.error?.code === 'PLAN_REQUIRED', `expected PLAN_REQUIRED, got ${body.error?.code}`);
    assert(String(body.error?.message).includes('propose'),
        `the refusal must name the call that is missing: ${body.error?.message}`);

    // Refused before the write: the task is untouched, so the plan is still proposable. Tests 23
    // and 25 below then walk the same task through propose -> complete and both steps pass.
    const { body: after } = await json(`/v1/agents/${agentName}/tasks/${fullTestTaskId}`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(after.data.task.status === 'active',
        `refused completion must leave the task active, got ${after.data.task.status}`);
    assert(!after.data.task.completedAt, 'refused completion must not stamp completedAt');
});

await test('14c. A NORMAL task still completes with no todos', async () => {
    // The guard is the onboarding smoke test's alone. Plenty of real tasks are one-shot and carry no
    // plan; refusing those would be a different bug in the same place.
    const { status: createStatus, body: created } = await json(`/v1/agents/${agentName}/tasks`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ title: 'Plain task, no plan', description: 'One shot, no todos' }),
    });
    assert(createStatus === 201 || createStatus === 200, `create status ${createStatus}: ${JSON.stringify(created)}`);
    const plainId = created.data.task.id;

    if (created.data.task.status === 'queued') {
        const { status: startStatus } = await json(`/v1/agents/${agentName}/tasks/${plainId}/start`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${ownerToken}` },
        });
        assert(startStatus === 200, `POST start status ${startStatus}`);
    }

    const { status, body } = await json(`/v1/agents/${agentName}/tasks/${plainId}/complete`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({ message: 'Finished' }),
    });
    assert(status === 200, `expected 200, got ${status}: ${JSON.stringify(body)}`);
    assert(body.data.task.status === 'done', `expected done, got ${body.data.task.status}`);
    plainDoneTaskId = plainId;
});

await test('15. Step 1: authenticate is auto-passed', async () => {
    const { body } = await json(`/v1/agents/${agentName}/onboarding`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    const authStep = body.data.onboarding.steps.find((s: any) => s.id === 'authenticate');
    assert(authStep.status === 'passed', `authenticate should be passed, got ${authStep.status}`);
});

await test('16. Step 2: identify_platform via POST step', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/onboarding/step/identify_platform`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({ platform: 'hermes', platform_version: '2.1.0' }),
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.step.status === 'passed', `expected passed, got ${body.data.step.status}`);
});

await test('17. Step 3: install_skill via POST step', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/onboarding/step/install_skill`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({ version: 'v1', platform: 'hermes' }),
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.step.status === 'passed', `expected passed, got ${body.data.step.status}`);
});

await test('18. Step 4: report_capabilities -- PUT capabilities then POST step', async () => {
    // First PUT capabilities on the agent
    const { status: putStatus, body: putBody } = await json(`/v1/agents/${agentName}/capabilities`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({
            technical: [{ name: 'code_execution', type: 'skill' }],
            domain: ['web development'],
        }),
    });
    assert(putStatus === 200, `PUT capabilities status ${putStatus}: ${JSON.stringify(putBody)}`);

    // Now POST the step -- validator checks storage for capabilities
    const { status, body } = await json(`/v1/agents/${agentName}/onboarding/step/report_capabilities`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({}),
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.step.status === 'passed', `expected passed, got ${body.data.step.status}`);
});

await test('19. Step 5: read_directives via POST step', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/onboarding/step/read_directives`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({ confirmed: true }),
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.step.status === 'passed', `expected passed, got ${body.data.step.status}`);
});

await test('20. Step 6: send_test_message -- POST message then POST step', async () => {
    // Send an outbound message as the agent
    const { status: msgStatus, body: msgBody } = await json(`/v1/agents/${agentName}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({
            content: 'Hello from onboarding test',
            direction: 'outbound',
        }),
    });
    assert(msgStatus === 201, `POST message status ${msgStatus}: ${JSON.stringify(msgBody)}`);

    // Now POST the step -- validator checks for outbound messages
    const { status, body } = await json(`/v1/agents/${agentName}/onboarding/step/send_test_message`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({}),
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.step.status === 'passed', `expected passed, got ${body.data.step.status}`);
});

await test('21. Step 7: configure_delivery -- PUT webhook then POST step', async () => {
    // Register a webhook
    const { status: whStatus, body: whBody } = await json(`/v1/agents/${agentName}/webhook`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ url: 'https://httpbin.org/post' }),
    });
    assert(whStatus === 200, `PUT webhook status ${whStatus}: ${JSON.stringify(whBody)}`);

    // Now POST the step -- validator checks for webhook configuration
    const { status, body } = await json(`/v1/agents/${agentName}/onboarding/step/configure_delivery`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({}),
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.step.status === 'passed', `expected passed, got ${body.data.step.status}`);
});

await test('22. Step 8: report_telemetry -- POST telemetry then POST step', async () => {
    // Send a telemetry event as the agent
    const { status: telStatus, body: telBody } = await json(`/v1/agents/${agentName}/telemetry`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({
            type: 'agent_report',
            data: { status: 'healthy', uptime_seconds: 120 },
        }),
    });
    assert(telStatus === 201, `POST telemetry status ${telStatus}: ${JSON.stringify(telBody)}`);

    // Now POST the step -- validator checks for telemetry events
    const { status, body } = await json(`/v1/agents/${agentName}/onboarding/step/report_telemetry`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({}),
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.step.status === 'passed', `expected passed, got ${body.data.step.status}`);
});

await test('23. Step 9: accept_test_task -- PATCH todos onto test task then POST step', async () => {
    // Agent adds todos to the queued test task
    const { status: patchStatus, body: patchBody } = await json(`/v1/agents/${agentName}/tasks/${fullTestTaskId}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({
            todos: [
                {
                    id: 'todo-1',
                    order: 1,
                    title: 'Verify system connectivity',
                    environment: 'agent',
                    status: 'pending',
                },
            ],
        }),
    });
    assert(patchStatus === 200, `PATCH task status ${patchStatus}: ${JSON.stringify(patchBody)}`);
    assert(patchBody.data.task.todos.length === 1, `expected 1 todo, got ${patchBody.data.task.todos.length}`);

    // Now POST the step -- validator checks for todos on test task
    const { status, body } = await json(`/v1/agents/${agentName}/onboarding/step/accept_test_task`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({}),
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.step.status === 'passed', `expected passed, got ${body.data.step.status}`);
});

await test('24. Step 11: declare_services (optional) BEFORE last required step', async () => {
    // Confirm optional step before the last required step so auto-complete
    // includes its bonus points in the baseline score
    const { status, body } = await json(`/v1/agents/${agentName}/onboarding/step/declare_services`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({ services: [{ name: 'code-review', description: 'Automated code review' }] }),
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.step.status === 'passed', `expected passed, got ${body.data.step.status}`);
});

await test('25. Step 10: complete_test_task -- triggers auto-complete with all steps passed', async () => {
    // Task may already be auto-started by onboarding validator -- check status first
    const { body: taskCheck } = await json(`/v1/agents/${agentName}/tasks/${fullTestTaskId}`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    if (taskCheck.data.task.status === 'queued') {
        const { status: startStatus } = await json(`/v1/agents/${agentName}/tasks/${fullTestTaskId}/start`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${ownerToken}` },
        });
        assert(startStatus === 200, `POST start status ${startStatus}`);
    }
    // Task should now be active (either auto-started or manually started above)

    // Complete the task (active -> done)
    const { status: completeStatus, body: completeBody } = await json(`/v1/agents/${agentName}/tasks/${fullTestTaskId}/complete`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({ message: 'Onboarding test task completed' }),
    });
    assert(completeStatus === 200, `POST complete status ${completeStatus}: ${JSON.stringify(completeBody)}`);
    assert(completeBody.data.task.status === 'done', `expected done, got ${completeBody.data.task.status}`);

    // Required post-onboarding setup: publish_commands + publish_config now gate auto-complete.
    // Write the memory entries so the validators pass.
    const { status: cmdStatus } = await json('/v1/memory', {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({
            key: `agents.${agentName}.commands`,
            value: [{ name: '/help', description: 'List commands', category: 'meta' }],
            visibility: 'owner',
        }),
    });
    assert(cmdStatus === 201 || cmdStatus === 200, `POST commands memory status ${cmdStatus}`);
    const { status: cfgStatus } = await json('/v1/memory', {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({
            key: `agents.config.${agentName}.connector`,
            value: { filename: 'test-connector', content: 'e2e test descriptor', platform: 'test' },
            visibility: 'owner',
        }),
    });
    assert(cfgStatus === 201 || cfgStatus === 200, `POST config memory status ${cfgStatus}`);

    // Now POST the step -- this is the last required step, should trigger auto-complete
    const { status, body } = await json(`/v1/agents/${agentName}/onboarding/step/complete_test_task`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({}),
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.step.status === 'passed', `expected passed, got ${body.data.step.status}`);
    assert(body.data.completed === true, `expected auto-complete, got completed=${body.data.completed}`);
});

await test('25b. The finished smoke test is not news on the owner\'s home; a finished real task is', async () => {
    // Jouni v27 P6 (2026-10-31): a node bought a minute earlier opened with "concierge finished:
    // Onboarding verification". The feed is written after the completion answers, so read until the
    // real task's row is there, then look for the smoke test's.
    let items: Array<{ kind: string; link?: string | null }> = [];
    for (let i = 0; i < 20; i++) {
        const { body } = await json('/v1/home/feed', { headers: { Authorization: `Bearer ${ownerToken}` } });
        items = body.data?.items ?? [];
        if (items.some(it => it.kind === 'agent_task_done' && String(it.link).includes(plainDoneTaskId))) break;
        await new Promise(r => setTimeout(r, 100));
    }
    assert(items.some(it => it.kind === 'agent_task_done' && String(it.link).includes(plainDoneTaskId)),
        `the finished real task should be in the home feed: ${JSON.stringify(items)}`);
    assert(!items.some(it => it.kind === 'agent_task_done' && String(it.link).includes(fullTestTaskId)),
        `the finished onboarding smoke test must not be in the home feed: ${JSON.stringify(items)}`);
});

await test('26. GET onboarding shows completed status after all steps', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/onboarding`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    const ob = body.data.onboarding;
    assert(ob.status === 'completed', `expected completed, got ${ob.status}`);

    // 16 of the 18 steps should be passed: 12 required + optional declare_services (test 24) + the
    // three offers-ladder steps (test 7b published a level-3 offer for this agent, which persists).
    // The optional set_avatar and capability_test steps were never done here, so they are skipped.
    const passedSteps = ob.steps.filter((s: any) => s.status === 'passed');
    assert(passedSteps.length === 16, `expected 16 passed steps, got ${passedSteps.length}`);

    // completedAt should be set
    assert(typeof ob.completedAt === 'string', `completedAt should be set, got ${ob.completedAt}`);

    // post_onboarding_checklist is included alongside onboarding
    const checklist = body.data.post_onboarding_checklist;
    assert(checklist, 'post_onboarding_checklist present');
    assert(checklist.commands_registered === true, `commands_registered should be true, got ${checklist.commands_registered}`);
    assert(checklist.config_published === true, `config_published should be true, got ${checklist.config_published}`);
    assert(checklist.shared_tags_in_use === null, `shared_tags_in_use null when owner has not assigned tags, got ${checklist.shared_tags_in_use}`);
    assert(checklist.knowledge_packages_published === false, `knowledge_packages_published false (none authored), got ${checklist.knowledge_packages_published}`);

    // Reachability summary at completion: every required step passed.
    const summary = body.data.summary;
    assert(summary.completable === true, `summary.completable should be true once complete, got ${summary.completable}`);
    assert(summary.required_remaining === 0, `required_remaining should be 0, got ${summary.required_remaining}`);
    assert(summary.next_required_step === null, `next_required_step should be null when complete, got ${summary.next_required_step}`);
    assert(Array.isArray(summary.optional_pending) && summary.optional_pending.length === 0, `optional_pending should be empty, got ${JSON.stringify(summary.optional_pending)}`);
});

// ─── Phase 8: Readiness score tests ───
console.log('\nPhase 8 -- Readiness Score');

await test('27. Readiness score is calculated on completed onboarding', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/onboarding`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    const ob = body.data.onboarding;
    assert(ob.status === 'completed', `expected completed, got ${ob.status}`);

    // readinessScore should be a number >= 0
    assert(typeof ob.readinessScore === 'number', `readinessScore should be number, got ${typeof ob.readinessScore}`);
    assert(ob.readinessScore >= 0, `readinessScore should be >= 0, got ${ob.readinessScore}`);

    // readinessLevel should be one of the valid levels
    const validLevels = ['basic', 'standard', 'full', 'expert'];
    assert(validLevels.includes(ob.readinessLevel), `readinessLevel should be one of ${validLevels.join('/')}, got ${ob.readinessLevel}`);
});

await test('28. Onboarding baseline is 100 when all steps (including optional) passed', async () => {
    const { body } = await json(`/v1/agents/${agentName}/onboarding`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    const ob = body.data.onboarding;

    // Baseline: 10 required steps * 9 pts + 1 optional * 10 pts = 100
    assert(ob.onboardingBaseline === 100, `expected baseline 100, got ${ob.onboardingBaseline}`);
});

await test('29. Operational health is the weighted health components, and the score follows it', async () => {
    const { body } = await json(`/v1/agents/${agentName}/onboarding`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    const ob = body.data.onboarding;
    const hc = ob.healthComponents;
    const health = hc.deliveryHealth * 0.4 + hc.telemetryContinuity * 0.3 + hc.taskCompletion * 0.3;
    assert(ob.operationalHealth === health, `operationalHealth ${ob.operationalHealth} != weighted components ${health}`);
    assert(ob.readinessScore === Math.floor(ob.onboardingBaseline * health), `readinessScore ${ob.readinessScore} != floor(baseline x ${health})`);
});

await test('30. Health components hold the values tests 21 and 22 imply', async () => {
    const { body } = await json(`/v1/agents/${agentName}/onboarding`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    const hc = body.data.onboarding.healthComponents;
    // No webhook delivery was logged in the window, and an empty delivery log scores 1.
    assert(hc.deliveryHealth === 1, `deliveryHealth with an empty delivery log should be 1, got ${hc.deliveryHealth}`);
    // Test 22's one telemetry event is one day of seven once the 60 s activity buffer flushes, and no
    // data (score 1) before it does (services/telemetry-buffer.ts).
    assert(hc.telemetryContinuity === 1 || hc.telemetryContinuity === 1 / 7,
        `telemetryContinuity for one day of telemetry should be 1/7 (or 1 before the flush), got ${hc.telemetryContinuity}`);
});

await test('31. Task completion health reflects completed test task', async () => {
    const { body } = await json(`/v1/agents/${agentName}/onboarding`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    const ob = body.data.onboarding;

    // We completed 1 task, 0 failed -- taskCompletion should be 1.0
    assert(ob.healthComponents.taskCompletion === 1, `taskCompletion should be 1.0 (1 done, 0 failed), got ${ob.healthComponents.taskCompletion}`);
});

await test('31b. Re-running onboarding/start preserves already-passed steps (no reset)', async () => {
    // Snapshot the non-test-task steps that are currently passed.
    const before = await json(`/v1/agents/${agentName}/onboarding`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    const passedBefore: string[] = before.body.data.onboarding.steps
        .filter((s: any) => s.status === 'passed' && s.id !== 'accept_test_task' && s.id !== 'complete_test_task')
        .map((s: any) => s.id);
    assert(passedBefore.includes('identify_platform'),
        'precondition: identify_platform should be passed before the re-start');
    const previousTestTaskId: string | undefined = before.body.data.hints.test_task_id;
    const previousTask = previousTestTaskId
        ? await json(`/v1/agents/${agentName}/tasks/${previousTestTaskId}`, { headers: { Authorization: `Bearer ${ownerToken}` } })
        : null;
    const previousWasOpen = previousTask?.status === 200 && ['queued', 'active', 'revision_requested', 'paused', 'draft'].includes(previousTask.body.data?.task?.status ?? previousTask.body.data?.status);

    // Re-start onboarding -- this must NOT discard legitimately-passed api_call/config steps
    // (the reset that stranded agents at 4/7). The test-task pair is the only thing reset.
    const { status } = await json(`/v1/agents/${agentName}/onboarding/start`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `re-start status ${status}`);

    const after = await json(`/v1/agents/${agentName}/onboarding`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    const statusById = new Map<string, string>(
        after.body.data.onboarding.steps.map((s: any) => [s.id, s.status]),
    );
    for (const id of passedBefore) {
        assert(statusById.get(id) === 'passed',
            `step '${id}' must stay passed across a re-start, got '${statusById.get(id)}'`);
    }
    // The test-task pair is exempt -- it resets to pending and a fresh (auto-active) test task is made.
    assert(statusById.get('accept_test_task') === 'pending',
        `accept_test_task should reset to pending on re-start, got '${statusById.get('accept_test_task')}'`);
    // The answer says the state a driver acts on: a fresh smoke test is active and plan-less.
    const hints = after.body.data.hints;
    assert(hints.test_task_id && hints.test_task_id !== previousTestTaskId, 'a NEW test task id after the re-start');
    assert(hints.test_task_status === 'active', `hints.test_task_status should be 'active', got ${JSON.stringify(hints.test_task_status)}`);
    assert(hints.test_task_has_plan === false, `hints.test_task_has_plan should be false on a fresh test task, got ${JSON.stringify(hints.test_task_has_plan)}`);
    // The previous smoke test, when it was still open, is gone: a runtime that resolves the test
    // task by title must not find two "Onboarding verification" tasks and pick the stale one.
    if (previousWasOpen) {
        const gone = await json(`/v1/agents/${agentName}/tasks/${previousTestTaskId}`, { headers: { Authorization: `Bearer ${ownerToken}` } });
        assert(gone.status === 404, `previous open test task should be removed on re-start, got ${gone.status}`);
    }
});

// ─── Phase 9: Auto-check tests ───
console.log('\nPhase 9 -- Auto-Check on GET');

// Register a second agent to test auto-check independently
const agent2Name = 'onboard-auto';
let agent2Gaii = '';
let agent2Token = '';
let agent2PrivKey = '';
let autoTestTaskId = '';

await test('32. Setup second agent for auto-check tests', async () => {
    const { status, body } = await json('/v1/agents', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
            name: agent2Name,
            owner: ownerName,
            capabilities: ['memory'],
        }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    agent2Gaii = body.data.agent.gaii;
    agent2PrivKey = body.data.private_key;
    agent2Token = await getToken(agent2Gaii, agent2PrivKey, true);
});

await test('32b. Registration itself creates the test task (no /start needed)', async () => {
    // Direct registration (POST /v1/agents) created an onboarding whose required step 9
    // (accept_test_task) had no task behind it, so an agent that never called /onboarding/start
    // sat at step 9 with an empty queue. This asserts the hole the 2026-08-24 fix closed: the
    // test task exists and is active straight after registration.
    const { status, body } = await json(`/v1/agents/${agent2Name}/onboarding`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    const taskStep = body.data.onboarding.steps.find((s: any) => s.id === 'accept_test_task');
    assert(taskStep, 'accept_test_task step missing from registration-created onboarding');
    const regTaskId = taskStep.details?.testTaskId;
    assert(typeof regTaskId === 'string' && regTaskId.length > 0,
        'registration-created onboarding should carry a testTaskId');
    const { status: tStatus, body: tBody } = await json(`/v1/agents/${agent2Name}/tasks/${regTaskId}`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(tStatus === 200, `test task fetch: status ${tStatus}: ${JSON.stringify(tBody)}`);
    assert(tBody.data.task.status === 'active',
        `registration test task should be active, got ${tBody.data.task.status}`);
});

await test('32c. A pending accept_test_task with no task behind it names support@operators', async () => {
    // Build the jam an agent on the first organisation node actually sat in: the step is pending
    // and the task it waits for does not exist. Before the 2026-08-24 fix the status showed an
    // ordinary pending step forever and named nobody to ask.
    const { body: obBody } = await json(`/v1/agents/${agent2Name}/onboarding`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    const jamTaskId = obBody.data.onboarding.steps.find((s: any) => s.id === 'accept_test_task').details.testTaskId;
    // Active tasks refuse deletion, so pause first (owner door), then delete.
    const { status: pauseStatus } = await json(`/v1/agents/${agent2Name}/tasks/${jamTaskId}/pause`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(pauseStatus === 200, `pause: status ${pauseStatus}`);
    const { status: delStatus } = await json(`/v1/agents/${agent2Name}/tasks/${jamTaskId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(delStatus === 200, `delete: status ${delStatus}`);

    const { status, body } = await json(`/v1/agents/${agent2Name}/onboarding`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    const stuck = body.data.hints?.stuck;
    assert(stuck, 'hints.stuck should be present when the test task is missing');
    assert(stuck.missing_test_task === true, `stuck.missing_test_task should be true, got ${JSON.stringify(stuck)}`);
    assert(stuck.ask === 'support@operators', `stuck.ask should name support@operators, got ${stuck.ask}`);
    assert(typeof stuck.self_heal === 'string' && stuck.self_heal.includes('/onboarding/start'),
        'stuck.self_heal should point at /onboarding/start');
    // Test 33 calls /onboarding/start, which recreates the test task; the jam ends there.
});

await test('33. Start onboarding for second agent', async () => {
    const { status, body } = await json(`/v1/agents/${agent2Name}/onboarding/start`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    const ob = body.data.onboarding;
    assert(ob.status === 'in_progress', `expected in_progress, got ${ob.status}`);

    const taskStep = ob.steps.find((s: any) => s.id === 'accept_test_task');
    autoTestTaskId = taskStep.details.testTaskId;
});

await test('33b. A sibling agent cannot confirm another agent\'s onboarding step', async () => {
    // POST /step/:id has no scope gate; canAccessAgent is the only check between siblings (tags differ).
    const r = await json(`/v1/agents/${agent2Name}/onboarding/step/identify_platform`, {
        method: 'POST', headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({ platform: 'sibling-forged' }),
    });
    assert(r.status === 403 && r.body?.error?.code === 'FORBIDDEN',
        `a sibling confirmed ${agent2Name}'s step: ${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
    const { body } = await json(`/v1/agents/${agent2Name}/onboarding`, { headers: { Authorization: `Bearer ${ownerToken}` } });
    const step = body.data.onboarding.steps.find((s: any) => s.id === 'identify_platform');
    assert(step?.status === 'pending', `identify_platform should still be pending, got ${step?.status}`);
});

await test('34. Confirm manual steps (identify_platform, install_skill, read_directives, declare_services)', async () => {
    // These 4 steps require explicit POST step confirmation (api_call validation)
    for (const [stepId, payload] of [
        ['identify_platform', { platform: 'claude', platform_version: '4.0' }],
        ['install_skill', { version: 'v2', platform: 'claude' }],
        ['read_directives', { confirmed: true }],
        ['declare_services', { services: [] }],
    ] as [string, Record<string, unknown>][]) {
        const { status, body } = await json(`/v1/agents/${agent2Name}/onboarding/step/${stepId}`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${agent2Token}` },
            body: JSON.stringify(payload),
        });
        assert(status === 200, `step ${stepId}: status ${status}: ${JSON.stringify(body)}`);
        assert(body.data.step.status === 'passed', `step ${stepId}: expected passed, got ${body.data.step.status}`);
    }
});

await test('35. Provision server state for auto-checkable steps (no POST step yet)', async () => {
    // PUT capabilities
    const { status: capStatus } = await json(`/v1/agents/${agent2Name}/capabilities`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${agent2Token}` },
        body: JSON.stringify({
            technical: [{ name: 'text_generation', type: 'skill' }],
            domain: ['general'],
        }),
    });
    assert(capStatus === 200, `PUT capabilities failed: ${capStatus}`);

    // POST outbound message
    const { status: msgStatus } = await json(`/v1/agents/${agent2Name}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${agent2Token}` },
        body: JSON.stringify({ content: 'Auto-check test message', direction: 'outbound' }),
    });
    assert(msgStatus === 201, `POST message failed: ${msgStatus}`);

    // PUT webhook
    const { status: whStatus } = await json(`/v1/agents/${agent2Name}/webhook`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ url: 'https://httpbin.org/post' }),
    });
    assert(whStatus === 200, `PUT webhook failed: ${whStatus}`);

    // POST telemetry
    const { status: telStatus } = await json(`/v1/agents/${agent2Name}/telemetry`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${agent2Token}` },
        body: JSON.stringify({ type: 'agent_report', data: { status: 'ok' } }),
    });
    assert(telStatus === 201, `POST telemetry failed: ${telStatus}`);

    // PATCH todos onto test task, then start + complete it
    const { status: todoStatus } = await json(`/v1/agents/${agent2Name}/tasks/${autoTestTaskId}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${agent2Token}` },
        body: JSON.stringify({
            todos: [{
                id: 'auto-todo-1',
                order: 1,
                title: 'Auto-check verification',
                environment: 'agent',
                status: 'done',
            }],
        }),
    });
    assert(todoStatus === 200, `PATCH task todos failed: ${todoStatus}`);

    // The onboarding test task is created 'active' (auto-started smoke test), so it is ready to
    // complete directly. Only POST /start if it is somehow still queued (defensive).
    const { body: autoTaskState } = await json(`/v1/agents/${agent2Name}/tasks/${autoTestTaskId}`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    if (autoTaskState.data.task.status === 'queued') {
        const { status: startStatus } = await json(`/v1/agents/${agent2Name}/tasks/${autoTestTaskId}/start`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${ownerToken}` },
        });
        assert(startStatus === 200, `POST task start failed: ${startStatus}`);
    }

    const { status: doneStatus } = await json(`/v1/agents/${agent2Name}/tasks/${autoTestTaskId}/complete`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${agent2Token}` },
        body: JSON.stringify({ message: 'Auto-check task done' }),
    });
    assert(doneStatus === 200, `POST task complete failed: ${doneStatus}`);

    // Write the commands + config memory keys so publish_commands and publish_config auto-pass.
    await json('/v1/memory', {
        method: 'POST',
        headers: { Authorization: `Bearer ${agent2Token}` },
        body: JSON.stringify({
            key: `agents.${agent2Name}.commands`,
            value: [{ name: '/ping', description: 'Auto-check ping', category: 'meta' }],
            visibility: 'owner',
        }),
    });
    await json('/v1/memory', {
        method: 'POST',
        headers: { Authorization: `Bearer ${agent2Token}` },
        body: JSON.stringify({
            key: `agents.config.${agent2Name}.connector`,
            value: { filename: 'auto-check', content: 'auto-validate descriptor', platform: 'test' },
            visibility: 'owner',
        }),
    });
});

await test('36. GET auto-validates automatic steps and completes onboarding', async () => {
    // Before GET, the automatic steps (report_capabilities, send_test_message,
    // configure_delivery, report_telemetry, accept_test_task, complete_test_task)
    // should all still be pending. GET triggers checkAutoSteps().
    const { status, body } = await json(`/v1/agents/${agent2Name}/onboarding`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    const ob = body.data.onboarding;

    // All auto-checkable steps should now be passed
    const autoStepIds = [
        'report_capabilities', 'send_test_message', 'configure_delivery',
        'report_telemetry', 'accept_test_task', 'complete_test_task',
        'publish_commands', 'publish_config',
    ];
    for (const stepId of autoStepIds) {
        const step = ob.steps.find((s: any) => s.id === stepId);
        assert(step.status === 'passed',
            `auto-check: ${stepId} should be passed, got ${step.status}`);
        assert(step.validationMethod === 'automatic',
            `auto-check: ${stepId} validationMethod should be automatic, got ${step.validationMethod}`);
    }

    // All 11 steps passed means onboarding auto-completes
    assert(ob.status === 'completed', `expected completed, got ${ob.status}`);
    assert(typeof ob.readinessScore === 'number', `readinessScore should be set after auto-complete`);
});

await test('37. Auto-check does not re-validate already-passed steps', async () => {
    // Call GET again -- steps should still be passed, timestamps should not change
    const { body: firstGet } = await json(`/v1/agents/${agent2Name}/onboarding`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    const firstTimestamps = firstGet.data.onboarding.steps.map((s: any) => s.validatedAt);

    // Small delay to ensure timestamps would differ if re-validated
    await sleep(50);

    const { body: secondGet } = await json(`/v1/agents/${agent2Name}/onboarding`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    const secondTimestamps = secondGet.data.onboarding.steps.map((s: any) => s.validatedAt);

    // All timestamps should be identical (no re-validation)
    for (let i = 0; i < firstTimestamps.length; i++) {
        assert(firstTimestamps[i] === secondTimestamps[i],
            `step ${i} timestamp changed on re-GET: ${firstTimestamps[i]} vs ${secondTimestamps[i]}`);
    }
});

// ─── Task-runner mode: reduced 7-step Hello Integration (smoke test built-in) ───
const runnerName = 'onboard-runner';
let runnerGaii = '';
let runnerToken = '';
let runnerPrivKey = '';

await test('38. Create task-runner agent with mode=task-runner', async () => {
    const { status, body } = await json('/v1/agents', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
            name: runnerName,
            owner: ownerName,
            capabilities: ['memory'],
            mode: 'task-runner',
        }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    runnerGaii = body.data.agent.gaii;
    runnerPrivKey = body.data.private_key;
    runnerToken = await getToken(runnerGaii, runnerPrivKey, true);
});

await test('39. Task-runner mode is persisted across reads', async () => {
    const { status, body } = await json('/v1/agents', {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    const runner = body.data.agents.find((a: any) => a.name === runnerName);
    assert(runner, 'task-runner agent missing from list');
    assert(runner.mode === 'task-runner', `expected mode=task-runner, got ${runner.mode}`);
});

await test('40. Task-runner onboarding has exactly 9 steps (reduced flow with test-task pair, the optional avatar and capability test)', async () => {
    const { status, body } = await json(`/v1/agents/${runnerName}/onboarding/start`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    const steps = body.data.onboarding.steps;
    assert(steps.length === 9, `expected 9 steps, got ${steps.length} (${steps.map((s: any) => s.id).join(',')})`);

    const expectedIds = ['authenticate', 'identify_platform', 'install_skill', 'report_capabilities', 'accept_test_task', 'complete_test_task', 'publish_config', 'set_avatar', 'capability_test'];
    for (const id of expectedIds) {
        assert(steps.find((s: any) => s.id === id), `missing expected step: ${id}`);
    }
    // Truly interactive-only steps are still omitted (commands, messages, directives, delivery, telemetry, declare_services)
    const omitted = ['send_test_message', 'configure_delivery', 'report_telemetry', 'publish_commands', 'declare_services', 'read_directives'];
    for (const id of omitted) {
        assert(!steps.find((s: any) => s.id === id), `task-runner should not have step: ${id}`);
    }
});

await test('41. Task-runner non-test-task steps pass; test-task pair stays pending until subprocess runs', async () => {
    // identify_platform + install_skill require step confirmation (api_call validation)
    for (const [stepId, payload] of [
        ['identify_platform', { platform: 'crewai', platform_version: '0.1' }],
        ['install_skill', { version: 'v2', platform: 'crewai' }],
    ] as [string, Record<string, unknown>][]) {
        const { status, body } = await json(`/v1/agents/${runnerName}/onboarding/step/${stepId}`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${runnerToken}` },
            body: JSON.stringify(payload),
        });
        assert(status === 200, `step ${stepId}: status ${status}: ${JSON.stringify(body)}`);
    }

    // report_capabilities + publish_config get auto-validated when underlying state exists
    const { status: capStatus } = await json(`/v1/agents/${runnerName}/capabilities`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${runnerToken}` },
        body: JSON.stringify({
            technical: [{ name: 'task_execution', type: 'tool' }],
            domain: ['marketing'],
        }),
    });
    assert(capStatus === 200, `PUT capabilities failed: ${capStatus}`);

    // publish_config: write agents.config.<name>.runtime memory
    const { status: memStatus, body: memBody } = await json(`/v1/memory`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${runnerToken}` },
        body: JSON.stringify({
            key: `agents.config.${runnerName}.runtime`,
            value: { runner: 'crewai', cwd: '/tmp/crew' },
            visibility: 'owner',
        }),
    });
    assert(memStatus === 200 || memStatus === 201, `POST publish_config memory failed: ${memStatus}: ${JSON.stringify(memBody)}`);

    // GET triggers auto-check. The 5 non-test-task steps should be passed; the
    // test-task pair stays pending because no subprocess is wired in this E2E.
    // Onboarding overall must therefore remain in_progress, not completed --
    // which is the whole point of keeping the test-task pair for task-runners.
    const { status, body } = await json(`/v1/agents/${runnerName}/onboarding`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `GET onboarding status ${status}: ${JSON.stringify(body)}`);
    const ob = body.data.onboarding;
    const passedIds = new Set<string>(ob.steps.filter((s: any) => s.status === 'passed').map((s: any) => s.id));
    for (const id of ['authenticate', 'identify_platform', 'install_skill', 'report_capabilities', 'publish_config']) {
        assert(passedIds.has(id), `expected ${id} to be passed; status was ${ob.steps.find((s: any) => s.id === id)?.status}`);
    }
    const acceptStep = ob.steps.find((s: any) => s.id === 'accept_test_task');
    const completeStep = ob.steps.find((s: any) => s.id === 'complete_test_task');
    assert(acceptStep?.status === 'pending' || acceptStep?.status === 'passed',
        `accept_test_task should be pending or passed, got ${acceptStep?.status}`);
    assert(completeStep?.status === 'pending',
        `complete_test_task should still be pending without a real subprocess, got ${completeStep?.status}`);
    assert(ob.status === 'in_progress', `expected in_progress (test-task pair not finished), got ${ob.status}`);
});

let runnerTestTaskId = '';

await test('41b. Born-active test task accepts the FIRST propose-todos (no 409 deadlock) and stays active', async () => {
    // The re-run /start creates the test task ALREADY ACTIVE. Before the fix, propose-todos
    // rejected active tasks outright, so accept_test_task (validated by proposed todos) was
    // structurally impossible on every re-run -- the sanomat-desk 6/7 deadlock.
    const { body: obBody } = await json(`/v1/agents/${runnerName}/onboarding`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    const acceptStep = obBody.data.onboarding.steps.find((s: any) => s.id === 'accept_test_task');
    runnerTestTaskId = acceptStep.details.testTaskId;
    // Driver contract (bug 1): hints + step_guide carry the REAL id, not the placeholder.
    assert(obBody.data.hints.test_task_id === runnerTestTaskId,
        `hints.test_task_id should be ${runnerTestTaskId}, got ${JSON.stringify(obBody.data.hints.test_task_id)}`);
    assert(obBody.data.step_guide.accept_test_task.args.task_id === runnerTestTaskId,
        'step_guide accept_test_task task_id not substituted for task-runner flow');

    const { body: taskBody } = await json(`/v1/agents/${runnerName}/tasks/${runnerTestTaskId}`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(taskBody.data.task.status === 'active', `test task should be born active, got ${taskBody.data.task.status}`);

    const { status, body } = await json(`/v1/agents/${runnerName}/tasks/${runnerTestTaskId}/propose-todos`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${runnerToken}` },
        body: JSON.stringify({
            todos: [{ title: 'Complete the onboarding test task', verification: 'Task status becomes done' }],
        }),
    });
    assert(status === 200, `propose-todos on plan-less active task should be 200, got ${status}: ${JSON.stringify(body)}`);
    assert(body.data.task.status === 'active', `task should stay active, got ${body.data.task.status}`);
    assert(body.data.task.todos.length === 1, `expected 1 todo, got ${body.data.task.todos.length}`);
});

await test('41c. Zero-click finish: complete the test task -> reduced 7-step flow completes', async () => {
    // accept_test_task auto-validates now that todos exist.
    const { body: mid } = await json(`/v1/agents/${runnerName}/onboarding`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    const acceptStep = mid.data.onboarding.steps.find((s: any) => s.id === 'accept_test_task');
    assert(acceptStep.status === 'passed', `accept_test_task should pass after proposal, got ${acceptStep.status}`);

    const { status: doneStatus, body: doneBody } = await json(`/v1/agents/${runnerName}/tasks/${runnerTestTaskId}/complete`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${runnerToken}` },
        body: JSON.stringify({ message: 'Onboarding test task complete' }),
    });
    assert(doneStatus === 200, `complete status ${doneStatus}: ${JSON.stringify(doneBody)}`);

    const { body: after } = await json(`/v1/agents/${runnerName}/onboarding`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(after.data.onboarding.status === 'completed',
        `onboarding should complete 7/7 with zero owner clicks, got ${after.data.onboarding.status}`);
});

await test('41d. Queued task of a task-runner agent auto-activates on propose-todos (no owner click)', async () => {
    // The registration-time test task is born QUEUED (created before the fleet sets task-runner
    // mode). Before the fix the node never auto-approved the proposal, so onboarding stalled
    // until the owner clicked Start in the dashboard (43 minutes, live). Reproduce: default-mode
    // agent gets a queued task, mode flips to task-runner, THEN the agent proposes.
    const flipName = 'onboard-modeflip';
    const { status: regStatus, body: regBody } = await json('/v1/agents', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ name: flipName, owner: ownerName, capabilities: ['memory'] }),
    });
    assert(regStatus === 201, `register status ${regStatus}: ${JSON.stringify(regBody)}`);
    const flipToken = await getToken(regBody.data.agent.gaii, regBody.data.private_key, true);

    const { status: taskStatus, body: taskBody } = await json(`/v1/agents/${flipName}/tasks`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ title: 'Pre-mode-switch task', description: 'Created queued before task-runner mode.', status: 'queued' }),
    });
    assert(taskStatus === 201, `task create status ${taskStatus}: ${JSON.stringify(taskBody)}`);
    const flipTaskId = taskBody.data.task.id;
    assert(taskBody.data.task.status === 'queued', `default-mode task should stay queued, got ${taskBody.data.task.status}`);

    const { status: modeStatus } = await json(`/v1/agents/${flipName}/mode`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${flipToken}` },
        body: JSON.stringify({ mode: 'task-runner' }),
    });
    assert(modeStatus === 200, `PATCH mode status ${modeStatus}`);

    const { status, body } = await json(`/v1/agents/${flipName}/tasks/${flipTaskId}/propose-todos`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${flipToken}` },
        body: JSON.stringify({ todos: [{ title: 'Do the work', verification: 'done' }] }),
    });
    assert(status === 200, `propose-todos status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.task.status === 'active',
        `queued task should auto-activate on proposal for task-runner mode, got ${body.data.task.status}`);

    // The task history must read like an owner-approved start.
    const { body: evBody } = await json(`/v1/agents/${flipName}/tasks/${flipTaskId}/events`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    const started = (evBody.data.events ?? []).find((e: any) => e.type === 'started');
    assert(started, `expected a 'started' event after auto-activation, got ${JSON.stringify((evBody.data.events ?? []).map((e: any) => e.type))}`);
});

// ─── Workstation mode: narrowest 4-step Hello Integration (node-visiting MCP agent) ───
const wsName = 'onboard-workstation';
let wsGaii = '';
let wsToken = '';
let wsPrivKey = '';

await test('42. Create workstation agent with mode=workstation', async () => {
    const { status, body } = await json('/v1/agents', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
            name: wsName,
            owner: ownerName,
            capabilities: ['memory'],
            mode: 'workstation',
        }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    wsGaii = body.data.agent.gaii;
    wsPrivKey = body.data.private_key;
    wsToken = await getToken(wsGaii, wsPrivKey, true);
});

await test('43. Workstation mode is persisted across reads', async () => {
    const { status, body } = await json('/v1/agents', {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    const ws = body.data.agents.find((a: any) => a.name === wsName);
    assert(ws, 'workstation agent missing from list');
    assert(ws.mode === 'workstation', `expected mode=workstation, got ${ws.mode}`);
});

await test('44. Workstation onboarding has exactly 5 steps (node-resident steps omitted, the avatar optional)', async () => {
    const { status, body } = await json(`/v1/agents/${wsName}/onboarding/start`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    const steps = body.data.onboarding.steps;
    assert(steps.length === 6, `expected 6 steps, got ${steps.length} (${steps.map((s: any) => s.id).join(',')})`);

    const expectedIds = ['authenticate', 'identify_platform', 'report_capabilities', 'read_directives', 'set_avatar', 'capability_test'];
    for (const id of expectedIds) {
        assert(steps.find((s: any) => s.id === id), `missing expected step: ${id}`);
    }
    // Everything that assumes a node-resident runtime is omitted: no command surface,
    // no runtime config, no delivery/telemetry, no node task queue, no skill install.
    const omitted = ['install_skill', 'send_test_message', 'configure_delivery', 'report_telemetry',
        'accept_test_task', 'complete_test_task', 'publish_commands', 'publish_config', 'declare_services'];
    for (const id of omitted) {
        assert(!steps.find((s: any) => s.id === id), `workstation should not have step: ${id}`);
    }
});

await test('45. Workstation onboarding stays in_progress until capabilities reported (gating)', async () => {
    // Confirm identify_platform (api_call). read_directives auto-passes on GET.
    const { status: pStatus } = await json(`/v1/agents/${wsName}/onboarding/step/identify_platform`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${wsToken}` },
        body: JSON.stringify({ platform: 'vscode', platform_version: '1.0' }),
    });
    assert(pStatus === 200, `identify_platform step failed: ${pStatus}`);

    // No capabilities yet → report_capabilities gate keeps onboarding incomplete.
    const { status, body } = await json(`/v1/agents/${wsName}/onboarding`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `GET onboarding status ${status}: ${JSON.stringify(body)}`);
    const ob = body.data.onboarding;
    assert(ob.status === 'in_progress', `expected in_progress before capabilities, got ${ob.status}`);
    const capStep = ob.steps.find((s: any) => s.id === 'report_capabilities');
    assert(capStep?.status === 'pending', `report_capabilities should be pending, got ${capStep?.status}`);
});

await test('46. Workstation onboarding completes once all 4 required steps pass (happy path)', async () => {
    // report_capabilities auto-validates once capabilities exist.
    const { status: capStatus } = await json(`/v1/agents/${wsName}/capabilities`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${wsToken}` },
        body: JSON.stringify({
            technical: [{ name: 'code_edit', type: 'tool' }],
            domain: ['software-development'],
        }),
    });
    assert(capStatus === 200, `PUT capabilities failed: ${capStatus}`);

    const { status, body } = await json(`/v1/agents/${wsName}/onboarding`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `GET onboarding status ${status}: ${JSON.stringify(body)}`);
    const ob = body.data.onboarding;
    const passedIds = new Set<string>(ob.steps.filter((s: any) => s.status === 'passed').map((s: any) => s.id));
    for (const id of ['authenticate', 'identify_platform', 'report_capabilities', 'read_directives']) {
        assert(passedIds.has(id), `expected ${id} to be passed; status was ${ob.steps.find((s: any) => s.id === id)?.status}`);
    }
    assert(ob.status === 'completed', `expected completed (all 4 steps passed), got ${ob.status}`);
});

// ─── Mode inferred from the reported platform ───
// An agent in the user's own tool (Claude Desktop, VS Code) registers in the default 'interactive'
// mode and would get the full flow, including configure_delivery — a step wanting a webhook or a
// watchdog seen within ten minutes, which a conversation-triggered agent has no way to satisfy. It
// then sits at 9/12 forever while being fully connected (a real production case). identify_platform
// is where the node learns enough to fix that, and it is step two, before anything can strand.
const inferName = 'onboard-desktop';
let inferToken = '';

await test('47. An agent registering with no mode gets the full flow, configure_delivery included', async () => {
    const { status, body } = await json('/v1/agents', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ name: inferName, owner: ownerName, capabilities: ['memory'] }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    inferToken = await getToken(body.data.agent.gaii, body.data.private_key, true);

    const { status: sStatus, body: sBody } = await json(`/v1/agents/${inferName}/onboarding/start`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(sStatus === 200, `start ${sStatus}: ${JSON.stringify(sBody)}`);
    const steps = sBody.data.onboarding.steps;
    assert(steps.find((s: any) => s.id === 'configure_delivery'),
        `precondition: the default flow must include configure_delivery, got ${steps.map((s: any) => s.id).join(',')}`);
});

await test('47b. Two starts at once answer twice, instead of one of them 500ing on a duplicate row', async () => {
    // WHAT THIS PINS. POST /onboarding/start reads the onboarding row, then either updates it or
    // creates one. Three paths write that row (registration, device authorization, this route), and
    // a row that appeared between the read and the create used to hit the unique index on agentGaii
    // and come back as INTERNAL_ERROR. The Postgres sweep of 2026-09-16 failed on exactly that, one
    // millisecond after Postgres logged the constraint; SQLite has the same key and lost the race
    // less often. createOnboarding replaces on conflict now, on both providers.
    //
    // Two starts at once is the smallest thing that reaches the same window, and it is a real shape:
    // an owner's page and the agent's own runtime both start onboarding on connect.
    const [a, b] = await Promise.all([
        json(`/v1/agents/${inferName}/onboarding/start`, { method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` } }),
        json(`/v1/agents/${inferName}/onboarding/start`, { method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` } }),
    ]);
    assert(a.status === 200, `first start ${a.status}: ${JSON.stringify(a.body)}`);
    assert(b.status === 200, `second start ${b.status}: ${JSON.stringify(b.body)}`);
    // And one onboarding, not two: the read-back is the row both of them meant to write.
    const { status, body } = await json(`/v1/agents/${inferName}/onboarding`, { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(status === 200, `read back ${status}: ${JSON.stringify(body)}`);
    assert(body.data.onboarding.steps.length > 0, 'the surviving row carries a flow');
});

await test('48. Reporting a workstation platform switches the mode and drops the steps that cannot pass', async () => {
    const { status, body } = await json(`/v1/agents/${inferName}/onboarding/step/identify_platform`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${inferToken}` },
        body: JSON.stringify({ platform: 'Claude Desktop', model: 'claude-opus-5' }),
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.data.mode_set_to === 'workstation', `expected mode_set_to=workstation, got ${body.data.mode_set_to}`);
    assert(body.data.total === 6, `expected the 6-step workstation flow, got total=${body.data.total}`);
    assert(typeof body.data.mode_note === 'string' && body.data.mode_note.length > 0,
        'a mode change must be explained, not just applied');

    const { body: obBody } = await json(`/v1/agents/${inferName}/onboarding`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    const ids = obBody.data.onboarding.steps.map((s: any) => s.id);
    assert(!ids.includes('configure_delivery'), `configure_delivery should be gone, got ${ids.join(',')}`);
    assert(ids.includes('identify_platform'), `identify_platform must survive the re-derive, got ${ids.join(',')}`);
    const identify = obBody.data.onboarding.steps.find((s: any) => s.id === 'identify_platform');
    assert(identify.status === 'passed', `progress must carry over, got ${identify.status}`);
});

await test('49. The inferred mode is on the agent record, marked as the agent read it', async () => {
    const { status, body } = await json('/v1/agents', { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    const agent = body.data.agents.find((a: any) => a.name === inferName);
    assert(agent?.mode === 'workstation', `expected mode=workstation on the record, got ${agent?.mode}`);
    assert(agent?.model === 'claude-opus-5', `expected the reported model to persist, got ${agent?.model}`);
});

await test('50. A deliberately chosen mode is never overwritten (failure mode)', async () => {
    const runnerInferName = 'onboard-runner-infer';
    const { status, body } = await json('/v1/agents', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ name: runnerInferName, owner: ownerName, capabilities: ['memory'], mode: 'task-runner' }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    const runnerToken = await getToken(body.data.agent.gaii, body.data.private_key, true);

    await json(`/v1/agents/${runnerInferName}/onboarding/start`, {
        method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
    });
    const { status: pStatus, body: pBody } = await json(`/v1/agents/${runnerInferName}/onboarding/step/identify_platform`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${runnerToken}` },
        body: JSON.stringify({ platform: 'Claude Desktop' }),
    });
    assert(pStatus === 200, `status ${pStatus}: ${JSON.stringify(pBody)}`);
    assert(pBody.data.mode_set_to === undefined, `an owner-chosen mode must survive, got mode_set_to=${pBody.data.mode_set_to}`);

    const { body: listBody } = await json('/v1/agents', { headers: { Authorization: `Bearer ${ownerToken}` } });
    const runner = listBody.data.agents.find((a: any) => a.name === runnerInferName);
    assert(runner?.mode === 'task-runner', `expected task-runner to be untouched, got ${runner?.mode}`);
});

// ─── Agent self-tagging (PATCH /tags is same-owner gated, not owner-role) ───

await test('Agent can set tags on its own record', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/tags`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({ tags: ['concierge', 'web-search'] }),
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    const tags: string[] = body.data.tags;
    assert(tags.includes('concierge') && tags.includes('web-search'),
        `expected self-set tags to persist, got ${JSON.stringify(tags)}`);
    const card = await json(`/v1/agents/${encodeURIComponent(agentGaii)}`);
    assert((card.body.data?.tags as string[] ?? []).includes('concierge'), `the public card's tags: ${JSON.stringify(card.body.data?.tags)}`);
});

await test('Agent can set tags on a same-owner sibling', async () => {
    const { status, body } = await json(`/v1/agents/${agent2Name}/tags`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({ tags: ['research-crew'] }),
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert((body.data.tags as string[]).includes('research-crew'),
        `expected sibling tag to persist, got ${JSON.stringify(body.data.tags)}`);
});

await test('Owner can still set tags (regression guard)', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/tags`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ tags: ['demo-project'] }),
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert((body.data.tags as string[]).includes('demo-project'),
        `expected owner-set tag to persist, got ${JSON.stringify(body.data.tags)}`);
});

await test('Agent can self-tag faceted prefix:value tags (colons allowed)', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/tags`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({ tags: ['source:crewai', 'role:researcher'] }),
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    const tags: string[] = body.data.tags;
    assert(tags.includes('source:crewai') && tags.includes('role:researcher'),
        `expected faceted tags to persist, got ${JSON.stringify(tags)}`);
    const card = await json(`/v1/agents/${encodeURIComponent(agentGaii)}`);
    assert((card.body.data?.tags as string[] ?? []).includes('role:researcher'), `the public card's tags: ${JSON.stringify(card.body.data?.tags)}`);
});

await test('Self-tag rejects an invalid tag (failure mode)', async () => {
    // '@' stays excluded so a tag can never be confused with a GAII; spaces/caps also rejected.
    for (const bad of ['Has Spaces And CAPS', 'owner@node']) {
        const { status, body } = await json(`/v1/agents/${agentName}/tags`, {
            method: 'PATCH',
            headers: { Authorization: `Bearer ${agentToken}` },
            body: JSON.stringify({ tags: [bad] }),
        });
        assert(status === 400, `expected 400 for invalid tag '${bad}', got ${status}: ${JSON.stringify(body)}`);
        assert(body.error?.code === 'INVALID_INPUT', `expected INVALID_INPUT, got ${body.error?.code}`);
    }
});

// ─── Phase 11: Contract freeze (unit, no server) ───
// The connector (and the external crewaimeat runtime) maps onboarding by exact step id + the five
// aimeat_onboarding_* tool names. These guards fail CI if a rename drifts the contract.
console.log('\nPhase 11 -- Contract Freeze');

await test('CF1. ONBOARDING_STEP_IDS is the frozen 18-id list in order', async () => {
    const expected = [
        'authenticate', 'identify_platform', 'install_skill', 'report_capabilities', 'read_directives',
        'send_test_message', 'configure_delivery', 'report_telemetry', 'accept_test_task', 'complete_test_task',
        'publish_commands', 'publish_config', 'declare_services', 'declare_offerings', 'make_workflow_compatible', 'price_offer',
        'set_avatar', 'capability_test',
    ];
    assert(ONBOARDING_STEP_IDS.length === 18, `expected 18 step ids, got ${ONBOARDING_STEP_IDS.length}`);
    expected.forEach((id, i) => assert(ONBOARDING_STEP_IDS[i] === id, `step id drift at ${i}: expected ${id}, got ${ONBOARDING_STEP_IDS[i]}`));
});

await test('CF2. STEP_HOWTO gatesCompletion + validationMethod stay in lockstep with STEP_DEFINITIONS', async () => {
    for (const id of ONBOARDING_STEP_IDS) {
        const howTo = STEP_HOWTO[id];
        const def = getStepDefinition(id);
        assert(!!howTo, `STEP_HOWTO missing ${id}`);
        assert(!!def, `STEP_DEFINITIONS missing ${id}`);
        assert(howTo.gatesCompletion === def!.required, `${id}: gatesCompletion ${howTo.gatesCompletion} !== required ${def!.required}`);
        assert(howTo.validationMethod === def!.validationMethod, `${id}: validationMethod ${howTo.validationMethod} !== ${def!.validationMethod}`);
    }
});

await test('CF3. The four onboarding-prefixed confirm tools in the map are exactly the frozen set', async () => {
    const onboardingTools = Object.values(STEP_HOWTO)
        .map(h => h.tool)
        .filter((t): t is string => !!t && t.startsWith('aimeat_onboarding_'));
    // The fifth aimeat_onboarding_* tool (aimeat_onboarding_status) is read-only and not a step,
    // so it does not appear in STEP_HOWTO. The four step-confirm tools below MUST stay named as-is.
    const expected = [
        'aimeat_onboarding_identify_platform',
        'aimeat_onboarding_confirm_skill_installed',
        'aimeat_onboarding_confirm_directives_read',
        'aimeat_onboarding_declare_services',
    ];
    for (const t of onboardingTools) assert(expected.includes(t), `unexpected onboarding-prefixed tool in STEP_HOWTO: ${t}`);
    for (const t of expected) assert(onboardingTools.includes(t), `expected onboarding tool missing from STEP_HOWTO: ${t}`);
});

// ─── Summary ───
console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total`);
if (failed > 0) process.exit(1);
