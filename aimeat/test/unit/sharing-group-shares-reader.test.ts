/**
 * @file test/unit/sharing-group-shares-reader.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a sharing group's reader sees of a share, who reads one group's shares, and two
 *   changes of one group at once, through the real routes (routes/sharing-groups.ts), the real MCP tool
 *   (mcp/sharing-groups.ts) and the services on real storage.
 *
 *   F-598250ef6e: a member reads the owner's note and the principal that made the share on GET
 *   /v1/shares/incoming, GET /v1/groups/:id/shares and aimeat_share_list incoming. The note is the
 *   owner's own ("not shown to the reader", storage/types GroupShareRecord).
 *   F-bf2f13f229: GET /v1/groups/:id/shares answered a member whose read permission the owner turned
 *   off, and an owner's agent without consent:groups (ruling 2026-11-13, services/sharing-groups/reach.ts).
 *   C8 (coherence review m10): an add and a remove of two members at once each wrote the whole member
 *   list from their own read, so the removed member came back.
 *   C7 (kept by the developer's decision of 2026-12-14): an owner's agent without consent:groups lists
 *   the owner's outgoing shares on GET /v1/shares; the test holds that use.
 *
 *   FAIL FIRST, 2026-12-14: against the source before this change, the note tests (incoming, group
 *   shares, MCP), the muted member, the owner's agent without consent:groups and the race were red.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sharing-group-shares-reader.test.ts
 * @version-history
 *   2026-12-25 — The people of the group have an account; no case changed.
 *   2026-12-14 — C7 kept by the developer's decision: the case holds today's use instead of stating
 *     the alternative.
 *   2026-12-14 — Initial (security review m10, F-598250ef6e, F-bf2f13f229, C7, C8).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { randomUUID } from 'node:crypto';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { sharingGroupsRouter } from '../../src/routes/sharing-groups.js';
import { registerSharingGroupTools } from '../../src/mcp/sharing-groups.js';
import { agentSessionCaller } from '../../src/services/caller-context.js';
import { addSharingGroupMember, removeSharingGroupMember } from '../../src/services/sharing-groups/sharing-group-members.js';
import { standingAccount } from '../helpers/standing-account.js';

requirePostgresWhenAsked('sharing-group-shares-reader');

const NODE = 'grp-reader-node';
const config = { nodeId: NODE, consentEnabled: true } as unknown as AimeatConfig;
const names = ['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])];
const providers = new Map<string, Storage & { close(): void | Promise<void> }>();

beforeAll(async () => {
  for (const name of names) providers.set(name, await createStorage({
    provider: name === 'sqlite' ? 'sqlite' : 'postgres-kysely', sqlitePath: ':memory:', dbUrl: process.env.DATABASE_URL,
  }) as Storage & { close(): void | Promise<void> });
}, 60_000);
afterAll(async () => { for (const s of providers.values()) await s.close(); });

type Auth = { sub: string; owner: string; roles: string[]; scopes: string[] };
const person = (name: string): Auth => ({ sub: name, owner: name, roles: ['owner'], scopes: [] });
const agent = (name: string, owner: string, scopes: string[]): Auth => ({ sub: `${name}#${owner}@${NODE}`, owner, roles: ['agent'], scopes });

/** The router on its own server; the caller is set per request from the `x-test-as` header. */
function serve(storage: Storage, auths: Map<string, Auth>): { url: string; server: Server } {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const as = req.header('x-test-as');
    if (as) (req as unknown as { auth: Auth }).auth = auths.get(as)!;
    next();
  });
  app.use(sharingGroupsRouter(config, storage));
  const server = app.listen(0);
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}

