/**
 * @file e2e-intake-visitor-links.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a public form's visitor can and cannot change (unit review 2026-12-10).
 *   - X-7e6a6818e3, F-6c30a43fe7: a visitor who writes a link to the form owner's private file into a
 *     submission or a conversation turn no longer opens that file to the workspace's members. The
 *     publish bound every file the value linked under the form owner's identity.
 *   - F-97f573096d (decision 1b, 2026-12-11): a form keeps working when its owner may no longer write
 *     the space, and the submission is stored in the organism's own namespace; an archived workspace's
 *     form takes nothing and answers 404.
 *   Uses kept: the form stores the submission and the turn as before, a form whose owner may write
 *   still writes in the owner's name (again after a reactivation), and a member's own publish still
 *   opens the files they link. The first owner of the suite's fresh node is its operator, who
 *   deactivates the second. Tests 2, 3 and 6 are red before the change; 7 holds before it too (the
 *   archive hides the form's config), and the form-writer rule keeps it held if that ever changes.
 *   Test 8 (wish of 2026-12-11): a form and a draft alice's agent made stay with the workspace when
 *   she deletes the agent (services/workspace/place-held.ts placeKeepsRemovedAgentContent); red
 *   before that change, when the delete took the form's config with the agent's memory.
 *   Its own suite, because the public submit allows 20 per 15 minutes per address.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=intake-visitor-links
 * @version-history
 *   v1.1.0 -- 2026-12-11 -- Test 8: an agent's form and draft stay with the workspace at its delete.
 *   v1.0.0 -- 2026-12-11 -- Initial (unit review 2026-12-10, round Forms).
 */
import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';

ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());

const stamp = Date.now() % 100000;
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const pubPath = (owner: string, key: string) => `/v1/pub/${encodeURIComponent(owner)}/${key.split('/').map(encodeURIComponent).join('/')}`;
const readFile = async (token: string, owner: string, key: string) => (await fetch(`${BASE}${pubPath(owner, key)}`, { headers: auth(token) })).status;
const visibilityOf = async (token: string, key: string) =>
    (await fetch(`${BASE}/v1/storage/${key.split('/').map(encodeURIComponent).join('/')}`, { method: 'HEAD', headers: auth(token) })).headers.get('x-aimeat-visibility');

