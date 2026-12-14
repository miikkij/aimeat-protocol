/**
 * @file test/e2e-tool-coverage-skills.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Skill link tools on the node MCP, run to their result and read back by the reader who needs it
 *   (Rule 2b, stub scan 2026-12-14). e2e-skills.ts runs the link and unlink round trip but reads only the
 *   tool's own answer, and has no room left.
 *     1. aimeat_skill_unlink: alice's agent publishes a skill and links it; alice reads the link on
 *        GET /v1/agents/:name/skills/links. Bob's agent names alice's agent and the ref, and alice's link is
 *        read unchanged, and bob's agent is refused alice's skill. Alice's agent unlinks, and alice reads no link on the REST route and on the library
 *        read with include=links.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-tool-coverage-skills
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (stub scan batch B: aimeat_skill_unlink).
 */
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { BASE, assert, auth, harness, json } from './helpers/purpose-kit.js';

const h = harness('Skill link tools run to their result');
const STAMP = Date.now().toString(36);
const SKILL = `tc-skill-${STAMP}`;
const SKILL_MD = `---
name: ${SKILL}
description: How to write a short status note for the team. Use when asked for a status note.
license: MIT
---

# Status notes

Lead with what changed. One line per item.
`;

const alice = await registerOwner(BASE, `tcskalice${STAMP}`);
const bob = await registerOwner(BASE, `tcskbob${STAMP}`);
const aliceAgent = await makeAgent(BASE, alice, ['memory:read', 'memory:write'], `tcskai${STAMP}`);
const bobAgent = await makeAgent(BASE, bob, ['memory:read', 'memory:write'], `tcskbobai${STAMP}`);
const aliceSession = await openSession(BASE, aliceAgent.token, 'tc-skill-alice');
const bobSession = await openSession(BASE, bobAgent.token, 'tc-skill-bob');
const REF = `user:${alice.name}/${SKILL}`;

const err = (r: { status: number; body: any }) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data ?? r.body)}`.slice(0, 400);
const linksOf = async () => {
    const r = await json(`/v1/agents/${aliceAgent.name}/skills/links`, { headers: auth(alice.token) });
    assert(r.status === 200, `links ${err(r)}`);
    return (r.body.data.links ?? []) as Array<{ ref: string }>;
};
/** Alice's library with each skill's linking agents, as text. */
const libraryText = async () => {
    const r = await json('/v1/skills?scope=library&include=links', { headers: auth(alice.token) });
    assert(r.status === 200, `library ${err(r)}`);
    return JSON.stringify(r.body.data.library ?? {});
};

await h.test('1. aimeat_skill_unlink: alice reads the link gone on REST and in her library; bob\'s agent unlinks nothing of hers', async () => {
    const pub = await callTool(aliceSession, 'aimeat_skill_publish', { skill_md: SKILL_MD });
    assert(!pub.isError, `publish: ${pub.text.slice(0, 300)}`);
    const link = await callTool(aliceSession, 'aimeat_skill_link', { ref: REF });
    assert(!link.isError, `link: ${link.text.slice(0, 300)}`);
    assert((await linksOf()).some(l => l.ref === REF), 'alice does not read the link on REST');
    assert((await libraryText()).includes(`"${aliceAgent.name}"`), 'the library with include=links does not name the linking agent (the control)');

    // Refusal: bob's agent names alice's agent and the ref; the unlink acts in bob's account only.
    await callTool(bobSession, 'aimeat_skill_unlink', { ref: REF, agent_name: aliceAgent.name });
    assert((await linksOf()).some(l => l.ref === REF), 'bob\'s agent removed alice\'s link');
    // Bob in person names alice's agent by its whole identity: the route reads links under his own
    // account, so he reads none of hers.
    const peekLinks = await json(`/v1/agents/${encodeURIComponent(aliceAgent.gaii)}/skills/links`, { headers: auth(bob.token) });
    assert(peekLinks.status === 200 && (peekLinks.body.data.links ?? []).length === 0, `bob reads alice's agent's links: ${err(peekLinks)}`);
    // Bob's agent asks for alice's skill, which is hers alone: refused, and its text does not come back.
    const peek = await callTool(bobSession, 'aimeat_skill_get', { ref: REF });
    assert(peek.isError && !peek.text.includes('Lead with what changed'), `bob's agent read alice's skill: ${peek.text.slice(0, 200)}`);

    const unlink = await callTool(aliceSession, 'aimeat_skill_unlink', { ref: REF });
    assert(!unlink.isError, `unlink: ${unlink.text.slice(0, 300)}`);
    const after = await linksOf();
    assert(!after.some(l => l.ref === REF), `alice still reads the link on REST: ${JSON.stringify(after)}`);
    const lib = await libraryText();
    assert(!lib.includes(`"${aliceAgent.name}"`), `the library still names alice's agent as holding the skill: ${lib.slice(0, 300)}`);
});

h.finish();
