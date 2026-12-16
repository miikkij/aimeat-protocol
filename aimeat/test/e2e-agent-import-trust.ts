/**
 * @file test/e2e-agent-import-trust.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description POST /v1/agents/import caps the trust score a bundle carries at 50, the score a new
 *   agent starts with (routes/agents/management.ts; Lifecycle Central decision of 2026-12-16, an
 *   imported agent starts with a trust score of at most 50; security review portion 19).
 *
 *   WHAT THIS PROVES. A bundle that says 65 is stored at 50: the import answer and the owner's agent
 *   list both read 50 (red before: 65). USE KEPT: a bundle under the cap keeps its score (40 stays 40),
 *   a negative one starts at 0, and another owner's import naming alice is refused with nothing made.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=agent-import-trust
 * @version-history
 *   2026-12-16 — The cross-owner refusal is held in a variable before expectRefusal, so the denial
 *     coverage gate reads it, and is followed by a read of alice's own agent list.
 *   2026-12-16 — Initial (security review portion 19).
 */
import { registerOwner } from './helpers/owner-login.js';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';

const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

console.log('\n=== An imported agent starts with a trust score of at most 50 ===\n');

const RUN = Date.now().toString(36);
const alice = await registerOwner(BASE, `aliceit${RUN}`);
const bob = await registerOwner(BASE, `bobit${RUN}`);
const authOf = (token: string) => ({ Authorization: `Bearer ${token}` });

/** Import a bundle naming `name` for alice with `trust`; answers the import answer. */
const importAgent = (token: string, name: string, trust: unknown) => json('/v1/agents/import', {
    method: 'POST', headers: authOf(token), body: JSON.stringify({ agent: { name, owner: alice.name, trust_score: trust } }),
});
/** The stored score of alice's agent `name`, as her agent list reads it. */
async function storedTrust(name: string): Promise<number | undefined> {
    const list = await json('/v1/agents', { headers: authOf(alice.token) });
    assert(list.status === 200, `list ${list.status}`);
    return (list.body.data.agents as any[]).find(a => a.name === name)?.trust_score;
}

await test('a bundle that carries 65 is stored at 50', async () => {
    const r = await importAgent(alice.token, `it-high-${RUN}`, 65);
    assert(r.status === 201, `import ${r.status}: ${JSON.stringify(r.body?.error)}`);
    assert(r.body.data.agent.trust_score === 50, `the answer says 50, got ${r.body.data.agent.trust_score}`);
    assert(await storedTrust(`it-high-${RUN}`) === 50, `the stored score is 50, got ${await storedTrust(`it-high-${RUN}`)}`);
});

await test('use kept: a bundle under the cap keeps its score, and a negative one starts at 0', async () => {
    const low = await importAgent(alice.token, `it-low-${RUN}`, 40);
    assert(low.status === 201 && low.body.data.agent.trust_score === 40, `40 stays 40: ${low.status} ${low.body?.data?.agent?.trust_score}`);
    assert(await storedTrust(`it-low-${RUN}`) === 40, 'and is stored at 40');
    const negative = await importAgent(alice.token, `it-neg-${RUN}`, -5);
    assert(negative.status === 201 && await storedTrust(`it-neg-${RUN}`) === 0, 'a negative score starts at 0');
});

await test('another owner cannot import an agent into alice\'s account, and nothing is made', async () => {
    const refused = await importAgent(bob.token, `it-bob-${RUN}`, 10);
    expectRefusal(refused, 403, 'ACCESS_DENIED');
    assert((await json(`/v1/agents/${encodeURIComponent(`it-bob-${RUN}#${alice.name}@${NODE_ID}`)}`)).status === 404, 'no agent was made under alice');
    // Read back as alice: her own agent list has no agent of that name.
    assert(await storedTrust(`it-bob-${RUN}`) === undefined, 'alice\'s agent list has no agent bob tried to import');
});

finish();
