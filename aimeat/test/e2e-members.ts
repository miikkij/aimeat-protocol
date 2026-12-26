/**
 * @file e2e-members.ts
 * @description E2E for the node member showcase — GET /v1/portfolio/members lists owners whose
 *   portfolio.config.enabled === true. Covers all four identity shapes a published portfolio can
 *   have, because the config lives under a different gaii depending on when it was written:
 *   owner with an agent (config under the agent), owner with NO agent (config under the GHII),
 *   owner who published before connecting an agent (config stays under the GHII), and an owner who
 *   never published (must not be listed).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=members
 * @version-history
 *   v1.3.0 — 2026-12-26 — A member who limits their page is listed to those who may open it (security review U4-6).
 *   v1.2.0 — 2026-11-15 — Audit M143, L083: an owner who set enabled:false is not listed (2b), and
 *     every listed member must resolve as published (5) in place of a total the route derives itself.
 *   v1.1.0 — 2026-08-08 — Agentless and published-before-agent owners. The listing used to read
 *     only the first agent's gaii, so those two were published, served, and on no list; every
 *     account created by the remake onboarding is agentless at that moment.
 *   v1.0.0 — 2026-07-03 — Initial (owner with a portfolio is listed, owner without is not).
 */

import { registerOwner as registerWithPassword } from './helpers/owner-login.js';
import { assert, BASE, finish, json, test } from './helpers/harness.js';

async function registerOwner(name: string) {
    const owner = await registerWithPassword(BASE, name);
    return { token: owner.token, name };
}
async function createAgent(ownerName: string, ownerToken: string, agentName: string) {
    const { status } = await json('/v1/agents', {
        method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ name: agentName, owner: ownerName, capabilities: ['memory'], scopes: ['memory:read'] }),
    });
    assert(status === 201, `create agent ${agentName}: ${status}`);
}

async function publishPortfolio(ownerName: string, token: string) {
    const cfg = await json('/v1/portfolio/config', {
        method: 'PUT', headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify({ enabled: true }),
    });
    assert(cfg.status === 200, `enable portfolio for ${ownerName}: ${cfg.status} ${JSON.stringify(cfg.body)}`);
}

const stamp = Date.now();
const pubName = `mbrpub${stamp}`;         // publishes, has an agent (config under the agent gaii)
const quietName = `mbrquiet${stamp}`;     // never publishes
const noAgentName = `mbrnoag${stamp}`;    // publishes with NO agent (config under the GHII)
const lateAgentName = `mbrlate${stamp}`;  // publishes first, connects an agent after
const offName = `mbroff${stamp}`;         // publishes, then sets enabled:false
const signedName = `mbrsign${stamp}`;     // publishes for signed-in people only
const clubName = `mbrclub${stamp}`;       // publishes for the members of one organism only
const insideName = `mbrin${stamp}`;       // a member of that organism, with no page
const tokens = { sign: '', club: '', inside: '', outside: '' };

console.log('\n=== AIMEAT Node Members (published portfolio) E2E ===\n');

// Every account is set up BEFORE the first /v1/portfolio/members read: the endpoint caches its
// list for 60s, so an owner created between two reads would be judged against a stale snapshot.
await test('Setup: five owners across every publish/agent ordering', async () => {
    const pub = await registerOwner(pubName);
    await createAgent(pubName, pub.token, 'pubbot');
    await publishPortfolio(pubName, pub.token);

    await registerOwner(quietName); // no portfolio

    // The remake path: the welcome mat IS the portfolio and is made before any agent exists.
    const solo = await registerOwner(noAgentName);
    await publishPortfolio(noAgentName, solo.token);

    // Published under the GHII, then an agent arrives — the portfolio must not vanish from the list.
    const late = await registerOwner(lateAgentName);
    await publishPortfolio(lateAgentName, late.token);
    await createAgent(lateAgentName, late.token, 'latebot');

    // Published, then unpublished: a portfolio.config row exists, with enabled false.
    const off = await registerOwner(offName);
    await publishPortfolio(offName, off.token);
    const cfg = await json('/v1/portfolio/config', { method: 'PUT', headers: { Authorization: `Bearer ${off.token}` }, body: JSON.stringify({ enabled: false }) });
    assert(cfg.status === 200, `disable portfolio for ${offName}: ${cfg.status} ${JSON.stringify(cfg.body)}`);

    // Published for signed-in people, and published for the members of one organism.
    const sign = await registerOwner(signedName);
    const club = await registerOwner(clubName);
    const inside = await registerOwner(insideName);
    Object.assign(tokens, { sign: sign.token, club: club.token, inside: inside.token, outside: solo.token });
    const org = await json('/v1/organisms', { method: 'POST', headers: { Authorization: `Bearer ${club.token}` }, body: JSON.stringify({ name: `Club ${stamp}`, type: 'community', visibility: 'public', join_policy: 'open' }) });
    assert(org.status === 201, `create the club: ${org.status} ${JSON.stringify(org.body)}`);
    const orgId = org.body.data.organism.id;
    const joined = await json(`/v1/organisms/${orgId}/join`, { method: 'POST', headers: { Authorization: `Bearer ${inside.token}` }, body: '{}' });
    assert(joined.status === 201, `join the club: ${joined.status} ${JSON.stringify(joined.body)}`);
    for (const [who, access] of [[sign, 'signed-in'], [club, `organism:${orgId}`]] as const) {
        const r = await json('/v1/portfolio/config', { method: 'PUT', headers: { Authorization: `Bearer ${who.token}` }, body: JSON.stringify({ enabled: true, access }) });
        assert(r.status === 200, `limit ${who.name} to ${access}: ${r.status} ${JSON.stringify(r.body)}`);
    }
});

