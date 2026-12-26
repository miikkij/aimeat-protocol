/**
 * @file test/e2e-refusals-ai-3.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The refusal of each template gallery and theme route that no suite refused yet. The
 *   gallery's moderation (review details, approve, reject, suspend) and every theme write (a theme,
 *   a style, component CSS, a restored version, the preview, who chooses) are the operator's, so an
 *   owner who is not the operator is refused with 403. A review or a discussion message needs
 *   social:write, so an agent without it is refused; a person's own theme choice is the account
 *   holder's in person, so their agent is refused. The six prompt templates answer any signed-in
 *   caller with the prompt filled in with that caller's own names: their refusal is the anonymous
 *   401. Each refusal stands beside the rightful caller's same call answering 2xx, and a read after
 *   a refused write shows the stored state as it was.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-refusals-ai-3
 * @version-history
 *   2026-12-26 — The listing's status is read as its publisher: one that waits for the review is closed to
 *     anybody else since security review portion 63, and a refused write is still followed by a read.
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   2026-12-16 — The theme's style is compared as values: PostgreSQL's JSONB stores the keys in its own
 *     order, so the same style differed as text and the suite was red on that backend (nightly 2026-12-16).
 *   2026-12-15 — Rule 2b: the person's own theme choice reads back.
 *   v1.0.0 — 2026-12-15 — Initial
 */
import { isDeepStrictEqual } from 'node:util';
import { BASE, assert, finish, json, test } from './helpers/harness.js';
import { registerOwner, setupOperator, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, type McpAgent } from './helpers/mcp-session.js';
import { sameJson } from './helpers/same-json.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'TestAdminPw123!';
const STAMP = Date.now().toString(36).slice(-6);
const auth = (t: string): Record<string, string> => ({ Authorization: `Bearer ${t}` });
const short = (v: unknown): string => String(JSON.stringify(v) ?? v).slice(0, 400);

let O: RegisteredOwner;          // the node's operator
let B: RegisteredOwner;          // an owner who is not the operator
let quiet: McpAgent;             // B's agent without social:write
let social: McpAgent;            // B's agent holding social:write

/** As B, the publisher: a listing that is not listed is open to its publisher and the operator only. */
const listingStatus = async (id: string): Promise<string> => (await json(`/v1/templates/${id}`, { headers: auth(B.token) })).body?.data?.listing?.status;
const themeOf = async (id: string): Promise<any> => (await json(`/v1/themes/${id}`)).body?.data;

/** B publishes a package and proposes it to the gallery: a listing waiting for the operator's review. */
async function proposeListing(suffix: string): Promise<string> {
    const pkg = await json('/v1/packages', {
        method: 'POST', headers: auth(B.token),
        body: JSON.stringify({
            name: `rai-pack-${STAMP}-${suffix}`, description: 'A package for the gallery refusals', category: 'test', visibility: 'public', status: 'published',
            components: [{ id: 'main', type: 'csm', label: 'Main', content: '{"fields":[]}', dependencies: [] }],
        }),
    });
    assert(pkg.status === 201, `package ${suffix}: ${pkg.status} ${short(pkg.body?.error)}`);
    const listing = await json('/v1/templates', {
        method: 'POST', headers: auth(B.token),
        body: JSON.stringify({ packageGroupId: pkg.body.data.packageGroupId, title: `Gallery ${suffix} ${STAMP}`, description: 'Proposed by an owner' }),
    });
    assert(listing.status === 201 && listing.body.data.listing.status === 'pending_review', `listing ${suffix}: ${listing.status} ${short(listing.body?.error ?? listing.body?.data)}`);
    return listing.body.data.listing.id as string;
}

console.log('\n=== Refusals on the template gallery and theme routes ===\n');

await test('setup: an operator, an owner who is not one, and two agents of the owner', async () => {
    O = await setupOperator(BASE, ADMIN_PW, `raiop${STAMP}`);
    B = await registerOwner(BASE, `raib${STAMP}`);
    quiet = await makeAgent(BASE, B, ['memory:read'], `raiquiet${STAMP}`);
    social = await makeAgent(BASE, B, ['social:write', 'memory:read'], `raisocial${STAMP}`);
    assert(!B.roles.includes('operator'), `B is not the operator: ${short(B.roles)}`);
});

