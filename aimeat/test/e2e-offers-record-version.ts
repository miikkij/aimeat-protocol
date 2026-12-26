/**
 * @file e2e-offers-record-version.ts
 * @description The offers document of an agent is written on the version its writer read.
 *   GET /v1/agents/:name/offers answers `record_version`; PUT takes an optional
 *   `expected_record_version` and answers 409 VERSION_CONFLICT when the stored record moved, so a
 *   second writer with the old version cannot overwrite the first writer's change. A PUT without the
 *   field replaces the list as before, another owner's PUT is refused and changes nothing, and the CLI
 *   dispatch handler of aimeat_offer_price_set, run as itself against the node, keeps a change stored
 *   between its read and its write, and both of two handlers run at once (F-2052f2dd7e; security
 *   review U7, decision 5).
 * @usage pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-offers-record-version
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (F-2052f2dd7e; security review U7, decision 5).
 */
import { assert, BASE, finish, json, test } from './helpers/harness.js';
import { makeAgent } from './helpers/mcp-session.js';
import { sameJson } from './helpers/same-json.js';
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const show = (v: unknown) => JSON.stringify(v).slice(0, 400);
const stamp = Date.now().toString(36);

async function setupOwner(label: string) {
    const name = `orv${label}${stamp}`;
    const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'ORV', password: 'OrvTest1234' }) });
    assert(reg.status === 201, `ghii ${reg.status} ${show(reg.body)}`);
    const tok = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: name, password: 'OrvTest1234' }) });
    assert(tok.status === 200, `login ${tok.status} ${show(tok.body)}`);
    return { name, token: tok.body.data.token as string };
}

/** One CLI dispatch handler, run with the given client (the CLI's own, or one that wraps it). */
function cli(name: string, client: unknown, input: Record<string, unknown>): Promise<any> {
    const tool = CONNECT_CLI_TOOLS.find(t => t.name === name);
    assert(!!tool, `${name} is in the CLI dispatch table`);
    return Promise.resolve(tool!.handler({ client, config: {} as never, agentPath: 'e2e' } as never, input as never));
}

const offer = (id: string, title: string) => ({
    id, title, ask: `Ask me to ${title.toLowerCase()}.`, example: `${title} for the spring catalogue.`,
    cost: 'cheap', latency: 'minutes', deliverable: { format: 'document', sample: 'untested' },
});

console.log('\n=== AIMEAT offers document: written on the version read ===\n');

let alice: Awaited<ReturnType<typeof setupOwner>>;
let bob: Awaited<ReturnType<typeof setupOwner>>;
let seller: { name: string; gaii: string; token: string };
let path = '';

const read = async (token: string) => {
    const r = await json(path, { headers: auth(token) });
    assert(r.status === 200, `read ${r.status} ${show(r.body)}`);
    return r.body.data as { record_version: number; version: number; offers: Array<Record<string, any>> };
};
const put = (token: string, body: unknown) => json(path, { method: 'PUT', headers: auth(token), body: JSON.stringify(body) });

await test('setup: alice with an agent that sells two offers, and bob', async () => {
    alice = await setupOwner('alice');
    bob = await setupOwner('bob');
    seller = await makeAgent(BASE, alice, ['commerce:sell', 'memory:read']);
    path = `/v1/agents/${encodeURIComponent(seller.name)}/offers`;
    const first = await put(alice.token, { offers: [offer('logo', 'Draw a logo'), offer('poster', 'Make a poster')] });
    assert(first.status === 200 && first.body.data?.count === 2, `publish ${first.status} ${show(first.body)}`);
});

await test('GET answers record_version, the version of the stored record', async () => {
    const doc = await read(alice.token);
    assert(Number.isInteger(doc.record_version) && doc.record_version >= 1, `record_version: ${show(doc)}`);
    assert(doc.offers.length === 2, `offers: ${show(doc.offers)}`);
});

await test('a second writer with the old version gets 409, and the first writer\'s change is read back intact', async () => {
    const seenByOwner = await read(alice.token);
    const seenByAgent = await read(seller.token);
    assert(seenByOwner.record_version === seenByAgent.record_version, 'both writers read the same version');

    const ownerOffers = [{ ...offer('logo', 'Draw a logo'), title: 'Draw a logo in two colours' }, offer('poster', 'Make a poster')];
    const won = await put(alice.token, { offers: ownerOffers, expected_record_version: seenByOwner.record_version });
    assert(won.status === 200, `the first writer: ${won.status} ${show(won.body)}`);
    const afterFirst = await read(alice.token);

    const lost = await put(seller.token, {
        offers: [offer('logo', 'Draw a logo'), { ...offer('poster', 'Make a poster'), title: 'Make a big poster' }],
        expected_record_version: seenByAgent.record_version,
    });
    assert(lost.status === 409 && lost.body.error?.code === 'VERSION_CONFLICT', `the stale writer: ${lost.status} ${show(lost.body)}`);

    const back = await read(alice.token);
    assert(back.record_version === seenByOwner.record_version + 1, `record_version moved once: ${seenByOwner.record_version} → ${back.record_version}`);
    assert(sameJson(back, afterFirst), `the refused write changed the document: ${show(back)}`);
    assert(back.offers.find(o => o.id === 'logo')?.title === 'Draw a logo in two colours'
        && back.offers.find(o => o.id === 'poster')?.title === 'Make a poster', `the first writer's change: ${show(back.offers)}`);
});

