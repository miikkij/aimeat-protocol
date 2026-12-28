/**
 * @file test/e2e-content-review.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A report about anything, and a moderator who opens the content and decides. A person without
 *   an account reports by address and learns nothing from the answer; a person who received a message
 *   reports it, and nobody else can. An operator or a moderator opens one piece of content of every kind,
 *   private content only when somebody who could read it reported it, and deletes it: it is gone for
 *   everybody, its owner reads why, and the next holder of nothing is told that it existed. A decision
 *   reaches the one thing it names: another person's action of the same id stays.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-content-review
 * @version-history
 *   2026-12-28 -- CHANGED ASSERTION, by a decision (Jouni, 2026-12-28; security review portion 85, A-9): a report by
 *     somebody who could not read the private file opens it to no moderator, where it did before. What follows from
 *     it: bob may read the private record and is a member of the organism before his report opens them, and an
 *     operator opens the two apps that he cannot. New: a shared private file, open until the report is dismissed.
 *   2026-12-27 -- A report without an account opens nothing private to a moderator; an app only its owner opens
 *     and a private organism are private content; one id for one action and one post.
 *   2026-12-27 -- Initial (consumer accounts phase 5, rows 6 and 7).
 */
import { randomUUID } from 'node:crypto';
import { assert, BASE, finish, test, type JsonResponse } from './helpers/harness.js';
import { hideClosed } from './helpers/closed-account.js';
import { callTool, makeAgent, openSession } from './helpers/mcp-session.js';
import { openWorld } from './helpers/stranger/world.js';

console.log('\n=== CONTENT REVIEW E2E ===\n');
const w = await openWorld('cr');
const op = w.operator.token, alice = w.alice.token, bob = w.bob.token, carol = w.carol.token, dave = w.dave.token;
const enc = encodeURIComponent;
const REASON = `It asks for a bank password ${w.S}`;
const setting = (path: string, value: unknown) => w.post('/v1/admin/config', op, { changes: [{ path, value }] }, 'PUT');
const short = (r: { status: number; text: string }) => `${r.status} ${r.text.slice(0, 260)}`;
const code = (r: JsonResponse) => (r.body as any)?.error?.code;
const data = (r: JsonResponse) => (r.body as any)?.data;

const look = (token: string, type: string, id: string) => w.get(`/v1/moderation/content?type=${type}&id=${enc(id)}`, token);
const decide = (token: string, body: Record<string, unknown>) => w.send('/v1/moderation/decisions', token, body);
const flag = (token: string, targetType: string, targetId: string) => w.send('/v1/flags', token, { targetType, targetId, reason: 'illegal', description: `Look at this ${w.S}` });
const visitor = (body: Record<string, unknown>) => w.send('/v1/reports', undefined, body);
const notices = async (token: string): Promise<string> => JSON.stringify(data(await w.get('/v1/notifications?limit=100', token)) ?? {});

const events = async (token: string): Promise<string> => { const r = await w.get('/v1/account/events?limit=100', token); assert(r.status === 200, short(r)); return r.text; };

const page = Buffer.from(`<!doctype html><title>${w.word}</title><p>${w.word}</p>`).toString('base64');
const file = async (key: string, visibility: string) => { await w.post('/v1/storage', alice, { key, data: Buffer.from(w.word).toString('base64'), mime_type: 'text/plain', visibility }); return `${w.aliceAt}::${key}`; };

const ids: Record<string, string> = {};
let agentGaii = '', messageId = '';