await test('the prompt templates: an anonymous call is refused, every signed-in caller gets the prompt with their own names', async () => {
    const anon = [
        await json('/v1/templates/chat-session-human'),
        await json('/v1/templates/chat-session-quick'),
        await json('/v1/templates/email-mcp'),
        await json('/v1/templates/knowledge-packager-agent'),
        await json('/v1/templates/knowledge-packager-human'),
        await json('/v1/templates/knowledge-packager-mcp'),
    ];
    for (const [i, r] of anon.entries()) assert(r.status === 401, `template ${i} without a token: ${r.status} ${short(r.body?.error)}`);
    const own = [
        await json('/v1/templates/chat-session-human', { headers: auth(B.token) }),
        await json('/v1/templates/chat-session-quick', { headers: auth(B.token) }),
        await json('/v1/templates/email-mcp', { headers: auth(B.token) }),
        await json('/v1/templates/knowledge-packager-agent', { headers: auth(B.token) }),
        await json('/v1/templates/knowledge-packager-human', { headers: auth(B.token) }),
        await json('/v1/templates/knowledge-packager-mcp', { headers: auth(B.token) }),
    ];
    for (const [i, r] of own.entries()) {
        assert(r.status === 200 && typeof r.body.data.prompt === 'string', `template ${i} for the owner: ${r.status} ${short(r.body?.error)}`);
        assert(r.body.data.ghii === B.name, `template ${i} names the caller: ${short(r.body.data.ghii)}`);
    }
});

await test('the gallery moderation: an owner who is not the operator is refused review, approve, reject and suspend', async () => {
    const first = await proposeListing('a');
    const second = await proposeListing('b');

    const review = await json(`/v1/templates/${first}/review`, { headers: auth(B.token) });
    assert(review.status === 403 && review.body?.error?.code === 'ACCESS_DENIED', `review details: ${review.status} ${short(review.body?.error)}`);
    const approve = await json(`/v1/templates/${first}/approve`, { method: 'POST', headers: auth(B.token), body: '{}' });
    assert(approve.status === 403 && approve.body?.error?.code === 'ACCESS_DENIED', `approve: ${approve.status} ${short(approve.body?.error)}`);
    const reject = await json(`/v1/templates/${first}/reject`, { method: 'POST', headers: auth(B.token), body: JSON.stringify({ reason: 'mine' }) });
    assert(reject.status === 403 && reject.body?.error?.code === 'ACCESS_DENIED', `reject: ${reject.status} ${short(reject.body?.error)}`);
    assert(await listingStatus(first) === 'pending_review', 'the refused approve and reject left the listing waiting');

    const ownReview = await json(`/v1/templates/${first}/review`, { headers: auth(O.token) });
    assert(ownReview.status === 200 && ownReview.body.data.listing.id === first, `the operator reads it: ${ownReview.status} ${short(ownReview.body?.error)}`);
    const ownReject = await json(`/v1/templates/${first}/reject`, { method: 'POST', headers: auth(O.token), body: JSON.stringify({ reason: 'Needs a description' }) });
    assert(ownReject.status === 200 && ownReject.body.data.listing.status === 'rejected', `the operator rejects: ${ownReject.status} ${short(ownReject.body?.error)}`);
    const ownApprove = await json(`/v1/templates/${second}/approve`, { method: 'POST', headers: auth(O.token), body: '{}' });
    assert(ownApprove.status === 200 && ownApprove.body.data.listing.status === 'listed', `the operator approves: ${ownApprove.status} ${short(ownApprove.body?.error)}`);

    const suspend = await json(`/v1/templates/${second}/suspend`, { method: 'POST', headers: auth(B.token), body: JSON.stringify({ reason: 'mine' }) });
    assert(suspend.status === 403 && suspend.body?.error?.code === 'ACCESS_DENIED', `suspend: ${suspend.status} ${short(suspend.body?.error)}`);
    assert(await listingStatus(second) === 'listed', 'the refused suspend left the listing listed');
    const ownSuspend = await json(`/v1/templates/${second}/suspend`, { method: 'POST', headers: auth(O.token), body: JSON.stringify({ reason: 'Paused' }) });
    assert(ownSuspend.status === 200 && ownSuspend.body.data.listing.status === 'suspended', `the operator suspends: ${ownSuspend.status} ${short(ownSuspend.body?.error)}`);
});

