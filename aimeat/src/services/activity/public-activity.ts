/**
 * @file activity/public-activity.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Records public, landing-page-visible activity events (app publishes,
 *   public organism / workspace publishes, agent materials & knowledge packages).
 *   Each event is persisted as a PUBLIC memory entry under the reserved system
 *   identity `system@{nodeId}` (mirrors services/ecosystem/events.ts — no new DB
 *   table, so no dual-backend schema work) and then broadcast on the event-bus
 *   `publicActivity` channel so the public SSE stream (routes/public-events.ts)
 *   pushes it live. Self-prunes the log (the core memory-ttl-cleanup job only
 *   prunes agent-owned memory, never system@). Privacy: callers MUST emit only
 *   when the underlying thing is genuinely public; `detail` carries already-public
 *   fields only (never raw memory values); `actor` is reduced to its name segment.
 *
 *   THE TEST A CALLER APPLIES, in the words the two 2026-10 defects were found by: can an
 *   anonymous reader open what this event names, as the event is about to be stored? Not "did a
 *   flag change" (a workspace share whose access is 'organism', 'password' or 'account' turns the
 *   public flag on and opens nothing: services/workspace/share.ts) and not "is some related record
 *   public" (a task completion named any public record of the agent to carry the task's private
 *   title out: services/task/task-fanout.ts). Every field put in `summary`, `detail` and `link`
 *   answers the same question on its own, field by field.
 *
 *   THE TEST IS ASKED AGAIN AT THE READ. An app is hidden and an organism made private after its event
 *   was stored, so what the public gets goes through public-activity/open-now.ts. The stored event stays:
 *   services/app/announce.ts reads it to announce an app only once.
 * @structure recordPublicActivity() + readPublicActivity() (the events as stored) +
 *   erasePublicActivityOf() for an account erasure.
 * @usage import { recordPublicActivity } from './public-activity.js';
 *   void recordPublicActivity(storage, config, { category, actor, summary, detail, link })
 *     .catch(err => logger.error('recordPublicActivity failed', { error: String(err) }));
 * @version-history
 *   2026-12-26 — The texts of an event have a length, also in the answer for an event stored before; an
 *     erasure removes the events whose link names a record of the account or of its agents (security
 *     review portion 64, F-ddbb6d2082, F-9fbe342d38).
 *   2026-12-23 — isPublicActivityRecord: the directory leaves the events out of its answers.
 *   2026-12-22 — PUBLIC_ACTIVITY_CACHE_TAG: the feed keeps one answer per category, and an erasure drops it at
 *     once (security review portion 32, F-6ac320e51a).
 *   v1.0.0 — 2026-06-16 — Initial: public landing activity feed (events + SSE).
 *   v1.0.2 — 2026-10-20 — The header states the test a caller applies before it emits, after two
 *     callers read the contract as a flag edge (secaudit 2026-10). No code change.
 *   v1.1.0 — 2026-11-19 — erasePublicActivityOf: an account erasure removes the events about the
 *     person's apps and names the erasure's pseudonym where an event that stays named the person.
 *   v1.0.1 — 2026-09-26 — nameSegment takes an owner's account name from localAccountName (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local namesake (secaudit 2026-09, F-1).
 */
import { randomUUID } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { emitPublicActivity } from '../event-bus.js';
import type { PublicActivityEvent } from '../event-bus.js';
import { logger } from '../../utils/logger.js';
import { invalidateTag } from '../cache.js';
import { localAccountName, localAccountOf } from '../../utils/gaii.js';
import { decodeUriSegment } from '../../utils/uri-decode.js';
import { updateMemoryRecord, UNCHANGED } from '../record-cas.js';

export type PublicActivityCategory = PublicActivityEvent['category'];

const KEY_PREFIX = 'activity/';
/** The kept answers of the feed (routes/public-events.ts); a new event and an erasure drop them. */
export const PUBLIC_ACTIVITY_CACHE_TAG = 'public:activity-feed';
const MAX_KEEP = 300;                       // hard cap on retained events
const MAX_AGE_MS = 30 * 24 * 3600 * 1000;   // 30 days
const TTL_HOURS = 30 * 24;                  // honest metadata (system@ isn't TTL-swept)

/**
 * The longest texts one event keeps, in characters. The feed is read whole by anyone with no sign-in, and
 * the descriptions it repeats have no limit of their own. The thing itself keeps its whole description.
 */
