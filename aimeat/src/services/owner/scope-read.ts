/**
 * @file src/services/owner/scope-read.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which records a caller reading with owner_scope (or with ?agent= naming a sibling
 *   agent) may see: everything, or only what the ordinary visibility rules give it.
 *
 *   The owner sees everything their own agents hold, in one direction only (security.md). An agent
 *   reading its OWNER's private data, or a sibling agent's, goes through the visibility rules,
 *   because a scoped agent must not ride the human's ownership. Until 2026-10-15 an agent holding
 *   memory:read read every private record of its owner and its siblings by passing owner_scope.
 *   Reading as the owner now costs its own word, memory:read-as-owner, outside every wildcard,
 *   modelled on messages:read-as-owner and memory:write-as-owner (feature-list audit #42, Jouni).
 *
 *   WHO READS EVERYTHING. The owner in person, an app grant of the owner (it already acts as the
 *   owner, and `memory:read` is its word for the owner's records, as `messages:read` is for the
 *   owner's mailbox), and an agent holding memory:read-as-owner.
 *
 *   WHAT THE OTHERS SEE. Their own records, and other same-owner records whose visibility admits a
 *   same-owner reader without a lookup: `owner`, `members` and `public` (services/consent.ts
 *   checkConsentForRead rules 1 and 3, access-guard.ts for `members`). A private, group or workspace
 *   record of the owner or a sibling is left out. A consent or a key-space share the owner gave an
 *   agent is not consulted on this code path, because doing so costs storage reads per record on
 *   listings of thousands; the owner who wants the agent to read those grants the word.
 * @structure readsAsOwner(caller) · visibleToSameOwnerReader(record, principal) · ownerScopeView(records, principal, all) ·
 *   ownerScopeViewAdmitting(storage, records, principal, all, visitor) · sameOwnerReaderView(storage, records, reader) ·
 *   hiddenRecordRelabel(record, principal, all, visibility)
 * @usage
 *   const all = readsAsOwner(callerOf(req, config.nodeId, storage));
 *   const shown = ownerScopeView(records, caller.principal, all);
 * @version-history
 *   2026-12-13 — sameOwnerReaderView: the context index and the situation paragraph name to an agent
 *     the records ownerScopeViewAdmitting lets it read (security review 2026-12-13, C7).
 *   2026-12-03 — Texts that sent a person to "Profile → …" name the page as the menu shows it, "Settings & Controls > …".
 *   2026-11-09 — ownerScopeViewAdmitting: an agent reading its owner's memory also sees a record kept at
 *     organism:<id> when that organism admits it (the owner an active member, the agent not barred).
 *     The organism level came after this file and was left out, so the owner's own agent read a record
 *     its family organism's members read as absent.
 *   2026-10-27 — hiddenRecordRelabel: a caller that reads a same-owner record as absent does not
 *     change that record's visibility. PUT with owner_scope relabelled a sibling's private record to
 *     'owner' and PATCH with owner_scope relabelled the owner's, and the next read showed it
 *     (secaudit2026oct26, put-owner-scope-sibling-relabel-bypasses-read-as-owner,
 *     owner-scope-patch-answers-value-without-read-as-owner).
 *   2026-10-15 — Initial: memory:read-as-owner (feature-list audit #42).
 */
import type { CallerContext } from '../caller-context.js';
import type { Storage } from '../../storage/interface.js';
import { READ_AS_OWNER_SCOPE } from '../../utils/scope-coverage.js';
import { organismVisibilityAdmits } from '../organism/visibility.js';
import { isOrganismVisibilityWord } from '../../utils/visibility-words.js';

export { READ_AS_OWNER_SCOPE };

/** Visibility tiers a same-owner reader is admitted to without a consent or share lookup. */
const SAME_OWNER_VISIBLE: ReadonlySet<string> = new Set(['owner', 'members', 'public']);

/** True when this caller reads with owner_scope as the owner does: every record, private ones too. */
export function readsAsOwner(caller: Pick<CallerContext, 'kind' | 'has'>): boolean {
  return caller.kind === 'app' || caller.has(READ_AS_OWNER_SCOPE);
}

/** True when a same-owner reader that does not read as the owner may see this record. */
export function visibleToSameOwnerReader(record: { ownerGaii: string; visibility: string }, principal: string): boolean {
  return record.ownerGaii === principal || SAME_OWNER_VISIBLE.has(record.visibility);
}

