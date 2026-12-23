/**
 * @file test/e2e-matters-work.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Work handed over as a shared matter (services/matters/work.ts, /v1/matters,
 *   aimeat_matter): the sender sees it first and says what it rests on, the receiver takes it forward
 *   or returns it with a reason, and the team sees counts.
 *
 *   Designed use: dora's AI prepares work for erik over MCP as a draft, dora sends it with her own
 *   words on what it rests on, erik returns it through the CLI handler naming the kind of reason, dora
 *   sends the corrected work, erik takes it forward, and both keep the work in their own memory.
 *   Failure modes: a draft is invisible to the receiver and to a third person; work does not leave
 *   without `rests_on` or without the permission to agree; two sends make one notification; a removed
 *   draft leaves nothing and tells nobody; a team with few handovers gets no numbers, and the numbers
 *   it gets name no person and no work.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-matters-work
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { registerOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession } from './helpers/mcp-session.js';
import { callToolOnCli } from './helpers/cli-surface.js';
import { BASE, assert, auth, harness } from './helpers/purpose-kit.js';

const h = harness('Work handed over: seen first, sent with a word, taken forward or returned');
const STAMP = Date.now().toString(36);

const dora = await registerOwner(BASE, `mwdora${STAMP}`);
const erik = await registerOwner(BASE, `mwerik${STAMP}`);
const frida = await registerOwner(BASE, `mwfrida${STAMP}`);
const gina = await registerOwner(BASE, `mwgina${STAMP}`);

const doraAi = await makeAgent(BASE, dora, ['matters:write', 'matters:agree', 'memory:read'], `mwa${STAMP}`);
const doraWriter = await makeAgent(BASE, dora, ['matters:write'], `mww${STAMP}`);
const erikAi = await makeAgent(BASE, erik, ['matters:write', 'matters:agree', 'memory:read'], `mwe${STAMP}`);

type Answer = { status: number; body: any };
async function send(method: string, token: string, path: string, body?: unknown): Promise<Answer> {
    const res = await fetch(`${BASE}${path}`, {
        method, headers: { 'Content-Type': 'application/json', ...auth(token) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    let parsed: any; try { parsed = JSON.parse(text); } catch { parsed = { _raw: text }; }
    return { status: res.status, body: parsed };
}
const get = (token: string, path: string) => send('GET', token, path);
const act = (token: string, id: string, action: string, body: Record<string, unknown> = {}) => send('POST', token, `/v1/matters/${id}/act`, { action, ...body });
const start = (token: string, body: Record<string, unknown>) => send('POST', token, '/v1/matters', body);
const err = (r: Answer) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data ?? r.body)}`.slice(0, 400);
const refused = (r: Answer, status: number, code: string, what: string) =>
    assert(r.status === status && r.body.error?.code === code, `${what}: ${err(r)}`);
/** How many of a person's notifications are of one kind and lead to this matter. */
const told = async (token: string, type: string, id: string): Promise<number> => {
    const r = await get(token, '/v1/notifications?limit=50');
    assert(r.status === 200, `the notifications ${err(r)}`);
    const list = (r.body.data.notifications ?? r.body.data.items ?? []) as any[];
    return list.filter(n => n.type === type && String(n.link ?? '').includes(id)).length;
};
const waiting = async (token: string, id: string) =>
    ((await get(token, '/v1/home/waiting?limit=50')).body.data.items as any[]).find(i => i.kind === 'matter' && i.id === id);

const TITLE = `Hintavertailu ${STAMP}`;
const work = {
    text: 'Kolme toimittajaa, halvin on 4 200 euroa.', refs: ['https://example.com/tarjoukset'],
    claims: [{ text: 'Halvin tarjous on 4 200 euroa.', source: 'tarjous 12.12.' }, { text: 'Toimitus kestää kaksi viikkoa.' }],
};
const RESTS = 'Luin kaikki kolme tarjousta itse. Toimitusajan kuulin puhelimessa.';

const doraMcp = await openSession(BASE, doraAi.token);
const erikMcp = await openSession(BASE, erikAi.token);
let id = '';

await h.test('1. dora\'s AI prepares work for erik: a draft that waits for dora and that erik cannot find', async () => {
    const r = await callTool(doraMcp, 'aimeat_matter', { action: 'start', with: erik.name, title: TITLE, goal: 'Valitse toimittaja.', work });
    assert(!r.isError && r.data.state === 'draft', `the draft: ${r.text.slice(0, 300)}`);
    id = r.data.id;
    assert(r.data.proposal.work.claims[1].source === undefined && r.data.proposal.work.rests_on === '', 'the claim with no source is seen as one, and nothing is said for dora');
    const row = await waiting(dora.token, id);
    assert(row?.group === 'decide' && row.needs === 'send', `it waits for dora: ${JSON.stringify(row)}`);
    refused(await get(erik.token, `/v1/matters/${id}`), 404, 'NOT_FOUND', 'erik reads the draft');
    for (const [a, body] of [['join', {}], ['add', { text: 'x' }], ['agree', { rev: 1 }], ['return', { rev: 1, reason: 'x' }], ['send', { work: { ...work, rests_on: 'x' } }], ['leave', {}]] as const) {
        refused(await act(erikAi.token, id, a, body), 404, 'NOT_FOUND', `erik's AI on the draft: ${a}`);
    }
    const all = await get(erik.token, '/v1/matters?include_closed=true');
    assert(!JSON.stringify(all.body).includes(TITLE) && !await waiting(erik.token, id), 'nothing of it is in erik\'s lists');
    assert(await told(erik.token, 'matter_work', id) + await told(erik.token, 'matter_invited', id) === 0, 'erik was told nothing');
});