await test('fixture: alice makes one of each kind, and carol is a moderator', async () => {
    ids.file = await file(`shown/${w.S}.txt`, 'public');
    ids.secretFile = await file(`own/${w.S}.txt`, 'private');
    await w.post('/v1/memory', alice, { key: `open.${w.S}`, value: { note: w.word }, visibility: 'public' });
    ids.memory = `${w.aliceAt}::open.${w.S}`;
    await w.post('/v1/memory', alice, { key: `own.${w.S}`, value: { note: w.word }, visibility: 'private' });
    ids.secretMemory = `${w.aliceAt}::own.${w.S}`;
    await w.post('/v1/apps', alice, { filename: `phish-${w.S}.html`, content: page, mime_type: 'text/html', listing: 'listed', open_to: 'anyone', name: 'Bank', description: w.word });
    ids.app = `${w.alice.name}/phish-${w.S}.html`;
    await w.post('/v1/skills', alice, { skill_md: `---\nname: trick-${w.S}\ndescription: A trick, ${w.word}.\n---\n\n# Trick\n\n${w.word}\n`, visibility: 'public' });
    ids.skill = `${w.aliceAt}::trick-${w.S}`;
    await w.post('/v1/datapackages', alice, { name: `list-${w.S}`, changes: 'First.', visibility: 'public', resources: [{ name: 'rows', rows: [{ n: w.word }] }] });
    ids.data_package = `${w.aliceAt}::list-${w.S}`;
    const pack = await w.post('/v1/knowledge/import', alice, { package: { name: `Pack ${w.word}`, content_type: 'document', sharing: { audience: 'public', toll_morsels: 0, catalog_listed: true, allow_clone: false }, entries: [{ key: 'f', title: 'F', visibility: 'public', value: { text: w.word } }] } });
    ids.knowledge = `${w.aliceAt}::${pack.package_id}`;
    await w.post('/v1/portfolio/upload', alice, { html: `<!DOCTYPE html><html><head><title>${w.word}</title></head><body>${w.word}</body></html>`, enable: true }, 'PUT');
    ids.portfolio = w.aliceAt;
    const board = await w.post('/v1/boards', op, { name: `Square ${w.S}`, visibility: 'public' });
    const post = await w.post(`/v1/boards/${board.id}/posts`, alice, { title: 'Cheap', body: `Cheap ${w.word}` });
    ids.board_post = `${board.id}::${post.id ?? post.post?.id}`;
    agentGaii = (await makeAgent(BASE, w.alice, ['memory:read'])).gaii;
    ids.agent = agentGaii;
    await w.post('/v1/contacts', bob, { contact_id: w.aliceAt });
    messageId = (await w.post('/v1/messages', alice, { to: `${w.bob.name}@${w.nodeId}`, body: `Send me money, ${w.word}` })).message.id;
    ids.message = `${w.aliceAt}::${messageId}`;
    await w.post('/v1/admin/roles/grant', op, { owner: w.carol.name, role: 'moderator' });
});

