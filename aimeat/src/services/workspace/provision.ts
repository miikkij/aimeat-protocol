/**
 * @file src/services/workspace/provision.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Create a NEW workspace inside an organism from a manifest + per-namespace JSON schemas:
 *   generate a ws id, lock each records schema (strict), write the manifest + readme, and register the
 *   workspace in the organism's registry. Extracted so BOTH the MCP tool (aimeat_workspace_create) and
 *   the REST route (POST /v1/organisms/:id/workspaces — app-provisionable via the organism:write scope)
 *   share one implementation instead of two divergent copies of the schema-locking dance.
 * @structure provisionWorkspace(storage, config, input) -> { ws, types, schemas_locked }
 *   - checkWorkspaceManifest(): the same manifest check, before anything is written
 *   - WorkspaceProvisionError: thrown for a malformed manifest (surfaces as 400/validation)
 *   - registerEmptyWorkspace(): the registry entry alone, held by the maker, set up later
 *   - removeWorkspaceRegistration(): the entry out of every registry copy that lists it
 * @usage const { ws } = await provisionWorkspace(storage, config, { orgId, ownerName, ownerGhii, name, manifest, schemas });
 * @version-history
 *   2026-12-30 — The registry is written through registryRecordOf: a workspace could not be registered beside a
 *     value of another form, and a write dropped the record's other fields (security review portion 98, V3-4).
 *   2026-12-30 — A new workspace with more spaces than one may have active is refused before anything is
 *     written (QUOTA_EXCEEDED; services/place/space-room.ts; Jouni, 2026-12-30).
 *   2026-12-26 — The locks answer to the room of the organism: QUOTA_EXCEEDED, and nothing is written
 *     (services/place/lock-room.ts; security review portion 72, F-7e4aeccbbb).
 *   2026-12-26 — The locks and the registry entry are written only while the maker's account stands
 *     (accountsNow): a lock written after its erasure named the next account of the released name. An
 *     erasure meanwhile answers ACCOUNT_GONE and leaves nothing (security review portion 59).
 *   2026-12-17 — A schema whose pattern has a shape that can take exponential time is refused before
 *     anything is written (SCHEMA_PATTERN_UNSAFE, secaudit 2026-12, portion 25, F-266b9b6454).
 *   v1.9.0 -- 2026-12-07 -- The maker holds a new workspace again (v1.7.0 undone): held by the
 *     organism from the start, the maker's own GET /v1/memory of the manifest and of the registry
 *     answered 404, and every client reading them by key lost the workspace. A departure or an erasure
 *     moves the copies that count to the organism (place-held.ts), which keeps the workspace.
 *   v1.8.0 -- 2026-12-06 -- registerEmptyWorkspace(): the page's "New workspace" registers through the
 *     route under the organism, as a provisioned one. removeWorkspaceRegistration(): a deleted workspace
 *     leaves every registry copy, the organism's included; the browser could remove only its own.
 *   v1.7.0 -- 2026-12-05 -- A new workspace is held by the organism's own namespace (`organism:<id>`,
 *     services/place/own-namespace.ts): schema locks, manifest, readme and registry entry. The
 *     maker is named in the entry's `createdBy` and keeps a creator's rights; no account's erasure
 *     removes the workspace.
 *   v1.6.0 -- 2026-11-21 -- The answer names `ignored_fields`: a records space's schemaRef with no
 *     schema under `schemas`, and a `schemas` entry that is not an object, both of which lock nothing;
 *     `schemas_locked` lists only the namespaces a schema was locked for.
 *   v1.5.0 -- 2026-10-19 -- The registry entry is appended on the registry's version (updateRecord),
 *     and a rollback takes out only this workspace's entry, on the version too, instead of writing
 *     back the registry read before (wish-ei-atomisen-kirjoituksen-107-avointa-kohtaa-korjataan-raha-j).
 *   v1.4.1 -- 2026-10-19 -- The ws id's three random base-36 characters come from crypto.randomInt, not
 *     Math.random(): the id reaches access decisions as a workspace label key (CodeQL 1753, 1754).
 *   v1.4.0 -- 2026-10-18 -- A new workspace's name and summary meet the detection rules written for
 *     workspaces (classifyContainerAfterWrite; plan doc-mvdipuyqraas, L1.6).
 *   v1.3.0 -- 2026-09-28 -- checkWorkspaceManifest(): an install set checks every workspace of its
 *     bundle before it creates the first account or organism (services/install-set-apply.ts).
 *   v1.2.0 -- 2026-08-23 -- Rollback. The four writes had none, so a failure at write three left
 *     locked schemas and a manifest that no registry knows about: a workspace that half exists,
 *     which nothing lists and nothing cleans. Undone in reverse now, with the registry RESTORED
 *     rather than deleted (it is the one key that may have existed before), and whatever could not
 *     be undone NAMED in the error instead of hidden — the same shape the package installer uses.
 *     A workspace cannot be a package component (the seven legal types are csm/extension/cortex/app/
 *     msm/memory/translation), so it can never ride that installer's rollback and needs its own.
 *   v1.0.0 -- 2026-07-14 -- Extracted from mcp/workspaces.ts _create; adds a REST provisioning path so
 *     published apps can create their own structured data space (multi-tenant apps) under the owner.
 *   v1.1.0 -- 2026-07-25 -- Backfill the full manifest envelope (manifestVersion/id/name/kind/status)
 *     via the shared backfillManifestEnvelope() instead of only id+status, so a provision with just
 *     objectTypes validates first try (matches the MCP _create fix).
 */
