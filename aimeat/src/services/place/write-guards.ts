/**
 * @file write-guards.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Per-namespace write guards for workspace records (TARGET-009 S1): the workspace
 *   manifest can declare, per objectType, `create_only: true` (an append-only space — publishing
 *   over an existing record, or deleting one, is refused) and/or `requires_expected_version: true`
 *   (optimistic locking — a publish over an existing record must carry the record's current
 *   version). The guard lives on the node, not in a prompt: writers (human/agent/chat) are
 *   assumed fallible, and a conflicting write is REFUSED with the current version in the error.
 *   Direct writes to `.latest` / `.version.N` in a guarded namespace are refused outright — a
 *   guarded space accepts state only through the draft → publish path, which is where the
 *   expected-version intent can travel. Drafts are never guarded.
 * @structure
 *   parseWorkspaceRecordKey() — organism.{org}.w.{ws}.{ns}.{id}.{role} → parts (or null)
 *   getNamespacePolicy()      — read the workspace manifest's objectType guard flags
 *   checkWriteGuard()         — the write-side decision, ValidationResult-shaped
 *   organismManifestSpacesRefusal() — the organism manifest keeps the spaces it declares
 *   activeSpacesGuard()       — a manifest write stays inside the workspace's limit of active spaces
 *   checkDeleteGuard()        — the delete-side decision for append-only spaces
 *   historyNumberRefusal()    — a direct `.version.N` write past the number the next publish takes
 * @usage Called from validateMemoryWrite (every write surface funnels through it) and from the
 *   external delete routes. The publish path passes { viaPublish, expectedVersion }.
 * @version-history
 *   2026-12-30 — A manifest write that would take a workspace over its limit of active spaces is refused
 *     (workspace_active_spaces_max; space-room.ts; Jouni, 2026-12-30).
 *   2026-12-15 — A write of the organism's own manifest (organism.{id}.meta.manifest) that drops a space
 *     the stored record declares is refused (organism_manifest_spaces_kept), now that the organism
 *     manifest may hold objectives alone; a record with no spaces, and the patch form, write as before.
 *     The refusal says to send the stored record whole, and that a patch keeps the spaces only for the
 *     writer whose copy is the stored one (change-prover question 1).
 *   2026-12-13 — WriteGuardCtx.restoring: a memory import restores a whole history, so the
 *     history-number limit does not apply to it (change-prover).
 *   2026-12-13 — A direct write of a `.version.N` history row in a declared workspace space, or of an
 *     organism-level record, may take at most the number the next publish would take (the record's
 *     highest version plus one), in every space and not only a guarded one. A key with any number was
 *     stored, and the next publish took that number and pruned every member's real history below it
 *     (security audit 2026-12-13, F-ec24187954). Rewriting an existing number and adding the next one
 *     keep working, so an import and a seeded history keep writing.
 *   2026-11-01 — getNamespacePolicy reads the guard of the declared space a key is in: the asked
 *     namespace, or the longest declared namespace it continues. A record whose id holds a dot was
 *     parsed into a namespace no manifest declares, and an append-only or versioned space's guard let
 *     it be published over and deleted (secaudit2026oct31w2 round 10b, dotted record ids).
 *   v1.1.0 — 2026-08-15 — getNamespacePolicy folds the guard flags across EVERY copy of the manifest
 *     instead of taking the first row a scan returns. The key is unique per owner, not per node, so
 *     a member's own copy without `create_only` could resolve here and turn an append-only namespace
 *     off with the creator's manifest untouched. No copy may withdraw a guard now; the same fork can
 *     happen by accident between a member GHII and a legacy agent GAII, with no attacker at all.
 *     E2E test-quality audit finding A24.
 *   v1.0.0 — 2026-07-07 — Initial: create_only + requires_expected_version manifest policies
 *     (doc-pyxoy49 S1/S3, doc-write-guards; the TARGET-005 overwrite incident is the reason).
 */
import type { Storage } from '../../storage/interface.js';
import type { ValidationResult } from '../schema-validator.js';
import { declaredNamespaceOf } from './record-key.js';
import { readWorkspaceMetaRecord } from './meta-read.js';
import { activeSpacesRefusal, spaceRoomOfNode } from './space-room.js';

