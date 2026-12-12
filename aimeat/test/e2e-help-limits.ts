/**
 * @file test/e2e-help-limits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Ask someone who knows keeps its limits (unit review 2026-12-10, round 10).
 *
 *   Designed use: a member asks within the day's limit and another member asks freely beside them; a
 *   helper who replies in person in the question's thread has answered it; the operator's live status
 *   names topics nobody helps with; solved questions reward the helper up to the caps.
 *   Failure modes: past help.ask_per_day the member is refused 429 ASK_LIMIT (F-9b33ff16f1); the month's
 *   record of topics without a helper names at most 500 topics and counts the rest as "(other topics)"
 *   (F-d76c1eba48); an agent's message in the helper's name does not answer the question when the
 *   helper chose "AI off" or the agent lacks help:answer, and becomes a draft at the level "draft"
 *   (F-ca19a903fa); questions solved at the same moment reward no more than the pair cap (F-d1877eaee8;
 *   the race shows on PostgreSQL).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-help-limits
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (unit review 2026-12-10, round 10).
 */
import { registerOwner, setupOperator } from './helpers/owner-login.js';
import { makeAgent } from './helpers/mcp-session.js';
import { BASE, appGrantToken, assert, auth, harness } from './helpers/purpose-kit.js';

const h = harness('Ask someone who knows: limits');
const STAMP = Date.now().toString(36);
const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'TestAdminPw123!';

const op = await setupOperator(BASE, ADMIN_PW, `hlop${STAMP}`);
const alice = await registerOwner(BASE, `hlalice${STAMP}`);
const bob = await registerOwner(BASE, `hlbob${STAMP}`);
const carol = await registerOwner(BASE, `hlcarol${STAMP}`);
// Bob's agents: one that may send messages in his name and nothing for help, one that may also answer.
const bobSender = await makeAgent(BASE, bob, ['messages:send-as-owner'], `hlbobsend${STAMP}`);
const bobAnswerer = await makeAgent(BASE, bob, ['messages:send-as-owner', 'help:answer'], `hlbobans${STAMP}`);

/** One call with no retry: a 429 is what some of these tests assert. */
async function send(method: string, token: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
    const res = await fetch(`${BASE}${path}`, {
        method, headers: { 'Content-Type': 'application/json', ...auth(token) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    let parsed: any; try { parsed = JSON.parse(text); } catch { parsed = { _raw: text }; }
    return { status: res.status, body: parsed };
}
const post = (token: string, path: string, body: unknown = {}) => send('POST', token, path, body);
const put = (token: string, path: string, body: unknown = {}) => send('PUT', token, path, body);
const get = (token: string, path: string) => send('GET', token, path);
const err = (r: { status: number; body: any }) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data ?? r.body)}`.slice(0, 400);
const config = (changes: Array<{ path: string; value: unknown }>) => put(op.token, '/v1/admin/config', { changes });
const ask = (token: string, body: Record<string, unknown>) => post(token, '/v1/help/questions', body);
const state = async (token: string, conv: string) => (await get(token, `/v1/help/threads/${conv}`)).body?.data;

await h.test('0. bob helps with taxes and bookkeeping, takes many questions, answers himself', async () => {
    const c = await config([{ path: 'help.ask_per_day', value: 3 }]);
    assert(c.status === 200, `config ${err(c)}`);
    const b = await put(bob.token, '/v1/help/me', { helper: true, topics: [`verotus${STAMP}`, `kirjanpito${STAMP}`], cap_per_week: 50, ai_mode: 'off' });
    assert(b.status === 200, `bob helps ${err(b)}`);
});

// ── 35. One member's questions in a day ──────────────────────────────────────────────────────────
await h.test('35a. past help.ask_per_day a member is refused 429 ASK_LIMIT, and nothing is sent (F-9b33ff16f1)', async () => {
    for (let i = 0; i < 3; i++) {
        const a = await ask(alice.token, { question: `Verokysymys ${i}`, topics: [`verotus${STAMP}`], people: [bob.name] });
        assert(a.status === 201, `question ${i} ${err(a)}`);
        await post(alice.token, `/v1/help/questions/${a.body.data.question.id}/close`, { action: 'cancel' });
    }
    const fourth = await ask(alice.token, { question: 'Neljäs', topics: [`verotus${STAMP}`], people: [bob.name] });
    assert(fourth.status === 429 && fourth.body.error?.code === 'ASK_LIMIT', `the fourth question ${err(fourth)}`);
    assert(String(fourth.body.error?.message ?? '').includes('help.ask_per_day'), 'the refusal names the setting');
});

await h.test('35a2. a refused request is no question: a mistyped name does not use up the limit', async () => {
    for (let i = 0; i < 3; i++) {
        const wrong = await ask(carol.token, { question: `Väärä nimi ${i}`, topics: [`verotus${STAMP}`], people: [`eikukaan${STAMP}`] });
        assert(wrong.status === 404, `unknown member ${err(wrong)}`);
    }
    // Before the fix the three refusals used carol's three questions (change-prover run 16).
    const real = await ask(carol.token, { question: 'Oikea kysymys', topics: [`verotus${STAMP}`], people: [bob.name] });
    assert(real.status === 201, `carol's first real question ${err(real)}`);
    await post(carol.token, `/v1/help/questions/${real.body.data.question.id}/close`, { action: 'cancel' });
});

