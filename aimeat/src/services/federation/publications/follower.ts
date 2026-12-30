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
 * @structure FollowRecord · followOp() · listFollowing() · readFollowed() · unfollowOp() · stopNotices() · FollowCall ·
 *   holderCall() · pullOp() · followerAsk() · narrowOp() · CheckedNotice · noticeRefusal() · pullFollows()
 * @usage await followOp(deps, owner, { publisher_url, publication, credential });
 * @version-history
 *   2026-12-30 — A change of another form is left out of the copy and the rest arrive, a list that cannot be read is
 *     refused, and a number past the publisher's own changes no longer skips the later ones (security review portion 98).
 *   2026-12-24 — A home computer is asked through its connection, and tells the AIMEAT it joined its address there.
 *   v1.3.1 — 2026-12-24 — The publisher's address is read in one pass (stripTrailingSlashes).
 *   v1.4.0 — 2026-12-24 — Following a publication id that is already followed from another publisher of the same
 *     node is refused with ALREADY_FOLLOWING; it replaced the first follow, which then got no more changes
 *     (Jouni, 2026-12-24).
 *   v1.3.0 — 2026-12-23 — A notice is checked with each publisher key held here, inside five minutes and once, and has
 *     one answer when it reaches no follow; a long stream is pulled in parts; a request carries this node's
 *     ML-DSA-65 signature; a follow ends when its publisher's account was erased (security review portion 47).
 *     A pull writes only into the follow it began from, an unfollow stops the notices only when nobody here
 *     follows with the same credential, and a follow that crosses the erasure of the account leaves nothing
 *     (change-prover run on portion 47). The account is read before the publisher's card, and a follow that
 *     is not kept stops its notices at the publisher (run 2).
 *   v1.0.0 — 2026-12-16 — Initial (federation phase E).
 *   v1.2.0 — 2026-12-17 — An outsider's account (federation phase D.1) follows nothing, EXTERNAL_ACCOUNT: the node's key
 *     would ask and send feedback in the company's name. A follow made before the mark neither pulls, asks nor
 *     narrows (change-prover run); unfollowing stays its own.
 *   v1.1.0 — 2026-12-17 — A follow, an unfollow and a pull fire a `publications` change for the owner, so the Publications page loads again.
 */
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { readNodeCard } from '../../node/card.js';
import { safeFetch, stripTrailingSlashes } from '../../../utils/url-validator.js';
import { readTextCapped, OUTBOUND_READ_MAX_BYTES } from '../../../utils/read-capped.js';
import { listValue, objectValue, wholeValue } from '../../../utils/stored-value.js';
import { logger } from '../../../utils/logger.js';
import { signedMessageRefusalOnNode, signRequestWithKey } from '../../signed-node-request.js';
import { pqRequestHeaders } from '../../../auth/pq-request.js';
import { readSignedDocument, signDocument, type HubKeys, type SignedDocument } from '../network/documents.js';
import {
  CHANGES_KIND, NOTICE_KIND, USE_RIGHT_KIND, holderIdOf, narrowingProblem, tagsProblem, verifyChain, type Tags, type UseRight,
} from './documents.js';
import { PUB_GAII, CHANGES_KEPT, erasedMeanwhile, keys, publicationKeys, type ChangeEntry } from './store.js';
import { publicationRequestFields } from './holder-ops.js';
import { ACCOUNT_GONE, nodeKeys, OUTSIDER, type Out } from './publisher.js';
import { isExternalAccount } from '../../account/external.js';
import { updateRecord, UNCHANGED } from '../../record-cas.js';
import { emitChange } from '../../event-bus.js';
import { federationBaseUrl } from '../../../utils/home-route.js';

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
  /** Which act of following this is: a later one of the same publication has another. Absent on one made before 2026-12-23. */
  follow_id?: string;
  pulled_at?: string;
  /** When the publisher's account was erased: the copy stays and nothing more is asked. */
  ended_at?: string;
}

const isFollow = (v: unknown): v is FollowRecord => !!v && typeof v === 'object' && (v as FollowRecord).spec === 'aimeat.follow/1';
const notFollowing = (publisher: string, id: string): Refusal => refuse(404, 'NOT_FOLLOWING', `You do not follow "${id}" of ${publisher}. Follow it first with the credential its publisher gave you.`);
const alreadyFollowing = (f: FollowRecord, asked: string): Refusal => refuse(409, 'ALREADY_FOLLOWING',
  `You already follow "${f.publication}" of ${f.publisher_owner} on ${f.publisher}, and one publication id of one server is followed from one publisher at a time. `
  + `Your follow stays as it was. To follow the one of ${asked}, unfollow "${f.publication}" of ${f.publisher} first, or ask ${asked} to publish it under another id.`);