/** Which of the two limited members this caller's list names, and whether each page opens for the caller. */
async function limitedSeenBy(token?: string): Promise<string> {
    const headers = token ? { Authorization: `Bearer ${token}` } : undefined;
    const { status, body } = await json('/v1/portfolio/members', { headers });
    assert(status === 200, `members ${status}`);
    const names = (body.data.members as any[]).map(m => m.username);
    const seen: string[] = [];
    for (const name of [signedName, clubName]) {
        const page = await json(`/v1/portfolio/data/${name}`, { headers });
        assert((page.status === 200) === names.includes(name), `${name}: listed ${names.includes(name)}, page answers ${page.status}`);
        if (names.includes(name)) seen.push(name === signedName ? 'signed-in' : 'club');
    }
    return seen.join(' ');
}

await test('A member who limits their page is listed to those who may open it, and to nobody else', async () => {
    const nobody = await limitedSeenBy();
    assert(nobody === '', `a visitor with no account is shown: ${nobody}`);
    const outside = await limitedSeenBy(tokens.outside);
    assert(outside === 'signed-in', `a signed-in person outside the club is shown: ${outside}`);
    const refused = await json(`/v1/portfolio/data/${clubName}`, { headers: { Authorization: `Bearer ${tokens.outside}` } });
    assert(refused.status === 403, `the club page answers a person outside the club: ${refused.status}`);
    const inside = await limitedSeenBy(tokens.inside);
    assert(inside === 'signed-in club', `a member of the club is shown: ${inside}`);
    const own = await limitedSeenBy(tokens.club);
    assert(own === 'signed-in club', `the owner of the club page is shown: ${own}`);
});

await test('2b. An owner who published and then switched it off is NOT listed and does not resolve', async () => {
    const { body } = await json('/v1/portfolio/members');
    const names = (body.data.members || []).map((m: any) => m.username);
    assert(!names.includes(offName), `${offName} has enabled:false and is listed`);
    const r = await json(`/v1/portfolio/data/${offName}`);
    assert(r.status === 404, `data/${offName} should 404, got ${r.status}`);
});

await test('1. The published-portfolio owner appears in /v1/portfolio/members', async () => {
    const { status, body } = await json('/v1/portfolio/members');
    assert(status === 200, `members ${status}`);
    const names = (body.data.members || []).map((m: any) => m.username);
    assert(names.includes(pubName), `expected ${pubName} in members, got ${JSON.stringify(names.slice(0, 10))}`);
});

await test('2. The owner WITHOUT a published portfolio is NOT listed', async () => {
    const { body } = await json('/v1/portfolio/members');
    const names = (body.data.members || []).map((m: any) => m.username);
    assert(!names.includes(quietName), `${quietName} should NOT be listed`);
});

await test('3. An owner with NO agent who published IS listed', async () => {
    const { body } = await json('/v1/portfolio/members');
    const names = (body.data.members || []).map((m: any) => m.username);
    assert(names.includes(noAgentName), `expected agentless ${noAgentName} in members, got ${JSON.stringify(names.slice(0, 10))}`);
});

await test('4. An owner who published BEFORE connecting an agent stays listed', async () => {
    const { body } = await json('/v1/portfolio/members');
    const names = (body.data.members || []).map((m: any) => m.username);
    assert(names.includes(lateAgentName), `expected ${lateAgentName} in members, got ${JSON.stringify(names.slice(0, 10))}`);
});

await test('5. Every listed member resolves as a published portfolio', async () => {
    const { body } = await json('/v1/portfolio/members');
    // Every listed member, not only this suite's three: the route computes total from the same array,
    // so comparing the two could never fail. Each name on the list must be served as published.
    const listed = (body.data.members || []).map((m: any) => m.username as string);
    for (const name of [pubName, noAgentName, lateAgentName]) assert(listed.includes(name), `${name} missing from the list`);
    for (const name of listed) {
        const r = await json(`/v1/portfolio/data/${name}`);
        assert(r.status === 200 && r.body.ok === true, `listed member ${name} is not a published portfolio: ${r.status} ${JSON.stringify(r.body.error)}`);
    }
    const quiet = await json(`/v1/portfolio/data/${quietName}`);
    assert(quiet.status === 404, `data/${quietName} should 404, got ${quiet.status}`);
});

finish();
