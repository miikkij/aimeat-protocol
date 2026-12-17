/**
 * @file src/services/federation/publications/follower.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A partner's node follows a publication on another node (federation phase E): it keeps the
 *   credential the publisher gave it, pulls the changes for its audience into a local copy its own
 *   people and agents read (so the publisher's load does not grow with the partner's agents), sends
 *   feedback, reads its status and the known issues, acknowledges a safety notice, and narrows its
 *   credential for someone further down when the publisher allows it (P12).
 *
 *   Every call to the publisher is a POST signed with this node's key (signRequestWithKey, purpose
 *   publication), the key the credential names. The publisher's answer for changes is a document it
 *   signed; this node checks it against the keys it read from the publisher's card when it followed.
 *   Following also asks the publisher to send its change notices to this node's receiver
 *   (POST /v1/federation/publication-notice), which pulls at once.
 * @structure FollowRecord · followOp() · listFollowing() · readFollowed() · unfollowOp() · pullOp() ·
 *   holderCall() · followerAsk() · narrowOp() · noticeRefusal() · pullFollows()
 * @usage await followOp(deps, owner, { publisher_url, publication, credential });
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (federation phase E).
 *   v1.2.0 — 2026-12-17 — An outsider's account (federation phase D.1) follows nothing, EXTERNAL_ACCOUNT: the node's key
 *     would ask and send feedback in the company's name. A follow made before the mark neither pulls, asks nor
 *     narrows (change-prover run); unfollowing stays its own.
 *   v1.1.0 — 2026-12-17 — A follow, an unfollow and a pull fire a `publications` change for the owner, so the Publications page loads again.
 */
import { randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { readNodeCard } from '../../node/card.js';
import { safeFetch } from '../../../utils/url-validator.js';
import { readTextCapped, OUTBOUND_READ_MAX_BYTES } from '../../../utils/read-capped.js';
import { logger } from '../../../utils/logger.js';
import { signRequestWithKey } from '../../signed-node-request.js';
import { readSignedDocument, signDocument, type HubKeys, type SignedDocument } from '../network/documents.js';
import {
  CHANGES_KIND, NOTICE_KIND, USE_RIGHT_KIND, holderIdOf, narrowingProblem, tagsProblem, verifyChain, type Tags, type UseRight,
} from './documents.js';
import { PUB_GAII, CHANGES_KEPT, keys, type ChangeEntry } from './store.js';
import { publicationRequestFields } from './holder-ops.js';
import { nodeKeys, OUTSIDER, type Out } from './publisher.js';
import { isExternalAccount } from '../../account/external.js';
import { updateRecord, UNCHANGED } from '../../record-cas.js';
import { emitChange } from '../../event-bus.js';

export interface FollowerDeps { storage: Storage; config: Pick<AimeatConfig, 'nodeId' | 'baseUrl' | 'federationTimeoutMs'> }
type Refusal = { ok: false; status: number; code: string; message: string };
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

export interface FollowRecord {
  spec: 'aimeat.follow/1';
  owner: string;
  publisher: string;
  publisher_owner: string;
  publication: string;
  url: string;
  keys: HubKeys;
  chain: SignedDocument[];
  tags: Tags;
  expires_at: string;
  since: number;
  head: number;
  truncated?: boolean;
  entries: ChangeEntry[];
  followed_at: string;
  pulled_at?: string;
}

const isFollow = (v: unknown): v is FollowRecord => !!v && typeof v === 'object' && (v as FollowRecord).spec === 'aimeat.follow/1';
const notFollowing = (publisher: string, id: string): Refusal => refuse(404, 'NOT_FOLLOWING', `You do not follow "${id}" of ${publisher}. Follow it first with the credential its publisher gave you.`);

async function readFollow(storage: Storage, owner: string, publisher: string, id: string): Promise<FollowRecord | null> {
  const v = (await storage.getMemory(PUB_GAII, keys.follow(owner, publisher, id)))?.value;
  return isFollow(v) ? v : null;
}

function view(f: FollowRecord, withEntries = false) {
  return {
    publisher: f.publisher, publisher_owner: f.publisher_owner, publication: f.publication, url: f.url, tags: f.tags,
    expires_at: f.expires_at, since: f.since, head: f.head, ...(f.truncated ? { truncated: true } : {}),
    followed_at: f.followed_at, ...(f.pulled_at ? { pulled_at: f.pulled_at } : {}),
    ...(withEntries ? { entries: f.entries } : { entries_kept: f.entries.length }),
  };
}

/** Follow a publication with the credential its publisher (or the one who narrowed it) gave this node. */
export async function followOp(
  deps: FollowerDeps, owner: string, input: { publisher_url: string; publication: string; credential: unknown },
): Promise<Out> {
  if (await isExternalAccount(deps.storage, owner)) return refuse(403, 'EXTERNAL_ACCOUNT', OUTSIDER);
  const card = await readNodeCard(input.publisher_url, deps.config.federationTimeoutMs ?? 5000);
  if (!card.ok) return refuse(502, 'PUBLISHER_UNREACHABLE', `The publisher's node did not answer with its card: ${card.detail}`);
  const theirKeys: HubKeys = { publicKey: card.publicKey, pqPublicKey: card.pqPublicKey ?? null };
  // The publisher judges revocation and its narrowing setting; here the chain must be its and end with this node.
  const chain = await verifyChain(input.credential, { publisher: card.nodeId, keys: theirKeys, revoked: new Set(), narrowing: true });
  if (!chain.ok) return chain;
  const mine = await nodeKeys(deps.storage);
  if (!mine || chain.leaf.holder.key !== mine.publicKey) {
    return refuse(403, 'NOT_THIS_NODE', 'The credential names another holder key than this node\'s. Ask for one made for this node\'s key.');
  }
  if (!chain.leaf.publications.includes(input.publication)) return refuse(403, 'NOT_COVERED', 'The credential does not cover that publication.');
  const now = new Date().toISOString();
  const rec: FollowRecord = {
    spec: 'aimeat.follow/1', owner, publisher: card.nodeId, publisher_owner: chain.leaf.owner, publication: input.publication,
    url: input.publisher_url.replace(/\/+$/, ''), keys: theirKeys, chain: input.credential as SignedDocument[], tags: chain.leaf.tags,
    expires_at: chain.leaf.expires_at, since: 0, head: 0, entries: [], followed_at: now,
  };
  await deps.storage.setMemory({
    key: keys.follow(owner, card.nodeId, input.publication), ownerGaii: PUB_GAII, value: rec as never,
    visibility: 'private', tags: ['publication-follow'], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
  } as never);
  emitChange('publications', owner);
  // Ask to be told of changes, at this node's receiver; a publisher that cannot reach it still answers a pull.
  const told = await holderCall(deps, rec, 'notify', { url: `${(deps.config.baseUrl ?? '').replace(/\/+$/, '')}/v1/federation/publication-notice` });
  const pulled = await pullOp(deps, owner, card.nodeId, input.publication);
  return { ok: true, following: view(rec), notices: told.ok, ...(pulled.ok ? { head: pulled.head } : { pull_error: pulled.code }) };
}

export async function listFollowing(deps: FollowerDeps, owner: string): Promise<Out> {
  const rows = await deps.storage.listMemory(PUB_GAII, { prefix: `follow:${owner}:`, limit: 1000 });
  return { ok: true, following: rows.map(r => r.value).filter(isFollow).map(f => view(f)) };
}

/** The local copy: what this node's people and agents read, without asking the publisher. */
export async function readFollowed(deps: FollowerDeps, owner: string, publisher: string, id: string): Promise<Out> {
  const f = await readFollow(deps.storage, owner, publisher, id);
  return f ? { ok: true, following: view(f, true) } : notFollowing(publisher, id);
}

export async function unfollowOp(deps: FollowerDeps, owner: string, publisher: string, id: string): Promise<Out> {
  const f = await readFollow(deps.storage, owner, publisher, id);
  if (!f) return notFollowing(publisher, id);
  await holderCall(deps, f, 'notify', { url: null });
  await deps.storage.deleteMemory(PUB_GAII, keys.follow(owner, publisher, id));
  emitChange('publications', owner);
  return { ok: true, unfollowed: { publisher, publication: id } };
}

/** One signed request to the publisher with this node's credential. */
export async function holderCall(
  deps: FollowerDeps, f: FollowRecord, path: 'query' | 'feedback' | 'ack' | 'notify' | 'revoke', body: Record<string, unknown>,
): Promise<Out> {
  const key = await deps.storage.getNodeKey();
  if (!key) return refuse(503, 'NODE_KEY_MISSING', 'This node has no key yet.');
  const leaf = JSON.parse(f.chain[f.chain.length - 1].text) as UseRight;
  const route = `/v1/federation/publications/${encodeURIComponent(f.publisher_owner)}/${encodeURIComponent(f.publication)}/${path}`;
  const full = { credential: f.chain, ...body };
  const headers = await signRequestWithKey(key.privateKey, holderIdOf(leaf.holder, f.chain.length > 1), f.publisher, publicationRequestFields('POST', route, full));
  let res: Response;
  try {
    res = await safeFetch(`${f.url}${route}`, {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(full),
      signal: AbortSignal.timeout(deps.config.federationTimeoutMs ?? 5000),
    });
  } catch (err) {
    return refuse(502, 'PUBLISHER_UNREACHABLE', `The publisher's node did not answer: ${String(err).slice(0, 200)}`);
  }
  const text = (await readTextCapped(res, OUTBOUND_READ_MAX_BYTES)) ?? '';
  type Answer = { data?: Record<string, unknown>; error?: { code?: string; message?: string } };
  const json = ((): Answer | null => { try { return JSON.parse(text) as Answer; } catch { return null; } })(); // eslint-disable-line aimeat/no-silent-catch -- a body that is not JSON is answered below as the publisher's error
  if (!res.ok || !json?.data) {
    return refuse(res.status >= 400 && res.status < 500 ? res.status : 502, json?.error?.code ?? 'PUBLISHER_ERROR', json?.error?.message ?? `The publisher answered ${res.status}.`);
  }
  return { ok: true, ...json.data };
}

/** Pull the changes after the local copy's head into it. */
export async function pullOp(deps: FollowerDeps, owner: string, publisher: string, id: string): Promise<Out & { head?: number }> {
  if (await isExternalAccount(deps.storage, owner)) return refuse(403, 'EXTERNAL_ACCOUNT', OUTSIDER);
  const f = await readFollow(deps.storage, owner, publisher, id);
  if (!f) return notFollowing(publisher, id);
  const got = await holderCall(deps, f, 'query', { what: 'changes', since: f.head });
  if (!got.ok) return got;
  const read = await readSignedDocument<{ kind: string; publisher: string; publication: string; head: number; truncated: boolean; entries: ChangeEntry[] }>(got.changes, CHANGES_KIND, f.keys);
  if (!read.ok) return refuse(502, 'PUBLISHER_ERROR', 'The changes are not signed by the publisher this node follows.');
  const doc = read.document;
  if (doc.publisher !== f.publisher || doc.publication !== id) return refuse(502, 'PUBLISHER_ERROR', 'The publisher answered for another publication.');
  const saved = await updateRecord<FollowRecord | null>(deps.storage, PUB_GAII, keys.follow(owner, publisher, id), v => (isFollow(v) ? v : null), cur => {
    if (!cur) return UNCHANGED;
    const known = new Set(cur.entries.map(e => e.seq));
    const entries = [...cur.entries, ...doc.entries.filter(e => !known.has(e.seq))].sort((a, b) => a.seq - b.seq).slice(-CHANGES_KEPT);
    return { ...cur, entries, head: Math.max(cur.head, doc.head), ...(doc.truncated ? { truncated: true } : {}), pulled_at: new Date().toISOString() };
  }, { tag: 'publication-follow' });
  emitChange('publications', owner);
  return { ok: true, head: saved?.head ?? f.head, new_entries: doc.entries.length };
}

/** Send, read or acknowledge at the publisher, as the credential's holder. */
export async function followerAsk(
  deps: FollowerDeps, owner: string, publisher: string, id: string,
  what: 'feedback' | 'status' | 'known' | 'ack' | 'notify' | 'revoke', body: Record<string, unknown>,
): Promise<Out> {
  if (await isExternalAccount(deps.storage, owner)) return refuse(403, 'EXTERNAL_ACCOUNT', OUTSIDER);
  const f = await readFollow(deps.storage, owner, publisher, id);
  if (!f) return notFollowing(publisher, id);
  if (what === 'status' || what === 'known') return holderCall(deps, f, 'query', { what });
  return holderCall(deps, f, what, body);
}

/** Narrow this node's credential for someone further down; the publisher must allow it (P12). */
export async function narrowOp(
  deps: FollowerDeps, owner: string, publisher: string, id: string,
  input: { holder_key: string; holder_pq_key?: string; holder_node?: string; label?: string; tags?: Tags; days?: number; may_narrow?: boolean; may_send_feedback?: boolean },
): Promise<Out> {
  if (await isExternalAccount(deps.storage, owner)) return refuse(403, 'EXTERNAL_ACCOUNT', OUTSIDER);
  const f = await readFollow(deps.storage, owner, publisher, id);
  if (!f) return notFollowing(publisher, id);
  const tp = tagsProblem(input.tags);
  if (tp) return refuse(400, 'VALIDATION_ERROR', tp);
  const parent = JSON.parse(f.chain[f.chain.length - 1].text) as UseRight;
  const days = Math.max(1, Math.min(730, input.days ?? 30));
  const end = Math.min(Date.parse(parent.expires_at), Date.now() + days * 86_400_000);
  const child: UseRight = {
    kind: USE_RIGHT_KIND, serial: randomBytes(12).toString('hex'), parent: parent.serial, publisher: parent.publisher, owner: parent.owner,
    publications: [id],
    holder: { key: input.holder_key, ...(input.holder_pq_key ? { pq_key: input.holder_pq_key } : {}), ...(input.holder_node ? { node: input.holder_node } : {}), ...(input.label ? { label: input.label.slice(0, 120) } : {}) },
    tags: { ...parent.tags, ...(input.tags ?? {}) },
    may_send: input.may_send_feedback === false ? [] : parent.may_send,
    may_narrow: input.may_narrow ?? false,
    issued_at: new Date().toISOString(), expires_at: new Date(end).toISOString(),
  };
  const why = narrowingProblem(parent, child);
  if (why) return refuse(403, 'NARROWING_WIDER', why);
  const signed = await signDocument(deps.storage, child);
  if (!signed) return refuse(503, 'NODE_KEY_MISSING', 'This node has no key yet.');
  return { ok: true, serial: child.serial, expires_at: child.expires_at, credential: [...f.chain, signed], publisher_url: f.url };
}

/**
 * The verifier of the 'publication-notice' credential (auth/credential-strategies-node.ts): a notice its
 * publisher signed, of a publication someone on this node follows, checked against the keys this node
 * read from the publisher's card. Nothing is written.
 */
export async function noticeRefusal(deps: FollowerDeps, signed: unknown): Promise<{ ok: true; follows: FollowRecord[] } | Refusal> {
  const peek = (() => { try { return JSON.parse((signed as SignedDocument).text) as { kind?: string; publisher?: string; publication?: string }; } catch { return null; } })(); // eslint-disable-line aimeat/no-silent-catch -- an unreadable notice is answered below
  if (!peek || peek.kind !== NOTICE_KIND || typeof peek.publisher !== 'string' || typeof peek.publication !== 'string') {
    return refuse(400, 'VALIDATION_ERROR', 'A publication notice is a document its publisher signed.');
  }
  const rows = await deps.storage.listMemory(PUB_GAII, { prefix: 'follow:', limit: 5000 });
  const follows = rows.map(r => r.value).filter(isFollow).filter(f => f.publisher === peek.publisher && f.publication === peek.publication);
  if (!follows.length) return refuse(404, 'NOT_FOLLOWING', 'Nobody on this node follows that publication.');
  const read = await readSignedDocument(signed, NOTICE_KIND, follows[0].keys);
  if (!read.ok) return refuse(401, 'INVALID_SIGNATURE', 'The notice is not signed by the publisher.');
  return { ok: true, follows };
}

/** After a checked notice: pull every follow of the publication. Never throws. */
export async function pullFollows(deps: FollowerDeps, follows: FollowRecord[]): Promise<Out> {
  let pulled = 0;
  for (const f of follows) {
    const r = await pullOp(deps, f.owner, f.publisher, f.publication);
    if (r.ok) pulled++;
    else logger.info('A publication pull after a notice failed', { publisher: f.publisher, publication: f.publication, code: r.code });
  }
  return { ok: true, pulled };
}
