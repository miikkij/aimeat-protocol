/**
 * @file test/e2e-closed-account-places.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a closed account made public in memory, boards, organisms, shared workspaces, knowledge,
 *   people, agents, services and skills is gone from every list and address, and is back when the account opens
 *   again (moderation.hide_closed_content on), on REST and MCP, signed out and to another account. What the
 *   members of an organism, a consent and a sharing group hold stays while the account is closed. With the
 *   setting off, nothing goes. A moderator's decision hides one record, post, action or agent the same way.
 *   The fixtures and the looks: helpers/closed-account-places.ts. Apps: e2e-closed-account.ts.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-closed-account-places
 * @version-history
 *   2026-12-27 -- Initial (consumer accounts phase 5, rows 1 and 2).
 */
import { assert, BASE, finish, test } from './helpers/harness.js';
import { ownerToken } from './helpers/owner-login.js';
import { closeAccount, hideClosed, openAccount, proveClosing, proveDecided, type Look } from './helpers/closed-account.js';
import {
    actionLooks, agentLooks, boardLooks, feedLooks, guestLooks, knowledgeLooks, makePlaces, memoryLooks, organismLooks,
    personLooks, rosterLooks, serviceLooks, workspaceLooks,
} from './helpers/closed-account-places.js';
import { openWorld } from './helpers/stranger/world.js';
import { sameJson } from './helpers/same-json.js';

console.log('\n=== CLOSED ACCOUNT E2E (memory, boards, organisms, people, agents, services) ===\n');
const w = await openWorld('cp');
const p = await makePlaces(w);

const looks: Look[] = [
    ...memoryLooks(w, p), ...boardLooks(w, p), ...guestLooks(w, p), ...organismLooks(w, p), ...rosterLooks(w, p), ...workspaceLooks(w, p),
    ...knowledgeLooks(w, p), ...personLooks(w, p), ...agentLooks(w, p), ...actionLooks(w, p), ...serviceLooks(w, p), ...feedLooks(w),
];

const dave = w.dave.token;
const shared: Look[] = [
    { name: 'the public organism, to its member', ask: () => w.get(`/v1/organisms/${p.org}`, dave) },
    { name: 'its creator among its members, to a member', ask: () => w.get(`/v1/organisms/${p.org}/members`, dave), shows: w.alice.name },
    { name: 'the roster of dave\'s organism, to dave', ask: () => w.get(`/v1/organisms/${p.daveOrg}/members`, dave), shows: w.alice.name },
    { name: 'the private organism, to its member', ask: () => w.get(`/v1/organisms/${p.closedOrg}`, dave) },
    { name: 'the board of the organism', ask: () => w.get(`/v1/boards/${p.orgBoard}/posts`, dave) },
    { name: 'a post on the board of the organism', ask: () => w.get(`/v1/boards/${p.orgBoard}/posts/${p.orgPost}`, dave) },
    { name: 'her post on bob\'s board, to bob', ask: () => w.get(`/v1/boards/${p.bobBoard}/posts/${p.guestPost}`, w.bob.token) },
    { name: 'a record shared with the organism', ask: () => w.get(`/v1/memory/${w.aliceAt}/organism.${p.closedOrg}.tide`, dave) },
    { name: 'the workspace, to a member', ask: () => w.get(`/v1/organisms/${p.org}/workspace?ws=${p.ws}`, dave) },
    { name: 'her page in dave\'s workspace, to dave', ask: () => w.get(`/v1/organisms/${p.daveOrg}/workspace?ws=${p.daveWs}`, dave) },
    { name: 'a private record under a consent', ask: () => w.get(`/v1/memory/${w.aliceAt}/lent.${w.S}`, dave) },
];
await test('fixture: a private record that dave reads by a consent', async () => {
    await w.post('/v1/memory', w.alice.token, { key: `lent.${w.S}`, value: { a: w.word }, visibility: 'private' });
    await w.post('/v1/consent', w.alice.token, { recipient: `${w.dave.name}@${w.nodeId}`, data_pattern: `lent.${w.S}`, purpose: 'lent' });
});

const stays = async (all: Look[], when: string) => {
    for (const l of all) {
        await test(`${when}: ${l.name} stays`, async () => {
            const r = await l.ask();
            assert(r.status < 400 && r.text.includes(l.shows ?? w.word), `gone: ${r.status} ${r.text.slice(0, 220)}`);
        });
    }
};

