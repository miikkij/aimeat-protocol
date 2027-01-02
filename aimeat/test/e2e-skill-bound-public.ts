/**
 * @file test/e2e-skill-bound-public.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A NEW user skill bound to an app (metadata.binding) and published without a
 *   visibility is public, on POST /v1/skills and over MCP (aimeat_skill_publish), so whoever uses the
 *   app, and that person's AI, can read the app's operating guide. A skill bound to an app is
 *   written for the app's users; published at `owner` by default it answered 404 to every one of
 *   them until the author remembered to make it public.
 *
 *   What stays as it was: an explicit visibility wins, a skill already in the registry keeps the
 *   level it has when republished without one, and a skill bound to no app is `owner`. Another
 *   owner cannot read a bound skill the author kept at `owner`. A skill bound to an UNLISTED app with an
 *   access code starts as its owner's alone: a public one would name the app in the skill library.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=skill-bound-public
 * @version-history
 *   2027-01-02 — A hidden skill answers by its name as a name nobody published (Core AUTHZ-16).
 *   2026-12-26 — The guide of an unlisted app with a code (consumer accounts, open item 4).
 *   v1.0.0 — 2026-11-21 — Initial (pitfall round B5).
 */
import { randomBytes } from 'node:crypto';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { BASE, assert, expectHiddenFromOther, expectRefusal, finish, json, test } from './helpers/harness.js';

const stamp = Date.now().toString(36) + randomBytes(2).toString('hex');
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

console.log('\n=== A skill bound to an app is public by default ===\n');

const alice = await registerOwner(BASE, `sbpa${stamp}`);
const bob = await registerOwner(BASE, `sbpb${stamp}`);
const agent = await makeAgent(BASE, alice, ['memory:read', 'memory:write']);

const md = (name: string, bound: boolean) => [
  '---', `name: ${name}`, 'description: How to use the quiz app. Use when working inside it.',
  ...(bound ? ['metadata:', `  binding: "app:${alice.name}/quiz-${stamp}.html"`] : []),
  '---', '', '# Quiz', '', 'Open a round and press start.', '',
].join('\n');
const publish = (body: Record<string, unknown>) =>
  json('/v1/skills', { method: 'POST', headers: auth(alice.token), body: JSON.stringify(body) });
/** The skill as a caller sees it: no token reads as a signed-out visitor. */
const read = (name: string, token?: string) =>
  json(`/v1/skills/${name}?scope=user&owner=${alice.name}&manifest_only=true`, { headers: token ? auth(token) : {} });

await test('POSITIVE: a new bound skill published with no visibility is public, and a signed-out caller reads it', async () => {
  const name = `quiz-guide-${stamp}`;
  const r = await publish({ skill_md: md(name, true) });
  assert(r.status === 201 && r.body.data.skill.visibility === 'public', `publish ${r.status}: ${JSON.stringify(r.body.data?.skill?.visibility ?? r.body?.error)}`);
  assert(typeof r.body.data.visibility_default === 'string' && /public/.test(r.body.data.visibility_default), `the answer says why: ${JSON.stringify(r.body.data.visibility_default)}`);
  const out = await read(name);
  assert(out.status === 200 && out.body.data.skill?.name === name, `signed-out read ${out.status}`);
});

await test('POSITIVE (MCP): an agent publishing a new bound skill with no visibility gets it public too', async () => {
  const name = `quiz-mcp-${stamp}`;
  const s = await openSession(BASE, agent.token, 'skill-bound-public');
  const r = await callTool(s, 'aimeat_skill_publish', { skill_md: md(name, true) });
  assert(!r.isError && r.data.skill?.visibility === 'public', `MCP publish: ${r.text.slice(0, 300)}`);
  assert(typeof r.data.visibility_default === 'string', `the answer says why: ${r.text.slice(0, 300)}`);
  assert((await read(name)).status === 200, 'a signed-out caller reads the MCP-published guide');
});

await test('FAILURE CASE: an explicit visibility wins, and another owner cannot read a bound skill kept at owner', async () => {
  const name = `quiz-private-${stamp}`;
  const r = await publish({ skill_md: md(name, true), visibility: 'owner' });
  assert(r.status === 201 && r.body.data.skill.visibility === 'owner' && r.body.data.visibility_default === undefined,
    `explicit owner: ${JSON.stringify(r.body.data?.skill?.visibility)} ${JSON.stringify(r.body.data?.visibility_default)}`);
  expectHiddenFromOther(await read(name, bob.token), 'another owner reads the skill');
  expectRefusal(await read(name), 404, 'NOT_FOUND');
  assert((await read(name, alice.token)).status === 200, 'the author still reads their own skill');
});

await test('FAILURE CASE: a skill another owner may not read answers as a name nobody published, in code and in words', async () => {
  const [hidden, absent] = [`quiz-private-${stamp}`, `quiz-absent-${stamp}`];
  for (const token of [bob.token, undefined]) {
    const [a, b] = [await read(hidden, token), await read(absent, token)];
    expectRefusal(a, 404, 'NOT_FOUND');
    expectRefusal(b, 404, 'NOT_FOUND');
    assert(a.body.error.message.replaceAll(hidden, 'X') === b.body.error.message.replaceAll(absent, 'X'),
      `the words tell them apart: ${a.body.error.message} / ${b.body.error.message}`);
  }
});

