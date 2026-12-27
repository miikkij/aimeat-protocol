/**
 * @file test/e2e-federation-member-account.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A member account: a person of another node signs in through their home and gets an
 *   account of their own here, keyed by their home GHII (federation phase 2, decisions P1 and P2;
 *   design Development doc-mxlmndaj4kc4), between TWO REAL NODES booted in this process: H, the
 *   person's home, and V, the node that holds the member account. Each holds the other as an active
 *   member peer that may carry a sign-in, and V takes member accounts (federation.member_accounts).
 *
 *   WHAT IT ASSERTS:
 *     - The first sign-in through H makes a local account on V named `fx-<hash>`, managed by H, holding
 *       the home GHII as its federation identity and no welcome bonus, and answers an owner session
 *       for it that says it is a member account. The second sign-in opens the same account.
 *     - The member account holds when the home account was made (FED-35). When a sign-in names a home
 *       account made at another time, the name was freed on H and somebody else holds it: V closes the
 *       former account, which gives up the home GHII, and the newcomer gets an account of their own.
 *     - V's organism admin adds the person by their home GHII, and the membership lands on the member
 *       account; a person of H who never signed in on V is refused with NO_MEMBER_ACCOUNT.
 *     - With the setting off, the same sign-in answers the visitor session it always did.
 *     - H's operator closing the person's account closes the member account on V, opening it opens it
 *       again, and the person's erasure on H erases the member account on V. A closing V's own operator
 *       made is not lifted by H.
 *     - V refuses an account notice that is not signed, one signed by a node that is not its peer, and
 *       one in which H speaks for a person of another node.
 *
 *   The two nodes follow the run's backend (test/helpers/own-node-db.ts).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-federation-member-account
 * @version-history
 *   2026-12-25 — A role in an app given to the home GHII is the member account's, and is taken away by it
 *     (security review portion 55).
 *   v1.2.0 — 2026-12-23 — Removing H counts the member accounts, and closes them when asked, over MCP (security review portion 46).
 *   v1.1.2 — 2026-12-21 — The newcomer's account is made between the former account and now, not a
 *     minute ahead: H refuses a person log older than the account holding its name since dd261c43ff,
 *     so the future time refused the newcomer's own log (the setup no longer matched the node).
 *   2026-12-15 — Rule 2b: the organism's member list holds no row for the refused remote add.
 *   v1.1.1 — 2026-12-14 — The freed-name case forgets the person's identifier on H, as H's erasure does
 *     since federation phase 4; the test's setup no longer matched the node.
 *   v1.1.0 — 2026-12-13 — The home account's creation time: a newcomer under a freed name (FED-35).
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 2, member accounts).
 */
import type { Server } from 'node:http';
import { sign, generateKeyPair } from '../src/auth/keypair.js';
import type { AimeatConfig } from '../src/config.js';
import type { Storage } from '../src/storage/interface.js';
import { audienceProof, signNodeRequest } from '../src/services/signed-node-request.js';
import { pqRequestHeaders } from '../src/auth/pq-request.js';
import { HOME_SIGN_IN_PEER_FROM } from '../src/config/federation.js';
import { memberAccountName, findMemberAccount, FEDERATION_SINCE_KEY, FEDERATION_FORMER_KEY } from '../src/services/federation-accounts/account.js';
import { bootNode, setupOperator, addPeer, auth, sleep, type NodeState } from './helpers/federation-two-node.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner, ownerToken } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { BASE as RUNNER_BASE, test, assert, finish } from './helpers/harness.js';
import { forgetHomeLog } from '../src/services/identity-record/person-store.js';

const stamp = Date.now().toString(36);
const H_ID = `aimeat-home-mh-${stamp}`;
const V_ID = `aimeat-visit-mv-${stamp}`;

function claims(token: string): Record<string, any> {
    return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
}

