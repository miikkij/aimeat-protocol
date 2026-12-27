/**
 * @file test/unit/rights-beside-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A write that gives a right or stores a credential, beside the erasure of an account it
 *   names (security review portion 58, C1 and C2). The writers are data: each one is sent while alice's
 *   erasure is not committed yet, and held open right before its insert while the erasure runs. After it
 *   the name is registered again, and nothing of the write is there. The same writes with no erasure
 *   store their row, also inside an open transaction. On SQLite and, when DATABASE_URL is set, on
 *   PostgreSQL. The first interleaving is PostgreSQL's alone: on SQLite nothing runs beside a transaction.
 * @usage cd aimeat && pnpm exec vitest run test/unit/rights-beside-erasure.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, holdFirst, settledOrWaiting, now, NODE, type People, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { putOwnerSecret } from '../../src/services/secret/vault.js';
import { grantConsent } from '../../src/services/consent/write.js';
import { addSharingGroupMember, createSharingGroup } from '../../src/services/sharing-groups/sharing-group-members.js';
import { createShare as createGroupShare } from '../../src/services/sharing-groups/group-shares.js';
import { createShare as createSecretShare } from '../../src/services/secret-shares/service.js';
import { registerDeviceKey } from '../../src/services/secret-shares/device-keys.js';
import { setBoardMembers } from '../../src/services/boards/write.js';
import { joinOrganism } from '../../src/services/organism/lifecycle.js';
import { fileJoinRequest } from '../../src/services/organism-join-requests/requests.js';
import { attachOrganismAgent } from '../../src/services/organism-agents/attach.js';
import { receivingDevices, registerDevice } from '../../src/services/notifications/push-devices.js';
import { setPushTarget } from '../../src/services/agent/v2-messaging-ops.js';
import { ensureChatAgent } from '../../src/services/chat/agent.js';
import { issueLoginLink } from '../../src/services/sign-in-mail/login-link.js';
import { attachCredential } from '../../src/services/connections/attach.js';
import { buildOutboundProviders } from '../../src/services/connections/providers.js';
import { getEncryptionKey } from '../../src/services/encryption.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { attachMcpServer } from '../../src/services/mcp-client/registry.js';
import { finishMcpOAuth, startMcpOAuth } from '../../src/services/mcp-client/oauth.js';
import { bindingHash } from '../../src/services/oauth/round-secrets.js';
import { setupAnonymousIdentity } from '../../src/server-bootstrap/anonymous-identity.js';

process.env.AIMEAT_ALLOW_PRIVATE_EGRESS = 'true';
requirePostgresWhenAsked('rights-beside-erasure');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

let provider: Server;
let config: AimeatConfig;
let far = '';
/** What happens while the far side's token endpoint is being asked. */
let duringExchange: () => Promise<void> = async () => undefined;
beforeAll(async () => {
  // The far side of a supplied credential, which answers one session, and of an MCP server's OAuth sign-in.
  provider = createServer((req, res) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const path = req.url ?? '/';
      const answer: unknown = path.startsWith('/.well-known/oauth-protected-resource') ? { resource: `${far}/mcp`, authorization_servers: [far] }
        : path.startsWith('/.well-known/') ? {
          issuer: far, authorization_endpoint: `${far}/authorize`, token_endpoint: `${far}/token`, registration_endpoint: `${far}/register`,
          response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'],
          code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['client_secret_post'],
        }
          : path === '/register' ? { ...JSON.parse(Buffer.concat(chunks).toString('utf8')) as object, client_id: 'client', client_secret: 'secret' }
            : path === '/token' ? { access_token: 'token', refresh_token: 'refresh', token_type: 'Bearer', expires_in: 3600 }
              : { accessJwt: 'access', refreshJwt: 'refresh', did: `did:${randomUUID()}`, handle: 'alice' };
      if (path === '/token') await duringExchange();
      res.writeHead(path === '/register' ? 201 : 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(answer));
    })();
  });
  await new Promise<void>(r => provider.listen(0, '127.0.0.1', r));
  far = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
  config = {
    ...loadConfig().config, nodeId: NODE, encryptionKey: 'ab'.repeat(32), connectionsEnabled: true, connectFakeBaseUrl: far,
  };
});
afterAll(() => new Promise<void>(r => provider.close(() => r())));

