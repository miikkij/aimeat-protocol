/**
 * @file test/unit/network-member-request.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A member's request to the hub of its network (security review portion 47): a membership that
 *   ran out reads nothing more, and passes only where a member leaves or renews; the request is bound to its
 *   method, path and body beside the signature every version sends, and required from a member that sent
 *   it in the last day; the code of a person's own node carries the fingerprint of the hub's key, as an operator's does.
 *   A member with a storage of its own sends real requests; only the network between the two is replaced.
 * @usage cd aimeat && pnpm exec vitest run test/unit/network-member-request.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

interface Call { method: string; url: string; headers: Record<string, string>; body?: string }
/** The requests the member sent; each is answered as by a hub that is away, unless a test says otherwise. */
const calls: Call[] = [];
let answer: ((c: Call) => { status: number; json: unknown } | null) | null = null;
vi.mock('../../src/utils/peer-fetch-named.js', async () => ({ peerFetchNamed: (await import('../../src/utils/peer-fetch.js')).peerFetch }));
vi.mock('../../src/utils/peer-fetch.js', () => ({
  PEER_ANSWER_MAX_BYTES: 4 * 1024 * 1024,
  peerFetch: vi.fn(async (url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) => {
    const c: Call = { method: init.method ?? 'GET', url, headers: Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])), ...(init.body !== undefined ? { body: init.body } : {}) };
    calls.push(c);
    const a = answer?.(c);
    return a ? { ok: true, ...a } : { ok: false, reason: 'unreachable', message: 'no answer' };
  }),
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { requestContext } from '../../src/utils/request-context.js';
import { signNodeRequest } from '../../src/services/signed-node-request.js';
import { createNetwork, getHubNetwork, issueCredential, NETWORK_GAII, renewCredential, saveMembership, setHubOwnNodes, type HubNetwork, type Membership } from '../../src/services/federation/network/store.js';
import { defaultRoles, hubKeyFingerprint } from '../../src/services/federation/network/documents.js';
import { memberRequestRefusal } from '../../src/services/federation/network/hub-requests.js';
import { leaveNetwork, renewOwnCredential, syncMemberships } from '../../src/services/federation/network/member.js';
import { networkDirectory } from '../../src/services/federation/network/directory.js';
import { tellMoved } from '../../src/services/federation/network/agreement-handover.js';
import { askHub } from '../../src/services/federation/network/internal/hub-lookup.js';
import { ownNodeCode } from '../../src/services/federation/network/own-nodes.js';

const NET = 'neth'; const HUB = 'aimeat-req-hub'; const S = 'aimeat-req-s';
const hubCfg = { nodeId: HUB, baseUrl: 'https://hub.test' };
const config = { nodeId: S, baseUrl: 'https://s.test', federationTimeoutMs: 1000 } as unknown as AimeatConfig;
let hub: Storage; let s: Storage; let hubPub = ''; let sPub = ''; let m: Membership;
const deps = () => ({ storage: s, config, peers: new Map<string, PeerInfo>() });

beforeEach(async () => {
  calls.length = 0; answer = null;
  const make = async () => {
    const st = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
    const kp = await generateKeyPair();
    await st.setNodeKey(kp.publicKey, kp.privateKey);
    return { st, pub: kp.publicKey };
  };
  ({ st: hub, pub: hubPub } = await make());
  ({ st: s, pub: sPub } = await make());
  await createNetwork(hub, hubCfg, { id: NET, name: 'H', createdBy: 'alice', roles: defaultRoles() });
  m = await admit();
}, 30_000);

/** The hub admits S (again), and S keeps the membership. */
async function admit(): Promise<Membership> {
  const out = await issueCredential(hub, hubCfg, NET, { nodeId: S, nodeUrl: 'https://s.test', publicKey: sPub, role: 'sisainen' });
  const n = (await getHubNetwork(hub, NET))!;
  return saveMembership(s, {
    network: NET, hub: HUB, hubUrl: 'https://hub.test', hubPublicKey: hubPub, role: 'sisainen', serial: out.member.serial, expiresAt: out.member.expiresAt, credential: out.credential,
    rulesVersion: n.rulesVersion, rules: n.rules, revocationsVersion: n.revocationsVersion, revocations: n.revocations, joinedAt: new Date().toISOString(),
  });
}
/** Change the hub's record of the network as if time had passed. */
async function rewrite(change: (n: HubNetwork) => HubNetwork): Promise<void> {
  const [rec] = (await hub.listMemory(NETWORK_GAII, {})).filter(r => (r.value as HubNetwork | null)?.id === NET && Array.isArray((r.value as HubNetwork).members));
  await hub.setMemory({ ...rec, value: change(rec.value as HubNetwork), version: rec.version + 1 });
}
const ranOut = () => rewrite(n => ({ ...n, members: n.members.map(x => ({ ...x, expiresAt: new Date(Date.now() - 1000).toISOString() })) }));

