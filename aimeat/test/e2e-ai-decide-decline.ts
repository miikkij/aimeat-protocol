/**
 * @file test/e2e-ai-decide-decline.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An agent proposes a decision rule and the owner declines it (routes/ai-decide-rules.ts,
 *   services/decide/rules.ts declineRuleProposal). Rule 2b: the decline is the step that delivers, and
 *   the reads after it show that no rule exists and that a later approval finds nothing.
 *
 *   WHAT IS PROVEN. The proposal waits on the owner's open-items list and creates no rule. The
 *   proposing agent is refused the decline (403), another owner gets 404, and after each refusal the
 *   proposal is still open. The owner's decline closes the item; the rule reads 404, and a later
 *   approval answers 404 and still creates nothing.
 *
 *   It runs on the runner's node: nothing here reaches the decision provider, so the stub that
 *   e2e-ai-decide starts for itself is not needed.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=ai-decide-decline
 * @version-history
 *   2026-12-14 — Initial, moved out of e2e-ai-decide.ts (8c), which is past the 800-line limit (Rule 2b,
 *     stub scan round 2 B2).
 */
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { connectAgentByDevice } from './helpers/agent-device.js';

const STAMP = Date.now().toString(36);
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const RULE = {
    id: 'refund-no', title: 'Refund every time', use: 'agent',
    decides: 'whether a refund goes out without a person',
    sends: ['draft', 'question'],
    questions: { good: { type: 'noul', instructions: 'The draft answers the question fully and politely.' } },
    thresholds: { good: 0.5 },
    bands: { act: 0.85, ask: 0.5 },
    gate: false,
    sample: { draft: 'Thank you, the refund is on its way.', question: 'Where is my refund?' },
};

let A: RegisteredOwner;
let B: RegisteredOwner;
let agentAi = '';
let proposalId = '';

const openIds = async (): Promise<string[]> => ((await json('/v1/open-items', { headers: auth(A.token) })).body.data.items ?? [])
    .filter((i: any) => i.object?.type === 'decision-rule-proposal').map((i: any) => i.object.id as string);
const ruleStatus = async (): Promise<number> => (await json(`/v1/ai/decide/rules/${RULE.id}`, { headers: auth(A.token) })).status;
const decline = (token: string) => json(`/v1/ai/decide/rule-proposals/${proposalId}/decline`, { method: 'POST', headers: auth(token), body: '{}' });

console.log('\n=== A decision rule proposal, declined ===\n');

await test('setup: two owners, and an agent of the first holding ai:use proposes a rule', async () => {
    await registerOwner(BASE, `dcop${STAMP}`);   // the node's operator, so A and B are plain owners
    A = await registerOwner(BASE, `dca${STAMP}`);
    B = await registerOwner(BASE, `dcb${STAMP}`);
    agentAi = (await connectAgentByDevice(BASE, { owner: A.name, ownerToken: A.token, name: `dcbot${STAMP}`, scopes: ['ai:use', 'memory:read'] })).token;
    const r = await json('/v1/ai/decide/rule-proposals', {
        method: 'POST', headers: auth(agentAi), body: JSON.stringify({ rule: RULE, reason: 'A rule the owner will say no to.' }),
    });
    assert(r.status === 202 && typeof r.body.data.proposal_id === 'string', `propose ${r.status} ${JSON.stringify(r.body.error)}`);
    proposalId = r.body.data.proposal_id;
    assert((await openIds()).includes(proposalId), 'the proposal waits on the owner\'s list');
    assert(await ruleStatus() === 404, 'no rule exists before a decision');
});

await test('the proposing agent and another owner cannot decline it, and the proposal stays open', async () => {
    const byAgent = await decline(agentAi);
    assert(byAgent.status === 403, `the proposing agent's decline, got ${byAgent.status} ${JSON.stringify(byAgent.body.error)}`);
    expectRefusal(byAgent, 403, 'ACCESS_DENIED');
    const other = await decline(B.token);
    assert(other.status === 404, `another owner, got ${other.status}`);
    assert((await openIds()).includes(proposalId), 'the refused declines left the proposal open');
    assert(await ruleStatus() === 404, 'and created no rule');
});

await test('the owner declines: the item closes, no rule exists, and a later approval finds nothing', async () => {
    const no = await decline(A.token);
    assert(no.status === 200 && no.body.data.declined === true, `decline ${no.status} ${JSON.stringify(no.body.error ?? no.body.data)}`);
    assert(!(await openIds()).includes(proposalId), 'the item is closed');
    assert(await ruleStatus() === 404, 'no rule exists after the decline');
    const late = await json(`/v1/ai/decide/rule-proposals/${proposalId}/approve`, { method: 'POST', headers: auth(A.token), body: '{}' });
    assert(late.status === 404, `a later approve finds nothing, got ${late.status}`);
    assert(await ruleStatus() === 404, 'still no rule after the late approve');
    const again = await decline(A.token);
    assert(again.status === 404, `a second decline finds nothing, got ${again.status}`);
});

finish();