import { randomInt } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { normalizeObjectTypes, WorkspaceMetaError, backfillManifestEnvelope } from './meta.js';
import { validateMemoryWrite } from '../schema-validator.js';
import { classifyContainerAfterWrite } from '../classification/classify-on-write.js';
import { workspaceTarget } from '../classification/containers.js';
import { updateRecord } from '../record-cas.js';
import { AccountGoneError, accountsNow } from '../account/late-write.js';
import { invalidateSchemaLockCache } from '../../storage/schema-lock-cache.js';
import { schemaPatternRefusal } from '../../utils/schema-pattern.js';
import { storeOrganismLocks } from '../place/lock-room.js';
import { registryRecordOf } from '../place/meta-read.js';
import { activeSpacesRefusal } from '../place/space-room.js';

export class WorkspaceProvisionError extends Error {
  constructor(message: string) { super(message); this.name = 'WorkspaceProvisionError'; }
}

type Manifest = { objectTypes?: unknown[]; name?: unknown; status?: unknown } & Record<string, unknown>;

/**
 * Whether provisionWorkspace() would take this manifest, asked before anything is written: the same
 * object-type normalization and the same meta-schema, on a copy. Null when it would; the reason when
 * not. `orgId` names the organism the workspace will live in; before it exists any id will do,
 * because the meta-schema is the same for every organism.
 */
export async function checkWorkspaceManifest(storage: Storage, orgId: string, name: string, manifest: unknown): Promise<string | null> {
  const man = structuredClone(manifest) as Manifest;
  if (!man || typeof man !== 'object' || !Array.isArray(man.objectTypes)) return 'manifest must be an object with an objectTypes array.';
  try {
    man.objectTypes = normalizeObjectTypes(man.objectTypes as Array<Record<string, unknown>>) as unknown[];
  } catch (err) {
    if (err instanceof WorkspaceMetaError) return err.message;
    throw err;
  }
  const value = backfillManifestEnvelope(man as Record<string, unknown>, { orgId, fallbackName: name });
  const valid = await validateMemoryWrite(`organism.${orgId}.w.ws-check.meta.manifest`, value, storage);
  return valid.valid ? null : 'Manifest rejected by schema: ' + JSON.stringify(valid.errors);
}

export interface ProvisionWorkspaceInput {
  orgId: string;
  /** Bare owner name (registry `createdBy`). */
  ownerName: string;
  /** The maker's GHII, which holds the workspace meta and locks the schemas. */
  ownerGhii: string;
  name: string;
  manifest: Manifest;
  /** Map of namespace → JSON Schema to lock (strict) for each records space. */
  schemas?: Record<string, Record<string, unknown>>;
  readme?: string;
}

/** A part of the request the node took no action on, and why: the caller would otherwise assume it did. */
export interface IgnoredField { field: string; reason: string }

/**
 * What of a create request locks nothing. `schemaRef` is a label the node never resolves: the schema
 * a records space is held to is the one given under `schemas[<namespace>]`, so a schemaRef with no
 * such entry reads like a schema reference and locks nothing. A `schemas` entry that is not an
 * object is skipped. Both used to pass without a word (registry entry
 * data/workspace-create-schemaref-required), and the caller believed the space was schema-locked.
 */