/** The records of an owner-scope read this caller may see. Order is kept. */
export function ownerScopeView<T extends { ownerGaii: string; visibility: string }>(
  records: readonly T[], principal: string, readsAll: boolean,
): T[] {
  return readsAll ? [...records] : records.filter((r) => visibleToSameOwnerReader(r, principal));
}

/**
 * ownerScopeView, and also a same-owner record kept at `organism:<id>` when that organism admits this
 * reader: its account an active member and the agent not barred (services/organism/visibility.ts,
 * the rule a read of the record by its owner's address applies). Without it the owner's own agent read
 * a record the owner made visible to their family organism as absent, while a member of that organism
 * read it. Each organism is asked once per call. Used where an agent reads and lists its owner's memory
 * (aimeat_memory_read and aimeat_memory_list, GET /v1/memory and GET /v1/memory/:key with owner_scope);
 * the other owner-scope readers keep the plainer ownerScopeView. Order is kept.
 */
export async function ownerScopeViewAdmitting<T extends { ownerGaii: string; visibility: string }>(
  storage: Storage, records: readonly T[], principal: string, readsAll: boolean, visitor = false,
): Promise<T[]> {
  if (readsAll) return [...records];
  const admits = new Map<string, boolean>();
  const out: T[] = [];
  for (const r of records) {
    if (visibleToSameOwnerReader(r, principal)) { out.push(r); continue; }
    if (!isOrganismVisibilityWord(r.visibility)) continue;
    let ok = admits.get(r.visibility);
    if (ok === undefined) {
      ok = await organismVisibilityAdmits(storage, r.visibility, { identity: principal, federated: visitor });
      admits.set(r.visibility, ok);
    }
    if (ok) out.push(r);
  }
  return out;
}

/**
 * Who reads an owner's records where only the reader's kind was known: `false` the owner in person,
 * `true` one of the owner's agents named by nothing more, or the agent itself (its principal and
 * whether it reads as the owner, readsAsOwner).
 */
export type SameOwnerReader = boolean | { principal: string; readsAll: boolean };

/**
 * The records `reader` may read of its owner's, by the rule aimeat_memory_read applies
 * (ownerScopeViewAdmitting). The owner reads them all; an agent known only as an agent gets the tiers
 * every agent of the owner reads (`owner`, `members`, `public`). The context index and the situation
 * paragraph decided by hand (everything but `private`), so they named a `group` context the agent's
 * read refused and kept a private one from an agent holding memory:read-as-owner (C7, security review
 * 2026-12-13). Order is kept.
 */
export async function sameOwnerReaderView<T extends { ownerGaii: string; visibility: string }>(
  storage: Storage, records: readonly T[], reader: SameOwnerReader,
): Promise<T[]> {
  if (reader === false) return [...records];
  if (reader === true) return ownerScopeView(records, '', false);
  return ownerScopeViewAdmitting(storage, records, reader.principal, reader.readsAll);
}

/**
 * The refusal for a visibility change of a same-owner record this caller reads as absent, or null when
 * the change may go ahead. The write itself stays allowed (an agent edits its siblings' and its owner's
 * records, decision 2026-10-12): only who may read the record is not the caller's to change, because a
 * change to 'owner', 'members' or 'public' would hand the caller the record on its next read. The
 * caller's own records, a record it already sees, an unchanged level and a caller that reads as the
 * owner pass. The words name memory:read-as-owner and where the owner ticks it.
 */
export function hiddenRecordRelabel(
  record: { key: string; ownerGaii: string; visibility: string } | null | undefined,
  principal: string, readsAll: boolean, visibility: unknown,
): string | null {
  if (!record || readsAll || visibility === undefined || visibility === null || visibility === record.visibility) return null;
  if (visibleToSameOwnerReader(record, principal)) return null;
  return `"${record.key}" is a record the owner or another of their agents keeps ${record.visibility}, and you read it as absent, `
    + `so changing who may read it is not yours to do. You may still change its value and tags. Changing its visibility needs the "${READ_AS_OWNER_SCOPE}" permission, `
    + 'which the owner grants per agent in Settings & Controls > Agents > this agent > permissions > Memory.';
}

/** The note an answer carries when records were left out, so an agent knows what to ask for. */
export const READ_AS_OWNER_NOTE = `Records the owner or another of their agents keeps private are left out. `
  + `Reading them needs the "${READ_AS_OWNER_SCOPE}" permission, which the owner grants per agent in Settings & Controls > Agents > this agent > permissions > Memory.`;
