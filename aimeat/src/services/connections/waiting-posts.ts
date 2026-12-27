/**
 * @file src/services/connections/waiting-posts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The posts that wait on a person's accounts, read as they would be sent now (TARGET-057).
 *
 *   A post waits for the owner of the channel (`held`) or for the provider's daily allowance (`queued`).
 *   loadWaitingPost puts together what would leave the node at this moment: the text, the parameters
 *   with the delegation's fixed ones laid over them, and the file as it is in the maker's storage now.
 *   Whether it may be sent is asked at the same time, of the rights, the delegation and the account as
 *   they are now, because a post can wait for days and nothing it was asked under has to hold still.
 *
 *   THE FINGERPRINT names the post as somebody read it: every word, parameter and byte that would be
 *   sent, and where. An answer carries the one the person read, so a post that changed after that is
 *   read again before it goes anywhere (waiting-send.ts).
 *
 *   A STOP HAS TWO KINDS. `ended`: the account, the permission or the maker is gone, so this post can
 *   never be sent, and it is closed. Any other stop may pass (the owner signs in to the account again,
 *   turns the permission on, the maker puts the file back), and the post keeps waiting.
 * @structure WaitingDeps · PostStop · LoadedPost · loadWaitingPost · endedStop · WaitingPostView · viewOf ·
 *   answersFor · listWaitingPosts · readWaitingPost · waitingPostFile · countHeldPosts
 * @usage const out = await listWaitingPosts({ storage, config }, caller, { limit: 50 });
 * @version-history
 *   2026-12-27 — A post stops with ACCOUNT_READ_ONLY while an account it needs is read only (consumer accounts
 *     phase 7).
 *   2026-12-26 — A post names the app its channel belongs to now, after a move (security review portion 76).
 *   v1.0.0 — 2026-12-25 — Initial (security review, decisions of portions 53 and 54).
 */
import { createHash } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { ConnectionRecord, DelegationRecord, PublishAttempt, PublishStatus } from '../../models/connection-schemas.js';
import { isGEAI, ownerGhiiOf } from '../../utils/gaii.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { stableStringify } from '../../utils/stable-json.js';
import { accountPauseOf } from '../account/paused.js';
import { ACCOUNT_READ_ONLY } from '../account/read-only.js';
import { askerKind, type AskerKind } from '../permission/approval-standard.js';
import type { CallerContext } from '../caller-context.js';
import { fileTarget } from '../classification/labels.js';
import { systemReader } from '../classification/reader.js';
import { localIdentityExists } from '../account-name/local-identity.js';
import { scheduleActor } from '../schedule/actor.js';
import { labelledAppOf, readDelegationApp } from './delegation-binding.js';
import { publisherRefusal } from './delegation-caller.js';
import { withOutsideRisk } from './outside-content.js';
import { delegatedParams, fileDigest, fileVersion } from './publish-gate.js';
import { makerName } from './waiting-notices.js';

export interface WaitingDeps { storage: Storage; config: AimeatConfig }

/** Why a waiting post is not sent now. `ended`: it never can be, so its wait is over. */
export interface PostStop { code: string; reason: string; ended?: true }
export const MAKER_GONE: Readonly<PostStop> = { code: 'MAKER_GONE', reason: 'The one who made this post is no longer on this server.', ended: true };

export interface LoadedPost {
  attempt: PublishAttempt;
  connection: ConnectionRecord | null;
  /** Null for a post the maker sends to their own account. */
  delegation: DelegationRecord | null;
  /** What would be sent, the delegation's fixed parameters included. */
  params: Record<string, unknown>;
  file: { key: string; name: string; mimeType: string; size: number; sha256: string; bytes: Buffer | null; /** Why its label keeps it here. */ kept: string | null } | null;
  fingerprint: string;
  stop: PostStop | null;
}

const WAITING: PublishStatus[] = ['held', 'queued'];
export const isWaiting = (a: PublishAttempt): boolean => WAITING.includes(a.status);

/** The post was made by the account holder on their own account: no permission is between. */
const isOwn = (a: PublishAttempt, c: ConnectionRecord): boolean => !a.delegationId && a.publisher === c.principal;

