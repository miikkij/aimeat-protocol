/**
 * @file test/e2e-app-organism-reads.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for what a reader learns of an organism through apps (security review portion 24):
 *     - GET /v1/apps named the organism an app is bound to, by id and name, to every reader, also for a
 *       private organism whose own read refuses them (coherence C4). Now a reader who may not see the
 *       organism gets the row without it; a member, the app's owner and the operator keep it, and a
 *       public organism is named to anyone (decided 2026-12-17: no public organisation badge).
 *     - The organism's app wall (GET /v1/organisms/:id/apps, aimeat_organism_apps) listed each
 *       author's teams in every organism the author belongs to (F-018c85ad76). Now it names the teams
 *       the reader shares with the author: a team the reader is in stays, a private team elsewhere goes.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=app-organism-reads
 * @version-history
 *   2026-12-25 — carol reads the answer of an organism that does not exist (consumer accounts phase 1, row 7).
 *   v1.0.0 — 2026-12-17 — Initial (security review portion 24: C4, F-018c85ad76).
 */
import { BASE, assert, expectHiddenFromOther, finish, json, test } from './helpers/harness.js';
import { registerOwner, setupOperator, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';
const STAMP = Date.now().toString(36);
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
type Body = Record<string, any>;
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

let alice!: RegisteredOwner, bob!: RegisteredOwner, carol!: RegisteredOwner, operator!: RegisteredOwner;
let privateOrg = '', publicOrg = '';
const PRIV_APP = `orgreadp-${STAMP}.html`, PUB_APP = `orgreadq-${STAMP}.html`, WALL_APP = `orgreadw-${STAMP}.html`;
const SECRET_TEAM = `Hidden team ${STAMP}`, SHARED_TEAM = `Shared team ${STAMP}`;

/** Publish, and answer the app's stable id from its served page. */
async function publish(owner: RegisteredOwner, file: string): Promise<string> {
  const html = `<!DOCTYPE html><html><head><meta name="aimeat-app" content="${file}"></head><body><h1>${file}</h1></body></html>`;
  const r = await json<Body>('/v1/apps', { method: 'POST', headers: auth(owner.token),
    body: JSON.stringify({ filename: file, content: b64(html), name: file, description: 'Reads one thing', category: 'utility', tags: [] }) });
  assert(r.status === 201, `publish ${file}: ${r.status} ${JSON.stringify(r.body?.error)}`);
  const page = await (await fetch(`${BASE}/v1/apps/${encodeURIComponent(owner.name)}/${encodeURIComponent(file)}?mode=inline`)).text();
  const m = /<script[^>]*id="aimeat-app-ref"[^>]*>([\s\S]*?)<\/script>/.exec(page);
  const id = m ? (JSON.parse(m[1]!) as { stable_id?: string }).stable_id ?? '' : '';
  assert(/^app_/.test(id), `no stable id for ${file}: ${id}`);
  return id;
}

async function organism(owner: RegisteredOwner, name: string, visibility: 'private' | 'public'): Promise<string> {
  const o = await json<Body>('/v1/organisms', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ name, type: 'project', join_policy: 'invite_only', visibility }) });
  assert(o.status === 201, `organism ${name}: ${o.status} ${JSON.stringify(o.body?.error)}`);
  return o.body.data.organism?.id ?? o.body.data.id;
}

/** The row of `file` in GET /v1/apps as `token` reads it (none: no credential). */
async function rowOf(file: string, token?: string): Promise<Body | undefined> {
  const r = await json<Body>(`/v1/apps?q=${encodeURIComponent(file.replace(/\.html$/, ''))}&limit=50`, { headers: token ? auth(token) : {} });
  assert(r.status === 200, `GET /v1/apps: ${r.status} ${JSON.stringify(r.body?.error)}`);
  return (r.body.data.apps as Body[]).find(a => a.filename === file);
}

console.log('\n=== What a reader learns of an organism through apps ===\n');

await test('Setup: alice\'s private and public organisms with bob as a member, an app bound to each, and two teams', async () => {
  alice = await registerOwner(BASE, `orda${STAMP}`);
  bob = await registerOwner(BASE, `ordb${STAMP}`);
  carol = await registerOwner(BASE, `ordc${STAMP}`);
  operator = await setupOperator(BASE, ADMIN_PW, `ordop${STAMP}`);
  privateOrg = await organism(alice, `Private works ${STAMP}`, 'private');
  publicOrg = await organism(alice, `Open works ${STAMP}`, 'public');
  for (const org of [privateOrg, publicOrg]) {
    const m = await json<Body>(`/v1/organisms/${org}/members`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ ghii: bob.name, role: 'member' }) });
    assert(m.status === 201, `member: ${m.status} ${JSON.stringify(m.body?.error)}`);
  }
  for (const [file, org] of [[PRIV_APP, privateOrg], [PUB_APP, publicOrg]] as const) {
    const id = await publish(alice, file);
    const bind = await json<Body>(`/v1/apps/${id}/organism`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ organism_id: org }) });
    assert(bind.status === 200 && bind.body.data.bound === true, `bind ${file}: ${bind.status} ${JSON.stringify(bind.body)}`);
  }
  // alice leads a team of her own and a team bob is an active member of.
  for (const name of [SECRET_TEAM, SHARED_TEAM]) {
    const made = await json<Body>('/v1/teams/setup', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ dry_run: false, teams: [{ name, language: 'en' }] }) });
    assert(made.status === 201, `team ${name}: ${made.status} ${JSON.stringify(made.body?.error)}`);
    if (name !== SHARED_TEAM) continue;
    const m = await json<Body>(`/v1/organisms/${made.body.data.teams[0].organism_id}/members`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ ghii: bob.name, role: 'member' }) });
    assert(m.status === 201, `team member: ${m.status} ${JSON.stringify(m.body?.error)}`);
  }
  await publish(alice, WALL_APP);
  const open = await json<Body>(`/v1/apps/${WALL_APP}`, { method: 'PATCH', headers: auth(alice.token), body: JSON.stringify({ open_to: `organism:${privateOrg}` }) });
  assert(open.status === 200, `open_to: ${open.status} ${JSON.stringify(open.body?.error)}`);
});

