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
 *   call answers: true for every form of the account, false for a form of another manager's account.
 *   Another owner's agent gets the define tool's refusal, an agent without organism:read reads nothing, and a workspace without forms answers an empty list.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=intake-form-define
 * @version-history
 *   v1.3.0 -- 2026-12-30 -- The person and the agents of one account define each other's forms again, so
 *     the assertions that refused it changed with the behaviour (Jouni, 2026-12-30); a manager of another
 *     account is still refused.
 *   v1.2.0 -- 2026-12-30 -- A form defined again from the list's answer keeps every setting, a left-out
 *     one is named, a manager takes over the form of a removed agent, and one delete closes the address
 *     (security review portion 97).
 *   v1.1.0 -- 2026-12-30 -- aimeat_intake_form_list, and may_define_again on GET /v1/intake/forms.
 *   v1.0.1 -- 2026-12-30 -- Each call names the tool itself, so check:mcp-test-calls reads the result it proves.
 *   v1.0.0 -- 2026-12-29 -- Initial.
 */
import { registerOwner } from './helpers/owner-login.js';
import { assert, BASE, finish, json, test } from './helpers/harness.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';
import { sameJson } from './helpers/same-json.js';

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
    let bobToken = '';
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
        bobToken = b.token;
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
        assert(forms.length === 3 && ['reader-form', 'owner-form', FORM].every(id => byReader[id] === true), `the agent's list: ${JSON.stringify(byReader)}`);
        const ownerForm = forms.find(f => f.form_id === 'owner-form')!;
        assert(ownerForm.title === 'By alice' && ownerForm.allowed_fields.join() === 'nimi,toive' && ownerForm.submit_url === `/v1/intake/${org}/${ws}/owner-form`, `alice's form in the list: ${JSON.stringify(ownerForm)}`);
        assert(!r.text.includes(`${alice}@`) && !/owner_?ghii/i.test(r.text), `the list names who defined a form: ${r.text}`);

        const again = await callTool(reader!, 'aimeat_intake_form_define', { organism_id: org, ws, namespace: 'pub.wishes', form_id: 'reader-form', allowed_fields: ['nimi', 'toive'], title: 'By the agent' });
        assert(!again.isError, `a form with may_define_again true was refused: ${again.text}`);
        const hers = await callTool(reader!, 'aimeat_intake_form_define', { organism_id: org, ws, namespace: 'pub.wishes', form_id: 'owner-form', allowed_fields: ['nimi'], title: 'Changed by the agent' });
        assert(!hers.isError && hers.data.enabled === true, `the agent changes its owner's form: ${hers.text}`);
        const after = await callTool(reader!, 'aimeat_intake_form_list', { organism_id: org, ws });
        const listed = after.data.forms as Listed[];
        const fieldsOf = (id: string) => listed.find(f => f.form_id === id)?.allowed_fields.join();
        assert(listed.length === 3 && fieldsOf('reader-form') === 'nimi,toive' && fieldsOf('owner-form') === 'nimi', `the forms after both calls: ${after.text}`);
        const seen = await json(`/v1/intake/${org}/${ws}/owner-form`);
        assert(seen.status === 200 && (seen.body.data as { title: string }).title === 'Changed by the agent', `what a visitor gets: ${seen.status} ${JSON.stringify(seen.body.data)}`);
    });

    await test('usage: alice in person defines again the form her agent changed, and one her agent made, at the same addresses', async () => {
        for (const [form_id, title] of [['owner-form', 'By alice'], ['reader-form', 'Also by alice']]) {
            const r = await json('/v1/intake/forms', { method: 'POST', headers: bearer(aliceToken), body: JSON.stringify({ organism_id: org, ws, namespace: 'pub.wishes', form_id, allowed_fields: ['nimi', 'toive'], title }) });
            assert(r.status === 200, `${form_id}: ${r.status} ${JSON.stringify(r.body.error)}`);
            const seen = await json(`/v1/intake/${org}/${ws}/${form_id}`);
            assert((seen.body.data as { title: string }).title === title, `what a visitor gets at ${form_id}: ${JSON.stringify(seen.body.data)}`);
        }
        const sent = await submit(org, ws, 'reader-form', { nimi: 'Heidi', toive: 'A bench' });
        assert(sent.status === 200, `submit: ${sent.status} ${JSON.stringify(sent.body.error)}`);
        const id = (sent.body.data as { id: string }).id;
        const read = await json(`/v1/memory/${encodeURIComponent(wishKey(org, ws, id))}`, { headers: bearer(aliceToken) });
        assert(read.status === 200 && (read.body.data as { value: Record<string, unknown> }).value.toive === 'A bench', `the submission: ${read.status} ${JSON.stringify(read.body.error)}`);
    });

    await test('list: alice\'s page and her other agent read the same three forms, and each may define any of them again', async () => {
        const page = await json(`/v1/intake/forms?organism_id=${org}&ws=${ws}`, { headers: bearer(aliceToken) });
        const byAlice = flags((page.body.data as { forms: Listed[] }).forms);
        assert(Object.keys(byAlice).length === 3 && Object.values(byAlice).every(v => v === true), `alice's list: ${JSON.stringify(byAlice)}`);
        const one = await json(`/v1/intake/forms?organism_id=${org}&ws=${ws}&form_id=reader-form`, { headers: bearer(aliceToken) });
        const only = (one.body.data as { forms: Listed[] }).forms;
        assert(only.length === 1 && only[0].form_id === 'reader-form' && only[0].title === 'Also by alice', `one form by its id: ${JSON.stringify(only)}`);
        const none = await json(`/v1/intake/forms?organism_id=${org}&ws=${ws}&form_id=reader`, { headers: bearer(aliceToken) });
        assert(none.status === 200 && (none.body.data as { forms: Listed[] }).forms.length === 0, `an id no form has: ${JSON.stringify(none.body.data)}`);
        const other = await callTool(otherReader!, 'aimeat_intake_form_list', { organism_id: org, ws });
        assert(!other.isError, `the other agent's list: ${other.text}`);
        const byOther = Object.values(flags(other.data.forms as Listed[]));
        assert(byOther.length === 3 && byOther.every(v => v === true), `the other agent's list: ${other.text}`);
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

    // ── Defining a form again from what the list answers (security review portion 97) ──
    /** The settings of a list entry that a define call takes; the rest say something about the form. */
    const settingsOf = (listed: Record<string, unknown>): Record<string, unknown> => {
        const says = ['submit_url', 'discoverable', 'may_define_again', 'thread', 'thread_settings'];
        const settings = Object.fromEntries(Object.entries(listed).filter(([name]) => !says.includes(name)));
        return listed.thread_settings ? { ...settings, thread: listed.thread_settings } : settings;
    };
    const listedForm = async (s: McpSession, formId: string): Promise<Record<string, unknown>> => {
        const r = await callTool(s, 'aimeat_intake_form_list', { organism_id: org, ws });
        const found = (r.data.forms as Array<Record<string, unknown>>).find(f => f.form_id === formId);
        assert(!!found, `${formId} is in the list: ${r.text}`);
        return found!;
    };
    const REVIEWED = {
        namespace: 'pub.wishes', form_id: 'reviewed', allowed_fields: ['nimi', 'toive'], required_fields: ['nimi'], defaults: { lahde: 'web' },
        mode: 'draft', honeypot_field: 'website', max_per_day: 5, title: 'Reviewed', success_message: 'Thank you', redirect_url: 'https://example.org/thanks',
        fields: [{ key: 'nimi', label: 'Name' }, { key: 'toive', label: 'Wish' }],
    };

    await test('usage: a form defined again from the list\'s answer with one more field keeps its review, its limit, its spam field and its texts', async () => {
        const made = await callTool(reader!, 'aimeat_intake_form_define', { organism_id: org, ws, ...REVIEWED });
        assert(!made.isError && made.data.reset_to_default === undefined, `define: ${made.text}`);
        const before = await listedForm(reader!, 'reviewed');
        const again = await callTool(reader!, 'aimeat_intake_form_define', {
            organism_id: org, ws, ...settingsOf(before), allowed_fields: ['nimi', 'toive', 'ikä'], fields: [...REVIEWED.fields, { key: 'ikä', label: 'Age' }],
        });
        assert(!again.isError, `define again from the list: ${again.text}`);
        assert(again.data.mode === 'draft' && again.data.reset_to_default === undefined, `the answer: ${again.text}`);
        const after = await listedForm(reader!, 'reviewed');
        assert(sameJson({ ...after, allowed_fields: 0, fields: 0 }, { ...before, allowed_fields: 0, fields: 0 }), `a setting changed: ${JSON.stringify(before)} | ${JSON.stringify(after)}`);
        assert((after.allowed_fields as string[]).join() === 'nimi,toive,ikä' && (after.fields as unknown[]).length === 3, `the new field: ${JSON.stringify(after)}`);

        const kept = await submit(org, ws, 'reviewed', { nimi: 'Frank', ikä: '8' });
        const id = (kept.body.data as { id: string }).id;
        assert(kept.status === 200, `submit: ${kept.status} ${JSON.stringify(kept.body.error)}`);
        const published = await json(`/v1/memory/${encodeURIComponent(wishKey(org, ws, id))}`, { headers: bearer(aliceToken) });
        assert(published.status === 404, `a submission to a reviewed form was published: ${published.status}`);
        const draft = await json(`/v1/memory/${encodeURIComponent(wishKey(org, ws, id).replace(/\.latest$/, '.draft'))}`, { headers: bearer(aliceToken) });
        assert(draft.status === 200 && (draft.body.data as { value: Record<string, unknown> }).value.nimi === 'Frank', `the submission waits as a draft: ${draft.status} ${JSON.stringify(draft.body.error)}`);
        const noName = await submit(org, ws, 'reviewed', { toive: 'A pond' });
        assert(noName.status === 400 && noName.body.error?.code === 'MISSING_FIELD', `a submission without its required field: ${noName.status}`);
        const waiting = await json(`/v1/organisms/${org}/workspace?ws=${ws}`, { headers: bearer(aliceToken) });
        const drafts = JSON.stringify((waiting.body.data as { drafts: unknown }).drafts);
        assert(drafts.includes('Frank') && !drafts.includes('A pond'), `the drafts after the refusal: ${waiting.status} ${drafts}`);
    });

    await test('edge: a call that leaves settings out is told which of them went to their default', async () => {
        const r = await callTool(reader!, 'aimeat_intake_form_define', { organism_id: org, ws, namespace: 'pub.wishes', form_id: 'reviewed', allowed_fields: ['nimi'], title: 'Reviewed', max_per_day: 5 });
        assert(!r.isError, `define with fewer settings: ${r.text}`);
        const reset = [...(r.data.reset_to_default as string[] ?? [])].sort().join();
        assert(reset === 'defaults,fields,honeypot_field,mode,redirect_url,required_fields,success_message', `reset_to_default: ${r.text}`);
        const again = await callTool(reader!, 'aimeat_intake_form_define', { organism_id: org, ws, namespace: 'pub.wishes', form_id: 'reviewed', allowed_fields: ['nimi'], title: 'Reviewed', max_per_day: 5, enabled: false });
        assert(!again.isError && again.data.reset_to_default === undefined, `nothing was left out: ${again.text}`);
        const opened = await callTool(reader!, 'aimeat_intake_form_define', { organism_id: org, ws, namespace: 'pub.wishes', form_id: 'reviewed', allowed_fields: ['nimi'], title: 'Reviewed', max_per_day: 5 });
        assert(opened.data.enabled === true && (opened.data.reset_to_default as string[]).join() === 'enabled', `a form that was off: ${opened.text}`);
    });

    await test('usage: a conversation form defined again from the list keeps how long its conversations stay', async () => {
        const turn = { type: 'object', additionalProperties: false, required: ['text', 'at'], properties: { text: { type: 'string' }, at: { type: 'string' }, role: { type: 'string' } } };
        const str = { type: 'string' };
        const space = (name: string) => ({ name, namespace: `chat.${name}s`, mode: 'records', backing: 'memory', writeRole: 'member', versioned: false, schemaRef: `schema:${name}@1` });
        const w = await json(`/v1/organisms/${org}/workspaces`, {
            method: 'POST', headers: bearer(aliceToken), body: JSON.stringify({
                name: 'Chat', manifest: { manifestVersion: '1', name: 'Chat', kind: 'project', objectTypes: ['thread', 'reply', 'signal'].map(space) },
                schemas: {
                    'chat.threads': { type: 'object', additionalProperties: false, required: ['id'], properties: { id: str, form_id: str, started_at: str, updated_at: str, signalled_turn: { type: 'number' }, turns: { type: 'array', items: turn } } },
                    'chat.replys': { type: 'object', additionalProperties: false, required: ['id'], properties: { id: str, handler: str, closed: { type: 'boolean' }, replies: { type: 'array', items: turn } } },
                    'chat.signals': { type: 'object', additionalProperties: false, required: ['id'], properties: { id: str, thread: str, turn: { type: 'number' }, at: str } },
                },
            }),
        });
        assert(w.status === 201, `the chat workspace: ${w.status} ${JSON.stringify(w.body.error)}`);
        const chatWs = (w.body.data as { ws: string }).ws;
        const shorter = { reply_namespace: 'chat.replys', signal_namespace: 'chat.signals' };
        const thread = { ...shorter, ttl_days: 365 };
        const place = { organism_id: org, ws: chatWs, namespace: 'chat.threads', form_id: 'chat' };
        const made = await callTool(reader!, 'aimeat_intake_form_define', { ...place, thread });
        assert(!made.isError && made.data.thread === true, `define: ${made.text}`);
        const listed = async () => ((await callTool(reader!, 'aimeat_intake_form_list', { organism_id: org, ws: chatWs })).data.forms as Array<Record<string, unknown>>)[0];
        const again = await callTool(reader!, 'aimeat_intake_form_define', { organism_id: org, ws: chatWs, ...settingsOf(await listed()), title: 'Ask us' });
        assert(!again.isError && again.data.reset_to_default === undefined, `define again: ${again.text}`);
        const kept = await listed();
        assert((kept.thread_settings as { ttl_days: number }).ttl_days === 365 && kept.title === 'Ask us', `the conversations' days: ${JSON.stringify(kept)}`);
        const reset = await callTool(reader!, 'aimeat_intake_form_define', { ...place, thread: shorter, title: 'Ask us' });
        assert((reset.data.reset_to_default as string[] ?? []).join() === 'thread.ttl_days', `the days went to their default unsaid: ${reset.text}`);
    });

    await test('usage: when the agent that defined a form is removed, its owner defines the form again at the same address', async () => {
        const a = await makeAgent(BASE, { name: alice, token: aliceToken }, ['organism:read', 'organism:write']);
        const leaving = await openSession(BASE, a.token);
        const made = await callTool(leaving, 'aimeat_intake_form_define', { organism_id: org, ws, namespace: 'pub.wishes', form_id: 'left-behind', allowed_fields: ['nimi'], title: 'Left behind' });
        assert(!made.isError, `define: ${made.text}`);
        const byOwner = () => json('/v1/intake/forms', { method: 'POST', headers: bearer(aliceToken), body: JSON.stringify({ organism_id: org, ws, namespace: 'pub.wishes', form_id: 'left-behind', allowed_fields: ['nimi', 'toive'], title: 'Taken over' }) });
        const gone = await json(`/v1/agents/${a.name}`, { method: 'DELETE', headers: bearer(aliceToken) });
        assert(gone.status === 200, `remove the agent: ${gone.status} ${JSON.stringify(gone.body.error)}`);
        const still = await json(`/v1/intake/${org}/${ws}/left-behind`);
        assert(still.status === 200, `the form of a removed agent stays open: ${still.status}`);
        assert((await listedForm(reader!, 'left-behind')).may_define_again === true, 'the list says a manager may define it again');

        const taken = await byOwner();
        assert(taken.status === 200 && (taken.body.data as { submit_url: string }).submit_url === `/v1/intake/${org}/${ws}/left-behind`, `define again: ${taken.status} ${JSON.stringify(taken.body.error)}`);
        const now = await json(`/v1/intake/${org}/${ws}/left-behind`);
        assert((now.body.data as { title: string }).title === 'Taken over', `the public form: ${JSON.stringify(now.body.data)}`);
        assert((await listedForm(reader!, 'left-behind')).may_define_again === true, 'the owner\'s other agent may define it again too');

        const del = await json(`/v1/intake/forms?organism_id=${org}&ws=${ws}&form_id=left-behind`, { method: 'DELETE', headers: bearer(aliceToken) });
        assert(del.status === 200, `delete: ${del.status}`);
        const after = await json(`/v1/intake/${org}/${ws}/left-behind`);
        assert(after.status === 404, `the deleted form still answers, from the copy the organism held: ${after.status}`);
    });

    await test('refused: an agent of bob, an admin now, reads alice\'s forms as another account\'s and changes none', async () => {
        const invited = await json(`/v1/organisms/${org}/members`, { method: 'POST', headers: bearer(aliceToken), body: JSON.stringify({ ghii: bob, role: 'admin' }) });
        assert(invited.status === 201, `invite bob: ${invited.status} ${JSON.stringify(invited.body.error)}`);
        const accepted = await json(`/v1/organisms/${org}/invitations/accept`, { method: 'POST', headers: bearer(bobToken), body: '{}' });
        assert(accepted.status === 200, `bob accepts: ${accepted.status} ${JSON.stringify(accepted.body.error)}`);
        const listed = await callTool(bobReader!, 'aimeat_intake_form_list', { organism_id: org, ws });
        assert(!listed.isError, `the list for bob's agent: ${listed.text}`);
        assert((listed.data.forms as Listed[]).length > 0 && (listed.data.forms as Listed[]).every(f => f.may_define_again === false), `alice's forms for bob's agent: ${listed.text}`);
        const taken = await callTool(bobReader!, 'aimeat_intake_form_define', { organism_id: org, ws, namespace: 'pub.wishes', form_id: 'owner-form', allowed_fields: ['nimi'], title: 'By bob' });
        assert(taken.isError && /^CONFLICT\b/.test(taken.text), `bob's agent took alice's form: ${taken.text}`);
        const seen = await json(`/v1/intake/${org}/${ws}/owner-form`);
        assert((seen.body.data as { title: string }).title === 'By alice', `the form after the refusal: ${JSON.stringify(seen.body.data)}`);
    });

    await test('refused: a form stored under two identities stops answering when it is deleted once', async () => {
        const key = `organism.${org}.w.${ws}.meta.intake.owner-form`;
        const mine = await json(`/v1/memory/${encodeURIComponent(key)}`, { headers: bearer(aliceToken) });
        assert(mine.status === 200, `alice's form record: ${mine.status} ${JSON.stringify(mine.body.error)}`);
        const second = await makeAgent(BASE, { name: alice, token: aliceToken }, ['memory:read', 'memory:write', 'organism:write']);
        const copy = await json('/v1/memory', { method: 'POST', headers: bearer(second.token), body: JSON.stringify({ key, value: (mine.body.data as { value: unknown }).value, visibility: 'owner' }) });
        assert(copy.status === 201, `the second copy: ${copy.status} ${JSON.stringify(copy.body.error)}`);
        const held = await json(`/v1/memory/${encodeURIComponent(key)}`, { headers: bearer(second.token) });
        assert(held.status === 200 && (held.body.data as { value: { formId: string } }).value.formId === 'owner-form', `the agent holds its copy: ${held.status}`);
        const del = await json(`/v1/intake/forms?organism_id=${org}&ws=${ws}&form_id=owner-form`, { method: 'DELETE', headers: bearer(aliceToken) });
        assert(del.status === 200 && (del.body.data as { deleted: boolean }).deleted === true, `delete: ${del.status} ${JSON.stringify(del.body.error)}`);
        const after = await json(`/v1/intake/${org}/${ws}/owner-form`);
        assert(after.status === 404, `the deleted form still answers from its other copy: ${after.status}`);
    });

    finish();
}

main();