async function readFollow(storage: Storage, owner: string, publisher: string, id: string): Promise<FollowRecord | null> {
  const v = (await storage.getMemory(PUB_GAII, keys.follow(owner, publisher, id)))?.value;
  return isFollow(v) ? v : null;
}

function view(f: FollowRecord, withEntries = false) {
  return {
    publisher: f.publisher, publisher_owner: f.publisher_owner, publication: f.publication, url: f.url, tags: f.tags,
    expires_at: f.expires_at, since: f.since, head: f.head, ...(f.truncated ? { truncated: true } : {}),
    followed_at: f.followed_at, ...(f.pulled_at ? { pulled_at: f.pulled_at } : {}), ...(f.ended_at ? { ended_at: f.ended_at } : {}),
    ...(withEntries ? { entries: f.entries } : { entries_kept: f.entries.length }),
  };
}

const sameFollow = (a: FollowRecord, b: FollowRecord): boolean => (a.follow_id ?? a.followed_at) === (b.follow_id ?? b.followed_at);
/** Where this node takes a publisher's change notices. */
const noticeUrl = (deps: FollowerDeps, publisher: string): string => `${(federationBaseUrl(deps.config, publisher) ?? '').replace(/\/+$/, '')}/v1/federation/publication-notice`;

/** Follow a publication with the credential its publisher (or the one who narrowed it) gave this node. */
export async function followOp(
  deps: FollowerDeps, owner: string, input: { publisher_url: string; publication: string; credential: unknown },
): Promise<Out> {
  // Read before the publisher's card is waited for: a session of the account asks, so an account that is not
  // there was erased since the session was read.
  const was = await deps.storage.getOwner(owner);
  if (!was) return ACCOUNT_GONE;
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
    url: stripTrailingSlashes(input.publisher_url), keys: theirKeys, chain: input.credential as SignedDocument[], tags: chain.leaf.tags,
    expires_at: chain.leaf.expires_at, since: 0, head: 0, entries: [], followed_at: now, follow_id: randomUUID(),
  };
  const key = keys.follow(owner, card.nodeId, input.publication);
  const gone = () => erasedMeanwhile(deps.storage, owner, was, key, v => isFollow(v) && sameFollow(v, rec));
  // A new follow replaces the one before it of the same publisher. It is written on the version it read, so a
  // pull of that one that is under way writes again on what is there now, and finds another follow (pullOp).
  // The key names the publisher's node and not its account, so a follow of another account's publication with
  // the same id stays, and this one is refused. One whose publisher was erased stays too: its copy is kept
  // until the person unfollows it.
  const stored = await updateRecord<FollowRecord | null>(deps.storage, PUB_GAII, key, v => (isFollow(v) ? v : null),
    cur => (cur && cur.publisher_owner !== rec.publisher_owner ? UNCHANGED : rec),
    { tag: 'publication-follow', firstVersion: randomInt(1, 1_000_000_000) });
  if (await gone()) return ACCOUNT_GONE;
  if (stored && stored.publisher_owner !== rec.publisher_owner) return alreadyFollowing(stored, rec.publisher_owner);
  emitChange('publications', owner);
  // Ask to be told of changes, at this node's receiver; a publisher that cannot reach it still answers a pull.
  const told = await holderCall(deps, rec, 'notify', { url: noticeUrl(deps, card.nodeId) });
  const pulled = await pullOp(deps, owner, card.nodeId, input.publication);
  if (await gone()) {
    await stopNotices(deps, rec);
    return ACCOUNT_GONE;
  }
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
  await deps.storage.deleteMemory(PUB_GAII, keys.follow(owner, publisher, id));
  emitChange('publications', owner);
  if (!f.ended_at) await stopNotices(deps, f);
  return { ok: true, unfollowed: { publisher, publication: id } };
}

/** Whether somebody on this node follows with the credential of `f`: every serial of it, the publisher's first. */
async function followedWith(storage: Storage, f: FollowCall): Promise<boolean> {
  const serials = (chain: SignedDocument[]): string => JSON.stringify(chain.map(d => (JSON.parse(d.text) as UseRight).serial));
  const mine = serials(f.chain);
  const end = `:${f.publisher}:${f.publication}`;
  for await (const key of publicationKeys(storage, 'follow:')) {
    if (!key.endsWith(end)) continue;
    const other = (await storage.getMemory(PUB_GAII, key))?.value;
    if (isFollow(other) && other.publisher === f.publisher && other.publication === f.publication && !other.ended_at && serials(other.chain) === mine) return true;
  }
  return false;
}

