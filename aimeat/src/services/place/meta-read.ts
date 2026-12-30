/**
 * @file src/services/place/meta-read.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The read half of a workspace's meta records: who registered a workspace, which copy
 *   of a meta record counts when the key is stored under several identities, the one reader every
 *   surface shares, and the two predicates that say where a space's data lives.
 *
 *   WHY IT IS ITS OWN MODULE. services/workspace/meta.ts held these beside updateWorkspaceMeta. The
 *   fenced-space rule (services/place/fenced-space.ts) reads the manifest through this reader, and since
 *   2026-10-13 updateWorkspaceMeta asks that rule before it writes a manifest (a change to a fenced
 *   space's list of extensions is a protected change). With both halves in one file the two modules
 *   imported each other, which `pnpm check:deps` refuses. The readers moved here unchanged;
 *   workspace-meta.ts re-exports every name, so no importer changed.
 * @structure
 *   - isMemoryBackedSpace() / isRowBackedSpace() — where a space's data lives
 *   - WorkspaceManifest, WorkspaceRegistryEntry, WorkspaceRegistration
 *   - registryEntriesOf() / registryRecordOf() — a stored registry record, read and for a write
 *   - workspaceRegistrations() / findWorkspaceRegistration() — who created a workspace
 *   - pickWorkspaceMetaCopy() — which copy of a meta record counts
 *   - readsAsWorkspaceCreator() — the read gates' test for the account that made the workspace
 *   - WorkspaceMetaReader / workspaceMetaReader() / readWorkspaceMetaRecord() — the one reader
 * @usage
 *   const rec = await readWorkspaceMetaRecord(storage, orgId, wsId, 'meta.manifest', config.nodeId);
 * @version-history
 *   2026-12-30 — registryEntriesOf and registryRecordOf: every reader and writer of a workspace registry goes
 *     through them, so one organism's record no longer ends a list of many (security review portion 98, V3-4).
 *   2026-12-30 — `without`: which copy counts when one identity's own is left out (security review portion 97).
 *   2026-12-27 — MAX_INDEX_ON, readWorkspaceManifest moved here from workspace/meta.ts, unchanged.
 *   2026-12-26 — workspaceRegistrations reads past a registry record whose `workspaces` is no list and a creator
 *     that is no text (security review portion 59, change-prover).
 *   2026-12-25 — A registry entry declares archivedBy, which an account erasure replaces (place-held.ts;
 *     security review portion 59).
 *   v1.4.0 — 2026-12-11 — In a workspace the organism holds, a current organism creator's or admin's
 *     own copy of a meta record counts beside the organism's, the newest of them: a manager could not
 *     replace a meta record the organism took over, such as a departed creator's directive
 *     (secaudit2026nov23, item 9).
 *   v1.3.0 — 2026-12-05 — The organism's own registration counts before every account's, and an
 *     organism-held copy of a meta record counts when no account's copy does: a workspace whose
 *     creator was erased or left is held by the organism (services/workspace/place-held.ts).
 *     readsAsWorkspaceCreator(): the read gates' test for the account that made a workspace the
 *     organism holds.
 *   v1.2.0 — 2026-12-05 — A workspace the organism registered itself (the registry copy under
 *     `organism:<id>`, services/place/own-namespace.ts) takes the organism's own meta copies, and
 *     that registration counts first: no account's erasure removes it (NextGen 2026-12, feature 18).
 *   v1.1.0 — 2026-10-27 — workspaceRegistrations ranks registry copies that disagree by their writer's
 *     role now (manager, then a member's own registration, then the rest), so a copy written by an admin
 *     since demoted or removed no longer names the creator; `opts.archived` for a reader that never
 *     read archived copies (secaudit2026oct26, organism-meta-first-store-order-copy).
 *   v1.0.0 — 2026-10-13 — Extracted from services/workspace-meta.ts, a pure move, so that
 *     updateWorkspaceMeta can ask services/place/fenced-space.ts without an import cycle.
 */
import type { Storage, MemoryRecord, ArchiveFilter } from '../../storage/interface.js';
import { localAccountName, localAccountOf, isSameOwner } from '../../utils/gaii.js';
import { isOrganismNamespace } from './own-namespace.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { cutText, dateValue, flagValue, listValue, objectValue, textValue } from '../../utils/stored-value.js';