await h.test('2. work does not leave without what it rests on, or through an agent that may not agree', async () => {
    refused(await act(dora.token, id, 'send'), 400, 'RESTS_ON_NEEDED', 'a send with no word');
    refused(await start(dora.token, { with: erik.name, title: 'Suoraan', goal: 'x', work, agree: true }), 400, 'RESTS_ON_NEEDED', 'a start sent at once with no word');
    const byWriter = await act(doraWriter.token, id, 'send', { work: { ...work, rests_on: RESTS } });
    assert(byWriter.status === 403 && byWriter.body.error.code === 'SCOPE_DENIED', `the writer sends: ${err(byWriter)}`);
    refused(await start(doraWriter.token, { with: erik.name, title: 'Suoraan', goal: 'x', work: { ...work, rests_on: RESTS }, agree: true }), 403, 'SCOPE_DENIED', 'the writer starts and sends');
    refused(await act(dora.token, id, 'add', { text: 'x' }), 409, 'DRAFT', 'a point on a draft');
    refused(await act(gina.token, id, 'send', { work: { ...work, rests_on: RESTS } }), 404, 'NOT_FOUND', 'a third person sends it');
    const m = (await get(dora.token, `/v1/matters/${id}`)).body.data;
    assert(m.state === 'draft' && !Object.keys(m.proposal.agreed).length, 'it is still a draft with no yes');
    refused(await get(erik.token, `/v1/matters/${id}`), 404, 'NOT_FOUND', 'erik still cannot read it');
    // USE: the same agent changes the draft, which needs no permission to agree.
    const changed = await act(doraWriter.token, id, 'propose', { work: { ...work, text: 'Kolme toimittajaa vertailtu.' } });
    assert(changed.status === 200 && changed.body.data.state === 'draft' && changed.body.data.proposal.rev === 2, `the writer changes the draft ${err(changed)}`);
});

await h.test('3. dora sends it twice at the same moment: erik gets it once, with her words', async () => {
    const both = await Promise.all([1, 2].map(() => act(dora.token, id, 'send', { work: { ...work, rests_on: RESTS } })));
    assert(both.every(r => r.status === 200 && r.body.data.state === 'open'), `both sends: ${both.map(err).join(' | ')}`);
    assert(await told(erik.token, 'matter_work', id) === 1, 'one notification');
    const e = await callTool(erikMcp, 'aimeat_matter', { action: 'read', id });
    assert(e.data.proposal.work.rests_on === RESTS && e.data.waits_for_you[0].what === 'take', `what erik's AI reads: ${e.text.slice(0, 400)}`);
    const by = e.data.proposal.agreed[dora.ghii];
    assert(by && by.ai === false, `the sign-off is dora's own: ${JSON.stringify(by)}`);
    assert((await waiting(erik.token, id))?.needs === 'take', 'it waits for erik');
    refused(await get(gina.token, `/v1/matters/${id}`), 404, 'NOT_FOUND', 'a third person reads it');
});

await h.test('4. erik returns it through the CLI handler with the kind of reason, and dora is asked to correct it', async () => {
    refused(await act(erik.token, id, 'return', { rev: 2 }), 400, 'INVALID_INPUT', 'a return with no reason');
    assert((await act(erik.token, id, 'return', { rev: 2, reason: 'x', why: 'lazy' })).status === 400, 'a kind of reason that does not exist');
    const r = await callToolOnCli(erikMcp, 'aimeat_matter', { action: 'return', id, rev: 2, reason: 'Mistä toimitusaika tulee?', why: 'no_source' });
    assert(r && !r.isError && r.data.proposal.returned.why === 'no_source', `returned: ${r?.text.slice(0, 300)}`);
    assert(await told(dora.token, 'matter_work_returned', id) === 1, 'dora was told');
    const row = await waiting(dora.token, id);
    assert(row?.needs === 'fix', `it waits for dora: ${JSON.stringify(row)}`);
    refused(await act(erik.token, id, 'agree', { rev: 2 }), 409, 'PROPOSAL_RETURNED', 'returned work is not taken forward');
});