await h.test('35b. USE: another member asks beside her, and 0 lifts the limit', async () => {
    const c = await ask(carol.token, { question: 'Carolin kysymys', topics: [`verotus${STAMP}`], people: [bob.name] });
    assert(c.status === 201, `carol asks ${err(c)}`);
    await post(carol.token, `/v1/help/questions/${c.body.data.question.id}/close`, { action: 'cancel' });
    const third = await ask(carol.token, { question: 'Carolin kolmas', topics: [`verotus${STAMP}`], people: [bob.name] });
    assert(third.status === 201, `carol's third ${err(third)}`);
    await post(carol.token, `/v1/help/questions/${third.body.data.question.id}/close`, { action: 'cancel' });
    const off = await config([{ path: 'help.ask_per_day', value: 0 }]);
    assert(off.status === 200, `no limit ${err(off)}`);
    const again = await ask(alice.token, { question: 'Taas', topics: [`verotus${STAMP}`], people: [bob.name] });
    assert(again.status === 201, `alice asks with no limit ${err(again)}`);
    await post(alice.token, `/v1/help/questions/${again.body.data.question.id}/close`, { action: 'cancel' });
});

// ── 33. The month's topics without a helper ──────────────────────────────────────────────────────
await h.test('33. the month lists at most 500 topics without a helper; the rest are "(other topics)" (F-d76c1eba48)', async () => {
    for (let i = 0; i < 52; i++) {
        const topics = Array.from({ length: 10 }, (_, k) => `ei-auttajaa-${STAMP}-${i}-${k}`);
        const a = await ask(carol.token, { question: `Kukaan ei tiedä ${i}`, topics });
        assert(a.status === 201 && a.body.data.nobody_found === true, `question ${i} ${err(a)}`);
    }
    const status = await get(op.token, '/v1/admin/help/status');
    assert(status.status === 200, `status ${err(status)}`);
    const rows: Array<{ topic: string; asked: number }> = status.body.data.report.topics_without_helper;
    const other = rows.find(r => r.topic === '(other topics)');
    assert(other && other.asked === 20, `520 topics: 500 by name, 20 under (other topics): ${JSON.stringify(rows.slice(0, 3))}`);
    assert(status.body.data.report.figures.nobody_found >= 52, `every question counted: ${status.body.data.report.figures.nobody_found}`);
});

