/**
 * @file test/e2e-refusals-account.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The refusal of the account holder's own routes that no suite refused yet
 *   (check:denial-coverage): the owner's tab mounts and settings, the personal node anchor, a
 *   passkey's name, a contact's "together", sharing groups, knowledge package links, a memory key's
 *   origins, the consent summary, the portfolio catalog, notifications, signal streams, a board
 *   reaction, the inbox organiser, an agent's thread and outbound connections. Two kinds of second
 *   principal, each the one the route's own check is about:
 *   - alice's agent holding contacts:read only: refused with 403 ACCESS_DENIED where the route is
 *     the owner's in person (requireRole('owner'), requireOwnerPrincipal) and with 403 SCOPE_DENIED
 *     where it asks a permission word the agent was not given;
 *   - bob, another owner: refused with 403 FORBIDDEN on alice's personal node, and answered as for
 *     a missing record (404) where the route hides alice's record from him.
 *   The rightful caller's same call answers 2xx beside each refusal, and a refused write changes
 *   nothing: the agent defaults, the anchor's visibility, the passkey's label, the group member's
 *   permissions, the package's links, the key's origins, the unread count, the stream, the
 *   reaction and the inbox settings stay as they were.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-refusals-account
 * @version-history
 *   2026-12-15 — Rule 2b: test 16 reads alice's connections after the agent's refused attach.
 *   v1.0.0 — 2026-12-15 — Initial
 */
import { BASE, assert, expectHiddenFromOther, finish, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, type McpAgent } from './helpers/mcp-session.js';
import { SoftAuthenticator } from './helpers/soft-authenticator.js';

type Body = Record<string, any>;
const stamp = Date.now().toString(36).slice(-6);
/** What the node believes its own address is, which a passkey's origin must match. */
const ORIGIN = process.env.AIMEAT_BASE_URL ?? BASE;

/** One call as `token`, answering the status, the error code and the parsed body. */
async function call(method: string, path: string, token: string, body?: unknown): Promise<{ status: number; code: string; body: Body }> {
    const res = await fetch(`${BASE}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    let parsed: Body = {};
    try { parsed = JSON.parse(text) as Body; } catch { /* stays empty */ }
    return { status: res.status, code: String(parsed.error?.code ?? parsed.code ?? ''), body: parsed };
}
const show = (r: { status: number; code: string; body?: Body }) => `${r.status} ${r.code} ${JSON.stringify(r.body?.error ?? '').slice(0, 200)}`;

console.log('\n=== Account holder routes: refusals ===\n');

let alice = { name: '', token: '', ghii: '' };
let bob = { name: '', token: '', ghii: '' };
let agent!: McpAgent;

await test('Setup: alice, her agent holding contacts:read only, and bob', async () => {
    const a = await registerOwner(BASE, `accrefa${stamp}`);
    const b = await registerOwner(BASE, `accrefb${stamp}`);
    alice = { name: a.name, token: a.token, ghii: a.ghii };
    bob = { name: b.name, token: b.token, ghii: b.ghii };
    agent = await makeAgent(BASE, alice, ['contacts:read']);
    assert(JSON.stringify(agent.scopes) === '["contacts:read"]', `the agent's scopes: ${JSON.stringify(agent.scopes)}`);
});

await test('1. the owner\'s tab mounts are hers in person: the Knowledge tab, Living Docs, the Notebook and the notification senders', async () => {
    const kt = await call('GET', '/v1/knowledge/tab', agent.token);
    assert(kt.status === 403 && kt.code === 'ACCESS_DENIED', `the agent reads the Knowledge tab: ${show(kt)}`);
    const ld = await call('GET', '/v1/living-docs', agent.token);
    assert(ld.status === 403 && ld.code === 'ACCESS_DENIED', `the agent reads Living Docs: ${show(ld)}`);
    const nb = await call('GET', '/v1/notebook', agent.token);
    assert(nb.status === 403 && nb.code === 'ACCESS_DENIED', `the agent reads the Notebook: ${show(nb)}`);
    const ns = await call('GET', '/v1/notifications/senders', agent.token);
    assert(ns.status === 403 && ns.code === 'ACCESS_DENIED', `the agent reads the notification senders: ${show(ns)}`);
    for (const path of ['/v1/knowledge/tab', '/v1/living-docs', '/v1/notebook', '/v1/notifications/senders']) {
        const own = await call('GET', path, alice.token);
        assert(own.status === 200, `alice reads ${path}: ${show(own)}`);
    }
});

