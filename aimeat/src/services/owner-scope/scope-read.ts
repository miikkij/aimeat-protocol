/**
 * @file src/services/owner-scope/scope-read.ts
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
 *   same-owner reader without a lookup: `owner`, `members` and `public` (services/consent/consent.ts
 *   checkConsentForRead rules 1 and 3, access-guard.ts for `members`). A private, group or workspace
 *   record of the owner or a sibling is left out. A consent or a key-space share the owner gave an
 *   agent is not consulted on this code path, because doing so costs storage reads per record on
 *   listings of thousands; the owner who wants the agent to read those grants the word.
 * @structure readsAsOwner(caller) · OwnerRecordReader · ownerRecordReaderOf(caller) · visibleToSameOwnerReader(record, principal) · ReadLogBy · ownerScopeView(records, principal, all, log) ·
 *   ownerScopeViewAdmitting(storage, records, principal, all, visitor, log) · sameOwnerReaderView(storage, records, reader) ·
 *   hiddenRecordRelabel(record, principal, all, visibility) · READ_AS_OWNER_NOTE · hiddenAsOwnerRows(rows, kept) · hiddenUpToCursor(rows, next) · readAsOwnerOmitted(omitted) ·
 *   READ_AS_OWNER_REQUIRED · hiddenOwnerRecordRefusal(record, principal, baseUrl)
 * @usage
 *   const all = readsAsOwner(callerOf(req, config.nodeId, storage));
 *   const shown = ownerScopeView(records, caller.principal, all);
 * @version-history
 *   2027-01-02 — hiddenRecordRelabel asks about a named group and named workspaces too: they say who reads
 *     a record as its level does.
 *   2026-12-29 — ownerRecordReaderOf: an app grant without memory:read reads only a public record in an
 *     answer that asked another word (security review portion 90, D-3).
 *   2026-12-24 — The two views note the records they give an agent that reads as the owner, for the
 *     person's feed line on an operator service's reads (`log`; security review, item 49.5).
 *   2026-12-23 — readsAsOwner writes the owner's feed line for an agent it admits (security review
 *     portion 38, F-910faa33af).
 *   2026-12-15 — hiddenOwnerRecordRefusal and readAsOwnerOmitted: a memory read of a same-owner record only
 *     its visibility hides answers READ_AS_OWNER_REQUIRED with the permission and the allow address, and a
 *     memory listing that left such records out says how many and why. Both answered as if nothing were
 *     there, and an agent holding memory:write-as-owner but not memory:read-as-owner could not read back
 *     its own owner_scope record (seventh chat walk).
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
import { organismVisibilityAdmits } from '../place/visibility.js';
import { isOrganismVisibilityWord } from '../../utils/visibility-words.js';
import { serviceAsk, oneClickWords } from '../permission-ask.js';
import { noteStandingUse } from '../ai-standing/use.js';
import { noteServiceRead } from '../operator-services/read-log.js';

export { READ_AS_OWNER_SCOPE };

/** Visibility tiers a same-owner reader is admitted to without a consent or share lookup. */
const SAME_OWNER_VISIBLE: ReadonlySet<string> = new Set(['owner', 'members', 'public']);

/**
 * True when this caller reads with owner_scope as the owner does: every record, private ones too.
 * Asked where the records are read, so an agent admitted here writes the owner's feed line
 * (services/ai-standing/use.ts). A caller without a principal (a pulse no session runs) writes none.
 */
export function readsAsOwner(caller: Pick<CallerContext, 'kind' | 'has'> & Partial<Pick<CallerContext, 'principal'>>): boolean {
  if (caller.kind === 'app') return true;
  if (!caller.has(READ_AS_OWNER_SCOPE)) return false;
  if (caller.kind === 'agent' && caller.principal) noteStandingUse(caller.principal, [READ_AS_OWNER_SCOPE]);
  return true;
}

/**
 * How a caller reads one of the owner's records inside an answer that asked another word than
 * memory:read. `all`: as the owner does. `publicOnly`: only a record whose visibility is `public`.
 * Neither: the ordinary tiers of a same-owner reader (ownerScopeView).
 */