/** Does this space's data live in workspace memory keys (so reads must list them)? A missing
 *  backing counts as memory — the write path stores memory keys regardless. This is THE shared
 *  predicate for every read surface (MCP workspace_read, REST GET /workspace, the UI via the REST
 *  response); three hand-rolled variants of this check is how published content once went invisible. */
export function isMemoryBackedSpace(ot: { backing?: unknown }): boolean {
  return !ot.backing || ot.backing === 'memory';
}

/** Does this space's data live in the row table? THE shared predicate, for the same reason as above:
 *  a read surface that hand-rolls this check is a surface a row space eventually goes missing from. */
export function isRowBackedSpace(ot: { backing?: unknown }): boolean {
  return ot.backing === 'rows';
}

/** The manifest as a caller resolving a space needs it. Everything else in it is somebody else's. */
export type WorkspaceManifest = { objectTypes?: Array<Record<string, unknown>> } & Record<string, unknown>;

/** One entry in the organism's workspace registry (`organism.{id}.meta.workspaces`). */
export interface WorkspaceRegistryEntry { id: string; name?: string; createdBy?: string; createdAt?: string; archived?: boolean; archivedBy?: string }

/**
 * The workspaces a stored registry record names: THE reader of `organism.{id}.meta.workspaces`, for one
 * record's value. An owner or admin of the organism can store any value under the key, and the lists
 * read the registries of many organisms at once, so what does not fit is left out here and never throws:
 * a value or a `workspaces` of another form names none, an entry without a text id is no entry, and a
 * field of another type reads as missing. A name is cut at INPUT_LIMITS.title. A field this version does
 * not know stays on the entry.
 */
export function registryEntriesOf(value: unknown): WorkspaceRegistryEntry[] {
  return listValue(objectValue(value)?.workspaces, Infinity, (item): WorkspaceRegistryEntry | undefined => {
    const entry = objectValue(item);
    const id = textValue(entry?.id, INPUT_LIMITS.id);
    if (!entry || !id) return undefined;
    const known = {
      name: cutText(entry.name, INPUT_LIMITS.title) || undefined, createdBy: textValue(entry.createdBy, INPUT_LIMITS.id),
      createdAt: dateValue(entry.createdAt), archived: flagValue(entry.archived), archivedBy: textValue(entry.archivedBy, INPUT_LIMITS.id),
    };
    const out: Record<string, unknown> = { ...entry, id };
    for (const [field, read] of Object.entries(known)) if (read === undefined) delete out[field]; else out[field] = read;
    return out as unknown as WorkspaceRegistryEntry;
  }) ?? [];
}

/** A registry record as a writer changes it: the other fields kept, and the list with its entries as they are stored. */
export type RegistryRecord = Record<string, unknown> & { workspaces: Array<WorkspaceRegistryEntry | null> };

/**
 * The stored registry record for a write (updateRecord's reader). An entry of an unknown form stays in the
 * list, so a write never takes out what it does not know; each use therefore asks `w?.id`. What is no
 * list reads as an empty one.
 */
export function registryRecordOf(value: unknown): RegistryRecord {
  const record = objectValue(value) ?? {};
  return { ...record, workspaces: Array.isArray(record.workspaces) ? record.workspaces : [] };
}

/** Where a workspace is registered, and who the registry names as its creator. */
export interface WorkspaceRegistration {
  entry: WorkspaceRegistryEntry;
  /** The registry record that lists the workspace. Its owner is the identity that registered it. */
  record: MemoryRecord;
  /** The creator's bare owner name: the entry's `createdBy`, else the owner of the registry record. */
  creator: string;
}

/** The bare owner behind a memory owner id: `agent#owner@node` and `owner@node` both give `owner`. */
function bareOwnerOf(gaii: string): string {
  return localAccountName(gaii);
}

/** The node an owner id belongs to: what follows its last `@`. */
function nodeOf(gaii: string): string {
  return gaii.slice(gaii.lastIndexOf('@') + 1);
}

