/**
 * @file src/services/account/events.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one write door for "what has happened on this account". A curated set of call
 *   sites reports the things a person would want to be told about; this records them and keeps the
 *   window at 100.
 *
 *   ITS OWN SYSTEM, NOT MEMORY. Memory is the person's own refined knowledge, which they brought and
 *   which they own. These are events the NODE generated about them. Storing the second inside the
 *   first would spend their key budget on rows they never wrote, put machine chatter in front of
 *   their librarian, and make "delete my memory" and "delete my history" the same act when they are
 *   not two names for one thing.
 *
 *   NOT ALL 541 MUTATIONS. The node changes state constantly and a feed that reports everything
 *   reports nothing. The vocabulary in storage/types/account-events.ts is the editorial decision:
 *   these are the events worth interrupting someone with. Adding one is a locale key and a call
 *   site, which is cheap; removing a wrong one after people have seen it is not.
 *
 *   FIRE AND FORGET, ALWAYS. Recording that something happened must never be able to stop it from
 *   happening. Every caller uses the void form and this function swallows nothing silently — a
 *   failure is logged, because an operator seeing it knows the feed is lying by omission.
 * @structure
 *   - KEEP_HOT / windowSize(config) -- how many stay in the window; the operator decides
 *   - appShare(config) / appKindPrefix(kind) -- one app's share of the window, a fifth
 *   - recordAccountEvent(...)      -- record one, then trim
 *   - recordFirstUse(...)          -- record only the first time, for high-frequency subjects
 *   - readAccountEvents(...)       -- the window
 *   - readAccountEventArchive(...) -- everything that fell out of it
 * @usage
 *   void recordAccountEvent(storage, { ownerGhii, kind: 'app_published', data: { name } });
 * @version-history
 *   2026-12-26 — A task row stored with the address no page read is read with the task's own page as its link.
 *   2026-12-27 — An event is recorded only while its account stands. Many callers do not wait for it, so a
 *     row could land after the account was erased and stay under its name.
 *   2026-12-25 — agent_acted_for_you holds at most a fifth of the window too (security review, item E1.4).
 *   2026-12-24 — service_read_entries holds at most a fifth of the window, as one app does (security review, item 49.5).
 *   2026-12-15 — One app holds at most a fifth of the window (appShare): its own oldest rows go to the
 *     archive first, so a burst of an app's events no longer pushes the node's sign-in and approval
 *     rows out of the window. Every write is still recorded (F-6b7b3042ff).
 *   v1.1.0 — 2026-10-11 — windowSize() keeps the minimum of 10 and drops the maximum of 10000: the
 *     setting's range is a recommendation (Jouni, 2026-10-11).
 *   v1.0.0 — 2026-08-17 — Initial: account events as their own system.
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type {
  Storage, AccountEventInput, AccountEventRecord, AccountEventFilter,
} from '../../storage/interface.js';
import { emitChange } from '../event-bus.js';
import { AccountGoneError, accountsNow } from './late-write.js';
import { eventLinkNow } from '../home-record/task-address.js';
import { logger } from '../../utils/logger.js';

/**
 * How many events stay in the hot window when nobody has said otherwise.
 *
 * A COUNT, not a time window, on purpose: a quiet account keeps a year and a busy one keeps a week,
 * which is what "recently" actually means to a person. It is relative to how much happens to them.
 *
 * The OPERATOR decides the real number (`account_events.window`, settable by environment or at
 * runtime) — a personal node and a busy multi-tenant one want different answers, and the cost is a
 * row count per owner an operator can see. This constant is only the fallback for a caller that has
 * no config to hand, which is the test harness and nothing else.
 */
export const KEEP_HOT = 100;

/**
 * The configured window, held to the minimum the config schema validates. No maximum: the schema's
 * range is a recommendation, and an operator may keep a larger window.
 */
export function windowSize(config?: Pick<AimeatConfig, 'accountEventWindow'>): number {
  const n = config?.accountEventWindow;
  return typeof n === 'number' && Number.isFinite(n) ? Math.max(Math.trunc(n), 10) : KEEP_HOT;
}

/**
 * How many rows one app may hold in the window: a fifth of it, at least one (Jouni, 2026-12-15;
 * F-6b7b3042ff). An app that writes more keeps its newest rows there, and its older ones are in the
 * archive; every write is still recorded.
 */
export function appShare(config?: Pick<AimeatConfig, 'accountEventWindow'>): number {
  return Math.max(1, Math.floor(windowSize(config) / 5));
}

/** The kind prefix `app:<appId>:` of an app's own row, or null for a row the node wrote. */
export function appKindPrefix(kind: string): string | null {
  if (!kind.startsWith('app:')) return null;
  const end = kind.lastIndexOf(':');
  return end > 'app:'.length ? kind.slice(0, end + 1) : null;
}

/** The node's own kinds that can come often, held to appShare as one app's rows are (security review, items 49.5 and E1.4). */
const SHARED_KINDS: ReadonlySet<string> = new Set<AccountEventRecord['kind']>(['service_read_entries', 'agent_acted_for_you']);

/**
 * Record one event and keep the window at KEEP_HOT. Never throws: the caller's own work has already
 * succeeded by the time this runs, and a feed row is not worth failing it for.
 */
