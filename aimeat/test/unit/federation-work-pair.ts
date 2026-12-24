/**
 * @file test/unit/federation-work-pair.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Servers that work for each other, inside one test: each has its own storage, node key and
 *   configuration, they are linked in the peer registry, and peerFetch is answered by the other server's own
 *   receiveWorkStep. A request can fail (`net.down`), wait until the test lets it go (`net.hold`), lose its
 *   answer after the step was taken (`net.lose`), or be answered in the other server's place (`net.instead`).
 * @structure net · makeServer() · link() · peerFetchMock() · workRow() · signedStep() · closeServers()
 * @usage vi.mock('../../src/utils/peer-fetch.js', async () => (await import('./federation-work-pair.js')).peerFetchMock());
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { createStorage } from '../../src/storage/storage-factory.js';
import type { SignedWorkStep, Storage, WorkRecord } from '../../src/storage/interface.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { livePeersOf, peerRegistry } from '../../src/services/peer/registry.js';
import type { PeerInfo } from '../../src/services/federation.js';
import type { WorkStep } from '../../src/services/federation/work/wire.js';

export interface Server { nodeId: string; storage: Storage; config: AimeatConfig; publicKey: string; deps: { storage: Storage; config: AimeatConfig } }
type Reply = { status: number; body: unknown };

const servers = new Map<string, Server>();
const held = new Map<string, Promise<void>>();
/** What happens to a request, by the node id of the server that is asked. */
export const net = {
  down: new Set<string>(),
  /** Requests to `to` wait until the answered function is called. */
  hold(to: string): () => void {
    let go!: () => void;
    held.set(to, new Promise<void>(r => { go = r; }));
    return () => { held.delete(to); go(); };
  },
  /** The step is run there, and its answer does not arrive. */
  lose: new Set<string>(),
  /** Answers in the server's place; null lets the step through. */
  instead: new Map<string, (step: WorkStep) => Reply | null>(),
  seen: [] as Array<{ to: string; step: WorkStep }>,
  clear(): void { this.down.clear(); held.clear(); this.lose.clear(); this.instead.clear(); this.seen.length = 0; },
};

export async function makeServer(nodeId: string, over: Partial<AimeatConfig> = {}, pgUrl?: string): Promise<Server> {
  const storage = pgUrl ? await createStorage({ provider: 'postgres-kysely', dbUrl: pgUrl }) : await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  const key = await generateKeyPair();
  await storage.setNodeKey(key.publicKey, key.privateKey);
  const config = { ...loadConfig().config, nodeId, baseUrl: `https://${nodeId}.test`, ...over } as AimeatConfig;
  const server: Server = { nodeId, storage, config, publicKey: key.publicKey, deps: { storage, config } };
  servers.set(nodeId, server);
  return server;
}

/** Each knows the other as an active peer that carries work. */
export function link(a: Server, b: Server): void {
  const now = new Date().toISOString();
  for (const [here, there] of [[a, b], [b, a]] as const) {
    // peerRegistry starts a new map; a second link of the same server goes into the one it has.
    (livePeersOf<PeerInfo>(here.nodeId) as Map<string, PeerInfo> | undefined ?? peerRegistry<PeerInfo>(here.nodeId)).set(there.nodeId, {
      nodeId: there.nodeId, url: `https://${there.nodeId}.test`, publicKey: there.publicKey, status: 'active', addedAt: now, lastSeen: now,
      shareCatalogue: false, replicateMemory: false, allowRouting: true, allowMessaging: true, allowBroadcast: false,
      allowSettlement: true, peerMode: 'federation', allowFederatedAuth: false, federationAuthScopes: [],
    } as PeerInfo);
  }
}

/** The module that stands in for src/utils/peer-fetch.js. */
export function peerFetchMock(): Record<string, unknown> {
  return {
    PEER_ANSWER_MAX_BYTES: 4 * 1024 * 1024,
    peerFetch: async (url: string, init: RequestInit = {}) => {
      const to = new URL(url).hostname.replace(/\.test$/, '');
      if (!init.method || init.method === 'GET') {
        // The public read of an action's pacing amount, before a request.
        const [, , , provider, actionId] = new URL(url).pathname.split('/').map(decodeURIComponent);
        const action = await servers.get(to)!.storage.getAction(actionId!, provider!);
        const json = { success: true, data: { pricing: { toll_morsels: action?.pricing.tollMorsels } } };
        return { ok: true, status: action ? 200 : 404, headers: new Headers(), text: JSON.stringify(json), json };
      }
      const sent = JSON.parse(String(init.body)) as { source_node: string; step: SignedWorkStep };
      const step = JSON.parse(sent.step.text) as WorkStep;
      net.seen.push({ to, step });
      await held.get(to);
      if (net.down.has(to)) return { ok: false, reason: 'unreachable', message: 'down' };
      const instead = net.instead.get(to)?.(step);
      const { receiveWorkStep } = await import('../../src/services/federation/work/receive.js');
      const there = servers.get(to);
      const out = instead ?? await receiveWorkStep(there!.deps, { node: sent.source_node, publicKey: servers.get(sent.source_node)!.publicKey, via: 'peer' }, sent.step);
      if (net.lose.has(to)) return { ok: false, reason: 'unreachable', message: 'the answer was lost' };
      return { ok: true, status: out.status, headers: new Headers(), text: JSON.stringify(out.body), json: JSON.parse(JSON.stringify(out.body)) };
    },
  };
}

/** One work item, as `here` holds it: `side` provider is work done here for a person of `other`. */
export function workRow(here: Server, other: Server, side: 'provider' | 'requester', tc: string, more: Partial<WorkRecord> = {}): Promise<WorkRecord> {
  const now = new Date().toISOString();
  const [prov, req] = side === 'provider' ? [here, other] : [other, here];
  return here.storage.createWork({
    trackingCode: tc, status: 'delivered', actionId: 'a', providerGaii: `bob@${prov.nodeId}`, requesterGaii: `alice@${req.nodeId}`, input: { n: 1 },
    cost: { toll: 10, networkFee: 0, total: 10, inEscrow: 0 }, ttlExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
    createdAt: now, updatedAt: now, federation: { side, peerNode: other.nodeId, via: 'peer', steps: [] }, ...more,
  } as WorkRecord);
}

/** `step` signed by `from`, as `to` receives it. */
export async function signedStep(from: Server, step: Omit<WorkStep, 'kind' | 'id' | 'from_node' | 'at'>): Promise<{ signed: SignedWorkStep; step: WorkStep }> {
  const { signWorkStep } = await import('../../src/services/federation/work/wire.js');
  const signed = (await signWorkStep(from.storage, from.nodeId, step))!;
  return { signed, step: JSON.parse(signed.text) as WorkStep };
}

/** A person's account with a balance, on `s`. */
export async function person(s: Server, name: string, morselBalance = 0): Promise<string> {
  const now = new Date().toISOString();
  const ghii = `${name}@${s.nodeId}`;
  await s.storage.createOwner({ name, displayName: name, publicKey: `pk-${name}`, roles: ['owner'], createdAt: now } as never);
  await s.storage.createGHII({
    username: name, nodeId: s.nodeId, ghii, displayName: name, verificationLevel: 0, ownerName: name, totpEnabled: false,
    morselBalance, loginCount: 0, createdAt: now, updatedAt: now,
  } as never);
  return ghii;
}

export async function closeServers(): Promise<void> {
  for (const s of servers.values()) await (s.storage as unknown as { close?: () => void | Promise<void> }).close?.();
  servers.clear();
  net.clear();
}
