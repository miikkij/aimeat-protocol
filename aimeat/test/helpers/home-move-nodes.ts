/**
 * @file test/helpers/home-move-nodes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two nodes in one process for the unit tests of a home move: the old home H and the
 *   new home N, each with its own database and node key, and the move messages routed between their
 *   handlers as the routes do. A test changes what a node sends or answers with `between`: a function
 *   per message kind that gets the body and the real handler, so it can stand for a home that sends
 *   something else than this code does.
 *
 *   The test file mocks move-wire.js itself (vi.mock is per file) and hands `route` to the mock.
 * @structure moveWorld(label) → { h, n, depsH, depsN, route, between, person, close }
 * @usage
 *   const w = await moveWorld('rules'); hub.fn = w.route;
 *   const alice = await w.person('alice');
 *   await w.move(alice);
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 53).
 */
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { provisionOwner } from '../../src/services/owner/provisioning.js';
import { homeLogOf } from '../../src/services/identity-record/person-store.js';
import { confirmMoveOut, filesOfMove, moveDone, receiveMoveRequest, recordsPage, type MoveDeps } from '../../src/services/identity/move-home.js';
import { receiveMoveConfirmed, startMoveIn } from '../../src/services/identity/move-new.js';
import { getMoveIn } from '../../src/services/identity-record/move-store.js';

type S = Storage & { close(): void | Promise<void> };
export type Answer = { ok: true; data: Record<string, unknown> } | { ok: false; status: number; code: string; message: string };
type Body = Record<string, unknown>;
type Handler = (body: Body) => Promise<Answer>;

/** One person: an account on H and, after `person`, a member account on N. */
export interface MovePerson { name: string; h: string; n: string; nName: string; id: string }

const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const asAnswer = (out: { ok: boolean } & Record<string, unknown>): Answer => {
  if (!out.ok) return out as unknown as Answer;
  const data: Record<string, unknown> = { ...out };
  delete data.ok;
  return { ok: true, data: copy(data) };
};
const paged = (out: { ok: boolean; data?: Record<string, unknown> } & Record<string, unknown>): Answer => (
  out.ok ? { ok: true, data: copy(out.data!) } : out as unknown as Answer);

