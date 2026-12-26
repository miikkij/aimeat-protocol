/**
 * @file test/e2e-cortex-memory-ceilings.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A cortex activation and a redeploy answer to the memory limits of the principal they write
 *   under (services/cortex/activation.ts; security review portion 71, Q3; U5 decision 17). The first account
 *   is the operator, who lowers the value size for the suite; alice installs; her agent holds cortex:write;
 *   bob is a stranger to her.
 *
 *   OVER    — a seed value past the value size: alice's activation over REST and her agent's over MCP are
 *             refused with 413 QUOTA_EXCEEDED, and a read shows no seed record and the cortex inactive.
 *   OTHER   — bob cannot activate alice's cortex, and her memory stays as it was.
 *   FITS    — a cortex inside the limits activates as before: its seed record is read back.
 *   REDEPLOY — its redeploy with a seed past the limit is refused with 413 before anything changes: the seed
 *             keeps its value and the cortex stays active at its version. A redeploy inside the limit works.
 * @structure setup · over · other · fits · redeploy · cleanup
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-cortex-memory-ceilings
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 71, Q3; U5 decision 17).
 */
import { assert, BASE, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession, type McpAgent } from './helpers/mcp-session.js';

const stamp = Date.now().toString(36);
const enc = encodeURIComponent;
const auth = (token?: string): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {});
const show = (r: { status: number; body: any }) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data ?? r.body).slice(0, 300)}`;
const post = (path: string, token: string, body: unknown = {}, method = 'POST') => json(path, { method, headers: auth(token), body: JSON.stringify(body) });

/** The value size the operator sets for this suite, in kB, and a seed text that is past it. */
const LIMIT_KB = 4;
const BIG = 'x'.repeat(LIMIT_KB * 1024 + 500);

let op!: RegisteredOwner, alice!: RegisteredOwner, bob!: RegisteredOwner;
let aliceBot!: McpAgent;
let limitBefore: unknown;

const manifest = (name: string, version: string, text: string) => `apiVersion: cortex.aimeat.org/v1
kind: Extension
metadata:
  name: ${name}
  namespace: community
  description: "Memory ceilings fixture"
  author: e2e
spec:
  version: "${version}"
  components:
    - type: seed-data
      entries:
        - key: "${name}.seed"
          value: { text: "${text}" }
    - type: prompt
      name: ask
      content: "Prompt ${version} of ${name}"