await test('2. the living documents\' pulse is run by the owner in person: the agent is refused', async () => {
    const r = await call('POST', '/v1/living/pulse-due', agent.token, {});
    assert(r.status === 403 && r.code === 'ACCESS_DENIED', `the agent runs the pulse: ${show(r)}`);
    const own = await call('POST', '/v1/living/pulse-due', alice.token, {});
    assert(own.status === 200, `alice runs the pulse: ${show(own)}`);
});

await test('3. the agent defaults: the agent may neither read nor set them, and they stay as alice set them', async () => {
    const set = await call('PUT', '/v1/owner/agent-defaults', alice.token, { rules: [{ id: 'r1', description: 'Answer in Finnish' }] });
    assert(set.status === 200, `alice sets the defaults: ${show(set)}`);
    const read = await call('GET', '/v1/owner/agent-defaults', agent.token);
    assert(read.status === 403 && read.code === 'ACCESS_DENIED', `the agent reads the defaults: ${show(read)}`);
    const write = await call('PUT', '/v1/owner/agent-defaults', agent.token, { rules: [] });
    assert(write.status === 403 && write.code === 'ACCESS_DENIED', `the agent sets the defaults: ${show(write)}`);
    const own = await call('GET', '/v1/owner/agent-defaults', alice.token);
    const rules = (own.body.data?.defaults?.rules ?? []) as Body[];
    assert(own.status === 200 && rules.length === 1 && rules[0]!.id === 'r1', `the refused write changed the defaults: ${show(own)} ${JSON.stringify(rules)}`);
});

await test('4. "together" with a contact is read by the owner in person: the agent is refused', async () => {
    const path = `/v1/contacts/${encodeURIComponent(bob.ghii)}/together`;
    const r = await call('GET', path, agent.token);
    assert(r.status === 403 && r.code === 'ACCESS_DENIED', `the agent reads together: ${show(r)}`);
    const own = await call('GET', `/v1/contacts/${encodeURIComponent(bob.ghii)}/together`, alice.token);
    assert(own.status === 200, `alice reads together: ${show(own)}`);
});

await test('5. a personal node: bob may not change, read the notices of, or remove alice\'s node, nor may her agent', async () => {
    const nodeId = `personal-refusal-${stamp}`;
    const made = await call('POST', '/v1/personal/anchor', alice.token, { node_id: nodeId, owner_name: alice.name, public_key: 'test-key-base64', agent_gaiis: [], visibility: 'private' });
    assert(made.status === 201, `alice anchors a node: ${show(made)}`);

    const vis = await call('PATCH', `/v1/personal/anchor/${nodeId}`, bob.token, { visibility: 'public' });
    assert(vis.status === 403 && vis.code === 'FORBIDDEN', `bob changes the visibility: ${show(vis)}`);
    const agentVis = await call('PATCH', `/v1/personal/anchor/${nodeId}`, agent.token, { visibility: 'public' });
    assert(agentVis.status === 403 && agentVis.code === 'ACCESS_DENIED', `the agent changes the visibility: ${show(agentVis)}`);
    const notes = await call('GET', `/v1/personal/anchor/${nodeId}/notifications`, bob.token);
    assert(notes.status === 403 && notes.code === 'FORBIDDEN', `bob reads the node's notification settings: ${show(notes)}`);
    const ownNotes = await call('GET', `/v1/personal/anchor/${nodeId}/notifications`, alice.token);
    assert(ownNotes.status === 200, `alice reads them: ${show(ownNotes)}`);
    const gone = await call('DELETE', `/v1/personal/anchor/${nodeId}`, bob.token);
    assert(gone.status === 403 && gone.code === 'FORBIDDEN', `bob removes the node: ${show(gone)}`);
    const agentGone = await call('DELETE', `/v1/personal/anchor/${nodeId}`, agent.token);
    assert(agentGone.status === 403 && agentGone.code === 'ACCESS_DENIED', `the agent removes the node: ${show(agentGone)}`);

    const ownVis = await call('PATCH', `/v1/personal/anchor/${nodeId}`, alice.token, { visibility: 'private' });
    assert(ownVis.status === 200 && ownVis.body.data.visibility === 'private', `the node is still alice's and private: ${show(ownVis)}`);
    const ownGone = await call('DELETE', `/v1/personal/anchor/${nodeId}`, alice.token);
    assert(ownGone.status === 200, `alice removes her node: ${show(ownGone)}`);
});