export async function moveWorld(label: string, over: { h?: Partial<AimeatConfig>; n?: Partial<AimeatConfig> } = {}) {
  const H = `aimeat-${label}-old`;
  const N = `aimeat-${label}-new`;
  const h = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as S;
  const n = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as S;
  const kh = await generateKeyPair();
  const kn = await generateKeyPair();
  await h.setNodeKey(kh.publicKey, kh.privateKey);
  await n.setNodeKey(kn.publicKey, kn.privateKey);
  const peer = (nodeId: string, url: string, publicKey: string) => ({ nodeId, url, publicKey, status: 'active', tier: 'member' } as PeerInfo);
  const peersH = new Map([[N, peer(N, 'https://new.test', kn.publicKey)]]);
  const peersN = new Map([[H, peer(H, 'https://old.test', kh.publicKey)]]);
  const depsH = (): MoveDeps => ({ storage: h, config: { ...loadConfig({}).config, nodeId: H, baseUrl: 'https://old.test', federationTimeoutMs: 200, ...over.h }, peers: peersH });
  const depsN = (): MoveDeps => ({ storage: n, config: { ...loadConfig({}).config, nodeId: N, baseUrl: 'https://new.test', federationTimeoutMs: 200, ...over.n }, peers: peersN });

  /** What a test puts between the sender and the handler, by message kind. */
  const between: Partial<Record<string, (body: Body, handler: Handler) => Promise<Answer>>> = {};
  const route = async (...a: unknown[]): Promise<Answer> => {
    const [deps, to, kind, sent] = a as [{ config: { nodeId: string } }, PeerInfo, string, Body];
    const from = deps.config.nodeId;
    const handler: Handler = async (body) => {
      const msg = { node: from, kind, body: copy({ ...body, kind }) } as never;
      if (to.nodeId === H && kind === 'move-request') return asAnswer(await receiveMoveRequest(depsH(), msg));
      if (to.nodeId === H && kind === 'move-records') return paged(await recordsPage(depsH(), msg));
      if (to.nodeId === H && kind === 'move-files') return paged(await filesOfMove(depsH(), msg));
      if (to.nodeId === H && kind === 'move-done') return asAnswer(await moveDone(depsH(), msg));
      if (to.nodeId === N && kind === 'move-confirmed') return asAnswer(await receiveMoveConfirmed(depsN(), msg));
      return { ok: false, status: 404, code: 'NO_ROUTE', message: kind };
    };
    const wrapped = between[kind];
    return wrapped ? wrapped(sent, handler) : handler(sent);
  };

  /** An account on H, with a member account on N as a sign-in through H leaves it. */
  const person = async (name: string): Promise<MovePerson> => {
    await provisionOwner(h, depsH().config, { via: 'provisioning', username: name, displayName: name, noWelcomeBonus: true });
    const nName = `fx${name}`;
    await provisionOwner(n, depsN().config, { via: 'provisioning', username: nName, displayName: name, noWelcomeBonus: true });
    const id = (await homeLogOf(h, depsH().config, `${name}@${H}`)).id;
    await n.updateOwner(nName, { managedBy: `federation:${H}` });
    await n.updateGHII(`${nName}@${N}`, { externalIdentities: { federation: `${name}@${H}`, person: id }, morselBalance: 0 });
    return { name, h: `${name}@${H}`, n: `${nName}@${N}`, nName, id };
  };

  /** A memory record, last written a minute ago unless `shift` says otherwise. */
  const put = async (s: Storage, owner: string, key: string, value: unknown, extra: Record<string, unknown> = {}): Promise<void> => {
    const at = new Date(Date.now() - 60_000).toISOString();
    await s.setMemory({ ownerGaii: owner, key, value, visibility: 'private', tags: [], version: 1, createdAt: at, updatedAt: at, ...extra } as never);
  };
  const file = async (s: Storage, owner: string, key: string, data: Buffer, extra: Record<string, unknown> = {}): Promise<void> => {
    await s.createStorageFile({
      key, ownerGaii: owner, visibility: 'private', mimeType: 'text/plain', size: data.length, data,
      createdAt: new Date(Date.now() - 60_000).toISOString(), ...extra,
    } as never);
  };
  const agent = async (s: Storage, owner: string, node: string, name: string, scopes: string[]): Promise<string> => {
    const now = new Date().toISOString();
    const gaii = `${name}#${owner}@${node}`;
    await s.createAgent({ name, owner, gaii, publicKey: `pk-${name}`, trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: scopes, createdAt: now, lastSeen: now } as never);
    return gaii;
  };

  /** The state of the move at N, asked until it is `want` or the time is out. */
  const arrives = async (p: MovePerson, want: string): Promise<void> => {
    for (let i = 0; i < 1500; i++) {
      if ((await getMoveIn(n, p.id))?.state === want) return;
      await new Promise(r => setTimeout(r, 10));
    }
    throw new Error(`the move of ${p.name} is not ${want}: ${JSON.stringify(await getMoveIn(n, p.id))}`);
  };
  /** Ask on N, confirm on H, wait until N has everything. */
  const move = async (p: MovePerson): Promise<void> => {
    const asked = await startMoveIn(depsN(), p.n);
    if (!asked.ok) throw new Error(`start: ${asked.code}`);
    const confirmed = await confirmMoveOut(depsH(), p.h, { request_id: asked.move.request_id });
    if (!confirmed.ok) throw new Error(`confirm: ${confirmed.code}`);
    await arrives(p, 'done');
  };
  return {
    H, N, h, n, kh, kn, peersH, peersN, depsH, depsN, between, route, person, put, file, agent, arrives, move,
    close: async () => { await h.close(); await n.close(); },
  };
}
export type MoveWorld = Awaited<ReturnType<typeof moveWorld>>;
