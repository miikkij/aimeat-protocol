/**
 * @file e2e-publish-gate-copy-roster.ts
 * @description What the publish gate and a label's cap ask on two paths that did not ask them (unit
 *   review 2026-12-10, round "Julkistus luvalla"):
 *     - F-05a91f4298: POST /v1/memory/copy of another account's public `portfolio.config` switched the
 *       caller's welcome page on for anyone, where POST /v1/memory asks the owner first.
 *     - F-2e3968a51c: an organism's member list set to `public` on create or update asked the publish
 *       gate nothing, where the organism's own `visibility` asks it.
 *     - F-dd805dccdc: an organism created with a public member list skipped the label's cap the update
 *       applies.
 *   Each refusal is paired with the use that stays: the owner in person, an agent holding
 *   publish:public, the gate off, and the owner's one-press approval that makes the change.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=publish-gate-copy-roster
 * @version-history
 *   2026-12-28 -- An agent's `listed` organism asks the owner too (Jouni, 2026-12-28; portion 87, B-6).
 *   2026-12-15 -- Rule 2b: the organism is read after the refused widening of its member list.
 *   2026-12-12 -- Initial (unit review 2026-12-10, F-05a91f4298, F-2e3968a51c, F-dd805dccdc).
 */
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent } from './helpers/mcp-session.js';
import { BASE, assert, expectRefusal, finish, test } from './helpers/harness.js';

const stamp = Date.now();

type Body = Record<string, any>;
async function call(path: string, opts: { token?: string; body?: unknown; method?: string } = {}): Promise<{ status: number; body: Body }> {
  const method = opts.method ?? (opts.body === undefined ? 'GET' : 'POST');
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}) },
    ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
  });
  const text = await res.text();
  return { status: res.status, body: (res.headers.get('content-type') ?? '').includes('json') ? JSON.parse(text) as Body : { _raw: text } };
}

let op!: Awaited<ReturnType<typeof registerOwner>>;
let alice!: Awaited<ReturnType<typeof registerOwner>>;
let bob!: Awaited<ReturnType<typeof registerOwner>>;
let carol!: Awaited<ReturnType<typeof registerOwner>>;
let asker!: Awaited<ReturnType<typeof makeAgent>>;
let publisher!: Awaited<ReturnType<typeof makeAgent>>;
const SCOPES = ['memory:read', 'memory:write', 'organism:read', 'organism:write'];
const setGate = (value: string) => call('/v1/admin/config', { token: op.token, method: 'PUT', body: { changes: [{ path: 'visibility.publish_gate', value }] } });
const setSwitch = (mode: string) => call('/v1/classification/switch', { token: op.token, method: 'PUT', body: { mode } });
const anonPage = async () => (await call(`/v1/portfolio/data/${encodeURIComponent(alice.name)}`)).status;
const copyPage = (token: string) => call('/v1/memory/copy', { token, body: { source_gaii: bob.ghii, key: 'portfolio.config' } });
const approve = (id: string) => call(`/v1/publish-requests/${id}/decision`, { token: alice.token, method: 'POST', body: { decision: 'approve' } });
const orgOf = (b: Body): Body => b.data?.organism ?? b.data;
/** The member names an anonymous reader is shown, or null when the organism is hidden from them. */
async function anonRoster(id: string): Promise<string[] | null> {
  const r = await call(`/v1/organisms/${id}`);
  return r.status === 200 ? (orgOf(r.body).members ?? []) : null;
}
async function publicOrgWithCarol(name: string): Promise<string> {
  const c = await call('/v1/organisms', { token: alice.token, body: { name: `${name} ${stamp}`, visibility: 'public' } });
  assert(c.status === 201, `create: ${c.status} ${JSON.stringify(c.body.error)}`);
  const id = orgOf(c.body).id as string;
  const j = await call(`/v1/organisms/${id}/join`, { token: carol.token, method: 'POST' });
  assert(j.status === 201, `carol joins: ${j.status} ${JSON.stringify(j.body.error)}`);
  return id;
}

