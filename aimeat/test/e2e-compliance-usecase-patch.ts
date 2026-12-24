/**
 * @file test/e2e-compliance-usecase-patch.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One use case of the EU AI Act register changed, taken from the draft, and removed,
 *   without sending the register (services/compliance/usecase-patch.ts), and a deleted app taking
 *   its entry with it (services/compliance/usecase-app-removal.ts).
 *
 *   WHY THIS SUITE EXISTS. The register was written only whole: on a node with 62 entries an AI in a
 *   chat could not answer one question of one entry without copying the other 61 back (2026-12-16,
 *   wish wish-compliance-register-edit-one-ai-use-case-at-a-time-drop-dele). And an app's delete
 *   left its entry behind, so the report listed a use that no longer ran as unanswered.
 *
 *   WHAT IT RUNS. Every write is read back over REST as the operator: one answer through the node
 *   MCP keeps the entry's other answers; an answer with no source is refused and changes nothing; a
 *   NON-operator's agent holding both words is refused and changes nothing; a dry run stores nothing;
 *   an entry only in the draft is added through the CLI handler run as itself; REST removes one, and
 *   removing it again answers 404; an app's delete removes its own entry and narrows a shared one.
 *   Run on the source before this change (2026-12-16), 8 of 10 failed: the node MCP call answered
 *   "That register was not stored: Invalid input: expected object, received undefined" (item_id
 *   was not read for "usecases"), the CLI handler "Missing required object field: value", and every
 *   PATCH /v1/admin/compliance/usecases/:id 404. The delete sweep's rule is held on its own in
 *   test/unit/compliance-usecase-patch.test.ts.
 *
 *   WHAT IT LEAVES BEHIND. The register is written back empty; the app it publishes is deleted.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=compliance-usecase-patch
 * @version-history
 *   v1.1.0 — 2026-12-24 — A use case the node does not draft is added with set { add: true } (node MCP dry
 *     run, CLI handler write, REST read-back), and refused for an id in the register and a non-operator.
 *   v1.0.0 — 2026-12-16 — Initial.
 */
import { BASE, assert, finish, json, test } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';

const STAMP = Date.now().toString(36);
const USECASES = '/v1/admin/compliance/usecases';
const auth = (token: string): Record<string, string> => ({ Authorization: `Bearer ${token}` });
const show = (v: unknown): string => String(JSON.stringify(v)).slice(0, 300);

/** A one-person app whose map keeps people's skills and uses AI: the draft gives it an entry. */
const TALENT_MAP = {
    spec: 'aimeat.datamap/2',
    what: 'A competence tool: a register of people with their skills rated 1-5.',
    usedFor: 'Answering who could work on what.',
    form: 'one-person', arrangement: 'Private records of the person keeping it.',
    machinery: ['ai-generation'], leaves: [], elsewhere: [],
    held: [{
        what: 'talent.people', holds: "each person's name and their skill entries",
        kind: 'register', usedFor: 'search-and-filter', where: 'owner-memory-private', owner: 'person',
        readers: 'owner-only', writers: ['person-in-the-ui'], shape: 'collection-under-one-key',
        keptFor: 'until-deleted', lossRisk: 'only-copy', personalData: 'yes',
        why: 'assessed competence about named colleagues stays with the person keeping it',
    }],
};

let op: RegisteredOwner;
let plain: RegisteredOwner;
let opWrite: McpSession;
let plainBoth: McpSession;
let appRef = '';
let appFile = '';

const ENTRY_ID = `uc-patch-${STAMP}`;
const SHARED_ID = `uc-shared-${STAMP}`;

async function register(): Promise<any[]> {
    const r = await json(USECASES, { headers: auth(op.token) });
    assert(r.status === 200, `GET usecases: ${r.status} ${show(r.body)}`);
    return r.body.data.usecases;
}
const entry = async (id: string): Promise<any> => (await register()).find(u => u.id === id);

