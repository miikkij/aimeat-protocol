/**
 * @file test/e2e-matters.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A shared matter: two people settle one thing, each through their own AI, until both
 *   have agreed on the same words (services/matters/, /v1/matters, aimeat_matter).
 *
 *   Designed use: alice's AI starts a matter with bob over MCP, bob's AI finds it under what waits for
 *   him and answers, the CLI handler proposes, both say yes to the same revision, each reads the
 *   agreement in their own memory, and the tasks are marked done.
 *   Failure modes: a third person and their AI get 404; an agent without the words, and one holding `*`,
 *   is refused; a yes to an older revision is refused; two yeses and ten additions at the same moment
 *   lose nothing; a private note never reaches the other side; a blocked person cannot be asked; one
 *   person's starts in a day are limited; an erased account leaves no word of its own behind.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-matters
 * @version-history
 *   2026-12-26 — 11a: a block on one agent refuses the matters it starts or sends, and its owner in person
 *     still starts one (security review U5 decision 2, C5).
 *   2026-12-25 — It runs in the CLI surface lane too: an answer the two surfaces give in two forms is held to its own.
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { registerOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession } from './helpers/mcp-session.js';
import { onSurface } from './helpers/surface.js';
import { callToolOnCli } from './helpers/cli-surface.js';
import { BASE, assert, auth, harness } from './helpers/purpose-kit.js';

const h = harness('Shared matters: two people, two AIs, one agreement');
const STAMP = Date.now().toString(36);

const alice = await registerOwner(BASE, `mtalice${STAMP}`);
const bob = await registerOwner(BASE, `mtbob${STAMP}`);
const carol = await registerOwner(BASE, `mtcarol${STAMP}`);

const BOTH = ['matters:write', 'matters:agree', 'memory:read'];
const aliceAi = await makeAgent(BASE, alice, BOTH, `mta${STAMP}`);
const bobAi = await makeAgent(BASE, bob, BOTH, `mtb${STAMP}`);
const bobWriter = await makeAgent(BASE, bob, ['matters:write'], `mtbw${STAMP}`);
const bobStar = await makeAgent(BASE, bob, ['*'], `mtbs${STAMP}`);
const carolAi = await makeAgent(BASE, carol, BOTH, `mtc${STAMP}`);

/** One call with no retry: a 429 is what one of these tests asserts. */
async function send(method: string, token: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
    const res = await fetch(`${BASE}${path}`, {
        method, headers: { 'Content-Type': 'application/json', ...auth(token) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    let parsed: any; try { parsed = JSON.parse(text); } catch { parsed = { _raw: text }; }
    return { status: res.status, body: parsed };
}
const get = (token: string, path: string) => send('GET', token, path);
const post = (token: string, path: string, body: unknown = {}) => send('POST', token, path, body);
const act = (token: string, id: string, action: string, body: Record<string, unknown> = {}) => post(token, `/v1/matters/${id}/act`, { action, ...body });
const start = (token: string, body: Record<string, unknown>) => post(token, '/v1/matters', body);
const err = (r: { status: number; body: any }) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data ?? r.body)}`.slice(0, 400);
const refused = (r: { status: number; body: any }, status: number, code: string, what: string) =>
    assert(r.status === status && r.body.error?.code === code, `${what}: ${err(r)}`);

const aliceMcp = await openSession(BASE, aliceAi.token);
const bobMcp = await openSession(BASE, bobAi.token);

// ── The whole way, over MCP, the CLI handler and REST ────────────────────────────────────────────
let id = '';
const SECRET = `enintään 900 euroa ${STAMP}`;

await h.test('1. alice\'s AI starts a matter with bob over MCP, with a question and a private note', async () => {
    const r = await callTool(aliceMcp, 'aimeat_matter', {
        action: 'start', with: bob.name, title: 'Mökkiviikko', goal: 'Sovitaan viikko ja kuka varaa mökin.',
        points: [{ kind: 'info', text: 'Viikot 28 ja 30 käyvät.', basis: 'kalenteri' }, { kind: 'question', text: 'Kumpi viikko käy sinulle?' }],
        note: SECRET,
    });
    assert(!r.isError && /^mt_/.test(r.data.id), `started: ${r.text.slice(0, 300)}`);
    id = r.data.id;
    assert(r.data.my_note === SECRET && r.data.points.length === 2, 'alice reads her note and her points');
    assert(r.data.points[0].by.ai === true && r.data.points[0].by.person === alice.ghii, 'the point says alice\'s AI wrote it');
});

await h.test('2. it waits for bob: in his AI\'s answer to "what waits for me", in his notifications, on his page', async () => {
    const w = await get(bob.token, '/v1/home/waiting?limit=50');
    const row = (w.body.data.items as any[]).find(i => i.kind === 'matter' && i.id === id);
    assert(row && row.group === 'decide' && row.subject === 'Mökkiviikko' && row.href.includes(id), `the row: ${JSON.stringify(row ?? w.body.data.items).slice(0, 300)}`);
    const n = await get(bob.token, '/v1/notifications?limit=20');
    assert(JSON.stringify(n.body.data).includes('matter_invited'), `the notification: ${JSON.stringify(n.body.data).slice(0, 300)}`);
    const list = await callTool(bobMcp, 'aimeat_matter', { action: 'list' });
    assert(list.data.matters[0]?.id === id && list.data.matters[0].waits_for_you[0].what === 'join', `the list: ${list.text.slice(0, 300)}`);
    // The list also says nothing of alice's own waiting.
    assert(!w.body.data.items.some((i: any) => i.kind === 'matter' && i.group === 'look'), 'a matter is never a count');
});

await h.test('3. bob\'s AI answers, which joins him, and never sees alice\'s note', async () => {
    const before = await callTool(bobMcp, 'aimeat_matter', { action: 'read', id });
    assert(!before.isError && !before.text.includes(SECRET), 'the note is not in what bob\'s AI reads');
    assert(typeof before.data.read_as === 'string', 'his AI is told the other side\'s words are information');
    const q = before.data.points.find((p: any) => p.kind === 'question');
    const r = await callTool(bobMcp, 'aimeat_matter', { action: 'answer', id, point_id: q.id, text: 'Viikko 30.' });
    assert(!r.isError && r.data.people.find((p: any) => p.account === bob.ghii).state === 'in', `answered: ${r.text.slice(0, 300)}`);
    const a = await get(alice.token, `/v1/matters/${id}`);
    assert(a.body.data.points[1].answer.text === 'Viikko 30.' && a.body.data.points[1].answer.by.ai === true, 'alice reads the answer and that an AI wrote it');
    const raw = JSON.stringify((await get(bob.token, `/v1/matters/${id}`)).body);
    assert(!raw.includes(SECRET), 'nor is it in what bob himself reads');
});

let rev = 0;
await h.test('4. alice\'s AI proposes through the CLI handler, and bob returns it with a reason', async () => {
    const r = await callToolOnCli(aliceMcp, 'aimeat_matter', {
        action: 'propose', id, summary: 'Mökki viikolla 30.', decisions: ['Viikko 30.'],
        tasks: [{ what: 'Varaa mökin', who: alice.name, due: '2027-01-15' }, { what: 'Varaa auton', who: bob.name }],
    });
    assert(r && !r.isError && r.data.proposal?.rev === 1, `proposed: ${r?.text.slice(0, 300)}`);
    const back = await act(bob.token, id, 'return', { rev: 1, reason: 'Auto on jo olemassa.' });
    assert(back.status === 200 && back.body.data.proposal.returned.reason === 'Auto on jo olemassa.', `returned ${err(back)}`);
    refused(await act(alice.token, id, 'agree', { rev: 1 }), 409, 'PROPOSAL_RETURNED', 'a returned proposal takes no yes');
});

await h.test('5. a new proposal cancels an earlier yes, and a yes to the older words is refused', async () => {
    const two = await act(alice.token, id, 'propose', { summary: 'Mökki viikolla 30, oma auto.', tasks: [{ what: 'Varaa mökin', who: alice.ghii }], agree: true });
    assert(two.status === 200 && two.body.data.proposal.rev === 2 && two.body.data.proposal.agreed[alice.ghii], `proposed with her yes ${err(two)}`);
    const three = await act(bob.token, id, 'propose', { summary: 'Mökki viikolla 30, bobin auto.', tasks: [{ what: 'Varaa mökin', who: alice.ghii }, { what: 'Tuo auton', who: bob.ghii }] });
    rev = three.body.data.proposal.rev;
    assert(rev === 3 && Object.keys(three.body.data.proposal.agreed).length === 0, 'no yes counts for the new words');
    refused(await act(alice.token, id, 'agree', { rev: 2 }), 409, 'PROPOSAL_CHANGED', 'a yes to revision 2');
    const still = await get(alice.token, `/v1/matters/${id}`);
    assert(still.body.data.agreement === null, 'nothing was agreed');
});

await h.test('6. both AIs say yes to the same words at the same moment: one agreement, a copy in each memory', async () => {
    const both = await Promise.all([
        callTool(aliceMcp, 'aimeat_matter', { action: 'agree', id, rev }),
        callTool(bobMcp, 'aimeat_matter', { action: 'agree', id, rev }),
    ]);
    assert(both.every(r => !r.isError), `both yeses: ${both.map(r => r.text.slice(0, 200)).join(' | ')}`);
    const m = (await get(alice.token, `/v1/matters/${id}`)).body.data;
    assert(m.state === 'agreed' && m.agreement?.rev === 3 && Object.keys(m.agreement.agreed).length === 2, `the agreement: ${JSON.stringify(m.agreement).slice(0, 300)}`);
    for (const p of [alice, bob]) {
        const copy = await get(p.token, `/v1/memory/${encodeURIComponent(`matter.${id}`)}`);
        assert(copy.status === 200 && copy.body.data.value.hash === m.agreement.hash && copy.body.data.value.summary === 'Mökki viikolla 30, bobin auto.', `the copy of ${p.name} ${err(copy)}`);
        assert(!JSON.stringify(copy.body).includes(SECRET), 'the private note is not in the copy');
    }
    // The same yes sent again finds the agreement it made.
    const again = await act(alice.token, id, 'agree', { rev });
    assert(again.status === 200 && again.body.data.agreement.rev === 3, `a repeated yes ${err(again)}`);
});

await h.test('7. each marks their own task; when all are done the matter is done and leaves the list', async () => {
    const [mine, his] = (await get(alice.token, `/v1/matters/${id}`)).body.data.agreement.tasks;
    refused(await act(alice.token, id, 'task_done', { task_id: his.id }), 403, 'NOT_YOURS', 'alice marks bob\'s task');
    assert((await act(alice.token, id, 'task_done', { task_id: mine.id })).body.data.state === 'agreed', 'one of two done');
    assert((await act(bob.token, id, 'task_done', { task_id: his.id })).body.data.state === 'done', 'both done');
    const open = await get(alice.token, '/v1/matters');
    assert(!open.body.data.matters.some((x: any) => x.id === id) && open.body.data.closed === 1, 'the open list');
    const all = await get(alice.token, '/v1/matters?include_closed=true');
    assert(all.body.data.matters.some((x: any) => x.id === id), 'the list with the closed ones');
});

// ── Who may not ──────────────────────────────────────────────────────────────────────────────────
await h.test('8. a third person and their AI get 404 on every act, and the matter stays as it was', async () => {
    const before = JSON.stringify((await get(alice.token, `/v1/matters/${id}`)).body.data.points);
    refused(await get(carol.token, `/v1/matters/${id}`), 404, 'NOT_FOUND', 'carol reads');
    const tries: Array<[string, Record<string, unknown>]> = [['join', {}], ['add', { text: 'x' }], ['answer', { point_id: 'p_x', text: 'x' }], ['propose', { summary: 'x' }], ['agree', { rev: 3 }], ['note', { note: 'x' }], ['leave', {}]];
    for (const [a, body] of tries) refused(await act(carolAi.token, id, a, body), 404, 'NOT_FOUND', `carol's AI: ${a}`);
    assert(JSON.stringify((await get(alice.token, `/v1/matters/${id}`)).body.data.points) === before, 'nothing changed');
    assert(!(await get(carol.token, '/v1/matters?include_closed=true')).body.data.matters.length, 'carol\'s list is empty');
});