await test('a review and a discussion message: an agent without social:write is refused, one holding it writes', async () => {
    const id = await proposeListing('c');
    const reviewsBefore = (await json(`/v1/templates/${id}/reviews`)).body.data.total;
    const discussionsBefore = (await json(`/v1/templates/${id}/discussions`)).body.data.total;
    const review = await json(`/v1/templates/${id}/review`, { method: 'POST', headers: auth(quiet.token), body: JSON.stringify({ rating: 5, comment: 'Great' }) });
    assert(review.status === 403 && review.body?.error?.code === 'SCOPE_DENIED', `review without social:write: ${review.status} ${short(review.body?.error)}`);
    const talk = await json(`/v1/templates/${id}/discussion`, { method: 'POST', headers: auth(quiet.token), body: JSON.stringify({ message: 'Hello' }) });
    assert(talk.status === 403 && talk.body?.error?.code === 'SCOPE_DENIED', `discussion without social:write: ${talk.status} ${short(talk.body?.error)}`);
    assert((await json(`/v1/templates/${id}/reviews`)).body.data.total === reviewsBefore, 'the refused review added none');
    assert((await json(`/v1/templates/${id}/discussions`)).body.data.total === discussionsBefore, 'the refused message added none');
    const ownReview = await json(`/v1/templates/${id}/review`, { method: 'POST', headers: auth(social.token), body: JSON.stringify({ rating: 4, comment: 'Useful' }) });
    assert(ownReview.status === 201, `review with social:write: ${ownReview.status} ${short(ownReview.body?.error)}`);
    const ownTalk = await json(`/v1/templates/${id}/discussion`, { method: 'POST', headers: auth(social.token), body: JSON.stringify({ message: 'Thanks' }) });
    assert(ownTalk.status === 201, `discussion with social:write: ${ownTalk.status} ${short(ownTalk.body?.error)}`);
});

await test('a theme: an owner who is not the operator is refused making, changing, styling and restoring it; the operator does each', async () => {
    const countBefore = (await json('/v1/themes/all?summary=1')).body.data.themes.length;
    const make = await json('/v1/themes', { method: 'POST', headers: auth(B.token), body: JSON.stringify({ name: `Taken ${STAMP}`, basedOn: 'aimeat' }) });
    assert(make.status === 403 && make.body?.error?.code === 'ACCESS_DENIED', `make: ${make.status} ${short(make.body?.error)}`);
    assert((await json('/v1/themes/all?summary=1')).body.data.themes.length === countBefore, 'the refused make added no theme');
    const preview = await json('/v1/themes/preview', { method: 'POST', headers: auth(B.token), body: JSON.stringify({ theme: { css: 'body { color: var(--text); }' } }) });
    assert(preview.status === 403 && preview.body?.error?.code === 'ACCESS_DENIED', `preview: ${preview.status} ${short(preview.body?.error)}`);
    const ownPreview = await json('/v1/themes/preview', { method: 'POST', headers: auth(O.token), body: JSON.stringify({ theme: { css: 'body { color: var(--text); }' } }) });
    assert(ownPreview.status === 200, `the operator previews: ${ownPreview.status} ${short(ownPreview.body?.error)}`);

    const made = await json('/v1/themes', { method: 'POST', headers: auth(O.token), body: JSON.stringify({ name: `Refusals ${STAMP}`, basedOn: 'aimeat' }) });
    assert(made.status === 201, `the operator makes a theme: ${made.status} ${short(made.body?.error)}`);
    const id = made.body.data.theme.id as string;
    const style = made.body.data.theme.styles[0].id as string;

    const rename = await json(`/v1/themes/${id}`, { method: 'PUT', headers: auth(B.token), body: JSON.stringify({ name: `Taken ${STAMP}` }) });
    assert(rename.status === 403 && rename.body?.error?.code === 'ACCESS_DENIED', `rename: ${rename.status} ${short(rename.body?.error)}`);
    const addStyle = await json(`/v1/themes/${id}/styles`, { method: 'POST', headers: auth(B.token), body: JSON.stringify({ name: 'Taken', light: { '--accent': '#0b6e4f' } }) });
    assert(addStyle.status === 403 && addStyle.body?.error?.code === 'ACCESS_DENIED', `add a style: ${addStyle.status} ${short(addStyle.body?.error)}`);
    const putStyle = await json(`/v1/themes/${id}/styles/${style}`, { method: 'PUT', headers: auth(B.token), body: JSON.stringify({ light: { '--accent': '#000000' } }) });
    assert(putStyle.status === 403 && putStyle.body?.error?.code === 'ACCESS_DENIED', `change a style: ${putStyle.status} ${short(putStyle.body?.error)}`);
    const css = await json(`/v1/themes/${id}/components/slab`, { method: 'PUT', headers: auth(B.token), body: JSON.stringify({ css: '.poster-slab { display: none; }' }) });
    assert(css.status === 403 && css.body?.error?.code === 'ACCESS_DENIED', `component CSS: ${css.status} ${short(css.body?.error)}`);
    const restore = await json(`/v1/themes/${id}/versions/1/restore`, { method: 'POST', headers: auth(B.token), body: '{}' });
    assert(restore.status === 403 && restore.body?.error?.code === 'ACCESS_DENIED', `restore: ${restore.status} ${short(restore.body?.error)}`);

    const after = await themeOf(id);
    assert(after.theme.name === `Refusals ${STAMP}`, `the name is unchanged: ${after.theme.name}`);
    assert(after.theme.styles.length === made.body.data.theme.styles.length, 'no style was added');
    // Compared as values: the answer keeps the written key order, the stored copy PostgreSQL's (JSONB).
    assert(isDeepStrictEqual(after.theme.styles.find((s: any) => s.id === style), made.body.data.theme.styles[0]), 'the style is unchanged');
    assert(!after.theme.components?.slab, `no component CSS was saved: ${short(after.theme.components)}`);
    assert(after.versions.length === 0, `no version was made: ${short(after.versions)}`);

    // The positive controls; every save keeps the version before, so the restore has one to put back.
    const ownRename = await json(`/v1/themes/${id}`, { method: 'PUT', headers: auth(O.token), body: JSON.stringify({ name: `Refusals ${STAMP} renamed` }) });
    assert(ownRename.status === 200, `the operator renames: ${ownRename.status} ${short(ownRename.body?.error)}`);
    const ownAdd = await json(`/v1/themes/${id}/styles`, { method: 'POST', headers: auth(O.token), body: JSON.stringify({ name: `Refusals Day ${STAMP}`, light: { '--accent': '#0b6e4f' } }) });
    assert(ownAdd.status === 201, `the operator adds a style: ${ownAdd.status} ${short(ownAdd.body?.error)}`);
    const ownPut = await json(`/v1/themes/${id}/styles/${style}`, { method: 'PUT', headers: auth(O.token), body: JSON.stringify({ light: { '--accent': '#0b6e4f' } }) });
    assert(ownPut.status === 200, `the operator changes a style: ${ownPut.status} ${short(ownPut.body?.error)}`);
    const ownCss = await json(`/v1/themes/${id}/components/slab`, { method: 'PUT', headers: auth(O.token), body: JSON.stringify({ css: '.poster-slab { color: var(--text); }' }) });
    assert(ownCss.status === 200, `the operator sets component CSS: ${ownCss.status} ${short(ownCss.body?.error)}`);
    const ownRestore = await json(`/v1/themes/${id}/versions/1/restore`, { method: 'POST', headers: auth(O.token), body: '{}' });
    assert(ownRestore.status === 200, `the operator restores: ${ownRestore.status} ${short(ownRestore.body?.error)}`);
    await json(`/v1/themes/${id}`, { method: 'PUT', headers: auth(O.token), body: JSON.stringify({ retired: true }) });
});

