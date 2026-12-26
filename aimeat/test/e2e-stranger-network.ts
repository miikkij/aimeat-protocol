/**
 * @file test/e2e-stranger-network.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a stranger is told of the closed things of area "network": exactly what they are told of
 *   things that do not exist, over REST and MCP. The kinds are test/helpers/stranger/kinds-network.ts, the
 *   method is test/helpers/stranger/kind.ts and test/e2e-stranger-answers.ts.
 *
 *   Carol's agent here holds the words of the outside accounts and the attached servers too: without them
 *   those tools are not in its list, and a tool that is not offered is not asked.
 *   PORTS (scripts/lib/e2e-ports.ts locks them for this suite; test/helpers/stranger/kinds-network-2.ts binds them): the
 *   connection provider on 28388 and suitePort(32600, BASE).
 * @structure one test per kind · the routes another AIMEAT signs · an MCP client's consent · trust figures · alice's own writes
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-stranger-network
 *   STRANGER_KINDS=<name>,<name> keeps to those kinds while developing.
 * @version-history
 *   2026-12-26 -- Initial (consumer accounts phase 3).
 */
import { createHash, randomUUID } from 'node:crypto';
import { assert, BASE, finish, test } from './helpers/harness.js';
import { makeAgent, openSession } from './helpers/mcp-session.js';
import { contract, operationsUnder, restPairs, told, toolsOf } from './helpers/stranger-pairs.js';
import { askKinds, askWritesAsOwner } from './helpers/stranger/kind.js';
import { networkKinds } from './helpers/stranger/kinds-network.js';
import { openWorld, STRANGER_SCOPES } from './helpers/stranger/world.js';

console.log('\n=== What a stranger is told of a closed thing and of a made-up one: network ===\n');

const w = await openWorld('sn');
// An agent holds at most 50 words, so the ones no tool of this area asks are left out.
const other = /^(skills|cortex|finance|company|packages|workflow|task|knowledge|provenance|signals):/;
w.carolAgent = await makeAgent(BASE, w.carol, [...STRANGER_SCOPES.filter((s) => !other.test(s)), 'connections:read', 'connections:write', 'connections:use',
    'connections:read-through', 'connections:read-as-owner', 'mcp:read', 'mcp:manage', 'secrets:share', 'account:security']);
w.carolMcp = await openSession(BASE, w.carolAgent.token);
w.tools = await toolsOf(w.carolMcp);

await test('The stranger\'s agent is offered every tool the kinds of this area ask', () => {
    const offered = new Set(w.tools.map((t) => t.name));
    const missing = ['aimeat_connection_replies', 'aimeat_connection_waiting', 'aimeat_mail_read', 'aimeat_files_get', 'aimeat_mcp_tools', 'aimeat_mcp_call', 'aimeat_mcp_detach',
        'aimeat_mcp_grant_set', 'aimeat_secret_delete', 'aimeat_secret_share_get', 'aimeat_network_agreement', 'aimeat_access_request', 'aimeat_ecosystem_app_revoke'].filter((n) => !offered.has(n));
    assert(missing.length === 0, `not offered, so not asked: ${missing.join(', ')}`);
});

/** The questions outside the kinds. They need what the kinds made. */
async function askTheRest(): Promise<void> {
    await test('A caller without a signature cannot tell a thing of alice\'s apart where another AIMEAT signs', async () => {
        const publication = `closed-${w.S}`;
        await w.post('/v1/publications', w.alice.token, { id: publication, title: `Closed ${w.word}` });
        const computer = w.memo.get('backupComputer')!;
        const pkg = w.memo.get('farPackage')!;
        const things: Array<{ prefix: string; real: string; made: string; params: (id: string) => Record<string, string> }> = [
            { prefix: '/v1/backup-computers/{owner}/', real: computer, made: randomUUID(), params: (id) => ({ owner: w.alice.name, id }) },
            { prefix: '/v1/federation/publications/{owner}/', real: publication, made: `nosuch-${w.S}`, params: (id) => ({ owner: w.alice.name, id }) },
            { prefix: '/v1/federation/package-sales/{groupId}/', real: pkg, made: pkg.replace('closed-far', 'nosuch-far'), params: (id) => ({ groupId: id, nodeId: 'node-x', order: 'order-x' }) },
            { prefix: '/v1/federation/package-claims/{groupId}', real: pkg, made: pkg.replace('closed-far', 'nosuch-far'), params: (id) => ({ groupId: id }) },
        ];
        for (const t of things) {
            assert(t.real !== t.made, `two ids to compare: ${t.real}`);
            const ops = operationsUnder(contract(), (p) => p.startsWith(t.prefix));
            assert(ops.length > 0, `the contract has operations under ${t.prefix}`);
            for (const token of [undefined, w.bob.token]) {
                const diffs = await restPairs(ops, { real: t.real, made: t.made, params: t.params, ...(token ? { token } : {}) });
                assert(diffs.length === 0, `${token ? 'bob' : 'signed out'}, ${t.prefix}: ${told(diffs)}`);
            }
        }
    });

    await test('An MCP client\'s consent: alice\'s own agent is accepted, and a name she has no agent under is not', async () => {
        const consent = (gaii: string) => w.send('/v1/mcp/authorize-consent', undefined, {
            client_id: w.memo.get('oauthClient'), redirect_uri: 'http://localhost:9913/x', gaii, owner_token: w.alice.token,
            code_challenge: createHash('sha256').update('x').digest('base64url'), code_challenge_method: 'S256',
        });
        const made = await consent(`nosuch${w.S}#${w.aliceAt}`);
        assert(made.status === 400 && made.body?.error_description === 'Agent not found', `a made-up agent: ${made.status} ${JSON.stringify(made.body)}`);
        const real = await consent(w.aliceAgent.gaii);
        assert(real.status === 200 && JSON.stringify(real.body).includes('code='), `her own agent: ${real.status} ${JSON.stringify(real.body)}`);
    });

    await test('The public trust figures count an unlisted agent for its owner and not for a stranger', async () => {
        const count = async (token?: string): Promise<number> => (await w.get(`/v1/owners/${w.alice.name}@${w.nodeId}/trust`, token)).body?.data?.agents;
        const [own, bob, out] = [await count(w.alice.token), await count(w.bob.token), await count()];
        // Alice has the unlisted agent and the listed one her registration made.
        assert(own === 2 && bob === 1 && out === 1, `alice ${own}, bob ${bob}, signed out ${out}`);
    });
}

await askKinds(w, networkKinds);
// Left out while STRANGER_KINDS keeps to a few kinds.
if (!process.env.STRANGER_KINDS) await askTheRest();
await askWritesAsOwner(w, networkKinds);

finish();
