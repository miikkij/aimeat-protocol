/**
 * @file test/unit/late-enrolment.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A move to a key whose connector answers after the press gave up. The press waits less than
 *   the enrolment grant lives, so the connector can still finish the move, and what it finishes carries the
 *   facts of the press: the new key stands on the access token whose session pressed, or on none, and a move
 *   the operator pressed is on the person's account history. The real migrate, move, operator and enrol
 *   routes, with cards signed by a real key; only the connector's socket is a stub. On SQLite, and on
 *   PostgreSQL when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/late-enrolment.test.ts
 *   PostgreSQL too: node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/late-enrolment.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 73, F-0137bd5d27 and the mark of a press).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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
import { moveOwnerAgentsToKey } from '../../src/services/operator/owner-connector.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { revokePatAndChildren } from '../../src/services/owner/access-token.js';
import { hashToken } from '../../src/services/owner/session.js';
import { nodeContext, provideNodeService } from '../../src/services/node/context.js';

requirePostgresWhenAsked('late-enrolment');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const BASE_URL = 'https://node.example.test';
const config = { ...loadConfig().config, nodeId: NODE, baseUrl: BASE_URL, agentOperatorAnchors: true } as AimeatConfig;

interface Offer { grant_id: string; agents: Array<{ name: string; gaii: string }> }
/** The offers the connector got, and whether it answers while the press waits. */
const offers: Offer[] = [];
let answers = false;
let submit: ((offer: Offer) => Promise<unknown>) | null = null;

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
      offers.push(call.input);
      if (!answers) throw Object.assign(new Error('timeout'), { code: 'ECOSYSTEM_TIMEOUT' });
      await submit!(call.input);
      return { ok: true, result: {} };
    },
  } as never);
}, 60_000);
afterAll(async () => {
  provideNodeService('tunnel', tunnelBefore);
  for (const s of servers) { s.closeAllConnections(); await new Promise(r => s.close(r)); }
});
beforeEach(() => { offers.length = 0; answers = false; submit = null; });

/** The node's agent routes over HTTP, for whoever `x-as` names; the session itself is not under test. */
async function serve(s: TestStorage): Promise<(path: string, as: Record<string, unknown>, body: unknown) => Promise<{ status: number; body: { data?: { moved?: string[] } }; refusal: string }>> {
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
    // Only the refusal goes into an assertion's message: an accepted enrolment answers with credentials.
    const answer = await res.json() as { data?: { moved?: string[] }; error?: unknown };
    return { status: res.status, body: answer, refusal: JSON.stringify(answer.error ?? null) };
  };
}

/** The connector's half: a key per offered agent, a signed card, and the submission. */
function connectorOf(p: People, post: Awaited<ReturnType<typeof serve>>) {
  return async (offer: Offer) => {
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
    return post('/v1/agents/v2/enrol', { sub: p.scout, owner: p.alice, roles: ['agent'], scopes: ['agent:write'] }, { grant_id: offer.grant_id, cards });
  };
}

async function setup(s: TestStorage) {
  const p = await people(s);
  const post = await serve(s);
  const enrol = connectorOf(p, post);
  submit = enrol;
  const inPerson = { sub: p.alice, owner: p.alice, roles: ['owner'], scopes: [] };
  const token = async () => {
    const id = randomUUID();
    await s.createPat({ id, tokenHash: hashToken(`aimeat_pat_${randomUUID()}`), label: 'laptop', owner: p.alice, scopes: [], grantOwner: true,
      grantOperator: false, readOwnerData: false, gaii: p.aliceGhii, createdAt: now(), expiresAt: null, lastUsedAt: null, revoked: false, parentId: null } as never);
    return { id, session: { ...inPerson, via: 'pat', pat: id } };
  };
  const operator = `bob${randomUUID().slice(0, 8)}`;
  const byOperator = () => moveOwnerAgentsToKey({ config, storage: s }, { operatorGhii: `${operator}@${NODE}`, actorGaii: `ops#${operator}@${NODE}` }, p.alice, { agents: ['star'] });
  const acted = async () => (await s.listAccountEvents({ ownerGhii: p.aliceGhii, limit: 50 } as never)).filter(e => e.kind === 'operator_acted');
  const star = async () => (await s.getAgent(p.star))!;
  return { p, post, enrol, inPerson, token, operator, byOperator, acted, star };
}
const migrate = '/v1/agents/v2/migrate';

