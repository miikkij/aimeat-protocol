/**
 * @file history.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a principal has published through this node, and the replies to one item of
 *   it: the two reads the REST routes and the MCP tools share (2026-10-15). Moved here from the
 *   route so the MCP door calls the same function instead of a second copy of the lookup and the
 *   ownership check.
 *
 *   ABSENT AND NOT-YOURS ANSWER ALIKE, as everywhere in connections: an attempt id of somebody
 *   else's answers NOT_FOUND with the same sentence as one that never existed.
 *
 *   WHOSE ITEMS. Both reads take the HOLDERS the caller may read (services/connections/access.ts
 *   connectionHoldersOf, purpose 'read'): the caller always, and the owner too when an agent holds
 *   connections:read-as-owner, the word the owner ticks by hand and no wildcard covers. Without it
 *   an agent reads only what it published itself, so a reply-reading agent saw nothing of what its
 *   owner sent from LÄHETIN (Jouni, 2026-10-16: an agent may read the owner's publish history and
 *   the replies with the owner's permission). Reading only: publishing stays on the caller's own
 *   connections and connections:use.
 * @structure listPublishHistory · attemptOf · publishedItemOf · repliesForAttempt
 * @usage const items = await listPublishHistory(storage, holders, 50);
 * @version-history
 *   v1.4.0 — 2026-12-25 — An item carries the text of the post (`caption`), when the node kept it.
 *   v1.3.0 — 2026-12-25 — attemptOf and publishedItemOf: the replies and the metrics ask one function
 *     whose item it is and whether it is public, so an agent on connections:read-as-owner reads the
 *     metrics of its owner's items as it reads their replies. An item with a public part and an unknown
 *     rest is a published one (security review portion 54).
 *   v1.2.0 — 2026-12-05 — The history also holds the recorded writes into a holder's account (a
 *     calendar event, services/connections/write-history.ts), whoever wrote: each such item carries
 *     `kind`, `event` (calendar, start, end, title) and `writer`.
 *   v1.1.0 — 2026-10-16 — Both reads take the holders instead of one principal, so an agent with
 *     connections:read-as-owner reads its owner's items; each history item says whose it is
 *     (`holder`: own | owner).
 *   v1.0.0 — 2026-10-15 — The history projection moved from routes/connections.ts unchanged;
 *     repliesForAttempt is new.
 */

import type { Storage } from '../../storage/interface.js';
import type { ConnectionRecord, PublishAttempt, PublishHistoryItem } from '../../models/connection-schemas.js';
import { findProvider } from './providers.js';
import { ensureFreshCredential } from './refresh.js';
import type { ConnectContext } from './oauth.js';
import { readReplies, type Reply } from './internal/replies.js';
import { EVENT_LABEL_PREFIX, parseEventLabel } from './internal/calendar-event.js';

/**
 * The history of every holder the caller may read, newest first. `holders[0]` is the caller; a
 * second holder is the owner (connectionHoldersOf). One lookup per kind and holder, never one per row.
 */
export async function listPublishHistory(
  storage: Storage, holders: readonly string[], limit: number,
): Promise<PublishHistoryItem[]> {
  const cap = Math.min(Math.max(limit, 1), 200);
  const [perHolder, connectionLists] = await Promise.all([
    Promise.all(holders.map(h => storage.listPublishAttempts({ publisher: h }))),
    Promise.all(holders.map(h => storage.listConnections({ principal: h }))),
  ]);
  const byId = new Map(connectionLists.flat().map(c => [c.id, c]));
  // What was WRITTEN into a holder's account by somebody else acting for them (an agent adding an
  // event to its owner's calendar): the account's holder sees every recorded write to it, whoever
  // wrote. Only recorded writes, by their label: a publish through a shared channel stays its
  // publisher's own item, as before.
  const written = byId.size
    ? (await storage.listPublishAttempts({ connectionId: [...byId.keys()] })).filter(a => a.storageKey.startsWith(EVENT_LABEL_PREFIX))
    : [];
  const seen = new Set<string>();
  const attempts = [...perHolder.flat(), ...written]
    .filter(a => (seen.has(a.id) ? false : (seen.add(a.id), true)))
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
    .slice(0, cap);
  // An agent that wrote into its owner's calendar on connections:use may name that account: it
  // wrote through it. Looked up one by one, for the recorded writes on this page only.
  for (const a of attempts) {
    if (byId.has(a.connectionId) || !a.storageKey.startsWith(EVENT_LABEL_PREFIX)) continue;
    const c = await storage.getConnection(a.connectionId);
    if (c) byId.set(c.id, c);
  }
  const metrics = await storage.latestPublishMetrics(attempts.map(a => a.id));
  return attempts.map(a => {
    const c = byId.get(a.connectionId);
    const event = parseEventLabel(a.storageKey);
    return {
      id: a.id,
      // A recorded write belongs to the account it went into; a publish to whoever published it.
      holder: (event && c ? c.principal === holders[0] : a.publisher === holders[0]) ? 'own' as const : 'owner' as const,
      ...(event ? { kind: 'calendar-event' as const, event, writer: a.publisher } : {}),
      connectionId: a.connectionId,
      // A connection that has since been disconnected leaves its history behind. Saying
      // "(disconnected)" beats a blank where an account name should be.
      provider: c?.provider ?? 'unknown',
      accountLabel: c?.accountLabel ?? '(disconnected)',
      status: a.status,
      externalRef: a.externalRef,
      storageKey: a.storageKey,
      error: a.error,
      caption: a.caption,
      createdAt: a.createdAt,
      latest: metrics.get(a.id) ?? null,
    };
  });
}