console.log('\n=== AIMEAT: the publish gate on a memory copy and on a public member list ===\n');

await test('Setup: an operator, alice with two agents, bob with a public welcome page switch, carol; the gate asks about agents', async () => {
  op = await registerOwner(BASE, `pgcop${stamp}`);
  alice = await registerOwner(BASE, `pgcalice${stamp}`);
  bob = await registerOwner(BASE, `pgcbob${stamp}`);
  carol = await registerOwner(BASE, `pgccarol${stamp}`);
  asker = await makeAgent(BASE, alice, SCOPES, `pgcask${stamp.toString(36).slice(-5)}`);
  publisher = await makeAgent(BASE, alice, [...SCOPES, 'publish:public'], `pgcpub${stamp.toString(36).slice(-5)}`);
  const w = await call('/v1/memory', { token: bob.token, body: { key: 'portfolio.config', value: { enabled: true, access: 'anyone', title: `bob ${stamp}` }, visibility: 'public' } });
  assert(w.status === 201, `bob's switch: ${w.status} ${JSON.stringify(w.body.error)}`);
  const g = await setGate('agents');
  assert(g.status === 200, `gate: ${g.status} ${JSON.stringify(g.body.error)}`);
  assert(await anonPage() === 404, 'alice has no page');
});

console.log('\nPOST /v1/memory/copy of a welcome page switch (F-05a91f4298)');

let copyRequest = '';
await test('An agent without publish:public copies a public page switch: 202 with the request, and the page stays off', async () => {
  const c = await copyPage(asker.token);
  assert(c.status === 202 && c.body.data.publish_request?.kind === 'portfolio', `copy: ${c.status} ${JSON.stringify(c.body.error ?? c.body.data)}`);
  copyRequest = c.body.data.publish_request.request_id;
  assert(await anonPage() === 404, 'the page is not served before the owner answers');
  const stored = await call(`/v1/memory/portfolio.config?agent=${encodeURIComponent(asker.gaii)}`, { token: alice.token });
  assert(stored.status === 200 && stored.body.data.value.title === `bob ${stamp}` && stored.body.data.value.enabled === undefined,
    `the rest of the copy is stored: ${JSON.stringify(stored.body.data?.value)}`);
});

await test('Usage: the owner approves the copy\'s request with one press and the page is served', async () => {
  const d = await approve(copyRequest);
  assert(d.status === 200 && d.body.data.request.state === 'approved', `approve: ${d.status} ${JSON.stringify(d.body.error)}`);
  assert(await anonPage() === 200, 'served after the approval');
  const off = await call('/v1/portfolio/config', { token: alice.token, method: 'PUT', body: { enabled: false } });
  assert(off.status === 200 && await anonPage() === 404, `owner turns it off: ${off.status}`);
});

await test('Usage: an agent holding publish:public copies the switch and the page is served at once', async () => {
  const c = await copyPage(publisher.token);
  assert(c.status === 200 && !c.body.data.publish_request, `copy: ${c.status} ${JSON.stringify(c.body.error ?? c.body.data?.publish_request)}`);
  assert(await anonPage() === 200, 'served at once');
});

await test('Usage: an agent without publish:public still copies an ordinary public record at once', async () => {
  const w = await call('/v1/memory', { token: bob.token, body: { key: `notes.recipe.${stamp}`, value: { text: 'bread' }, visibility: 'public' } });
  assert(w.status === 201, `bob's record: ${w.status}`);
  const c = await call('/v1/memory/copy', { token: asker.token, body: { source_gaii: bob.ghii, key: `notes.recipe.${stamp}`, visibility: 'private' } });
  assert(c.status === 200 && !c.body.data.publish_request, `copy: ${c.status} ${JSON.stringify(c.body.error ?? c.body.data)}`);
});