let id2 = '';
await h.test('9. an agent without matters:write, and one holding *, is refused; one without matters:agree works but does not agree', async () => {
    id2 = (await start(alice.token, { with: bob.name, title: 'Toinen', goal: 'Kokeillaan lupia.' })).body.data.id;
    const list = await get(bobStar.token, '/v1/matters');
    assert(list.status === 403, `* on list: ${err(list)}`);
    const read = await get(bobStar.token, `/v1/matters/${id2}`);
    assert(read.status === 403, `* on read: ${err(read)}`);
    const started = await send('POST', bobStar.token, '/v1/matters', { with: alice.name, title: 'x', goal: 'x' });
    assert(started.status === 403, `* on start: ${err(started)}`);
    const acted = await send('POST', bobStar.token, `/v1/matters/${id2}/act`, { action: 'join' });
    assert(acted.status === 403, `* on act: ${err(acted)}`);
    const p = await act(bobWriter.token, id2, 'propose', { summary: 'Sovittu.' });
    assert(p.status === 200, `the writer proposes ${err(p)}`);
    refused(await act(bobWriter.token, id2, 'agree', { rev: 1 }), 403, 'SCOPE_DENIED', 'the writer agrees');
    refused(await act(bobWriter.token, id2, 'propose', { summary: 'Toinen.', agree: true }), 403, 'SCOPE_DENIED', 'the writer proposes with a yes');
    const mcp = await callTool(await openSession(BASE, bobWriter.token), 'aimeat_matter', { action: 'agree', id: id2, rev: 1 });
    assert(mcp.isError && mcp.text.includes('SCOPE_DENIED') && mcp.text.includes(onSurface({ mcp: '/v1/profile?tab=agents', cli: 'matters:agree' })), `over MCP the refusal names the page where bob allows it: ${mcp.text.slice(0, 600)}`);
    const m = (await get(alice.token, `/v1/matters/${id2}`)).body.data;
    assert(m.proposal.rev === 1 && !Object.keys(m.proposal.agreed).length, 'no yes was recorded and the words are the first ones');
    // USE: bob himself agrees on the page, with no permission word in play.
    assert((await act(bob.token, id2, 'agree', { rev: 1 })).status === 200, 'bob in person');
    assert((await act(alice.token, id2, 'agree', { rev: 1 })).body.data.state === 'done', 'an agreement with no tasks is done');
});