export interface WriteGuardCtx {
  /** True when the write arrives through the draft → publish path (organisms/MCP publish). */
  viaPublish?: boolean;
  /** The version the publisher believes is current (optimistic lock). */
  expectedVersion?: number | null;
  /** True when a memory import puts a record's whole history back: its rows are checked before any
   *  is stored, so the history-number limit of a single direct write would refuse every row after the
   *  first. The prune keeps the newest numbers that exist, so a forged number costs one snapshot at most. */
  restoring?: boolean;
}

export interface WorkspaceRecordKeyParts {
  organismId: string;
  ws: string;
  namespace: string;
  instance: string;
  /** 'draft' | 'latest' | 'version' (any .version.N) | '' for other suffixes */
  role: string;
}

const KEY_RE = /^organism\.([0-9a-fA-F-]{8,})\.w\.([A-Za-z0-9_-]+)\.(.+)$/;

/** Split a workspace record key into parts; null for anything that is not one. */
export function parseWorkspaceRecordKey(key: string): WorkspaceRecordKeyParts | null {
  const m = KEY_RE.exec(key);
  if (!m) return null;
  const rest = m[3];
  // rest = {namespace}.{instance}.{role...} — role is the last segment ('draft'|'latest') or
  // 'version.N' (two segments). Namespace itself may contain dots (e.g. room.target_event).
  const parts = rest.split('.');
  if (parts.length < 3) return null;
  let role = '';
  let cut = parts.length;
  const last = parts[parts.length - 1];
  if (last === 'draft' || last === 'latest') { role = last; cut = parts.length - 1; }
  else if (parts.length >= 2 && parts[parts.length - 2] === 'version' && /^\d+$/.test(last)) { role = 'version'; cut = parts.length - 2; }
  if (!role || cut < 2) return null;
  const instance = parts[cut - 1];
  const namespace = parts.slice(0, cut - 1).join('.');
  if (!namespace || !instance) return null;
  return { organismId: m[1], ws: m[2], namespace, instance, role };
}

export interface NamespaceGuardPolicy {
  createOnly: boolean;
  requiresExpectedVersion: boolean;
  /** The declared namespace whose guard this is (the asked one, or the space it continues). */
  namespace: string;
}

/**
 * Read the guard flags for a namespace from the workspace manifest (objectTypes entry).
 *
 * ONE KEY, POSSIBLY SEVERAL ROWS. A memory key is unique per OWNER, not per node, so
 * `organism.<id>.w.<ws>.meta.manifest` can exist under more than one identity in the same
 * workspace — deliberately, when a member's GHII and a legacy agent GAII both wrote one, and
 * deliberately-hostile when an ordinary active member posts their own copy. This read used to take
 * `items.find(...)`, the FIRST row the scan happened to return, so a second copy without
 * `create_only` could resolve here and switch an append-only namespace off while the creator's
 * manifest sat untouched and nothing looked wrong.
 *
 * The flags are folded with OR rather than resolved to one copy. A guard is a claim that a record
 * may not be rewritten, and no copy of the manifest should be able to WITHDRAW that claim — which is
 * exactly what "pick one row" allows, whichever row it picks. The freshest-wins rule readLatest uses
 * below is right for content and wrong here: a planted copy is by definition the fresher one.
 *
 * The residual is that a copy can turn a guard ON for a namespace that had none, which is a member
 * making a workspace stricter than its creator meant. That is a nuisance rather than a hole, it is
 * visible in the workspace's own records, and the same member could already write the junk this
 * would block.
 */
export async function getNamespacePolicy(
  storage: Storage, organismId: string, ws: string, namespace: string,
): Promise<NamespaceGuardPolicy | null> {
  const mkey = `organism.${organismId}.w.${ws}.meta.manifest`;
  const { items } = await storage.listAllMemory({ prefix: mkey, limit: 50 });
  let createOnly = false;
  let requiresExpectedVersion = false;
  let found = false;
  let space = namespace;
  for (const rec of items) {
    if (rec.key !== mkey) continue;
    const man = rec.value as
      { objectTypes?: Array<{ namespace?: string; create_only?: boolean; requires_expected_version?: boolean }> } | undefined;
    // The declared space the key is in: `namespace` itself, or the longest declared namespace it
    // continues. parseWorkspaceRecordKey takes the id's last part as the id, so the record `e1.2`
    // of `logs` arrives as `logs.e1`, and an exact match let it past the space's guard
    // (secaudit2026oct31w2 round 10b, dotted record ids).
    const declared = declaredNamespaceOf(namespace, (man?.objectTypes ?? []).map(o => o?.namespace).filter((n): n is string => typeof n === 'string' && !!n));
    const ot = declared ? (man?.objectTypes ?? []).find(o => o?.namespace === declared) : undefined;
    if (!ot) continue;
    found = true;
    if (ot.create_only === true) createOnly = true;
    if (ot.requires_expected_version === true) requiresExpectedVersion = true;
    if (declared && (ot.create_only === true || ot.requires_expected_version === true)) space = declared;
  }
  if (!found || (!createOnly && !requiresExpectedVersion)) return null;
  return { createOnly, requiresExpectedVersion, namespace: space };
}