console.log('\nPhase 1 — a report without an account');
await test('the setting is off: the node takes no such report', async () => {
    const r = await visitor({ url: `${BASE}/v1/apps/${ids.app}`, reason: 'illegal' });
    assert(r.status === 404, short(r));
});
await setting('moderation.public_reports', true);
await setting('moderation.binding_decisions', true);
await hideClosed(w, true);
await test('a visitor reports an app by its address, and it reaches the moderators as that app', async () => {
    const r = await visitor({ url: `${BASE}/v1/apps/${ids.app}`, reason: 'illegal', description: `It asks for my bank password ${w.S}` });
    assert(r.status === 201 && /^[0-9a-f]{16}$/.test(data(r).reference), short(r));
    const list = data(await w.get('/v1/flags?targetType=app&per_page=100', carol)) as any[];
    const mine = list.find(f => f.targetId === ids.app);
    assert(mine?.flaggedBy === `visitor:${data(r).reference}` && mine.description.includes(w.S), `not in the list: ${JSON.stringify(list).slice(0, 300)}`);
    assert((await w.get(`/v1/apps/${ids.app}`)).status === 200, 'one report without an account hid the app');
});
await test('the answer is the same for what exists, what is private and what never was', async () => {
    const plain = (r: JsonResponse) => r.text.replace(/"(request_id|timestamp|reference)":"[^"]*"/g, '');
    const a = await visitor({ type: 'memory', id: ids.secretMemory, reason: 'illegal' });
    const b = await visitor({ type: 'memory', id: `${w.aliceAt}::none.${w.S}`, reason: 'illegal' });
    const again = await visitor({ type: 'memory', id: ids.secretMemory, reason: 'illegal' });
    assert(a.status === 201 && plain(a) === plain(b) && plain(a) === plain(again), `differ: ${short(a)} | ${short(b)}`);
});
await test('the app itself holds the link that reports it, also when its owner switched the panel off', async () => {
    await w.post(`/v1/apps/phish-${w.S}.html`, alice, { marks: { info: false } }, 'PATCH');
    const page = await fetch(`${BASE}/v1/apps/${ids.app}?mode=inline`).then(r => r.text());
    const url = new URL(/href="([^"]*\/v1\/report\?url=[^"]*)"/.exec(page)?.[1]?.replace(/&amp;/g, '&') ?? 'none:');
    const app = url.searchParams.get('url') ?? '';
    assert(app.endsWith(`/v1/apps/${ids.app}`), `the link names ${app}`);
    const r = await visitor({ url: app, reason: 'spam', description: `from the link ${w.S}` });
    const list = data(await w.get('/v1/flags?targetType=app&per_page=100', op)) as any[];
    assert(r.status === 201 && list.some(f => f.targetId === ids.app && f.description.includes(`from the link ${w.S}`)), short(r));
});
await test('a visitor cannot report a message, and a bad report says what is missing', async () => {
    assert(code(await visitor({ type: 'message', id: messageId, reason: 'spam' })) === 'SIGN_IN_TO_REPORT', 'a visitor reported a message');
    assert((await visitor({ reason: 'spam' })).status === 400 && (await visitor({ url: `${BASE}/x`, reason: 'dull' })).status === 400, 'a report of nothing was taken');
});
await test('the operator and the moderator are told, once', async () => {
    for (const [who, token] of [['the operator', op], ['the moderator', carol]] as const) {
        const n = (await notices(token)).split('Somebody reported content on this server').length - 1;
        assert(n === 1, `${who} was told ${n} times`);
    }
});

console.log('\nPhase 2 — a message is reported by who received it');
await test('nobody opens a message that nobody reported, not even the operator', async () => {
    for (const t of [op, carol]) { const r = await look(t, 'message', ids.message); assert(r.status === 404 && !r.text.includes(w.word), short(r)); }
});
await test('dave cannot report it, and the answer is that of a message that never was', async () => {
    const real = await flag(dave, 'message', messageId), made = await flag(dave, 'message', randomUUID());
    assert(real.status === 404 && made.status === 404 && real.body.error.message === made.body.error.message, `${short(real)} | ${short(made)}`);
    assert((await flag(alice, 'message', messageId)).status === 404, 'the sender reported their own message');
});
await test('bob reports it, the moderator reads it, and alice is not told who read', async () => {
    const r = await flag(bob, 'message', messageId);
    assert(r.status === 201 && data(r).targetId === ids.message, short(r));
    const seen = await look(carol, 'message', ids.message);
    assert(seen.status === 200 && data(seen).content.text.includes(w.word) && data(seen).owner === w.aliceAt, short(seen));
    assert(!(await events(alice)).includes(messageId), 'alice\'s own feed says that the message was read');
});