// ── The two sides at the same moment, and a large matter ─────────────────────────────────────────
await h.test('10. ten additions at the same moment from both sides are all there', async () => {
    const m = (await start(alice.token, { with: bob.name, title: 'Kiire', goal: 'Kaikki talteen.' })).body.data.id;
    const all = await Promise.all(Array.from({ length: 10 }, (_, i) => act(i % 2 ? alice.token : bobAi.token, m, 'add', { text: `Kohta ${i}` })));
    assert(all.every(r => r.status === 200), `every addition: ${all.map(r => r.status).join(' ')}`);
    const texts = (await get(alice.token, `/v1/matters/${m}`)).body.data.points.map((p: any) => p.text).sort();
    assert(texts.length === 10 && new Set(texts).size === 10, `ten points: ${texts.join(', ')}`);
});

await h.test('11. a long matter is read in parts that join up, and says when it is full', async () => {
    const m = (await start(alice.token, { with: bob.name, title: 'Pitkä', goal: 'Sivutus.' })).body.data.id;
    const long = (i: number) => `${String(i).padStart(3, '0')} ${'x'.repeat(3900)}`;
    let n = 0, full: any = null;
    while (!full) {
        const r = await act(alice.token, m, 'add', { points: Array.from({ length: 10 }, (_, k) => ({ text: long(n + k) })) });
        if (r.status === 200) n += 10; else full = r;
        assert(n <= 200, 'the matter never says it is full');
    }
    refused(full, 409, 'MATTER_FULL', 'the addition past the size');
    const got: string[] = [];
    let before: number | undefined;
    do {
        const page = (await get(bob.token, `/v1/matters/${m}${before ? `?before=${before}` : ''}`)).body.data;
        assert(JSON.stringify(page).length < 90_000, `one answer has a size: ${JSON.stringify(page).length}`);
        got.unshift(...page.points.map((p: any) => p.text.slice(0, 3)));
        before = page.earlier_points;
    } while (before);
    assert(got.length === n && got.every((t, i) => Number(t) === i), `${n} points in order, got ${got.length}`);
});