export interface OwnerRecordReader { principal: string; all: boolean; publicOnly?: boolean }

/**
 * The OwnerRecordReader of this caller, for a route that does not ask memory:read itself (the statistics
 * of an owner's apps ask signals:read). readsAsOwner admits every app grant, whatever it holds,
 * because the route has asked for the word; here memory:read is asked of the app. An app acts as the owner's own identity,
 * so without the word it is held to `public`, not to the tiers. The owner in person, the owner's agents
 * and ecosystem apps are answered as by readsAsOwner (Jouni, 2026-12-29).
 */
export function ownerRecordReaderOf(caller: Pick<CallerContext, 'kind' | 'has' | 'principal'>): OwnerRecordReader {
  if (caller.kind === 'app' && !caller.has('memory:read')) return { principal: caller.principal, all: false, publicOnly: true };
  return { principal: caller.principal, all: readsAsOwner(caller) };
}

/** True when a same-owner reader that does not read as the owner may see this record. */
export function visibleToSameOwnerReader(record: { ownerGaii: string; visibility: string }, principal: string): boolean {
  return record.ownerGaii === principal || SAME_OWNER_VISIBLE.has(record.visibility);
}

/**
 * Who notes the records a view gave for the person's feed line on an operator service's reads
 * (services/operator-services/read-log.ts): the view itself (`here`), or the caller, which says so when
 * it answers with fewer records than it asked about (a page of a list, the hits after another rule).
 */
export type ReadLogBy = 'here' | 'caller';

/** The records with the key the feed line names; a row without one (a bare access question) is not a read. */
function noteView(records: ReadonlyArray<{ ownerGaii: string; visibility: string }>, principal: string, log: ReadLogBy): void {
  if (log === 'here') noteServiceRead(principal, records.filter((r): r is typeof r & { key: string } => typeof (r as { key?: unknown }).key === 'string'));
}

/** The records of an owner-scope read this caller may see. Order is kept. */
export function ownerScopeView<T extends { ownerGaii: string; visibility: string }>(
  records: readonly T[], principal: string, readsAll: boolean, log: ReadLogBy = 'here',
): T[] {
  if (!readsAll) return records.filter((r) => visibleToSameOwnerReader(r, principal));
  noteView(records, principal, log);
  return [...records];
}

/**
 * ownerScopeView, and also a same-owner record kept at `organism:<id>` when that organism admits this
 * reader: its account an active member and the agent not barred (services/place/visibility.ts,
 * the rule a read of the record by its owner's address applies). Without it the owner's own agent read
 * a record the owner made visible to their family organism as absent, while a member of that organism
 * read it. Each organism is asked once per call. Used where an agent reads and lists its owner's memory
 * (aimeat_memory_read and aimeat_memory_list, GET /v1/memory and GET /v1/memory/:key with owner_scope);
 * the other owner-scope readers keep the plainer ownerScopeView. Order is kept.
 */
export async function ownerScopeViewAdmitting<T extends { ownerGaii: string; visibility: string }>(
  storage: Storage, records: readonly T[], principal: string, readsAll: boolean, visitor = false, log: ReadLogBy = 'here',
): Promise<T[]> {
  if (readsAll) { noteView(records, principal, log); return [...records]; }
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
  record: { key: string; ownerGaii: string; visibility: string; groupId?: string | null; workspaceRef?: string | null } | null | undefined,
  principal: string, readsAll: boolean, visibility: unknown, named: { groupId?: unknown; workspaceRef?: string } = {},
): string | null {
  if (!record || readsAll) return null;
  const sameLevel = visibility === undefined || visibility === null || visibility === record.visibility;
  // At `group` and `workspace` the audience is the group and the workspaces, so naming others is a change
  // of who may read the record while its level stays.
  const sameReaders = !(record.visibility === 'group' && named.groupId && named.groupId !== record.groupId)
    && !(record.visibility === 'workspace' && named.workspaceRef && named.workspaceRef !== record.workspaceRef);
  if (sameLevel && sameReaders) return null;
  if (visibleToSameOwnerReader(record, principal)) return null;
  return `"${record.key}" is a record the owner or another of their agents keeps ${record.visibility}, and you read it as absent, `
    + `so changing who may read it is not yours to do. You may still change its value and tags. Changing its visibility needs the "${READ_AS_OWNER_SCOPE}" permission, `
    + 'which the owner grants per agent in Settings & Controls > Agents > this agent > permissions > Memory.';
}

