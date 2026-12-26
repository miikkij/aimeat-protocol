/**
 * @file test/e2e-stranger-personal.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a stranger is told of the closed things of area "personal": exactly what they are told of
 *   things that do not exist, over REST and MCP. The kinds are test/helpers/stranger/kinds-personal.ts, the
 *   method is test/helpers/stranger/kind.ts and test/e2e-stranger-answers.ts.
 * @structure one test per kind · alice's own writes
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-stranger-personal
 *   STRANGER_KINDS=<name>,<name> keeps to those kinds while developing.
 * @version-history
 *   2026-12-26 -- Initial (consumer accounts phase 3).
 */
import { BASE, finish } from './helpers/harness.js';
import { makeAgent, openSession } from './helpers/mcp-session.js';
import { toolsOf } from './helpers/stranger-pairs.js';
import { askKinds, askWritesAsOwner } from './helpers/stranger/kind.js';
import { personalKinds } from './helpers/stranger/kinds-personal.js';
import { openWorld, STRANGER_SCOPES } from './helpers/stranger/world.js';

console.log('\n=== What a stranger is told of a closed thing and of a made-up one: personal ===\n');

const w = await openWorld('sp');
// The tools of this area ask for permissions the other suites do not need: without them carol's agent is not offered the tool.
// An agent holds at most 50, so the permissions of the other areas make room.
const OTHERS = /^(packages|workflow|exchange|finance|signals|company|app|cortex|ext|mcp|work|task|skills|provenance):/;
const MORE = ('messages:read-as-owner messages:send-as-owner messages:delete-as-owner messages:organize-as-owner memory:read-as-owner memory:write-reserved '
    + 'account:security connections:use help:ask help:answer notifications:send matters:write wallet:read agent:write').split(' ');
w.carolAgent = await makeAgent(BASE, w.carol, [...STRANGER_SCOPES.filter((s) => !OTHERS.test(s)), ...MORE]);
w.carolMcp = await openSession(BASE, w.carolAgent.token);
w.tools = await toolsOf(w.carolMcp);
// Past 30 messages a minute (rate_limits.message_send) every send is refused alike, which would prove nothing.
await w.post('/v1/admin/config', w.operator.token, { changes: [{ path: 'rate_limits.message_send', value: 1000 }] }, 'PUT');
await askKinds(w, personalKinds);
await askWritesAsOwner(w, personalKinds);

finish();