/** `c` as it arrives at the hub, with what a party on the way changed. */
async function arrive(c: Call, change: Partial<Call> = {}, opts?: { expired?: true }) {
  const at = { ...c, ...change };
  const originalUrl = at.url.replace('https://hub.test', '');
  const view = { method: at.method, originalUrl, headers: at.headers, ...(at.body !== undefined ? { rawBody: Buffer.from(at.body, 'utf8') } : {}) };
  return requestContext.run({ signedRequest: () => view }, () => memberRequestRefusal(hub, hubCfg, undefined, NET, at.headers, opts));
}
const codeOf = (out: { ok: boolean } & Partial<{ code: string }>): string => (out.ok ? 'ok' : out.code!);
/** S's request for the network's documents, as its sync round sends it. */
async function documentsRequest(): Promise<Call> {
  calls.length = 0;
  await syncMemberships(deps());
  return calls.find(c => c.url.includes('/documents'))!;
}
/** The same request as a member of an older version sends it: the one signature, over the network's name. */
const olderRequest = async (path: string, method = 'GET', body?: string): Promise<Call> =>
  ({ method, url: `https://hub.test/v1/federation/networks/${NET}/${path}`, headers: await signNodeRequest(s, config, HUB, { network: NET }), ...(body !== undefined ? { body } : {}) });

describe('a membership that ran out', () => {
  it('ATTACK: reads no documents and no directory any more', async () => {
    expect(codeOf(await arrive(await documentsRequest()))).toBe('ok');
    await ranOut();
    expect(await arrive(await olderRequest('documents'))).toMatchObject({ ok: false, status: 403, code: 'NOT_A_MEMBER' });
    expect(await arrive(await documentsRequest())).toMatchObject({ ok: false, status: 403, code: 'NOT_A_MEMBER' });
  });

  it('still leaves the network, and is answered at a renewal as before', async () => {
    await ranOut();
    expect(await arrive(await olderRequest('leave', 'POST', '{}'), {}, { expired: true })).toMatchObject({ ok: true, member: { nodeId: S } });
    // The renewal itself refuses it (store.ts renewCredential): a member that ran out joins with a new code.
    await expect(renewCredential(hub, hubCfg, NET, S, sPub)).rejects.toMatchObject({ code: 'NOT_A_MEMBER' });
  });

  it('a withdrawn one passes nowhere', async () => {
    await rewrite(n => ({ ...n, members: n.members.map(x => ({ ...x, revokedAt: new Date().toISOString() })) }));
    expect(codeOf(await arrive(await olderRequest('leave', 'POST', '{}'), {}, { expired: true }))).toBe('NOT_A_MEMBER');
  });

  it('a member that renewed is read by its newest credential', async () => {
    const renewed = await renewCredential(hub, hubCfg, NET, S, sPub);
    const out = await arrive(await olderRequest('documents'));
    expect(out.ok && out.member.serial).toBe(renewed.member.serial);
  });
});