/** The note an answer carries when records were left out, so an agent knows what to ask for. */
export const READ_AS_OWNER_NOTE = `Records the owner or another of their agents keeps private are left out. `
  + `Reading them needs the "${READ_AS_OWNER_SCOPE}" permission, which the owner grants per agent in Settings & Controls > Agents > this agent > permissions > Memory.`;

/**
 * The rows an owner-scope view left out (`kept` is what it kept) for their visibility alone: not a
 * record kept at `organism:<id>`, which the organism's membership hides (hiddenOwnerRecordRefusal says
 * the same for one record). A caller counts these only after its own organism rule and classification
 * reader, so `omitted` holds only what memory:read-as-owner would show, and on a cursor page only the
 * rows up to the page's end (hiddenUpToCursor).
 */
export function hiddenAsOwnerRows<T extends { visibility: string }>(rows: readonly T[], kept: readonly T[]): T[] {
  const shown = new Set(kept);
  return rows.filter((r) => !shown.has(r) && !isOrganismVisibilityWord(r.visibility));
}

/** The hidden rows a cursor page answers for: those at or before its `next_cursor`, every one when it is the last page. */
export function hiddenUpToCursor<T extends { key: string }>(rows: readonly T[], nextCursor: string | null): T[] {
  return nextCursor === null ? [...rows] : rows.filter((r) => r.key <= nextCursor);
}

/** `omitted` and READ_AS_OWNER_NOTE for an answer that left `omitted` records out, nothing when it left none. */
export function readAsOwnerOmitted(omitted: number): { omitted: number; note: string } | Record<string, never> {
  return omitted > 0 ? { omitted, note: READ_AS_OWNER_NOTE } : {};
}

/** The code a read of one same-owner record answers when only the record's visibility hides it from the caller. */
export const READ_AS_OWNER_REQUIRED = 'READ_AS_OWNER_REQUIRED';

/**
 * The refusal for a read of `key` with owner_scope when the record is there and the caller may not read
 * it as the owner: a private, group or workspace record of the owner or of a sibling agent. "Not found"
 * was false and sent an agent that had just written the record with owner_scope off to look for a fault
 * (seventh chat walk, 2026-12-15). The caller learns only that a record of its own owner exists, which
 * the owner-scope write and hiddenRecordRelabel already tell it; a record of another account is never
 * reached on this code path. MCP aimeat_memory_read and GET /v1/memory/:key answer it alike. The allow
 * address is where the person grants the word (services/permission-ask.ts): the word is outside every
 * wildcard, so it is the agent's own page with its own tick, never a one-press page.
 *
 * Null for a record kept at `organism:<id>`: the organism's membership hides it, not this agent's
 * permission, so it stays absent, as it did when its owner left the organism.
 */
export function hiddenOwnerRecordRefusal(record: { key: string; visibility: string }, principal: string, baseUrl: string): {
  error: typeof READ_AS_OWNER_REQUIRED; message: string; how_to_fix: string; allow_url?: string; one_press: boolean;
} | null {
  if (isOrganismVisibilityWord(record.visibility)) return null;
  const ask = serviceAsk(principal, [READ_AS_OWNER_SCOPE], baseUrl);
  const onePress = oneClickWords([READ_AS_OWNER_SCOPE]);
  return {
    error: READ_AS_OWNER_REQUIRED,
    message: `"${record.key}" is a record the owner or another of their agents keeps ${record.visibility}, so you may not read it, even when you wrote it. `
      + `Reading it needs the "${READ_AS_OWNER_SCOPE}" permission, which full access does not include. `
      + 'A record written with owner_scope at visibility "owner" is one every agent of the owner reads.',
    how_to_fix: ask ? ask.text : 'The owner grants it per agent in Settings & Controls > Agents > this agent > permissions > Memory.',
    ...(ask?.allow_url ? { allow_url: ask.allow_url } : {}),
    one_press: onePress,
  };
}
