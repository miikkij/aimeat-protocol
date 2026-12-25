/**
 * @file test/e2e-bundled-extensions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The four extensions the node ships in docs/extensions, installed through the operator's
 *   one-click route and RUN, action by action, the way a member of the node calls them. e2e-admin-doors
 *   proves they install; nothing ran their actions until this suite.
 *
 *   The marketplace half pins the pacing ruling (decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-
 *   arvoa): a morsel paces use and is never a price. The marketplace used to charge a listing fee and the
 *   whole purchase price in morsels through ctx.wallet.consume, a burn that credited nobody, so the seller
 *   was never paid. Now the node charges each paced action's `tollMorsels`, credits the extension's
 *   installer, and the listing's money price is data the extension never collects.
 * @structure
 *   - Setup: an operator (the installer), a seller and a buyer
 *   - marketplace-behaviors: listing, browse, purchase, deliver, rate; who pays what in morsels
 *   - matching-behaviors, membership-behaviors: install, the actions, and each named refusal
 *   - rest-connector: install and pull
 * @usage
 *   cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts \
 *     --test=e2e-bundled-extensions
 * @version-history
 *   v1.2.0 — 2026-12-25 — The refusals of the three *-behaviors extensions: exact status and `reason`,
 *     then a read that shows nothing changed. On the scripts before, each answered 500
 *     EXTENSION_ERROR; the two assertions here that held that 500 now hold 404 and 409.
 *   v1.1.0 — 2026-10-12 — matching-behaviors 1.1.0: a profile is private and another owner cannot
 *     read it; a round pairs only opted-in (`matchable`) profiles. On 1.0.1 both cases failed (the
 *     profile answered 200 to another owner).
 *   v1.0.0 — 2026-10-11 — Initial (docs audit phase 2). On the code before: the installer was credited
 *     nothing for a listing, and the purchase debited the buyer price + fee in morsels.
 */
import { registerOwner, ownerToken, OWNER_PASSWORD } from './helpers/owner-login.js';
import { assert, BASE, expectRefusal, finish, json, test } from './helpers/harness.js';
import { sameJson } from './helpers/same-json.js';

const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';
const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';

const stamp = Date.now();
const operatorName = `bundop${stamp}`;
const sellerName = `bundseller${stamp}`;
const buyerName = `bundbuyer${stamp}`;
const tokens: Record<string, string> = {};

function as(who: string, opts: RequestInit = {}): RequestInit {
    return { ...opts, headers: { ...((opts.headers ?? {}) as Record<string, string>), Authorization: `Bearer ${tokens[who]}` } };
}
async function balanceOf(who: string): Promise<number> {
    const { status, body } = await json('/v1/wallet', as(who));
    assert(status === 200, `wallet of ${who}: ${status} ${JSON.stringify(body.error)}`);
    return body.data.balance as number;
}
async function install(name: string) {
    const { status, body } = await json(`/v1/admin/extensions/available/${name}/install`, as(operatorName, { method: 'POST' }));
    assert(status === 201, `install ${name}: ${status} ${JSON.stringify(body.error ?? body)}`);
    assert(body.data.extension.status === 'active', `${name} is active after install`);
}
async function newInstance(ext: string, id: string, config: Record<string, unknown>) {
    const { status, body } = await json(`/v1/extensions/${ext}/instances`, as(operatorName, {
        method: 'POST', body: JSON.stringify({ id, config }),
    }));
    assert(status === 201, `instance ${ext}/${id}: ${status} ${JSON.stringify(body.error ?? body)}`);
}
async function call(who: string, path: string, input: Record<string, unknown> = {}) {
    return json(path, as(who, { method: 'POST', body: JSON.stringify(input) }));
}

/** A refusal the script named: the node's code, the exact status and the script's own code as `reason`. */
async function refused(who: string, path: string, input: Record<string, unknown>, status: number, reason: string) {
    const r = await call(who, path, input);
    const e = r.body.error;
    assert(r.status === status && e?.code === 'EXTENSION_REFUSED' && e.details?.reason === reason,
        `${path} ${JSON.stringify(input)}: expected ${status} EXTENSION_REFUSED ${reason}, got ${r.status} ${JSON.stringify(e ?? r.body)}`);
}
async function run(who: string, path: string, input: Record<string, unknown> = {}): Promise<any> {
    const { status, body } = await call(who, path, input);
    assert(status === 200, `${path} ${status}: ${JSON.stringify(body.error ?? body)}`);
    return body.data.result ?? body.data;
}
/** A public record in an extension's namespace, read over the memory API; null when there is none. */
async function publicRecord(ns: string, key: string): Promise<any> {
    const { status, body } = await json(`/v1/memory/${encodeURIComponent(`ext:${ns}`)}/${encodeURIComponent(key)}`);
    if (status === 404) return null;
    assert(status === 200, `read ${ns}/${key}: ${status} ${JSON.stringify(body.error)}`);
    return body.data.value;
}