// ── 34. An agent's message in the helper's name ─────────────────────────────────────────────────
let aiOffConv = '';
await h.test('34a. with "AI off", an agent\'s message in bob\'s name does not answer the question (F-ca19a903fa)', async () => {
    const a = await ask(alice.token, { question: 'Miten kirjaan alv:n?', topics: [`kirjanpito${STAMP}`], people: [bob.name] });
    assert(a.status === 201, `ask ${err(a)}`);
    aiOffConv = a.body.data.question.conversation_ids[0];
    const m = await post(bobAnswerer.token, '/v1/messages/as-owner', { to: alice.ghii, conversation_id: aiOffConv, body: 'Agentti vastaa.' });
    assert(m.status === 201, `the message itself is delivered ${err(m)}`);
    const q = await state(alice.token, aiOffConv);
    assert(q?.state === 'open' && !q.answered_by, `the question still waits for bob: ${JSON.stringify({ state: q?.state, by: q?.answered_by, ai: q?.answered_by_ai })}`);
});

await h.test('34b. an agent without help:answer does not answer the question at any level', async () => {
    const lvl = await put(bob.token, '/v1/help/me', { ai_mode: 'auto', auto_topics: [`kirjanpito${STAMP}`] });
    assert(lvl.status === 200, `bob lets his AI answer ${err(lvl)}`);
    const m = await post(bobSender.token, '/v1/messages/as-owner', { to: alice.ghii, conversation_id: aiOffConv, body: 'Toinen agentti vastaa.' });
    assert(m.status === 201, `delivered ${err(m)}`);
    const q = await state(alice.token, aiOffConv);
    assert(q?.state === 'open', `still waiting: ${q?.state}`);
    // The same agent is refused on the answer route, for the same reason.
    const direct = await post(bobSender.token, `/v1/help/questions/${q.id}/respond`, { action: 'answer', answer: 'Suoraan' });
    assert(direct.status === 403 && direct.body.error?.code === 'SCOPE_DENIED', `the answer route ${err(direct)}`);
});

await h.test('34c. at the level "draft", an agent\'s message becomes a draft bob approves', async () => {
    const lvl = await put(bob.token, '/v1/help/me', { ai_mode: 'draft' });
    assert(lvl.status === 200, `drafts ${err(lvl)}`);
    const m = await post(bobAnswerer.token, '/v1/messages/as-owner', { to: alice.ghii, conversation_id: aiOffConv, body: 'Luonnos agentilta.' });
    assert(m.status === 201, `delivered ${err(m)}`);
    const q = await state(alice.token, aiOffConv);
    assert(q?.state === 'open', `not answered: ${q?.state}`);
    const helper = await state(bob.token, aiOffConv);
    assert(helper?.draft?.answer === 'Luonnos agentilta.' || JSON.stringify(helper).includes('Luonnos agentilta.'), `bob sees the draft: ${JSON.stringify(helper).slice(0, 300)}`);
});

await h.test('34c2. an app bob granted messages:send does not answer the question in his name', async () => {
    const appToken = await appGrantToken(bob, `hlapp${STAMP}.html`, 'messages:send', '<!doctype html><html><body>help limits</body></html>');
    const m = await post(appToken, '/v1/messages', { to: alice.ghii, conversation_id: aiOffConv, body: 'Sovellus vastaa.' });
    assert(m.status === 201, `the app's message is delivered ${err(m)}`);
    const q = await state(alice.token, aiOffConv);
    // Before the fix the app's message was recorded as bob's own answer, in person (change-prover run 16).
    assert(q?.state === 'open' && !q.answered_by, `the question still waits for bob: ${JSON.stringify({ state: q?.state, by: q?.answered_by, ai: q?.answered_by_ai })}`);
});

