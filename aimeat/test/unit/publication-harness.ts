/**
 * @file test/unit/publication-harness.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The parts the unit tests of publications to partners share: a publisher's node and a
 *   following node, each with its own SQLite storage and key, credentials narrowed for further holders,
 *   and a network in which a request to the publisher runs its real gate and operations. A test file
 *   mocks safeFetch with `net.fetch`.
 * @structure PUB · FOL · Key · newNode() · deps() · issue() · narrow() · ask() · net · holderRequest()
 * @usage
 *   const pub = await newNode(); const o = 'alice';
 *   const cred = await issue(pub, o, key, { may_narrow: true });
 *   const ctx = await ask(pub, o, 'manual', cred, key);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { signDocument, type SignedDocument } from '../../src/services/federation/network/documents.js';
import { signRequestWithKey } from '../../src/services/signed-node-request.js';
import { holderIdOf, type UseRight } from '../../src/services/federation/publications/documents.js';
import { issueCredential } from '../../src/services/federation/publications/publisher.js';
import {
  ackOp, changesOp, holderGate, knownOp, notifyOp, publicationRequestFields, revokeNarrowedOp, sendFeedbackOp, statusOp, type HolderCtx,
} from '../../src/services/federation/publications/holder-ops.js';
import { requestContext, type SignedRequestView } from '../../src/utils/request-context.js';

export const PUB = 'pubnode-unit';
export const FOL = 'folnode-unit';
export const PUB_URL = 'https://pub.example';
export interface Key { publicKey: string; privateKey: string }
export interface Node { storage: Storage; key: Key }
export type Answer = { ok: boolean; status?: number; code?: string } & Record<string, unknown>;

export async function newNode(): Promise<Node> {
  const storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  const key = await generateKeyPair();
  await storage.setNodeKey(key.publicKey, key.privateKey);
  return { storage, key };
}

export const deps = (n: Node, nodeId = PUB) => ({ storage: n.storage, config: { nodeId, baseUrl: `https://${nodeId}.example`, federationTimeoutMs: 500 } });
const signer = (k: Key) => ({ getNodeKey: async () => k }) as never;
export const docOf = (s: SignedDocument): UseRight => JSON.parse(s.text) as UseRight;

export async function issue(pub: Node, owner: string, holder: Key, over: Record<string, unknown> = {}): Promise<SignedDocument[]> {
  const out = await issueCredential(deps(pub), owner, { publications: ['manual'], holder_key: holder.publicKey, days: 30, ...over }) as unknown as { credential: SignedDocument[] };
  return out.credential;
}

/** `chain` narrowed by the holder of its last link for the next one. */
export async function narrow(chain: SignedDocument[], by: Key, next: Key, serial: string, over: Partial<UseRight> = {}): Promise<SignedDocument[]> {
  const parent = docOf(chain[chain.length - 1]!);
  const child: UseRight = { ...parent, parent: parent.serial, serial, holder: { key: next.publicKey }, may_narrow: false, issued_at: new Date().toISOString(), ...over };
  return [...chain, (await signDocument(signer(by), child))!];
}

/** A signed holder's request to the publisher, as the route receives it. */
export async function holderRequest(owner: string, id: string, chain: SignedDocument[], key: Key, what = 'query', body: Record<string, unknown> = { what: 'status' }) {
  const path = `/v1/federation/publications/${owner}/${id}/${what}`;
  const full = { credential: chain, ...body };
  const headers = await signRequestWithKey(key.privateKey, holderIdOf(docOf(chain[chain.length - 1]!).holder, chain.length > 1), PUB, publicationRequestFields('POST', path, full));
  return { path, body: full, headers };
}

export async function ask(pub: Node, owner: string, id: string, chain: SignedDocument[], key: Key): Promise<HolderCtx> {
  const r = await holderRequest(owner, id, chain, key);
  const ctx = await holderGate(deps(pub), { owner, id, headers: r.headers, method: 'POST', path: r.path, body: r.body });
  if (!ctx.ok) throw new Error(`the holder is refused: ${ctx.code}`);
  return ctx;
}

/** The answer of the gate alone: 'ok', or the code of its refusal. */
export async function gateCode(pub: Node, owner: string, id: string, chain: SignedDocument[], key: Key): Promise<string> {
  const r = await holderRequest(owner, id, chain, key);
  const ctx = await holderGate(deps(pub), { owner, id, headers: r.headers, method: 'POST', path: r.path, body: r.body });
  return ctx.ok ? 'ok' : ctx.code;
}

/** The outside world of a test: what was sent, and who answers. */
export const net = {
  sent: [] as Array<{ url: string; body: Record<string, unknown>; headers: Record<string, string> }>,
  /** Answers a notice address; the default takes every notice. */
  receiver: (async () => 200) as (url: string, body: Record<string, unknown>) => Promise<number>,
  /** The node behind PUB_URL. */
  publisher: null as Node | null,
  reset(): void { net.sent = []; net.receiver = async () => 200; net.publisher = null; },
  async fetch(url: string, init: { method?: string; headers?: Record<string, string>; body?: string }): Promise<Response> {
    const body = JSON.parse(init.body ?? '{}') as Record<string, unknown>;
    const headers = Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    net.sent.push({ url, body, headers });
    const m = /^https:\/\/pub\.example(\/v1\/federation\/publications\/([^/]+)\/([^/]+)\/(\w+))$/.exec(url);
    if (!m || !net.publisher) return new Response('{}', { status: await net.receiver(url, body) });
    const [, path, owner, id, what] = m as unknown as [string, string, string, string, string];
    const d = deps(net.publisher);
    // The publisher reads the request as its own server would: the ML-DSA-65 signature from the context.
    const view: SignedRequestView = { method: 'POST', originalUrl: path, headers: { ...headers, host: 'pub.example' }, rawBody: Buffer.from(init.body ?? ''), body };
    const out = await requestContext.run({ signedRequest: () => view }, async () => {
      const ctx = await holderGate(d, { owner, id, headers, method: 'POST', path, body });
      if (!ctx.ok) return ctx as unknown as Answer;
      if (what === 'notify') return await notifyOp(d, ctx, body.url as string | null) as Answer;
      if (what === 'ack') return await ackOp(d, ctx, body.seq as number) as Answer;
      if (what === 'feedback') return await sendFeedbackOp(d, ctx, body) as Answer;
      if (what === 'revoke') return await revokeNarrowedOp(d, ctx, body.narrowed) as Answer;
      return await (body.what === 'changes' ? changesOp(d, ctx, Number(body.since ?? 0)) : body.what === 'status' ? statusOp(d, ctx) : knownOp(d, ctx)) as Answer;
    });
    const { ok, status, code, message, ...data } = out as Answer & { message?: string };
    return new Response(JSON.stringify(ok ? { data } : { error: { code, message } }), { status: ok ? 200 : status });
  },
};