console.log('\n=== AIMEAT bundled extensions E2E ===\n');
console.log('Setup');

await test('an operator, who installs the bundled extensions', async () => {
    const { status, body } = await json('/v1/admin/setup/register', {
        method: 'POST', headers: { 'X-Admin-Password': ADMIN_PW }, body: JSON.stringify({ name: operatorName, password: OWNER_PASSWORD }),
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    tokens[operatorName] = await ownerToken(BASE, operatorName);
});

for (const name of [sellerName, buyerName]) {
    await test(`a member of the node: ${name.replace(String(stamp), '')}`, async () => {
        tokens[name] = (await registerOwner(BASE, name)).token;
    });
}

console.log('\nmarketplace-behaviors');
const MKT = '/v1/ext/marketplace-behaviors/flea';
let listingId = '';
let purchaseId = '';

await test('installs, and the operator opens an instance', async () => {
    await install('marketplace-behaviors');
    await newInstance('marketplace-behaviors', 'flea', { visibility: 'public', categories: ['books', 'general'] });
});

await test('carries no morsel fee in its configuration', async () => {
    // GET /v1/extensions/{name} does not list an action's pacing amount, so the charge itself is
    // asserted below, on the balances.
    const { body } = await json('/v1/extensions/marketplace-behaviors', as(operatorName));
    const ext = body.data.extension;
    assert(!JSON.stringify(ext.config ?? {}).includes('morsel'), `no morsel fee in the config: ${JSON.stringify(ext.config)}`);
});

await test('a listing costs the seller its pacing (2), and the node credits the installer', async () => {
    const sellerBefore = await balanceOf(sellerName);
    const installerBefore = await balanceOf(operatorName);
    const { status, body } = await call(sellerName, `${MKT}/create-listing`, {
        title: 'Old atlas', description: 'A 1970s school atlas', price: 12.5, currency: 'EUR', category: 'books',
    });
    assert(status === 200, `create-listing ${status}: ${JSON.stringify(body.error ?? body)}`);
    listingId = body.data.result?.listingId ?? body.data.listingId;
    assert(typeof listingId === 'string' && listingId.length > 0, `listingId: ${JSON.stringify(body.data)}`);
    const sellerAfter = await balanceOf(sellerName);
    const installerAfter = await balanceOf(operatorName);
    const tx = await json('/v1/wallet/transactions?limit=5', as(sellerName));
    const rows = JSON.stringify((tx.body.data?.transactions ?? []).slice(0, 4).map((t: any) => [t.type, t.amount, t.counterparty_gaii ?? t.counterpartyGaii]));
    assert(sellerAfter === sellerBefore - 2, `the seller paid the pacing amount, 2 morsels: ${sellerBefore} → ${sellerAfter} ${rows}`);
    // The burn rate's share burns (the test node runs a non-zero rate) and the rest reaches the
    // installer; an extension call carries no operator share.
    const burned = (tx.body.data?.transactions ?? []).filter((t: any) => t.type === 'pacing_burn').slice(0, 1)
        .reduce((n: number, t: any) => n - t.amount, 0);
    assert(installerAfter - installerBefore === 2 - burned && installerAfter > installerBefore,
        `the installer received the pacing less the burned share: ${installerBefore} → ${installerAfter}, burned ${burned} ${rows}`);
});

await test('browse shows the listing with its money price', async () => {
    const { status, body } = await call(buyerName, `${MKT}/browse`, { category: 'books' });
    assert(status === 200, `browse ${status}: ${JSON.stringify(body.error ?? body)}`);
    const result = body.data.result ?? body.data;
    const found = (result.listings as any[]).find(l => l.id === listingId);
    assert(!!found, `listing ${listingId} not in browse: ${JSON.stringify(result)}`);
    assert(found.price === 12.5 && found.currency === 'EUR', `money price on the listing: ${JSON.stringify(found)}`);
});

await test('a purchase takes the buyer\'s pacing (1) and never the price in morsels', async () => {
    const buyerBefore = await balanceOf(buyerName);
    const { status, body } = await call(buyerName, `${MKT}/purchase`, { listingId });
    assert(status === 200, `purchase ${status}: ${JSON.stringify(body.error ?? body)}`);
    const result = body.data.result ?? body.data;
    purchaseId = result.purchaseId;
    assert(result.status === 'agreed', `status agreed, got ${result.status}`);
    assert(result.price === 12.5 && result.currency === 'EUR', `the money price is stated: ${JSON.stringify(result)}`);
    assert(await balanceOf(buyerName) === buyerBefore - 1, 'the buyer paid only the pacing amount, 1 morsel');
});

await test('the seller confirms delivery and the buyer rates it', async () => {
    const d = await call(sellerName, `${MKT}/deliver`, { purchaseId });
    assert(d.status === 200, `deliver ${d.status}: ${JSON.stringify(d.body.error ?? d.body)}`);
    const r = await call(buyerName, `${MKT}/rate`, { purchaseId, score: 5, comment: 'As described' });
    assert(r.status === 200, `rate ${r.status}: ${JSON.stringify(r.body.error ?? r.body)}`);
});

await test('the listing is public, the purchase record (who bought what) is private to the extension', async () => {
    const ns = encodeURIComponent('ext:marketplace-behaviors.flea');
    const listing = await json(`/v1/memory/${ns}/${encodeURIComponent('listing.' + listingId)}`);
    assert(listing.status === 200, `the public listing read is the control for the path: ${listing.status}`);
    const { status } = await json(`/v1/memory/${ns}/${encodeURIComponent('purchase.' + purchaseId)}`);
    assert(status === 403 || status === 404, `a private purchase record must not be readable, got ${status}`);
});

// The refusals. Each names its code, so the caller reads a 4xx and a reason instead of the 500 of a
// fault, and each is followed by a read that shows nothing changed.
let secondListing = '';
const flea = 'marketplace-behaviors.flea';

await test('400 INVALID_INPUT: a listing with a wrong field is not stored and costs nothing', async () => {
    secondListing = (await run(sellerName, `${MKT}/create-listing`, { title: 'Lamp', description: 'A desk lamp', price: 20 })).listingId;
    const listings = (await run(buyerName, `${MKT}/browse`)).total;
    const balance = await balanceOf(sellerName);
    const good = { title: 'Chair', description: 'A chair', price: 5 };
    for (const wrong of [{ title: '' }, { description: '' }, { price: -1 }, { currency: 'euro' }, { category: 'cars' }]) {
        await refused(sellerName, `${MKT}/create-listing`, { ...good, ...wrong }, 400, 'INVALID_INPUT');
    }
    assert((await run(buyerName, `${MKT}/browse`)).total === listings, 'a refused listing is not in the marketplace');
    assert(await balanceOf(sellerName) === balance, 'a refused listing takes no pacing from the seller');
});

await test('400 INSTANCE_REQUIRED: the address names no marketplace', async () => {
    // Before: the script read the config of no instance, a TypeError and so a 500.
    const balance = await balanceOf(sellerName);
    for (const action of ['browse', 'create-listing', 'purchase']) {
        await refused(sellerName, `/v1/ext/marketplace-behaviors/${action}`,
            { title: 'Chair', description: 'A chair', price: 5, listingId: secondListing }, 400, 'INSTANCE_REQUIRED');
    }
    assert(await balanceOf(sellerName) === balance, 'the refused calls take no pacing');
    assert((await publicRecord(flea, `listing.${secondListing}`))?.status === 'active', 'the listing is still for sale');
});

await test('400 INVALID_INPUT: an action without its id, and an update to an unknown category', async () => {
    const before = await publicRecord(flea, `listing.${secondListing}`);
    for (const action of ['update-listing', 'delist', 'purchase', 'deliver', 'rate']) {
        await refused(sellerName, `${MKT}/${action}`, {}, 400, 'INVALID_INPUT');
    }
    await refused(sellerName, `${MKT}/update-listing`, { listingId: secondListing, title: 'New', category: 'cars' }, 400, 'INVALID_INPUT');
    const after = await publicRecord(flea, `listing.${secondListing}`);
    assert(before?.title === 'Lamp' && sameJson(after, before), `the listing is as it was: ${JSON.stringify(after)}`);
});

await test('403: another person\'s listing is not theirs to change, and a seller does not buy their own', async () => {
    const before = await publicRecord(flea, `listing.${secondListing}`);
    await refused(buyerName, `${MKT}/update-listing`, { listingId: secondListing, price: 1 }, 403, 'LISTING_NOT_YOURS');
    await refused(buyerName, `${MKT}/delist`, { listingId: secondListing }, 403, 'LISTING_NOT_YOURS');
    await refused(sellerName, `${MKT}/purchase`, { listingId: secondListing }, 403, 'OWN_LISTING_NOT_ALLOWED');
    const after = await publicRecord(flea, `listing.${secondListing}`);
    assert(before?.status === 'active' && sameJson(after, before), `the listing is as it was: ${JSON.stringify(after)}`);
});

await test('404: a listing or a purchase that does not exist', async () => {
    for (const action of ['update-listing', 'delist', 'purchase']) {
        await refused(buyerName, `${MKT}/${action}`, { listingId: 'nosuch' }, 404, 'LISTING_NOT_FOUND');
    }
    await refused(sellerName, `${MKT}/deliver`, { purchaseId: 'nosuch' }, 404, 'PURCHASE_NOT_FOUND');
    await refused(buyerName, `${MKT}/rate`, { purchaseId: 'nosuch', score: 5 }, 404, 'PURCHASE_NOT_FOUND');
    assert(await publicRecord(flea, 'listing.nosuch') === null, 'no listing was made by the refused calls');
    assert(await publicRecord(flea, 'rating.nosuch') === null, 'no rating was made by the refused call');
});

await test('409 and 403 along a purchase: each refusal leaves the step to the one it belongs to', async () => {
    const { purchaseId: second } = await run(buyerName, `${MKT}/purchase`, { listingId: secondListing });
    const reserved = await publicRecord(flea, `listing.${secondListing}`);
    assert(reserved?.status === 'reserved', `the listing is reserved: ${JSON.stringify(reserved)}`);
    await refused(operatorName, `${MKT}/purchase`, { listingId: secondListing }, 409, 'STATE_CONFLICT');
    await refused(sellerName, `${MKT}/update-listing`, { listingId: secondListing, price: 99 }, 409, 'STATE_CONFLICT');
    const same = await publicRecord(flea, `listing.${secondListing}`);
    assert(sameJson(same, reserved), `the reserved listing is as it was: ${JSON.stringify(same)}`);

    await refused(buyerName, `${MKT}/deliver`, { purchaseId: second }, 403, 'PURCHASE_NOT_YOURS');
    // Rating an agreed purchase: still not delivered, so the refused delivery above changed nothing.
    await refused(buyerName, `${MKT}/rate`, { purchaseId: second, score: 5 }, 409, 'STATE_CONFLICT');
    await run(sellerName, `${MKT}/deliver`, { purchaseId: second });
    await refused(sellerName, `${MKT}/deliver`, { purchaseId: second }, 409, 'STATE_CONFLICT');
    await refused(sellerName, `${MKT}/rate`, { purchaseId: second, score: 1 }, 403, 'PURCHASE_NOT_YOURS');
    await refused(buyerName, `${MKT}/rate`, { purchaseId: second, score: 9 }, 400, 'INVALID_INPUT');
    assert(await publicRecord(flea, `rating.${second}`) === null, 'no refused rating was stored');
    await run(buyerName, `${MKT}/rate`, { purchaseId: second, score: 4 });
    await refused(buyerName, `${MKT}/rate`, { purchaseId: second, score: 1 }, 409, 'ALREADY_RATED');
    const rating = await publicRecord(flea, `rating.${second}`);
    assert(rating?.score === 4, `the first rating stands: ${JSON.stringify(rating)}`);
});

await test('403: a password marketplace and an invite marketplace refuse who may not enter', async () => {
    await newInstance('marketplace-behaviors', 'locked', { visibility: 'password', password: 'open-sesame' });
    await newInstance('marketplace-behaviors', 'invited', { visibility: 'invite', allowed_users: [] });
    const item = { title: 'Vase', description: 'A vase', price: 3 };
    for (const [id, reason] of [['locked', 'PASSWORD_DENIED'], ['invited', 'ACCESS_DENIED']]) {
        const base = `/v1/ext/marketplace-behaviors/${id}`;
        await refused(sellerName, `${base}/browse`, { _password: 'wrong' }, 403, reason);
        await refused(sellerName, `${base}/create-listing`, { ...item, _password: 'wrong' }, 403, reason);
        await refused(sellerName, `${base}/purchase`, { listingId: 'x' }, 403, reason);
        const seen = await run(operatorName, `${base}/browse`, { _password: 'open-sesame' });
        assert(seen.total === 0, `nothing was listed in ${id}: ${JSON.stringify(seen)}`);
    }
});

console.log('\nmatching-behaviors');
await test('installs; create-profile refuses without the matching consent and runs with it', async () => {
    await install('matching-behaviors');
    await newInstance('matching-behaviors', 'hobbies', {});
    const profile = { displayName: 'Seller', interests: ['chess', 'hiking'], city: 'Helsinki' };
    const refused = await call(sellerName, '/v1/ext/matching-behaviors/hobbies/create-profile', profile);
    expectRefusal(refused, 400, 'EXTENSION_REFUSED');
    assert(refused.body.error.details?.reason === 'CONSENT_REQUIRED', `without consent: ${JSON.stringify(refused.body.error)}`);
    const consent = await json('/v1/consent', as(sellerName, {
        method: 'POST', body: JSON.stringify({ data_pattern: 'matching.*', recipient: `node:${NODE_ID}`, purpose: 'matching' }),
    }));
    assert(consent.status === 201, `consent ${consent.status}: ${JSON.stringify(consent.body.error)}`);
    const { status, body } = await call(sellerName, '/v1/ext/matching-behaviors/hobbies/create-profile', profile);
    assert(status === 200, `create-profile ${status}: ${JSON.stringify(body.error ?? body)}`);
});

// A profile holds personal data (name, interests, city), so it is private to the extension, and
// a person is matched only after opting in with `matchable: true`. Until 1.0.1 every profile was
// a public key anybody could read, and every profile in a pool was matched.
const profileKey = (owner: string) =>
    `/v1/memory/${encodeURIComponent('ext:matching-behaviors.hobbies')}/${encodeURIComponent(`profile.${owner}@${NODE_ID}`)}`;

await test('a profile that was not opted in is not readable by another owner', async () => {
    const asOther = await json(profileKey(sellerName), as(buyerName));
    assert(asOther.status === 403 || asOther.status === 404, `another owner read the profile: ${asOther.status} ${JSON.stringify(asOther.body).slice(0, 200)}`);
    const anonymous = await json(profileKey(sellerName));
    assert(anonymous.status === 403 || anonymous.status === 404, `an anonymous caller read the profile: ${anonymous.status}`);
});

await test('a matching round pairs only opted-in profiles, and each sees only the other', async () => {
    for (const who of [buyerName, operatorName]) {
        const consent = await json('/v1/consent', as(who, {
            method: 'POST', body: JSON.stringify({ data_pattern: 'matching.*', recipient: `node:${NODE_ID}`, purpose: 'matching' }),
        }));
        assert(consent.status === 201, `consent ${consent.status}`);
    }
    const p = await call(buyerName, '/v1/ext/matching-behaviors/hobbies/create-profile', { displayName: 'Buyer', interests: ['chess'], city: 'Helsinki', matchable: true });
    assert(p.status === 200, `create-profile ${p.status}: ${JSON.stringify(p.body.error)}`);
    // The operator shares the interest but does not opt in: never a suggestion for anybody.
    const q = await call(operatorName, '/v1/ext/matching-behaviors/hobbies/create-profile', { displayName: 'Hidden', interests: ['chess', 'hiking'], city: 'Helsinki' });
    assert(q.status === 200, `create-profile ${q.status}: ${JSON.stringify(q.body.error)}`);
    // The seller opts in later, with update-profile.
    const u = await call(sellerName, '/v1/ext/matching-behaviors/hobbies/update-profile', { matchable: true });
    assert(u.status === 200, `update-profile ${u.status}: ${JSON.stringify(u.body.error)}`);
    const opted = await json(profileKey(sellerName), as(buyerName));
    assert(opted.status === 403 || opted.status === 404, `opting in to matching does not publish the profile: ${opted.status}`);

    const round = await call(operatorName, '/v1/ext/matching-behaviors/hobbies/run-matching', {});
    assert(round.status === 200, `run-matching ${round.status}: ${JSON.stringify(round.body.error ?? round.body)}`);
    const r = round.body.data.result ?? round.body.data;
    assert(r.profilesScanned === 2 && r.matchesCreated === 2, `round over the two opted-in profiles: ${JSON.stringify(r)}`);
    const s = await call(sellerName, '/v1/ext/matching-behaviors/hobbies/get-suggestions', {});
    assert(s.status === 200, `get-suggestions ${s.status}`);
    const list = (s.body.data.result ?? s.body.data).suggestions as any[];
    assert(list.length === 1 && list[0].profile?.displayName === 'Buyer', `seller's suggestions: ${JSON.stringify(list)}`);
    const h = await call(operatorName, '/v1/ext/matching-behaviors/hobbies/get-suggestions', {});
    const hidden = (h.body.data.result ?? h.body.data).suggestions as any[];
    assert(Array.isArray(hidden) && hidden.length === 0, `a profile that did not opt in gets no suggestions: ${JSON.stringify(hidden)}`);
    const suggestionKey = `/v1/memory/${encodeURIComponent('ext:matching-behaviors.hobbies')}/${encodeURIComponent(`suggestion.${sellerName}@${NODE_ID}.${buyerName}@${NODE_ID}`)}`;
    const sk = await json(suggestionKey, as(operatorName));
    assert(sk.status === 403 || sk.status === 404, `a suggestion is private to the extension: ${sk.status}`);
});

// The refusals of matching. No action of this extension has a wrong-state refusal, so there is no 409.
const POOL = '/v1/ext/matching-behaviors/hobbies';

await test('400 INVALID_INPUT: a wrong profile or answer changes neither the profile nor the suggestion', async () => {
    const before = await run(sellerName, `${POOL}/get-suggestions`);
    assert(before.suggestions.length === 1, `one suggestion to start from: ${JSON.stringify(before)}`);
    const good = { displayName: 'Changed', interests: ['go'], matchable: true };
    for (const wrong of [{ displayName: '' }, { interests: [] }, { matchable: 'yes' }]) {
        await refused(buyerName, `${POOL}/create-profile`, { ...good, ...wrong }, 400, 'INVALID_INPUT');
    }
    for (const wrong of [{ interests: [] }, { matchable: 'yes' }]) {
        await refused(buyerName, `${POOL}/update-profile`, { displayName: 'Changed', ...wrong }, 400, 'INVALID_INPUT');
    }
    const matchId = before.suggestions[0].matchId;
    await refused(sellerName, `${POOL}/respond`, { action: 'dismiss' }, 400, 'INVALID_INPUT');
    await refused(sellerName, `${POOL}/respond`, { matchId, action: 'maybe' }, 400, 'INVALID_INPUT');
    // The seller's suggestion shows the buyer's profile and its own status, so it reads both back.
    const after = await run(sellerName, `${POOL}/get-suggestions`);
    assert(sameJson(after, before), `profile and suggestion are as they were: ${JSON.stringify(after)}`);
});

await test('400 INSTANCE_REQUIRED: the address names no pool', async () => {
    await refused(buyerName, '/v1/ext/matching-behaviors/create-profile', { displayName: 'Buyer', interests: ['chess'], matchable: true }, 400, 'INSTANCE_REQUIRED');
    const round = await run(operatorName, '/v1/ext/matching-behaviors/run-matching');
    assert(round.profilesScanned === 0, `no profile was stored outside a pool: ${JSON.stringify(round)}`);
});

await test('403: a round is the operator\'s, and a closed pool takes no profile', async () => {
    await newInstance('matching-behaviors', 'locked', { visibility: 'password', password: 'open-sesame' });
    await newInstance('matching-behaviors', 'invited', { visibility: 'invite', allowed_users: [] });
    const profile = { displayName: 'Seller', interests: ['chess'], matchable: true };
    for (const [id, reason] of [['locked', 'PASSWORD_DENIED'], ['invited', 'ACCESS_DENIED']]) {
        const base = `/v1/ext/matching-behaviors/${id}`;
        await refused(sellerName, `${base}/create-profile`, { ...profile, _password: 'wrong' }, 403, reason);
        await refused(sellerName, `${base}/run-matching`, {}, 403, 'ROLE_DENIED');
        const round = await run(operatorName, `${base}/run-matching`);
        assert(round.profilesScanned === 0, `no profile was stored in ${id}: ${JSON.stringify(round)}`);
    }
});

await test('404: a suggestion nobody made, and an update before there is a profile', async () => {
    const before = await run(sellerName, `${POOL}/get-suggestions`);
    await refused(sellerName, `${POOL}/respond`, { matchId: 'nosuch', action: 'accept' }, 404, 'SUGGESTION_NOT_FOUND');
    const after = await run(sellerName, `${POOL}/get-suggestions`);
    assert(sameJson(after, before), `the suggestions are as they were: ${JSON.stringify(after)}`);
    const other = '/v1/ext/matching-behaviors/locked';
    await refused(sellerName, `${other}/update-profile`, { displayName: 'Seller', interests: ['chess'], matchable: true }, 404, 'PROFILE_NOT_FOUND');
    const round = await run(operatorName, `${other}/run-matching`);
    assert(round.profilesScanned === 0, `the refused update made no profile: ${JSON.stringify(round)}`);
});

console.log('\nmembership-behaviors');
await test('installs; create makes a group and join adds a member to it', async () => {
    await install('membership-behaviors');
    await refused(buyerName, '/v1/ext/membership-behaviors/join', { organismKey: `org.club${stamp}` }, 404, 'ORGANISM_NOT_FOUND');
    assert(await publicRecord('membership-behaviors', `org.club${stamp}`) === null, 'the refused join made no group');
    const created = await call(sellerName, '/v1/ext/membership-behaviors/create', { organismKey: `org.club${stamp}`, name: 'Club' });
    assert(created.status === 200, `create ${created.status}: ${JSON.stringify(created.body.error ?? created.body)}`);
    await refused(buyerName, '/v1/ext/membership-behaviors/create', { organismKey: `org.club${stamp}`, name: 'Taken over' }, 409, 'ALREADY_EXISTS');
    const kept = await publicRecord('membership-behaviors', `org.club${stamp}`);
    assert(kept?.name === 'Club' && kept.creator_ghii === `${sellerName}@${NODE_ID}`, `the group is still its creator's: ${JSON.stringify(kept)}`);
    const { status, body } = await call(buyerName, '/v1/ext/membership-behaviors/join', { organismKey: `org.club${stamp}` });
    assert(status === 200, `join ${status}: ${JSON.stringify(body.error ?? body)}`);
    const result = body.data.result ?? body.data;
    assert(result.status === 'joined', `joined: ${JSON.stringify(result)}`);
    const members = await json(`/v1/memory/${encodeURIComponent('ext:membership-behaviors')}/${encodeURIComponent(`org.club${stamp}.members`)}`);
    assert(members.status === 403 || members.status === 404, `the member list is private, got ${members.status}`);
});

// The refusals of membership. The member list is private to the extension, so what a refusal left is
// read through the next action: who may leave, join or invite says who is a member and with which role.
const GRP = '/v1/ext/membership-behaviors';
const club = `org.club${stamp}`;
const ghii = (who: string) => `${who}@${NODE_ID}`;

await test('400 INVALID_INPUT: no action runs without its group key', async () => {
    // Before: ctx.memory.get refused the missing key with an unnamed error, and so a 500.
    for (const action of ['join', 'invite', 'leave', 'promote', 'review-request']) {
        await refused(sellerName, `${GRP}/${action}`, {}, 400, 'INVALID_INPUT');
    }
    assert(await publicRecord('membership-behaviors', 'undefined') === null, 'no group was made under a missing key');
});

await test('400 INVALID_INPUT: a group with a wrong field is not made, and a wrong role changes nobody', async () => {
    const key = `org.wrong${stamp}`;
    for (const wrong of [{ join_policy: 'anyone' }, { max_members: 1 }]) {
        await refused(sellerName, `${GRP}/create`, { organismKey: key, ...wrong }, 400, 'INVALID_INPUT');
    }
    await refused(sellerName, `${GRP}/create`, { organismKey: 'Not A Key' }, 400, 'INVALID_INPUT');
    await refused(sellerName, `${GRP}/create`, { organismKey: `${key}.members` }, 400, 'INVALID_INPUT');
    for (const k of [key, `${key}.members`]) {
        assert(await publicRecord('membership-behaviors', k) === null, `no group was made under ${k}`);
    }
    // Twice: an invitation stored under no name would answer the second call 409 ALREADY_INVITED.
    for (let i = 0; i < 2; i++) await refused(sellerName, `${GRP}/invite`, { organismKey: club }, 400, 'INVALID_INPUT');
    await refused(sellerName, `${GRP}/promote`, { organismKey: club, role: 'admin' }, 400, 'INVALID_INPUT');
    await refused(sellerName, `${GRP}/review-request`, { organismKey: club, decision: 'approve' }, 400, 'INVALID_INPUT');
    await refused(sellerName, `${GRP}/promote`, { organismKey: club, memberGhii: ghii(buyerName), role: 'boss' }, 400, 'INVALID_INPUT');
    // The buyer is still a plain member.
    await refused(buyerName, `${GRP}/invite`, { organismKey: club, inviteeGhii: ghii(operatorName) }, 403, 'ROLE_DENIED');
});

await test('403 ROLE_DENIED: a member who is no admin invites, promotes and reviews nobody', async () => {
    await refused(buyerName, `${GRP}/promote`, { organismKey: club, memberGhii: ghii(buyerName), role: 'admin' }, 403, 'ROLE_DENIED');
    await refused(buyerName, `${GRP}/review-request`, { organismKey: club, requestId: 'x', decision: 'approve' }, 403, 'ROLE_DENIED');
    // The buyer did not become an admin by the refused promotion.
    await refused(buyerName, `${GRP}/invite`, { organismKey: club, inviteeGhii: ghii(operatorName) }, 403, 'ROLE_DENIED');
    assert((await publicRecord('membership-behaviors', club))?.creator_ghii === ghii(sellerName), 'the group is still its creator\'s');
});

await test('404: a member, a request or a group that does not exist', async () => {
    const none = `org.none${stamp}`;
    for (const action of ['invite', 'leave', 'promote', 'review-request']) {
        await refused(sellerName, `${GRP}/${action}`,
            { organismKey: none, inviteeGhii: ghii(buyerName), memberGhii: ghii(buyerName), requestId: 'nosuch' }, 404, 'ORGANISM_NOT_FOUND');
    }
    assert(await publicRecord('membership-behaviors', none) === null, 'the refused calls made no group');
    await refused(sellerName, `${GRP}/promote`, { organismKey: club, memberGhii: ghii(operatorName), role: 'admin' }, 404, 'MEMBER_NOT_FOUND');
    await refused(sellerName, `${GRP}/review-request`, { organismKey: club, requestId: 'nosuch', decision: 'approve' }, 404, 'JOIN_REQUEST_NOT_FOUND');
    // Neither call made the operator a member.
    await refused(operatorName, `${GRP}/leave`, { organismKey: club }, 404, 'MEMBER_NOT_FOUND');
});

await test('409: joining twice adds nobody twice, and the creator neither leaves nor is demoted', async () => {
    await refused(buyerName, `${GRP}/join`, { organismKey: club }, 409, 'ALREADY_MEMBER');
    await refused(sellerName, `${GRP}/invite`, { organismKey: club, inviteeGhii: ghii(buyerName) }, 409, 'ALREADY_MEMBER');
    await run(buyerName, `${GRP}/leave`, { organismKey: club });
    await refused(buyerName, `${GRP}/leave`, { organismKey: club }, 404, 'MEMBER_NOT_FOUND');
    await refused(sellerName, `${GRP}/leave`, { organismKey: club }, 409, 'CREATOR_CONFLICT');
    await refused(sellerName, `${GRP}/promote`, { organismKey: club, memberGhii: ghii(sellerName), role: 'member' }, 409, 'CREATOR_CONFLICT');
    await refused(sellerName, `${GRP}/join`, { organismKey: club }, 409, 'ALREADY_MEMBER');
    assert((await publicRecord('membership-behaviors', club))?.creator_ghii === ghii(sellerName), 'the group is still its creator\'s');
});

await test('invite only: 403 ACCESS_DENIED without an invitation, 409 for a second one, and the invited joins', async () => {
    const key = `org.invited${stamp}`;
    await run(sellerName, `${GRP}/create`, { organismKey: key, join_policy: 'invite_only', max_members: 2 });
    await refused(buyerName, `${GRP}/join`, { organismKey: key }, 403, 'ACCESS_DENIED');
    await refused(buyerName, `${GRP}/leave`, { organismKey: key }, 404, 'MEMBER_NOT_FOUND');
    for (const who of [buyerName, operatorName]) await run(sellerName, `${GRP}/invite`, { organismKey: key, inviteeGhii: ghii(who) });
    await refused(sellerName, `${GRP}/invite`, { organismKey: key, inviteeGhii: ghii(buyerName) }, 409, 'ALREADY_INVITED');
    assert((await run(buyerName, `${GRP}/join`, { organismKey: key })).status === 'joined', 'the invited person joins');
    // The group is full with two, so the second invited person stays out.
    await refused(operatorName, `${GRP}/join`, { organismKey: key }, 409, 'CAPACITY_CONFLICT');
    await refused(operatorName, `${GRP}/leave`, { organismKey: key }, 404, 'MEMBER_NOT_FOUND');
});

await test('approval required: 409 ALREADY_REQUESTED for a second request, 400 for a wrong decision, and the first request stands', async () => {
    const key = `org.asked${stamp}`;
    await run(sellerName, `${GRP}/create`, { organismKey: key, join_policy: 'approval_required' });
    const { requestId } = await run(buyerName, `${GRP}/join`, { organismKey: key });
    await refused(buyerName, `${GRP}/join`, { organismKey: key }, 409, 'ALREADY_REQUESTED');
    await refused(sellerName, `${GRP}/review-request`, { organismKey: key, requestId, decision: 'maybe' }, 400, 'INVALID_INPUT');
    await refused(buyerName, `${GRP}/leave`, { organismKey: key }, 404, 'MEMBER_NOT_FOUND');
    assert((await run(sellerName, `${GRP}/review-request`, { organismKey: key, requestId, decision: 'approve' })).status === 'approved', 'the first request is still pending');
    await refused(sellerName, `${GRP}/review-request`, { organismKey: key, requestId, decision: 'approve' }, 404, 'JOIN_REQUEST_NOT_FOUND');
    await run(buyerName, `${GRP}/leave`, { organismKey: key });
});

console.log('\nrest-connector');
await test('installs, and pull runs in an instance with its secret decrypted and never returned', async () => {
    await install('rest-connector');
    await newInstance('rest-connector', 'acme', { apiKey: 'sk-test-0042' });
    const { status, body } = await call(operatorName, '/v1/ext/rest-connector/acme/pull', {});
    assert(status === 200, `pull ${status}: ${JSON.stringify(body.error ?? body)}`);
    const result = body.data.result ?? body.data;
    assert(result.apiKeyType === 'string' && result.apiKeyLen === 12 && result.apiKeyTail === '42',
        `the secret arrived decrypted: ${JSON.stringify(result)}`);
    assert(!JSON.stringify(body).includes('sk-test-0042'), 'the secret itself is never in the answer');
});

finish();