export function ignoredProvisionFields(objectTypes: unknown[], schemas: Record<string, unknown> | undefined): IgnoredField[] {
  const out: IgnoredField[] = [];
  const map = schemas && typeof schemas === 'object' ? schemas : {};
  objectTypes.forEach((raw, i) => {
    const ot = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const isRecords = (ot.backing ?? 'memory') === 'memory' && ot.mode !== 'document' && ot.kind !== 'document';
    const ns = typeof ot.namespace === 'string' ? ot.namespace : '';
    const entry = ns ? map[ns] : undefined;
    if (isRecords && typeof ot.schemaRef === 'string' && ot.schemaRef && !(entry && typeof entry === 'object')) {
      out.push({
        field: `manifest.objectTypes[${i}].schemaRef`,
        reason: `"${ot.schemaRef}" is a label; no schema was locked for the space "${ns}" because \`schemas\` has no object under "${ns}". Pass the JSON Schema there to lock it.`,
      });
    }
  });
  for (const [ns, schema] of Object.entries(map)) {
    if (!schema || typeof schema !== 'object') {
      out.push({ field: `schemas.${ns}`, reason: 'not a JSON Schema object, so nothing was locked for this space.' });
    }
  }
  return out;
}

/** Write a workspace-meta record under the owner GHII, version-aware (new = v1, existing = +1). */
async function setMeta(storage: Storage, key: string, value: unknown, owner: string, now: string): Promise<void> {
  const prev = await storage.getMemory(owner, key);
  await storage.setMemory({
    key, ownerGaii: owner, value, visibility: prev?.visibility ?? 'private', tags: prev?.tags ?? [], ttlHours: null,
    version: prev ? prev.version + 1 : 1, createdAt: prev?.createdAt ?? now, updatedAt: now,
  });
}

/**
 * Provision a new workspace. Locks each namespace schema (strict) under the owner GHII, writes the
 * manifest (validated against the manifest meta-schema) + readme, and appends the workspace to the
 * organism's registry. Returns the generated ws id. Throws WorkspaceProvisionError / WorkspaceMetaError
 * on a bad manifest, and AccountGoneError with nothing left when the maker's account is erased
 * meanwhile. The CALLER is responsible for authorization (membership + role/scope).
 */