/** Owner-id order, the tie-break that makes a choice between copies the same on every backend. */
function byOwnerId(a: MemoryRecord, b: MemoryRecord): number {
  return a.ownerGaii < b.ownerGaii ? -1 : a.ownerGaii > b.ownerGaii ? 1 : 0;
}

/** Newest write first, then owner-id order. */
function freshestFirst(a: MemoryRecord, b: MemoryRecord): number {
  const at = String(a.updatedAt);
  const bt = String(b.updatedAt);
  return at > bt ? -1 : at < bt ? 1 : byOwnerId(a, b);
}

/**
 * Every workspace of an organism, each with its registration: one registry scan for all of them.
 *
 * The registry is one record per creator, so every copy is read, as updateWorkspaceMeta always has,
 * archived copies included, because an archived organism's workspaces still have the creators who
 * made them (`opts.archived` narrows that for a reader that never read archived copies). When more
 * than one copy lists a workspace, the answer must not depend on the order the store returns them in.
 * Only an organism manager or a workspace's provisioning writes a registry copy, so two that disagree
 * are an administrator's doing, and the copy that counts is, in this order (secaudit2026oct26,
 * organism-meta-first-store-order-copy):
 *   1. a copy whose writer is a creator or admin of the organism now, on this node;
 *   2. a copy whose entry names its own writer, who is an active member now (a member provisioned it);
 *   3. any other copy of this node, then any copy of another node;
 * and within one rank a self-named copy first, then owner-id order. A copy an admin wrote before
 * being demoted or removed therefore no longer outranks the copies of the people who run the
 * organism now; a workspace listed by one copy only keeps that copy's creator whatever its rank.
 */
export async function workspaceRegistrations(
  storage: Storage, orgId: string, opts: { archived?: ArchiveFilter; nodeId?: string } = {},
): Promise<Map<string, WorkspaceRegistration>> {
  const regKey = `organism.${orgId}.meta.workspaces`;
  const { items } = await storage.listAllMemory({ prefix: regKey, limit: 1000, archived: opts.archived ?? 'include' });
  const found = new Map<string, WorkspaceRegistration[]>();
  for (const record of items) {
    if (record.key !== regKey) continue;
    for (const entry of registryEntriesOf(record.value)) {
      const all = found.get(entry.id) ?? [];
      all.push({ entry, record, creator: entry.createdBy ?? bareOwnerOf(record.ownerGaii) });
      found.set(entry.id, all);
    }
  }
  const selfNamed = (r: WorkspaceRegistration) => (r.creator === bareOwnerOf(r.record.ownerGaii) ? 0 : 1);
  // The writers' roles are read only where copies disagree, once per writer.
  const roles = new Map<string, string | null>();
  const roleOf = async (gaii: string): Promise<string | null> => {
    const name = bareOwnerOf(gaii);
    if (!roles.has(name)) {
      const m = await storage.getMembership(orgId, name);
      roles.set(name, m && m.status === 'active' ? m.role : null);
    }
    return roles.get(name) ?? null;
  };
  const localNode = opts.nodeId ?? null;
  const rank = async (r: WorkspaceRegistration): Promise<number> => {
    // The organism's own registration: only the node writes that namespace, so it counts before
    // every account's copy, a manager's included. A workspace is registered there when it is made,
    // and moved there when its creator's account is erased or the creator leaves.
    if (isOrganismNamespace(r.record.ownerGaii, orgId)) return -1;
    if (localNode && nodeOf(r.record.ownerGaii) !== localNode) return 3;
    const role = await roleOf(r.record.ownerGaii);
    if (role === 'creator' || role === 'admin') return 0;
    if (role && selfNamed(r) === 0) return 1;
    return 2;
  };
  const out = new Map<string, WorkspaceRegistration>();
  for (const [wsId, all] of found) {
    if (all.length === 1) { out.set(wsId, all[0]!); continue; }
    const ranked = await Promise.all(all.map(async r => ({ r, k: await rank(r) })));
    ranked.sort((a, b) => a.k - b.k || selfNamed(a.r) - selfNamed(b.r) || byOwnerId(a.r.record, b.r.record));
    out.set(wsId, ranked[0]!.r);
  }
  return out;
}

