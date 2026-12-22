/**
 * @file test/unit/federation-join-key-exchange.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description `aimeat join` (cli/federation-join.ts) against a fake peer behind safeFetch, on a storage
 *   double. QA audit F5-06: a failed key exchange printed "Joined!" and exited 0. Since 2026-12-22 the
 *   command joins through services/federation/join.ts, so these also hold that it signs with the node's
 *   own key (the storage's node key, never AIMEAT_PUBLIC_KEY) and writes nothing to .env.
 * @version-history
 *   v2.0.0 — 2026-12-22 — The command goes through joinNode: the node's key, the tier, no .env.
 *   v1.0.0 — 2026-10-16 — Initial (QA audit F5-06).
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import type { Storage } from '../../src/storage/interface.js';

const said: string[] = [];
vi.mock('@clack/prompts', () => {
  const rec = (m?: unknown) => { if (m !== undefined) said.push(String(m)); };
  return {
    intro: rec, outro: rec, cancel: rec, note: rec,
    log: { info: rec, warn: rec, error: rec, success: rec },
    spinner: () => ({ start: rec, stop: rec, message: rec }),
    text: async () => { throw new Error('the join prompted for a URL in a test'); },
    select: async () => { throw new Error('the join prompted for a choice in a test'); },
    isCancel: () => false,
  };
});

type Reply = { status: number; body: unknown };
let exchange: (body: Record<string, unknown>) => Reply = () => ({ status: 500, body: {} });
let introBodies: Array<Record<string, unknown>> = [];
let keyExchangeBodies: Array<Record<string, unknown>> = [];
let peerKey = '';

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/utils/url-validator.js')>();
  const reply = (r: Reply) => new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
  return {
    ...real,
    validateOutboundUrl: async () => ({ valid: true }),
    safeFetch: async (url: string, init?: RequestInit) => {
      const u = String(url);
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      if (u.endsWith('/.well-known/aimeat')) return reply({ status: 200, body: { ok: true, data: { node_id: 'peer-node', protocol: 'aimeat' } } });
      if (u.endsWith('/v1/federation/peer/introduce')) { introBodies.push(body); return reply({ status: 201, body: { ok: true, data: { request_id: 'r1', status: 'auto_approved' } } }); }
      if (u.endsWith('/v1/federation/key-exchange')) { keyExchangeBodies.push(body); return reply(exchange(body)); }
      return reply({ status: 404, body: { ok: false, error: { code: 'NOT_FOUND', message: u } } });
    },
  };
});

const { runFederationJoin } = await import('../../src/cli/federation-join.js');
const { generateKeyPair } = await import('../../src/auth/keypair.js');
const { createT } = await import('../../src/i18n.js');
const t = createT('en');

const TARGET = 'https://peer.example.test';
let nodeKey: { publicKey: string; privateKey: string };
let peers: Map<string, Record<string, unknown>>;
let requests: Map<string, Record<string, unknown>>;

/** The few storage calls the join makes, on maps. */
function storageDouble(): Storage {
  return {
    getNodeKey: async () => nodeKey,
    getFederationPeer: async (id: string) => peers.get(id) ?? null,
    saveFederationPeer: async (p: Record<string, unknown>) => { peers.set(String(p.nodeId), p); },
    getPeeringRequest: async (id: string) => requests.get(id) ?? null,
    createPeeringRequest: async (r: Record<string, unknown>) => { requests.set(String(r.id), r); return r; },
    updatePeeringRequest: async (id: string, u: Record<string, unknown>) => { const r = { ...requests.get(id), ...u }; requests.set(id, r); return r; },
  } as unknown as Storage;
}

/** The receiving route's own rule (routes/federation-peer/lifecycle.ts): node_public_key is required. */
const realRoute = (body: Record<string, unknown>): Reply => (!body.node_id || !body.node_public_key
  ? { status: 400, body: { ok: false, error: { code: 'INVALID_INPUT', message: 'node_id and node_public_key are required' } } }
  : { status: 200, body: { ok: true, data: { node_id: 'peer-node', node_public_key: peerKey } } });

const config = {
  nodeId: 'aimeat-join-test', baseUrl: 'https://join-test.example.test', nodeType: 'full',
  federationRole: 'standalone', genesisUrl: null, federationTimeoutMs: 5000,
} as unknown as Parameters<typeof runFederationJoin>[0];

beforeAll(async () => {
  nodeKey = await generateKeyPair();
  peerKey = (await generateKeyPair()).publicKey;
  // A key in the environment that is NOT the node's: the join must not use it.
  process.env.AIMEAT_PUBLIC_KEY = (await generateKeyPair()).publicKey;
});
beforeEach(() => {
  said.length = 0;
  introBodies = [];
  keyExchangeBodies = [];
  peers = new Map();
  requests = new Map();
});

describe('aimeat join: the node key signs, and the key exchange decides the outcome', () => {
  it('a refused key exchange returns false, saves no peer and prints no success text', async () => {
    exchange = () => ({ status: 500, body: { ok: false, error: { code: 'INTERNAL', message: 'boom' } } });
    const joined = await runFederationJoin(config, TARGET, 'en', { tier: 'contact', storage: storageDouble() });
    expect(joined).toBe(false);
    expect(peers.size).toBe(0);
    expect(said.some(s => s.startsWith('peer-node is a peer'))).toBe(false);
    expect(said).toContain(t('join.notJoined'));
  });

  it('introduces itself with the node key, sends node_public_key, and saves the peer at the tier asked', async () => {
    exchange = realRoute;
    const joined = await runFederationJoin(config, TARGET, 'en', { tier: 'visiting', storage: storageDouble() });
    expect(joined).toBe(true);
    expect(introBodies[0]?.public_key).toBe(nodeKey.publicKey);
    expect(introBodies[0]?.public_key).not.toBe(process.env.AIMEAT_PUBLIC_KEY);
    expect(introBodies[0]?.audience).toBe('peer-node');
    expect(typeof introBodies[0]?.audience_signature).toBe('string');
    expect(keyExchangeBodies[0]?.node_public_key).toBe(nodeKey.publicKey);
    expect(peers.get('peer-node')?.tier).toBe('visiting');
    expect(said).toContain(t('join.done', { node: 'peer-node', tier: t('dashboard.fedTier_visiting') }));
  });

  it('a tier the command does not know returns false before anything is sent', async () => {
    expect(await runFederationJoin(config, TARGET, 'en', { tier: 'genesis', storage: storageDouble() })).toBe(false);
    expect(introBodies.length).toBe(0);
  });
});