/** Why the maker may not send this now: gone, without the permission, deactivated, or not a user of the app. */
async function makerStop(
  deps: WaitingDeps, attempt: PublishAttempt, connection: ConnectionRecord, delegation: DelegationRecord | null,
): Promise<PostStop | null> {
  const { storage, config } = deps;
  const { publisher } = attempt;
  const kind = askerKind(publisher);
  const gone = MAKER_GONE;
  // Another node's person has no account here to look up; a post of theirs on their own account stays theirs.
  const there = await localIdentityExists(storage, config, kind === 'person' ? publisher : ownerGhiiOf(publisher));
  if (there === false || (there === null && delegation)) return gone;
  const actor = await scheduleActor(storage, {
    createdBy: publisher, createdByAgent: kind !== 'person', ownerScope: ownerGhiiOf(publisher), createdAt: attempt.createdAt,
  });
  if (!actor.ok) {
    // An outside app that is only withdrawn can be approved again; everything else here is gone for good.
    const withdrawn = isGEAI(publisher) && await localIdentityExists(storage, config, publisher) === true;
    return withdrawn
      ? { code: 'MAKER_NOT_ALLOWED', reason: `${makerName(publisher)} is not allowed to act on this server now.` }
      : gone;
  }
  if (!actor.isOwner && !scopeIsCovered(actor.scopes, 'connections:use')) {
    return { code: 'MAKER_NOT_ALLOWED', reason: `${makerName(publisher)} no longer has the permission to publish (connections:use).` };
  }
  const off = await accountPauseOf(storage, publisher) ?? await accountPauseOf(storage, connection.principal);
  if (off) return { code: off.state === 'deactivated' ? 'ACCOUNT_DEACTIVATED' : ACCOUNT_READ_ONLY, reason: `An account this post belongs to ${off.is}.` };
  if (!delegation) return null;
  const refusal = await publisherRefusal(deps, publisher, delegation, connection);
  return refusal ? { code: 'MAKER_NOT_ALLOWED', reason: `This post cannot be sent: ${refusal}.` } : null;
}

/** The account or the permission this post was made under is gone. Asks for nothing else, so the job can ask it of every row. */
async function placeOf(storage: Storage, attempt: PublishAttempt): Promise<{
  connection: ConnectionRecord | null; delegation: DelegationRecord | null; stop: PostStop | null;
}> {
  const connection = (await storage.getConnection(attempt.connectionId)) ?? null;
  if (!connection) {
    return { connection, delegation: null, stop: { code: 'NO_CONNECTION', reason: 'The account this post was for is disconnected.', ended: true } };
  }
  if (isOwn(attempt, connection)) return { connection, delegation: null, stop: null };
  const delegation = attempt.delegationId ? (await storage.getDelegation(attempt.delegationId)) ?? null : null;
  return delegation && delegation.connectionId === connection.id
    ? { connection, delegation, stop: null }
    : { connection, delegation: null, stop: { code: 'NO_DELEGATION', reason: 'The permission this post was made under is removed.', ended: true } };
}

/** Whether the wait of `attempt` is over because something it needs is gone for good, or null. */
export async function endedStop(deps: WaitingDeps, attempt: PublishAttempt): Promise<{ connection: ConnectionRecord | null; stop: PostStop } | null> {
  const place = await placeOf(deps.storage, attempt);
  const stop = place.stop ?? await makerStop(deps, attempt, place.connection!, place.delegation);
  return stop?.ended ? { connection: place.connection, stop } : null;
}

/**
 * The post as it would be sent now, and why it cannot be when it cannot. With `bytes` the file is read
 * whole, its digest is taken from what was read, and those same bytes are what the caller sends.
 */
export async function loadWaitingPost(deps: WaitingDeps, attempt: PublishAttempt, opts: { bytes: boolean }): Promise<LoadedPost> {
  const { storage } = deps;
  const { connection, delegation, stop: placeStop } = await placeOf(storage, attempt);
  let stop = placeStop ?? await makerStop(deps, attempt, connection!, delegation);
  const later = (code: string, reason: string): void => { stop ??= { code, reason }; };

  if (!attempt.post) {
    later('POST_NOT_KEPT', 'This post began to wait before this server kept waiting posts, so it cannot be read here. Ask for it to be published again, and it can be read and answered.');
  }
  if (delegation && !delegation.enabled) later('DELEGATION_DISABLED', 'The permission this post was made under is turned off.');
  if (connection && connection.status !== 'active') later('CONNECTION_UNAVAILABLE', 'The account needs a new sign-in before anything can be published there.');

  let params = attempt.post?.params ?? {};
  if (delegation && connection) {
    const merged = delegatedParams(delegation, connection.provider, params);
    if (merged.ok) params = merged.params;
    else later(merged.code, merged.reason);
  }

  let file: LoadedPost['file'] = null;
  if (attempt.storageKey) {
    const { publisher, storageKey: key } = attempt;
    const name = key.split('/').pop() ?? key;
    let row = opts.bytes ? await storage.getStorageFile(publisher, key) : await storage.getStorageFileMeta(publisher, key);
    const asked = attempt.post?.file;
    const unchanged = !!row && !!asked && fileVersion(row) === asked.version;
    // The digest of an unchanged file is known; a changed one is read to take its own.
    if (row && !opts.bytes && !unchanged) row = await storage.getStorageFile(publisher, key);
    if (row) {
      const sha256 = !opts.bytes && unchanged ? asked.sha256 : fileDigest(row.data);
      const workspaceRef = row.workspaceRef;
      const { left } = await systemReader(deps, publisher).leave([key], k => fileTarget(publisher, k, workspaceRef),
        { kind: 'external', to: `connection:${attempt.connectionId}` });
      const kept = left.length ? `The file "${name}" is ${left[0]!.reason}, so it is not published.` : null;
      file = { key, name, mimeType: row.mimeType, size: row.size, sha256, bytes: opts.bytes ? row.data : null, kept };
      if (kept) later('CLASSIFIED', kept);
    } else {
      later('NO_SUCH_FILE', `The file "${name}" is no longer in the storage of the one who made this post.`);
    }
  }

  const fingerprint = createHash('sha256').update(stableStringify({
    caption: attempt.post?.caption ?? null, params, file: file ? [file.key, file.sha256, file.mimeType] : [attempt.storageKey, null, null],
    connection: attempt.connectionId, publisher: attempt.publisher,
  })).digest('hex');
  return { attempt, connection, delegation, params, file, fingerprint, stop };
}