/**
 * Ask the publisher to stop the notices of a follow that has been removed here. The publisher keeps one
 * address for one credential, and two people here may follow with the same one: while somebody still does,
 * nothing is asked and their notices go on (Jouni, 2026-12-23). Somebody may follow with it while the
 * request is under way, so that is read again after it.
 */
export async function stopNotices(deps: FollowerDeps, f: FollowCall): Promise<Out> {
  if (await followedWith(deps.storage, f)) return { ok: true };
  const out = await holderCall(deps, f, 'notify', { url: null });
  if (out.ok && await followedWith(deps.storage, f)) return holderCall(deps, f, 'notify', { url: noticeUrl(deps, f.publisher) });
  return out;
}

/** What a request to a publisher needs of a follow. */
export type FollowCall = Pick<FollowRecord, 'publisher' | 'publisher_owner' | 'publication' | 'url' | 'chain'>;

/** One signed request to the publisher with this node's credential: with its Ed25519 and its ML-DSA-65 key. */
export async function holderCall(
  deps: FollowerDeps, f: FollowCall, path: 'query' | 'feedback' | 'ack' | 'notify' | 'revoke', body: Record<string, unknown>,
): Promise<Out> {
  const key = await deps.storage.getNodeKey();
  if (!key) return refuse(503, 'NODE_KEY_MISSING', 'This node has no key yet.');
  const leaf = JSON.parse(f.chain[f.chain.length - 1].text) as UseRight;
  const route = `/v1/federation/publications/${encodeURIComponent(f.publisher_owner)}/${encodeURIComponent(f.publication)}/${path}`;
  const full = { credential: f.chain, ...body };
  const headers = await signRequestWithKey(key.privateKey, holderIdOf(leaf.holder, f.chain.length > 1), f.publisher, publicationRequestFields('POST', route, full));
  const url = `${f.url}${route}`;
  const text = JSON.stringify(full);
  // The key is this node's whatever id the credential gives its holder, so the node is named here.
  const pq = pqRequestHeaders(url, { method: 'POST', body: text, headers: { 'x-source-node': deps.config.nodeId } });
  let res: Response;
  try {
    res = await safeFetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers, ...pq }, body: text,
      signal: AbortSignal.timeout(deps.config.federationTimeoutMs ?? 5000), toPeer: true,
    });
  } catch (err) {
    return refuse(502, 'PUBLISHER_UNREACHABLE', `The publisher's node did not answer: ${String(err).slice(0, 200)}`);
  }
  const answer = (await readTextCapped(res, OUTBOUND_READ_MAX_BYTES)) ?? '';
  type Answer = { data?: Record<string, unknown>; error?: { code?: string; message?: string } };
  const json = ((): Answer | null => { try { return JSON.parse(answer) as Answer; } catch { return null; } })(); // eslint-disable-line aimeat/no-silent-catch -- a body that is not JSON is answered below as the publisher's error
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
  if (f.ended_at) return hasEnded(id);
  let head = f.head;
  let taken = 0;
  // One document holds a part of a long stream (holder-ops.ts changesOp), so ask from the last number
  // until there is no more.
  for (let round = 0; round < PULL_ROUNDS; round++) {
    const got = await holderCall(deps, f, 'query', { what: 'changes', since: head });
    if (!got.ok) return taken ? { ok: true, head, new_entries: taken, more: true, pull_error: got.code } : got;
    const read = await readSignedDocument<ChangesDocument>(got.changes, CHANGES_KIND, f.keys);
    if (!read.ok) {
      return read.code === 'DOCUMENT_TOO_LONG'
        ? refuse(502, 'PUBLISHER_ERROR', 'The publisher sent more changes at once than this node reads as one document. Its server runs a version that does not divide them: tell the publisher.')
        : refuse(502, 'PUBLISHER_ERROR', 'The changes are not signed by the publisher this node follows.');
    }
    const doc = read.document;
    if (doc.publisher !== f.publisher || doc.publication !== id) return refuse(502, 'PUBLISHER_ERROR', 'The publisher answered for another publication.');
    const upTo = wholeValue(doc.head);
    const asked = head;
    const fitting = upTo === undefined ? undefined : listValue(doc.entries, Number.MAX_SAFE_INTEGER, e => changeOf(e, asked, upTo));
    if (upTo === undefined || !fitting) return refuse(502, 'PUBLISHER_ERROR', 'The publisher\'s list of changes cannot be read. Tell the publisher; the copy on this server stays as it is.');
    // Only into the follow this pull began from: one made since starts from an empty copy and its own pull
    // fills it, and the head of this document there would leave out every change before it.
    let kept = false;
    const saved = await updateRecord<FollowRecord | null>(deps.storage, PUB_GAII, keys.follow(owner, publisher, id), v => (isFollow(v) ? v : null), cur => {
      kept = !!cur && sameFollow(cur, f);
      if (!cur || !kept) return UNCHANGED;
      const known = new Set(cur.entries.map(e => e.seq));
      const added = fitting.filter(e => !known.has(e.seq) && !!known.add(e.seq));
      const entries = [...cur.entries, ...added].sort((a, b) => a.seq - b.seq).slice(-CHANGES_KEPT);
      // The publisher has fewer changes than the number asked from, so that number was too high: go back to
      // the last change held here, or the changes between the two are never asked for.
      const next = upTo < asked && cur.head === asked
        ? cur.entries.reduce((last, e) => (e.seq <= upTo && e.seq > last ? e.seq : last), 0)
        : Math.max(cur.head, upTo);
      return { ...cur, entries, head: next, ...(doc.truncated ? { truncated: true } : {}), pulled_at: new Date().toISOString() };
    }, { tag: 'publication-follow' });
    if (!kept || !saved) return { ok: true, head: saved?.head ?? head, new_entries: taken };
    taken += fitting.length;
    head = saved.head;
    if (head < asked) continue;
    if (!doc.more || head <= asked) { emitChange('publications', owner); return { ok: true, head, new_entries: taken }; }
  }
  emitChange('publications', owner);
  return { ok: true, head, new_entries: taken, more: true };
}