console.log('\nA public member list on update and create (F-2e3968a51c)');

let rosterOrg = '';
let rosterRequest = '';
await test('An agent without publish:public sets a public organism\'s member list public: 202, and a stranger still sees no member', async () => {
  rosterOrg = await publicOrgWithCarol('Roster');
  assert(JSON.stringify(await anonRoster(rosterOrg)) === '[]', 'the list is hidden from a stranger before');
  const u = await call(`/v1/organisms/${rosterOrg}`, { token: asker.token, method: 'PUT', body: { member_visibility: 'public' } });
  assert(u.status === 202 && u.body.data.publish_request?.kind === 'organism', `update: ${u.status} ${JSON.stringify(u.body.error ?? u.body.data)}`);
  rosterRequest = u.body.data.publish_request.request_id;
  assert(JSON.stringify(await anonRoster(rosterOrg)) === '[]', 'still hidden from a stranger');
});

await test('Usage: the owner approves and a stranger sees the members', async () => {
  const d = await approve(rosterRequest);
  assert(d.status === 200 && d.body.data.request.state === 'approved', `approve: ${d.status} ${JSON.stringify(d.body.error)}`);
  const seen = await anonRoster(rosterOrg);
  assert(!!seen && seen.includes(carol.name) && seen.includes(alice.name), `members shown: ${JSON.stringify(seen)}`);
});

await test('An agent without publish:public creates a public organism with a public member list: one request for both, approved with one press', async () => {
  const c = await call('/v1/organisms', { token: asker.token, body: { name: `Both ${stamp}`, visibility: 'public', member_visibility: 'public' } });
  assert(c.status === 202 && c.body.data.publish_request?.kind === 'organism', `create: ${c.status} ${JSON.stringify(c.body.error ?? c.body.data)}`);
  const o = orgOf(c.body);
  assert(o.visibility === 'private' && o.memberVisibility !== 'public', `held back: ${JSON.stringify({ v: o.visibility, mv: o.memberVisibility })}`);
  assert(String(c.body.data.publish_request.title).includes('member list'), `the request names the member list: ${c.body.data.publish_request.title}`);
  const d = await approve(c.body.data.publish_request.request_id);
  assert(d.status === 200 && d.body.data.request.state === 'approved', `approve: ${d.status} ${JSON.stringify(d.body.error)}`);
  const seen = await anonRoster(o.id);
  assert(!!seen && seen.includes(alice.name), `public with its members: ${JSON.stringify(seen)}`);
});

await test('An agent without publish:public creates a listed organism with a public member list: one request for both', async () => {
  const c = await call('/v1/organisms', { token: asker.token, body: { name: `Listed ${stamp}`, visibility: 'listed', member_visibility: 'public' } });
  assert(c.status === 202 && c.body.data.publish_request?.kind === 'organism', `create: ${c.status} ${JSON.stringify(c.body.error ?? c.body.data)}`);
  const o = orgOf(c.body);
  assert(o.visibility === 'private' && o.memberVisibility !== 'public', `both are held back: ${JSON.stringify({ v: o.visibility, mv: o.memberVisibility })}`);
  const d = await approve(c.body.data.publish_request.request_id);
  assert(d.status === 200 && d.body.data.request.state === 'approved', `approve: ${d.status} ${JSON.stringify(d.body.error)}`);
  const after = await call(`/v1/organisms/${o.id}`, { token: alice.token });
  assert(orgOf(after.body).memberVisibility === 'public', `the list is public after the approval: ${orgOf(after.body).memberVisibility}`);
  assert(orgOf(after.body).visibility === 'listed', `listed after the approval: ${orgOf(after.body).visibility}`);
});