await test('6. a passkey\'s name is the account holder\'s: the agent is refused, bob finds no such key; alice renames it', async () => {
    const device = new SoftAuthenticator(ORIGIN, new URL(ORIGIN).hostname);
    const opts = await call('POST', '/v1/ghii/passkeys/register/options', alice.token, {});
    assert(opts.status === 200, `passkey options: ${show(opts)}`);
    const reg = await call('POST', '/v1/ghii/passkeys/register/verify', alice.token, { ceremony_id: opts.body.data.ceremony_id, response: device.register(opts.body.data.options), label: 'Phone' });
    assert(reg.status === 201, `register the passkey: ${show(reg)}`);
    const id = encodeURIComponent(reg.body.data.passkey.id as string);

    const byAgent = await call('PATCH', `/v1/ghii/passkeys/${id}`, agent.token, { label: 'Agent named it' });
    assert(byAgent.status === 403 && byAgent.code === 'ACCESS_DENIED', `the agent renames the passkey: ${show(byAgent)}`);
    const byBob = await call('PATCH', `/v1/ghii/passkeys/${id}`, bob.token, { label: 'Bob named it' });
    expectHiddenFromOther(byBob, 'bob renames alice\'s passkey');
    const list = await call('GET', '/v1/ghii/passkeys', alice.token);
    assert(((list.body.data?.passkeys ?? []) as Body[]).some(k => k.label === 'Phone'), `a refused rename changed the label: ${JSON.stringify(list.body.data?.passkeys)}`);
    const own = await call('PATCH', `/v1/ghii/passkeys/${id}`, alice.token, { label: 'Work phone' });
    assert(own.status === 200 && own.body.data.label === 'Work phone', `alice renames her passkey: ${show(own)}`);
    await call('DELETE', `/v1/ghii/passkeys/${id}`, alice.token);
});

await test('7. a sharing group: the agent may neither read its shares nor change a member, and bob, a member, may not change his own permissions', async () => {
    const g = await call('POST', '/v1/groups', alice.token, { name: `Team ${stamp}`, members: [{ identifier: bob.ghii, identifier_type: 'ghii', permissions: { read: true, write: false } }] });
    assert(g.status === 201, `alice makes a group: ${show(g)}`);
    const gid = g.body.data.group.id as string;
    const member = encodeURIComponent(bob.ghii);

    const shares = await call('GET', `/v1/groups/${gid}/shares`, agent.token);
    assert(shares.status === 403 && shares.code === 'SCOPE_DENIED', `the agent reads the group's shares: ${show(shares)}`);
    const ownShares = await call('GET', `/v1/groups/${gid}/shares`, alice.token);
    assert(ownShares.status === 200, `alice reads the group's shares: ${show(ownShares)}`);

    const patch = await call('PATCH', `/v1/groups/${gid}/members/${member}`, agent.token, { permissions: { read: true, write: true } });
    assert(patch.status === 403 && patch.code === 'SCOPE_DENIED', `the agent changes a member: ${show(patch)}`);
    const bobPatch = await call('PATCH', `/v1/groups/${gid}/members/${member}`, bob.token, { permissions: { read: true, write: true } });
    assert(bobPatch.status === 403 && bobPatch.code === 'ACCESS_DENIED', `bob, a member, gives himself write: ${show(bobPatch)}`);
    const read = await call('GET', `/v1/groups/${gid}`, alice.token);
    const m = ((read.body.data?.group?.members ?? []) as Body[]).find(x => x.identifier === bob.ghii);
    assert(m?.permissions?.write === false, `a refused change gave the member write: ${JSON.stringify(m)}`);
    const own = await call('PATCH', `/v1/groups/${gid}/members/${member}`, alice.token, { permissions: { read: true, write: true } });
    assert(own.status === 200, `alice changes the member: ${show(own)}`);
});

