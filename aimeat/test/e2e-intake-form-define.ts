/**
 * @file e2e-intake-form-define.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_intake_form_define: an owner's agent defines a public intake form from the chat,
 *   and defines it again when the page gains a field (pitfall review 2026-12-29:
 *   intake-forms-not-definable-via-mcp, intake-form-drops-fields-its-list-lacks). POST /v1/intake/forms
 *   had no MCP tool and no CLI command, so an agent could not set up an anonymous form at all, and a
 *   field a page added was dropped on every submission with nothing to redefine the form with.
 *   Happy path: the agent defines a form, anyone submits to it without signing in, the owner holds the
 *   record. Edge: a field the form lacks is named in `ignored_fields`; the form defined again with the
 *   same id takes it, at the same address. Refusals: another owner's agent is told the organism is not
 *   there, a field list the space's schema refuses and an empty one store nothing, and an agent without
 *   organism:write defines nothing. Run with AIMEAT_E2E_TOOL_SURFACE=cli for the CLI dispatch.
 *   Its own suite, because the public submit allows 20 per 15 minutes per address.
 *   aimeat_intake_form_list: the agent reads which forms the workspace has, the ones it defined and the
 *   ones its owner or another agent defined, and `may_define_again` on each agrees with what a define
 *   call answers. Another owner's agent gets the define tool's refusal, an agent without organism:read
 *   reads nothing, and a workspace without forms answers an empty list.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=intake-form-define
 * @version-history
 *   v1.1.0 -- 2026-12-30 -- aimeat_intake_form_list, and may_define_again on GET /v1/intake/forms.
 *   v1.0.1 -- 2026-12-30 -- Each call names the tool itself, so check:mcp-test-calls reads the result it proves.
 *   v1.0.0 -- 2026-12-29 -- Initial.
 */
import { registerOwner } from './helpers/owner-login.js';
import { assert, BASE, finish, json, test } from './helpers/harness.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';

const stamp = Date.now() % 100000;
const alice = `ifda${stamp}`;
const bob = `ifdb${stamp}`;
const FORM = 'wish-form';

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

const WISH_MANIFEST = {
    manifestVersion: '1', name: 'Wishes', kind: 'project',
    objectTypes: [{ name: 'wish', namespace: 'pub.wishes', mode: 'records', backing: 'memory', writeRole: 'member', schemaRef: 'schema:wish@1' }],
};
const WISH_SCHEMAS = {
    'pub.wishes': {
        type: 'object', additionalProperties: false, required: ['id', 'nimi'],
        properties: { id: { type: 'string' }, nimi: { type: 'string' }, toive: { type: 'string' }, ikä: { type: 'string' }, lahde: { type: 'string' } },
    },
};
const wishKey = (o: string, w: string, id: string) => `organism.${o}.w.${w}.pub.wishes.${id}.latest`;
const submit = (o: string, w: string, formId: string, body: Record<string, unknown>) =>
    json(`/v1/intake/${o}/${w}/${formId}`, { method: 'POST', body: JSON.stringify(body) });