let H!: NodeState;
let V!: NodeState;
let person = { name: '', token: '', password: '' };
let personGhii = '';
let memberName = '';
/** Two people of H with an open member account on V when the peering ends, and how many V counts. */
const people: Array<{ token: string; member: string }> = [];
let openOnV = 0;

/** `from` tells `to` its version in a signed heartbeat, the only place a peer's version is read from. */
async function heartbeat(from: NodeState, to: NodeState, softwareVersion: string): Promise<void> {
    const payload = { node_id: from.nodeId, timestamp: new Date().toISOString(), version: 'v1', software_version: softwareVersion, stats: { uptime_hours: 1 } };
    const signed = JSON.stringify(payload);
    const body = JSON.stringify({ ...payload, signature: await sign(from.nodeKey.privateKey, signed), ...await audienceProof(from.nodeKey.privateKey, signed, to.nodeId) });
    const r = await to.json('/v1/federation/ping', {
        method: 'POST', body, headers: pqRequestHeaders(`${to.baseUrl}/v1/federation/ping`, { method: 'POST', body }),
    });
    assert(r.status === 200, `signed heartbeat ${from.nodeId} → ${to.nodeId}: ${r.status} ${JSON.stringify(r.body)}`);
}

/** The person signs in on V through H: H signs an attestation for V, and V takes it. */
async function signInThroughHome(token = person.token): Promise<{ status: number; body: any }> {
    const a = await H.json('/v1/federation/auth/attest', { method: 'POST', headers: auth(token), body: JSON.stringify({ audience: V_ID }) });
    assert(a.status === 200, `attest: ${a.status} ${JSON.stringify(a.body)}`);
    return V.json('/v1/ghii/login/federated', { method: 'POST', body: JSON.stringify({ attestation: a.body.data.attestation, signature: a.body.data.signature }) });
}

/** Wait until `check` holds: H tells V without waiting for the answer. */
async function eventually(label: string, check: () => Promise<boolean>): Promise<void> {
    for (let i = 0; i < 100; i++) {
        if (await check()) return;
        await sleep(50);
    }
    assert(false, `${label}: not reached in 5 s`);
}

type Signer = Pick<NodeState, 'storage' | 'config'>;

/**
 * An account notice sent to V by hand, signed with `signer`'s node key, the ML-DSA-65 half beside it
 * as peerFetch adds it. `sent` is the body as sent, when it differs from what was signed.
 */
async function notice(signer: Signer, body: Record<string, string>, sent: Record<string, string> = body): Promise<{ status: number; body: any }> {
    const url = `${V.baseUrl}/v1/federation/account-notice`;
    const signed = await signNodeRequest(signer.storage, signer.config, V_ID, body);
    const text = JSON.stringify(sent);
    const headers = { 'Content-Type': 'application/json', ...signed };
    return V.json('/v1/federation/account-notice', { method: 'POST', body: text, headers: { ...headers, ...pqRequestHeaders(url, { method: 'POST', body: text, headers }) } });
}

/** A node V has never heard of: a key of its own and nothing else. */
async function strangerSigner(): Promise<Signer> {
    const key = await generateKeyPair();
    return { storage: { getNodeKey: async () => key } as unknown as Storage, config: { nodeId: `aimeat-stranger-${stamp}` } as AimeatConfig };
}

console.log('\n=== A member account for a person of another node ===\n');