`;

const readSeed = (name: string, owner: string, token?: string) => json(`/v1/memory/${enc(owner)}/${enc(`${name}.seed`)}`, { headers: auth(token) });
const statusOf = async (name: string) => (await json(`/v1/cortex/${name}`, { headers: auth(alice.token) })).body?.data;

async function install(name: string, text: string): Promise<void> {
  const made = await post('/v1/cortex', alice.token, { manifest: manifest(name, '1.0.0', text) });
  assert(made.status === 201, `install: ${show(made)}`);
}

const OVER = `cmc-over-${stamp}`;
const FITS = `cmc-fits-${stamp}`;

console.log('Setup');

await test('Setup: the operator lowers the value size; alice, her agent and bob', async () => {
  op = await registerOwner(BASE, `cmcop${stamp}`);
  alice = await registerOwner(BASE, `cmcalice${stamp}`);
  bob = await registerOwner(BASE, `cmcbob${stamp}`);
  aliceBot = await makeAgent(BASE, alice, ['memory:read', 'cortex:write']);
  const cfg = await json('/v1/admin/config', { headers: auth(op.token) });
  assert(cfg.status === 200, `read the config: ${show(cfg)}`);
  limitBefore = cfg.body.data.schema['quota.memory_max_value_size_kb']?.value;
  assert(typeof limitBefore === 'number', `the value size: ${JSON.stringify(cfg.body.data.schema['quota.memory_max_value_size_kb'])}`);
  const set = await post('/v1/admin/config', op.token, { changes: [{ path: 'quota.memory_max_value_size_kb', value: LIMIT_KB }] }, 'PUT');
  assert(set.status === 200, `set the value size: ${show(set)}`);
  const now = (await json('/v1/admin/config', { headers: auth(op.token) })).body.data.schema['quota.memory_max_value_size_kb']?.value;
  assert(now === LIMIT_KB, `the value size after the change: ${now}`);
});

console.log('Over');

await test('Alice\'s activation of a seed past the value size is refused with 413, and nothing is written', async () => {
  await install(OVER, BIG);
  const on = await post(`/v1/cortex/${OVER}/activate`, alice.token);
  expectRefusal(on, 413, 'QUOTA_EXCEEDED');
  const seed = await readSeed(OVER, alice.name, alice.token);
  assert(seed.status === 404, `the seed record after the refusal: ${show(seed)}`);
  const prompt = await json(`/v1/memory/${enc(alice.name)}/${enc(`__cortex__/${OVER}/prompts/ask`)}`, { headers: auth(alice.token) });
  assert(prompt.status === 404, `the prompt record after the refusal: ${show(prompt)}`);
  assert((await statusOf(OVER))?.status !== 'active', `the cortex is active after the refusal: ${JSON.stringify(await statusOf(OVER))}`);
});

await test('Her agent\'s activation over MCP is refused with QUOTA_EXCEEDED, and nothing is written', async () => {
  const on = await callTool(await openSession(BASE, aliceBot.token), 'aimeat_cortex_activate', { name: OVER });
  assert(on.isError && on.text.includes('QUOTA_EXCEEDED'), `MCP activate: ${on.text.slice(0, 300)}`);
  const seed = await readSeed(OVER, aliceBot.gaii, alice.token);
  assert(seed.status === 404, `the seed record under the agent after the refusal: ${show(seed)}`);
  assert((await statusOf(OVER))?.status !== 'active', 'the cortex is active after the MCP refusal');
});

console.log('Other');

await test('Bob cannot activate alice\'s cortex, and her memory stays as it was', async () => {
  // Private, so bob gets the answer a name that does not exist gets.
  const closed = await post(`/v1/cortex/${OVER}/visibility`, alice.token, { visibility: 'private' });
  assert(closed.status === 200, `visibility: ${show(closed)}`);
  const on = await post(`/v1/cortex/${OVER}/activate`, bob.token);
  expectRefusal(on, 404, 'NOT_FOUND');
  assert((await readSeed(OVER, alice.name, alice.token)).status === 404, 'a seed record of alice after bob\'s call');
  assert((await readSeed(OVER, bob.name, bob.token)).status === 404, 'a seed record of bob after his call');
});

console.log('Fits');

await test('A cortex inside the limits activates as before: its seed record is read back', async () => {
  await install(FITS, 'small one');
  const on = await post(`/v1/cortex/${FITS}/activate`, alice.token);
  assert(on.status === 200, `activate: ${show(on)}`);
  const seed = await readSeed(FITS, alice.name, alice.token);
  assert(seed.status === 200 && seed.body.data?.value?.text === 'small one', `the seed record: ${show(seed)}`);
});

console.log('Redeploy');

await test('Its redeploy with a seed past the limit is refused with 413; the seed and the active version stay', async () => {
  const up = await post(`/v1/cortex/${FITS}`, alice.token, { manifest: manifest(FITS, '1.1.0', BIG) }, 'PUT');
  expectRefusal(up, 413, 'QUOTA_EXCEEDED');
  const seed = await readSeed(FITS, alice.name, alice.token);
  assert(seed.status === 200 && seed.body.data?.value?.text === 'small one', `the seed record after the refusal: ${show(seed)}`);
  const record = await statusOf(FITS);
  assert(record?.status === 'active' && record?.version === '1.0.0', `the cortex after the refusal: ${JSON.stringify(record).slice(0, 300)}`);
});

await test('A redeploy inside the limit replaces the seed value', async () => {
  const up = await post(`/v1/cortex/${FITS}`, alice.token, { manifest: manifest(FITS, '1.1.0', 'small two') }, 'PUT');
  assert(up.status === 200, `update: ${show(up)}`);
  const seed = await readSeed(FITS, alice.name, alice.token);
  assert(seed.status === 200 && seed.body.data?.value?.text === 'small two', `the seed record after the redeploy: ${show(seed)}`);
});

console.log('Cleanup');

await test('Cleanup: the value size goes back, the cortexes and the accounts go', async () => {
  const set = await post('/v1/admin/config', op.token, { changes: [{ path: 'quota.memory_max_value_size_kb', value: limitBefore }] }, 'PUT');
  assert(set.status === 200, `restore the value size: ${show(set)}`);
  for (const name of [OVER, FITS]) await json(`/v1/cortex/${name}`, { method: 'DELETE', headers: auth(alice.token) });
  for (const who of [alice, bob, op]) await json(`/v1/owners/${who.name}`, { method: 'DELETE', headers: auth(who.token) });
});

finish();