await test('only an operator closes an account: bob is refused, and alice still works', async () => {
    const r = await w.send(`/v1/admin/owners/${w.alice.name}/disable`, w.bob.token, {});
    assert(r.status === 403, `bob closed alice: ${r.status} ${r.text.slice(0, 220)}`);
    assert((await w.get('/v1/memory?limit=1', w.alice.token)).status === 200, 'alice does not work any more');
});

console.log('\nPhase 1 — the setting is off: a closed account keeps what it published');
// The people directory and the presence of a closed account were empty before this setting.
const ALREADY = /presence|the member directory|people directory|aimeat_catalogue_directory/;
await stays([...looks, ...shared], 'before any closing');
await test('the operator closes alice', async () => { await closeAccount(w, w.alice.name); });
await stays([...looks.filter(l => !ALREADY.test(l.name)), ...shared], 'setting off');
await test('the operator opens alice', async () => { await openAccount(w, w.alice.name); });

console.log('\nPhase 2 — the setting is on: everything public is gone, and is back');
await hideClosed(w, true);
await proveClosing(w, looks);

console.log('\nPhase 3 — what was shared with a member stays while the account is closed');
await test('the operator closes alice', async () => { await closeAccount(w, w.alice.name); });
await stays(shared, 'closed');
await test('a node total does not count her organisms', async () => {
    const closed = (await w.get('/v1/public/node-totals')).body?.data;
    await openAccount(w, w.alice.name);
    const open = (await w.get('/v1/public/node-totals')).body?.data;
    assert(!sameJson(closed, open), `the totals are the same closed and open: ${JSON.stringify(open)}`);
});

console.log('\nPhase 4 — a decision against one thing');
const named = (all: Look[], ...parts: string[]) => all.filter(l => parts.some(part => l.name.includes(part)));
const oneRecord = memoryLooks(w, p).filter(l => !l.name.includes('of her agent'));
await proveDecided(w, 'memory', `${w.aliceAt}::${p.key}`, oneRecord.map(l => (l.name.startsWith('aimeat_discover') ? { ...l, shows: p.key } : l)));
await proveDecided(w, 'board_post', p.guestPost, named(guestLooks(w, p), 'her post', 'under her post', 'the posts of'));
await proveDecided(w, 'action', p.action, actionLooks(w, p));
await proveDecided(w, 'agent', p.agent, agentLooks(w, p));
const skillId = `${w.aliceAt}::${p.skill}`;
const skillLooks = [...named(serviceLooks(w, p), 'skill'), ...named(memoryLooks(w, p), 'aimeat_discover').map(l => ({ ...l, shows: p.skill }))];
await proveDecided(w, 'skill', skillId, skillLooks);
// The same without a report: a moderator hides the skill and shows it again.
await test('the operator hides the skill', async () => { await w.post('/v1/moderation/decisions', w.operator.token, { type: 'skill', id: skillId, act: 'hide', reason: `Hidden for a check ${w.S}.` }); });
for (const l of skillLooks) {
    await test(`hidden: ${l.name} is gone`, async () => {
        const [r, m] = [await l.ask(), await l.missing?.()];
        assert(!r.text.includes(l.shows ?? w.word) && r.status === (m?.status ?? 200), `still shown: ${r.status} ${r.text.slice(0, 220)}`);
    });
}
await test('hidden: alice still reads her skill', async () => {
    // Closing the account ended the session she had.
    const r = await w.get(`/v1/skills/${p.skill}?scope=user&owner=${w.alice.name}`, await ownerToken(BASE, w.alice.name));
    assert(r.status === 200 && r.text.includes(w.word), `gone from its owner: ${r.status} ${r.text.slice(0, 220)}`);
});
await test('the operator shows the skill again', async () => { await w.post('/v1/moderation/decisions', w.operator.token, { type: 'skill', id: skillId, act: 'show' }); });
await stays(skillLooks, 'shown again');
await proveDecided(w, 'knowledge', `${w.aliceAt}::${p.pkg}`, knowledgeLooks(w, p));
await proveDecided(w, 'organism', p.org, [...organismLooks(w, p), ...named(workspaceLooks(w, p), 'her shared workspace')]);
await proveDecided(w, 'portfolio', w.aliceAt, named(personLooks(w, p), 'her page', 'the people with a page'));

finish();