const space = (name: string, namespace: string) => ({ name, namespace, mode: 'records', backing: 'memory', writeRole: 'member', versioned: false, schemaRef: `schema:${name}@1` });
const MANIFEST = {
    manifestVersion: '1', name: 'Front desk', kind: 'project',
    objectTypes: [space('lead', 'crm.leads'), space('thread', 'chat.threads'), space('reply', 'chat.replies'), space('signal', 'chat.signals')],
};
const turn = { type: 'object', additionalProperties: false, required: ['text', 'at'], properties: { text: { type: 'string' }, at: { type: 'string' }, role: { type: 'string' } } };
const SCHEMAS = {
    'crm.leads': { type: 'object', additionalProperties: false, required: ['id', 'nimi'], properties: { id: { type: 'string' }, nimi: { type: 'string' }, viesti: { type: 'string' } } },
    'chat.threads': {
        type: 'object', additionalProperties: false, required: ['id', 'form_id', 'turns'],
        properties: { id: { type: 'string' }, form_id: { type: 'string' }, started_at: { type: 'string' }, updated_at: { type: 'string' }, signalled_turn: { type: 'number' }, turns: { type: 'array', items: turn } },
    },
    'chat.replies': { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string' }, handler: { type: 'string', enum: ['agent', 'person'] }, closed: { type: 'boolean' }, replies: { type: 'array', items: turn } } },
    'chat.signals': { type: 'object', additionalProperties: false, required: ['id', 'thread', 'turn'], properties: { id: { type: 'string' }, thread: { type: 'string' }, turn: { type: 'number' }, at: { type: 'string' } } },
};

async function main() {
    console.log('\n=== What a public form\'s visitor can change ===\n');
    let alice!: RegisteredOwner, bob!: RegisteredOwner;
    let org = '', ws = '';
    const KEY1 = `salaiset/${stamp}/palkat.pdf`;
    const KEY2 = `salaiset/${stamp}/sopimus.pdf`;
    const KEY3 = `omat/${stamp}/liite.pdf`;

    const upload = async (token: string, key: string) => {
        const r = await json('/v1/storage', { method: 'POST', headers: auth(token), body: JSON.stringify({ key, data: Buffer.from(`file ${key}`).toString('base64'), mime_type: 'application/pdf', visibility: 'private' }) });
        assert(r.status === 201, `upload ${key}: ${r.status} ${JSON.stringify(r.body.error)}`);
    };
    const define = (token: string, body: Record<string, unknown>) =>
        json('/v1/intake/forms', { method: 'POST', headers: auth(token), body: JSON.stringify({ organism_id: org, ws, ...body }) });
    const submit = (formId: string, fields: Record<string, unknown>) =>
        json(`/v1/intake/${org}/${ws}/${formId}`, { method: 'POST', body: JSON.stringify(fields) });
    const leads = async (): Promise<any[]> => {
        const r = await json(`/v1/organisms/${org}/workspace?ws=${ws}`, { headers: auth(alice.token) });
        assert(r.status === 200, `workspace read: ${r.status} ${JSON.stringify(r.body.error)}`);
        return (r.body.data?.objects?.lead ?? []) as any[];
    };

    await test('setup: alice (the operator), bob a member with workspace access, three private files of alice\'s', async () => {
        alice = await registerOwner(BASE, `ivla${stamp}`);
        bob = await registerOwner(BASE, `ivlb${stamp}`);
        const o = await json('/v1/organisms', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ name: 'Front desk', type: 'project', join_policy: 'open', visibility: 'public' }) });
        assert(o.status === 201, `organism: ${o.status} ${JSON.stringify(o.body.error)}`);
        org = o.body.data.organism.id;
        const w = await json(`/v1/organisms/${org}/workspaces`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ name: 'Front desk', manifest: MANIFEST, schemas: SCHEMAS }) });
        assert(w.status === 201, `workspace: ${w.status} ${JSON.stringify(w.body.error)}`);
        ws = w.body.data.ws;
        const j = await json(`/v1/organisms/${org}/join`, { method: 'POST', headers: auth(bob.token), body: '{}' });
        assert(j.status === 201, `join an open organism: ${j.status}`);
        const rq = await json(`/v1/organisms/${org}/workspace-access`, { method: 'POST', headers: auth(bob.token), body: JSON.stringify({ ws, message: 'leads' }) });
        assert(rq.status === 201, `access request: ${rq.status} ${JSON.stringify(rq.body.error)}`);
        const ap = await json(`/v1/organisms/${org}/workspace-access/decision`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ ws, requester: bob.name, decision: 'approve' }) });
        assert(ap.status === 200, `approve: ${ap.status} ${JSON.stringify(ap.body.error)}`);
        for (const k of [KEY1, KEY2, KEY3]) await upload(alice.token, k);

        const f = await define(alice.token, { namespace: 'crm.leads', form_id: 'contact', allowed_fields: ['nimi', 'viesti'], required_fields: ['nimi'], mode: 'publish', title: 'Contact us' });
        assert(f.status === 200 && f.body.ok === true, `contact form: ${f.status} ${JSON.stringify(f.body.error)}`);
        const t = await define(alice.token, { namespace: 'chat.threads', form_id: 'chat', title: 'Ask us', thread: { reply_namespace: 'chat.replies', signal_namespace: 'chat.signals', max_turns: 3, max_chars: 300, max_agent_turns_per_day: 6 } });
        assert(t.status === 200 && t.body.ok === true, `chat form: ${t.status} ${JSON.stringify(t.body.error)}`);
    });

    await test('1. baseline: bob, a member with access, cannot read alice\'s private files', async () => {
        // A node with the consent layer on refuses bob 403; one with it off (the ready lane) answers a
        // file nobody opened to him 404 (routes/storage-files.ts). Either way he does not read it.
        for (const k of [KEY1, KEY2, KEY3]) { const s = await readFile(bob.token, alice.ghii, k); assert(s !== 200, `bob read ${k} before anything linked it: ${s}`); }
    });

    await test('2. a visitor\'s link to alice\'s private file in a submission leaves the file private (F-6c30a43fe7)', async () => {
        const r = await submit('contact', { nimi: 'Visitor', viesti: `Katso ${BASE}${pubPath(alice.ghii, KEY1)}` });
        assert(r.status === 200 && r.body.ok === true, `submit: ${r.status} ${JSON.stringify(r.body.error)}`);
        assert(await visibilityOf(alice.token, KEY1) === 'private', `the file's visibility changed to ${await visibilityOf(alice.token, KEY1)}`);
        const s = await readFile(bob.token, alice.ghii, KEY1);
        assert(s !== 200, `bob reads alice's private file after a visitor linked it: ${s}`);
        const lead = (await leads()).find(l => String(l.viesti ?? '').includes(KEY1));
        assert(lead && lead._writtenBy === alice.ghii, `the submission is stored in alice's name: ${lead?._writtenBy}`);
    });

    await test('3. a visitor\'s link in a conversation turn leaves the file private (X-7e6a6818e3)', async () => {
        const r = await json(`/v1/intake/${org}/${ws}/chat/thread`, { method: 'POST', body: JSON.stringify({ text: `Tässä ${pubPath(alice.ghii, KEY2)}` }) });
        assert(r.status === 200 && r.body.ok === true, `turn: ${r.status} ${JSON.stringify(r.body.error)}`);
        assert(await visibilityOf(alice.token, KEY2) === 'private', `the file's visibility changed to ${await visibilityOf(alice.token, KEY2)}`);
        const s = await readFile(bob.token, alice.ghii, KEY2);
        assert(s !== 200, `bob reads alice's private file after a visitor linked it in a turn: ${s}`);
    });

    await test('4. use kept: alice\'s own publish of a record that links her file still opens it to the members', async () => {
        const p = await json(`/v1/organisms/${org}/workspace/records/publish`, {
            method: 'POST', headers: auth(alice.token),
            body: JSON.stringify({ ws, namespace: 'crm.leads', records: [{ id: `own-${stamp}`, value: { id: `own-${stamp}`, nimi: 'Alice', viesti: pubPath(alice.ghii, KEY3) } }] }),
        });
        assert(p.status === 200, `publish: ${p.status} ${JSON.stringify(p.body.error)}`);
        assert(await visibilityOf(alice.token, KEY3) === 'workspace', `alice's own link did not open her file: ${await visibilityOf(alice.token, KEY3)}`);
        assert(await readFile(bob.token, alice.ghii, KEY3) === 200, 'bob does not read the file alice linked herself');
    });

    await test('9. refused: bob, a member who neither made alice\'s workspace nor administers the organism, cannot define a form on it', async () => {
        const r = await define(bob.token, { namespace: 'crm.leads', form_id: 'bobs-on-alice', allowed_fields: ['nimi'], mode: 'publish' });
        expectRefusal(r, 403, 'ACCESS_DENIED');
    });

    // Bob's own workspace and form, for the owner who may no longer write.
    let bobWs = '';
    const bobSubmit = (fields: Record<string, unknown>) =>
        json(`/v1/intake/${org}/${bobWs}/bobform`, { method: 'POST', body: JSON.stringify(fields) });
    const bobLeads = async (): Promise<any[]> => {
        const r = await json(`/v1/organisms/${org}/workspace?ws=${bobWs}`, { headers: auth(alice.token) });
        assert(r.status === 200, `workspace read: ${r.status} ${JSON.stringify(r.body.error)}`);
        return (r.body.data?.objects?.lead ?? []) as any[];
    };

    await test('5. use kept: a form bob defined on his own workspace writes in his name while he may write', async () => {
        const w = await json(`/v1/organisms/${org}/workspaces`, { method: 'POST', headers: auth(bob.token), body: JSON.stringify({ name: 'Bob desk', manifest: MANIFEST, schemas: SCHEMAS }) });
        assert(w.status === 201, `bob's workspace: ${w.status} ${JSON.stringify(w.body.error)}`);
        bobWs = w.body.data.ws;
        const f = await json('/v1/intake/forms', { method: 'POST', headers: auth(bob.token), body: JSON.stringify({ organism_id: org, ws: bobWs, namespace: 'crm.leads', form_id: 'bobform', allowed_fields: ['nimi'], required_fields: ['nimi'], mode: 'publish', title: 'Bob form' }) });
        assert(f.status === 200 && f.body.ok === true, `bob's form: ${f.status} ${JSON.stringify(f.body.error)}`);
        const r = await bobSubmit({ nimi: `before-${stamp}` });
        assert(r.status === 200 && r.body.ok === true, `submit: ${r.status} ${JSON.stringify(r.body.error)}`);
        const lead = (await bobLeads()).find(l => l.nimi === `before-${stamp}`);
        assert(lead && lead._writtenBy === bob.ghii, `written by ${lead?._writtenBy}, not bob`);
    });

    await test('6. decision 1b: bob\'s account deactivated, his form keeps working and stores in the organism\'s name (F-97f573096d)', async () => {
        const d = await json(`/v1/admin/owners/${bob.name}/disable`, { method: 'POST', headers: auth(alice.token) });
        assert(d.status === 200, `deactivate bob (alice is the node's first owner, its operator): ${d.status} ${JSON.stringify(d.body.error)}`);
        const r = await bobSubmit({ nimi: `after-${stamp}` });
        assert(r.status === 200 && r.body.ok === true, `the form stopped working: ${r.status} ${JSON.stringify(r.body.error)}`);
        const lead = (await bobLeads()).find(l => l.nimi === `after-${stamp}`);
        assert(lead && lead._writtenBy === `organism:${org}`, `written by ${lead?._writtenBy}, not the organism`);
        // Reactivated, the form writes in bob's name again.
        const e = await json(`/v1/admin/owners/${bob.name}/enable`, { method: 'POST', headers: auth(alice.token) });
        assert(e.status === 200, `reactivate bob: ${e.status} ${JSON.stringify(e.body.error)}`);
        const back = await bobSubmit({ nimi: `back-${stamp}` });
        assert(back.status === 200 && back.body.ok === true, `submit after reactivation: ${back.status} ${JSON.stringify(back.body.error)}`);
        const again = (await bobLeads()).find(l => l.nimi === `back-${stamp}`);
        assert(again && again._writtenBy === bob.ghii, `after reactivation written by ${again?._writtenBy}, not bob`);
    });

    await test('8. an agent\'s form and draft stay with the workspace when alice deletes the agent (wish of 2026-12-11)', async () => {
        const agentName = `ivlagent${stamp}`;
        const ag = await json('/v1/agents', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ name: agentName, owner: alice.name, capabilities: ['storage', 'social'], model: 'gpt-4o' }) });
        assert(ag.status === 201, `agent: ${ag.status} ${JSON.stringify(ag.body.error)}`);
        const gaii = ag.body.data.agent.gaii as string;
        const ts = new Date().toISOString();
        const sig = Buffer.from(await ed.signAsync(new TextEncoder().encode(gaii + ts), Buffer.from(ag.body.data.private_key, 'base64'))).toString('base64');
        const tok = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp: ts, signature: sig }) });
        assert(tok.status === 200, `agent token: ${tok.status}`);
        const agentToken = tok.body.data.token as string;

        const f = await define(agentToken, { namespace: 'crm.leads', form_id: 'agentform', allowed_fields: ['nimi'], required_fields: ['nimi'], mode: 'publish', title: 'Agent form' });
        assert(f.status === 200 && f.body.ok === true, `the agent's form: ${f.status} ${JSON.stringify(f.body.error)}`);
        const draftId = `agentdraft-${stamp}`;
        const d = await json(`/v1/organisms/${org}/workspace/drafts`, { method: 'POST', headers: auth(agentToken), body: JSON.stringify({ ws, space: 'lead', id: draftId, value: { id: draftId, nimi: 'Draft by the agent' } }) });
        assert(d.status === 200, `the agent's draft: ${d.status} ${JSON.stringify(d.body.error)}`);
        const before = await submit('agentform', { nimi: `agentform-before-${stamp}` });
        assert(before.status === 200 && before.body.ok === true, `submit while the agent exists: ${before.status} ${JSON.stringify(before.body.error)}`);

        const del = await json(`/v1/agents/${agentName}`, { method: 'DELETE', headers: auth(alice.token) });
        assert(del.status === 200, `delete the agent: ${del.status} ${JSON.stringify(del.body.error)}`);

        const after = await submit('agentform', { nimi: `agentform-after-${stamp}` });
        assert(after.status === 200 && after.body.ok === true, `the agent's form stopped working with the agent: ${after.status} ${JSON.stringify(after.body.error)}`);
        const lead = (await leads()).find(l => l.nimi === `agentform-after-${stamp}`);
        assert(lead && lead._writtenBy === `organism:${org}`, `the submission after the delete is written by ${lead?._writtenBy}, not the organism`);
        const r = await json(`/v1/organisms/${org}/workspace?ws=${ws}`, { headers: auth(alice.token) });
        const draft = ((r.body.data?.drafts?.lead ?? []) as any[]).find(x => x.id === draftId);
        assert(draft && draft.nimi === 'Draft by the agent', `the agent's draft went with the agent: ${JSON.stringify(r.body.data?.drafts ?? {}).slice(0, 300)}`);
    });

    await test('7. an archived workspace\'s form takes nothing and answers 404; brought back, it takes submissions again', async () => {
        const a = await json(`/v1/organisms/${org}/archive`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ level: 'workspace', ws }) });
        assert(a.status === 200, `archive: ${a.status} ${JSON.stringify(a.body.error)}`);
        expectRefusal(await submit('contact', { nimi: `archived-${stamp}` }), 404, 'NOT_FOUND');
        expectRefusal(await json(`/v1/intake/${org}/${ws}/chat/thread`, { method: 'POST', body: JSON.stringify({ text: 'hello?' }) }), 404, 'NOT_FOUND');
        const u = await json(`/v1/organisms/${org}/unarchive`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ level: 'workspace', ws }) });
        assert(u.status === 200, `unarchive: ${u.status} ${JSON.stringify(u.body.error)}`);
        const again = await submit('contact', { nimi: `back-${stamp}` });
        assert(again.status === 200 && again.body.ok === true, `the form did not come back: ${again.status} ${JSON.stringify(again.body.error)}`);
    });

    finish();
}

main().catch(err => { console.error(err); process.exit(1); });