/** The record's namespace and id as its declared space reads them: the id is what follows the space. */
function recordInSpace(parts: WorkspaceRecordKeyParts, policy: NamespaceGuardPolicy): { namespace: string; instance: string } {
  const whole = `${parts.namespace}.${parts.instance}`;
  return whole.startsWith(`${policy.namespace}.`)
    ? { namespace: policy.namespace, instance: whole.slice(policy.namespace.length + 1) }
    : { namespace: parts.namespace, instance: parts.instance };
}

const fresher = <T extends { updatedAt: string }>(a: T | null, b: T): T =>
  (!a || String(b.updatedAt) > String(a.updatedAt)) ? b : a;

async function readLatest(storage: Storage, base: string): Promise<{ value: unknown; version: number; updatedAt: string } | null> {
  const { items } = await storage.listAllMemory({ prefix: `${base}.latest`, limit: 50 });
  let best: { value: unknown; version: number; updatedAt: string } | null = null;
  for (const r of items) if (r.key === `${base}.latest`) best = fresher(best, { value: r.value, version: r.version, updatedAt: r.updatedAt });
  return best;
}

const guardError = (rule: string, message: string, params: Record<string, unknown>): ValidationResult => ({
  valid: false,
  errors: [{ path: '/', message, schema_rule: rule, params }],
});

/**
 * The write-side guard. Returns { valid: true } when the key is not a guarded workspace record.
 * Identical re-publishes are always allowed (idempotence — the publish change-guard skips them).
 */
export async function checkWriteGuard(
  key: string, value: unknown, storage: Storage, ctx?: WriteGuardCtx,
): Promise<ValidationResult> {
  const spaces = await organismManifestSpacesRefusal(key, value, storage);
  if (spaces) return spaces;
  // An import and a move put back a structure that existed, so the limit does not stop them.
  const full = ctx?.restoring ? null : await activeSpacesGuard(key, value, storage);
  if (full) return full;
  const parts = parseWorkspaceRecordKey(key);
  // Before the byte-identical pass below: a history row with an identical value still sets the number.
  if (!ctx?.viaPublish && !ctx?.restoring) {
    const jump = await historyNumberRefusal(key, parts, storage);
    if (jump) return jump;
  }
  if (!parts || parts.role === 'draft') return { valid: true };
  const policy = await getNamespacePolicy(storage, parts.organismId, parts.ws, parts.namespace);
  if (!policy) return { valid: true };
  const rec = recordInSpace(parts, policy);

  const base = `organism.${parts.organismId}.w.${parts.ws}.${parts.namespace}.${parts.instance}`;
  const latest = await readLatest(storage, base);

  // A byte-identical write changes nothing — never a conflict (re-publish loops are a fact of life).
  if (latest && JSON.stringify(latest.value) === JSON.stringify(value)) return { valid: true };

  if (!ctx?.viaPublish) {
    return guardError('write_guard_protected',
      `namespace "${rec.namespace}" is write-guarded: publish through the draft flow (direct .latest/.version writes are refused)`,
      { namespace: rec.namespace, key });
  }

  if (policy.createOnly && latest) {
    return guardError('write_guard_conflict',
      `record "${rec.instance}" already exists in append-only namespace "${rec.namespace}" (current version ${latest.version}, updated ${latest.updatedAt}) — create refused, nothing was written`,
      { namespace: rec.namespace, instance: rec.instance, current_version: latest.version, updated_at: latest.updatedAt });
  }

  if (policy.requiresExpectedVersion) {
    const expected = ctx.expectedVersion;
    if (!latest) {
      if (expected != null && expected !== 0) {
        return guardError('write_guard_version_mismatch',
          `record "${rec.instance}" does not exist yet (expected_version ${expected} given) — nothing was written`,
          { namespace: rec.namespace, instance: rec.instance, current_version: 0 });
      }
      return { valid: true };
    }
    if (expected == null) {
      return guardError('write_guard_version_required',
        `namespace "${rec.namespace}" requires expected_version on update (current version ${latest.version}, updated ${latest.updatedAt}) — pass the version you read`,
        { namespace: rec.namespace, instance: rec.instance, current_version: latest.version, updated_at: latest.updatedAt });
    }
    if (expected !== latest.version) {
      return guardError('write_guard_version_mismatch',
        `expected_version ${expected} does not match current version ${latest.version} (updated ${latest.updatedAt}) — nothing was written; re-read and retry`,
        { namespace: rec.namespace, instance: rec.instance, current_version: latest.version, updated_at: latest.updatedAt });
    }
  }
  return { valid: true };
}