export async function recordAccountEvent(
  storage: Storage,
  input: AccountEventInput,
  /** The node's config, so the window is the operator's number. Omit only where there is none. */
  config?: Pick<AimeatConfig, 'accountEventWindow'>,
): Promise<void> {
  const event: AccountEventRecord = {
    id: randomUUID(),
    ownerGhii: input.ownerGhii,
    at: input.at ?? new Date().toISOString(),
    kind: input.kind,
    actorGaii: input.actorGaii ?? '',
    data: input.data ?? {},
    link: input.link ?? '',
    subject: input.subject ?? '',
  };

  try {
    const accounts = await accountsNow(storage, event.ownerGhii);
    await accounts.write(() => storage.appendAccountEvent(event));
  } catch (err) {
    if (err instanceof AccountGoneError) {
      logger.debug('account-events: the account is gone, so nothing is recorded', { kind: event.kind });
      return;
    }
    // Logged rather than swallowed: an operator who sees this knows things are happening that the
    // person's feed will not show, which is exactly the kind of quiet wrong worth fixing.
    logger.warn('account-events: could not record', { kind: event.kind, error: String(err) });
    return;
  }

  // The window is trimmed AFTER the append rather than before, so an event is never lost to make
  // room for itself. Trimming is best-effort: an over-long window is a cosmetic problem.
  try {
    // An app's own row (`app:<appId>:<kind>`, POST /v1/account/events): the app's oldest rows past its
    // share go to the archive first, so a burst of one app cannot push the node's own rows out.
    // The same holds for a kind of the node's own that can come often (SHARED_KINDS).
    const prefix = appKindPrefix(event.kind) ?? (SHARED_KINDS.has(event.kind) ? event.kind : null);
    if (prefix) await storage.trimAccountEvents(event.ownerGhii, appShare(config), prefix);
    await storage.trimAccountEvents(event.ownerGhii, windowSize(config));
  } catch (err) {
    logger.warn('account-events: trim failed, window may exceed the cap', {
      ownerGhii: event.ownerGhii, error: String(err),
    });
  }

  // The home feed is a live surface: the SSE nudge is what makes a new row appear without a reload.
  emitChange('home', event.ownerGhii);
}

/**
 * Record something only the FIRST time it happens for this owner.
 *
 * WHY THIS EXISTS. An app tool can be invoked hundreds of times an hour. A row each would fill the
 * window in minutes and push everything else out, and the per-call record already lives in
 * UsageCall. The first time an app reaches for a tool is news; the nine-hundredth free call is not.
 *
 * WHAT IT COSTS. One storage read per (owner, subject) per PROCESS, not per call: a miss checks the
 * window once and the answer is remembered either way. The set is bounded by how many distinct
 * things an owner actually touches, and a restart costs one read each, not a duplicate row —
 * because the check is against storage, not against the set.
 *
 * WHAT IT DOES NOT PROMISE. A subject whose first use has aged out of the window will be recorded
 * again after a restart. That is the honest cost of not keeping a second index for it, and a
 * repeated "first use" a year later is a small wrong compared to a feed nobody can read.
 */
const firstUseSeen = new Set<string>();
// Memory audit 2026-08-17: one entry per owner-and-kind forever otherwise; a reset past
// the cap costs a duplicate-check read, never a duplicate event (the write path checks).
const FIRST_USE_SEEN_CAP = 50_000;

export async function recordFirstUse(
  storage: Storage,
  input: AccountEventInput & { subject: string },
  config?: Pick<AimeatConfig, 'accountEventWindow'>,
): Promise<void> {
  const cacheKey = `${input.ownerGhii}\u0000${input.kind}\u0000${input.subject}`;
  if (firstUseSeen.has(cacheKey)) return;

  try {
    const existing = await storage.listAccountEvents({
      ownerGhii: input.ownerGhii, kind: input.kind, limit: windowSize(config),
    });
    if (firstUseSeen.size >= FIRST_USE_SEEN_CAP) firstUseSeen.clear();
    firstUseSeen.add(cacheKey);
    if (existing.some(e => e.subject === input.subject)) return;
  } catch (err) {
    // Could not tell whether this was the first. Recording is the safer wrong answer: a duplicate
    // row is noise, a missing one is a fact nobody ever learns.
    logger.warn('account-events: first-use check failed, recording anyway', {
      kind: input.kind, error: String(err),
    });
  }

  await recordAccountEvent(storage, input, config);
}

/** Test seam: forget what this process has seen. Not used by the running node. */
export function resetFirstUseCache(): void {
  firstUseSeen.clear();
}

/** Rows as they lead now: a task row stored with the address no page read gets the task's own page. */
const withLinksNow = (rows: AccountEventRecord[]): AccountEventRecord[] =>
  rows.map(r => { const link = eventLinkNow(r); return link === r.link ? r : { ...r, link }; });

/** The window, newest first. Always owner-scoped — there is no cross-owner read of this. */
export async function readAccountEvents(
  storage: Storage, ownerGhii: string, opts: Omit<AccountEventFilter, 'ownerGhii'> = {},
  config?: Pick<AimeatConfig, 'accountEventWindow'>,
): Promise<AccountEventRecord[]> {
  return withLinksNow(await storage.listAccountEvents({ ownerGhii, limit: windowSize(config), ...opts }));
}

/** Everything that fell out of the window. Browsable, and slower by design. */
export async function readAccountEventArchive(
  storage: Storage, ownerGhii: string, opts: Omit<AccountEventFilter, 'ownerGhii'> = {},
): Promise<AccountEventRecord[]> {
  return withLinksNow(await storage.listAccountEventArchive({ ownerGhii, limit: 50, ...opts }));
}