await test('a PUT with the current version lands; a PUT without the field replaces the list as before', async () => {
    const now = await read(seller.token);
    const onVersion = await put(seller.token, { offers: now.offers.map(o => ({ ...o })), expected_record_version: now.record_version });
    assert(onVersion.status === 200, `on the current version: ${onVersion.status} ${show(onVersion.body)}`);

    const plain = await put(alice.token, { offers: [offer('logo', 'Draw a logo'), offer('poster', 'Make a poster'), offer('card', 'Print a card')] });
    assert(plain.status === 200 && plain.body.data?.count === 3, `without the field: ${plain.status} ${show(plain.body)}`);
    const back = await read(alice.token);
    assert(back.offers.map(o => o.id).join(',') === 'logo,poster,card', `the list was replaced: ${show(back.offers)}`);
    assert(back.record_version === now.record_version + 2, `two writes, two versions: ${now.record_version} → ${back.record_version}`);
});

await test('an expected_record_version that is not a whole number is refused and nothing changes', async () => {
    const before = await read(alice.token);
    const bad = await put(alice.token, { offers: [offer('logo', 'Gone')], expected_record_version: 'latest' });
    assert(bad.status === 400 && bad.body.error?.code === 'INVALID_INPUT', `bad version: ${bad.status} ${show(bad.body)}`);
    assert(sameJson(await read(alice.token), before), 'the refused write changed the document');
});

await test('another owner\'s PUT is refused, with or without a version, and a read shows nothing changed', async () => {
    const before = await read(alice.token);
    const foreign = `/v1/agents/${encodeURIComponent(seller.gaii)}/offers`;
    for (const body of [
        { offers: [offer('logo', 'Mine now')], expected_record_version: before.record_version },
        { offers: [offer('logo', 'Mine now')] },
    ]) {
        const r = await json(foreign, { method: 'PUT', headers: auth(bob.token), body: JSON.stringify(body) });
        assert(r.status === 403 && r.body.error?.code === 'ACCESS_DENIED', `bob's PUT: ${r.status} ${show(r.body)}`);
    }
    assert(sameJson(await read(alice.token), before), 'bob\'s refused PUT changed alice\'s offers');
});

await test('the CLI handler keeps a change stored between its read and its write (it retries after the 409)', async () => {
    const own = new AimeatClient(BASE, seller.token);
    let gets = 0;
    const statusesBetween: number[] = [];
    const between = {
        get: async (p: string) => {
            const r = await own.get(p);
            gets++;
            if (p === path && statusesBetween.length === 0) {
                // After the handler's first read, alice changes another offer on the Offers page.
                const now = await read(alice.token);
                const edited = now.offers.map(o => o.id === 'card' ? { ...o, title: 'Print a folded card' } : o);
                statusesBetween.push((await put(alice.token, { offers: edited, expected_record_version: now.record_version })).status);
            }
            return r;
        },
        post: (p: string, body?: unknown) => own.post(p, body),
        put: (p: string, body?: unknown) => own.put(p, body),
        patch: (p: string, body?: unknown) => own.patch(p, body),
        delete: (p: string) => own.delete(p),
    };
    const priced = await cli('aimeat_offer_price_set', between, { agent_name: seller.name, offer_id: 'logo', money_amount_micros: 25_000_000, money_currency: 'EUR' });
    assert(priced.ok === true, `price set: ${show(priced)}`);
    assert(show(statusesBetween) === '[200]', `the change between was stored: ${show(statusesBetween)}`);
    assert(gets === 2, `the handler read again after the 409: ${gets} read(s)`);

    const back = await read(alice.token);
    assert(back.offers.find(o => o.id === 'card')?.title === 'Print a folded card', `the change between was overwritten: ${show(back.offers)}`);
    assert(sameJson(back.offers.find(o => o.id === 'logo')?.priceMoney, { amount: 25_000_000, currency: 'EUR' }), `the handler's price: ${show(back.offers)}`);
});

await test('two CLI handlers run at once both keep their change', async () => {
    const [a, b] = await Promise.all([
        cli('aimeat_offer_price_set', new AimeatClient(BASE, seller.token), { agent_name: seller.name, offer_id: 'poster', toll_morsels: 7 }),
        cli('aimeat_offer_price_set', new AimeatClient(BASE, seller.token), { agent_name: seller.name, offer_id: 'card', visibility: 'public' }),
    ]);
    assert(a.ok === true && b.ok === true, `both handlers: ${show(a)} ${show(b)}`);
    const back = await read(alice.token);
    assert(back.offers.find(o => o.id === 'poster')?.tollMorsels === 7, `the first handler's pacing amount: ${show(back.offers)}`);
    assert(back.offers.find(o => o.id === 'card')?.visibility === 'public', `the second handler's visibility: ${show(back.offers)}`);
    assert(back.offers.find(o => o.id === 'card')?.title === 'Print a folded card'
        && sameJson(back.offers.find(o => o.id === 'logo')?.priceMoney, { amount: 25_000_000, currency: 'EUR' }), `the earlier changes: ${show(back.offers)}`);
});

finish();