/** An organism-level record's history row: `organism.{id}.{namespace}.{id}.version.N`, outside `.w.`. */
const ORG_RECORD_VERSION_RE = /^organism\.[0-9a-fA-F-]{8,}\.(?!w\.)[^.]+\.[^.].*\.version\.\d+$/;

/** Is the workspace key in a space some copy of the manifest declares? Any copy counts, as for the
 *  guard flags above: a declaration can only make the rule apply, never lift it. */
async function inDeclaredSpace(storage: Storage, parts: WorkspaceRecordKeyParts): Promise<boolean> {
  const mkey = `organism.${parts.organismId}.w.${parts.ws}.meta.manifest`;
  const { items } = await storage.listAllMemory({ prefix: mkey, limit: 50 });
  const declared = items.filter(r => r.key === mkey).flatMap(r =>
    ((r.value as { objectTypes?: Array<{ namespace?: unknown }> } | undefined)?.objectTypes ?? [])
      .flatMap(o => (typeof o?.namespace === 'string' && o.namespace ? [o.namespace] : [])));
  return declaredNamespaceOf(parts.namespace, declared) !== null;
}

/**
 * A direct write of a record's `.version.N` history row may take at most the number the next publish
 * would take: the highest version any member's row holds, plus one. The publish path takes its next
 * number from those key names and prunes the history below that number minus the space's window,
 * whoever wrote it, so a row of version 999999999 written by any member who may write the workspace
 * made the next publish delete every member's real history (security audit 2026-12-13,
 * F-ec24187954). The rule holds in every declared workspace space and for an organism-level record,
 * the two places a publish writes history. Rewriting an existing number and adding the next one stay
 * open: a memory import puts history rows back, and a seeded history is written one number at a time.
 * The parts the node keeps for itself (`meta.*`, `skills.*`, `access.*`) are not spaces and are left
 * as they are. Null when the write may go ahead.
 */
async function historyNumberRefusal(
  key: string, parts: WorkspaceRecordKeyParts | null, storage: Storage,
): Promise<ValidationResult | null> {
  if (parts) {
    if (parts.role !== 'version' || !(await inDeclaredSpace(storage, parts))) return null;
  } else if (!ORG_RECORD_VERSION_RE.test(key)) {
    return null;
  }
  const at = key.lastIndexOf('.version.');
  const base = key.slice(0, at);
  const asked = Number(key.slice(at + '.version.'.length));
  let highest = 0;
  for (const a of await storage.listMemoryKeysByPrefix(`${base}.version.`)) {
    const s = a.key.slice(base.length + '.version.'.length);
    if (/^\d+$/.test(s)) highest = Math.max(highest, Number(s));
  }
  if (asked <= highest + 1) return null;
  return guardError('write_guard_history_number',
    `version ${key.slice(at + '.version.'.length)} skips ahead of the record's history: its newest version is ${highest}, so a direct write may take version ${highest + 1} at most. Nothing was written. A publish adds the next version: write the draft and publish it (aimeat_workspace_publish, or POST /v1/organisms/{id}/publish).`,
    { key, asked_version: key.slice(at + '.version.'.length), current_version: highest, next_version: highest + 1 });
}

/** The organism's own manifest: `organism.{id}.meta.manifest`, outside every workspace. */
const ORG_MANIFEST_RE = /^organism\.([^.]+)\.meta\.manifest$/;