const MAX_ACTOR = 200;
const MAX_SUMMARY = 400;
const MAX_DETAIL = 2000;
/** A link past this opens nothing in most browsers and cannot be cut, so such an event is not recorded. */
const MAX_LINK = 4000;

/** `text` at most `max` characters long, ended with an ellipsis when it was cut; '' for no text. */
function cutText(text: unknown, max: number): string {
  if (typeof text !== 'string') return '';
  // Through UTF-8: a cut between the two halves of one character is not storable JSON on PostgreSQL.
  return text.length <= max ? text : `${Buffer.from(text.slice(0, max - 1), 'utf8').toString('utf8')}…`;
}

/** The event with its texts held to their lengths. */
function withinLengths(evt: PublicActivityEvent): PublicActivityEvent {
  return { ...evt, actor: cutText(evt.actor, MAX_ACTOR), summary: cutText(evt.summary, MAX_SUMMARY), detail: cutText(evt.detail, MAX_DETAIL) };
}

const systemGhiiFor =(nodeId: string): string => `system@${nodeId}`;

/** Is this record one event of the feed? An account's own record under the same prefix is not. */
export function isPublicActivityRecord(rec: { key: string; ownerGaii: string }, nodeId: string): boolean {
  return rec.key.startsWith(KEY_PREFIX) && rec.ownerGaii === systemGhiiFor(nodeId);
}

/** Reduce a GAII/GHII to its display name segment — never leak a full private path. */
function nameSegment(identity: string): string {
  if (!identity) return '';
  return identity.includes('#') ? identity.split('#')[0] : localAccountName(identity);
}

export interface RecordPublicActivityInput {
  category: PublicActivityCategory;
  /** Raw identity of the actor; reduced to its name segment before storage/broadcast. */
  actor: string;
  summary: string;
  detail: string;
  link: string;
}

/**
 * Persist one public activity event, then broadcast it. Best-effort and self-contained:
 * a failure here must never break the caller's primary response (callers fire-and-forget
 * with `.catch`). Persist BEFORE emit so a live SSE event always has a backing entry on
 * reload.
 */
export async function recordPublicActivity(
  storage: Storage,
  config: AimeatConfig,
  input: RecordPublicActivityInput,
): Promise<void> {
  if (input.link.length > MAX_LINK) {
    logger.warn('recordPublicActivity: the link is too long, the event is not recorded', { category: input.category, length: input.link.length });
    return;
  }
  const at = new Date().toISOString();
  const evt = withinLengths({
    category: input.category,
    at,
    actor: nameSegment(input.actor),
    summary: input.summary,
    detail: input.detail,
    link: input.link,
  });

  const systemGhii = systemGhiiFor(config.nodeId);
  const key = `${KEY_PREFIX}${input.category}/${at}-${randomUUID().slice(0, 8)}`;
  await storage.setMemory({
    key,
    ownerGaii: systemGhii,
    value: evt,
    visibility: 'public',
    tags: ['public-activity', input.category],
    ttlHours: TTL_HOURS,
    version: 1,
    createdAt: at,
    updatedAt: at,
  });

  // Broadcast only after the write succeeds.
  emitPublicActivity(evt);

  // Best-effort prune — never block or fail the emit.
  void pruneOldActivity(storage, systemGhii).catch(err =>
    logger.error('pruneOldActivity failed', { error: String(err) }),
  );
}

/** Drop events older than MAX_AGE_MS or beyond MAX_KEEP newest. */
async function pruneOldActivity(storage: Storage, systemGhii: string): Promise<void> {
  const { items } = await storage.listAllMemory({
    prefix: KEY_PREFIX,
    ownerPrefix: systemGhii,
    visibility: 'public',
    limit: 1000,
  });
  const now = Date.now();
  const sorted = items
    .filter(m => m.key.startsWith(KEY_PREFIX))
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const doomed = sorted.filter((m, i) =>
    i >= MAX_KEEP || (m.updatedAt && now - new Date(m.updatedAt).getTime() > MAX_AGE_MS),
  );
  for (const m of doomed) {
    await storage.deleteMemory(m.ownerGaii, m.key);
  }
}

/**
 * The recent events AS STORED, newest first. `category` filters to one tab; omit it to read all
 * categories. For the node's own use: what a reader gets is openPublicActivity
 * (public-activity/open-now.ts), which leaves out what is no longer open to anyone.
 */
