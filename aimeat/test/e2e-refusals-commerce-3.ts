/**
 * @file test/e2e-refusals-commerce-3.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The refusals of the work routes that no suite refused yet (check:denial-coverage,
 *   route-refusal-exemptions.json): a work item's progress, a batch of work requests, and the steps of a
 *   dispute after it is opened. For each route, the second principal its own check is about is refused,
 *   the rightful party's same call answers 2xx in the same test, and a refused write leaves the work
 *   item, the dispute thread and the wallets as they were.
 *
 *   The callers, all agents of three different owners:
 *   - the other party of the work item: a step that belongs to the provider (progress, re-delivery,
 *     accepting fault, offering a partial refund) is 403 ACCESS_DENIED for the requester, and a step that
 *     belongs to the requester (accepting a re-delivery or a partial refund, rejecting it, withdrawing the
 *     dispute) is 403 ACCESS_DENIED for the provider;
 *   - a stranger who holds the work words but is no party: 403 ACCESS_DENIED on every step;
 *   - an agent that holds only memory:read: 403 SCOPE_DENIED (work:request or work:accept).
 *   Why: a dispute moves morsels between two parties, and each step is the act of one of them.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-refusals-commerce-3
 * @version-history
 *   2026-12-26 — A third person's move is answered as for a code that names nothing: 404, was 403 (consumer accounts phase 3).
 *   2026-12-25 — A refused offer and a refused withdrawal leave both wallets as they were.
 *   2026-12-15 — Rule 2b: the dispute is read after the requester's escalation.
 *   v1.0.0 — 2026-12-15 — Initial
 */
import { BASE, assert, finish, json, test, expectHiddenFromOther } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent } from './helpers/mcp-session.js';

const STAMP = Date.now().toString(36).slice(-6);
const ACTION = `refusal-action-${STAMP}`;

interface Who { token: string; gaii: string }

