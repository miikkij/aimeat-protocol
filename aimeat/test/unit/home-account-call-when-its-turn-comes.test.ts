/**
 * @file test/unit/home-account-call-when-its-turn-comes.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A forwarded call that waits for its turn here, and one that would make the account's first agent
 *   for a home agent (services/federation-acts/act.ts). A home computer's call runs within what the person allows
 *   when the call runs, not when it arrived; an account that has its full number of agents answers the reason and
 *   what to do. The joining, the permission, the check of the signed call and the storage are the real ones; the
 *   tool is a stand-in that writes down what it was called with.
 * @usage cd aimeat && pnpm exec vitest run test/unit/home-account-call-when-its-turn-comes.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial.
 */
import { randomBytes } from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { initNodeKeys, verifyJWT } from '../../src/auth/jwt.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { CallerContext } from '../../src/services/caller-context.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { deriveTierFlags } from '../../src/services/federation-record/tiers.js';
import { accountRequestText, encodeAccountRequest } from '../../src/services/home-link-record/account-contract.js';
import type { HomeAccountRights } from '../../src/services/home-link-record/account-rights.js';
import { encodeJoinRequest, joinRequestText } from '../../src/services/home-link-record/contract.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

const ONLINE = 'aimeat-harbour';
const HOME = 'carols-laptop';
const VISIT = 'aimeat-pier';
const CAROL = `carol@${ONLINE}`;
const CAROL_HOME = `carol@${HOME}`;
const MADE = '2026-01-01T00:00:00.000Z';
const ALL: HomeAccountRights = { write: true, notes: true, messages: true };

/** Each tool call that ran, with the words of its token. A test holds the tool with `gate`. */
const ran: Array<{ tool: string; scopes: string[] }> = [];
let gate: Promise<void> = Promise.resolve();
vi.mock('../../src/services/node/invoke.js', async (orig) => ({
  ...(await orig<object>()),
  invokeNodeCapability: async (_config: unknown, args: { id: string; bearer: string }) => {
    ran.push({ tool: args.id, scopes: (await verifyJWT(args.bearer))!.scopes });
    await gate;
    return { ok: true, capability: args.id, result: { done: args.id }, duration_ms: 1 };
  },
}));

const { memberActRefusal, runMemberAct } = await import('../../src/services/federation-acts/act.js');
const { actSignedFields, inputHash, receiptValid } = await import('../../src/services/federation/member-act/wire.js');
type ActBody = import('../../src/services/federation/member-act/wire.js').ActBody;
const { signRequestWithKey } = await import('../../src/services/signed-node-request.js');
const { approveHomeComputer } = await import('../../src/services/home-link/ops.js');
const { approveHomeAccount, endHomeAccount, setHomeAccountRights } = await import('../../src/services/home-link/account-access.js');

let st: Storage;
let config: AimeatConfig;
let peers: Map<string, PeerInfo>;
let home: { publicKey: string; privateKey: string };
let node: { publicKey: string; privateKey: string };

beforeAll(async () => {
  node = await generateKeyPair();
  await initNodeKeys(node.publicKey, node.privateKey);
  setThisNodeId(ONLINE);
  home = await generateKeyPair();
});

const carol = { isPerson: true, via: 'session', kind: 'owner', visitor: false, anonymous: false, owner: 'carol', ownerGhii: CAROL } as unknown as CallerContext;
const hub = () => ({ config, storage: st, peers }) as unknown as Parameters<typeof approveHomeAccount>[0];