export async function provisionWorkspace(
  storage: Storage,
  _config: AimeatConfig,
  input: ProvisionWorkspaceInput,
): Promise<{ ws: string; types: string[]; schemas_locked: string[]; ignored_fields?: IgnoredField[] }> {
  const man = input.manifest;
  if (!man || typeof man !== 'object' || !Array.isArray(man.objectTypes)) {
    throw new WorkspaceProvisionError('manifest must be an object with an objectTypes array.');
  }
  // Reject unsupported backings + infer mode from kind BEFORE anything is written (throws WorkspaceMetaError).
  man.objectTypes = normalizeObjectTypes(man.objectTypes as Array<Record<string, unknown>>) as unknown[];

  const schemaMap = input.schemas ?? {};
  // Every member's write runs the schemas' patterns (F-266b9b6454): a shape that can take exponential
  // time is refused before anything is written (utils/schema-pattern.ts).
  for (const [namespace, schema] of Object.entries(schemaMap)) {
    const unsafe = schema && typeof schema === 'object' ? schemaPatternRefusal(schema, `The schema for "${namespace}"`) : null;
    if (unsafe) throw new WorkspaceProvisionError(`${unsafe.code}: ${unsafe.message}`);
  }
  const crowded = await activeSpacesRefusal(storage, _config, `organism.${input.orgId}.w.new`, null, man);
  if (crowded) throw new WorkspaceMetaError(crowded.code, `${crowded.message} Nothing was written.`, { ...crowded.details });
  // Read before the envelope backfill fills in a default schemaRef, so only what the caller wrote is named.
  const ignored = ignoredProvisionFields(man.objectTypes, schemaMap);
  // The maker's account as it is now: the locks and the registry entry are written only while it stands.
  const accounts = await accountsNow(storage, null, [input.ownerGhii]);
  // Same shape as before (`ws-` + base-36 time + three base-36 characters), drawn from crypto.
  const wsId = 'ws-' + Date.now().toString(36) + randomInt(36 ** 3).toString(36).padStart(3, '0');
  const root = `organism.${input.orgId}.w.${wsId}`;
  const now = new Date().toISOString();
  // THE MAKER HOLDS THE WORKSPACE while they are a member: the schema locks, the manifest, the readme
  // and the registry entry are stored under the maker's GHII, where the memory routes and every client
  // that reads `organism.<id>.meta.workspaces` or a manifest by key find them. When the maker's account
  // is erased or the maker leaves, place-held.ts moves the copies that count to the organism's own
  // namespace, so the workspace stays. Holding them under `organism:<id>` from the start (2026-12-05)
  // made the maker's own read of the manifest and the registry answer 404.
  const holder = input.ownerGhii;

  // WHAT WAS WRITTEN SO FAR, so a failure part-way can be undone in reverse. A workspace cannot be
  // a package component (the seven legal types are csm/extension/cortex/app/msm/memory/translation),
  // so it can never ride the installer's rollback and needs its own. → rollback() below.
  const done: Array<{ kind: 'schema'; keyPattern: string } | { kind: 'memory'; key: string }> = [];
  /** Whether this workspace's entry landed in the registry, so a later failure takes it out again. */
  let registryAppended = false;

  /** Undo in reverse. Returns what could NOT be undone, named, rather than claiming a clean undo. */
  async function rollback(): Promise<string[]> {
    const orphans: string[] = [];
    for (const item of [...done].reverse()) {
      try {
        if (item.kind === 'schema') {
          if (!await storage.deleteSchema(item.keyPattern)) orphans.push(`schema ${item.keyPattern}`);
        } else if (!await storage.deleteMemory(holder, item.key)) {
          orphans.push(item.key);
        }
      } catch (err) {
        orphans.push(`${item.kind === 'schema' ? 'schema ' : ''}${item.kind === 'schema' ? item.keyPattern : item.key} (${String(err)})`);
      }
    }
    // The registry is the one key that may have existed before, and other workspaces may have been
    // added to it since, so only this workspace's entry is taken out, on the registry's version.
    // Only reached if the append itself landed and something after it failed.
    if (registryAppended) {
      const regKey = `organism.${input.orgId}.meta.workspaces`;
      try {
        await updateRecord(storage, holder, regKey, registryRecordOf,
          (reg) => ({ ...reg, workspaces: reg.workspaces.filter(w => w?.id !== wsId) }),
          { tag: 'workspaces', tags: (prev) => prev?.tags ?? [], visibility: (prev) => prev?.visibility ?? 'private' });
      } catch (err) {
        orphans.push(`${regKey} (${String(err)})`);
      }
    }
    return orphans;
  }

  try {
    // 1. Lock the records schemas under the owner GHII (direct storage — no route owner/operator gate), in
    //    one step while the maker's account stands: a lock outlives its account, and an erased name is
    //    released, so a lock written after the erasure would belong to the next account of the name.
    const locks = Object.entries(schemaMap).filter(([, schema]) => schema && typeof schema === 'object')
      .map(([namespace, schema]) => ({ keyPattern: `${root}.${namespace}`, schemaJson: schema }));
    if (locks.length) {
      const full = await accounts.write(() => storeOrganismLocks(storage, _config, input.orgId,
        locks.map(lock => ({ ...lock, applyTo: 'prefix' as const, schemaMode: 'strict' as const, lockedBy: holder, setAt: now, updatedAt: now }))));
      if (full) throw new WorkspaceMetaError(full.code, full.message, { ...full.details });
      invalidateSchemaLockCache(); // a memory write before the commit cached the locks without these
      for (const { keyPattern } of locks) done.push({ kind: 'schema', keyPattern });
    }
    // 2. Manifest (validated against the manifest meta-schema). Backfill the envelope
    //    (manifestVersion/id/name/kind/status) the model routinely omits so a manifest with just
    //    objectTypes validates on the first call instead of being rejected for a missing required field.
    const manifestValue = backfillManifestEnvelope(man as Record<string, unknown>, { orgId: input.orgId, fallbackName: input.name });
    const mkey = `${root}.meta.manifest`;
    const valid = await validateMemoryWrite(mkey, manifestValue, storage);
    if (!valid.valid) throw new WorkspaceProvisionError('Manifest rejected by schema: ' + JSON.stringify(valid.errors));
    await setMeta(storage, mkey, manifestValue, holder, now);
    done.push({ kind: 'memory', key: mkey });
    // 3. Readme.
    const summary = man.summary;
    const rkey = `${root}.meta.readme`;
    await setMeta(storage, rkey, input.readme || `# ${String(man.name || input.name)}\n\n${typeof summary === 'string' ? summary : ''}`, holder, now);
    done.push({ kind: 'memory', key: rkey });
    // 4. Register in the organism's workspace registry, on the registry's version: a workspace
    //    created in the same organism meanwhile stays in the list. Only while the maker's account stands:
    //    from here on the erasure finds the workspace and gives it to the organism whole.
    const regKey = `organism.${input.orgId}.meta.workspaces`;
    const entry = { id: wsId, name: String(input.name || 'Workspace').trim() || 'Workspace', createdAt: now, createdBy: input.ownerName };
    await accounts.write(() => updateRecord(storage, holder, regKey, registryRecordOf,
      (reg) => ({ ...reg, workspaces: [...reg.workspaces, entry] }),
      { tag: 'workspaces', tags: (prev) => prev?.tags ?? [], visibility: (prev) => prev?.visibility ?? 'private' }));
    registryAppended = true;
    // The detection rules written for workspaces read its name and summary (off the request path).
    classifyContainerAfterWrite({ storage, config: _config }, workspaceTarget(input.orgId, wsId),
      String(input.name || man.name || ''), typeof summary === 'string' ? summary : null);

    return {
      ws: wsId, types: (man.objectTypes as Array<{ name?: string }>).map(o => o.name || '').filter(Boolean),
      schemas_locked: Object.keys(schemaMap).filter(ns => schemaMap[ns] && typeof schemaMap[ns] === 'object'),
      ...(ignored.length ? { ignored_fields: ignored } : {}),
    };
  } catch (err) {
    if (err instanceof AccountGoneError) {
      // The erasure removed or renamed part of what was stored, so it is taken out by the workspace's
      // own root, whoever holds it now. The id was made here and nothing else uses it.
      for (const lock of await storage.listSchemas(`${root}.`, { heads: true })) await storage.deleteSchema(lock.keyPattern);
      await storage.deleteMemoryByPrefix(`${root}.`);
      throw err;
    }
    const orphans = await rollback();
    const reason = err instanceof Error ? err.message : String(err);
    if (orphans.length) {
      // Say what survived. A rollback that reports success it did not achieve is worse than none,
      // because nobody goes looking for the leftovers.
      throw new WorkspaceProvisionError(
        `${reason}. Partial rollback — these were left behind: ${orphans.join(', ')}`,
      );
    }
    throw err;
  }
}

