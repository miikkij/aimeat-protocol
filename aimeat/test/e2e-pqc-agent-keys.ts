/**
 * @file test/e2e-pqc-agent-keys.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A v2 agent's token exchange on a real node, with the post-quantum half
 *   (routes/agents-v2/token.ts, services/identity/internal/pq-assertion.ts).
 *
 *   WHAT THIS PROVES (decisions of 2026-12-03: "A post-quantum signature is Ed25519 and ML-DSA-65 side
 *   by side, both must verify" and "Once a peer has published an ML-DSA key, an Ed25519-only message
 *   from it is refused").
 *   - An agent that sends only its Ed25519 assertion still gets a token: nothing is pinned yet.
 *   - Its first exchange with assertion_pq pins the ML-DSA-65 key it names; the agent's key list
 *     then names both keys.
 *   - After that, its Ed25519 assertion alone is refused (PQ_SIGNATURE_REQUIRED), and an assertion_pq
 *     made with another key is refused (PQ_SIGNATURE_INVALID), while a refused exchange spends nothing:
 *     the same assertion then passes with its own assertion_pq.
 *   - The token minted on the hybrid path is an agent's token and nothing more: an operator route
 *     refuses it (403).
 *   - The owner's rekey gives the agent a new Ed25519 key and clears the ML-DSA-65 pin of the old one
 *     (Core 2026-12 PQ-10; routes/agents/rekey.ts).
 *   The agent record is written to the node's storage as enrolment writes it (identityVersion 2, its
 *   Ed25519 key pinned), so the exchange runs through the real route over HTTP without a tunnel.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-pqc-agent-keys
 * @version-history
 *   v1.1.0 — 2026-12-03 — The rekey clears the pin (PQ-10); red before routes/agents/rekey.ts cleared it.
 *   v1.0.0 — 2026-12-03 — Initial (wish-core-a-key-names-its-algorithm-and-the-node-signs-with-hybri).
 */
import type { Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { CompactSign, importJWK } from 'jose';
import { test, assert, expectRefusal, finish, BASE } from './helpers/harness.js';
import { bootNode, setupOperator, auth, type NodeState } from './helpers/federation-two-node.js';
import { suitePort } from './helpers/free-port.js';
import { generateKeyPair } from '../src/auth/keypair.js';
import { deriveNodeMlDsaKey, mlDsaJws } from '../src/auth/node-pq-key.js';

const stamp = Date.now().toString(36);
const NODE_ID = `aimeat-pqag-${stamp}`;
const KEY_GRANT = 'urn:aimeat:params:oauth:grant-type:agent-key';

let N!: NodeState;
const servers: Server[] = [];
let gaii = '';
let ed!: { publicKey: string; privateKey: string };
let mine!: ReturnType<typeof deriveNodeMlDsaKey>;
let other!: ReturnType<typeof deriveNodeMlDsaKey>;

/** A fresh EdDSA assertion for the agent, signed with its Ed25519 key. */
async function assertion(): Promise<string> {
  const x = Buffer.from(ed.publicKey, 'base64').toString('base64url');
  const d = Buffer.from(ed.privateKey, 'base64').toString('base64url');
  const key = await importJWK({ kty: 'OKP', crv: 'Ed25519', x, d }, 'EdDSA');
  const now = Math.floor(Date.now() / 1000);
  const claims = { sub: gaii, aud: NODE_ID, iat: now, exp: now + 60, jti: randomUUID() };
  return new CompactSign(new TextEncoder().encode(JSON.stringify(claims))).setProtectedHeader({ alg: 'EdDSA' }).sign(key);
}
const pqOf = (key: typeof mine, a: string) => mlDsaJws(key, { pub: key.publicJwk.pub }, a.split('.')[1]);

async function exchange(body: Record<string, unknown>): Promise<{ status: number; body: any }> {
  const res = await fetch(`${N.baseUrl}/v1/agents/v2/token`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ grant_type: KEY_GRANT, ...body }) });
  return { status: res.status, body: await res.json() };
}

console.log('\n=== A v2 agent\'s post-quantum token exchange ===\n');

