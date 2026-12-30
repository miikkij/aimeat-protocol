/**
 * @file test/unit/federation-network-document-forms.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A hub's signed documents and its directory are read by their form, not only by their
 *   signature: rules, withdrawals or a credential of another form is refused at the join and in the sync
 *   round, the documents held before stay in force, and the other networks of the node go on. A directory
 *   entry that does not fit is left out, and the other entries and hubs show.
 * @usage cd aimeat && pnpm exec vitest run test/unit/federation-network-document-forms.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V3-6 and V3-7).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

type Reply = { status: number; json: unknown };
/** What the hub at each address answers, by the last part of the path. */
const hubs = new Map<string, (path: string) => Reply>();
const asked = vi.hoisted(() => ({ urls: [] as string[] }));
const answer = async (url: string) => {
  asked.urls.push(url);
  const at = new URL(url);
  const out = hubs.get(at.hostname)?.(at.pathname.split('/').at(-1)!) ?? { status: 404, json: {} };
  return { ok: true, status: out.status, headers: new Headers(), text: JSON.stringify(out.json), json: out.json };
};
vi.mock('../../src/utils/peer-fetch.js', async (original) => ({ ...(await original() as object), peerFetch: (url: string) => answer(url) }));
vi.mock('../../src/utils/peer-fetch-named.js', async (original) => ({ ...(await original() as object), peerFetchNamed: (url: string) => answer(url) }));
vi.mock('../../src/utils/url-validator.js', async (original) => ({ ...(await original() as object), validateOutboundUrl: async () => ({ valid: true }) }));
const cards = new Map<string, { nodeId: string; publicKey: string }>();
vi.mock('../../src/services/node/card.js', async (original) => ({
  ...(await original() as object), readNodeCard: async (url: string) => ({ ok: true, ...cards.get(new URL(url).hostname)! }),
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import {
  MEMBERSHIP_KIND, REVOCATIONS_KIND, RULES_KIND, defaultRoles, signDocument, type SignedDocument,
} from '../../src/services/federation/network/documents.js';
import { joinNetwork, syncMemberships } from '../../src/services/federation/network/member.js';
import { networkDirectory } from '../../src/services/federation/network/directory.js';
import { networkRelations } from '../../src/services/federation/network/relations.js';
import { roleCallsFor } from '../../src/services/federation/network/role-calls.js';
import { getMembership, listMemberships, saveMembership } from '../../src/services/federation/network/store.js';

const HERE = 'aimeat-unit-df-here';
const ROLE = defaultRoles()[0]!.id;
const day = 86_400_000;
const at = (days: number) => new Date(Date.now() + days * day).toISOString();

interface Hub { id: string; host: string; url: string; network: string; keys: { publicKey: string; privateKey: string } }
let s: SqliteStorage;
let deps: Parameters<typeof syncMemberships>[0];
let nodeKey: { publicKey: string; privateKey: string };
let a: Hub;
let b: Hub;

const makeHub = async (name: string): Promise<Hub> => {
  const h = { id: `aimeat-unit-df-${name}`, host: `${name}.test`, url: `https://${name}.test`, network: `net-${name}`, keys: await generateKeyPair() };
  cards.set(h.host, { nodeId: h.id, publicKey: h.keys.publicKey });
  return h;
};
const signedBy = async (h: Hub, doc: object): Promise<SignedDocument> => (await signDocument({ getNodeKey: async () => h.keys } as never, doc as never))!;
const rulesOf = (h: Hub, more: object = {}) => ({
  kind: RULES_KIND, network: h.network, hub: h.id, hub_url: h.url, name: 'Verkko 我能', version: 1, issued_at: at(0), roles: defaultRoles(), ...more,
});
const revocationsOf = (h: Hub, more: object = {}) => ({ kind: REVOCATIONS_KIND, network: h.network, hub: h.id, version: 1, issued_at: at(0), serials: [], ...more });
const credentialOf = (h: Hub, more: object = {}) => ({
  kind: MEMBERSHIP_KIND, network: h.network, hub: h.id, node_id: HERE, node_url: 'https://here.test', public_key: nodeKey.publicKey, role: ROLE,
  tags: ['eu'], serial: `s-${h.network}`, rules_version: 1, issued_at: at(0), expires_at: at(30), ...more,
});
const other = 'aimeat-unit-df-carol';
const joined = async (h: Hub, over: { rules?: object; revocations?: object } = {}) => saveMembership(s, {
  network: h.network, hub: h.id, hubUrl: h.url, hubPublicKey: h.keys.publicKey, hubPqPublicKey: null, role: ROLE, serial: `s-${h.network}`, expiresAt: at(30),
  credential: await signedBy(h, credentialOf(h)), rulesVersion: 1, rules: await signedBy(h, over.rules ?? rulesOf(h)),
  revocationsVersion: 1, revocations: await signedBy(h, over.revocations ?? revocationsOf(h)), joinedAt: at(0), hubLinkMadeByNetwork: false,
  connections: [{ nodeId: other, role: ROLE, serial: `c-${h.network}`, expiresAt: at(30), at: at(0), madeByNetwork: true }],
} as never);
/** The hub's answer to a sync. */
const documents = (data: object) => (path: string): Reply => (path === 'documents' ? { status: 200, json: { success: true, data } } : { status: 200, json: { success: true, data: {} } });

const role = (more: object) => ({ ...defaultRoles()[0]!, ...more });
const BAD_RULES: Array<[string, object]> = [
  ['roles that are no list', { roles: { a: 1 } }], ['no roles', { roles: undefined }], ['a null role', { roles: [null, role({})] }],
  ['a role without flags', { roles: [role({ flags: undefined })] }], ['a role whose id is a number', { roles: [role({ id: 5 })] }],
  ['connects_to as a number', { roles: [role({ connects_to: 5 })] }], ['connects_to with an object', { roles: [role({ connects_to: [{}] })] }],
  ['calls as a text', { roles: [role({ calls: 'aimeat_overview' })] }], ['calls with a number', { roles: [role({ calls: [5] })] }],
  ['own_nodes as a text', { roles: [role({ own_nodes: 'all' })] }], ['a version that is a text', { version: '2' }], ['a hub that is an object', { hub: {} }],
];
const BAD_REVOCATIONS: Array<[string, object]> = [
  ['no serials', { serials: undefined }], ['serials as a text', { serials: 'all' }], ['a null serial', { serials: [null] }], ['a version that is a text', { version: '2' }],
];
const BAD_CREDENTIALS: Array<[string, object]> = [
  ['a role that is a list', { role: [ROLE] }], ['a serial that is a number', { serial: 5 }], ['an address that is an object', { node_url: {} }],
  ['tags that are a text', { tags: 'eu' }], ['an owner that is a number', { owner: 5 }], ['an expiry that is a number', { expires_at: 5 }],
];

beforeEach(async () => {
  s = new SqliteStorage(':memory:');
  nodeKey = await generateKeyPair();
  await s.setNodeKey(nodeKey.publicKey, nodeKey.privateKey);
  deps = { storage: s, config: { nodeId: HERE, baseUrl: 'https://here.test', federationTimeoutMs: 1000 }, peers: new Map() } as never;
  hubs.clear();
  asked.urls.length = 0;
  a = await makeHub('hub-a');
  b = await makeHub('hub-b');
});
afterEach(() => { s.close(); });

describe('the sync round', () => {
  it.each(BAD_RULES)('refuses rules with %s, keeps the rules it holds and goes on with the next network', async (_what, bad) => {
    await joined(a);
    await joined(b);
    hubs.set(a.host, documents({ rules: await signedBy(a, rulesOf(a, { version: 2, ...bad })) }));
    hubs.set(b.host, documents({ rules: await signedBy(b, rulesOf(b, { version: 2 })) }));
    await syncMemberships(deps);
    const [ma, mb] = [(await getMembership(s, a.network, a.id))!, (await getMembership(s, b.network, b.id))!];
    expect(ma.rulesVersion).toBe(1);
    expect(ma.documentRefusals?.rules?.code).toBe('VALIDATION_ERROR');
    expect(mb.rulesVersion).toBe(2);
    expect(await networkRelations(s, deps.config as never, other)).toHaveLength(2);
  });

  it.each(BAD_REVOCATIONS)('refuses withdrawals with %s, and the ones it holds stay in force', async (_what, bad) => {
    await joined(a, { revocations: revocationsOf(a, { serials: ['gone'] }) });
    hubs.set(a.host, documents({ revocations: await signedBy(a, revocationsOf(a, { version: 2, ...bad })) }));
    await syncMemberships(deps);
    const m = (await getMembership(s, a.network, a.id))!;
    expect(m.revocationsVersion).toBe(1);
    expect(m.documentRefusals?.revocations?.code).toBe('VALIDATION_ERROR');
    expect(JSON.parse(m.revocations!.text)).toMatchObject({ serials: ['gone'] });
  });

  it('takes a newer hub\'s rules with fields, flags and own-node kinds this version does not know', async () => {
    await joined(a);
    const newer = rulesOf(a, {
      version: 2, charter: { any: 1 },
      roles: [role({ later: [1], flags: { shareCatalogue: true, allowTeleport: 'yes' }, own_nodes: { kinds: ['device', 'orbit'], max: 2, as_role: ROLE, later: 1 } })],
    });
    hubs.set(a.host, documents({ rules: await signedBy(a, newer), revocations: await signedBy(a, revocationsOf(a, { version: 2, serials: ['x', 'y'], note: 'n' })) }));
    await syncMemberships(deps);
    const m = (await getMembership(s, a.network, a.id))!;
    expect([m.rulesVersion, m.revocationsVersion, m.documentRefusals ?? {}]).toEqual([2, 2, {}]);
  });

  it('goes over every network when the first reading of withdrawn links fails', async () => {
    await joined(b);
    hubs.set(b.host, documents({ rules: await signedBy(b, rulesOf(b, { version: 2 })) }));
    const real = s.getMemory.bind(s);
    s.getMemory = async (owner: string, key: string) => { if (key === 'downlinks.read') throw new Error('not now'); return real(owner, key); };
    await syncMemberships(deps);
    expect((await getMembership(s, b.network, b.id))!.rulesVersion).toBe(2);
  });
});

describe('rules of another form a node stored before', () => {
  it('give the network\'s part to nobody, and the other network\'s part and the people\'s sign-in stay', async () => {
    for (const bad of [{ roles: 5 }, { roles: [null] }, { roles: [{ id: ROLE }] }]) {
      await joined(a, { rules: rulesOf(a, bad) });
      await joined(b);
      expect((await networkRelations(s, deps.config as never, other)).map(p => p.ref.network)).toEqual([b.network]);
      expect(await roleCallsFor(s, HERE, other)).toEqual([]);
    }
  });

  it('a role\'s list of calls holds, and a role without one restricts nothing', async () => {
    await joined(b);
    expect(await roleCallsFor(s, HERE, other)).toBeNull();
    await joined(a, { rules: rulesOf(a, { roles: [role({ calls: ['aimeat_overview'] })] }) });
    expect(await roleCallsFor(s, HERE, other)).toEqual(['aimeat_overview']);
  });
});

describe('the join', () => {
  const offer = async (h: Hub, over: { rules?: object; revocations?: object; membership?: object }) => {
    const network = {
      id: h.network, role: ROLE, membership: await signedBy(h, credentialOf(h, over.membership)),
      rules: await signedBy(h, rulesOf(h, over.rules)), revocations: await signedBy(h, revocationsOf(h, over.revocations)),
    };
    hubs.set(h.host, () => ({ status: 200, json: { success: true, data: { status: 'active', network } } }));
    return joinNetwork(deps, { hubUrl: h.url, code: 'code' });
  };

  it.each([
    ...BAD_RULES.map(([what, bad]) => [`rules with ${what}`, { rules: bad }] as const),
    ...BAD_REVOCATIONS.map(([what, bad]) => [`withdrawals with ${what}`, { revocations: bad }] as const),
    ...BAD_CREDENTIALS.map(([what, bad]) => [`a credential with ${what}`, { membership: bad }] as const),
  ])('with %s is refused, and nothing is stored', async (_what, over) => {
    expect(await offer(a, over)).toMatchObject({ ok: false, status: 400, code: 'VALIDATION_ERROR' });
    expect(await listMemberships(s)).toEqual([]);
  });

  it('with documents that fit is made', async () => {
    expect(await offer(a, {})).toMatchObject({ ok: true, membership: { network: a.network, role: ROLE } });
    expect(await listMemberships(s)).toHaveLength(1);
  });
});

describe('the network directory', () => {
  const entry = (id: string, more: object = {}) => ({ id, name: `الاسم ${id}`, summary: '概要 👩‍👩‍👧‍👦', visibility: 'network', node: other, node_url: 'https://carol.test', seen_at: at(0), ...more });
  const directory = (entries: unknown) => (): Reply => ({ status: 200, json: { success: true, data: { entries } } });

  it('leaves out an entry that does not fit, and shows the entries of every hub', async () => {
    await joined(a);
    await joined(b);
    hubs.set(a.host, directory([null, 5, 'x', [], { node: other }, entry('bad', { id: 5 }), entry('bad', { name: {} }), entry('bad', { visibility: ['network'] }), entry('bad', { node: 7 }), entry('one')]));
    hubs.set(b.host, directory([entry('two')]));
    const got = await networkDirectory(deps as never);
    expect(got.entries.map(e => e.id)).toEqual(['one', 'two']);
    expect(got.entries[0]).toEqual({ network: a.network, hub: a.id, node: other, id: 'one', name: 'الاسم one', summary: '概要 👩‍👩‍👧‍👦', visibility: 'network', seen_at: expect.any(String), live: true });
    expect(got.networks.every(n => n.ok)).toBe(true);
  });

  it('shows words of any length cut, and a summary or a time of another type as none', async () => {
    await joined(a);
    hubs.set(a.host, directory([entry('one', { name: '𠜎'.repeat(100_000), summary: { toString: 1 }, seen_at: 5 })]));
    const [e] = (await networkDirectory(deps as never)).entries;
    expect((e!.name as string).length).toBeLessThanOrEqual(200);
    expect(e!.summary).toBe('');
    expect(e!.seen_at).toBeUndefined();
  });
});