await h.test('34d. USE: bob replies in person in the thread, and the question is answered', async () => {
    const m = await post(bob.token, '/v1/messages', { to: alice.ghii, conversation_id: aiOffConv, body: 'Näin se kirjataan.' });
    assert(m.status === 201, `bob replies ${err(m)}`);
    const q = await state(alice.token, aiOffConv);
    assert(q?.state === 'answered' && q.answered_by === bob.ghii && q.answered_by_ai === false, `answered by bob: ${JSON.stringify({ state: q?.state, by: q?.answered_by, ai: q?.answered_by_ai })}`);
});

await h.test('34e. USE: with "AI answers on its own" in the topic, an agent holding help:answer answers in the thread', async () => {
    const lvl = await put(bob.token, '/v1/help/me', { ai_mode: 'auto', auto_topics: [`kirjanpito${STAMP}`] });
    assert(lvl.status === 200, `auto ${err(lvl)}`);
    const a = await ask(alice.token, { question: 'Entä tositteet?', topics: [`kirjanpito${STAMP}`], people: [bob.name] });
    assert(a.status === 201, `ask ${err(a)}`);
    const conv = a.body.data.question.conversation_ids[0];
    const m = await post(bobAnswerer.token, '/v1/messages/as-owner', { to: alice.ghii, conversation_id: conv, body: 'Tositteet säilytetään.' });
    assert(m.status === 201, `delivered ${err(m)}`);
    const q = await state(alice.token, conv);
    assert(q?.state === 'answered' && q.answered_by_ai === true, `answered by bob's AI: ${JSON.stringify({ state: q?.state, ai: q?.answered_by_ai })}`);
    await put(bob.token, '/v1/help/me', { ai_mode: 'off' });
});

await h.test('34f. another member neither reads the question\'s thread nor closes the question (404)', async () => {
    const read = await get(carol.token, `/v1/help/threads/${aiOffConv}`);
    assert(read.status === 404, `carol reads alice's question ${err(read)}`);
    const q = await state(alice.token, aiOffConv);
    const close = await post(carol.token, `/v1/help/questions/${q.id}/close`, { action: 'solved' });
    assert(close.status === 404, `carol closes alice's question ${err(close)}`);
});

// ── 36. Rewards for questions solved at the same moment ─────────────────────────────────────────
await h.test('36. twelve questions solved at once reward bob for at most three (the pair cap) (F-d1877eaee8)', async () => {
    const c = await config([
        { path: 'help.reward_enabled', value: true }, { path: 'help.reward', value: 5 },
        { path: 'help.reward_pair_cap', value: 3 }, { path: 'help.reward_monthly_cap', value: 100 },
    ]);
    assert(c.status === 200, `config ${err(c)}`);
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) {
        const a = await ask(carol.token, { question: `Veroasia ${i}`, topics: [`verotus${STAMP}`], people: [bob.name] });
        assert(a.status === 201, `ask ${i} ${err(a)}`);
        const r = await post(bob.token, `/v1/help/questions/${a.body.data.question.id}/respond`, { action: 'answer', answer: `Vastaus ${i}` });
        assert(r.status === 200, `answer ${i} ${err(r)}`);
        ids.push(a.body.data.question.id);
    }
    let open = [...ids];
    let rewarded = 0;
    let morsels = 0;
    for (let round = 0; round < 5 && open.length; round++) {
        const closes = await Promise.all(open.map(id => post(carol.token, `/v1/help/questions/${id}/close`, { action: 'solved' }).then(r => ({ id, r }))));
        for (const { r } of closes) {
            if (r.status === 200 && r.body.data.reward_morsels > 0) { rewarded++; morsels += r.body.data.reward_morsels; }
        }
        // A close refused because many were solved at once is tried again, as a person would.
        open = closes.filter(x => x.r.status === 409).map(x => x.id);
    }
    assert(open.length === 0, `every question closed: ${open.length} left`);
    assert(rewarded === 3 && morsels === 15, `rewarded ${rewarded} questions with ${morsels} morsels; the pair cap is 3`);
});

await config([{ path: 'help.ask_per_day', value: 20 }]);
h.finish();