const servers: Server[] = [];
try {
    await test('H and V boot, hold each other as member peers that carry a sign-in, and V takes member accounts', async () => {
        H = await bootNode(suitePort(31500, RUNNER_BASE), H_ID, { federationAuthPolicy: 'all_peers' });
        servers.push(H.server);
        V = await bootNode(suitePort(31600, RUNNER_BASE), V_ID, { federationAuthPolicy: 'all_peers', federationMemberAccounts: true });
        servers.push(V.server);
        await setupOperator(H, `mhomeop${stamp}`);
        await setupOperator(V, `mvisitop${stamp}`);
        await addPeer(H, V_ID, V.baseUrl, V.nodeKey.publicKey, { tier: 'member', allow_federated_auth: true });
        await addPeer(V, H_ID, H.baseUrl, H.nodeKey.publicKey, { tier: 'member', allow_federated_auth: true });
        await heartbeat(H, V, HOME_SIGN_IN_PEER_FROM);
        await heartbeat(V, H, HOME_SIGN_IN_PEER_FROM);
        const p = await registerOwner(H.baseUrl, `memhome${stamp}`);
        person = { name: p.name, token: p.token, password: p.password };
        personGhii = `${p.name}@${H_ID}`;
        memberName = memberAccountName(personGhii);
        const c = { recipient: `node:${V_ID}`, scope: 'auth', data_pattern: '_identity', purpose: 'federation_login' };
        const made = await H.json('/v1/consent', { method: 'POST', headers: auth(person.token), body: JSON.stringify(c) });
        assert(made.status === 201, `the person lets V sign them in: ${made.status} ${JSON.stringify(made.body?.error)}`);
    });

    // ─── The member account ───
    await test('the first sign-in makes a member account on V: managed by H, keyed by the home GHII, with no welcome bonus', async () => {
        const r = await signInThroughHome();
        assert(r.status === 200, `sign-in: ${r.status} ${JSON.stringify(r.body)}`);
        const d = r.body.data;
        assert(d.member_account === true && d.account_created === true && d.home_ghii === personGhii && d.home_node === H_ID, `answer: ${JSON.stringify(d)}`);
        const c = claims(d.token);
        assert(c.sub === memberName && c.federated !== true, `an owner session of the member account: ${JSON.stringify(c)}`);
        assert(!JSON.stringify(c.roles ?? []).includes('federated'), `not a visitor: ${JSON.stringify(c.roles)}`);
        const owner = await V.storage.getOwner(memberName);
        assert(owner?.managedBy === `federation:${H_ID}`, `managedBy: ${owner?.managedBy}`);
        const byId = await findMemberAccount(V.storage, personGhii);
        assert(byId?.ownerName === memberName, `found by the home GHII: ${JSON.stringify(byId)}`);
        // The pace belongs to the person, and their balance stays at their home (Core ID-03).
        assert(V.config.welcomeBonus > 0, `V gives a welcome bonus to its own people (${V.config.welcomeBonus}), or the next line proves nothing`);
        assert(byId?.morselBalance === 0, `no welcome bonus: ${byId?.morselBalance}`);
        const me = await V.json('/v1/ghii/me', { headers: auth(d.token) });
        assert(me.status === 200, `the session works on V: ${me.status} ${JSON.stringify(me.body?.error)}`);
    });

    await test('the second sign-in opens the same member account', async () => {
        const r = await signInThroughHome();
        assert(r.status === 200 && r.body.data.account_created === false, `second sign-in: ${r.status} ${JSON.stringify(r.body?.data ?? r.body)}`);
        assert(claims(r.body.data.token).sub === memberName, `same account: ${claims(r.body.data.token).sub}`);
    });

    await test('the member account holds when the home account was made, and an account made without it learns it', async () => {
        const home = await H.storage.getGHII(personGhii);
        const held = await findMemberAccount(V.storage, personGhii);
        assert(!!home?.createdAt && Date.parse(held?.externalIdentities?.[FEDERATION_SINCE_KEY] ?? '') === Date.parse(home.createdAt),
            `federation_since ${held?.externalIdentities?.[FEDERATION_SINCE_KEY]} is H's ${home?.createdAt}`);
        // As an account made before the home sent the time.
        const without = { ...held!.externalIdentities! };
        delete without[FEDERATION_SINCE_KEY];
        await V.storage.updateGHII(held!.ghii, { externalIdentities: without });
        const r = await signInThroughHome();
        assert(r.status === 200 && r.body.data.account_created === false && claims(r.body.data.token).sub === memberName,
            `the same account opens: ${r.status} ${JSON.stringify(r.body?.data ?? r.body)}`);
        const learnt = await findMemberAccount(V.storage, personGhii);
        assert(Date.parse(learnt?.externalIdentities?.[FEDERATION_SINCE_KEY] ?? '') === Date.parse(home!.createdAt), `learnt: ${JSON.stringify(learnt?.externalIdentities)}`);
    });

    await test('a new person under a freed name on H gets a new member account on V, and the old one is closed', async () => {
        // H erased the person and somebody else registered the name, while H's erasure notice never
        // reached V: on H the GHII is the same and its account was made later.
        // Later than the former account and earlier than now: the newcomer's account exists before the
        // log H makes for them, and H refuses a log older than the account holding its name.
        const made = Date.parse((await H.storage.getGHII(personGhii))!.createdAt);
        const later = new Date(made + Math.floor((Date.now() - made) / 2)).toISOString();
        assert(Date.parse(later) > made, `the newcomer's account is made after the former one: ${later}`);
        await H.storage.updateGHII(personGhii, { createdAt: later });
        // H's erasure forgets the person's identifier, so the newcomer gets one of their own (federation phase 4).
        await forgetHomeLog(H.storage, personGhii);
        const former = memberName;
        const r = await signInThroughHome();
        assert(r.status === 200 && r.body.data.account_created === true, `a new account: ${r.status} ${JSON.stringify(r.body?.data ?? r.body)}`);
        const sub = claims(r.body.data.token).sub as string;
        assert(sub !== former && sub === memberAccountName(personGhii, 1), `the newcomer is not the former account: ${sub}`);
        const old = await V.storage.getOwner(former);
        assert(!!old?.disabledAt && old.disabledBy === `federation:${H_ID}`, `the former account is closed: ${JSON.stringify(old)}`);
        const oldGhii = (await V.storage.listGHIIs()).find(g => g.ownerName === former);
        assert(oldGhii?.externalIdentities?.[FEDERATION_FORMER_KEY] === personGhii && !oldGhii.externalIdentities?.federation,
            `the former account gave the home GHII up: ${JSON.stringify(oldGhii?.externalIdentities)}`);
        const found = await findMemberAccount(V.storage, personGhii);
        assert(found?.ownerName === sub && Date.parse(found.externalIdentities?.[FEDERATION_SINCE_KEY] ?? '') === Date.parse(later),
            `the home GHII finds the newcomer: ${JSON.stringify(found?.externalIdentities)}`);
        const again = await signInThroughHome();
        assert(again.status === 200 && again.body.data.account_created === false && claims(again.body.data.token).sub === sub,
            `the newcomer's next sign-in opens their account: ${again.status} ${JSON.stringify(again.body?.data ?? again.body)}`);
        memberName = sub;
    });

    await test('V\'s organism admin adds the person by their home GHII, and the membership is the member account\'s', async () => {
        const made = await V.json('/v1/organisms', {
            method: 'POST', headers: auth(V.ownerToken),
            body: JSON.stringify({ name: `Member account probe ${stamp}`, description: 'A team with a person of another node', type: 'team', visibility: 'private' }),
        });
        assert(made.status === 201, `create organism: ${made.status} ${JSON.stringify(made.body?.error)}`);
        const orgId = made.body.data.organism.id as string;
        const add = await V.json(`/v1/organisms/${orgId}/members`, { method: 'POST', headers: auth(V.ownerToken), body: JSON.stringify({ ghii: personGhii, role: 'member' }) });
        assert(add.status === 201, `add by home GHII: ${add.status} ${JSON.stringify(add.body)}`);
        const m = await V.storage.getMembership(orgId, memberName);
        assert(m?.status === 'active', `membership of the member account: ${JSON.stringify(m)}`);
        const other = await registerOwner(H.baseUrl, `memnever${stamp}`);
        const refused = await V.json(`/v1/organisms/${orgId}/members`, { method: 'POST', headers: auth(V.ownerToken), body: JSON.stringify({ ghii: `${other.name}@${H_ID}` }) });
        assert(refused.status === 404 && refused.body.error?.code === 'NO_MEMBER_ACCOUNT', `never signed in on V: ${refused.status} ${JSON.stringify(refused.body)}`);
        const members = await V.json(`/v1/organisms/${orgId}/members`, { headers: auth(V.ownerToken) });
        assert(!JSON.stringify(members.body.data?.members ?? []).includes(`${other.name}@`), 'the refused add made no member');
    });

    await test('a role in an app given to the person by their home GHII is the member account\'s, and is taken away by it', async () => {
        const filename = `memroster-${stamp}.html`;
        const made = await V.json('/v1/apps', {
            method: 'POST', headers: auth(V.ownerToken),
            body: JSON.stringify({ filename, name: 'Roster probe', description: 'An app with members', category: 'utility', content: Buffer.from('<!DOCTYPE html><html><body>roster</body></html>').toString('base64') }),
        });
        assert(made.status === 201, `publish: ${made.status} ${JSON.stringify(made.body?.error)}`);
        const roster = `/v1/apps/${claims(V.ownerToken).sub}/${filename}/members`;
        const signedIn = await signInThroughHome();
        assert(signedIn.status === 200, `sign-in: ${signedIn.status}`);
        const standing = async () => {
            const me = await V.json(`${roster}/me`, { headers: auth(signedIn.body.data.token) });
            assert(me.status === 200, `me: ${me.status} ${JSON.stringify(me.body?.error)}`);
            return me.body.data.member;
        };
        const give = await V.json(roster, { method: 'POST', headers: auth(V.ownerToken), body: JSON.stringify({ account: personGhii, role: 'editor' }) });
        assert(give.status === 201, `approve by the home GHII: ${give.status} ${JSON.stringify(give.body?.error)}`);
        assert(give.body.data.member.owner === memberName, `the row is the member account's: ${JSON.stringify(give.body.data.member)}`);
        assert((await standing())?.role === 'editor', `the person holds the role in their own session: ${JSON.stringify(await standing())}`);
        const take = await V.json(`${roster}/${encodeURIComponent(personGhii)}`, { method: 'DELETE', headers: auth(V.ownerToken) });
        assert(take.status === 200, `remove by the home GHII: ${take.status} ${JSON.stringify(take.body?.error)}`);
        assert((await standing()) === null, 'the role is gone from the person\'s session');
        // Somebody of H who has no account here is taken as given, and is removed by the same name.
        const guest = `carol${stamp}@${H_ID}`;
        const given = await V.json(roster, { method: 'POST', headers: auth(V.ownerToken), body: JSON.stringify({ account: guest, role: 'editor' }) });
        assert(given.status === 201 && given.body.data.member.owner === guest, `stored whole: ${given.status} ${JSON.stringify(given.body?.data?.member ?? given.body?.error)}`);
        const gone = await V.json(`${roster}/${encodeURIComponent(guest)}`, { method: 'DELETE', headers: auth(V.ownerToken) });
        assert(gone.status === 200, `removed whole: ${gone.status} ${JSON.stringify(gone.body?.error)}`);
    });

    await test('with the setting off, the same sign-in answers the visitor session it always did', async () => {
        V.config.federationMemberAccounts = false;
        try {
            const r = await signInThroughHome();
            assert(r.status === 200, `sign-in: ${r.status} ${JSON.stringify(r.body)}`);
            const c = claims(r.body.data.token);
            assert(c.sub === personGhii && JSON.stringify(c.roles) === '["federated"]', `a visitor session: ${JSON.stringify(c)}`);
            assert(r.body.data.member_account !== true, `no member account in the answer: ${JSON.stringify(r.body.data)}`);
        } finally {
            V.config.federationMemberAccounts = true;
        }
    });

    // ─── The notices ───
    await test('V refuses an unsigned notice, one from a node that is not its peer, and one in which H speaks for another node\'s person', async () => {
        const unsigned = await V.json('/v1/federation/account-notice', { method: 'POST', body: JSON.stringify({ ghii: personGhii, action: 'erased' }) });
        assert(unsigned.status === 401, `unsigned: ${unsigned.status} ${JSON.stringify(unsigned.body)}`);
        const notPeer = await notice(await strangerSigner(), { ghii: personGhii, action: 'erased' });
        assert(notPeer.status === 403 && notPeer.body.error?.code === 'NOT_A_PEER', `not a peer: ${notPeer.status} ${JSON.stringify(notPeer.body)}`);
        const foreign = await notice(H, { ghii: `${person.name}@aimeat-elsewhere-${stamp}`, action: 'erased' });
        assert(foreign.status === 403 && foreign.body.error?.code === 'NOT_THEIR_PERSON', `another node's person: ${foreign.status} ${JSON.stringify(foreign.body)}`);
        const bad = await notice(H, { ghii: personGhii, action: 'promoted' });
        assert(bad.status === 400, `an unknown action: ${bad.status}`);
        const changed = await notice(H, { ghii: personGhii, action: 'deactivated' }, { ghii: personGhii, action: 'erased' });
        assert(changed.status === 401, `a body H did not sign: ${changed.status} ${JSON.stringify(changed.body)}`);
        assert((await V.storage.getOwner(memberName))?.disabledAt == null, 'nothing refused touched the member account');
    });

    await test('H\'s operator closes the person\'s account, and the member account on V is closed too', async () => {
        const r = await H.json(`/v1/admin/owners/${person.name}/disable`, { method: 'POST', headers: auth(H.ownerToken) });
        assert(r.status === 200, `disable on H: ${r.status} ${JSON.stringify(r.body)}`);
        await eventually('the member account is closed', async () => (await V.storage.getOwner(memberName))?.disabledBy === `federation:${H_ID}`);
    });

    await test('opening it on H opens the member account again; a closing V\'s operator made stays', async () => {
        const r = await H.json(`/v1/admin/owners/${person.name}/enable`, { method: 'POST', headers: auth(H.ownerToken) });
        assert(r.status === 200, `enable on H: ${r.status} ${JSON.stringify(r.body)}`);
        await eventually('the member account is open', async () => !(await V.storage.getOwner(memberName))?.disabledAt);
        // Closing revoked every session of the person on H; they sign in again.
        person.token = await ownerToken(H.baseUrl, person.name, person.password);
        const own = await V.json(`/v1/admin/owners/${memberName}/disable`, { method: 'POST', headers: auth(V.ownerToken) });
        assert(own.status === 200, `V's operator closes it: ${own.status} ${JSON.stringify(own.body)}`);
        const lift = await notice(H, { ghii: personGhii, action: 'reactivated' });
        assert(lift.status === 200 && lift.body.data.done === 'none', `H cannot lift V's closing: ${lift.status} ${JSON.stringify(lift.body)}`);
        assert((await V.storage.getOwner(memberName))?.disabledAt, 'still closed');
        const back = await V.json(`/v1/admin/owners/${memberName}/enable`, { method: 'POST', headers: auth(V.ownerToken) });
        assert(back.status === 200, `V's operator opens it: ${back.status}`);
    });

    await test('the person\'s erasure on H erases the member account on V', async () => {
        const r = await H.json(`/v1/owners/${person.name}`, { method: 'DELETE', headers: auth(person.token) });
        assert(r.status === 200, `erase on H: ${r.status} ${JSON.stringify(r.body)}`);
        await eventually('the member account is gone', async () => !(await V.storage.getOwner(memberName)));
        assert(!(await findMemberAccount(V.storage, personGhii)), 'no account found by the home GHII any more');
    });

    // ─── The end of the peering (Jouni, 2026-12-23): the count, and the choice to close the accounts ───
    await test('removing H says how many member accounts are open on V, and leaves them open without the choice', async () => {
        for (const label of ['erin', 'dave']) {
            const p = await registerOwner(H.baseUrl, `${label}${stamp}`);
            const c = { recipient: `node:${V_ID}`, scope: 'auth', data_pattern: '_identity', purpose: 'federation_login' };
            const consent = await H.json('/v1/consent', { method: 'POST', headers: auth(p.token), body: JSON.stringify(c) });
            assert(consent.status === 201, `consent: ${consent.status}`);
            const r = await signInThroughHome(p.token);
            assert(r.status === 200 && r.body.data.member_account === true, `${label} signs in on V: ${r.status} ${JSON.stringify(r.body)}`);
            people.push({ token: r.body.data.token, member: claims(r.body.data.token).sub });
        }
        const page = await V.json('/v1/admin/federation/overview', { headers: auth(V.ownerToken) });
        const row = (page.body?.data?.roster ?? []).find((x: any) => x.node_id === H_ID);
        openOnV = row?.member_accounts;
        assert(page.status === 200 && openOnV >= 2, `the roster row counts them: ${page.status} ${JSON.stringify(row)}`);
        const odd = await V.json(`/v1/federation/peers/${H_ID}?close_member_accounts=perhaps`, { method: 'DELETE', headers: auth(V.ownerToken) });
        assert(odd.status === 400 && odd.body.error?.code === 'VALIDATION_ERROR', `an unclear choice is refused: ${odd.status} ${JSON.stringify(odd.body)}`);
        assert((await V.storage.getFederationPeer(H_ID))?.status === 'active', 'and H is still an active peer');
        const gone = await V.json(`/v1/federation/peers/${H_ID}`, { method: 'DELETE', headers: auth(V.ownerToken) });
        assert(gone.status === 200 && gone.body.data.member_accounts_open === openOnV && gone.body.data.member_accounts_closed === 0,
            `the answer counts them: ${gone.status} ${JSON.stringify(gone.body)}`);
        for (const p of people) {
            const me = await V.json('/v1/ghii/me', { headers: auth(p.token) });
            assert(me.status === 200, `${p.member} still works on V: ${me.status}`);
        }
    });

    await test('the operator\'s AI cuts H off and closes the accounts in the same step: their sessions end, the accounts stay', async () => {
        const op = { name: V.ownerName, token: V.ownerToken };
        const agent = await makeAgent(V.baseUrl, op as never, ['operator:admin'], `maai${stamp}`.slice(0, 30));
        const ai = await openSession(V.baseUrl, agent.token, 'member-accounts');
        const out = await callTool(ai, 'aimeat_admin_federation_peer_remove', { node_id: H_ID, emergency: true, close_member_accounts: true });
        assert(!out.isError && out.data.member_accounts_closed === openOnV && out.data.member_accounts_open === 0, `closed: ${out.text.slice(0, 500)}`);
        for (const p of people) {
            const me = await V.json('/v1/ghii/me', { headers: auth(p.token) });
            assert(me.status === 401, `the session of ${p.member} has ended: ${me.status} ${JSON.stringify(me.body)}`);
            const row = await V.storage.getOwner(p.member);
            assert(!!row?.disabledAt && row.disabledBy === V.ownerName, `closed by V's operator, not deleted: ${JSON.stringify(row)}`);
        }
        const back = await V.json(`/v1/admin/owners/${people[0].member}/enable`, { method: 'POST', headers: auth(V.ownerToken) });
        assert(back.status === 200 && !(await V.storage.getOwner(people[0].member))?.disabledAt, `the operator opens one again: ${back.status}`);
    });
} finally {
    for (const s of servers) await new Promise<void>(r => s.close(() => r()));
}

finish();
