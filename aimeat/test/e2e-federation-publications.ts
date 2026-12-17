/**
 * @file test/e2e-federation-publications.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A publication network, end to end (federation phase E; decisions P11, P12, P17, P18, P19).
 *   Three in-process nodes and one agent with its own key and no node:
 *     - V publishes a manual; A is a partner's node, R a reseller's node below A; K is an agent's key.
 *     - V gives A and K signed use-right credentials with audience tags; A follows, keeps a local copy and
 *       sees only the changes of its audience; K reads the changes with its own signed request.
 *     - A sends feedback; V answers it on the same statuses as app feedback and lists it as a known issue
 *       of its audience, which another audience does not see and which names no sender.
 *     - A acknowledges a safety notice and V reads who has; A narrows its credential for R, who follows,
 *       reads and sends feedback that names A as the one it came through; a wider narrowing is refused;
 *       with feedback taken through the chain, R's direct feedback is refused.
 *     - A change notice reaches A's node, which pulls by itself; revoking A's credential ends R's too.
 *     - Refusals: a request signed with another key, a forged credential, an agent without memory:write on
 *       the MCP tool, another account on V, each followed by a read that shows nothing changed.
 *   The three nodes follow the run's backend (test/helpers/own-node-db.ts).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-federation-publications
 * @version-history
 *   2026-12-17 — The publisher reads the partner's name on its feedback (holder_label), the label it gave the credential.
 *   v1.0.0 — 2026-12-16 — Initial (federation phase E).
 */
import type { Server } from 'node:http';
import { generateKeyPair } from '../src/auth/keypair.js';
import { signRequestWithKey } from '../src/services/signed-node-request.js';
import { publicationRequestFields } from '../src/services/federation/publications/holder-ops.js';
import { holderIdOf } from '../src/services/federation/publications/documents.js';
import { bootNode, setupOperator, auth, sleep, type NodeState } from './helpers/federation-two-node.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { BASE as RUNNER_BASE, test, assert, expectRefusal, finish } from './helpers/harness.js';
import { sameJson } from './helpers/same-json.js';

const stamp = Date.now().toString(36);
const V_ID = `aimeat-publisher-${stamp}`;
const A_ID = `aimeat-partner-${stamp}`;
const R_ID = `aimeat-reseller-${stamp}`;

let V!: NodeState;
let A!: NodeState;
let R!: NodeState;
let K!: { publicKey: string; privateKey: string };
let credA: any[] = [];
let credK: any[] = [];
let credR: any[] = [];
let serialA = '';

/** K, an agent with no node, asks V with its own key. */
async function asK(path: 'query' | 'feedback' | 'ack', body: Record<string, unknown>, key = K): Promise<{ status: number; body: any }> {
    const route = `/v1/federation/publications/${encodeURIComponent(V.ownerName)}/manual/${path}`;
    const full = { credential: credK, ...body };
    const holder = holderIdOf({ key: K.publicKey });
    const headers = await signRequestWithKey(key.privateKey, holder, V_ID, publicationRequestFields('POST', route, full));
    return V.json(route, { method: 'POST', headers, body: JSON.stringify(full) });
}
const followBase = (node: NodeState, publisher = V_ID) => `/v1/publications/following/${encodeURIComponent(publisher)}/manual`;
const local = async (node: NodeState) => (await node.json(followBase(node), { headers: auth(node.ownerToken) })).body?.data?.following;

console.log('\n=== A publication network ===\n');