// ── Whom one may ask, and how often ──────────────────────────────────────────────────────────────
await h.test('11a. a block on one agent refuses the matters that agent starts or sends; its owner in person still starts one', async () => {
    const aliceAgent = await makeAgent(BASE, alice, ['matters:write', 'matters:agree'], `mtag${STAMP}`);
    const TITLE = `Agentin esto ${STAMP}`;
    const work = { text: 'Kaksi vaihtoehtoa vertailtu.', claims: [{ text: 'Halvempi on 300 euroa.', source: 'tarjous' }] };
    // A draft made before the block: only alice's side sees it until it is sent.
    const draft = await start(aliceAgent.token, { with: carol.name, title: `${TITLE} luonnos`, goal: 'Lähetys.', work });
    assert(draft.status === 201 && draft.body.data.state === 'draft', `the agent's draft before the block ${err(draft)}`);
    const block = await post(carol.token, `/v1/messages/contacts/${encodeURIComponent(aliceAgent.gaii)}/block`);
    assert(block.status === 200, `carol blocks alice's agent ${err(block)}`);
    refused(await start(aliceAgent.token, { with: carol.name, title: TITLE, goal: 'x' }), 403, 'NOT_POSSIBLE', 'the blocked agent starts a matter');
    refused(await act(aliceAgent.token, draft.body.data.id, 'send', { work: { ...work, rests_on: 'Luin molemmat tarjoukset.' } }), 403, 'NOT_POSSIBLE', 'the blocked agent sends its draft');
    const carolSees = await get(carol.token, '/v1/matters?include_closed=true');
    assert(carolSees.status === 200 && !JSON.stringify(carolSees.body).includes(TITLE), `carol has no matter from the agent ${err(carolSees)}`);
    const aliceSees = (await get(alice.token, '/v1/matters?include_closed=true')).body.data.matters as any[];
    assert(!aliceSees.some(m => m.title === TITLE), 'no matter was made on alice\'s side either');
    assert((await get(alice.token, `/v1/matters/${draft.body.data.id}`)).body.data.state === 'draft', 'the draft stays a draft');
    refused(await get(carol.token, `/v1/matters/${draft.body.data.id}`), 404, 'NOT_FOUND', 'carol still cannot read the draft');
    // USE: carol blocked the agent only, so alice in person starts the same matter.
    const own = await start(alice.token, { with: carol.name, title: TITLE, goal: 'Sovitaan itse.' });
    assert(own.status === 201 && own.body.data.state === 'open', `alice in person starts it ${err(own)}`);
    const carolNow = (await get(carol.token, '/v1/matters')).body.data.matters as any[];
    assert(carolNow.some(m => m.id === own.body.data.id && m.title === TITLE), 'carol finds alice\'s own matter');
});