export async function readPublicActivity(
  storage: Storage,
  config: AimeatConfig,
  opts: { category?: PublicActivityCategory; limit?: number } = {},
): Promise<PublicActivityEvent[]> {
  const prefix = opts.category ? `${KEY_PREFIX}${opts.category}/` : KEY_PREFIX;
  const { items } = await storage.listAllMemory({
    prefix,
    ownerPrefix: systemGhiiFor(config.nodeId),
    visibility: 'public',
    limit: 500,
  });
  return items
    .filter(m => m.key.startsWith(prefix) && m.value && typeof m.value === 'object')
    .map(m => m.value as PublicActivityEvent)
    .filter(v => v && v.at && v.category)
    .sort((a, b) => String(b.at).localeCompare(String(a.at)))
    .slice(0, Math.min(opts.limit ?? 50, 200))
    .map(withinLengths);
}

/**
 * The identity whose record a feed link opens (`/v1/memory/<identity>/<key>`), decoded, with the key; null
 * for a link to anything else.
 */
export function memoryOfLink(link: string): { gaii: string; key: string } | null {
  const [, gaii, key] = /^\/v1\/memory\/([^/?#]+)\/([^/?#]+)$/.exec(link) ?? [];
  if (!gaii || !key) return null;
  const identity = decodeUriSegment(gaii), name = decodeUriSegment(key);
  return identity === null || name === null ? null : { gaii: identity, key: name };
}

/**
 * An account erasure (services/owner/erasure.ts). The feed is public and names an account by its
 * bare name, which is released for reuse, so after the erasure no event names the person:
 *   - an event about one of the person's apps goes: the app went with the account, and its link
 *     (`/v1/apps/<name>/<file>`) would open the next holder's app of the same file name;
 *   - an event about a record of the person or of one of their agents goes for the same reason: its
 *     link holds the identity whole (`/v1/memory/<agent>#<name>@<node>/<key>`);
 *   - an event the person made about something that stays (an organism, a workspace, a knowledge
 *     package) keeps standing and names `pseudonym` as its actor;
 *   - another person's fork of the person's app names `pseudonym` as the source owner.
 * The actor of an agent's event is the agent's name alone (nameSegment), so such an event is left as it
 * is unless its link is one of the above. Returns the events removed and renamed.
 */
export async function erasePublicActivityOf(
  storage: Storage, config: AimeatConfig, name: string, pseudonym: string,
): Promise<{ removed: number; renamed: number }> {
  const systemGhii = systemGhiiFor(config.nodeId);
  const { items } = await storage.listAllMemory({ prefix: KEY_PREFIX, ownerPrefix: systemGhii, visibility: 'public', limit: 1000 });
  const appLink = `/v1/apps/${encodeURIComponent(name)}/`;
  const forkedFrom = ` forked from ${name}/`;
  let removed = 0, renamed = 0;
  for (const m of items) {
    if (!m.key.startsWith(KEY_PREFIX) || m.ownerGaii !== systemGhii) continue;
    const evt = m.value as Partial<PublicActivityEvent> | null;
    if (!evt || typeof evt !== 'object') continue;
    const recordOf = typeof evt.link === 'string' ? memoryOfLink(evt.link) : null;
    if ((typeof evt.link === 'string' && evt.link.startsWith(appLink)) || (recordOf && localAccountOf(recordOf.gaii) === name)) {
      await storage.deleteMemory(systemGhii, m.key);
      removed++;
      continue;
    }
    const names = evt.actor === name || (typeof evt.summary === 'string' && evt.summary.includes(forkedFrom));
    if (!names) continue;
    // On the version read, so a prune or a second erasure at the same moment is not overwritten.
    const written = await updateMemoryRecord(storage, systemGhii, m.key, (rec) => {
      const cur = rec?.value as Partial<PublicActivityEvent> | undefined;
      if (!cur) return UNCHANGED;
      return {
        value: {
          ...cur,
          ...(cur.actor === name ? { actor: pseudonym } : {}),
          ...(typeof cur.summary === 'string' ? { summary: cur.summary.split(forkedFrom).join(` forked from ${pseudonym}/`) } : {}),
        },
      };
    });
    if (written) renamed++;
  }
  // The kept feed names the person for up to ten seconds more otherwise.
  if (removed + renamed > 0) invalidateTag(PUBLIC_ACTIVITY_CACHE_TAG);
  return { removed, renamed };
}

/** Exposed so the existing public ticker/stats can exclude these synthetic entries. */
export const PUBLIC_ACTIVITY_KEY_PREFIX = KEY_PREFIX;