await test('A member who does not run the organism, and another account, are refused 403 on its member list', async () => {
  const id = await publicOrgWithCarol('Fence');
  const byMember = await call(`/v1/organisms/${id}`, { token: carol.token, method: 'PUT', body: { member_visibility: 'public' } });
  expectRefusal(byMember, 403, 'ACCESS_DENIED');
  const byStranger = await call(`/v1/organisms/${id}`, { token: bob.token, method: 'PUT', body: { member_visibility: 'public' } });
  expectRefusal(byStranger, 403, 'ACCESS_DENIED');
  assert(JSON.stringify(await anonRoster(id)) === '[]', 'the list stays hidden from a stranger');
});

await test('Usage: an agent holding publish:public and the owner in person set a member list public at once', async () => {
  const id1 = await publicOrgWithCarol('Pub');
  const u1 = await call(`/v1/organisms/${id1}`, { token: publisher.token, method: 'PUT', body: { member_visibility: 'public' } });
  assert(u1.status === 200 && !u1.body.data.publish_request, `publisher: ${u1.status} ${JSON.stringify(u1.body.error ?? u1.body.data?.publish_request)}`);
  assert((await anonRoster(id1))?.includes(carol.name), 'shown at once');
  const id2 = await publicOrgWithCarol('Own');
  const u2 = await call(`/v1/organisms/${id2}`, { token: alice.token, method: 'PUT', body: { member_visibility: 'public' } });
  assert(u2.status === 200 && !u2.body.data.publish_request, `owner: ${u2.status} ${JSON.stringify(u2.body.error ?? u2.body.data?.publish_request)}`);
  assert((await anonRoster(id2))?.includes(carol.name), 'shown at once');
});

await test('Usage, gate off (the default): the agent without publish:public sets the member list public at once', async () => {
  const g = await setGate('off');
  assert(g.status === 200, `gate off: ${g.status}`);
  const id = await publicOrgWithCarol('Off');
  const u = await call(`/v1/organisms/${id}`, { token: asker.token, method: 'PUT', body: { member_visibility: 'public' } });
  assert(u.status === 200 && !u.body.data.publish_request, `update: ${u.status} ${JSON.stringify(u.body.error ?? u.body.data?.publish_request)}`);
  assert((await anonRoster(id))?.includes(carol.name), 'shown at once');
});

console.log('\nThe label\'s cap on a public member list at create (F-dd805dccdc)');

await test('With the default label capped at signed-in, a create with a public member list is refused 409 as the update is', async () => {
  const on = await setSwitch('all');
  assert(on.status === 200, `switch all: ${on.status} ${JSON.stringify(on.body.error)}`);
  const c = await call('/v1/organisms', { token: alice.token, body: { name: `Capped ${stamp}`, visibility: 'private', member_visibility: 'public' } });
  assert(c.status === 409 && c.body.error?.code === 'LABEL_CAPS_AUDIENCE', `create: ${c.status} ${JSON.stringify(c.body.error ?? orgOf(c.body))}`);
  const ok = await call('/v1/organisms', { token: alice.token, body: { name: `Capped ok ${stamp}`, visibility: 'private', member_visibility: 'members' } });
  assert(ok.status === 201, `usage, a narrower list: ${ok.status} ${JSON.stringify(ok.body.error)}`);
  const u = await call(`/v1/organisms/${orgOf(ok.body).id}`, { token: alice.token, method: 'PUT', body: { member_visibility: 'public' } });
  assert(u.status === 409 && u.body.error?.code === 'LABEL_CAPS_AUDIENCE', `update: ${u.status} ${JSON.stringify(u.body.error)}`);
  const kept = orgOf((await call(`/v1/organisms/${orgOf(ok.body).id}`, { token: alice.token })).body);
  assert(kept.memberVisibility === 'members', `the refused update widened the member list: ${JSON.stringify(kept.memberVisibility)}`);
});

await test('Cleanup: classification off', async () => {
  const off = await setSwitch('off');
  assert(off.status === 200, `switch off: ${off.status} ${JSON.stringify(off.body.error)}`);
});

finish();