await test('8. a knowledge package\'s links: the agent may neither add nor remove one nor list the broken ones; bob finds no such package', async () => {
    const imported = await call('POST', '/v1/knowledge/import', alice.token, {
        package: {
            type: 'knowledge-package', name: `Refusals ${stamp}`, version: '1.0.0', content_type: 'idea', tags: [`r${stamp}`], language: 'en', maturity: 'draft',
            synthesis: { level: 'original', description: 'test' }, references: [], links: [],
            entries: [{ key: 'body', title: 'Body', visibility: 'private' }],
            sharing: { catalog_listed: false, allow_clone: false, toll_morsels: 0 },
        },
        entry_data: { body: { title: 'Body', description: 'body' } },
    });
    assert(imported.status === 201, `alice imports a package: ${show(imported)}`);
    const pkg = imported.body.data.package_id as string;
    const target = `packages/refusal-missing-${stamp}/manifest`;
    const ownLink = await call('POST', `/v1/knowledge/${pkg}/link`, alice.token, { target, relation: 'references', description: 'kept' });
    assert(ownLink.status === 201, `alice adds a link: ${show(ownLink)}`);

    const add = await call('POST', `/v1/knowledge/${pkg}/link`, agent.token, { target: `packages/x-${stamp}/manifest`, relation: 'extends', description: 'agent' });
    assert(add.status === 403 && add.code === 'SCOPE_DENIED', `the agent adds a link: ${show(add)}`);
    const del = await call('DELETE', `/v1/knowledge/${pkg}/link`, agent.token, { target });
    assert(del.status === 403 && del.code === 'SCOPE_DENIED', `the agent removes a link: ${show(del)}`);
    const broken = await call('GET', `/v1/knowledge/${pkg}/broken-links`, agent.token);
    assert(broken.status === 403 && broken.code === 'SCOPE_DENIED', `the agent lists the broken links: ${show(broken)}`);
    const bobDel = await call('DELETE', `/v1/knowledge/${pkg}/link`, bob.token, { target });
    expectHiddenFromOther(bobDel, 'bob removes a link of alice\'s package');

    const links = await call('GET', `/v1/knowledge/${pkg}/links`, alice.token);
    const descs = ((links.body.data?.links ?? []) as Body[]).map(l => l.description);
    assert(JSON.stringify(descs) === '["kept"]', `a refused call changed the links: ${JSON.stringify(descs)}`);
    const ownBroken = await call('GET', `/v1/knowledge/${pkg}/broken-links`, alice.token);
    assert(ownBroken.status === 200 && ownBroken.body.data.count === 1, `alice lists the broken link: ${show(ownBroken)} ${JSON.stringify(ownBroken.body.data)}`);
    const ownDel = await call('DELETE', `/v1/knowledge/${pkg}/link`, alice.token, { target });
    assert(ownDel.status === 200, `alice removes the link: ${show(ownDel)}`);
});

await test('9. a memory key\'s origins: the agent may neither read nor set them, bob finds no such key; alice may', async () => {
    const key = `notes.refusal.${stamp}`;
    const rec = await call('POST', '/v1/memory', alice.token, { key, value: { text: 'origins' }, visibility: 'private' });
    assert(rec.status === 201, `alice writes a record: ${show(rec)}`);
    const path = `/v1/memory/cors/${encodeURIComponent(key)}`;

    const read = await call('GET', `/v1/memory/cors/${encodeURIComponent(key)}`, agent.token);
    assert(read.status === 403 && read.code === 'SCOPE_DENIED', `the agent reads the origins: ${show(read)}`);
    const write = await call('PUT', `/v1/memory/cors/${encodeURIComponent(key)}`, agent.token, { allowed_origins: ['https://agent.example'] });
    assert(write.status === 403 && write.code === 'SCOPE_DENIED', `the agent sets the origins: ${show(write)}`);
    expectHiddenFromOther(await call('GET', path, bob.token), 'bob reads the origins of alice\'s key');
    const own = await call('GET', `/v1/memory/cors/${encodeURIComponent(key)}`, alice.token);
    assert(own.status === 200 && own.body.data.allowed_origins === null, `the refused write set origins: ${show(own)} ${JSON.stringify(own.body.data)}`);
    const ownWrite = await call('PUT', `/v1/memory/cors/${encodeURIComponent(key)}`, alice.token, { allowed_origins: ['https://alice.example'] });
    assert(ownWrite.status === 200, `alice sets the origins: ${show(ownWrite)}`);
});