const person = (name: string) => ({ sub: name, owner: name, roles: ['owner'], scopes: [] as string[] });
const callerOf = (s: TestStorage, name: string) => callerFromAuth(person(name), NODE, s);

async function organism(s: TestStorage, p: People, joinPolicy: string, members: string[]): Promise<string> {
  const id = randomUUID();
  await s.createOrganism({
    id, name: 'Works', description: 'x', type: 'project', interests: [], creatorGhii: p.bob, createdBy: p.bob, owners: [p.bob],
    admins: [p.bob], members: [p.bob, ...members], agentGaiis: [], boardId: `org-${id}`, joinPolicy, maxMembers: 10, visibility: 'public',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
    memoryNamespace: `organism.${id}`, createdAt: now(), updatedAt: now(),
  } as never);
  for (const [name, role] of [[p.bob, 'creator'], ...members.map(m => [m, 'member'])]) {
    await s.createMembership({ id: randomUUID(), organismId: id, ghii: name, role, status: 'active', joinedAt: now() } as never);
  }
  return id;
}

interface Writer {
  /** The storage method that makes the row. */
  stores: keyof TestStorage & string;
  /** What has to be there first; its answer is passed on. */
  before?: (s: TestStorage, p: People) => Promise<string>;
  /** Alice is a party of every one of these writes. */
  send: (s: TestStorage, p: People, ref: string) => Promise<unknown>;
  /** What the write left for whoever has alice's name. */
  left: (s: TestStorage, p: People, ref: string) => Promise<unknown[]>;
}
const some = (row: unknown): unknown[] => (row ? [row] : []);
const consent = (s: TestStorage, from: string, to: string) => grantConsent({ storage: s, config }, { ownerGaii: from, scopes: [], roles: ['owner'] },
  { recipient: to, dataPattern: 'notes.*', purpose: 'reading together', scope: 'local' });
const link = async (s: TestStorage, p: People) => issueLoginLink(s, config, (await s.getGHII(p.aliceGhii))!, 'alice@example.org', 60_000);

/** A server of the node that each person signs in to, and alice's round there: "<server id> <state>". */
async function signInRound(s: TestStorage, p: People): Promise<string> {
  const at = now();
  const server = {
    id: randomUUID(), slug: `jira-${randomUUID().slice(0, 8)}`, title: 'Jira', description: '', ownership: 'node', ownerGhii: null,
    organismId: null, ws: null, createdBy: p.bobGhii, transport: { kind: 'http', url: `${far}/mcp` }, auth: 'per-user-oauth', credential: null,
    credentialShape: null, expiresAt: null, providerClientId: null, callerIdentity: 'per-user-oauth', exposure: 'gateway', toolCache: [],
    toolCacheHash: '', lastListedAt: null, availability: 'all-owners', allowlist: [], price: null,
    directory: { listed: false, visibility: 'private', tags: [] }, enabled: true, status: 'active', lastOkAt: null, lastError: null,
    createdAt: at, updatedAt: at,
  } as const;
  await s.createMcpServer(server as never);
  const round = await startMcpOAuth({ storage: s, config, server: server as never, ownerGhii: p.aliceGhii, personal: true, bindBrowser: () => bindingHash('browser') });
  if (!round.ok) throw new Error(round.message);
  return `${server.id} ${round.state}`;
}
const finishSignIn = (s: TestStorage, ref: string) =>
  finishMcpOAuth({ storage: s, config, state: ref.split(' ')[1]!, code: 'code', binding: 'browser', roundAdmits: async () => true });