await h.test('12. nobody, oneself, a person of another node and somebody who blocked are refused, and use no start', async () => {
    refused(await start(alice.token, { with: `eikukaan${STAMP}`, title: 'x', goal: 'x' }), 404, 'NO_SUCH_PERSON', 'an unknown name');
    refused(await start(alice.token, { with: alice.name, title: 'x', goal: 'x' }), 400, 'INVALID_INPUT', 'oneself');
    refused(await start(alice.token, { with: 'bob@toinen-node', title: 'x', goal: 'x' }), 409, 'NOT_ON_THIS_NODE', 'another node');
    const block = await post(carol.token, `/v1/messages/contacts/${encodeURIComponent(alice.ghii)}/block`);
    assert(block.status === 200, `carol blocks alice ${err(block)}`);
    refused(await start(alice.token, { with: carol.name, title: 'x', goal: 'x' }), 403, 'NOT_POSSIBLE', 'a person who blocked her');
    refused(await start(aliceAi.token, { with: carol.name, title: 'x', goal: 'x' }), 403, 'NOT_POSSIBLE', 'nor through her AI');
});

await h.test('13. one person starts at most 20 matters in 24 hours, their AI\'s included', async () => {
    let last: any = null, made = 0;
    for (let i = 0; i < 21; i++) {
        last = await start(i % 2 ? alice.token : aliceAi.token, { with: bob.name, title: `Monta ${i}`, goal: 'Raja.' });
        if (last.status !== 201) break;
        made++;
    }
    refused(last, 429, 'START_LIMIT', 'past the limit');
    assert(made < 21, `alice started ${made} here`);
    assert((await start(bob.token, { with: alice.name, title: 'Bob aloittaa', goal: 'Oma raja.' })).status === 201, 'bob has his own limit');
});