await test('Setup: the operator, an ordinary owner, an app that uses AI, and a register of two entries', async () => {
    op = await registerOwner(BASE, `ucpatchop${STAMP}`);
    plain = await registerOwner(BASE, `ucpatchplain${STAMP}`);
    assert(op.roles.includes('operator'), `the first owner is the operator: ${show(op.roles)}`);
    opWrite = await openSession(BASE, (await makeAgent(BASE, op, ['compliance:read', 'compliance:write'])).token, 'op-write');
    plainBoth = await openSession(BASE, (await makeAgent(BASE, plain, ['compliance:read', 'compliance:write'])).token, 'plain-both');

    appFile = `talent${STAMP}.html`;
    const html = '<!doctype html><html><head><meta charset="utf-8"><title>Talent</title></head><body>t</body></html>';
    const p = await json('/v1/apps', {
        method: 'POST', headers: auth(op.token),
        body: JSON.stringify({ filename: appFile, content: Buffer.from(html).toString('base64'), mime_type: 'text/html', name: 'Talent', description: 'E2E' }),
    });
    assert(p.status === 201, `publish: ${p.status} ${show(p.body?.error)}`);
    const m = await json(`/v1/datamap/apps/${op.name}/${appFile}`, { method: 'PUT', headers: auth(op.token), body: JSON.stringify(TALENT_MAP) });
    assert(m.status === 200, `data map: ${m.status} ${show(m.body?.error)}`);
    appRef = `${op.name}/${appFile}`;

    const w = await json(USECASES, {
        method: 'PUT', headers: auth(op.token),
        body: JSON.stringify({ usecases: [
            { id: ENTRY_ID, title: 'Drafting replies', models: ['m/one'],
              answers: { 'q-annex3-area': 'none', 'q-interacts-with-people': true },
              answerSources: { 'q-annex3-area': 'human', 'q-interacts-with-people': 'ai' } },
            // An entry that names the app too, so the draft would not propose it: added after the draft test.
            { id: SHARED_ID, title: 'Another use', models: ['m/two'] },
        ] }),
    });
    assert(w.status === 200 && w.body.data.total === 2, `register: ${w.status} ${show(w.body)}`);
});

await test('Node MCP: one answer is stored, the entry keeps its other answers, and the writer is named', async () => {
    const r = await callTool(opWrite, 'aimeat_compliance_register_write', {
        part: 'usecases', item_id: ENTRY_ID,
        set: { answers: { 'q-publishes-publicly': false }, answerSources: { 'q-publishes-publicly': 'human' } },
    });
    assert(!r.isError && r.data.stored === true && r.data.total === 2, `patch: ${r.text.slice(0, 300)}`);
    assert(r.data.risk && typeof r.data.risk.class === 'string', `the answer carries the risk class: ${show(r.data.risk)}`);
    const e = await entry(ENTRY_ID);
    assert(e.answers['q-publishes-publicly'] === false && e.answerSources['q-publishes-publicly'] === 'human', `the new answer: ${show(e)}`);
    assert(e.answers['q-annex3-area'] === 'none' && e.answers['q-interacts-with-people'] === true, `the other answers stay: ${show(e.answers)}`);
    assert(e.answerSources['q-interacts-with-people'] === 'ai', `their sources stay: ${show(e.answerSources)}`);
    assert(typeof e.updatedBy === 'string' && e.updatedBy.includes('#'), `the agent is named as the writer: ${show(e.updatedBy)}`);
    assert((await register()).length === 2, 'the other entry stays');
});

await test('An answer with no source is refused, and nothing changes', async () => {
    const before = await entry(ENTRY_ID);
    const r = await callTool(opWrite, 'aimeat_compliance_register_write', {
        part: 'usecases', item_id: ENTRY_ID, set: { answers: { 'q-resembles-real-people': false } },
    });
    assert(r.isError && /^INVALID_INPUT/.test(r.text) && /answerSources/.test(r.text), `refusal: ${r.text.slice(0, 300)}`);
    const after = await entry(ENTRY_ID);
    assert(!('q-resembles-real-people' in after.answers) && after.updatedAt === before.updatedAt, `unchanged: ${show(after)}`);
});

await test("A NON-operator's agent holding both words is refused, and nothing changes", async () => {
    const before = await entry(ENTRY_ID);
    const r = await callTool(plainBoth, 'aimeat_compliance_register_write', {
        part: 'usecases', item_id: ENTRY_ID, set: { title: 'Taken over' },
    });
    assert(r.isError, `expected a refusal: ${r.text.slice(0, 300)}`);
    const rest = await json(`/v1/admin/compliance/usecases/${ENTRY_ID}`, { method: 'PATCH', headers: auth(plain.token), body: JSON.stringify({ set: { title: 'Taken over' } }) });
    assert(rest.status === 403, `REST answers 403 to a non-operator: ${rest.status} ${show(rest.body)}`);
    const after = await entry(ENTRY_ID);
    assert(after.title === before.title && after.updatedAt === before.updatedAt, `unchanged: ${show(after)}`);
});