await test('10. the consent summary, a key\'s rules and the portfolio catalog: the agent lacks the word, alice reads them', async () => {
    const summary = await call('GET', '/v1/permissions/summary', agent.token);
    assert(summary.status === 403 && summary.code === 'SCOPE_DENIED', `the agent reads the consent summary: ${show(summary)}`);
    const rules = await call('GET', `/v1/permissions/memory/notes.refusal.${stamp}`, agent.token);
    assert(rules.status === 403 && rules.code === 'SCOPE_DENIED', `the agent reads a key's rules: ${show(rules)}`);
    const catalog = await call('GET', '/v1/portfolio/catalog', agent.token);
    assert(catalog.status === 403 && catalog.code === 'SCOPE_DENIED', `the agent reads the portfolio catalog: ${show(catalog)}`);
    for (const path of ['/v1/permissions/summary', `/v1/permissions/memory/notes.refusal.${stamp}`, '/v1/portfolio/catalog']) {
        const own = await call('GET', path, alice.token);
        assert(own.status === 200, `alice reads ${path}: ${show(own)}`);
    }
});

await test('11. marking notifications read needs memory:write: the agent is refused and the unread count stays', async () => {
    const made = await call('POST', '/v1/notifications', alice.token, { title: `Refusal check ${stamp}` });
    assert(made.status === 201, `alice notifies herself: ${show(made)}`);
    const before = (await call('GET', '/v1/notifications', alice.token)).body.data.unread as number;
    assert(before >= 1, `an unread notification: ${before}`);
    const r = await call('POST', '/v1/notifications/read', agent.token, { all: true });
    assert(r.status === 403 && r.code === 'SCOPE_DENIED', `the agent marks them read: ${show(r)}`);
    const after = (await call('GET', '/v1/notifications', alice.token)).body.data.unread as number;
    assert(after === before, `the refused call marked notifications read: ${after} against ${before}`);
    const own = await call('POST', '/v1/notifications/read', alice.token, { all: true });
    assert(own.status === 200 && own.body.data.marked >= 1, `alice marks them read: ${show(own)}`);
});

await test('12. a signal stream: the agent may neither list nor delete one, and bob\'s delete reaches none of alice\'s', async () => {
    const streamId = `refusal-${stamp}`;
    const made = await call('POST', '/v1/signals/streams', alice.token, { stream_id: streamId, label: 'Refusals page', channel: 'page' });
    assert(made.status === 200, `alice makes a stream: ${show(made)}`);
    const list = await call('GET', '/v1/signals/streams', agent.token);
    assert(list.status === 403 && list.code === 'SCOPE_DENIED', `the agent lists the streams: ${show(list)}`);
    const del = await call('DELETE', `/v1/signals/streams/${streamId}`, agent.token);
    assert(del.status === 403 && del.code === 'SCOPE_DENIED', `the agent deletes the stream: ${show(del)}`);
    await call('DELETE', `/v1/signals/streams/${streamId}`, bob.token);
    const own = await call('GET', '/v1/signals/streams', alice.token);
    assert(own.status === 200 && ((own.body.data.streams ?? []) as Body[]).some(s => s.streamId === streamId), `the stream is gone after the refused deletes: ${show(own)}`);
    const ownDel = await call('DELETE', `/v1/signals/streams/${streamId}`, alice.token);
    assert(ownDel.status === 200, `alice deletes her stream: ${show(ownDel)}`);
});

await test('13. a board reaction: the agent without social:write may not take alice\'s back; alice takes it back', async () => {
    const board = await call('POST', '/v1/boards', alice.token, { name: `Refusals ${stamp}`, visibility: 'shared' });
    assert(board.status === 201, `alice makes a board: ${show(board)}`);
    const bid = board.body.data.id as string;
    const post = await call('POST', `/v1/boards/${bid}/posts`, alice.token, { title: 'Hello', body: 'A post to react to' });
    assert(post.status === 201, `alice posts: ${show(post)}`);
    const pid = post.body.data.id as string;
    const react = await call('POST', `/v1/boards/${bid}/posts/${pid}/react`, alice.token, { reaction: 'like' });
    assert(react.status === 200, `alice reacts: ${show(react)}`);

    const r = await call('DELETE', `/v1/boards/${bid}/posts/${pid}/react?reaction=like`, agent.token);
    assert(r.status === 403 && r.code === 'SCOPE_DENIED', `the agent takes the reaction back: ${show(r)}`);
    // The reaction is still there: taking back one that is gone answers 404.
    const own = await call('DELETE', `/v1/boards/${bid}/posts/${pid}/react?reaction=like`, alice.token);
    assert(own.status === 200 && own.body.data.unreacted === true, `alice takes her reaction back: ${show(own)}`);
    await call('DELETE', `/v1/boards/${bid}`, alice.token);
});