await test('C4: a reader outside a private organism gets the app without the organism', async () => {
  for (const [who, token] of [['no credential', undefined], ['carol', carol.token]] as const) {
    const row = await rowOf(PRIV_APP, token);
    assert(!!row, `${who} lists the app: ${JSON.stringify(row)}`);
    assert(row!.organism === undefined, `${who} reads the organism: ${JSON.stringify(row!.organism)}`);
    assert(!JSON.stringify(row).includes(privateOrg) && !JSON.stringify(row).includes('Private works'), `${who} reads the organism's id or name: ${JSON.stringify(row)}`);
    assert(typeof row!.stable_id === 'string', `${who} still reads the app's stable id: ${JSON.stringify(row)}`);
  }
});

await test('C4: a member, the owner and the operator read the organism; a public organism is named to anyone', async () => {
  for (const [who, token] of [['bob', bob.token], ['alice', alice.token], ['operator', operator.token]] as const) {
    const row = await rowOf(PRIV_APP, token);
    assert(row?.organism?.id === privateOrg && row.organism.name === `Private works ${STAMP}`, `${who}: ${JSON.stringify(row?.organism)}`);
  }
  assert((await rowOf(PRIV_APP, alice.token))?.organism?.manages === true, 'alice manages it');
  const open = await rowOf(PUB_APP);
  assert(open?.organism?.id === publicOrg && open.organism.name === `Open works ${STAMP}` && open.organism.manages === false, `public organism: ${JSON.stringify(open?.organism)}`);
});

await test('F-018c85ad76: the wall names the author\'s team the reader shares, never a team the reader is not in', async () => {
  const r = await json<Body>(`/v1/organisms/${privateOrg}/apps?lang=en`, { headers: auth(bob.token) });
  assert(r.status === 200, `wall: ${r.status} ${JSON.stringify(r.body?.error)}`);
  const app = (r.body.data.apps as Body[]).find(a => a.filename === WALL_APP);
  assert(!!app, `the wall lists the app: ${JSON.stringify(r.body.data.apps.map((a: Body) => a.filename))}`);
  const teams = app!.teams as string[];
  assert(teams.includes(SHARED_TEAM), `the shared team is named: ${JSON.stringify(teams)}`);
  assert(!teams.includes(SECRET_TEAM), `a team bob is not in is named: ${JSON.stringify(teams)}`);
  // The author reads her own teams on the same wall.
  const own = ((await json<Body>(`/v1/organisms/${privateOrg}/apps?lang=en`, { headers: auth(alice.token) })).body.data.apps as Body[]).find(a => a.filename === WALL_APP);
  assert((own!.teams as string[]).includes(SECRET_TEAM) && (own!.teams as string[]).includes(SHARED_TEAM), `alice's teams: ${JSON.stringify(own!.teams)}`);
});

await test('F-018c85ad76: carol, outside the private organism, is refused its wall and reads no team', async () => {
  const r = await json<Body>(`/v1/organisms/${privateOrg}/apps?lang=en`, { headers: auth(carol.token) });
  expectHiddenFromOther(r, `carol reads the wall: ${JSON.stringify(r.body).slice(0, 300)}`);
  assert(!JSON.stringify(r.body).includes(SECRET_TEAM) && !JSON.stringify(r.body).includes(SHARED_TEAM), `the refusal names a team: ${JSON.stringify(r.body).slice(0, 300)}`);
});

await test('F-018c85ad76: bob\'s agent reads the same wall over MCP, without the team he is not in', async () => {
  const agent = await makeAgent(BASE, bob, ['*'], `ordag${STAMP.slice(-5)}`);
  const s = await openSession(BASE, agent.token, 'organism reads');
  const t = await callTool(s, 'aimeat_organism_apps', { organism_id: privateOrg, lang: 'en' });
  assert(!t.isError && t.text.includes(WALL_APP) && t.text.includes(SHARED_TEAM), `MCP: ${t.text.slice(0, 300)}`);
  assert(!t.text.includes(SECRET_TEAM), `MCP names a team bob is not in: ${t.text.slice(0, 300)}`);
});

finish();