const signedIn = async (s: TestStorage, p: People, ref: string) => some(await s.getMcpUserCredential(ref.split(' ')[0]!, p.aliceGhii));

const WRITERS: Record<string, Writer> = {
  'an agent': {
    stores: 'createAgent',
    send: (s, p) => ensureChatAgent(s, config, p.alice),
    left: async (s, p) => (await s.getAgentsByOwner(p.alice)).filter(a => a.name !== 'star' && a.name !== 'scout'),
  },
  'a secret': {
    stores: 'setSecret',
    send: (s, p) => putOwnerSecret(s, config, p.aliceGhii, 'API_KEY', 'value'),
    left: (s, p) => s.listSecrets(p.aliceGhii),
  },
  'a connected account': {
    stores: 'createConnection',
    send: (s, p) => attachCredential({ config, storage: s, providers: buildOutboundProviders(config), key: getEncryptionKey(config)! },
      { principal: p.aliceGhii, provider: 'fake-static', mode: 'personal', fields: { identifier: 'alice', password: 'pw' } }),
    left: (s, p) => s.listConnections({ principal: p.aliceGhii }),
  },
  'a consent alice gives': {
    stores: 'createConsent',
    send: (s, p) => consent(s, p.aliceGhii, p.bobGhii),
    left: (s, p) => s.listConsents(p.aliceGhii),
  },
  'a consent alice gets': {
    stores: 'createConsent',
    send: (s, p) => consent(s, p.bobGhii, p.aliceGhii),
    // The erasure keeps bob's row, revoked: it is his record of what he gave.
    left: async (s, p) => (await s.listConsents(p.bobGhii)).filter(c => c.recipient === p.aliceGhii && c.status === 'active'),
  },
  'a sharing group of alice': {
    stores: 'createSharingGroup',
    send: (s, p) => createSharingGroup({ storage: s, config }, p.aliceGhii, { name: 'Friends', members: [{ identifier: p.bobGhii, identifier_type: 'ghii' }] }),
    left: (s, p) => s.listSharingGroups(p.aliceGhii),
  },
  'a key space alice shares with a group': {
    stores: 'createGroupShare',
    before: async (s, p) => (await s.createSharingGroup({
      id: randomUUID(), name: 'Friends', ownerGaii: p.aliceGhii, members: [], defaultPermissions: ['read'], createdAt: now(), updatedAt: now(),
    } as never)).id,
    send: (s, p, groupId) => createGroupShare({ storage: s, newId: randomUUID, now },
      { ownerGaii: p.aliceGhii, scopes: [], roles: ['owner'], principal: p.aliceGhii }, { groupId, keyPattern: 'notes.*' } as never),
    left: (s, p) => s.listGroupSharesByOwner(p.aliceGhii),
  },
  'a place in a sharing group of bob': {
    stores: 'changeSharingGroupMembers',
    before: async (s, p) => (await s.createSharingGroup({
      id: randomUUID(), name: 'Friends', ownerGaii: p.bobGhii, members: [], defaultPermissions: ['read'], createdAt: now(), updatedAt: now(),
    } as never)).id,
    send: (s, p, groupId) => addSharingGroupMember({ storage: s, config }, p.bobGhii, groupId, { identifier: p.aliceGhii, identifier_type: 'ghii' }),
    left: async (s, p, groupId) => (await s.getSharingGroup(groupId))!.members.filter(m => m.identifier === p.aliceGhii),
  },
  'a place on a board of bob': {
    stores: 'changeBoardMembers',
    before: async (s, p) => (await s.createBoard({ id: `board-${randomUUID()}`, name: 'Talk', visibility: 'shared', ownerGaii: p.bobGhii, allowedGaiis: [], createdAt: now() })).id,
    send: async (s, p, id) => setBoardMembers({ storage: s, config }, (await s.getBoard(id))!, { add: [p.aliceGhii] }),
    left: async (s, p, id) => ((await s.getBoard(id))!.allowedGaiis ?? []).filter(g => g === p.aliceGhii),
  },
  'an agent on an organism\'s list': {
    stores: 'changeOrganismAgents',
    before: (s, p) => organism(s, p, 'open', [p.alice]),
    send: (s, p, organismId) => attachOrganismAgent(s, config, { organismId, callerOwner: p.alice, mayActAsPerson: true, agentGaii: p.scout }),
    left: async (s, p, id) => (await s.getOrganism(id))!.agentGaiis.filter(g => g === p.scout),
  },
  'a membership': {
    stores: 'createMembership',
    before: (s, p) => organism(s, p, 'open', []),
    send: async (s, p, id) => joinOrganism({ storage: s, config }, (await s.getOrganism(id))!, p.alice),
    left: async (s, p, id) => some(await s.getMembership(id, p.alice)),
  },
  'a join request': {
    stores: 'createJoinRequest',
    before: (s, p) => organism(s, p, 'approval_required', []),
    send: async (s, p, id) => fileJoinRequest({ storage: s, config } as never, (await s.getOrganism(id))!, p.alice, {}),
    left: async (s, p, id) => (await s.listJoinRequests(id)).filter(r => r.ghii === p.alice),
  },
  'a push device': {
    stores: 'createPushSubscription',
    send: (s, p) => registerDevice(s, { ownerName: p.alice, endpoint: `https://push.example/${randomUUID()}`, keys: { p256dh: 'p', auth: 'a' }, createdAt: now(), lastUsedAt: null } as never),
    left: (s, p) => s.listPushSubscriptionsByOwner(p.alice),
  },
  'a delivery target': {
    stores: 'upsertAgentV2PushConfig',
    send: (s, p) => setPushTarget(s, config, person(p.alice) as never, { url: 'https://93.184.216.34/hook', principal: p.scout }),
    left: (s, p) => s.listAgentV2PushConfigs(p.alice),
  },
  'a secret shared with alice': {
    stores: 'createSecretShare',
    send: (s, p) => createSecretShare({ storage: s, config }, callerOf(s, p.bob), { name: 'KEY', content: 'value', recipients: { people: [p.aliceGhii] } }),
    left: (s, p) => s.listSecretSharesForMember(p.aliceGhii, 'pickup'),
  },
  'a vault device key': {
    stores: 'putVaultDeviceKey',
    send: (s, p) => registerDeviceKey({ storage: s, config }, callerOf(s, p.alice), { public_key: generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' }) }),
    left: (s, p) => s.listVaultDeviceKeys(p.aliceGhii),
  },
  'a sign-in link': {
    stores: 'createEmailVerification',
    send: (s, p) => link(s, p),
    left: async (s, p) => some(await s.getActiveEmailVerification(p.alice, 'login')),
  },
  'an MCP server': {
    stores: 'createMcpServer',
    send: (s, p) => attachMcpServer({
      storage: s, config, ownerGhii: p.aliceGhii, createdBy: p.aliceGhii, slug: 'jira', title: 'Jira',
      transport: { kind: 'http', url: `${far}/mcp` }, deferCredential: true,
    }),
    left: async (s, p) => some(await s.findMcpServerBySlug('jira', 'owner', p.aliceGhii)),
  },
  'a sign-in at a shared MCP server': {
    stores: 'putMcpUserCredential',
    before: signInRound,
    send: (s, _p, ref) => finishSignIn(s, ref),
    left: signedIn,
  },
};
const each = Object.entries(WRITERS);

const register = async (s: TestStorage, name: string): Promise<void> => {
  const at = now();
  await s.createOwner({ name, displayName: 'Dave', publicKey: 'pk2', roles: ['owner'], createdAt: at });
  await s.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: 'Dave', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
};
const answerOf = (work: Promise<unknown>) => work.then(v => v, (e: { code?: string }) => ({ thrown: e.code ?? String(e) }));

describe.each(names)('a right or a credential beside an account erasure: %s', which => {
  beforeEach(() => setThisNodeId(NODE));

  it.runIf(which !== 'sqlite').each(each)('%s sent before the erasure commits is refused, and the next holder of the name has none', async (_what, w) => {
    const s = storageOf(which);
    const p = await people(s);
    const ref = await w.before?.(s, p) ?? '';
    // The erasure has cleared every table and is not committed: alice is there for every other connection.
    const held = holdFirst(s, 'deleteOwner', 'after', a => a[0] === p.alice);
    const erasing = eraseOwner(s, NODE, p.alice, config);
    await held.began;
    const sending = answerOf(w.send(s, p, ref));
    await settledOrWaiting(sending);
    held.release();
    const [, answer] = await Promise.all([erasing, sending]);
    held.restore();
    await register(s, p.alice);
    expect({ answer, left: await w.left(s, p, ref) }).toEqual({ answer: { thrown: 'ACCOUNT_GONE' }, left: [] });
  }, 60_000);

  it('a sign-in whose account is erased, and its name registered again, while the far side answers is not the new holder\'s', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const ref = await signInRound(s, p);
    duringExchange = async () => { await eraseOwner(s, NODE, p.alice, config); await register(s, p.alice); };
    const answer = await answerOf(finishSignIn(s, ref));
    duringExchange = async () => undefined;
    expect({ answer, left: await signedIn(s, p, ref) }).toEqual({ answer: { thrown: 'ACCOUNT_GONE' }, left: [] });
  }, 60_000);

  it.each(each)('%s held right before its insert while the erasure runs is not there for the next holder', async (_what, w) => {
    const s = storageOf(which);
    const p = await people(s);
    const ref = await w.before?.(s, p) ?? '';
    const held = holdFirst(s, w.stores);
    const sending = answerOf(w.send(s, p, ref));
    // An answer before the insert means that the fixture was refused, and the test proves nothing.
    expect(await Promise.race([held.began.then(() => 'inserting'), sending])).toBe('inserting');
    const erasing = eraseOwner(s, NODE, p.alice, config);
    await settledOrWaiting(erasing);
    held.release();
    await Promise.all([erasing, sending]);
    held.restore();
    await register(s, p.alice);
    expect(await w.left(s, p, ref)).toEqual([]);
  }, 60_000);

  it.each(each)('%s is stored when nobody is erased, also inside an open transaction', async (_what, w) => {
    const s = storageOf(which);
    const p = await people(s);
    const ref = await w.before?.(s, p) ?? '';
    await w.send(s, p, ref);
    expect(await w.left(s, p, ref)).toHaveLength(1);
    const q = await people(s);
    const ref2 = await w.before?.(s, q) ?? '';
    await s.transaction(() => w.send(s, q, ref2));
    expect(await w.left(s, q, ref2)).toHaveLength(1);
  }, 60_000);

  // Who can act here without an ordinary account: a visitor from another node (also as a route composes
  // it, with this node's id behind it), the node's shared anonymous identity, and a person whose profile
  // is deleted alone. The hold refuses none of them.
  const tag = (): string => randomUUID().slice(0, 8);
  const ACTORS: Record<string, (s: TestStorage) => Promise<string>> = {
    'a visitor from another node': async () => `dave${tag()}@their-node-001`,
    'a visitor as a route composes the name': async () => `dave${tag()}@their-node-001@${NODE}`,
    'the shared anonymous identity': async s => { await setupAnonymousIdentity(config, s); return `anonymous@${NODE}`; },
    'the shared anonymous agent': async s => { await setupAnonymousIdentity(config, s); return `shared#anonymous@${NODE}`; },
    'a person with no profile': async s => { const p = await people(s); await s.deleteGHII(p.aliceGhii); return p.aliceGhii; },
  };
  it.each(Object.entries(ACTORS))('%s attaches a server, signs in at a shared one and keeps a secret', async (_who, actor) => {
    const s = storageOf(which);
    const as = await actor(s);
    const slug = `s-${tag()}`;
    await attachMcpServer({
      storage: s, config, ownerGhii: as, createdBy: as, slug, title: 'Jira', transport: { kind: 'http', url: `${far}/mcp` }, deferCredential: true,
    });
    expect(await s.findMcpServerBySlug(slug, 'owner', as)).toBeTruthy();
    const round = await signInRound(s, { ...await people(s), aliceGhii: as });
    expect(await answerOf(finishSignIn(s, round))).toMatchObject({ ok: true, personalFor: as });
    expect(await s.getMcpUserCredential(round.split(' ')[0]!, as)).toBeTruthy();
    expect(await putOwnerSecret(s, config, as, `KEY_${tag().toUpperCase()}`, 'value')).toMatchObject({ ok: true });
  }, 60_000);

  it('a write inside a transaction that fails goes with it', async () => {
    const s = storageOf(which);
    const p = await people(s);
    await expect(s.transaction(async () => { await consent(s, p.aliceGhii, p.bobGhii); throw new Error('undone'); })).rejects.toThrow('undone');
    expect(await s.listConsents(p.aliceGhii)).toEqual([]);
  });

  it('a device registered for an earlier account of the name gets nothing and is removed; the person\'s own stays', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const device = (endpoint: string, createdAt: string) => ({ ownerName: p.alice, endpoint, keys: { p256dh: 'p', auth: 'a' }, createdAt, lastUsedAt: null });
    const old = `https://push.example/${randomUUID()}`, own = `https://push.example/${randomUUID()}`;
    const earlier = new Date(Date.now() - 3_600_000).toISOString();
    await s.createPushSubscription(device(old, earlier) as never);
    await registerDevice(s, device(own, now()) as never);
    expect((await receivingDevices(s, p.alice)).map(d => d.endpoint)).toEqual([own]);
    expect((await s.listPushSubscriptionsByOwner(p.alice)).map(d => d.endpoint)).toEqual([own]);
    // The same browser registers for the account that has the name now: it is theirs.
    await s.createPushSubscription(device(old, earlier) as never);
    await registerDevice(s, device(old, now()) as never);
    expect((await receivingDevices(s, p.alice)).map(d => d.endpoint).sort()).toEqual([old, own].sort());
  });

  it('an agent stored with no permissions is read as one that holds none', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const agent = (name: string, defaultScopes?: string[]) => ({
      name, owner: p.alice, gaii: `${name}#${p.aliceGhii}`, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], createdAt: now(), lastSeen: now(),
      ...(defaultScopes ? { defaultScopes } : {}),
    });
    await s.createAgent(agent('empty', []) as never);
    await s.createAgent(agent('unset') as never);
    expect((await s.getAgent(`empty#${p.aliceGhii}`))!.defaultScopes).toEqual([]);
    expect((await s.getAgent(`unset#${p.aliceGhii}`))!.defaultScopes).toBeUndefined();
    expect((await s.getAgent(p.scout))!.defaultScopes).toEqual(['memory:read']);
  });

  it('a profile update stores and clears its annotation', async () => {
    const s = storageOf(which);
    const p = await people(s);
    await s.updateGHII(p.aliceGhii, { semantic: { type: 'Person' } as never });
    expect((await s.getGHII(p.aliceGhii))!.semantic).toEqual({ type: 'Person' });
    await s.updateGHII(p.aliceGhii, { semantic: null });
    expect((await s.getGHII(p.aliceGhii))!.semantic).toBeUndefined();
  });

  it('a connection is deleted inside an open transaction', async () => {
    const s = storageOf(which);
    const p = await people(s);
    await WRITERS['a connected account']!.send(s, p, '');
    const [c] = await s.listConnections({ principal: p.aliceGhii });
    await s.transaction(() => s.deleteConnection(c!.id));
    expect(await s.listConnections({ principal: p.aliceGhii })).toEqual([]);
  });
});