const servers: Server[] = [];
try {
    await test('V, A and R boot; V makes the manual with narrowing on, and the prices without it', async () => {
        V = await bootNode(suitePort(31700, RUNNER_BASE), V_ID, {});
        servers.push(V.server);
        A = await bootNode(suitePort(31800, RUNNER_BASE), A_ID, {});
        servers.push(A.server);
        R = await bootNode(suitePort(31900, RUNNER_BASE), R_ID, {});
        servers.push(R.server);
        await setupOperator(V, `pubvop${stamp}`);
        await setupOperator(A, `pubaop${stamp}`);
        await setupOperator(R, `pubrop${stamp}`);
        K = await generateKeyPair();
        const m = await V.json('/v1/publications', { method: 'POST', headers: auth(V.ownerToken), body: JSON.stringify({ id: 'manual', title: 'Pump manual', narrowing: true }) });
        assert(m.status === 201, `manual: ${m.status} ${JSON.stringify(m.body)}`);
        const p = await V.json('/v1/publications', { method: 'POST', headers: auth(V.ownerToken), body: JSON.stringify({ id: 'prices', title: 'Price list' }) });
        assert(p.status === 201, `prices: ${p.status}`);
        const list = await V.json('/v1/publications', { headers: auth(V.ownerToken) });
        const ids = (list.body.data.publications as any[]).map(x => `${x.id}:${x.narrowing}`).sort();
        assert(JSON.stringify(ids) === '["manual:true","prices:false"]', `read back: ${JSON.stringify(ids)}`);
    });

    await test('V gives A (a node) and K (an agent key) credentials; a credential that may narrow is refused for the prices', async () => {
        const a = await V.json('/v1/publications/manual/credentials', { method: 'POST', headers: auth(V.ownerToken), body: JSON.stringify({
            holder_key: A.nodeKey.publicKey, holder_node: A_ID, label: 'Partner A', tags: { tier: ['gold'], lang: ['pt-PT', 'fi'] }, may_narrow: true, days: 30,
        }) });
        assert(a.status === 201 && Array.isArray(a.body.data.credential), `A: ${a.status} ${JSON.stringify(a.body)}`);
        credA = a.body.data.credential;
        serialA = a.body.data.serial;
        const k = await V.json('/v1/publications/manual/credentials', { method: 'POST', headers: auth(V.ownerToken), body: JSON.stringify({
            holder_key: K.publicKey, label: 'Agent K', tags: { tier: ['silver'], lang: ['fi'] }, days: 30,
        }) });
        assert(k.status === 201, `K: ${k.status}`);
        credK = k.body.data.credential;
        const wide = await V.json('/v1/publications/prices/credentials', { method: 'POST', headers: auth(V.ownerToken), body: JSON.stringify({ holder_key: K.publicKey, may_narrow: true }) });
        expectRefusal(wide, 409, 'NARROWING_OFF');
        const list = await V.json('/v1/publications', { headers: auth(V.ownerToken) });
        const live = Object.fromEntries((list.body.data.publications as any[]).map(x => [x.id, x.credentials_live]));
        assert(live.manual === 2 && live.prices === 0, `credentials read back: ${JSON.stringify(live)}`);
    });

    await test('V posts changes for audiences, one of them through its agent on MCP; an agent without memory:write is refused', async () => {
        const post = (b: Record<string, unknown>) => V.json('/v1/publications/manual/changes', { method: 'POST', headers: auth(V.ownerToken), body: JSON.stringify(b) });
        assert((await post({ title: 'v3.2 for everyone', version: '3.2' })).status === 201, 'change 1');
        assert((await post({ title: 'Portuguese torque table', ref: { lang: 'pt-PT', section: '4.1' }, audience: { lang: ['pt-PT'] } })).status === 201, 'change 2');
        assert((await post({ title: 'Silver price note', audience: { tier: ['silver'] } })).status === 201, 'change 3');
        const writer = await makeAgent(V.baseUrl, { name: V.ownerName, token: V.ownerToken }, ['memory:read', 'memory:write'], `pubwriter${stamp}`.slice(0, 30));
        const s = await openSession(V.baseUrl, writer.token, 'publications-writer');
        const safety = await callTool(s, 'aimeat_publication', { action: 'post', id: 'manual', kind: 'safety', title: 'Overheating risk on gold units', audience: { tier: ['gold'] } });
        assert(!safety.isError && safety.data?.change?.seq === 4, `safety notice on MCP: ${safety.text}`);
        const reader = await makeAgent(V.baseUrl, { name: V.ownerName, token: V.ownerToken }, ['memory:read'], `pubreader${stamp}`.slice(0, 30));
        const r = await openSession(V.baseUrl, reader.token, 'publications-reader');
        const refused = await callTool(r, 'aimeat_publication', { action: 'post', id: 'manual', title: 'not allowed' });
        assert(refused.isError && /SCOPE_DENIED/.test(refused.text), `memory:read alone is refused: ${refused.text}`);
        const listed = await V.json('/v1/publications', { headers: auth(V.ownerToken) });
        assert((listed.body.data.publications as any[]).find(p => p.id === 'manual')?.head === 4, `the refused post wrote nothing: ${JSON.stringify(listed.body.data)}`);
    });

    await test('A follows with its credential and its local copy holds only its audience\'s changes', async () => {
        const f = await A.json('/v1/publications/following', { method: 'POST', headers: auth(A.ownerToken), body: JSON.stringify({ publisher_url: V.baseUrl, publication: 'manual', credential: credA }) });
        assert(f.status === 201, `follow: ${f.status} ${JSON.stringify(f.body)}`);
        const copy = await local(A);
        const seqs = (copy.entries as any[]).map(e => e.seq);
        assert(JSON.stringify(seqs) === '[1,2,4]', `A sees 1, 2 and 4, not the silver note: ${JSON.stringify(seqs)}`);
        assert(copy.head === 4, `head: ${copy.head}`);
    });

    await test('K reads with its own key; another key and a forged credential are refused', async () => {
        const r = await asK('query', { what: 'changes', since: 0 });
        assert(r.status === 200, `K reads: ${r.status} ${JSON.stringify(r.body)}`);
        const doc = JSON.parse(r.body.data.changes.text);
        assert(JSON.stringify(doc.entries.map((e: any) => e.seq)) === '[1,3]', `K sees 1 and 3: ${JSON.stringify(doc.entries.map((e: any) => e.seq))}`);
        const other = await generateKeyPair();
        expectRefusal(await asK('query', { what: 'changes', since: 0 }, other), 401, 'UNAUTHORIZED');
        const forged = JSON.parse(credK[0].text);
        forged.tags = { tier: ['gold'], lang: ['fi'] };
        const saved = credK;
        credK = [{ ...saved[0], text: JSON.stringify(forged) }];
        expectRefusal(await asK('query', { what: 'changes', since: 0 }), 401, 'INVALID_CREDENTIAL');
        credK = saved;
        const again = JSON.parse((await asK('query', { what: 'changes', since: 0 })).body.data.changes.text);
        assert(!again.entries.some((e: any) => e.seq === 4), 'the forged audience opened nothing: K still does not see the gold notice');
    });

    await test('A sends feedback; V answers it, marks it fixed and lists it as a known issue of the Portuguese audience', async () => {
        const fb = await A.json(`${followBase(A)}/ask`, { method: 'POST', headers: auth(A.ownerToken), body: JSON.stringify({ what: 'feedback', kind: 'bug', text: 'Torque in 4.1 is wrong', target: { version: '3.2', section: '4.1', lang: 'pt-PT' } }) });
        assert(fb.status === 200 && fb.body.data.feedback?.status === 'new', `feedback: ${fb.status} ${JSON.stringify(fb.body)}`);
        const itemId = fb.body.data.feedback.id;
        const list = await V.json('/v1/publications/manual/feedback', { headers: auth(V.ownerToken) });
        const item = (list.body.data.items as any[]).find(i => i.id === itemId);
        assert(item?.holder === A_ID && item?.target?.lang === 'pt-PT' && item?.status === 'new', `V reads it: ${JSON.stringify(item)}`);
        assert(item?.holder_label === 'Partner A', `V reads the partner by the name it gave the credential: ${JSON.stringify(item)}`);
        const upd = await V.json(`/v1/publications/manual/feedback/${itemId}`, { method: 'PATCH', headers: auth(V.ownerToken), body: JSON.stringify({
            status: 'fixed', fixed_version: '3.3', reply: 'Fixed in 3.3', known: { title: 'Torque table wrong in pt-PT 3.2', audience: { lang: ['pt-PT'] } },
        }) });
        assert(upd.status === 200 && upd.body.data.item.status === 'fixed', `update: ${upd.status}`);
        const status = await A.json(`${followBase(A)}/ask`, { method: 'POST', headers: auth(A.ownerToken), body: JSON.stringify({ what: 'status' }) });
        const mine = (status.body.data.items as any[]).find(i => i.id === itemId);
        assert(mine?.status === 'fixed' && mine?.fixed_version === '3.3' && mine?.reply === 'Fixed in 3.3', `A reads the status back: ${JSON.stringify(mine)}`);
        const known = await A.json(`${followBase(A)}/ask`, { method: 'POST', headers: auth(A.ownerToken), body: JSON.stringify({ what: 'known' }) });
        const k = (known.body.data.known as any[])[0];
        assert(k?.title === 'Torque table wrong in pt-PT 3.2' && k.confirmations === 1, `known issue: ${JSON.stringify(known.body.data)}`);
        assert(!('holder' in k) && !('by' in k) && !('text' in k), `the known issue names no sender: ${JSON.stringify(k)}`);
        const kKnown = await asK('query', { what: 'known' });
        assert(Array.isArray(kKnown.body.data.known) && kKnown.body.data.known.length === 0, `K's audience does not see it: ${JSON.stringify(kKnown.body.data)}`);
    });

    await test('A acknowledges the safety notice and V reads who has; K, outside its audience, is refused', async () => {
        const ack = await A.json(`${followBase(A)}/ask`, { method: 'POST', headers: auth(A.ownerToken), body: JSON.stringify({ what: 'ack', seq: 4 }) });
        assert(ack.status === 200 && ack.body.data.acknowledged_at, `ack: ${ack.status} ${JSON.stringify(ack.body)}`);
        expectRefusal(await asK('ack', { seq: 4 }), 404, 'CHANGE_NOT_FOUND');
        const acks = await V.json('/v1/publications/manual/changes/4/acks', { headers: auth(V.ownerToken) });
        const who = (acks.body.data.acknowledged as any[]).map(a => a.holder);
        assert(sameJson(who, [A_ID]) && acks.body.data.waiting.length === 0, `acks read back: ${JSON.stringify(acks.body.data)}`);
    });

    await test('A narrows its credential for R, who follows and sends feedback through A; a wider narrowing is refused', async () => {
        const wide = await A.json(`${followBase(A)}/narrow`, { method: 'POST', headers: auth(A.ownerToken), body: JSON.stringify({ holder_key: R.nodeKey.publicKey, holder_node: R_ID, tags: { lang: ['de'] } }) });
        expectRefusal(wide, 403, 'NARROWING_WIDER');
        const n = await A.json(`${followBase(A)}/narrow`, { method: 'POST', headers: auth(A.ownerToken), body: JSON.stringify({ holder_key: R.nodeKey.publicKey, holder_node: R_ID, label: 'Reseller R', tags: { lang: ['pt-PT'] }, days: 10 }) });
        assert(n.status === 201 && n.body.data.credential.length === 2, `narrow: ${n.status} ${JSON.stringify(n.body).slice(0, 300)}`);
        credR = n.body.data.credential;
        const f = await R.json('/v1/publications/following', { method: 'POST', headers: auth(R.ownerToken), body: JSON.stringify({ publisher_url: V.baseUrl, publication: 'manual', credential: credR }) });
        assert(f.status === 201, `R follows: ${f.status} ${JSON.stringify(f.body)}`);
        assert(JSON.stringify(((await local(R)).entries as any[]).map(e => e.seq)) === '[1,2,4]', 'R reads its audience\'s changes');
        const fb = await R.json(`${followBase(R)}/ask`, { method: 'POST', headers: auth(R.ownerToken), body: JSON.stringify({ what: 'feedback', kind: 'question', text: 'Is 3.3 out in Brazil?', target: { region: 'BR' } }) });
        assert(fb.status === 200, `R's feedback: ${fb.status} ${JSON.stringify(fb.body)}`);
        const list = await V.json('/v1/publications/manual/feedback', { headers: auth(V.ownerToken) });
        const item = (list.body.data.items as any[]).find(i => i.id === fb.body.data.feedback.id);
        assert(item?.holder === holderIdOf({ key: R.nodeKey.publicKey }, true) && sameJson(item?.via, ['Partner A']), `V sees who it came through: ${JSON.stringify(item)}`);
    });

    await test('with feedback taken through the chain, R\'s direct feedback is refused and nothing is written', async () => {
        const before = (await V.json('/v1/publications/manual/feedback', { headers: auth(V.ownerToken) })).body.data.items.length;
        assert((await V.json('/v1/publications/manual', { method: 'PATCH', headers: auth(V.ownerToken), body: JSON.stringify({ feedback_route: 'chain' }) })).status === 200, 'route chain');
        const r = await R.json(`${followBase(R)}/ask`, { method: 'POST', headers: auth(R.ownerToken), body: JSON.stringify({ what: 'feedback', text: 'again' }) });
        expectRefusal(r, 403, 'FEEDBACK_VIA_ISSUER');
        const after = (await V.json('/v1/publications/manual/feedback', { headers: auth(V.ownerToken) })).body.data.items.length;
        assert(after === before, `nothing written: ${before} → ${after}`);
        assert((await V.json('/v1/publications/manual', { method: 'PATCH', headers: auth(V.ownerToken), body: JSON.stringify({ feedback_route: 'direct' }) })).status === 200, 'route direct');
    });

    await test('A\'s agent works the follow on MCP: reads the local copy, sends feedback and reads its status; without social:write it is refused', async () => {
        const worker = await makeAgent(A.baseUrl, { name: A.ownerName, token: A.ownerToken }, ['memory:read', 'social:write'], `pubaworker${stamp}`.slice(0, 30));
        const s = await openSession(A.baseUrl, worker.token, 'publications-follower');
        const read = await callTool(s, 'aimeat_publication_follow', { action: 'read', publisher: V_ID, publication: 'manual' });
        assert(!read.isError && read.data?.following?.head === 4, `local copy on MCP: ${read.text}`);
        const sent = await callTool(s, 'aimeat_publication_follow', { action: 'feedback', publisher: V_ID, publication: 'manual', kind: 'wish', text: 'Add a Finnish quick guide', lang: 'fi' });
        assert(!sent.isError && sent.data?.feedback?.status === 'new', `feedback on MCP: ${sent.text}`);
        const status = await callTool(s, 'aimeat_publication_follow', { action: 'status', publisher: V_ID, publication: 'manual' });
        assert((status.data?.items as any[])?.some(i => i.id === sent.data.feedback.id && i.kind === 'wish'), `read back on MCP: ${status.text}`);
        const reader = await makeAgent(A.baseUrl, { name: A.ownerName, token: A.ownerToken }, ['memory:read'], `pubafreader${stamp}`.slice(0, 30));
        const r = await openSession(A.baseUrl, reader.token, 'publications-follow-reader');
        const before = (await V.json('/v1/publications/manual/feedback', { headers: auth(V.ownerToken) })).body.data.items.length;
        const refused = await callTool(r, 'aimeat_publication_follow', { action: 'feedback', publisher: V_ID, publication: 'manual', text: 'not allowed' });
        assert(refused.isError && /SCOPE_DENIED/.test(refused.text), `memory:read alone is refused: ${refused.text}`);
        const after = (await V.json('/v1/publications/manual/feedback', { headers: auth(V.ownerToken) })).body.data.items.length;
        assert(after === before, `the refused feedback wrote nothing: ${before} → ${after}`);
    });

    await test('a new change reaches A\'s node as a notice, and A pulls it without being asked', async () => {
        assert((await V.json('/v1/publications/manual/changes', { method: 'POST', headers: auth(V.ownerToken), body: JSON.stringify({ title: 'v3.3', version: '3.3' }) })).status === 201, 'change 5');
        let head = 0;
        for (let i = 0; i < 40 && head < 5; i++) { await sleep(100); head = (await local(A)).head; }
        assert(head === 5, `A's copy pulled change 5 by itself: head ${head}`);
    });

    await test('another account on V cannot change the publication; nothing changes', async () => {
        const bob = await registerOwner(V.baseUrl, `pubbob${stamp}`);
        const r = await V.json('/v1/publications/manual/changes', { method: 'POST', headers: auth(bob.token), body: JSON.stringify({ title: 'not bob\'s' }) });
        expectRefusal(r, 404, 'PUBLICATION_NOT_FOUND');
        const list = await V.json('/v1/publications', { headers: auth(V.ownerToken) });
        assert((list.body.data.publications as any[]).find(p => p.id === 'manual')?.head === 5, 'the head is still 5');
    });

    await test('an agent without the permission words is refused on every signed-in route; nothing changes', async () => {
        const v = await makeAgent(V.baseUrl, { name: V.ownerName, token: V.ownerToken }, ['social:read'], `pubvnone${stamp}`.slice(0, 30));
        const a = await makeAgent(A.baseUrl, { name: A.ownerName, token: A.ownerToken }, ['social:read'], `pubanone${stamp}`.slice(0, 30));
        const vh = { ...auth(v.token) };
        const ah = { ...auth(a.token) };
        const body = (b: unknown) => JSON.stringify(b);
        const pubR = await V.json('/v1/publications', { headers: vh });
        assert(pubR.status === 403, `GET /v1/publications: ${pubR.status}`);
        const pubC = await V.json('/v1/publications', { method: 'POST', headers: vh, body: body({ id: 'nope', title: 'n' }) });
        assert(pubC.status === 403, `POST /v1/publications: ${pubC.status}`);
        const pubU = await V.json('/v1/publications/manual', { method: 'PATCH', headers: vh, body: body({ title: 'n' }) });
        assert(pubU.status === 403, `PATCH /v1/publications/{id}: ${pubU.status}`);
        const cr = await V.json('/v1/publications/manual/credentials', { method: 'POST', headers: vh, body: body({ holder_key: K.publicKey }) });
        assert(cr.status === 403, `POST /v1/publications/{id}/credentials: ${cr.status}`);
        const rv = await V.json(`/v1/publications/manual/credentials/${serialA}`, { method: 'DELETE', headers: vh });
        assert(rv.status === 403, `DELETE /v1/publications/{id}/credentials/{serial}: ${rv.status}`);
        const ch = await V.json('/v1/publications/manual/changes', { method: 'POST', headers: vh, body: body({ title: 'n' }) });
        assert(ch.status === 403, `POST /v1/publications/{id}/changes: ${ch.status}`);
        const ak = await V.json('/v1/publications/manual/changes/4/acks', { headers: vh });
        assert(ak.status === 403, `GET /v1/publications/{id}/changes/{seq}/acks: ${ak.status}`);
        const fl = await V.json('/v1/publications/manual/feedback', { headers: vh });
        assert(fl.status === 403, `GET /v1/publications/{id}/feedback: ${fl.status}`);
        const fu = await V.json('/v1/publications/manual/feedback/none', { method: 'PATCH', headers: vh, body: body({ status: 'read' }) });
        assert(fu.status === 403, `PATCH /v1/publications/{id}/feedback/{itemId}: ${fu.status}`);
        const flw = await A.json('/v1/publications/following', { headers: ah });
        assert(flw.status === 403, `GET /v1/publications/following: ${flw.status}`);
        const fo = await A.json('/v1/publications/following', { method: 'POST', headers: ah, body: body({ publisher_url: V.baseUrl, publication: 'manual', credential: credA }) });
        assert(fo.status === 403, `POST /v1/publications/following: ${fo.status}`);
        const rd = await A.json(`/v1/publications/following/${encodeURIComponent(V_ID)}/manual`, { headers: ah });
        assert(rd.status === 403, `GET /v1/publications/following/{publisher}/{id}: ${rd.status}`);
        const un = await A.json(`/v1/publications/following/${encodeURIComponent(V_ID)}/manual`, { method: 'DELETE', headers: ah });
        assert(un.status === 403, `DELETE /v1/publications/following/{publisher}/{id}: ${un.status}`);
        const pl = await A.json(`/v1/publications/following/${encodeURIComponent(V_ID)}/manual/pull`, { method: 'POST', headers: ah });
        assert(pl.status === 403, `POST /v1/publications/following/{publisher}/{id}/pull: ${pl.status}`);
        const as = await A.json(`/v1/publications/following/${encodeURIComponent(V_ID)}/manual/ask`, { method: 'POST', headers: ah, body: body({ what: 'feedback', text: 'n' }) });
        assert(as.status === 403, `POST /v1/publications/following/{publisher}/{id}/ask: ${as.status}`);
        const nw = await A.json(`/v1/publications/following/${encodeURIComponent(V_ID)}/manual/narrow`, { method: 'POST', headers: ah, body: body({ holder_key: K.publicKey }) });
        assert(nw.status === 403, `POST /v1/publications/following/{publisher}/{id}/narrow: ${nw.status}`);
        // Nothing changed: the publications, the feedback and A's follow read as before.
        const list = await V.json('/v1/publications', { headers: auth(V.ownerToken) });
        assert((list.body.data.publications as any[]).length === 2 && (list.body.data.publications as any[]).find(p => p.id === 'manual')?.head === 5, 'V\'s publications unchanged');
        assert((await local(A))?.head === 5, 'A\'s follow and its local copy are still there');
    });

    await test('revoking A\'s credential ends A\'s and R\'s, and the list reads one live credential', async () => {
        const rv = await V.json(`/v1/publications/manual/credentials/${serialA}`, { method: 'DELETE', headers: auth(V.ownerToken) });
        assert(rv.status === 200, `revoke: ${rv.status}`);
        expectRefusal(await A.json(`${followBase(A)}/pull`, { method: 'POST', headers: auth(A.ownerToken) }), 403, 'CREDENTIAL_REVOKED');
        expectRefusal(await R.json(`${followBase(R)}/pull`, { method: 'POST', headers: auth(R.ownerToken) }), 403, 'CREDENTIAL_REVOKED');
        const list = await V.json('/v1/publications', { headers: auth(V.ownerToken) });
        assert((list.body.data.publications as any[]).find(p => p.id === 'manual')?.credentials_live === 1, 'one live credential left (K)');
    });
} finally {
    for (const s of servers) s.close();
}

finish();