beforeEach(async () => {
  ran.length = 0;
  gate = Promise.resolve();
  st = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: ONLINE, baseUrl: 'https://harbour.example', homeComputersEnabled: true, homeComputersAccountAccess: true, homeComputersMaxPerAccount: 0, agentsMaxPerAccount: 0 } as AimeatConfig;
  peers = new Map();
  await st.setNodeKey(node.publicKey, node.privateKey);
  const at = new Date(Date.now() - 60_000).toISOString();
  await st.createOwner({ name: 'carol', displayName: 'Carol', publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
  await st.createGHII({ ghii: CAROL, username: 'carol', nodeId: ONLINE, ownerName: 'carol', displayName: 'Carol', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
  await st.createAgent({ name: 'claude', owner: 'carol', gaii: `claude#${CAROL}`, displayName: 'Claude', description: '', capabilities: [], publicKey: '', defaultScopes: ['memory:read'], trustScore: 50, morselBalance: 0, createdAt: at, lastSeen: at, tags: [] } as never);

  const join = { to: ONLINE, node_id: HOME, public_key: home.publicKey, name: 'Laptop', at: new Date().toISOString() };
  expect(await approveHomeComputer(hub(), carol, encodeJoinRequest({ ...join, signature: await sign(home.privateKey, joinRequestText(join)) }))).toMatchObject({ ok: true, status: 201 });
  peers.set(HOME, { ...(await st.getFederationPeer(HOME))!, status: 'active' } as PeerInfo);
  const ask = { to: ONLINE, node_id: HOME, ghii: CAROL_HOME, created_at: MADE, at: new Date().toISOString() };
  expect(await approveHomeAccount(hub(), carol, encodeAccountRequest({ ...ask, signature: await sign(home.privateKey, accountRequestText(ask)) }), ALL)).toMatchObject({ ok: true, status: 201 });
});

/** One call of a home agent, checked on arrival as the endpoint does. */
async function arrives(tool: string, agent = `claude#${CAROL_HOME}`) {
  const body: ActBody = { request_id: `fa-${randomBytes(12).toString('hex')}`, ghii: CAROL_HOME, agent, scopes: ['*'], tool, input: {}, ghii_created_at: MADE };
  const checked = await memberActRefusal({ config, storage: st, peers }, await signRequestWithKey(home.privateKey, HOME, ONLINE, actSignedFields(body)), body);
  if (!checked.ok) throw new Error(`refused on arrival: ${JSON.stringify(checked)}`);
  return checked.act;
}
const run = (act: Awaited<ReturnType<typeof arrives>>) => runMemberAct({ config, storage: st }, act);
/** Hold the tool until the answer is called. */
const hold = (): (() => void) => { let open = () => {}; gate = new Promise(r => { open = r; }); return open; };
const until = async (is: () => boolean): Promise<void> => { for (let i = 0; i < 400 && !is(); i++) await new Promise(r => { setTimeout(r, 10); }); };
const computerId = async (): Promise<string> => {
  const { homeComputers } = await import('../../src/services/home-link-record/store.js');
  return (await homeComputers(st).list(CAROL))[0].value.id;
};

describe('a home computer\'s call that waits for its turn', () => {
  it('does not run when the person ended the permission meanwhile, and the refusal goes home signed', async () => {
    const [first, second] = [await arrives('aimeat_organism_list'), await arrives('aimeat_dm_send_as_owner')];
    const open = hold();
    const one = run(first);
    await until(() => ran.length === 1);
    const two = run(second);
    expect(await endHomeAccount(hub(), carol, await computerId())).toMatchObject({ ok: true });
    open();
    expect(await one).toMatchObject({ ok: true, status: 200 });
    const refused = await two;
    expect(refused).toMatchObject({ ok: false, status: 403, error: { code: 'HOME_ACCOUNT_NOT_CONNECTED' } });
    expect(await receiptValid(node.publicKey, refused.receipt, { request_id: second.body.request_id, node: ONLINE, home: HOME, result: refused.error })).toBe(true);
    expect(refused.receipt.result_hash).toBe(inputHash(refused.error));
    expect(ran.map(r => r.tool)).toEqual(['aimeat_organism_list']);
  });

  it('runs within the rights the person has left on: a right turned off meanwhile is refused, and its words leave the token', async () => {
    const calls = [await arrives('aimeat_organism_list'), await arrives('aimeat_dm_send_as_owner'), await arrives('aimeat_workspace_read')];
    const open = hold();
    const one = run(calls[0]);
    await until(() => ran.length === 1);
    const [two, three] = [run(calls[1]), run(calls[2])];
    expect(await setHomeAccountRights(hub(), carol, await computerId(), { ...ALL, messages: false })).toMatchObject({ ok: true });
    open();
    await one;
    expect(await two).toMatchObject({ ok: false, status: 403, error: { code: 'HOME_ACCOUNT_RIGHT_OFF' } });
    expect(await three).toMatchObject({ ok: true });
    expect(ran.map(r => r.tool)).toEqual(['aimeat_organism_list', 'aimeat_workspace_read']);
    expect(ran[0].scopes).toContain('messages:send-as-owner');
    expect(ran[1].scopes).not.toContain('messages:send-as-owner');
    expect(ran[1].scopes).toContain('organism:read');
  });

  it('runs, with every other call sent at the same moment, while the permission holds', async () => {
    const calls = await Promise.all(['aimeat_organism_list', 'aimeat_dm_send_as_owner', 'aimeat_memory_read', 'aimeat_workspace_write'].map(t => arrives(t)));
    const out = await Promise.all(calls.map(run));
    expect(out.map(o => o.ok)).toEqual([true, true, true, true]);
    expect(ran).toHaveLength(4);
    expect(ran.every(r => r.scopes.includes('messages:send-as-owner'))).toBe(true);
  });
});

describe('an account that has as many agents as it may have', () => {
  const full = (more: Partial<AimeatConfig> = {}) => { config = { ...config, agentsMaxPerAccount: 1, ...more }; };

  it('answers the home agent\'s first call with the limit and what to do, and makes no agent', async () => {
    full();
    const act = await arrives('aimeat_organism_list');
    const out = await run(act);
    expect(out).toMatchObject({ ok: false, status: 409, error: { code: 'AGENT_LIMIT', message: expect.stringContaining('Remove one you no longer need') } });
    expect(await receiptValid(node.publicKey, out.receipt, { request_id: act.body.request_id, node: ONLINE, home: HOME, result: out.error })).toBe(true);
    expect(ran).toEqual([]);
    expect((await st.getAgentsByOwner('carol')).map(a => a.name)).toEqual(['claude']);
  });

  it('answers a member account\'s first call the same way', async () => {
    full();
    const peer = { nodeId: VISIT, url: 'https://pier.example', status: 'active', publicKey: home.publicKey, ...deriveTierFlags('member'), tier: 'member' } as unknown as PeerInfo;
    const body: ActBody = { request_id: `fa-${randomBytes(12).toString('hex')}`, ghii: `carol@${VISIT}`, agent: `claude#carol@${VISIT}`, scopes: ['organism:read'], tool: 'aimeat_organism_list', input: {} };
    const out = await run({ body, peer, account: { name: 'carol', ghii: CAROL }, homeSignature: 'sig' });
    expect(out).toMatchObject({ ok: false, status: 409, error: { code: 'AGENT_LIMIT' } });
    expect(ran).toEqual([]);
  });

  it('goes on running the calls of a home agent that has its agent here already', async () => {
    expect(await run(await arrives('aimeat_organism_list'))).toMatchObject({ ok: true });
    full();
    expect(await run(await arrives('aimeat_workspace_read'))).toMatchObject({ ok: true });
    expect(ran.map(r => r.tool)).toEqual(['aimeat_organism_list', 'aimeat_workspace_read']);
  });
});