/** Find one workspace in the organism's registry, and the creator it names (workspaceRegistrations). */
export async function findWorkspaceRegistration(
  storage: Storage, orgId: string, wsId: string, opts: { archived?: ArchiveFilter; nodeId?: string } = {},
): Promise<WorkspaceRegistration | null> {
  return (await workspaceRegistrations(storage, orgId, opts)).get(wsId) ?? null;
}

/** Whether a local copy's writer is an organism creator or admin now; `roles` caches the lookups. */
async function localRoleOf(
  storage: Storage, orgId: string, rec: MemoryRecord, roles: Map<string, string | null>,
): Promise<'manager' | 'other'> {
  if (isOrganismNamespace(rec.ownerGaii, orgId)) return 'other';
  const name = bareOwnerOf(rec.ownerGaii);
  if (!roles.has(name)) {
    const m = await storage.getMembership(orgId, name);
    roles.set(name, m && m.status === 'active' ? m.role : null);
  }
  const role = roles.get(name);
  return role === 'creator' || role === 'admin' ? 'manager' : 'other';
}

/**
 * Which copy of a workspace meta record counts, when the key is stored under several identities.
 *
 * A copy counts when its writer is someone the organism namespace rule lets write there
 * (services/place/namespace-access.ts): the workspace's registered creator, and after them an
 * organism creator or admin. The creator's copies come first, including one under an agent of
 * theirs, and the newest of those wins, because they are all the same person's. Only when the creator
 * holds no copy does an organism manager's count, newest first. A plain member's copy never counts,
 * and neither does a copy under another node's identity. Returns null when no copy counts.
 *
 * The order the store returned the copies in plays no part: that order is what decided this before,
 * and on Postgres it is not defined for rows that share a key. `roles` caches the members' roles
 * across calls; a reader that picks for many workspaces passes one map.
 */
export async function pickWorkspaceMetaCopy(
  storage: Storage, orgId: string, copies: MemoryRecord[], nodeId: string,
  registration: WorkspaceRegistration | null, roles: Map<string, string | null> = new Map(),
): Promise<MemoryRecord | null> {
  const local = copies.filter(r => nodeOf(r.ownerGaii) === nodeId);
  const creators = registration ? local.filter(r => bareOwnerOf(r.ownerGaii) === registration.creator) : [];
  // A workspace the organism holds itself: the organism's copy counts, and beside it a copy the
  // workspace's creator or a current organism creator or admin stored under their own name (the
  // namespace rule lets them write the meta namespace through the memory write), the newest of them.
  // The organism runs such a workspace through its managers, so a manager's own copy of a meta record
  // (a workspace directive among them) replaces the one the organism took over; it counted for nothing
  // while the organism held one (secaudit2026nov23, item 9).
  if (registration && isOrganismNamespace(registration.record.ownerGaii, orgId)) {
    const held = [...copies.filter(r => isOrganismNamespace(r.ownerGaii, orgId)), ...creators];
    for (const rec of local) {
      if (creators.includes(rec)) continue;
      if (await localRoleOf(storage, orgId, rec, roles) === 'manager') held.push(rec);
    }
    if (held.length) return held.sort(freshestFirst)[0];
  }
  if (creators.length) return creators.sort(freshestFirst)[0];
  const managers: MemoryRecord[] = [];
  for (const rec of local) if (await localRoleOf(storage, orgId, rec, roles) === 'manager') managers.push(rec);
  if (managers.length) return managers.sort(freshestFirst)[0]!;
  // No account's copy counts. A copy the organism holds does: only the node writes that namespace,
  // and it holds a meta record there when the account whose copy counted was erased or left.
  return copies.filter(r => isOrganismNamespace(r.ownerGaii, orgId)).sort(freshestFirst)[0] ?? null;
}

/**
 * Does this caller read a workspace as the account that made it? True when the manifest copy that
 * counts is the caller's own (or their agent's), and for a workspace the organism holds when the
 * registry names the caller's account as its creator. A read gate asks this before the manifest's
 * visibility and the role grants; membership is the gate's own question.
 */