async function main() {
    console.log('\n=== Intake form define (MCP tool) E2E ===\n');
    let aliceToken = '';
    let org = '', ws = '';
    let agent: McpSession | null = null;
    let bobAgent: McpSession | null = null;
    let narrowAgent: McpSession | null = null;
    let submitUrl = '';
    // The agents of the list tests hold organism:read beside organism:write.
    let reader: McpSession | null = null;
    let otherReader: McpSession | null = null;
    let bobReader: McpSession | null = null;
    let emptyWs = '';

    await test('setup: alice with a Wishes workspace, an agent of hers with organism:write, and one of bob\'s', async () => {
        const a = await registerOwner(BASE, alice);
        const b = await registerOwner(BASE, bob);
        aliceToken = a.token;
        const o = await json('/v1/organisms', { method: 'POST', headers: bearer(aliceToken), body: JSON.stringify({ name: 'Wishes', type: 'project', visibility: 'private' }) });
        assert(o.status === 201, `create organism: ${o.status} ${JSON.stringify(o.body.error)}`);
        org = (o.body.data as { organism: { id: string } }).organism.id;
        const w = await json(`/v1/organisms/${org}/workspaces`, { method: 'POST', headers: bearer(aliceToken), body: JSON.stringify({ name: 'Wishes', manifest: WISH_MANIFEST, schemas: WISH_SCHEMAS }) });
        assert(w.status === 201, `create workspace: ${w.status} ${JSON.stringify(w.body.error)}`);
        ws = (w.body.data as { ws: string }).ws;
        agent = await openSession(BASE, (await makeAgent(BASE, a, ['organism:write'])).token);
        bobAgent = await openSession(BASE, (await makeAgent(BASE, b, ['organism:write'])).token);
        narrowAgent = await openSession(BASE, (await makeAgent(BASE, a, ['memory:read'])).token);
        reader = await openSession(BASE, (await makeAgent(BASE, a, ['organism:read', 'organism:write'])).token);
        otherReader = await openSession(BASE, (await makeAgent(BASE, a, ['organism:read', 'organism:write'])).token);
        bobReader = await openSession(BASE, (await makeAgent(BASE, b, ['organism:read', 'organism:write'])).token);
        const e = await json(`/v1/organisms/${org}/workspaces`, { method: 'POST', headers: bearer(aliceToken), body: JSON.stringify({ name: 'No forms', manifest: WISH_MANIFEST, schemas: WISH_SCHEMAS }) });
        assert(e.status === 201, `create the workspace without forms: ${e.status} ${JSON.stringify(e.body.error)}`);
        emptyWs = (e.body.data as { ws: string }).ws;
    });

    await test('usage: the agent defines a public form and anyone submits to it without signing in', async () => {
        const r = await callTool(agent!, 'aimeat_intake_form_define', {
            organism_id: org, ws, namespace: 'pub.wishes', form_id: FORM, allowed_fields: ['nimi', 'toive'],
            required_fields: ['nimi'], defaults: { lahde: 'web' }, title: 'Leave a wish',
        });
        assert(!r.isError, `define: ${r.text}`);
        assert(r.data.form_id === FORM, `form_id: ${r.text}`);
        submitUrl = String(r.data.submit_url);
        assert(submitUrl === `/v1/intake/${org}/${ws}/${FORM}`, `submit_url: ${submitUrl}`);
        assert(r.data.enabled === true && r.data.mode === 'publish', `enabled and mode: ${r.text}`);
        const s = await submit(org, ws, FORM, { nimi: 'Carol', toive: 'A bigger playground' });
        assert(s.status === 200 && s.body.ok === true, `submit: ${s.status} ${JSON.stringify(s.body.error)}`);
        const id = (s.body.data as { id: string; ignored_fields?: string[] }).id;
        assert(!(s.body.data as { ignored_fields?: string[] }).ignored_fields, 'nothing was ignored');
        const read = await json(`/v1/memory/${encodeURIComponent(wishKey(org, ws, id))}`, { headers: bearer(aliceToken) });
        assert(read.status === 200, `the owner does not hold the submission: ${read.status} ${JSON.stringify(read.body.error)}`);
        const value = (read.body.data as { value: Record<string, unknown> }).value;
        assert(value.nimi === 'Carol' && value.toive === 'A bigger playground' && value.lahde === 'web', `stored value: ${JSON.stringify(value)}`);
    });

    await test('edge: a field the page added is dropped and named; defined again with the same id, the form takes it at the same address', async () => {
        const before = await submit(org, ws, FORM, { nimi: 'Dave', toive: 'Swings', ikä: '9' });
        assert(before.status === 200 && before.body.ok === true, `submit before: ${before.status} ${JSON.stringify(before.body.error)}`);
        const ignored = (before.body.data as { ignored_fields?: string[] }).ignored_fields ?? [];
        assert(ignored.length === 1 && ignored[0] === 'ikä', `ignored_fields before: ${JSON.stringify(before.body.data)}`);

        const again = await callTool(agent!, 'aimeat_intake_form_define', {
            organism_id: org, ws, namespace: 'pub.wishes', form_id: FORM, allowed_fields: ['nimi', 'toive', 'ikä'],
            required_fields: ['nimi'], defaults: { lahde: 'web' }, title: 'Leave a wish',
            fields: [{ key: 'nimi', label: 'Name' }, { key: 'toive', label: 'Wish', type: 'textarea' }, { key: 'ikä', label: 'Age' }],
        });
        assert(!again.isError, `define again: ${again.text}`);
        assert(again.data.submit_url === submitUrl, `the address changed: ${again.text}`);

        const descriptor = await json(submitUrl);
        assert(descriptor.status === 200, `public descriptor: ${descriptor.status}`);
        const keys = ((descriptor.body.data as { fields: Array<{ key: string }> }).fields).map(f => f.key);
        assert(keys.includes('ikä') && keys.length === 3, `descriptor fields: ${JSON.stringify(keys)}`);

        const after = await submit(org, ws, FORM, { nimi: 'Erin', toive: 'Slide', ikä: '7' });
        assert(after.status === 200 && after.body.ok === true, `submit after: ${after.status} ${JSON.stringify(after.body.error)}`);
        const data = after.body.data as { id: string; ignored_fields?: string[] };
        assert(!data.ignored_fields, `a field is still dropped: ${JSON.stringify(data)}`);
        const read = await json(`/v1/memory/${encodeURIComponent(wishKey(org, ws, data.id))}`, { headers: bearer(aliceToken) });
        assert(read.status === 200 && (read.body.data as { value: Record<string, unknown> }).value.ikä === '7', `the new field was not stored: ${JSON.stringify(read.body.data ?? read.body.error)}`);
    });

    await test('refused: bob\'s agent is told alice\'s private organism is not there, and her form stays as it was', async () => {
        const r = await callTool(bobAgent!, 'aimeat_intake_form_define', { organism_id: org, ws, namespace: 'pub.wishes', form_id: 'bobs-form', allowed_fields: ['nimi'] });
        assert(r.isError && /^NOT_FOUND\b/.test(r.text), `bob's agent: ${r.text}`);
        const taken = await callTool(bobAgent!, 'aimeat_intake_form_define', { organism_id: org, ws, namespace: 'pub.wishes', form_id: FORM, allowed_fields: ['nimi'] });
        assert(taken.isError, `bob's agent redefined alice's form: ${taken.text}`);
        const descriptor = await json(submitUrl);
        assert(((descriptor.body.data as { fields: unknown[] }).fields).length === 3, 'alice\'s form was changed');
        assert((await json(`/v1/intake/${org}/${ws}/bobs-form`)).status === 404, 'bob\'s form was stored');
    });

    await test('refused: a field list the space\'s schema refuses, or an empty one, stores no form', async () => {
        const r = await callTool(agent!, 'aimeat_intake_form_define', { organism_id: org, ws, namespace: 'pub.wishes', form_id: 'bad-fields', allowed_fields: ['nimi', 'puhelin'] });
        assert(r.isError && /^INTAKE_SCHEMA_MISMATCH\b/.test(r.text) && r.text.includes('puhelin'), `schema mismatch: ${r.text}`);
        const empty = await callTool(agent!, 'aimeat_intake_form_define', { organism_id: org, ws, namespace: 'pub.wishes', form_id: 'no-fields', allowed_fields: [] });
        assert(empty.isError && /^INVALID_INPUT\b/.test(empty.text), `empty list: ${empty.text}`);
        const badForm = await json(`/v1/intake/${org}/${ws}/bad-fields`);
        assert(badForm.status === 404, 'the refused form was stored');
        const emptyForm = await json(`/v1/intake/${org}/${ws}/no-fields`);
        assert(emptyForm.status === 404, 'the empty form was stored');
        const listed = await json(`/v1/intake/forms?organism_id=${org}&ws=${ws}`, { headers: bearer(aliceToken) });
        const ids = (listed.body.data as { forms: Array<{ form_id: string }> }).forms.map(f => f.form_id);
        assert(ids.length === 1 && ids[0] === FORM, `alice's forms after the refusals: ${JSON.stringify(ids)}`);
    });

    await test('refused: an agent of alice without organism:write defines no form', async () => {
        const r = await callTool(narrowAgent!, 'aimeat_intake_form_define', { organism_id: org, ws, namespace: 'pub.wishes', form_id: 'narrow', allowed_fields: ['nimi'] });
        assert(r.isError, `an agent without organism:write defined a form: ${r.text}`);
        const narrowForm = await json(`/v1/intake/${org}/${ws}/narrow`);
        assert(narrowForm.status === 404, 'the form was stored');
        const listed = await json(`/v1/intake/forms?organism_id=${org}&ws=${ws}`, { headers: bearer(aliceToken) });
        const ids = (listed.body.data as { forms: Array<{ form_id: string }> }).forms.map(f => f.form_id);
        assert(ids.length === 1 && ids[0] === FORM, `alice's forms after the refusal: ${JSON.stringify(ids)}`);
    });

    type Listed = { form_id: string; may_define_again: boolean; submit_url: string; allowed_fields: string[]; title: string };
    const flags = (forms: Listed[]) => Object.fromEntries(forms.map(f => [f.form_id, f.may_define_again]));

    await test('list: the agent reads the forms it, its owner and another agent defined, and may_define_again says what a define call answers', async () => {
        const own = await callTool(reader!, 'aimeat_intake_form_define', { organism_id: org, ws, namespace: 'pub.wishes', form_id: 'reader-form', allowed_fields: ['nimi'], title: 'By the agent' });
        assert(!own.isError, `the agent's own form: ${own.text}`);
        const page = await json('/v1/intake/forms', { method: 'POST', headers: bearer(aliceToken), body: JSON.stringify({ organism_id: org, ws, namespace: 'pub.wishes', form_id: 'owner-form', allowed_fields: ['nimi', 'toive'], title: 'By alice' }) });
        assert(page.status === 200, `alice's form: ${page.status} ${JSON.stringify(page.body.error)}`);

        const r = await callTool(reader!, 'aimeat_intake_form_list', { organism_id: org, ws });
        assert(!r.isError, `list: ${r.text}`);
        const forms = r.data.forms as Listed[];
        const byReader = flags(forms);
        assert(forms.length === 3 && byReader['reader-form'] === true && byReader['owner-form'] === false && byReader[FORM] === false, `the agent's list: ${JSON.stringify(byReader)}`);
        const ownerForm = forms.find(f => f.form_id === 'owner-form')!;
        assert(ownerForm.title === 'By alice' && ownerForm.allowed_fields.join() === 'nimi,toive' && ownerForm.submit_url === `/v1/intake/${org}/${ws}/owner-form`, `alice's form in the list: ${JSON.stringify(ownerForm)}`);
        assert(!r.text.includes(`${alice}@`) && !/owner_?ghii/i.test(r.text), `the list names who defined a form: ${r.text}`);

        const again = await callTool(reader!, 'aimeat_intake_form_define', { organism_id: org, ws, namespace: 'pub.wishes', form_id: 'reader-form', allowed_fields: ['nimi', 'toive'], title: 'By the agent' });
        assert(!again.isError, `a form with may_define_again true was refused: ${again.text}`);
        const taken = await callTool(reader!, 'aimeat_intake_form_define', { organism_id: org, ws, namespace: 'pub.wishes', form_id: 'owner-form', allowed_fields: ['nimi'] });
        assert(taken.isError && /^CONFLICT\b/.test(taken.text), `a form with may_define_again false was taken: ${taken.text}`);
        const after = await callTool(reader!, 'aimeat_intake_form_list', { organism_id: org, ws });
        const fieldsOf = (id: string) => (after.data.forms as Listed[]).find(f => f.form_id === id)?.allowed_fields.join();
        assert(fieldsOf('reader-form') === 'nimi,toive' && fieldsOf('owner-form') === 'nimi,toive', `the forms after both calls: ${after.text}`);
    });

    await test('list: alice\'s page and her other agent read the same three forms, each with its own may_define_again', async () => {
        const page = await json(`/v1/intake/forms?organism_id=${org}&ws=${ws}`, { headers: bearer(aliceToken) });
        const byAlice = flags((page.body.data as { forms: Listed[] }).forms);
        assert(Object.keys(byAlice).length === 3 && byAlice['owner-form'] === true && byAlice['reader-form'] === false && byAlice[FORM] === false, `alice's list: ${JSON.stringify(byAlice)}`);
        const other = await callTool(otherReader!, 'aimeat_intake_form_list', { organism_id: org, ws });
        assert(!other.isError, `the other agent's list: ${other.text}`);
        const byOther = Object.values(flags(other.data.forms as Listed[]));
        assert(byOther.length === 3 && byOther.every(v => v === false), `the other agent's list: ${other.text}`);
    });

    await test('edge: a workspace without forms answers an empty list', async () => {
        const r = await callTool(reader!, 'aimeat_intake_form_list', { organism_id: org, ws: emptyWs });
        assert(!r.isError && Array.isArray(r.data.forms) && (r.data.forms as Listed[]).length === 0, `the empty workspace: ${r.text}`);
    });

    await test('refused: bob\'s agent gets the define tool\'s refusal from the list, and an agent without organism:read reads no form', async () => {
        const listed = await callTool(bobReader!, 'aimeat_intake_form_list', { organism_id: org, ws });
        const defined = await callTool(bobReader!, 'aimeat_intake_form_define', { organism_id: org, ws, namespace: 'pub.wishes', form_id: 'bobs-form', allowed_fields: ['nimi'] });
        const code = (t: string) => /^[A-Z_]+/.exec(t)?.[0];
        assert(listed.isError && code(listed.text) === 'NOT_FOUND' && code(defined.text) === 'NOT_FOUND', `bob's agent: list ${listed.text} | define ${defined.text}`);
        assert(!listed.text.includes('owner-form'), `the refusal names a form: ${listed.text}`);
        const narrow = await callTool(narrowAgent!, 'aimeat_intake_form_list', { organism_id: org, ws });
        assert(narrow.isError && !narrow.text.includes('owner-form'), `an agent without organism:read read the list: ${narrow.text}`);
        const rest = await json(`/v1/intake/forms?organism_id=${org}&ws=${ws}`, { headers: bearer(narrowAgent!.token) });
        assert(rest.status === 403, `the route for an agent without organism:read: ${rest.status}`);
    });

    finish();
}

main();