await h.test('5. the corrected work goes with dora\'s yes, erik takes it forward, and both keep it', async () => {
    const better = { ...work, claims: [work.claims[0], { text: 'Toimitus kestää kaksi viikkoa.', source: 'sähköposti 14.12.' }], rests_on: 'Pyysin toimitusajan kirjallisena.' };
    refused(await act(dora.token, id, 'propose', { work: better }), 400, 'INVALID_INPUT', 'corrected work with no yes');
    refused(await act(doraWriter.token, id, 'propose', { work: better, agree: true }), 403, 'SCOPE_DENIED', 'the writer sends the correction');
    refused(await act(dora.token, id, 'send', { work: better }), 409, 'NOT_A_DRAFT', 'send on work that was returned');
    const again = await callTool(doraMcp, 'aimeat_matter', { action: 'propose', id, work: better, agree: true });
    assert(!again.isError && again.data.proposal.rev === 3, `the correction: ${again.text.slice(0, 300)}`);
    refused(await act(erik.token, id, 'agree', { rev: 2 }), 409, 'PROPOSAL_CHANGED', 'a yes to the first version');
    const taken = await act(erik.token, id, 'agree', { rev: 3 });
    assert(taken.status === 200 && taken.body.data.state === 'done' && taken.body.data.agreement.work.rests_on === better.rests_on, `taken forward ${err(taken)}`);
    assert(await told(dora.token, 'matter_work_taken', id) === 1, 'dora was told');
    for (const p of [dora, erik]) {
        const copy = await get(p.token, `/v1/memory/${encodeURIComponent(`matter.${id}`)}`);
        const v = copy.body.data?.value;
        assert(copy.status === 200 && v.hash === taken.body.data.agreement.hash && v.work.claims[1].source === 'sähköposti 14.12.', `the copy of ${p.name} ${err(copy)}`);
    }
});

await h.test('6. a draft dora removes is gone, and erik hears nothing of it', async () => {
    const draft = (await start(dora.token, { with: erik.name, title: `Hylätty ${STAMP}`, goal: 'x', work })).body.data.id;
    assert((await act(dora.token, draft, 'leave')).status === 200, 'dora removes it');
    refused(await get(dora.token, `/v1/matters/${draft}`), 404, 'NOT_FOUND', 'dora reads it afterwards');
    refused(await act(dora.token, draft, 'send', { work: { ...work, rests_on: RESTS } }), 404, 'NOT_FOUND', 'dora sends it afterwards');
    refused(await get(erik.token, `/v1/matters/${draft}`), 404, 'NOT_FOUND', 'erik reads it');
    assert(await told(erik.token, 'matter_ended', draft) === 0, 'erik was told nothing');
    const e = await get(erik.token, '/v1/matters?include_closed=true');
    assert(!JSON.stringify(e.body).includes(`Hylätty ${STAMP}`), 'nothing in erik\'s list');
});

// ── What the team sees ───────────────────────────────────────────────────────────────────────────
await h.test('7. the team gets no numbers from a few handovers, then counts with no name, title or outsider', async () => {
    const made = await send('POST', dora.token, '/v1/teams/setup', { dry_run: false, teams: [{ name: `Tiimi ${STAMP}`, language: 'fi', members: [erik.name, frida.name] }] });
    assert(made.status === 201, `the team ${err(made)}`);
    const team = made.body.data.teams[0].organism_id as string;
    for (const p of [erik, frida]) {
        const joined = await send('POST', p.token, `/v1/organisms/${team}/invitations/accept`);
        assert(joined.status === 200, `${p.name} joins ${err(joined)}`);
    }
    const digest = async (token: string) => {
        const r = await get(token, `/v1/teams/status?organism_id=${team}`);
        assert(r.status === 200 && 'work' in r.body.data.teams[0], `the team's status ${err(r)}`);
        return r.body.data.teams[0].work;
    };
    const hand = async (from: { token: string }, to: { name: string }) => {
        const r = await start(from.token, { with: to.name, title: `${TITLE} salainen`, goal: 'x', work: { ...work, rests_on: RESTS }, agree: true });
        assert(r.status === 201 && r.body.data.state === 'open', `handed over ${err(r)}`);
        return r.body.data.id as string;
    };
    await hand(erik, dora);
    await hand(erik, frida);
    await hand(dora, frida);
    // Four between the members, and one to a person outside the team, which the team does not see.
    await hand(dora, gina);
    assert(await digest(erik.token) === null, 'four works from two people say nothing yet');
    const last = await hand(frida, dora);
    assert((await act(dora.token, last, 'return', { rev: 1, reason: 'Kesken.', why: 'unfinished' })).status === 200, 'dora returns it');
    const d = await digest(erik.token);
    assert(d && d.handed === 5 && d.taken === 1 && d.returned === 2 && d.waiting === 3, `the counts: ${JSON.stringify(d)}`);
    assert(d.reasons.length === 2 && d.reasons.every((r: any) => r.n === 1) && d.reasons.some((r: any) => r.why === 'no_source'), `the reasons: ${JSON.stringify(d.reasons)}`);
    const raw = JSON.stringify(d);
    assert(![dora.name, erik.name, frida.name, 'salainen'].some(w => raw.includes(w)), `no name and no title: ${raw}`);
    assert((await get(gina.token, `/v1/teams/status?organism_id=${team}`)).status === 404, 'a person outside the team reads nothing');
});

h.finish();