await test('REST dry run answers the change and stores nothing', async () => {
    const r = await json(`${USECASES}/${ENTRY_ID}?dry_run=true`, {
        method: 'PATCH', headers: auth(op.token), body: JSON.stringify({ set: { title: 'Previewed' } }),
    });
    assert(r.status === 200 && r.body.data.stored === false && r.body.data.usecase.title === 'Previewed', `dry run: ${r.status} ${show(r.body)}`);
    assert((await entry(ENTRY_ID)).title === 'Drafting replies', 'the dry run stored the title');
});

await test('An id in neither the register nor the draft answers 404 on REST and on the node MCP', async () => {
    const r = await json(`${USECASES}/uc-nowhere-${STAMP}`, { method: 'PATCH', headers: auth(op.token), body: JSON.stringify({ set: { title: 'x' } }) });
    assert(r.status === 404 && r.body.error?.code === 'NOT_FOUND', `REST: ${r.status} ${show(r.body)}`);
    const m = await callTool(opWrite, 'aimeat_compliance_register_write', { part: 'usecases', item_id: `uc-nowhere-${STAMP}`, set: { title: 'x' } });
    assert(m.isError && /^NOT_FOUND/.test(m.text), `MCP: ${m.text.slice(0, 200)}`);
    assert((await register()).length === 2, 'nothing was added');
});

const NEW_ID = `uc-new-${STAMP}`;

await test('{ add: true } adds a use case the node does not draft: node MCP dry run, CLI handler write, REST read', async () => {
    const set = {
        add: true, title: 'Asking answer services about the company', models: ['m/three'],
        answers: { 'q-annex3-area': 'none' }, answerSources: { 'q-annex3-area': 'ai' },
    };
    const dry = await callTool(opWrite, 'aimeat_compliance_register_write', { part: 'usecases', item_id: NEW_ID, set, dry_run: true });
    assert(!dry.isError && dry.data.added === true && dry.data.stored === false, `dry run: ${dry.text.slice(0, 300)}`);
    assert((await register()).length === 2, 'the dry run stored nothing');

    const cli = CONNECT_CLI_TOOLS.find(t => t.name === 'aimeat_compliance_register_write');
    const agent = await makeAgent(BASE, op, ['compliance:read', 'compliance:write']);
    const out = await cli!.handler({ client: new AimeatClient(BASE, agent.token), config: {} as never, agentPath: 'e2e' }, {
        part: 'usecases', item_id: NEW_ID, set,
    }) as any;
    assert(out?.data?.added === true && out.data.stored === true && out.data.total === 3, `the CLI handler's answer: ${show(out)}`);
    const e = await entry(NEW_ID);
    assert(e?.title === set.title && e.models[0] === 'm/three' && e.answers['q-annex3-area'] === 'none', `REST reads it back: ${show(e)}`);
    assert(!('add' in e), `the word add is not stored: ${show(e)}`);
});

await test('{ add: true } on an id the register holds answers 409 on REST and the node MCP, and the entry stays', async () => {
    const before = await entry(NEW_ID);
    const r = await json(`${USECASES}/${NEW_ID}`, { method: 'PATCH', headers: auth(op.token), body: JSON.stringify({ set: { add: true, title: 'Taken over' } }) });
    assert(r.status === 409 && r.body.error?.code === 'ALREADY_EXISTS', `REST: ${r.status} ${show(r.body)}`);
    const m = await callTool(opWrite, 'aimeat_compliance_register_write', { part: 'usecases', item_id: NEW_ID, set: { add: true, title: 'Taken over' } });
    assert(m.isError && /^ALREADY_EXISTS/.test(m.text), `MCP: ${m.text.slice(0, 200)}`);
    const after = await entry(NEW_ID);
    assert(after.title === before.title && after.updatedAt === before.updatedAt, `unchanged: ${show(after)}`);
});

await test("A NON-operator cannot add a use case, and REST removes the added one", async () => {
    const id = `uc-foreign-${STAMP}`;
    const r = await json(`${USECASES}/${id}`, { method: 'PATCH', headers: auth(plain.token), body: JSON.stringify({ set: { add: true, title: 'Foreign' } }) });
    assert(r.status === 403, `REST answers 403: ${r.status} ${show(r.body)}`);
    const m = await callTool(plainBoth, 'aimeat_compliance_register_write', { part: 'usecases', item_id: id, set: { add: true, title: 'Foreign' } });
    assert(m.isError, `MCP refuses: ${m.text.slice(0, 200)}`);
    assert(!(await entry(id)), 'nothing was added');
    const gone = await json(`${USECASES}/${NEW_ID}`, { method: 'PATCH', headers: auth(op.token), body: JSON.stringify({ set: { remove: true } }) });
    assert(gone.status === 200 && (await register()).length === 2, `the added entry is removed: ${gone.status} ${show(gone.body)}`);
});