await test('who chooses the theme: an owner who is not the operator is refused the policy; the operator saves it as it was', async () => {
    const before = (await json('/v1/themes/all?summary=1')).body.data.policy;
    const put = await json('/v1/themes/policy', { method: 'PUT', headers: auth(B.token), body: JSON.stringify({ personalChoice: !before.personalChoice }) });
    assert(put.status === 403 && put.body?.error?.code === 'ACCESS_DENIED', `policy: ${put.status} ${short(put.body?.error)}`);
    const after = (await json('/v1/themes/all?summary=1')).body.data.policy;
    assert(sameJson(after, before), `the refused change left the policy as it was: ${short(after)}`);
    const own = await json('/v1/themes/policy', {
        method: 'PUT', headers: auth(O.token), body: JSON.stringify({ personalChoice: before.personalChoice, offered: before.offered, default: before.default }),
    });
    assert(own.status === 200, `the operator saves the policy: ${own.status} ${short(own.body?.error)}`);
});

await test('a person\'s own theme choice: their agent is refused, the person in person sets it', async () => {
    const before = (await json('/v1/themes/choice', { headers: auth(B.token) })).body.data;
    const put = await json('/v1/themes/choice', { method: 'PUT', headers: auth(social.token), body: JSON.stringify({ theme: 'aimeat', style: 'paper' }) });
    assert(put.status === 403 && put.body?.error?.code === 'ACCESS_DENIED', `the agent's choice: ${put.status} ${short(put.body?.error)}`);
    const after = (await json('/v1/themes/choice', { headers: auth(B.token) })).body.data;
    assert(after.theme === before.theme && after.style === before.style, `the refused choice left it as it was: ${short(after)}`);
    const own = await json('/v1/themes/choice', { method: 'PUT', headers: auth(B.token), body: JSON.stringify({ theme: 'aimeat' }) });
    assert(own.status === 200, `the person chooses: ${own.status} ${short(own.body?.error)}`);
    const chosen = (await json('/v1/themes/choice', { headers: auth(B.token) })).body.data;
    assert(chosen.theme === 'aimeat', `the person's choice reads back: ${short(chosen)}`);
});

finish();