/** The spaces a manifest value declares, each by its namespace (its name when it has none). */
function declaredSpacesOf(value: unknown): string[] {
  const types = (value && typeof value === 'object' && !Array.isArray(value)) ? (value as { objectTypes?: unknown }).objectTypes : undefined;
  if (!Array.isArray(types)) return [];
  return types.flatMap((o) => {
    const t = (o && typeof o === 'object' ? o : {}) as { namespace?: unknown; name?: unknown };
    const id = typeof t.namespace === 'string' && t.namespace ? t.namespace : typeof t.name === 'string' ? t.name : '';
    return id ? [id] : [];
  });
}

/**
 * A write of the organism's own manifest may not drop a space it declares. An older organism keeps
 * its only workspace's manifest at this key, objectTypes included, and the organism-level workspace
 * read, the write roles and the publish gate read them from the copy that counts (readOrganismMetaValue).
 * Since the organism manifest may hold objectives alone (manifest-schema.ts ORGANISM_MANIFEST_SCHEMA,
 * 2026-12-15), a goals-only write over such a record would replace it and the organism's spaces would
 * vanish from view; the schema had refused that write before. A record that never declared a space
 * (a goals-only or policy-only organism manifest) is written as before, and the patch form keeps the
 * stored objectTypes. The node's own policy write (place/agent-policy-set.ts) spreads the stored
 * value and does not pass this path. Null when the write may go ahead.
 */
async function organismManifestSpacesRefusal(key: string, value: unknown, storage: Storage): Promise<ValidationResult | null> {
  const m = ORG_MANIFEST_RE.exec(key);
  if (!m) return null;
  const { readOrganismMetaValue } = await import('./record-helpers.js');
  const stored = declaredSpacesOf(await readOrganismMetaValue(storage, m[1], 'meta.manifest'));
  if (stored.length === 0) return null;
  const kept = new Set(declaredSpacesOf(value));
  const dropped = stored.filter((s) => !kept.has(s));
  if (dropped.length === 0) return null;
  return guardError('organism_manifest_spaces_kept',
    `this organism manifest declares the spaces ${dropped.map((s) => `"${s}"`).join(', ')}, and the value sent drops them. Nothing was written. Read the stored record (aimeat_organism_get, or aimeat_memory_read with owner_scope) and send it whole with its objectTypes. A patch (aimeat_memory_write patch, PATCH /v1/memory/{key}) keeps them only when your copy is the stored one: the person in person, or their agent with owner_scope true.`,
    { key, dropped_spaces: dropped, declared_spaces: stored });
}

/** A workspace's manifest: `organism.{id}.w.{ws}.meta.manifest`. */
const WS_MANIFEST_RE = /^organism\.([^.]+)\.w\.([^.]+)\.meta\.manifest$/;

/**
 * A manifest write that adds spaces past the node's limit of active spaces is refused (space-room.ts),
 * whatever surface it came through. An older organism's only workspace keeps its spaces in the
 * organism's own manifest, so that record is under the same limit. The write is compared with the copy
 * of the manifest that counts, not with the writer's own. Null when the write may go ahead.
 */
async function activeSpacesGuard(key: string, value: unknown, storage: Storage): Promise<ValidationResult | null> {
  const ws = WS_MANIFEST_RE.exec(key);
  const org = ws ? null : ORG_MANIFEST_RE.exec(key);
  const config = ws || org ? spaceRoomOfNode() : null;
  if (!config || !(declaredSpacesOf(value).length > config.workspaceActiveSpacesMax)) return null;
  const stored = ws
    ? (await readWorkspaceMetaRecord(storage, ws[1], ws[2], 'meta.manifest', config.nodeId))?.value
    : await (await import('./record-helpers.js')).readOrganismMetaValue(storage, org![1], 'meta.manifest');
  const full = await activeSpacesRefusal(storage, config, key.slice(0, -'.meta.manifest'.length), stored, value);
  return full && guardError('workspace_active_spaces_max', `${full.message} Nothing was written.`, { key, ...full.details });
}

/** The delete-side guard: an append-only (create_only) namespace refuses .latest/.version deletes. */
export async function checkDeleteGuard(key: string, storage: Storage): Promise<ValidationResult> {
  const parts = parseWorkspaceRecordKey(key);
  if (!parts || parts.role === 'draft') return { valid: true };
  const policy = await getNamespacePolicy(storage, parts.organismId, parts.ws, parts.namespace);
  if (!policy?.createOnly) return { valid: true };
  const rec = recordInSpace(parts, policy);
  return guardError('write_guard_append_only',
    `namespace "${rec.namespace}" is append-only: existing records cannot be deleted`,
    { namespace: rec.namespace, instance: rec.instance, key });
}