/** The changes document a publisher signs (holder-ops.ts changesOp); `more` when it holds a part of the stream. */
interface ChangesDocument { kind: string; publisher: string; publication: string; head: unknown; truncated: boolean; more?: boolean; entries: unknown }

/** One change of the publisher's document as it was signed, or undefined when it is not a change after `since` up to `head`. */
function changeOf(raw: unknown, since: number, head: number): ChangeEntry | undefined {
  const e = objectValue(raw);
  if (!e || wholeValue(e.seq, since + 1, head) === undefined) return undefined;
  if (typeof e.at !== 'string' || typeof e.kind !== 'string' || typeof e.title !== 'string') return undefined;
  if ([e.text, e.version].some(v => v != null && typeof v !== 'string') || (e.ref != null && !objectValue(e.ref))) return undefined;
  return raw as ChangeEntry;
}
/** The most documents one pull asks for; what is left comes with the next pull. */
const PULL_ROUNDS = 20;
const hasEnded = (id: string): Refusal => refuse(409, 'PUBLICATION_ENDED', `The publisher of "${id}" closed its account, so the publication gets no more changes. The copy on this server stays until you unfollow it.`);

/** Send, read or acknowledge at the publisher, as the credential's holder. */
export async function followerAsk(
  deps: FollowerDeps, owner: string, publisher: string, id: string,
  what: 'feedback' | 'status' | 'known' | 'ack' | 'notify' | 'revoke', body: Record<string, unknown>,
): Promise<Out> {
  if (await isExternalAccount(deps.storage, owner)) return refuse(403, 'EXTERNAL_ACCOUNT', OUTSIDER);
  const f = await readFollow(deps.storage, owner, publisher, id);
  if (!f) return notFollowing(publisher, id);
  if (f.ended_at) return hasEnded(id);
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
export async function noticeRefusal(deps: FollowerDeps, signed: unknown): Promise<{ ok: true; notice: CheckedNotice } | Refusal> {
  const peek = ((): Partial<NoticeDocument> | null => { try { return JSON.parse((signed as SignedDocument).text) as Partial<NoticeDocument>; } catch { return null; } })(); // eslint-disable-line aimeat/no-silent-catch -- an unreadable notice is answered below
  if (!peek || peek.kind !== NOTICE_KIND || typeof peek.publisher !== 'string' || typeof peek.publication !== 'string') {
    return refuse(400, 'VALIDATION_ERROR', 'A publication notice is a document its publisher signed.');
  }
  // One answer whether nobody follows the publication or its publisher did not sign the notice: who
  // follows what is not said to a caller that proved nothing.
  const nobody = refuse(404, 'NOT_FOLLOWING', 'This node follows no publication whose publisher signed this notice.');
  const groups = await followsByKey(deps.storage, peek.publisher, peek.publication, peek.owner);
  for (const group of groups) {
    const read = await readSignedDocument<NoticeDocument>(signed, NOTICE_KIND, group.keys);
    if (!read.ok) continue;
    const n = read.document;
    // A notice passes inside five minutes of its signing and once (signed-node-request.ts).
    const again = await signedMessageRefusalOnNode(n.publisher, n.at, read.signed.signature);
    if (again) return again;
    return { ok: true, notice: { follows: group.follows, ...(n.gone === true && typeof n.erased_at === 'string' ? { erasedAt: n.erased_at } : {}) } };
  }
  return nobody;
}

/** A notice as its publisher signed it. */
interface NoticeDocument {
  kind: typeof NOTICE_KIND; publisher: string; owner?: string; publication: string; at: string;
  /** The publisher's account was erased, and the publication with it (erased.ts). */
  gone?: boolean;
  erased_at?: string;
}
/** A follow by its key: whose it is and of what. */
export interface FollowRef { owner: string; publisher: string; publication: string }
/** What a checked notice reaches: the follows whose publisher signed it, and the time when that publisher's account was erased. */
export interface CheckedNotice { follows: FollowRef[]; erasedAt?: string }

/** The most different publisher keys one notice is checked with, those most follows hold first. */
const KEYS_TRIED = 50;

/**
 * The follows on this node of `publication` of `publisher`, by the publisher keys each one holds: two
 * people here may have read another card for the same node id, and one's copy never decides for the other.
 *
 * WHAT IT READS before any signature is checked: the key of every follow row on this node, without its
 * value, and then the rows of the named publication one at a time.
 */
async function followsByKey(storage: Storage, publisher: string, publication: string, publisherOwner?: string): Promise<Array<{ keys: HubKeys; follows: FollowRef[] }>> {
  const groups = new Map<string, { keys: HubKeys; follows: FollowRef[] }>();
  const end = `:${publisher}:${publication}`;
  for await (const key of publicationKeys(storage, 'follow:')) {
    if (!key.endsWith(end)) continue;
    const f = (await storage.getMemory(PUB_GAII, key))?.value;
    if (!isFollow(f) || f.publisher !== publisher || f.publication !== publication || f.ended_at) continue;
    if (publisherOwner !== undefined && f.publisher_owner !== publisherOwner) continue;
    const id = `${f.keys.publicKey}\n${f.keys.pqPublicKey ?? ''}`;
    const group = groups.get(id) ?? { keys: f.keys, follows: [] };
    group.follows.push({ owner: f.owner, publisher, publication });
    groups.set(id, group);
  }
  return [...groups.values()].sort((a, b) => b.follows.length - a.follows.length).slice(0, KEYS_TRIED);
}

/**
 * After a checked notice: pull every follow of the publication it reaches, or mark them ended when the
 * publisher's account was erased. Never throws.
 */
export async function pullFollows(deps: FollowerDeps, notice: CheckedNotice): Promise<Out> {
  if (notice.erasedAt) return { ok: true, pulled: 0, ended: await endFollows(deps, notice.follows, notice.erasedAt) };
  let pulled = 0;
  for (const f of notice.follows) {
    const r = await pullOp(deps, f.owner, f.publisher, f.publication);
    if (r.ok) pulled++;
    else logger.info('A publication pull after a notice failed', { publisher: f.publisher, publication: f.publication, code: r.code });
  }
  return { ok: true, pulled };
}

/**
 * Mark the follows whose credential was made before `erasedAt` as ended. The local copy stays, for the
 * people here work with it; a credential from a later account of the same name is not touched.
 */
async function endFollows(deps: FollowerDeps, follows: FollowRef[], erasedAt: string): Promise<number> {
  let ended = 0;
  for (const r of follows) {
    let wrote = false;
    await updateRecord<FollowRecord | null>(deps.storage, PUB_GAII, keys.follow(r.owner, r.publisher, r.publication), v => (isFollow(v) ? v : null), cur => {
      wrote = false;
      if (!cur || cur.ended_at) return UNCHANGED;
      const root = JSON.parse(cur.chain[0]!.text) as UseRight;
      if (!(Date.parse(root.issued_at) < Date.parse(erasedAt))) return UNCHANGED;
      wrote = true;
      return { ...cur, ended_at: erasedAt };
    }, { tag: 'publication-follow' });
    if (!wrote) continue;
    ended++;
    emitChange('publications', r.owner);
  }
  return ended;
}