try {
  await test('a node with an owner and a v2 agent whose Ed25519 key is pinned', async () => {
    N = await bootNode(suitePort(31900, BASE), NODE_ID);
    servers.push(N.server);
    await setupOperator(N, `pqag${stamp}`);
    ed = await generateKeyPair();
    mine = deriveNodeMlDsaKey(ed.privateKey);
    other = deriveNodeMlDsaKey((await generateKeyPair()).privateKey);
    gaii = `pqbot#${N.ownerName}@${NODE_ID}`;
    const now = new Date().toISOString();
    await N.storage.createAgent({
      name: 'pqbot', owner: N.ownerName, gaii, publicKey: ed.publicKey, trustScore: 50, morselBalance: 0,
      capabilities: [], defaultScopes: ['memory:read'], createdAt: now, lastSeen: now, identityVersion: 2, enrolledAt: now,
    } as never);
    const back = await N.storage.getAgent(gaii);
    assert(back?.identityVersion === 2 && back.publicKey === ed.publicKey, 'the agent is a v2 agent with its key pinned');
  });

  await test('before any pin, the Ed25519 assertion alone still gets a token', async () => {
    const r = await exchange({ assertion: await assertion() });
    assert(r.status === 200 && typeof r.body.access_token === 'string', `Ed25519 only, nothing pinned: ${r.status} ${JSON.stringify(r.body?.error)}`);
    assert((await N.storage.getAgent(gaii))?.pqPublicKey == null, 'nothing was pinned by an exchange without assertion_pq');
  });

  await test('the first exchange with assertion_pq pins the ML-DSA-65 key it names', async () => {
    const a = await assertion();
    const r = await exchange({ assertion: a, assertion_pq: pqOf(mine, a) });
    assert(r.status === 200, `hybrid: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const rec = await N.storage.getAgent(gaii);
    assert(rec?.pqPublicKey === mine.publicKey && typeof rec.pqPinnedAt === 'string', 'the agent\'s ML-DSA-65 key is pinned');
  });

  await test('REFUSED: after the pin, the Ed25519 assertion alone', async () => {
    const r = await exchange({ assertion: await assertion() });
    assert(r.status === 401, `Ed25519 only after the pin: ${r.status}`);
    expectRefusal(r, 401, 'PQ_SIGNATURE_REQUIRED');
  });

  await test('REFUSED: an assertion_pq made with another key; the refused assertion is not spent', async () => {
    const a = await assertion();
    const r = await exchange({ assertion: a, assertion_pq: pqOf(other, a) });
    assert(r.status === 401, `another key's assertion_pq: ${r.status}`);
    expectRefusal(r, 401, 'PQ_SIGNATURE_INVALID');
    const again = await exchange({ assertion: a, assertion_pq: pqOf(mine, a) });
    assert(again.status === 200, `the same assertion with its own assertion_pq: ${again.status} ${JSON.stringify(again.body?.error)}`);
  });

  await test('REFUSED: the token from the hybrid path is an agent\'s, and an operator route refuses it', async () => {
    const a = await assertion();
    const r = await exchange({ assertion: a, assertion_pq: pqOf(mine, a) });
    assert(r.status === 200, `hybrid: ${r.status}`);
    const admin = await N.json('/v1/admin/config', { headers: auth(r.body.access_token) });
    assert(admin.status === 403, `an agent token on an operator route: ${admin.status}`);
    expectRefusal(admin, 403);
  });

  await test('the owner\'s rekey gives the agent a new Ed25519 key and clears its ML-DSA-65 pin (PQ-10)', async () => {
    const r = await N.json(`/v1/agents/${encodeURIComponent(gaii)}/rekey`, { method: 'POST', headers: auth(N.ownerToken) });
    assert(r.status === 200, `rekey: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const rec = await N.storage.getAgent(gaii);
    assert(rec?.publicKey !== ed.publicKey, 'the agent has a new Ed25519 key');
    assert(rec?.pqPublicKey == null && rec?.pqPinnedAt == null, `the pin of the old key is cleared: ${rec?.pqPublicKey ? 'still pinned' : 'cleared'}`);
  });
} finally {
  for (const s of servers) await new Promise<void>(r => s.close(() => r()));
}

finish();