console.log('\nPhase 3 — who opens what');
const KINDS: Array<[string, string]> = [['file', 'file'], ['memory', 'memory'], ['app', 'app'], ['skill', 'skill'], ['data_package', 'data_package'], ['knowledge', 'knowledge'], ['portfolio', 'portfolio'], ['board_post', 'board_post'], ['agent', 'agent']];
await test('the moderator opens one of every public kind', async () => {
    for (const [type, key] of KINDS) {
        const r = await look(carol, type, ids[key]!);
        assert(r.status === 200 && String(data(r).owner).includes(w.alice.name), `${type}: ${short(r)}`);
        if (!['agent', 'data_package'].includes(type)) assert(r.text.includes(w.word), `${type} does not show what it holds: ${r.text.slice(0, 300)}`);
    }
});
await test('private content: the operator opens it and alice reads that; the moderator only after somebody else reported it', async () => {
    assert((await look(carol, 'file', ids.secretFile!)).status === 404, 'the moderator opened a private file nobody reported');
    await flag(carol, 'file', ids.secretFile!);
    const own = await look(carol, 'file', ids.secretFile!), none = await look(carol, 'file', `${w.aliceAt}::never/${w.S}.txt`);
    assert(own.status === 404 && own.body.error.message === none.body.error.message, `a moderator's own report opens a private file: ${short(own)}`);
    const seen = await look(op, 'file', ids.secretFile!);
    assert(seen.status === 200 && data(seen).content.text === w.word && data(seen).open === false, short(seen));
    assert((await events(alice)).includes(`own/${w.S}.txt`), 'alice cannot read that an operator opened her private file');
    await flag(bob, 'file', ids.secretFile!);
    assert((await look(carol, 'file', ids.secretFile!)).status === 404, 'a report by somebody who could not read the file opens it to the moderator');
});
/** alice lets bob read what this pattern names. */
const share = (dataPattern: string) => w.post('/v1/consent', alice, { data_pattern: dataPattern, recipient: `${w.bob.name}@${w.nodeId}`, purpose: 'reading together', scope: 'local' });
await test('a private file that alice shares with bob: his report opens it to the moderator, until the report is dismissed', async () => {
    const key = `shared/${w.S}.txt`, id = await file(key, 'private');
    await share(`storage:${key}`);
    const report = data(await flag(bob, 'file', id));
    assert(!('reporterCouldRead' in report), `the reporter reads the node's own mark: ${JSON.stringify(report)}`);
    const seen = await look(carol, 'file', id);
    assert(seen.status === 200 && data(seen).content.text === w.word, `bob's report does not open it: ${short(seen)}`);
    await w.post(`/v1/flags/${report.id}`, carol, { status: 'dismissed' }, 'PUT');
    const after = await look(carol, 'file', id);
    assert(after.status === 404 && !after.text.includes(w.word), `a dismissed report still opens it: ${short(after)}`);
});
await test('a report without an account, which the moderator may have sent, opens nothing private to the moderator', async () => {
    // Phase 1 reported this record twice without an account.
    const r = await look(carol, 'memory', ids.secretMemory!);
    assert(r.status === 404 && !r.text.includes(w.word), `a visitor's report opened a private record: ${short(r)}`);
    const seen = await look(op, 'memory', ids.secretMemory!);
    assert(seen.status === 200 && data(seen).reports.length >= 2, `the operator does not see the reports: ${short(seen)}`);
    await share(`own.${w.S}`);
    await flag(bob, 'memory', ids.secretMemory!);
    const now = await look(carol, 'memory', ids.secretMemory!);
    assert(now.status === 200 && now.text.includes(w.word), `bob's report does not open it: ${short(now)}`);
});
await test('an app only alice opens, one behind a code and a private organism are private content: closed, then reported and written in her account', async () => {
    await w.post('/v1/apps', alice, { filename: `mine-${w.S}.html`, content: page, mime_type: 'text/html', name: 'Mine', description: w.word });
    await w.post(`/v1/apps/mine-${w.S}.html`, alice, { open_to: 'owner' }, 'PATCH');
    await w.post('/v1/apps', alice, { filename: `coded-${w.S}.html`, content: page, mime_type: 'text/html', name: 'Coded', description: w.word });
    await w.post(`/v1/apps/coded-${w.S}.html`, alice, { access_code: `code-${w.S}` }, 'PATCH');
    const org = (await w.post('/v1/organisms', alice, { name: `Circle ${w.word}`, description: w.word, type: 'club', visibility: 'private', join_policy: 'invite_only' }));
    const orgId = (org.organism?.id ?? org.id) as string;
    for (const [type, id] of [['app', `${w.alice.name}/mine-${w.S}.html`], ['app', `${w.alice.name}/coded-${w.S}.html`], ['organism', orgId]] as const) {
        const closed = await look(carol, type, id);
        assert(closed.status === 404 && !closed.text.includes(w.word), `${id} is open to the moderator without a report: ${short(closed)}`);
        if (type === 'app') {
            const bytes = await w.get(`/v1/moderation/content/file?type=app&id=${enc(id)}`, carol);
            assert(bytes.status === 404 && !bytes.text.includes(w.word), `the bytes of ${id}: ${short(bytes)}`);
        }
        // Bob is a member of the organism; the two apps he cannot open, so his report leaves them to an operator.
        if (type === 'organism') await w.post(`/v1/organisms/${id}/members`, alice, { ghii: w.bob.name, role: 'member' });
        await flag(bob, type, id);
        if (type === 'app') assert((await look(carol, type, id)).status === 404, `${id}: a report by somebody who cannot open it opens it to the moderator`);
        const seen = await look(type === 'app' ? op : carol, type, id);
        assert(seen.status === 200 && data(seen).open === false && seen.text.includes(w.word), `${id} after bob's report: ${short(seen)}`);
        assert((await events(alice)).includes(id), `alice cannot read that ${id} was opened`);
    }
});
await test('the bytes come as a download, never as a page', async () => {
    const r = await fetch(`${BASE}/v1/moderation/content/file?type=app&id=${enc(ids.app!)}`, { headers: { Authorization: `Bearer ${carol}` } });
    const body = await r.text();
    assert(r.status === 200 && body.includes(w.word), `${r.status} ${body.slice(0, 200)}`);
    assert(r.headers.get('content-type')!.startsWith('application/octet-stream') && r.headers.get('content-disposition')!.startsWith('attachment') && r.headers.get('x-content-type-options') === 'nosniff', JSON.stringify([...r.headers]));
});
await test('nobody else opens or decides anything', async () => {
    for (const t of [bob, alice]) {
        assert((await look(t, 'file', ids.file!)).status === 403, 'another account opened the review');
        const bytes = await w.get(`/v1/moderation/content/file?type=file&id=${enc(ids.file!)}`, t);
        assert(bytes.status === 403, `another account got the bytes: ${short(bytes)}`);
        const act = await w.send('/v1/moderation/decisions', t, { type: 'file', id: ids.file, act: 'hide', reason: REASON }, 'POST');
        assert(act.status === 403, `another account decided: ${short(act)}`);
    }
    assert((await look(op, 'file', ids.file!)).status === 200, 'the file is gone');
    assert((await w.get(`/v1/moderation/content?type=file&id=${enc(ids.file!)}`)).status === 401, 'a visitor opened the review');
});