describe('the request a member signs is that request only', () => {
  it('ATTACK: a read turned into a leave, or sent with another query or body, is refused', async () => {
    const read = await documentsRequest();
    const net = `https://hub.test/v1/federation/networks/${NET}`;
    expect(codeOf(await arrive(read, { method: 'POST', url: `${net}/leave`, body: JSON.stringify({ network: NET }) }, { expired: true }))).toBe('INVALID_REQUEST_SIGNATURE');
    expect(codeOf(await arrive(read, { url: `${net}/directory` }))).toBe('INVALID_REQUEST_SIGNATURE');
    expect(codeOf(await arrive(read, { url: `${net}/documents?rules_version=0&revocations_version=0` }))).toBe('INVALID_REQUEST_SIGNATURE');
    calls.length = 0;
    answer = c => (c.url.includes('/documents') ? { status: 200, json: { data: {} } } : null);
    await syncMemberships(deps());
    const directory = calls.find(c => c.method === 'POST' && c.url.endsWith('/directory'))!;
    expect(codeOf(await arrive(directory, { body: JSON.stringify({ network: NET, capabilities: [{ id: 'x' }] }) }))).toBe('INVALID_REQUEST_SIGNATURE');
    // None of these used up the real request.
    expect(codeOf(await arrive(read))).toBe('ok');
    expect(codeOf(await arrive(directory))).toBe('ok');
  });

  it('every request of a member reaches its hub: the designed use of each', async () => {
    answer = c => (c.url.includes('/documents') ? { status: 200, json: { data: { held: [{ id: 'e1', network: NET, held_at: new Date().toISOString(), envelope: {} }] } } } : null);
    await syncMemberships({ ...deps(), receiveHeld: async () => ({ status: 200 }) });
    await renewOwnCredential(deps(), m);
    await networkDirectory({ storage: s, config });
    await askHub({ storage: s, config }, m, 'aimeat-other');
    await tellMoved(deps(), m, 'nett');
    await leaveNetwork(deps(), NET, HUB);
    const paths = calls.map(c => `${c.method} ${c.url.replace(`https://hub.test/v1/federation/networks/${NET}/`, '').split('?')[0]}`);
    expect(paths).toEqual(['GET documents', 'POST held/ack', 'POST directory', 'POST renew', 'GET directory', 'GET members/aimeat-other', 'POST moved', 'POST leave']);
    for (const c of calls) {
      expect(c.headers['x-request-signature'], c.url).toBeTruthy();
      expect(codeOf(await arrive(c)), c.url).toBe('ok');
    }
  });

  it('a hub behind a path prefix reads the same path', async () => {
    const read = await documentsRequest();
    expect(codeOf(await arrive(read, { url: read.url.replace('https://hub.test/', 'https://hub.test/node/') }))).toBe('ok');
  });

  it('a member of an older version, which sends the one signature, keeps working', async () => {
    for (let i = 0; i < 2; i++) expect(codeOf(await arrive(await olderRequest('documents')))).toBe('ok');
    expect(codeOf(await arrive(await olderRequest('leave', 'POST', '{}'), {}, { expired: true }))).toBe('ok');
  });

  it('ATTACK: a member that has sent it once is not taken without it, also after a renewal', async () => {
    expect(codeOf(await arrive(await documentsRequest()))).toBe('ok');
    const read = await documentsRequest();
    const stripped = Object.fromEntries(Object.entries(read.headers).filter(([name]) => name !== 'x-request-signature'));
    expect(await arrive(read, { headers: stripped })).toMatchObject({ ok: false, status: 401, code: 'REQUEST_SIGNATURE_REQUIRED' });
    expect(codeOf(await arrive(read)), 'the real request still passes').toBe('ok');
    await renewCredential(hub, hubCfg, NET, S, sPub);
    expect(codeOf(await arrive(await olderRequest('documents')))).toBe('REQUEST_SIGNATURE_REQUIRED');
    expect(codeOf(await arrive(await documentsRequest()))).toBe('ok');
  });

  it('a node put back to an older version is let in again by a new code', async () => {
    expect(codeOf(await arrive(await documentsRequest()))).toBe('ok');
    expect(codeOf(await arrive(await olderRequest('documents')))).toBe('REQUEST_SIGNATURE_REQUIRED');
    await admit();
    expect(codeOf(await arrive(await olderRequest('documents')))).toBe('ok');
  });

  it('and by itself a day after its last whole signature, never while it still sends them', async () => {
    const signedHoursAgo = (h: number) => rewrite(n => ({ ...n, members: n.members.map(x => ({ ...x, requestSignedAt: new Date(Date.now() - h * 3_600_000).toISOString() })) }));
    expect(codeOf(await arrive(await documentsRequest()))).toBe('ok');
    await signedHoursAgo(23);
    expect(codeOf(await arrive(await olderRequest('documents')))).toBe('REQUEST_SIGNATURE_REQUIRED');
    // A whole signature inside the day starts the day again.
    const from = Date.now();
    expect(codeOf(await arrive(await documentsRequest()))).toBe('ok');
    expect(Date.parse((await getHubNetwork(hub, NET))!.members[0]!.requestSignedAt!)).toBeGreaterThanOrEqual(from);
    await signedHoursAgo(25);
    expect(codeOf(await arrive(await olderRequest('documents')))).toBe('ok');
  });

  it('the hub writes the time down once an hour at most, not at every request', async () => {
    expect(codeOf(await arrive(await documentsRequest()))).toBe('ok');
    const before = JSON.stringify(await getHubNetwork(hub, NET));
    const write = vi.spyOn(hub, 'setMemoryIfVersion');
    expect(codeOf(await arrive(await documentsRequest()))).toBe('ok');
    expect(write).not.toHaveBeenCalled();
    expect(JSON.stringify(await getHubNetwork(hub, NET))).toBe(before);
  });
});

describe('the code of a person\'s own node', () => {
  const hubDeps = () => ({ storage: hub, config: { ...config, ...hubCfg } as AimeatConfig, peers: new Map<string, PeerInfo>() });
  beforeEach(async () => {
    await hub.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() } as never);
    await setHubOwnNodes(hub, NET, { kinds: ['backup', 'device'], max: 5, as_role: 'sisainen' });
  });

  it('carries the fingerprint of the hub\'s key, so the joining node checks the card it reads', async () => {
    const network = (await getHubNetwork(hub, NET))!;
    const out = await ownNodeCode(hubDeps(), 'alice', { network: NET, kind: network.hubOwnNodes!.kinds[0]! });
    expect(out).toMatchObject({ ok: true });
    if (!out.ok) return;
    const [token, fingerprint] = out.code.split('~');
    expect(token.length).toBeGreaterThan(10);
    expect(fingerprint).toBe(hubKeyFingerprint(hubPub));
  });
});