describe.each(names)('%s', (provider) => {
  const tag = randomUUID().slice(0, 8);
  const alice = `alice${tag}`, bob = `bob${tag}`, dave = `dave${tag}`;
  const ALICE = `${alice}@${NODE}`, BOB = `${bob}@${NODE}`, DAVE = `${dave}@${NODE}`;
  const auths = new Map<string, Auth>([
    ['alice', person(alice)],
    ['alice-agent-plain', agent('plain', alice, ['memory:read'])],
    ['alice-agent-groups', agent('grp', alice, ['memory:read', 'consent:groups'])],
    ['bob', person(bob)],
    ['bob-agent', agent('helper', bob, ['memory:read'])],
    ['dave', person(dave)],
  ]);
  let storage: Storage;
  let url = '';
  let server: Server;
  let groupId = '';
  let liveShare = '';
  let pastShare = '';

  const get = async (path: string, as: string) => {
    const r = await fetch(`${url}${path}`, { headers: { 'x-test-as': as } });
    return { status: r.status, body: await r.json() as { data?: { shares?: Array<Record<string, unknown>> }; error?: { code: string; message: string } } };
  };

  beforeAll(async () => {
    storage = providers.get(provider)!;
    for (const name of [alice, bob, dave]) await standingAccount(storage, name);
    ({ url, server } = serve(storage, auths));
    groupId = randomUUID();
    const now = new Date().toISOString();
    await storage.createSharingGroup({
      id: groupId, name: 'Deliveries', ownerGaii: ALICE, defaultPermissions: { read: true, write: false },
      members: [
        { identifier: BOB, identifierType: 'ghii', permissions: { read: true, write: false }, addedAt: now, addedBy: ALICE },
        { identifier: DAVE, identifierType: 'ghii', permissions: { read: false, write: false }, addedAt: now, addedBy: ALICE },
      ],
      createdAt: now, updatedAt: now,
    } as never);
    liveShare = randomUUID();
    pastShare = randomUUID();
    await storage.createGroupShare({ id: liveShare, groupId, ownerGaii: ALICE, keyPattern: 'deliveries.abc.**', note: 'stop when the contract ends', createdAt: now, createdBy: `grp#${alice}@${NODE}` });
    await storage.createGroupShare({ id: pastShare, groupId, ownerGaii: ALICE, keyPattern: 'deliveries.old.**', note: 'old', createdAt: now, createdBy: ALICE, expiresAt: new Date(Date.now() - 60_000).toISOString() });
  });
  afterAll(() => { server?.close(); });

  // ── F-598250ef6e: the owner's fields stay with the owner ──

  it('a member reads the share on GET /v1/shares/incoming without the owner\'s note and creating principal', async () => {
    const r = await get('/v1/shares/incoming', 'bob');
    const share = r.body.data!.shares!.find(s => s.id === liveShare)!;
    expect(share.key_pattern).toBe('deliveries.abc.**');
    expect({ note: share.note, created_by: share.created_by }).toEqual({ note: null, created_by: null });
  });

  it('a member reads the group\'s live shares on GET /v1/groups/:id/shares without the owner\'s fields', async () => {
    const r = await get(`/v1/groups/${groupId}/shares`, 'bob');
    expect(r.status).toBe(200);
    const ids = r.body.data!.shares!.map(s => s.id);
    expect(ids).toEqual([liveShare]);
    expect({ note: r.body.data!.shares![0].note, created_by: r.body.data!.shares![0].created_by }).toEqual({ note: null, created_by: null });
  });

  it('aimeat_share_list incoming answers the member\'s agent without the owner\'s note', async () => {
    const tools = new Map<string, (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>>();
    const mcp = { registerTool: (name: string, _def: unknown, fn: never) => { tools.set(name, fn); } };
    const gaii = `helper#${bob}@${NODE}`;
    registerSharingGroupTools(mcp as never, storage, config, () => gaii, () => undefined, () => undefined, [],
      () => agentSessionCaller(gaii, bob, ['memory:read'], NODE, storage));
    const out = JSON.parse((await tools.get('aimeat_share_list')!({ direction: 'incoming' })).content[0].text) as { shares: Array<Record<string, unknown>> };
    const share = out.shares.find(s => s.id === liveShare)!;
    expect(share.key_pattern).toBe('deliveries.abc.**');
    expect(share.note).toBeNull();
  });

  // Use kept: the owner and the owner's agents read their own shares whole.
  it('the owner and the owner\'s agent with consent:groups read every share with its note', async () => {
    const out = await get('/v1/shares', 'alice');
    const own = out.body.data!.shares!.find(s => s.id === liveShare)!;
    expect({ note: own.note, created_by: own.created_by }).toEqual({ note: 'stop when the contract ends', created_by: `grp#${alice}@${NODE}` });
    for (const as of ['alice', 'alice-agent-groups']) {
      const r = await get(`/v1/groups/${groupId}/shares`, as);
      expect(r.status, as).toBe(200);
      expect(r.body.data!.shares!.map(s => s.id).sort(), as).toEqual([liveShare, pastShare].sort());
      expect(r.body.data!.shares!.find(s => s.id === liveShare)!.note, as).toBe('stop when the contract ends');
    }
  });

  // Use kept: a member reads through its own agent, which acts for the member.
  it('the member\'s agent lists the share incoming and reads the group\'s shares', async () => {
    const inc = await get('/v1/shares/incoming', 'bob-agent');
    expect(inc.body.data!.shares!.some(s => s.id === liveShare)).toBe(true);
    const r = await get(`/v1/groups/${groupId}/shares`, 'bob-agent');
    expect(r.status).toBe(200);
    expect(r.body.data!.shares!.map(s => s.id)).toEqual([liveShare]);
  });

  // ── F-bf2f13f229: the same rule as the other read paths ──

  it('a member whose read permission is off is refused the group\'s shares, as the incoming list shows none', async () => {
    const r = await get(`/v1/groups/${groupId}/shares`, 'dave');
    expect(r.status).toBe(403);
    expect(r.body.error?.code).toBe('ACCESS_DENIED');
    const inc = await get('/v1/shares/incoming', 'dave');
    expect(inc.body.data!.shares).toEqual([]);
  });

  it('an owner\'s agent without consent:groups is refused the owner\'s group shares and told the permission', async () => {
    const r = await get(`/v1/groups/${groupId}/shares`, 'alice-agent-plain');
    expect(r.status).toBe(403);
    expect(r.body.error?.code).toBe('SCOPE_DENIED');
    expect(r.body.error?.message).toContain('consent:groups');
    // The group itself is refused to it the same way (GET /v1/groups/:id, ruling 2026-11-13).
    expect((await get(`/v1/groups/${groupId}`, 'alice-agent-plain')).status).toBe(403);
  });

  // ── C7, kept by the developer's decision of 2026-12-14: GET /v1/shares lists the owner's own
  // outgoing shares to the owner's agent without consent:groups. ──
  it('C7 (kept): an owner\'s agent without consent:groups lists the owner\'s outgoing shares', async () => {
    const r = await get('/v1/shares', 'alice-agent-plain');
    expect(r.status).toBe(200);
  });

  // ── C8: two changes of one group at once ──

  it('an add and a remove of two members at the same moment both stay', async () => {
    const id = randomUUID();
    const now = new Date().toISOString();
    await storage.createSharingGroup({
      id, name: 'Race', ownerGaii: ALICE, defaultPermissions: { read: true, write: false },
      members: [{ identifier: BOB, identifierType: 'ghii', permissions: { read: true, write: false }, addedAt: now, addedBy: ALICE }],
      createdAt: now, updatedAt: now,
    } as never);
    // The add reads the group, then waits until the remove has read it too: the interleaving two
    // requests from two surfaces produce.
    let addRead!: () => void;
    const addHasRead = new Promise<void>(r => { addRead = r; });
    let reads = 0;
    const slow = new Proxy(storage, {
      get(target, prop, recv) {
        const v = Reflect.get(target, prop, recv);
        if (prop === 'getSharingGroup') {
          return async (gid: string) => {
            const g = await (v as Storage['getSharingGroup']).call(target, gid);
            if (gid === id && ++reads === 1) { addRead(); await new Promise(r => setTimeout(r, 50)); }
            return g;
          };
        }
        return typeof v === 'function' ? v.bind(target) : v;
      },
    }) as Storage;
    const deps = { storage: slow, config };
    const adding = addSharingGroupMember(deps, ALICE, id, { identifier: DAVE, identifier_type: 'ghii' });
    await addHasRead;
    const removing = removeSharingGroupMember(deps, ALICE, id, BOB);
    const [added, removed] = await Promise.all([adding, removing]);
    expect(added.ok && removed.ok).toBe(true);
    const members = (await storage.getSharingGroup(id))!.members.map(m => m.identifier);
    expect(members).toEqual([DAVE]);
  });
});