/**
 * Register an EMPTY workspace: the registry entry alone, held by the maker as provisionWorkspace
 * holds one, with the maker named in `createdBy`. Its manifest comes later from the workspace's setup
 * (the page's "Set up workspace" and generator). When the maker's account is erased or the maker
 * leaves, place-held.ts moves the entry to the organism. The CALLER is responsible for authorization
 * (membership + scope).
 */
export async function registerEmptyWorkspace(
  storage: Storage, input: { orgId: string; ownerName: string; ownerGhii: string; name: string },
): Promise<{ ws: string; entry: { id: string; name: string; createdAt: string; createdBy: string } }> {
  const wsId = 'ws-' + Date.now().toString(36) + randomInt(36 ** 3).toString(36).padStart(3, '0');
  const entry = { id: wsId, name: String(input.name || 'Workspace').trim() || 'Workspace', createdAt: new Date().toISOString(), createdBy: input.ownerName };
  await updateRecord(storage, input.ownerGhii, `organism.${input.orgId}.meta.workspaces`, registryRecordOf,
    (reg) => ({ ...reg, workspaces: [...reg.workspaces, entry] }),
    { tag: 'workspaces', tags: (prev) => prev?.tags ?? [], visibility: (prev) => prev?.visibility ?? 'private' });
  return { ws: wsId, entry };
}

/**
 * Take a workspace out of EVERY copy of the organism's registry that lists it: the organism's own
 * copy and any account's copy (a workspace made before 2026-12-05 is listed under its maker's account,
 * one made since under the organism). Each copy is rewritten on its version, so a workspace added
 * meanwhile stays. Returns how many copies changed. The callers delete the workspace's content first.
 */
export async function removeWorkspaceRegistration(storage: Storage, orgId: string, wsId: string): Promise<number> {
  const regKey = `organism.${orgId}.meta.workspaces`;
  const { items } = await storage.listAllMemory({ prefix: regKey, limit: 1000, archived: 'include' });
  let changed = 0;
  for (const rec of items) {
    if (rec.key !== regKey || !registryRecordOf(rec.value).workspaces.some(w => w?.id === wsId)) continue;
    await updateRecord(storage, rec.ownerGaii, regKey, registryRecordOf,
      (reg) => ({ ...reg, workspaces: reg.workspaces.filter(w => w?.id !== wsId) }),
      { tag: 'workspaces', tags: (prev) => prev?.tags ?? [], visibility: (prev) => prev?.visibility ?? 'private' });
    changed++;
  }
  return changed;
}

/** Re-export so callers can narrow the manifest-normalization error too. */
export { WorkspaceMetaError };
