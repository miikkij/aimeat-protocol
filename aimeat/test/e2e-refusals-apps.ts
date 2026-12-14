/**
 * @file test/e2e-refusals-apps.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Refusal tests for the app routes that no suite refused before: the per-account and
 *   per-app build rights (app-dev-grants), the app grants' mail read-through and revoke, the owner's
 *   template proposals, an app's design spec, draft, roster audit and invitations, roadmap, cost,
 *   audit log and archive, its bundled agent's status and undeploy, and its stored layout.
 *
 *   WHY. Each of these routes is authenticated, and check:denial-coverage listed each as a route no
 *   registered suite asserts a refusal from (aimeat/security/route-refusal-exemptions.json). Every
 *   test here holds three things for its route (testing-requirements.md, Rule 2b): the second
 *   principal the route's own check is about is refused with the route's exact status and code (another
 *   owner, or an agent of the owner without the scope or the account-security word), the rightful
 *   caller's same call answers 2xx in the same test, and a refused write leaves the stored state as it
 *   was. Where a route hides another owner's record with 404 by design, that answer is held with
 *   expectHiddenFromOther and the 403 comes from the agent without the scope.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-refusals-apps
 * @version-history
 *   v1.0.0 — 2026-12-15 — Initial
 */
import { createHash, randomBytes } from 'node:crypto';
import { BASE, assert, expectHiddenFromOther, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner, setupOperator, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, type McpAgent } from './helpers/mcp-session.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';
const STAMP = Date.now().toString(36).slice(-6);
const REDIRECT = 'http://localhost:9911/callback';
const APP = `refapps${STAMP}.html`;
const CREW_APP = `refcrew${STAMP}.html`;
const CREW_AGENT = 'demo-helper';

const bearer = (t: string): Record<string, string> => ({ Authorization: `Bearer ${t}` });
const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64');
const short = (v: unknown): string => JSON.stringify(v ?? null).slice(0, 300);

let alice: RegisteredOwner;   // owns the apps
let bob: RegisteredOwner;     // another owner on the same node
let carol: RegisteredOwner;   // publishes the app alice grants
let narrow: McpAgent;         // alice's agent holding none of the words these routes ask
let grantId = '';

const GOOD_LAYOUT = {
    v: 1,
    blocks: [
        { id: 'top', component: 'hero', props: { title: 'Errands', sub: 'Kept moving' } },
        { id: 'items', component: 'list', props: { source: 'errands.item.', emptyTitle: 'No errands yet' } },
    ],
};

/** A crew definition an app declares in its aimeat-crews block. */
const crewDef = {
    agent_name: CREW_AGENT,
    readme_md: 'A demo crew that answers questions.',
    llm_profile: 'content',
    scopes: ['memory:read'],
    agents: [{ role: 'Helper', goal: 'Answer one question', backstory: 'A helper.', tools: ['memory'], allow_delegation: false }],
    tasks: [{ id: 't1', description: 'Answer: {{ctx.prompt}}', expected_output: 'One answer', agent: 'Helper' }],
    process: 'sequential',
};

/** Publish an app of `owner` with `html` as its page. */
async function publishApp(owner: RegisteredOwner, filename: string, html: string): Promise<void> {
    const r = await json('/v1/apps', {
        method: 'POST', headers: bearer(owner.token),
        body: JSON.stringify({ filename, name: filename, description: 'refusal fixture', category: 'utility', content: b64(html) }),
    });
    assert(r.status === 201, `publish ${filename}: ${r.status} ${short(r.body?.error)}`);
}