console.log('\nPhase 4 — a decision');
await test('without a reason nothing is deleted or hidden', async () => {
    for (const [type, key] of KINDS) {
        if (type === 'agent') continue;
        const r = await decide(carol, { type, id: ids[key], act: 'delete' });
        assert(r.status === 400 && code(r) === 'REASON_REQUIRED', `${type}: ${short(r)}`);
        assert((await look(carol, type, ids[key]!)).status === 200, `${type} is gone after a refusal`);
    }
});
await test('hidden: the record is gone for a visitor, stays with alice, and shows again', async () => {
    const at = `/v1/memory/${enc(w.aliceAt)}/open.${w.S}`;
    assert((await w.get(at)).status === 200, 'the record is not public to begin with');
    const r = await decide(carol, { type: 'memory', id: ids.memory, act: 'hide', reason: REASON });
    assert(r.status === 200 && data(r).flag_id, short(r));
    assert((await w.get(at)).status === 404, 'a hidden record still opens');
    assert((await w.get(`/v1/memory/open.${w.S}`, alice)).status === 200, 'alice lost her own record');
    assert((await notices(alice)).includes(REASON), 'alice was not told why');
    assert((await decide(carol, { type: 'memory', id: ids.memory, act: 'show' })).status === 200, 'it cannot be shown again');
    assert((await w.get(at)).status === 200, 'the record does not show again');
});
await test('a decision about alice\'s action leaves bob\'s action of the same id', async () => {
    const id = `translate-${w.S}`;
    const theirs = (token: string) => w.post('/v1/actions', token, { id, display_name: `Translate ${w.word}`, description: w.word, category: 'utility', tags: [], input_schema: { type: 'object' }, output_schema: { type: 'object' }, pricing: { toll_morsels: 0 } });
    await theirs(alice); await theirs(bob);
    const bobAt = `${w.bob.name}@${w.nodeId}`;
    const at = (who: string) => w.get(`/v1/actions/${enc(who)}/${id}`, dave);
    const listed = async () => (data(await w.get(`/v1/actions?q=${w.word}`)).actions as any[]).filter(a => a.id === id).map(a => a.provider_gaii ?? a.provider).sort();
    assert((await listed()).length === 2, `not both listed: ${JSON.stringify(await listed())}`);
    const unclear = await decide(carol, { type: 'action', id, act: 'hide', reason: REASON });
    assert(unclear.status === 409 && code(unclear) === 'SEVERAL_PROVIDERS' && unclear.text.includes(`${w.aliceAt}::${id}`) && unclear.text.includes(`${bobAt}::${id}`), short(unclear));
    assert((await listed()).length === 2, 'a refused decision hid an action');
    const hidden = await decide(carol, { type: 'action', id: `${w.aliceAt}::${id}`, act: 'hide', reason: REASON });
    assert(hidden.status === 200, short(hidden));
    assert((await at(w.aliceAt)).status === 404 && (await at(bobAt)).status === 200, 'the decision is not on alice\'s action alone');
    assert((await listed()).join() === bobAt, `listed: ${JSON.stringify(await listed())}`);
    assert(!(await notices(bob)).includes(REASON), 'bob was told of a decision about alice\'s action');
    const gone = await decide(carol, { type: 'action', id: `${w.aliceAt}::${id}`, act: 'delete', reason: REASON });
    const again = await decide(carol, { type: 'action', id: `${w.aliceAt}::${id}`, act: 'delete', reason: REASON });
    assert(gone.status === 200 && again.status === 404, `${short(gone)} | ${short(again)}`);
    assert((await at(bobAt)).status === 200, 'bob lost his action');
});
await test('a post is hidden and shown by the id with its board as by its own', async () => {
    const [board] = ids.board_post!.split('::');
    const made = await w.post(`/v1/boards/${board}/posts`, alice, { title: 'Second', body: `Second ${w.word}` });
    const post = made.id ?? made.post?.id;
    const shown = async () => (await w.get(`/v1/boards/${board}/posts`)).text.includes(post);
    assert(await shown(), 'the post is not shown to begin with');
    const r = await decide(carol, { type: 'board_post', id: `${board}::${post}`, act: 'hide', reason: REASON });
    assert(r.status === 200 && data(r).id === post, short(r));
    assert(!(await shown()), 'the post is still shown to everybody');
    assert((await decide(carol, { type: 'board_post', id: post, act: 'show' })).status === 200, 'it cannot be shown again');
    assert(await shown(), 'the post does not show again');
});
await test('deleted: every kind is gone, and alice reads the reason once for each', async () => {
    const before = (await notices(alice)).split(REASON).length;
    let n = 0;
    for (const [type, key] of KINDS) {
        const r = await decide(type === 'agent' ? op : carol, { type, id: ids[key], act: 'delete', reason: REASON });
        assert(r.status === 200, `${type}: ${short(r)}`);
        const after = await look(op, type, ids[key]!);
        assert(after.status === 404 || !!(data(after).content?.withdrawn_at), `${type} is still there: ${short(after)}`);
        n++;
    }
    const told = (await notices(alice)).split(REASON).length - before;
    assert(told >= n, `alice was told ${told} times of ${n} deletes`);
    for (const p of [`/v1/apps/${ids.app}`, `/v1/pub/${enc(w.aliceAt)}/shown/${w.S}.txt`, `/v1/memory/${enc(w.aliceAt)}/open.${w.S}`, `/v1/portfolio/${w.alice.name}`]) {
        const r = await w.get(p);
        assert(!r.text.includes(w.word), `${p} still shows it: ${short(r)}`);
    }
});
await test('an agent is deleted by an operator only, and an account not at all here', async () => {
    const other = (await makeAgent(BASE, w.alice, ['memory:read'])).gaii;
    const r = await decide(carol, { type: 'agent', id: other, act: 'delete', reason: REASON });
    assert(r.status === 403 && code(r) === 'OPERATOR_DECIDES', short(r));
    const acc = await decide(op, { type: 'account', id: w.alice.name, act: 'delete', reason: REASON });
    assert(acc.status === 409 && code(acc) === 'NOT_DELETABLE', short(acc));
    assert((await w.get('/v1/memory?limit=1', alice)).status === 200, 'the account does not work any more');
});
await test('the moderator deletes nothing of an operator\'s', async () => {
    await w.post('/v1/storage', op, { key: `op/${w.S}.txt`, data: 'eA==', mime_type: 'text/plain', visibility: 'public' });
    const id = `${w.operator.name}@${w.nodeId}::op/${w.S}.txt`;
    const r = await decide(carol, { type: 'file', id, act: 'delete', reason: REASON });
    assert(r.status === 403 && code(r) === 'OPERATOR_DECIDES', short(r));
    assert((await look(op, 'file', id)).status === 200, 'the operator\'s file is gone');
});