/** The attempt `attemptId` when one of `holders` published it, else null: absent and not-yours answer alike. */
export async function attemptOf(storage: Storage, holders: readonly string[], attemptId: string): Promise<PublishAttempt | null> {
  const attempt = await storage.getPublishAttempt(attemptId);
  return attempt && holders.includes(attempt.publisher) ? attempt : null;
}

export type PublishedItem =
  | { ok: true; attempt: PublishAttempt; externalRef: string; connection: ConnectionRecord }
  | { ok: false; status: 400 | 404; code: 'NOT_FOUND' | 'NOT_PUBLISHED'; reason: string };

/**
 * A public item of a holder's, with the account it went to: what a reading of its replies or its
 * numbers starts from. An unconfirmed item with an address has a public part (a thread that stopped
 * half way), so it can be read too.
 */
export async function publishedItemOf(storage: Storage, holders: readonly string[], attemptId: string): Promise<PublishedItem> {
  const attempt = await attemptOf(storage, holders, attemptId);
  if (!attempt) return { ok: false, status: 404, code: 'NOT_FOUND', reason: 'no such published item of yours' };
  if ((attempt.status !== 'done' && attempt.status !== 'unconfirmed') || !attempt.externalRef) {
    return { ok: false, status: 400, code: 'NOT_PUBLISHED', reason: 'that item was never published, so there is nothing to read about it' };
  }
  // The account must be the publisher's own: an item never reads through somebody else's credential.
  const connection = await storage.getConnection(attempt.connectionId);
  if (!connection || connection.principal !== attempt.publisher) {
    return { ok: false, status: 404, code: 'NOT_FOUND', reason: 'the account it went to is gone' };
  }
  return { ok: true, attempt, externalRef: attempt.externalRef, connection };
}

export type RepliesForAttempt =
  | { ok: true; attemptId: string; provider: string; url: string; replies: Reply[]; truncated: boolean; note?: string; fetchedAt: string }
  | { ok: false; status: 400 | 404 | 409 | 502 | 503; code: string; reason: string };

/**
 * The replies to one item a holder published (the caller, or the owner on read-as-owner). A refusal
 * the platform will never change is a 409 NOT_READABLE (LinkedIn, comments turned off, a deleted
 * post); one that may pass is a 502.
 */
export async function repliesForAttempt(
  ctx: ConnectContext, holders: readonly string[], attemptId: string, limit?: number,
): Promise<RepliesForAttempt> {
  const item = await publishedItemOf(ctx.storage, holders, attemptId);
  if (!item.ok) return item;
  const { attempt, externalRef, connection } = item;
  const provider = findProvider(ctx.providers, connection.provider);
  if (!provider) return { ok: false, status: 400, code: 'PROVIDER_GONE', reason: 'that provider is no longer available' };

  const fresh = await ensureFreshCredential(ctx, connection.id);
  if (!fresh.ok) return { ok: false, status: 400, code: fresh.code, reason: fresh.reason };

  const out = await readReplies({
    provider, connection: fresh.connection, credential: fresh.credential, externalRef, limit,
  });
  if (!out.ok) {
    return {
      ok: false, status: out.permanent ? 409 : 502,
      code: out.permanent ? 'NOT_READABLE' : 'REPLIES_UNAVAILABLE', reason: out.reason,
    };
  }
  return {
    ok: true, attemptId: attempt.id, provider: provider.id, url: externalRef,
    replies: out.replies, truncated: out.truncated, ...(out.note ? { note: out.note } : {}),
    fetchedAt: new Date().toISOString(),
  };
}