await test('EDGE: a skill already in the registry keeps its level on a republish with no visibility', async () => {
  const name = `quiz-private-${stamp}`;
  const r = await publish({ skill_md: md(name, true).replace('press start', 'press start, then read the score') });
  assert(r.status === 201 && r.body.data.skill.visibility === 'owner' && r.body.data.visibility_default === undefined,
    `republish: ${JSON.stringify(r.body.data?.skill?.visibility)}`);
  expectRefusal(await read(name, bob.token), 404, 'NOT_FOUND');
});

await test('An unlisted app with an access code: its new guide is the owner\'s alone, over REST and MCP, and a named level wins', async () => {
  const appOf = async (part: string, settings: Record<string, unknown>) => {
    const filename = `${part}-${stamp}.html`;
    const page = Buffer.from('<!DOCTYPE html><html><head><title>t</title></head><body>quiz</body></html>').toString('base64');
    const made = await json('/v1/apps', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ filename, content: page, mime_type: 'text/html', name: part, description: part, category: 'utility' }) });
    assert(made.status === 201, `app ${made.status}: ${JSON.stringify(made.body?.error)}`);
    const set = await json(`/v1/apps/${filename}`, { method: 'PATCH', headers: auth(alice.token), body: JSON.stringify(settings) });
    assert(set.status === 200, `settings ${set.status}: ${JSON.stringify(set.body?.error)}`);
    return (name: string) => md(name, true).replace(`quiz-${stamp}.html`, filename);
  };
  const inLibrary = async (name: string, token?: string) =>
    JSON.stringify((await json(`/v1/skills?scope=user&owner=${alice.name}`, { headers: token ? auth(token) : {} })).body ?? {}).includes(name);

  const coded = await appOf('coded', { access_code: 'sekret99', listing: 'unlisted' });
  const rest = await publish({ skill_md: coded(`coded-rest-${stamp}`) });
  assert(rest.status === 201 && rest.body.data.skill.visibility === 'owner', `REST: ${rest.status} ${JSON.stringify(rest.body.data?.skill?.visibility ?? rest.body?.error)}`);
  assert(/access code/.test(rest.body.data.visibility_default ?? ''), `the answer says why: ${JSON.stringify(rest.body.data.visibility_default)}`);
  const s = await openSession(BASE, agent.token, 'skill-bound-coded');
  const mcp = await callTool(s, 'aimeat_skill_publish', { skill_md: coded(`coded-mcp-${stamp}`) });
  assert(!mcp.isError && mcp.data.skill?.visibility === 'owner', `MCP: ${mcp.text.slice(0, 300)}`);
  for (const name of [`coded-rest-${stamp}`, `coded-mcp-${stamp}`]) {
    expectHiddenFromOther(await read(name, bob.token), `another owner reads ${name}`);
    assert(!(await inLibrary(name, bob.token)) && !(await inLibrary(name)), `the library lists ${name} to a stranger`);
    assert((await read(name, alice.token)).status === 200 && await inLibrary(name, alice.token), `the author reads and lists ${name}`);
  }
  const named = await publish({ skill_md: coded(`coded-open-${stamp}`), visibility: 'public' });
  assert(named.status === 201 && named.body.data.skill.visibility === 'public', `a named level wins: ${JSON.stringify(named.body.data?.skill?.visibility)}`);
  assert(await inLibrary(`coded-open-${stamp}`, bob.token), 'the library does not list the public one, so its silence about the others proves nothing');

  // A code alone, or unlisted alone, keeps the default: the first app is in the lists, the second opens to anyone with its address.
  for (const [part, settings] of [['codeonly', { access_code: 'sekret99' }], ['unlisted', { listing: 'unlisted' }]] as const) {
    const guide = await appOf(part, settings);
    const r = await publish({ skill_md: guide(`${part}-guide-${stamp}`) });
    assert(r.status === 201 && r.body.data.skill.visibility === 'public', `${part}: ${JSON.stringify(r.body.data?.skill?.visibility ?? r.body?.error)}`);
  }
  // An app for signed-in people, unlisted and behind a code, is no more to be named to every account.
  const members = await appOf('codedmembers', { open_to: 'signed-in', access_code: 'sekret99', listing: 'unlisted' });
  const m = await publish({ skill_md: members(`coded-members-${stamp}`) });
  assert(m.status === 201 && m.body.data.skill.visibility === 'owner', `signed-in: ${JSON.stringify(m.body.data?.skill?.visibility ?? m.body?.error)}`);
});

await test('EDGE: a skill bound to no app stays at owner when no visibility is named', async () => {
  const name = `free-guide-${stamp}`;
  const r = await publish({ skill_md: md(name, false) });
  assert(r.status === 201 && r.body.data.skill.visibility === 'owner' && r.body.data.visibility_default === undefined,
    `unbound: ${JSON.stringify(r.body.data?.skill?.visibility)}`);
  expectRefusal(await read(name, bob.token), 404, 'NOT_FOUND');
});

finish();