/** The visible grant flow: `owner` approves `app` for `scopes`; the grant id comes back. */
async function grantApp(owner: RegisteredOwner, app: string, scopes: string[]): Promise<string> {
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const q = new URLSearchParams({ app, response_type: 'code', scope: scopes.join(' '), redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256' });
    const loc = (await fetch(`${BASE}/v1/app-grants/authorize?${q}`, { redirect: 'manual' })).headers.get('location') ?? '';
    const rid = decodeURIComponent(/req=([^&]+)/.exec(loc)?.[1] ?? '');
    assert(rid.startsWith('agreq-'), `authorize ${app}: no request id in ${loc}`);
    const con = await json('/v1/app-grants/authorize-consent', { method: 'POST', headers: bearer(owner.token), body: JSON.stringify({ request_id: rid }) });
    assert(con.status === 200, `consent ${app}: ${con.status} ${short(con.body?.error)}`);
    const code = new URL(con.body.data.redirect_url).searchParams.get('code') ?? '';
    const tok = await json('/v1/app-grants/token', { method: 'POST', body: JSON.stringify({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT }) });
    assert(tok.status === 200, `token ${app}: ${tok.status} ${short(tok.body?.error)}`);
    return tok.body.data.grant_id as string;
}

/** The scopes alice's grant holds now, read from her own list. */
async function grantScopes(id: string): Promise<string[] | null> {
    const r = await json('/v1/app-grants', { headers: bearer(alice.token) });
    const g = (r.body?.data?.grants ?? []).find((x: { grant_id: string }) => x.grant_id === id);
    return g ? (g.scopes as string[]) : null;
}

console.log('\n=== Refusals: app routes ===\n');

await test('setup: an operator, three owners, an agent without the app words, two apps and one grant', async () => {
    // The first account on a fresh node is its operator; the setup route takes that role, so the
    // owners below hold no operator override.
    await setupOperator(BASE, ADMIN_PW, `refop${STAMP}`);
    alice = await registerOwner(BASE, `alice${STAMP}`);
    bob = await registerOwner(BASE, `bob${STAMP}`);
    carol = await registerOwner(BASE, `carol${STAMP}`);
    for (const o of [alice, bob, carol]) assert(!o.roles.includes('operator'), `${o.name} must not be the operator`);
    narrow = await makeAgent(BASE, alice, ['social:read'], `narrow${STAMP}`);
    await publishApp(alice, APP, '<!doctype html><title>refapps</title><p>refapps');
    await publishApp(alice, CREW_APP, `<!DOCTYPE html><html><body>crew<script type="application/json" id="aimeat-crews">${JSON.stringify([crewDef])}</script></body></html>`);
    await publishApp(carol, `mailer${STAMP}.html`, '<!DOCTYPE html><html><head><meta name="aimeat-scopes" content="memory:read connections:use"><title>mailer</title></head><body>m</body></html>');
    grantId = await grantApp(alice, `${carol.name}/mailer${STAMP}.html`, ['memory:read', 'connections:use']);
});

// ── /v1/app-dev-grants ──────────────────────────────────────────────────────────────────────────

await test('app-dev-grants: an agent without app:write cannot list, one without account:security cannot grant or revoke', async () => {
    const list = await json('/v1/app-dev-grants', { headers: bearer(narrow.token) });
    assert(list.status === 403 && list.body?.error?.code === 'SCOPE_DENIED', `agent list: ${list.status} ${short(list.body?.error)}`);

    const put = await json(`/v1/app-dev-grants/${bob.name}`, { method: 'PUT', headers: bearer(narrow.token), body: JSON.stringify({ level: 'publisher' }) });
    assert(put.status === 403 && put.body?.error?.code === 'ACCESS_DENIED', `agent grant: ${put.status} ${short(put.body?.error)}`);
    const none = await json('/v1/app-dev-grants', { headers: bearer(alice.token) });
    assert(none.status === 200 && !(none.body.data.grants as any[]).some(g => g.grantee === bob.name || g.account === bob.name), `the refused grant wrote nothing: ${short(none.body.data)}`);

    // Positive control: alice in person grants, and the list shows it.
    const ok = await json(`/v1/app-dev-grants/${bob.name}`, { method: 'PUT', headers: bearer(alice.token), body: JSON.stringify({ level: 'publisher' }) });
    assert(ok.status === 200 && ok.body.data.granted === true, `owner grant: ${ok.status} ${short(ok.body?.error ?? ok.body?.data)}`);
    const before = (await json('/v1/app-dev-grants', { headers: bearer(alice.token) })).body.data.grants as any[];
    assert(before.length === 1, `one grant: ${short(before)}`);

    const del = await json(`/v1/app-dev-grants/${bob.name}`, { method: 'DELETE', headers: bearer(narrow.token) });
    assert(del.status === 403 && del.body?.error?.code === 'ACCESS_DENIED', `agent revoke: ${del.status} ${short(del.body?.error)}`);
    const after = (await json('/v1/app-dev-grants', { headers: bearer(alice.token) })).body.data.grants as any[];
    assert(after.length === 1, `the refused revoke left the grant: ${short(after)}`);

    const rev = await json(`/v1/app-dev-grants/${bob.name}`, { method: 'DELETE', headers: bearer(alice.token) });
    assert(rev.status === 200 && rev.body.data.revoked === true, `owner revoke: ${rev.status} ${short(rev.body?.data)}`);
});

// ── /v1/app-grants/:grantId ─────────────────────────────────────────────────────────────────────

await test('app-grants read-through: another owner finds no grant, an agent is refused, the owner in person adds and removes it', async () => {
    const theirs = await json(`/v1/app-grants/${encodeURIComponent(grantId)}/read-through`, { method: 'POST', headers: bearer(bob.token) });
    expectHiddenFromOther(theirs, 'another owner adds read-through');
    const add = await json(`/v1/app-grants/${encodeURIComponent(grantId)}/read-through`, { method: 'POST', headers: bearer(narrow.token) });
    assert(add.status === 403 && add.body?.error?.code === 'ACCESS_DENIED', `agent adds: ${add.status} ${short(add.body?.error)}`);
    assert(!(await grantScopes(grantId))!.includes('connections:read-through'), 'the refused add changed nothing');

    const ok = await json(`/v1/app-grants/${encodeURIComponent(grantId)}/read-through`, { method: 'POST', headers: bearer(alice.token) });
    assert(ok.status === 200 && ok.body.data.added === true, `owner adds: ${ok.status} ${short(ok.body?.error ?? ok.body?.data)}`);

    const theirsDel = await json(`/v1/app-grants/${encodeURIComponent(grantId)}/read-through`, { method: 'DELETE', headers: bearer(bob.token) });
    expectHiddenFromOther(theirsDel, 'another owner removes read-through');
    const del = await json(`/v1/app-grants/${encodeURIComponent(grantId)}/read-through`, { method: 'DELETE', headers: bearer(narrow.token) });
    assert(del.status === 403 && del.body?.error?.code === 'ACCESS_DENIED', `agent removes: ${del.status} ${short(del.body?.error)}`);
    assert((await grantScopes(grantId))!.includes('connections:read-through'), 'the refused remove changed nothing');

    const rm = await json(`/v1/app-grants/${encodeURIComponent(grantId)}/read-through`, { method: 'DELETE', headers: bearer(alice.token) });
    assert(rm.status === 200 && rm.body.data.removed === true, `owner removes: ${rm.status} ${short(rm.body?.error ?? rm.body?.data)}`);
});

await test('app-grants revoke: another owner finds no grant, an agent is refused, the owner revokes', async () => {
    const theirs = await json(`/v1/app-grants/${encodeURIComponent(grantId)}`, { method: 'DELETE', headers: bearer(bob.token) });
    expectHiddenFromOther(theirs, 'another owner revokes');
    const agent = await json(`/v1/app-grants/${encodeURIComponent(grantId)}`, { method: 'DELETE', headers: bearer(narrow.token) });
    assert(agent.status === 403 && agent.body?.error?.code === 'ACCESS_DENIED', `agent revokes: ${agent.status} ${short(agent.body?.error)}`);
    assert((await grantScopes(grantId)) !== null, 'the refused revoke left the grant listed');
    const ok = await json(`/v1/app-grants/${encodeURIComponent(grantId)}`, { method: 'DELETE', headers: bearer(alice.token) });
    assert(ok.status === 200 && ok.body.data.revoked === true, `owner revokes: ${ok.status} ${short(ok.body?.error ?? ok.body?.data)}`);
});

// ── /v1/appdev/templates ────────────────────────────────────────────────────────────────────────

await test('appdev templates: an agent without memory:read cannot list, one without memory:write cannot delete, another owner finds none', async () => {
    const made = await json('/v1/appdev/templates', {
        method: 'POST', headers: bearer(alice.token),
        body: JSON.stringify({
            id: `tpl${STAMP}`, title: 'Errand shell', description: 'a shell for errands',
            derived_from: { owner: alice.name, filename: APP }, tier: 'T1',
            reuse_notes: 'Keep the shell and change the list.', model: 'claude-opus-5.5',
        }),
    });
    assert(made.status === 200, `propose: ${made.status} ${short(made.body?.error)}`);

    const list = await json('/v1/appdev/templates', { headers: bearer(narrow.token) });
    assert(list.status === 403 && list.body?.error?.code === 'SCOPE_DENIED', `agent lists: ${list.status} ${short(list.body?.error)}`);
    const mine = await json('/v1/appdev/templates', { headers: bearer(alice.token) });
    assert(mine.status === 200 && (mine.body.data.templates as any[]).some(t => t.id === `tpl${STAMP}`), `owner lists: ${mine.status} ${short(mine.body?.data?.total)}`);

    const agentDel = await json(`/v1/appdev/templates/tpl${STAMP}`, { method: 'DELETE', headers: bearer(narrow.token) });
    assert(agentDel.status === 403 && agentDel.body?.error?.code === 'SCOPE_DENIED', `agent deletes: ${agentDel.status} ${short(agentDel.body?.error)}`);
    const theirs = await json(`/v1/appdev/templates/tpl${STAMP}`, { method: 'DELETE', headers: bearer(bob.token) });
    expectHiddenFromOther(theirs, 'another owner deletes the proposal');
    const still = await json('/v1/appdev/templates', { headers: bearer(alice.token) });
    assert((still.body.data.templates as any[]).some(t => t.id === `tpl${STAMP}`), 'the refused deletes left the proposal');

    const ok = await json(`/v1/appdev/templates/tpl${STAMP}`, { method: 'DELETE', headers: bearer(alice.token) });
    assert(ok.status === 200 && ok.body.data.deleted === true, `owner deletes: ${ok.status} ${short(ok.body?.error)}`);
});

// ── /v1/apps/:owner/:filename/design-spec ───────────────────────────────────────────────────────

await test('design-spec: another owner can neither write nor remove it; the owner can', async () => {
    const put = await json(`/v1/apps/${alice.name}/${APP}/design-spec`, { method: 'PUT', headers: bearer(bob.token), body: JSON.stringify({ markdown: '# Not mine\n' }) });
    assert(put.status === 403 && put.body?.error?.code === 'FORBIDDEN', `another owner writes: ${put.status} ${short(put.body?.error)}`);
    const agentPut = await json(`/v1/apps/${alice.name}/${APP}/design-spec`, { method: 'PUT', headers: bearer(narrow.token), body: JSON.stringify({ markdown: '# Agent\n' }) });
    assert(agentPut.status === 403 && agentPut.body?.error?.code === 'SCOPE_DENIED', `agent writes: ${agentPut.status} ${short(agentPut.body?.error)}`);
    const empty = await json(`/v1/apps/${alice.name}/${APP}/design-spec`, { headers: bearer(alice.token) });
    assert(empty.status === 200 && empty.body.data.design_spec === null, `nothing was written: ${short(empty.body?.data?.design_spec)}`);

    const ok = await json(`/v1/apps/${alice.name}/${APP}/design-spec`, { method: 'PUT', headers: bearer(alice.token), body: JSON.stringify({ markdown: '# Design spec\n\n## Purpose\nErrands kept moving.\n' }) });
    assert(ok.status === 201, `owner writes: ${ok.status} ${short(ok.body?.error)}`);

    const del = await json(`/v1/apps/${alice.name}/${APP}/design-spec`, { method: 'DELETE', headers: bearer(bob.token) });
    assert(del.status === 403 && del.body?.error?.code === 'FORBIDDEN', `another owner removes: ${del.status} ${short(del.body?.error)}`);
    const kept = await json(`/v1/apps/${alice.name}/${APP}/design-spec`, { headers: bearer(alice.token) });
    assert(String(kept.body.data.design_spec?.markdown ?? '').includes('Errands kept moving'), `the refused remove left it: ${short(kept.body?.data?.design_spec)}`);

    const rm = await json(`/v1/apps/${alice.name}/${APP}/design-spec`, { method: 'DELETE', headers: bearer(alice.token) });
    assert(rm.status === 200, `owner removes: ${rm.status} ${short(rm.body?.error)}`);
});

// ── /v1/apps/:owner/:filename/draft ─────────────────────────────────────────────────────────────

await test('draft: another owner cannot read its lines, replace in it or discard it; the owner can', async () => {
    const save = await json(`/v1/apps/${alice.name}/${APP}/draft`, { method: 'PUT', headers: bearer(alice.token), body: JSON.stringify({ content: b64('<!doctype html><title>draft</title><p>first line') }) });
    assert(save.status === 200, `owner saves a draft: ${save.status} ${short(save.body?.error)}`);

    const lines = await json(`/v1/apps/${alice.name}/${APP}/draft/lines?offset=1&limit=5`, { headers: bearer(bob.token) });
    assert(lines.status === 403 && lines.body?.error?.code === 'FORBIDDEN', `another owner reads lines: ${lines.status} ${short(lines.body?.error)}`);
    const ownLines = await json(`/v1/apps/${alice.name}/${APP}/draft/lines?offset=1&limit=5`, { headers: bearer(alice.token) });
    assert(ownLines.status === 200, `owner reads lines: ${ownLines.status} ${short(ownLines.body?.error)}`);

    const rep = await json(`/v1/apps/${alice.name}/${APP}/draft/replace`, { method: 'POST', headers: bearer(bob.token), body: JSON.stringify({ old_string: 'first line', new_string: 'taken over' }) });
    assert(rep.status === 403 && rep.body?.error?.code === 'FORBIDDEN', `another owner replaces: ${rep.status} ${short(rep.body?.error)}`);
    const agentRep = await json(`/v1/apps/${alice.name}/${APP}/draft/replace`, { method: 'POST', headers: bearer(narrow.token), body: JSON.stringify({ old_string: 'first line', new_string: 'taken over' }) });
    assert(agentRep.status === 403 && agentRep.body?.error?.code === 'SCOPE_DENIED', `agent replaces: ${agentRep.status} ${short(agentRep.body?.error)}`);
    const unchanged = await json(`/v1/apps/${alice.name}/${APP}/draft`, { headers: bearer(alice.token) });
    const text = Buffer.from(String(unchanged.body?.data?.content ?? ''), 'base64').toString('utf8');
    assert(text.includes('first line') && !text.includes('taken over'), `the refused replace changed nothing: ${text.slice(0, 120)}`);
    const ownRep = await json(`/v1/apps/${alice.name}/${APP}/draft/replace`, { method: 'POST', headers: bearer(alice.token), body: JSON.stringify({ old_string: 'first line', new_string: 'second line' }) });
    assert(ownRep.status === 200 && ownRep.body.data.replacements === 1, `owner replaces: ${ownRep.status} ${short(ownRep.body?.error ?? ownRep.body?.data)}`);

    const del = await json(`/v1/apps/${alice.name}/${APP}/draft`, { method: 'DELETE', headers: bearer(bob.token) });
    assert(del.status === 403 && del.body?.error?.code === 'FORBIDDEN', `another owner discards: ${del.status} ${short(del.body?.error)}`);
    const still = await json(`/v1/apps/${alice.name}/${APP}/draft`, { headers: bearer(alice.token) });
    assert(still.status === 200, `the refused discard left the draft: ${still.status}`);
    const ok = await json(`/v1/apps/${alice.name}/${APP}/draft`, { method: 'DELETE', headers: bearer(alice.token) });
    assert(ok.status === 200 && ok.body.data.discarded === true, `owner discards: ${ok.status} ${short(ok.body?.error)}`);
});

// ── /v1/apps/:owner/:filename/members ───────────────────────────────────────────────────────────

await test('members: another owner cannot read the roster audit or cancel an invitation; the owner can', async () => {
    const inv = await json(`/v1/apps/${alice.name}/${APP}/members`, { method: 'POST', headers: bearer(alice.token), body: JSON.stringify({ email: `invitee.${STAMP}@example.com`, role: 'member' }) });
    assert(inv.status === 201 && inv.body.data.invited === true, `owner invites: ${inv.status} ${short(inv.body?.error ?? inv.body?.data)}`);
    const inviteId = inv.body.data.invite.id as string;

    const audit = await json(`/v1/apps/${alice.name}/${APP}/members/audit`, { headers: bearer(bob.token) });
    assert(audit.status === 403 && audit.body?.error?.code === 'FORBIDDEN', `another owner reads the audit: ${audit.status} ${short(audit.body?.error)}`);
    const ownAudit = await json(`/v1/apps/${alice.name}/${APP}/members/audit`, { headers: bearer(alice.token) });
    assert(ownAudit.status === 200, `owner reads the audit: ${ownAudit.status} ${short(ownAudit.body?.error)}`);

    const cancel = await json(`/v1/apps/${alice.name}/${APP}/members/invites/${inviteId}`, { method: 'DELETE', headers: bearer(bob.token) });
    assert(cancel.status === 403 && cancel.body?.error?.code === 'FORBIDDEN', `another owner cancels: ${cancel.status} ${short(cancel.body?.error)}`);
    const roster = await json(`/v1/apps/${alice.name}/${APP}/members`, { headers: bearer(alice.token) });
    assert((roster.body.data.invites as any[]).some(i => i.id === inviteId), 'the refused cancel left the invitation');
    const ok = await json(`/v1/apps/${alice.name}/${APP}/members/invites/${inviteId}`, { method: 'DELETE', headers: bearer(alice.token) });
    assert(ok.status === 200 && ok.body.data.cancelled === true, `owner cancels: ${ok.status} ${short(ok.body?.error)}`);
});

// ── /v1/apps/:owner/:filename/roadmap ───────────────────────────────────────────────────────────

await test('roadmap: another owner cannot prune the owner\'s entry or change who sees the wishes; the owner can', async () => {
    const done = await json(`/v1/apps/${alice.name}/${APP}/roadmap`, { method: 'POST', headers: bearer(alice.token), body: JSON.stringify({ what: 'Errands sort by date now.', state: 'done' }) });
    assert(done.status === 201, `owner records: ${done.status} ${short(done.body?.error)}`);
    const entryId = done.body.data.entry.id as string;

    const prune = await json(`/v1/apps/${alice.name}/${APP}/roadmap/${entryId}`, { method: 'DELETE', headers: bearer(bob.token) });
    assert(prune.status === 403 && prune.body?.error?.code === 'FORBIDDEN', `another owner prunes: ${prune.status} ${short(prune.body?.error)}`);
    const road = await json(`/v1/apps/${alice.name}/${APP}/roadmap`, { headers: bearer(alice.token) });
    assert((road.body.data.roadmap?.entries as any[]).some(e => e.id === entryId), 'the refused prune left the entry');

    const vis = await json(`/v1/apps/${alice.name}/${APP}/roadmap`, { method: 'PATCH', headers: bearer(bob.token), body: JSON.stringify({ wanted_visibility: 'everyone' }) });
    assert(vis.status === 403 && vis.body?.error?.code === 'FORBIDDEN', `another owner opens the wishes: ${vis.status} ${short(vis.body?.error)}`);
    const before = (await json(`/v1/apps/${alice.name}/${APP}/roadmap`, { headers: bearer(alice.token) })).body.data.roadmap;
    assert(before.wantedVisibility !== 'everyone', `the refused change left the visibility: ${short(before.wantedVisibility)}`);
    const ownVis = await json(`/v1/apps/${alice.name}/${APP}/roadmap`, { method: 'PATCH', headers: bearer(alice.token), body: JSON.stringify({ wanted_visibility: 'everyone' }) });
    assert(ownVis.status === 200, `owner opens the wishes: ${ownVis.status} ${short(ownVis.body?.error)}`);

    const ok = await json(`/v1/apps/${alice.name}/${APP}/roadmap/${entryId}`, { method: 'DELETE', headers: bearer(alice.token) });
    assert(ok.status === 200 && ok.body.data.removed === true, `owner prunes: ${ok.status} ${short(ok.body?.error)}`);
});

// ── /v1/apps/cost, /v1/apps/me/:filename/audit, .../audit/archive ───────────────────────────────

await test('cost and audit: an agent without the scope is refused, another owner finds no log to archive', async () => {
    const cost = await json(`/v1/apps/cost?app_id=${alice.name}/${APP}`, { headers: bearer(narrow.token) });
    assert(cost.status === 403 && cost.body?.error?.code === 'SCOPE_DENIED', `agent reads the cost: ${cost.status} ${short(cost.body?.error)}`);
    const ownCost = await json(`/v1/apps/cost?app_id=${alice.name}/${APP}`, { headers: bearer(alice.token) });
    assert(ownCost.status === 200 && ownCost.body.data.total_contracts === 0, `owner reads the cost: ${ownCost.status} ${short(ownCost.body?.error ?? ownCost.body?.data)}`);

    const audit = await json(`/v1/apps/me/${APP}/audit`, { headers: bearer(narrow.token) });
    assert(audit.status === 403 && audit.body?.error?.code === 'SCOPE_DENIED', `agent reads the audit: ${audit.status} ${short(audit.body?.error)}`);
    const ownAudit = await json(`/v1/apps/me/${APP}/audit`, { headers: bearer(alice.token) });
    assert(ownAudit.status === 200 && ownAudit.body.data.filename === APP, `owner reads the audit: ${ownAudit.status} ${short(ownAudit.body?.error)}`);
    const total = ownAudit.body.data.total as number;

    const future = new Date(Date.now() + 86_400_000).toISOString();
    const theirs = await json(`/v1/apps/${alice.name}/${APP}/audit/archive`, { method: 'POST', headers: bearer(bob.token), body: JSON.stringify({ before: future }) });
    expectHiddenFromOther(theirs, 'another owner archives the log');
    const agent = await json(`/v1/apps/${alice.name}/${APP}/audit/archive`, { method: 'POST', headers: bearer(narrow.token), body: JSON.stringify({ before: future }) });
    assert(agent.status === 403 && agent.body?.error?.code === 'SCOPE_DENIED', `agent archives: ${agent.status} ${short(agent.body?.error)}`);
    const after = await json(`/v1/apps/me/${APP}/audit`, { headers: bearer(alice.token) });
    assert(after.body.data.total === total, `the refused archives moved nothing: ${total} → ${after.body.data.total}`);
    const ok = await json(`/v1/apps/${alice.name}/${APP}/audit/archive`, { method: 'POST', headers: bearer(alice.token), body: JSON.stringify({ before: future }) });
    assert(ok.status === 200, `owner archives: ${ok.status} ${short(ok.body?.error)}`);
});

// ── /v1/apps/:owner/:filename/agents/:agentName ─────────────────────────────────────────────────

await test('app agent: status and undeploy for another owner are refused, an agent without task:write cannot undeploy', async () => {
    const cross = await json(`/v1/apps/${alice.name}/${CREW_APP}/agents/${CREW_AGENT}/status?owner=${bob.name}`, { headers: bearer(alice.token) });
    assert(cross.status === 403 && cross.body?.error?.code === 'CROSS_OWNER_FORBIDDEN', `status for another owner: ${cross.status} ${short(cross.body?.error)}`);
    const own = await json(`/v1/apps/${alice.name}/${CREW_APP}/agents/${CREW_AGENT}/status`, { headers: bearer(alice.token) });
    assert(own.status === 200, `owner reads the status: ${own.status} ${short(own.body?.error)}`);
    const stateBefore = own.body.data.state;

    const agent = await json(`/v1/apps/${alice.name}/${CREW_APP}/agents/${CREW_AGENT}/undeploy`, { method: 'POST', headers: bearer(narrow.token), body: JSON.stringify({}) });
    assert(agent.status === 403 && agent.body?.error?.code === 'SCOPE_DENIED', `agent undeploys: ${agent.status} ${short(agent.body?.error)}`);
    const crossUndeploy = await json(`/v1/apps/${alice.name}/${CREW_APP}/agents/${CREW_AGENT}/undeploy`, { method: 'POST', headers: bearer(alice.token), body: JSON.stringify({ owner: bob.name }) });
    assert(crossUndeploy.status === 403 && crossUndeploy.body?.error?.code === 'CROSS_OWNER_FORBIDDEN', `undeploy onto another owner: ${crossUndeploy.status} ${short(crossUndeploy.body?.error)}`);
    const after = await json(`/v1/apps/${alice.name}/${CREW_APP}/agents/${CREW_AGENT}/status`, { headers: bearer(alice.token) });
    assert(after.body.data.state === stateBefore, `the refused undeploys changed nothing: ${stateBefore} → ${after.body.data.state}`);

    // Positive control without a 2xx: a deployed agent needs a runner agent and a crew runtime, so the
    // owner's call is shown to pass both gates and reach the service, which finds nothing to stop.
    const ok = await json(`/v1/apps/${alice.name}/${CREW_APP}/agents/${CREW_AGENT}/undeploy`, { method: 'POST', headers: bearer(alice.token), body: JSON.stringify({}) });
    assert(ok.status === 404 && ok.body?.error?.code === 'NOT_DEPLOYED', `owner undeploys: ${ok.status} ${short(ok.body?.error ?? ok.body?.data)}`);
});

// ── /v1/apps/:owner/:filename/ui ────────────────────────────────────────────────────────────────

await test('ui: another owner cannot read the layout history or restore a version; an agent without memory:read cannot validate', async () => {
    for (const layout of [GOOD_LAYOUT, { ...GOOD_LAYOUT, blocks: GOOD_LAYOUT.blocks.slice().reverse() }]) {
        const w = await json(`/v1/apps/${alice.name}/${APP}/ui`, { method: 'PUT', headers: bearer(alice.token), body: JSON.stringify({ layout }) });
        assert(w.status === 200, `owner writes the layout: ${w.status} ${short(w.body?.error)}`);
    }

    const versions = await json(`/v1/apps/${alice.name}/${APP}/ui/versions`, { headers: bearer(bob.token) });
    assert(versions.status === 403 && versions.body?.error?.code === 'FORBIDDEN', `another owner reads the history: ${versions.status} ${short(versions.body?.error)}`);
    const own = await json(`/v1/apps/${alice.name}/${APP}/ui/versions`, { headers: bearer(alice.token) });
    assert(own.status === 200 && (own.body.data.versions as any[]).some(v => v.version === 1), `owner reads the history: ${own.status} ${short(own.body?.data)}`);

    const restore = await json(`/v1/apps/${alice.name}/${APP}/ui/restore`, { method: 'POST', headers: bearer(bob.token), body: JSON.stringify({ version: 1 }) });
    assert(restore.status === 403 && restore.body?.error?.code === 'FORBIDDEN', `another owner restores: ${restore.status} ${short(restore.body?.error)}`);
    const layout = await json(`/v1/apps/${alice.name}/${APP}/ui`);
    assert(layout.body.data.version === 2 && layout.body.data.layout.blocks[0].component === 'list', `the refused restore changed nothing: ${short(layout.body?.data?.version)}`);
    const ok = await json(`/v1/apps/${alice.name}/${APP}/ui/restore`, { method: 'POST', headers: bearer(alice.token), body: JSON.stringify({ version: 1 }) });
    assert(ok.status === 200 && ok.body.data.version === 3, `owner restores: ${ok.status} ${short(ok.body?.error ?? ok.body?.data)}`);

    const validate = await json('/v1/apps/ui/validate', { method: 'POST', headers: bearer(narrow.token), body: JSON.stringify({ layout: GOOD_LAYOUT }) });
    assert(validate.status === 403 && validate.body?.error?.code === 'SCOPE_DENIED', `agent validates: ${validate.status} ${short(validate.body?.error)}`);
    expectRefusal(validate, 403, 'SCOPE_DENIED');
    const ownValidate = await json('/v1/apps/ui/validate', { method: 'POST', headers: bearer(alice.token), body: JSON.stringify({ layout: GOOD_LAYOUT }) });
    assert(ownValidate.status === 200 && ownValidate.body.data.ok === true, `owner validates: ${ownValidate.status} ${short(ownValidate.body?.data)}`);
});

finish();