/** One request as `who`, with a JSON body when one is given. */
const call = (who: Who, method: string, path: string, body?: unknown) => json(path, {
    method,
    headers: { Authorization: `Bearer ${who.token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

const short = (v: unknown): string => String(JSON.stringify(v) ?? v).slice(0, 300);
const codeOf = (r: { body: any }): string => String(r.body?.error?.code ?? r.body?.code ?? '');

const none: Who = { token: '', gaii: '' };
let requester = none;   // asks for the work (owner alice)
let provider = none;    // does the work (owner bob)
let stranger = none;    // holds the work words, party to nothing (owner carol)
let noScope = none;     // alice's agent with memory:read only

const WORK_WORDS = ['work:request', 'work:accept', 'work:read', 'work:publish', 'wallet:read'];

/** A work item the provider accepted and delivered. */
async function deliveredWork(): Promise<string> {
    const sub = await call(requester, 'POST', '/v1/work', { action_id: ACTION, provider_gaii: provider.gaii, input: { text: 'a document' } });
    assert(sub.status === 201, `work submit: ${sub.status} ${short(sub.body)}`);
    const tc = sub.body.data.tracking_code as string;
    const acc = await call(provider, 'POST', `/v1/work/${tc}/accept`, {});
    assert(acc.status === 200, `work accept: ${acc.status} ${short(acc.body)}`);
    const del = await call(provider, 'POST', `/v1/work/${tc}/deliver`, { output: { result: 'first output' } });
    assert(del.status === 200, `work deliver: ${del.status} ${short(del.body)}`);
    return tc;
}

/** A delivered work item the requester disputes. */
async function disputedWork(): Promise<string> {
    const tc = await deliveredWork();
    const open = await call(requester, 'POST', `/v1/work/${tc}/dispute`, { reason: 'the output is incomplete' });
    assert(open.status === 201, `dispute open: ${open.status} ${short(open.body)}`);
    return tc;
}

/** The dispute as the requester reads it: its status and the length of its thread. */
async function thread(tc: string): Promise<{ status: string; events: number }> {
    const r = await call(requester, 'GET', `/v1/work/${tc}/dispute`);
    assert(r.status === 200, `dispute read: ${r.status} ${short(r.body)}`);
    return { status: r.body.data.status, events: (r.body.data.messages as unknown[]).length };
}

const balance = async (who: Who): Promise<number> => Number((await call(who, 'GET', '/v1/wallet')).body.data.balance);
/** The two parties' balances as one text, to compare before and after a refused call. */
const wallets = async (): Promise<string> => `${await balance(requester)}/${await balance(provider)}`;

console.log('\n=== AIMEAT refusals: work and disputes ===\n');

await test('Setup: a requester, a provider and a stranger of three owners, an agent with memory:read only, and the action', async () => {
    const alice = await registerOwner(BASE, `rc3alice${STAMP}`);
    const bob = await registerOwner(BASE, `rc3bob${STAMP}`);
    const carol = await registerOwner(BASE, `rc3carol${STAMP}`);
    const r = await makeAgent(BASE, alice, WORK_WORDS);
    requester = { token: r.token, gaii: r.gaii };
    const p = await makeAgent(BASE, bob, WORK_WORDS);
    provider = { token: p.token, gaii: p.gaii };
    const s = await makeAgent(BASE, carol, WORK_WORDS);
    stranger = { token: s.token, gaii: s.gaii };
    const n = await makeAgent(BASE, alice, ['memory:read']);
    noScope = { token: n.token, gaii: n.gaii };
    const action = await call(provider, 'POST', '/v1/actions', {
        id: ACTION, display_name: 'Refusal test action', description: 'An action for the refusal tests',
        input_schema: { type: 'object', properties: { text: { type: 'string' } } },
        output_schema: { type: 'object', properties: { result: { type: 'string' } } },
        pricing: { toll_morsels: 10 },
    });
    assert(action.status === 201, `action: ${action.status} ${short(action.body)}`);
});

await test('POST /v1/work/{tc}/progress: the requester and the stranger get 403, the agent without work:accept 403; the provider starts it', async () => {
    const sub = await call(requester, 'POST', '/v1/work', { action_id: ACTION, provider_gaii: provider.gaii, input: { text: 'a document' } });
    assert(sub.status === 201, `work submit: ${sub.status} ${short(sub.body)}`);
    const tc = sub.body.data.tracking_code as string;
    const acc = await call(provider, 'POST', `/v1/work/${tc}/accept`, {});
    assert(acc.status === 200, `work accept: ${acc.status}`);
    const byRequester = await call(requester, 'POST', `/v1/work/${tc}/progress`, {});
    assert(byRequester.status === 403 && byRequester.body?.error?.code === 'ACCESS_DENIED', `requester progress: ${byRequester.status} ${codeOf(byRequester)}`);
    const byStranger = await call(stranger, 'POST', `/v1/work/${tc}/progress`, {});
    expectHiddenFromOther(byStranger, 'another account');
    assert(byStranger.body?.error?.code === 'NOT_FOUND', `stranger progress: ${byStranger.status} ${codeOf(byStranger)}`);
    const byNoScope = await call(noScope, 'POST', `/v1/work/${tc}/progress`, {});
    assert(byNoScope.status === 403 && byNoScope.body?.error?.code === 'SCOPE_DENIED', `memory:read agent progress: ${byNoScope.status} ${codeOf(byNoScope)}`);
    const kept = await call(requester, 'GET', `/v1/work/${tc}`);
    assert(kept.body.data.status === 'accepted', `the refused calls moved the work: ${kept.body.data.status}`);
    const own = await call(provider, 'POST', `/v1/work/${tc}/progress`, {});
    assert(own.status === 200 && own.body.data.status === 'in_progress', `provider progress: ${own.status} ${short(own.body)}`);
});

await test('POST /v1/work/batch: the agent without work:request is refused and nothing is sent; the requester sends a batch', async () => {
    const batch = { requests: [{ action_id: ACTION, provider_gaii: provider.gaii, input: { text: 'batched' } }] };
    const sent = async () => ((await call(requester, 'GET', '/v1/work/sent')).body.data.items as unknown[]).length;
    const before = await sent();
    const byNoScope = await call(noScope, 'POST', '/v1/work/batch', batch);
    assert(byNoScope.status === 403 && byNoScope.body?.error?.code === 'SCOPE_DENIED', `memory:read agent batch: ${byNoScope.status} ${codeOf(byNoScope)}`);
    assert(await sent() === before, 'the refused batch sent work');
    const own = await call(requester, 'POST', '/v1/work/batch', batch);
    assert(own.status === 201 && typeof own.body.data.results?.[0]?.tracking_code === 'string', `requester batch: ${own.status} ${short(own.body)}`);
    assert(await sent() === before + 1, 'the batch must send one item');
});

await test('POST /v1/work/{tc}/offer-partial and /reject-partial: the other party and the stranger get 403, the thread and the wallets are unchanged; each party acts', async () => {
    const tc = await disputedWork();
    const before = await thread(tc);
    const money = await wallets();
    const offerByRequester = await call(requester, 'POST', `/v1/work/${tc}/offer-partial`, { refund_morsels: 3 });
    assert(offerByRequester.status === 403 && offerByRequester.body?.error?.code === 'ACCESS_DENIED', `requester offer: ${offerByRequester.status} ${codeOf(offerByRequester)}`);
    const offerByStranger = await call(stranger, 'POST', `/v1/work/${tc}/offer-partial`, { refund_morsels: 3 });
    expectHiddenFromOther(offerByStranger, 'another account');
    assert(offerByStranger.body?.error?.code === 'NOT_FOUND', `stranger offer: ${offerByStranger.status} ${codeOf(offerByStranger)}`);
    const offerByNoScope = await call(noScope, 'POST', `/v1/work/${tc}/offer-partial`, { refund_morsels: 3 });
    assert(offerByNoScope.status === 403 && offerByNoScope.body?.error?.code === 'SCOPE_DENIED', `memory:read agent offer: ${offerByNoScope.status} ${codeOf(offerByNoScope)}`);
    assert((await thread(tc)).events === before.events, 'a refused offer was written to the thread');
    assert(await wallets() === money, 'a refused offer moved morsels');
    const offer = await call(provider, 'POST', `/v1/work/${tc}/offer-partial`, { refund_morsels: 3 });
    assert(offer.status === 200, `provider offer: ${offer.status} ${short(offer.body)}`);

    const afterOffer = await thread(tc);
    const rejectByProvider = await call(provider, 'POST', `/v1/work/${tc}/reject-partial`, {});
    assert(rejectByProvider.status === 403 && rejectByProvider.body?.error?.code === 'ACCESS_DENIED', `provider reject: ${rejectByProvider.status} ${codeOf(rejectByProvider)}`);
    const rejectByStranger = await call(stranger, 'POST', `/v1/work/${tc}/reject-partial`, {});
    expectHiddenFromOther(rejectByStranger, 'another account');
    assert(rejectByStranger.body?.error?.code === 'NOT_FOUND', `stranger reject: ${rejectByStranger.status} ${codeOf(rejectByStranger)}`);
    assert((await thread(tc)).events === afterOffer.events, 'a refused rejection was written to the thread');
    const reject = await call(requester, 'POST', `/v1/work/${tc}/reject-partial`, {});
    assert(reject.status === 200 && reject.body.data.partial_rejected === true, `requester reject: ${reject.status} ${short(reject.body)}`);
});

await test('POST /v1/work/{tc}/redeliver and /accept-redelivery: the other party and the stranger get 403, nothing moves; each party acts', async () => {
    const tc = await disputedWork();
    const output = { result: 'second output' };
    const byRequester = await call(requester, 'POST', `/v1/work/${tc}/redeliver`, { output });
    assert(byRequester.status === 403 && byRequester.body?.error?.code === 'ACCESS_DENIED', `requester redeliver: ${byRequester.status} ${codeOf(byRequester)}`);
    const byStranger = await call(stranger, 'POST', `/v1/work/${tc}/redeliver`, { output });
    expectHiddenFromOther(byStranger, 'another account');
    assert(byStranger.body?.error?.code === 'NOT_FOUND', `stranger redeliver: ${byStranger.status} ${codeOf(byStranger)}`);
    const kept = await call(requester, 'GET', `/v1/work/${tc}`);
    assert(kept.body.data.output?.result === 'first output', `a refused re-delivery replaced the output: ${short(kept.body.data.output)}`);
    const redeliver = await call(provider, 'POST', `/v1/work/${tc}/redeliver`, { output });
    assert(redeliver.status === 200 && redeliver.body.data.redelivered === true, `provider redeliver: ${redeliver.status} ${short(redeliver.body)}`);

    const acceptByProvider = await call(provider, 'POST', `/v1/work/${tc}/accept-redelivery`, {});
    assert(acceptByProvider.status === 403 && acceptByProvider.body?.error?.code === 'ACCESS_DENIED', `provider accept-redelivery: ${acceptByProvider.status} ${codeOf(acceptByProvider)}`);
    const acceptByStranger = await call(stranger, 'POST', `/v1/work/${tc}/accept-redelivery`, {});
    expectHiddenFromOther(acceptByStranger, 'another account');
    assert(acceptByStranger.body?.error?.code === 'NOT_FOUND', `stranger accept-redelivery: ${acceptByStranger.status} ${codeOf(acceptByStranger)}`);
    assert((await thread(tc)).status !== 'resolved', 'a refused acceptance resolved the dispute');
    const accept = await call(requester, 'POST', `/v1/work/${tc}/accept-redelivery`, {});
    assert(accept.status === 200 && accept.body.data.status === 'resolved', `requester accept-redelivery: ${accept.status} ${short(accept.body)}`);
});

await test('POST /v1/work/{tc}/accept-fault: the requester and the stranger get 403, no morsels move; the provider accepts fault', async () => {
    const tc = await disputedWork();
    const before = await wallets();
    const byRequester = await call(requester, 'POST', `/v1/work/${tc}/accept-fault`, {});
    assert(byRequester.status === 403 && byRequester.body?.error?.code === 'ACCESS_DENIED', `requester accept-fault: ${byRequester.status} ${codeOf(byRequester)}`);
    const byStranger = await call(stranger, 'POST', `/v1/work/${tc}/accept-fault`, {});
    expectHiddenFromOther(byStranger, 'another account');
    assert(byStranger.body?.error?.code === 'NOT_FOUND', `stranger accept-fault: ${byStranger.status} ${codeOf(byStranger)}`);
    assert(await wallets() === before, 'a refused accept-fault moved morsels');
    assert((await thread(tc)).status !== 'resolved', 'a refused accept-fault resolved the dispute');
    const own = await call(provider, 'POST', `/v1/work/${tc}/accept-fault`, {});
    assert(own.status === 200 && own.body.data.status === 'resolved', `provider accept-fault: ${own.status} ${short(own.body)}`);
});

await test('POST /v1/work/{tc}/accept-partial: the provider and the stranger get 403, no morsels move; the requester accepts', async () => {
    const tc = await disputedWork();
    const offer = await call(provider, 'POST', `/v1/work/${tc}/offer-partial`, { refund_morsels: 3 });
    assert(offer.status === 200, `offer: ${offer.status} ${short(offer.body)}`);
    const before = await wallets();
    const byProvider = await call(provider, 'POST', `/v1/work/${tc}/accept-partial`, {});
    assert(byProvider.status === 403 && byProvider.body?.error?.code === 'ACCESS_DENIED', `provider accept-partial: ${byProvider.status} ${codeOf(byProvider)}`);
    const byStranger = await call(stranger, 'POST', `/v1/work/${tc}/accept-partial`, {});
    expectHiddenFromOther(byStranger, 'another account');
    assert(byStranger.body?.error?.code === 'NOT_FOUND', `stranger accept-partial: ${byStranger.status} ${codeOf(byStranger)}`);
    assert(await wallets() === before, 'a refused accept-partial moved morsels');
    const own = await call(requester, 'POST', `/v1/work/${tc}/accept-partial`, {});
    assert(own.status === 200 && own.body.data.refund_morsels === 3, `requester accept-partial: ${own.status} ${short(own.body)}`);
});

await test('POST /v1/work/{tc}/withdraw-dispute: the provider and the stranger get 403, the dispute stays; the requester withdraws it', async () => {
    const tc = await disputedWork();
    const money = await wallets();
    const byProvider = await call(provider, 'POST', `/v1/work/${tc}/withdraw-dispute`, {});
    assert(byProvider.status === 403 && byProvider.body?.error?.code === 'ACCESS_DENIED', `provider withdraw: ${byProvider.status} ${codeOf(byProvider)}`);
    const byStranger = await call(stranger, 'POST', `/v1/work/${tc}/withdraw-dispute`, {});
    expectHiddenFromOther(byStranger, 'another account');
    assert(byStranger.body?.error?.code === 'NOT_FOUND', `stranger withdraw: ${byStranger.status} ${codeOf(byStranger)}`);
    assert((await thread(tc)).status === 'open', 'a refused withdrawal changed the dispute');
    assert(await wallets() === money, 'a refused withdrawal moved morsels');
    const own = await call(requester, 'POST', `/v1/work/${tc}/withdraw-dispute`, {});
    assert(own.status === 200 && own.body.data.outcome === 'withdrawn', `requester withdraw: ${own.status} ${short(own.body)}`);
});

await test('POST /v1/work/{tc}/escalate: the stranger gets 403, the agent without the work words 403, the dispute stays; the requester escalates', async () => {
    const tc = await disputedWork();
    const byStranger = await call(stranger, 'POST', `/v1/work/${tc}/escalate`, {});
    expectHiddenFromOther(byStranger, 'another account');
    assert(byStranger.body?.error?.code === 'NOT_FOUND', `stranger escalate: ${byStranger.status} ${codeOf(byStranger)}`);
    const byNoScope = await call(noScope, 'POST', `/v1/work/${tc}/escalate`, {});
    assert(byNoScope.status === 403 && byNoScope.body?.error?.code === 'SCOPE_DENIED', `memory:read agent escalate: ${byNoScope.status} ${codeOf(byNoScope)}`);
    assert((await thread(tc)).status === 'open', 'a refused escalation changed the dispute');
    const own = await call(requester, 'POST', `/v1/work/${tc}/escalate`, {});
    assert(own.status === 200 && own.body.data.status === 'escalated', `requester escalate: ${own.status} ${short(own.body)}`);
    assert((await thread(tc)).status === 'escalated', 'the dispute read after the escalation is not escalated');
});

finish();