describe.each(names)('%s: a move to a key that the connector finishes after the press gave up', name => {
  it('stands on the token whose session pressed, so revoking the token ends the key', async () => {
    const s = storageOf(name);
    const t = await setup(s);
    const pat = await t.token();
    expect((await t.post(migrate, pat.session, { agents: ['star'] })).status).toBe(502);
    expect((await t.star()).approvedByPat ?? null).toBeNull(); // the key it still has is not this press's

    const late = await t.enrol(offers[0]!);
    expect(late.status, late.refusal).toBe(200);
    const moved = await t.star();
    expect({ version: moved.identityVersion, mark: moved.approvedByPat }).toEqual({ version: 2, mark: pat.id });

    await revokePatAndChildren(s, pat.id, t.p.alice);
    expect((await t.star()).publicKey).not.toBe(moved.publicKey);
  });

  it('is refused when the token was revoked before the connector finished', async () => {
    const s = storageOf(name);
    const t = await setup(s);
    const pat = await t.token();
    await t.post(migrate, pat.session, { agents: ['star'] });
    await revokePatAndChildren(s, pat.id, t.p.alice);
    const late = await t.enrol(offers[0]!);
    expect(late.status, late.refusal).toBe(422);
    expect((await t.star()).publicKey).toBe('pk');
  });

  it('stands on no token when the person pressed in person', async () => {
    const s = storageOf(name);
    const t = await setup(s);
    const earlier = await t.token();
    await s.updateAgent(t.p.star, { approvedByPat: earlier.id });
    await t.post(migrate, t.inPerson, { agents: ['star'] });
    expect((await t.star()).approvedByPat).toBe(earlier.id);
    expect((await t.enrol(offers[0]!)).status).toBe(200);
    expect((await t.star()).approvedByPat ?? null).toBeNull();
  });

  it('of an agent sent to another connector stands on the token too', async () => {
    const s = storageOf(name);
    const t = await setup(s);
    await s.updateAgent(t.p.star, { identityVersion: 2, enrolledAt: now(), runMode: 'spawn' } as never);
    const pat = await t.token();
    const pressed = await t.post('/v1/agents/v2/agents/star/move', pat.session, { install_id: 'laptop' });
    expect(pressed.status, pressed.refusal).toBe(502);
    expect((await t.star()).approvedByPat ?? null).toBeNull();
    const late = await t.enrol(offers[0]!);
    expect(late.status, late.refusal).toBe(200);
    expect((await t.star()).approvedByPat).toBe(pat.id);
  });

  it('is on the person\'s history when the operator pressed, once, and names who did', async () => {
    const s = storageOf(name);
    const t = await setup(s);
    expect((await t.byOperator()).status).toBe(502);
    expect(await t.acted()).toEqual([]); // nothing has changed yet
    expect((await t.enrol(offers[0]!)).status).toBe(200);
    const events = await t.acted();
    expect(events.map(e => ({ actor: e.actorGaii, subject: e.subject, data: e.data }))).toEqual([{
      actor: `ops#${t.operator}@${NODE}`, subject: 'star',
      data: expect.objectContaining({ operator: `${t.operator}@${NODE}`, area: 'connector', action: 'migrate', agents: 'star' }),
    }]);
  });

  it('is not possible after the operator who pressed erased their account, and nothing names them', async () => {
    const s = storageOf(name);
    const t = await setup(s);
    const at = now();
    await s.createOwner({ name: t.operator, displayName: 'Bob', publicKey: 'pk', roles: ['owner'], createdAt: at });
    await s.createGHII({ ghii: `${t.operator}@${NODE}`, username: t.operator, nodeId: NODE, ownerName: t.operator, displayName: 'Bob', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
    await s.createAgent({ name: 'ops', owner: t.operator, gaii: `ops#${t.operator}@${NODE}`, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: ['*'], createdAt: at, lastSeen: at } as never);
    await t.byOperator();
    await eraseOwner(s, NODE, t.operator, { nodeId: NODE } as AimeatConfig);
    expect(await s.getAgentEnrolmentGrant(offers[0]!.grant_id)).toBeNull();
  });
});

describe.each(names)('%s: a move the connector finishes while the press waits (use kept)', name => {
  it('moves the agent for the person, on the pressing token or on none', async () => {
    const s = storageOf(name);
    const t = await setup(s);
    answers = true;
    const pat = await t.token();
    const r = await t.post(migrate, pat.session, { agents: ['star'] });
    expect({ status: r.status, moved: r.body.data?.moved }).toEqual({ status: 200, moved: ['star'] });
    expect((await t.star()).approvedByPat).toBe(pat.id);
    expect(await t.acted()).toEqual([]); // the person's own move is not an operator's act
  });

  it('moves the agent for the operator and records it once', async () => {
    const s = storageOf(name);
    const t = await setup(s);
    answers = true;
    const r = await t.byOperator();
    expect({ status: r.status, moved: (r.body as { data?: { moved?: string[] } }).data?.moved }).toEqual({ status: 200, moved: ['star'] });
    expect((await t.acted()).map(e => e.subject)).toEqual(['star']);
    expect((await t.star()).approvedByPat ?? null).toBeNull();
  });
});