// ── Saying no, and going away ────────────────────────────────────────────────────────────────────
await h.test('14. bob says no: the matter ends with his reason, and he does not see it again', async () => {
    const m = (await get(bob.token, '/v1/matters')).body.data.matters.find((x: any) => x.title === 'Monta 0').id;
    assert((await act(bob.token, m, 'leave', { reason: 'En ehdi.' })).status === 200, 'bob declines');
    refused(await get(bob.token, `/v1/matters/${m}`), 404, 'NOT_FOUND', 'bob reads it afterwards');
    const a = (await get(alice.token, `/v1/matters/${m}`)).body.data;
    assert(a.state === 'ended' && a.ended.reason === 'En ehdi.', `alice reads why: ${JSON.stringify(a.ended)}`);
    refused(await act(alice.token, m, 'add', { text: 'x' }), 409, 'ENDED', 'an ended matter takes nothing more');
});

await h.test('15. an erased account leaves none of its words, and the other keeps the agreement they made', async () => {
    const dana = await registerOwner(BASE, `mtdana${STAMP}`);
    const words = `danan sana ${STAMP}`;
    // One started by each side, so both directions of the erasure run.
    const theirs = (await start(bob.token, { with: dana.name, title: 'Danan kanssa', goal: 'Poisto.' })).body.data.id;
    await act(dana.token, theirs, 'add', { text: words });
    await act(dana.token, theirs, 'propose', { summary: 'Sovittu Danan kanssa.', agree: true });
    assert((await act(bob.token, theirs, 'agree', { rev: 1 })).body.data.state === 'done', 'agreed with dana');
    const hers = (await start(dana.token, { with: bob.name, title: 'Danan oma', goal: words })).body.data.id;
    const del = await send('DELETE', dana.token, `/v1/owners/${dana.name}`, { password: dana.password, confirm: dana.name });
    assert(del.status === 200, `dana erases her account ${err(del)}`);
    refused(await get(bob.token, `/v1/matters/${hers}`), 404, 'NOT_FOUND', 'what dana started is gone');
    const left = await get(bob.token, `/v1/matters/${theirs}`);
    const raw = JSON.stringify(left.body);
    assert(left.status === 200 && left.body.data.state === 'ended' && !raw.includes(words) && !raw.includes(dana.name), `what bob started has none of her words or her name: ${raw.slice(0, 400)}`);
    const copy = await get(bob.token, `/v1/memory/${encodeURIComponent(`matter.${theirs}`)}`);
    assert(copy.status === 200 && copy.body.data.value.summary === 'Sovittu Danan kanssa.', `bob keeps his own copy ${err(copy)}`);
    // The next holder of the name starts with nothing.
    const next = await registerOwner(BASE, dana.name).catch(() => null);
    const inherited = next ? (await get(next.token, '/v1/matters?include_closed=true')).body.data.matters : [];
    assert(inherited.length === 0, `a new account of the same name has no matters: ${JSON.stringify(inherited).slice(0, 300)}`);
});

h.finish();