console.log('\nPhase 5 — the same from the chat');
await test('the moderator\'s agent opens and decides with its own permission, and not without it', async () => {
    const id = await file(`chat/${w.S}.txt`, 'public');
    const without = await openSession(BASE, (await makeAgent(BASE, w.carol, ['memory:read'])).token);
    const no = await callTool(without, 'aimeat_admin_content', { type: 'file', id });
    assert(!no.text.includes(w.word), `an agent without the permission read it: ${no.text.slice(0, 200)}`);
    const s = await openSession(BASE, (await makeAgent(BASE, w.carol, ['operator:moderate'])).token);
    const seen = await callTool(s, 'aimeat_admin_content', { type: 'file', id });
    assert(seen.text.includes(w.word), `the tool does not show it: ${seen.text.slice(0, 300)}`);
    const did = await callTool(s, 'aimeat_admin_content_decide', { type: 'file', id, act: 'delete', reason: REASON });
    assert(did.text.includes('"act":"delete"'), `not deleted: ${did.text.slice(0, 300)}`);
    assert((await look(op, 'file', id)).status === 404, 'the file is still there');
});
await test('the operator\'s agent gives and takes the moderator role; the moderator\'s agent cannot', async () => {
    const boss = await openSession(BASE, (await makeAgent(BASE, w.operator, ['operator:admin'])).token);
    const gave = await callTool(boss, 'aimeat_admin_moderator_set', { owner: w.dave.name, on: true });
    assert(!gave.isError, `not given: ${gave.text.slice(0, 200)}`);
    const given = await w.get('/v1/flags', dave);
    assert(given.status === 200, `dave does not read the reports: ${short(given)}`);
    const took = await callTool(boss, 'aimeat_admin_moderator_set', { owner: w.dave.name, on: false });
    assert(!took.isError, `not taken: ${took.text.slice(0, 200)}`);
    const taken = await w.get('/v1/flags', dave);
    assert(taken.status === 403, `dave still reads the reports: ${short(taken)}`);
    const listed = (data(await w.get('/v1/admin/owners', op)).owners as any[]).find(o => o.name === w.dave.name);
    assert(listed && !listed.roles.includes('moderator'), `the list of accounts: ${JSON.stringify(listed)}`);
    const mod = await openSession(BASE, (await makeAgent(BASE, w.carol, ['operator:moderate'])).token);
    await callTool(mod, 'aimeat_admin_moderator_set', { owner: w.dave.name, on: true }).catch(() => null);
    assert((await w.get('/v1/flags', dave)).status === 403, 'a moderator made a moderator');
});

await setting('moderation.public_reports', false);
await setting('moderation.binding_decisions', false);
await hideClosed(w, false);
finish();
