/**
 * @file test/unit/waiting-agent-mark.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A waiting agent (no key yet) sent to a connector by a session on an access token. The
 *   connector enrols the agent, and its answer to the press does not arrive in time. The key the grant gave
 *   stands on that access token, so the failed press must not take the token's mark off the agent again:
 *   revoking the token ends the key. The real move and enrol routes with a card signed by a real key; only
 *   the connector's socket is a stub. On SQLite, and on PostgreSQL when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/waiting-agent-mark.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review portion 73, change proof of the mark of a press).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express, { type Router } from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { CompactSign, exportJWK, generateKeyPair as joseKeyPair, calculateJwkThumbprint, importJWK } from 'jose';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, NODE, now, type People, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { agentsV2Router } from '../../src/routes/agents-v2.js';
import { revokePatAndChildren } from '../../src/services/owner/access-token.js';
import { hashToken } from '../../src/services/owner/session.js';
import { nodeContext, provideNodeService } from '../../src/services/node/context.js';

requirePostgresWhenAsked('waiting-agent-mark');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const BASE_URL = 'https://node.example.test';
const config = { ...loadConfig().config, nodeId: NODE, baseUrl: BASE_URL } as AimeatConfig;

interface Offer { grant_id: string; agents: Array<{ name: string; gaii: string }> }
/** What the connector does with an offer; `answerLost` drops its answer after it has done it. */
let connector: ((offer: Offer) => Promise<number>) | null = null;
let answerLost = false;
let enrolStatus = 0;

const servers: http.Server[] = [];
const tunnelBefore = nodeContext().tunnel;
beforeAll(async () => {
  const kp = await generateKeyPair();
  await initNodeKeys(kp.publicKey, kp.privateKey);
  provideNodeService('tunnel', {
    isOnline: () => true,
    isConnected: () => true,
    closeForGaii: () => undefined,
    daemonsForOwner: (owner: string) => [{ installId: 'laptop', principals: [`scout#${owner}@${NODE}`], runModes: ['resident', 'spawn'], name: 'laptop', features: [] }],
    invokeOnPrincipal: async (_target: string, call: { input: Offer }) => {
      enrolStatus = await connector!(call.input);
      if (answerLost) throw Object.assign(new Error('timeout'), { code: 'ECOSYSTEM_TIMEOUT' });
      return { ok: true, result: {} };
    },
  } as never);
}, 60_000);
afterAll(async () => {
  provideNodeService('tunnel', tunnelBefore);
  for (const s of servers) { s.closeAllConnections(); await new Promise(r => s.close(r)); }
});

type Post = (path: string, as: Record<string, unknown>, body: unknown) => Promise<{ status: number; refusal: string }>;
async function serve(s: TestStorage): Promise<Post> {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as unknown as { auth: unknown }).auth = JSON.parse(String(req.headers['x-as'])); next(); });
  app.use(agentsV2Router(config, s) as Router);
  const server = await new Promise<http.Server>(r => { const l = app.listen(0, '127.0.0.1', () => r(l)); });
  servers.push(server);
  return async (path, as, body) => {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer stub', 'x-as': JSON.stringify(as) }, body: JSON.stringify(body),
    });
    const answer = await res.json() as { error?: unknown };
    return { status: res.status, refusal: JSON.stringify(answer.error ?? null) };
  };
}

/** The connector's half: a key per offered agent, a signed card, and the submission. */
const enrolWith = (p: People, post: Post) => async (offer: Offer): Promise<number> => {
  const cards = await Promise.all(offer.agents.map(async a => {
    const jwk = await exportJWK((await joseKeyPair('EdDSA', { crv: 'Ed25519', extractable: true })).privateKey);
    const kid = await calculateJwkThumbprint({ kty: 'OKP', crv: 'Ed25519', x: jwk.x! }, 'sha256');
    const at = `${BASE_URL}/v1/agents/${encodeURIComponent(a.gaii)}`;
    const card = {
      spec: 'aimeat.agent-card/v1', gaii: a.gaii, name: a.name, owner: p.alice, node: NODE, displayName: a.name, description: '',
      runtime: { platform: 'unit-test' }, runMode: 'spawn', skills: [], modalities: ['text'], requestedScopes: [],
      publicKey: { kty: 'OKP', crv: 'Ed25519', x: jwk.x, kid }, cardUri: `${at}/card`, jwksUri: `${at}/jwks.json`, issuedAt: now(),
    };
    return new CompactSign(new TextEncoder().encode(JSON.stringify(card))).setProtectedHeader({ alg: 'EdDSA', kid })
      .sign(await importJWK({ kty: 'OKP', crv: 'Ed25519', d: jwk.d, x: jwk.x } as never, 'EdDSA'));
  }));
  return (await post('/v1/agents/v2/enrol', { sub: p.scout, owner: p.alice, roles: ['agent'], scopes: ['agent:write'] }, { grant_id: offer.grant_id, cards })).status;
};

/** A waiting agent, sent to the connector `laptop` by a session on a new access token. */
async function sentByToken(s: TestStorage, lost: boolean) {
  const p = await people(s);
  const post = await serve(s);
  connector = enrolWith(p, post);
  answerLost = lost;
  enrolStatus = 0;
  await s.updateAgent(p.star, { identityVersion: 2, enrolledAt: null, runMode: 'spawn' } as never);
  const id = randomUUID();
  await s.createPat({ id, tokenHash: hashToken(`aimeat_pat_${randomUUID()}`), label: 'laptop', owner: p.alice, scopes: [], grantOwner: true,
    grantOperator: false, readOwnerData: false, gaii: p.aliceGhii, createdAt: now(), expiresAt: null, lastUsedAt: null, revoked: false, parentId: null } as never);
  const pressed = await post('/v1/agents/v2/agents/star/move', { sub: p.alice, owner: p.alice, roles: ['owner'], scopes: [], via: 'pat', pat: id }, { install_id: 'laptop' });
  return { p, pat: id, pressed, star: (await s.getAgent(p.star))! };
}

describe.each(names)('%s: a waiting agent whose connector enrolled it', name => {
  it('USE KEPT: with the answer in time, the key stands on the pressing token', async () => {
    const s = storageOf(name);
    const t = await sentByToken(s, false);
    expect([t.pressed.status, enrolStatus], t.pressed.refusal).toEqual([200, 200]);
    expect(!!t.star.enrolledAt).toBe(true);
    expect(t.star.approvedByPat).toBe(t.pat);
  });

  it('with the answer lost, the key stands on the pressing token too, and revoking the token ends it', async () => {
    const s = storageOf(name);
    const t = await sentByToken(s, true);
    expect([t.pressed.status, enrolStatus], t.pressed.refusal).toEqual([502, 200]);
    expect(!!t.star.enrolledAt).toBe(true); // the connector holds the key the grant gave
    await revokePatAndChildren(s, t.pat, t.p.alice);
    const after = (await s.getAgent(t.p.star))!;
    expect({ keyEnded: after.publicKey !== t.star.publicKey, mark: t.star.approvedByPat }).toEqual({ keyEnded: true, mark: t.pat });
  });
});