await test('14. the inbox organiser: the agent without messages:organize-as-owner may neither change the settings nor archive; alice may', async () => {
    const set = await call('PUT', '/v1/messages/organize', alice.token, { fold_same_subject: true });
    assert(set.status === 200 && set.body.data.fold_same_subject === true, `alice sets the inbox settings: ${show(set)}`);
    const before = (await call('GET', '/v1/messages/organize', alice.token)).body.data as Body;

    const put = await call('PUT', '/v1/messages/organize', agent.token, { fold_same_subject: false });
    assert(put.status === 403 && put.code === 'SCOPE_DENIED', `the agent changes the settings: ${show(put)}`);
    const arch = await call('POST', '/v1/messages/organize/archive', agent.token, { conversation_ids: [`conv-refusal-${stamp}`] });
    assert(arch.status === 403 && arch.code === 'SCOPE_DENIED', `the agent archives: ${show(arch)}`);
    const after = (await call('GET', '/v1/messages/organize', alice.token)).body.data as Body;
    assert(after.fold_same_subject === true && after.archived_count === before.archived_count, `a refused call changed the inbox: ${JSON.stringify(after)}`);

    const own = await call('POST', '/v1/messages/organize/archive', alice.token, { conversation_ids: [`conv-refusal-${stamp}`] });
    assert(own.status === 200, `alice archives: ${show(own)}`);
});

await test('15. an agent\'s thread needs messages:read: the agent without it is refused, the owner reads it', async () => {
    const r = await call('GET', `/v1/messages/agent-thread/conv-refusal-${stamp}`, agent.token);
    assert(r.status === 403 && r.code === 'SCOPE_DENIED', `the agent reads a thread: ${show(r)}`);
    const own = await call('GET', `/v1/messages/agent-thread/conv-refusal-${stamp}`, alice.token);
    assert(own.status === 200 && Array.isArray(own.body.data.messages), `alice reads the thread: ${show(own)}`);
});

await test('16. outbound connections: the agent without connections:write or connections:use is refused', async () => {
    const attach = await call('POST', '/v1/connections/attach', agent.token, { provider: 'bluesky', fields: { identifier: 'x', password: 'y' } });
    assert(attach.status === 403 && attach.code === 'SCOPE_DENIED', `the agent attaches an account: ${show(attach)}`);
    const conns = await call('GET', '/v1/connections', alice.token);
    assert(conns.status === 200 && !JSON.stringify(conns.body.data ?? {}).includes('bluesky'), `the refused attach stored a connection: ${show(conns)}`);
    const deleg = await call('POST', `/v1/connections/conn-${stamp}/delegations`, agent.token, { app_id: 'x', action: 'post' });
    assert(deleg.status === 403 && deleg.code === 'SCOPE_DENIED', `the agent delegates a connection: ${show(deleg)}`);
    const replies = await call('POST', `/v1/connections/attempts/att-${stamp}/replies`, agent.token, {});
    assert(replies.status === 403 && replies.code === 'SCOPE_DENIED', `the agent reads the replies: ${show(replies)}`);
    // A provider that answers is a stand-in server of its own (e2e-connections), out of proportion
    // here, and a real provider is never called from a test: alice's same calls pass the scope
    // gate and are answered for a provider, a connection and an attempt this node does not hold.
    const ownAttach = await call('POST', '/v1/connections/attach', alice.token, { provider: `no-such-provider-${stamp}`, fields: { identifier: 'x', password: 'y' } });
    assert(ownAttach.status === 404 && ownAttach.code === 'UNKNOWN_PROVIDER', `alice attaches an account: ${show(ownAttach)}`);
    const ownDeleg = await call('POST', `/v1/connections/conn-${stamp}/delegations`, alice.token, { app_id: 'x', action: 'post' });
    assert(ownDeleg.status === 404 && ownDeleg.code === 'NOT_FOUND', `alice delegates a connection: ${show(ownDeleg)}`);
    const ownReplies = await call('POST', `/v1/connections/attempts/att-${stamp}/replies`, alice.token, {});
    assert(ownReplies.status === 404 && ownReplies.code === 'NOT_FOUND', `alice reads the replies: ${show(ownReplies)}`);
});

finish();