/** One waiting post as its reader gets it, the same on every interface. */
export interface WaitingPostView {
  id: string;
  /** `owner`: the channel owner's answer. `allowance`: the provider's daily allowance, and then it is sent by itself. */
  waits_for: 'owner' | 'allowance';
  provider: string;
  account: string;
  connection_id: string;
  /** The app the permission belongs to; null when the maker posts to their own account. */
  app: string | null;
  asked_by: { principal: string; kind: AskerKind; name: string };
  /** The whole text, or null when it was not kept (a post that waited before this server kept them). */
  text: string | null;
  params: Record<string, unknown>;
  file: { key: string; name: string; mime_type: string; size: number } | null;
  /** Where the file is read, with the same session or token. */
  file_url: string | null;
  asked_at: string;
  /** What an answer sends back: it names this post as it reads here. */
  fingerprint: string;
  can_be_sent: boolean;
  /** Why it cannot be sent now. */
  problem: { code: string; reason: string } | null;
  /** The owner's yes, on a post that waits for the allowance after it. */
  approved: { by: string; at: string } | null;
}

/** The app a permission belongs to, by the author's name when it is known. */
async function appOf(deps: WaitingDeps, d: DelegationRecord): Promise<string> {
  return await labelledAppOf(deps.storage, deps.config.nodeId, d) ?? (await readDelegationApp(deps.storage, deps.config.nodeId, d.id)).app ?? d.appId;
}

export async function viewOf(deps: WaitingDeps, p: LoadedPost): Promise<WaitingPostView> {
  const { attempt, connection, file } = p;
  const approved = attempt.post?.approved;
  return {
    id: attempt.id,
    waits_for: attempt.status === 'held' ? 'owner' : 'allowance',
    provider: connection?.provider ?? 'unknown',
    account: connection?.accountLabel ?? '',
    connection_id: attempt.connectionId,
    app: p.delegation ? await appOf(deps, p.delegation) : null,
    asked_by: { principal: attempt.publisher, kind: askerKind(attempt.publisher), name: makerName(attempt.publisher) },
    text: attempt.post?.caption ?? null,
    params: p.params,
    file: file ? { key: file.key, name: file.name, mime_type: file.mimeType, size: file.size } : null,
    file_url: file ? `/v1/connections/waiting/${encodeURIComponent(attempt.id)}/file` : null,
    asked_at: attempt.createdAt,
    fingerprint: p.fingerprint,
    can_be_sent: !p.stop,
    problem: p.stop ? { code: p.stop.code, reason: p.stop.reason } : null,
    approved: approved ? { by: approved.by, at: approved.at } : null,
  };
}

export type Refusal = { ok: false; status: number; code: string; reason: string; details?: Record<string, unknown> };

/**
 * Who reads and answers the posts that wait on an account: the person, and an agent of theirs that may
 * manage connections. An app acts in the person's name under the person's own identity, so a post it
 * made cannot be told from one of theirs, and it could answer its own.
 */
export function answersFor(caller: CallerContext): Refusal | null {
  if (caller.inPerson) return null;
  if (caller.kind === 'agent' && !caller.anonymous && caller.has('connections:write')) return null;
  return {
    ok: false, status: 403, code: 'ACCESS_DENIED',
    reason: 'The posts that wait on a person\'s accounts are read and answered by that person, or by an agent of theirs with the permission connections:write.',
  };
}

