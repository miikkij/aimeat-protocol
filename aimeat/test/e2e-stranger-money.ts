/**
 * @file test/e2e-stranger-money.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a stranger is told of the closed things of area "money": exactly what they are told of
 *   things that do not exist, over REST and MCP. The kinds are test/helpers/stranger/kinds-money.ts, the
 *   method is test/helpers/stranger/kind.ts and test/e2e-stranger-answers.ts.
 * @structure one test per kind · alice's own writes
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-stranger-money
 *   STRANGER_KINDS=<name>,<name> keeps to those kinds while developing.
 * @version-history
 *   2026-12-26 -- Initial (consumer accounts phase 3).
 */
import { assert, BASE, finish, test } from './helpers/harness.js';
import { makeAgent, openSession } from './helpers/mcp-session.js';
import { toolsOf } from './helpers/stranger-pairs.js';
import { namedToolsOf } from './helpers/stranger/kinds-money-tools.js';
import { askKinds, askWritesAsOwner } from './helpers/stranger/kind.js';
import { moneyKinds } from './helpers/stranger/kinds-money.js';
import { openWorld, STRANGER_SCOPES } from './helpers/stranger/world.js';

/** The permissions of trade and duty, which "every permission of the pairs' tools" does not hold. */
const MONEY_SCOPES = ('finance:write outbound:send wallet:read commerce:buy commerce:sell contract:spend exchange:grant exchange:beneficiary '
    + 'compliance:read compliance:write party:manage signals:write agent:write').split(' ');
/** An agent holds at most 50 permissions; these are of kinds that other suites ask about. */
const NOT_HERE = ('skills:write knowledge:read workflow:read workflow:write cortex:write secrets:manage share:manage mcp:use task:read task:write '
    + 'organism:invite organism:join').split(' ');

console.log('\n=== What a stranger is told of a closed thing and of a made-up one: money ===\n');

const w = await openWorld('sm');
w.carolAgent = await makeAgent(BASE, w.carol, [...STRANGER_SCOPES.filter((s) => !NOT_HERE.includes(s)), ...MONEY_SCOPES], `trader${w.S}`);
w.carolMcp = await openSession(BASE, w.carolAgent.token);
w.tools = await toolsOf(w.carolMcp);

await test('Every tool a kind takes is offered to carol\'s agent, so none is left out in silence', async () => {
    const offered = new Set(w.tools.map((t) => t.name));
    const missing = namedToolsOf(moneyKinds).filter((name) => !offered.has(name));
    assert(missing.length === 0, `not offered: ${missing.join(', ')}`);
});

await askKinds(w, moneyKinds);
await askWritesAsOwner(w, moneyKinds);

finish();