export async function readsAsWorkspaceCreator(
  storage: Storage, orgId: string, manRec: MemoryRecord, callerGaii: string,
): Promise<boolean> {
  if (manRec.ownerGaii === callerGaii || isSameOwner(manRec.ownerGaii, callerGaii)) return true;
  if (!isOrganismNamespace(manRec.ownerGaii, orgId)) return false;
  const account = localAccountOf(callerGaii);
  const ws = /^organism\.[^.]+\.w\.([^.]+)\./.exec(manRec.key)?.[1];
  if (!account || !ws) return false;
  return (await findWorkspaceRegistration(storage, orgId, ws))?.creator === account;
}

/**
 * The meta records of one organism's workspaces, read the one way every reader shares: for each key
 * the copy that counts (pickWorkspaceMetaCopy), never the first row the store returns and never the
 * freshest whoever wrote it. The manifest decides who reads a workspace and how its spaces behave,
 * the share record what the public reads, an intake record what a public form does, so a reader that
 * took whichever copy came first let a member's own copy decide all of that. The registry and the
 * members' roles are looked up once per reader, so a list of workspaces costs one registry scan.
 */
export interface WorkspaceMetaReader {
  /** The copy of `organism.{org}.w.{ws}.{rel}` that counts, among records the caller already read. */
  pick(wsId: string, rel: string, records: MemoryRecord[]): Promise<MemoryRecord | null>;
  /** Read `organism.{org}.w.{ws}.{rel}` and pick the copy that counts. */
  read(wsId: string, rel: string, opts?: MetaReadOptions): Promise<MemoryRecord | null>;
}

/** `without`: the copy that would count if this identity had stored none. */
export interface MetaReadOptions { archived?: ArchiveFilter; without?: string }

export function workspaceMetaReader(storage: Storage, orgId: string, nodeId: string): WorkspaceMetaReader {
  let registrations: Promise<Map<string, WorkspaceRegistration>> | undefined;
  const roles = new Map<string, string | null>();
  const pick = async (wsId: string, rel: string, records: MemoryRecord[]): Promise<MemoryRecord | null> => {
    const key = `organism.${orgId}.w.${wsId}.${rel}`;
    const copies = records.filter(r => r.key === key);
    if (!copies.length) return null;
    registrations ??= workspaceRegistrations(storage, orgId);
    return pickWorkspaceMetaCopy(storage, orgId, copies, nodeId, (await registrations).get(wsId) ?? null, roles);
  };
  return {
    pick,
    async read(wsId, rel, opts) {
      const key = `organism.${orgId}.w.${wsId}.${rel}`;
      const { items } = await storage.listAllMemory({ prefix: key, limit: 100, ...(opts?.archived ? { archived: opts.archived } : {}) });
      return pick(wsId, rel, opts?.without ? items.filter(r => r.ownerGaii !== opts.without) : items);
    },
  };
}

/** One meta record of one workspace (`rel` such as 'meta.manifest'): the copy that counts, or null. */
export function readWorkspaceMetaRecord(
  storage: Storage, orgId: string, wsId: string, rel: string, nodeId: string, opts?: MetaReadOptions,
): Promise<MemoryRecord | null> {
  return workspaceMetaReader(storage, orgId, nodeId).read(wsId, rel, opts);
}

/** How many fields a row space may promote to indexed columns. Three is the whole budget. */
export const MAX_INDEX_ON = 3;

/**
 * Read a workspace's manifest from the member who created it.
 *
 * The prefix read rather than a single-owner get is the point: the registry is per creator, so a
 * member who did not create the workspace must still be able to resolve its spaces. Every surface
 * that resolves a space shares this, because two copies is two chances for one door to see a space
 * the other does not.
 *
 * WHICH COPY. A memory key is unique per owner, not per node, so the manifest can be stored under
 * more than one identity. This took the first row the store returned, and a row space takes its
 * writeRole and its app allowlist from here, so the copy that sorted first decided who may write
 * the space; on Postgres, rows that share a key come back in no defined order. pickWorkspaceMetaCopy
 * says which copy counts. `nodeId` is this node's, so a copy under another node's identity counts
 * for nothing.
 */
export async function readWorkspaceManifest(
  storage: Storage, organismId: string, wsId: string, nodeId: string,
): Promise<WorkspaceManifest | null> {
  const rec = await readWorkspaceMetaRecord(storage, organismId, wsId, 'meta.manifest', nodeId);
  return rec ? (rec.value as WorkspaceManifest) : null;
}