/** The attempt, when it waits or waited on an account of the caller's own, else null. */
export async function postOnOwnAccount(deps: WaitingDeps, caller: CallerContext, id: string): Promise<{ attempt: PublishAttempt; connection: ConnectionRecord } | null> {
  const attempt = await deps.storage.getPublishAttempt(id);
  const connection = attempt ? await deps.storage.getConnection(attempt.connectionId) : undefined;
  return attempt && connection && ownerGhiiOf(connection.principal) === caller.ownerGhii ? { attempt, connection } : null;
}

export const NO_SUCH_POST: Refusal = { ok: false, status: 404, code: 'NOT_FOUND', reason: 'No such post waits on an account of yours.' };

export const LIST_LIMIT = { default: 50, max: 100 };
/** An article waits as one post, so a page also ends at this many characters. It always has one post. */
const PAGE_CHARS = 100_000;

/** The place of a post in the list: what needs an answer before what only waits, then the longest wait first. */
const placeInList = (a: PublishAttempt): string => `${a.status === 'held' ? 0 : 1}.${a.createdAt}.${a.id}`;

/** The posts that wait on the caller's accounts, in pages: `cursor` is the `next_cursor` of the page before. */
export async function listWaitingPosts(deps: WaitingDeps, caller: CallerContext, opts: { limit?: number; cursor?: string } = {}) {
  const refused = answersFor(caller);
  if (refused) return refused;
  const all = (await deps.storage.listPublishAttempts({ channelOwner: caller.ownerGhii, status: WAITING }))
    .map(attempt => ({ attempt, place: placeInList(attempt) }))
    .sort((a, b) => (a.place < b.place ? -1 : 1));
  const rest = opts.cursor ? all.filter(r => r.place > opts.cursor!) : all;
  const limit = Math.min(Math.max(opts.limit ?? LIST_LIMIT.default, 1), LIST_LIMIT.max);
  const posts: WaitingPostView[] = [];
  let chars = 0;
  for (const { attempt } of rest.slice(0, limit)) {
    const view = await viewOf(deps, await loadWaitingPost(deps, attempt, { bytes: false }));
    chars += JSON.stringify(view).length;
    if (posts.length && chars > PAGE_CHARS) break;
    posts.push(view);
  }
  return {
    ok: true as const,
    data: await withOutsideRisk(deps, caller, { ref: 'waiting-posts', content: posts.map(wordsOf) }, {
      posts, total: all.length, next_cursor: posts.length < rest.length ? rest[posts.length - 1]!.place : null,
      connections_enabled: deps.config.connectionsEnabled,
    }),
  };
}

/** What a waiting post says in somebody else's words, for the content risk marks. */
export const wordsOf = (p: WaitingPostView): unknown => [p.text, p.params, p.file?.name];

/** One waiting post, as the list gives it. */
export async function readWaitingPost(deps: WaitingDeps, caller: CallerContext, id: string) {
  const refused = answersFor(caller);
  if (refused) return refused;
  const own = await postOnOwnAccount(deps, caller, id);
  if (!own || !isWaiting(own.attempt)) return NO_SUCH_POST;
  const post = await viewOf(deps, await loadWaitingPost(deps, own.attempt, { bytes: false }));
  return { ok: true as const, data: await withOutsideRisk(deps, caller, { ref: `waiting-post:${id}`, content: wordsOf(post) }, { post }) };
}

/** The file of a waiting post, for its reader. A file its label keeps on this node is not served to someone else. */
export async function waitingPostFile(
  deps: WaitingDeps, caller: CallerContext, id: string,
): Promise<Refusal | { ok: true; name: string; mimeType: string; bytes: Buffer }> {
  const refused = answersFor(caller);
  if (refused) return refused;
  const own = await postOnOwnAccount(deps, caller, id);
  if (!own || !isWaiting(own.attempt)) return NO_SUCH_POST;
  const { file } = await loadWaitingPost(deps, own.attempt, { bytes: true });
  if (file?.kept) return { ok: false, status: 403, code: 'CLASSIFIED', reason: file.kept };
  if (!file?.bytes) return { ok: false, status: 404, code: 'NO_SUCH_FILE', reason: 'This post has no file, or the file is no longer there.' };
  return { ok: true, name: file.name, mimeType: file.mimeType, bytes: file.bytes };
}

/** How many posts wait for this person's answer. */
export const countHeldPosts = (storage: Storage, ownerGhii: string): Promise<number> =>
  storage.countPublishAttempts({ channelOwner: ownerGhii, status: 'held' });