let draftedId = '';

await test("CLI handler: an entry only in the node's draft is added with the answer given, and REST reads it back", async () => {
    const d = await json('/v1/admin/compliance/draft', { headers: auth(op.token) });
    assert(d.status === 200, `draft: ${d.status}`);
    const drafted = (d.body.data.usecases as any[]).find(u => (u.apps ?? []).includes(appRef));
    assert(!!drafted, `the draft has the app's entry: ${show((d.body.data.usecases as any[]).map(u => u.id))}`);
    draftedId = drafted.id;
    assert(!(await register()).some(u => u.id === draftedId), 'the register does not hold it yet');
    const cli = CONNECT_CLI_TOOLS.find(t => t.name === 'aimeat_compliance_register_write');
    assert(!!cli, 'aimeat_compliance_register_write is in the CLI dispatch table');
    const agent = await makeAgent(BASE, op, ['compliance:read', 'compliance:write']);
    const out = await cli!.handler({ client: new AimeatClient(BASE, agent.token), config: {} as never, agentPath: 'e2e' }, {
        part: 'usecases', item_id: draftedId,
        set: { answers: { 'q-decides-about-a-person': false }, answerSources: { 'q-decides-about-a-person': 'human' } },
    }) as any;
    assert(out?.data?.added_from_draft === true && out.data.stored === true, `the CLI handler's answer: ${show(out)}`);
    const e = await entry(draftedId);
    assert(!!e && (e.apps ?? []).includes(appRef), `the drafted entry is in the register: ${show(e)}`);
    assert(e.answers['q-decides-about-a-person'] === false && e.answerSources['q-decides-about-a-person'] === 'human', `with the answer: ${show(e.answers)}`);
    assert(e.answerSources['q-annex3-area'] === 'proposed', `and the draft's own marks: ${show(e.answerSources)}`);
    assert((await register()).length === 3, 'one entry was added');
});

await test('REST removes one entry with { remove: true }, and a second remove answers 404', async () => {
    const r = await json(`${USECASES}/${ENTRY_ID}`, { method: 'PATCH', headers: auth(op.token), body: JSON.stringify({ set: { remove: true } }) });
    assert(r.status === 200 && r.body.data.removed === true, `remove: ${r.status} ${show(r.body)}`);
    assert(!(await register()).some(u => u.id === ENTRY_ID), 'the entry is still there');
    const again = await json(`${USECASES}/${ENTRY_ID}`, { method: 'PATCH', headers: auth(op.token), body: JSON.stringify({ set: { remove: true } }) });
    assert(again.status === 404, `second remove: ${again.status} ${show(again.body)}`);
});

await test("An app's delete removes its own entry and drops it from an entry that names another app too", async () => {
    const named = await json(`${USECASES}/${SHARED_ID}`, {
        method: 'PATCH', headers: auth(op.token), body: JSON.stringify({ set: { apps: [appRef, `${op.name}/other${STAMP}.html`] } }),
    });
    assert(named.status === 200, `the shared entry names two apps: ${named.status} ${show(named.body)}`);
    const del = await json(`/v1/apps/${appFile}`, { method: 'DELETE', headers: auth(op.token) });
    assert(del.status === 200, `delete: ${del.status} ${show(del.body)}`);
    const list = await register();
    assert(!list.some(u => u.id === draftedId), `the app's own entry stays: ${show(list.map(u => u.id))}`);
    const shared = list.find(u => u.id === SHARED_ID);
    assert(!!shared, 'the shared entry was removed');
    assert(shared.apps.length === 1 && shared.apps[0] === `${op.name}/other${STAMP}.html`, `the shared entry keeps the other app: ${show(shared.apps)}`);
});

await test('Cleanup: the register is written back empty', async () => {
    const r = await json(USECASES, { method: 'PUT', headers: auth(op.token), body: JSON.stringify({ usecases: [] }) });
    assert(r.status === 200 && r.body.data.total === 0, `clear: ${r.status}`);
});

finish();
