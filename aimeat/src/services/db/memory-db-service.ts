/**
 * @file src/services/db/memory-db-service.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Application DB Service for the memory domain — the layer the routes/MCP will call
 *   INSTEAD of touching storage directly (the missing kerros in doc-id925fp). It exposes WHOLE
 *   operations (owner-scope read as one unit, a keyspace listing, a write, a record-family delete),
 *   composing the backend-agnostic {@link ../../storage/repositories-impl/memory-repository.js
 *   MemoryRepository} on top of a {@link ../../storage/adapter/memory-adapter.js MemoryStorageAdapter}.
 *   Cross-domain identity resolution (an owner's agents + ecosystem apps) is INJECTED as
 *   `resolveOwnerIdentities`, so the memory service never reaches into the agent/eco domains itself.
 *
 *   Phase 0: this service re-homes the owner-scope aggregation (today in services/owner-scope/memory.ts) and
 *   the core memory reads/writes onto the new stack, byte-for-byte equivalent (proven by the parity
 *   test). Routes are migrated onto it in Phase 1; until then it coexists unused by the request path.
 *
 * @structure
 *   MemoryDbService — get / write / delete / listForOwner + owner-scope: getOwnerScope /
 *     listOwnerScope / listOwnerScopeMeta / countOwnerScope / searchOwnerScope / deleteRecordFamily
 * @usage const svc = createMemoryDbService(storage, config); await svc.listOwnerScope(owner, opts);
 * @version-history
 *   2027-01-02 — writeMany: an entry at `workspace` that names no workspace keeps those its record has, as the
 *     single write does (Core DATA-06).
 *   2026-12-27 — writeMany fails an entry with more or longer tags than the single write takes, and restores
 *     those of a backup (utils/memory-tags.ts; security review portion 72/73, 72-4).
 *   2026-12-26 — writeMany fails an entry whose lifetime would delete it at once (utils/memory-lifetime.ts;
 *     security review U8, C3), and restores a backup's lifetime as it was (`restoring`).
 *   2026-12-26 — writeMany measures an entry against the entry of the same key before it in the batch, and an
 *     entry that waits for the owner (`waits`) frees no room (security review portion 73, F-9eb24b659e).
 *   v1.0.0 — 2026-07-15 — Phase 0 scaffolding: owner-scope + core memory ops on the new stack.
 */
import type { MemoryRecord } from '../../storage/interface.js';
import type {
  CountOpts,
  ListOpts,
  MemoryMetaRow,
  MemoryTextHit,
  MemoryTextSearchOpts,
} from '../../storage/adapter/memory-adapter.js';
import { MemoryRepository } from '../../storage/repositories-impl/memory-repository.js';
import { lifetimeRefusal } from '../../utils/memory-lifetime.js';
import { batchTags } from '../../utils/memory-tags.js';

/** One entry of a bulk write. Shape mirrors the single POST /v1/memory body (minus protocol fields the
 *  route handles: agent targeting, group visibility resolution). */
export interface BulkWriteItem {
  key: string;
  value: unknown;
  visibility?: MemoryRecord['visibility'];
  tags?: string[];
  ttlHours?: number | null;
  groupId?: string;
  workspaceRef?: string;
  /** A source handle supplied by a backup; verified by the provenance preparation step. */
  aiProvenanceId?: string;
}

/** Hard quota numbers for a bulk write (same limits the single-write route enforces): an entry that would
 *  grow the total past the quota fails. */
export interface BulkWriteQuota {
  maxKeysPerOwner: number;
  maxValueSizeBytes: number;
  totalQuotaBytes: number;
}

export interface BulkWriteOptions {
  /** 'overwrite' (default): an existing key is updated (version bump). 'skip': an existing key is left
   *  untouched and reported skipped. */
  mode?: 'overwrite' | 'skip';
  /** The entries come from a backup of stored records: a lifetime and tags over the limit are kept as they were. */
  restoring?: boolean;
  quota: BulkWriteQuota;
  /** Per-item schema/write-guard validation (injected by the route so the memory service stays free of
   *  the schema domain). Returning `{valid:false}` fails just that item — the batch continues. */
  validate?: (key: string, value: unknown) => Promise<{ valid: boolean }>;
  /**
   * Whether `prepare` takes this entry out of the batch, so nothing of it is stored now. It is held to
   * the quota like any entry, and what it would replace still counts for the entries after it.
   */
  waits?: (item: BulkWriteItem, existing: MemoryRecord | undefined) => boolean;
  /** Prepare metadata only for accepted rows, using the existing batched read. */
  prepare?: (records: MemoryRecord[], existing: ReadonlyMap<string, MemoryRecord>) => Promise<void>;
}

export interface BulkItemResult {
  key: string;
  status: 'created' | 'updated' | 'skipped' | 'failed';
  reason?: string;
}

export interface BulkWriteResult {
  created: number;
  updated: number;
  skipped: number;
  failed: number;
  items: BulkItemResult[];
  /** The restored entries stored without all of their tags (utils/memory-tags.ts). Empty for a bulk write. */
  tagsLeftOut: Array<{ key: string; leftOut: number; sent: number }>;
}

/** Injected cross-domain resolver: the ordered identity list for an owner-scope operation — the owner's
 *  GHII first, then each agent's GAII, then each ecosystem app's GEAI (the priority order the GHII-first
 *  dedup relies on). Backed by storage.getAgentsByOwner + getEcosystemAppsByOwner in the factory. */
export type OwnerIdentityResolver = (ownerName: string) => Promise<string[]>;

export interface MemoryDbServiceDeps {
  nodeId: string;
  resolveOwnerIdentities: OwnerIdentityResolver;
}

export class MemoryDbService {
  constructor(private readonly repo: MemoryRepository, private readonly deps: MemoryDbServiceDeps) {}

  private ghii(ownerName: string): string {
    return `${ownerName}@${this.deps.nodeId}`;
  }

  // ── Single-identity core ops ───────────────────────────────────────

  get(ownerGaii: string, key: string): Promise<MemoryRecord | null> {
    return this.repo.get(ownerGaii, key);
  }

  write(record: MemoryRecord): Promise<MemoryRecord> {
    return this.repo.write(record);
  }

  /**
   * Write MANY entries under one owner as ONE batched operation — the structural replacement for N
   * separate single-write requests. Reads are batched (one `key IN (…)` existing-lookup + one byte-sum
   * + one key-count, instead of per-entry round-trips) and the valid rows are committed together
   * (one transaction on a backend with the bulk primitive). Enforces the SAME hard limits as the single
   * write (per-value size, key count, total-bytes quota) and the injected schema validation; a failing
   * entry is recorded and skipped without aborting the batch. Protocol guards (reserved-key, anonymous namespace, archive,
   * workspace access) are the route's responsibility and run before this is called.
   */
  async writeMany(ownerGaii: string, items: BulkWriteItem[], opts: BulkWriteOptions): Promise<BulkWriteResult> {
    const now = new Date().toISOString();
    const mode = opts.mode ?? 'overwrite';
    const results: BulkItemResult[] = [];
    const staged: MemoryRecord[] = [];

    // Batched reads: one IN-lookup of every incoming key + one byte-sum + one key-count.
    const keys = items.map(i => i.key).filter((k): k is string => typeof k === 'string' && k.length > 0);
    const existingRows = keys.length ? await this.repo.getByKeys(ownerGaii, keys) : [];
    const existingByKey = new Map(existingRows.map(r => [r.key, r]));
    let runningBytes = await this.repo.sumBytesForOwner(ownerGaii);
    let runningKeys = await this.repo.countForOwners([ownerGaii]);
    // What each key accepted so far in this batch holds: the last entry of a key is the one stored.
    const stagedBytes = new Map<string, number>();
    const tagsLeftOut = new Map<string, BulkWriteResult['tagsLeftOut'][number]>();

    for (const item of items) {
      const key = item.key;
      if (typeof key !== 'string' || !key) { results.push({ key: String(key), status: 'failed', reason: 'missing key' }); continue; }
      const existing = existingByKey.get(key);
      if (existing && mode === 'skip') { results.push({ key, status: 'skipped' }); continue; }
      // An archived record is read-only (parity with the single POST /v1/memory, which 409s here) — a
      // bulk write must not silently overwrite it.
      if (existing?.archived) { results.push({ key, status: 'failed', reason: 'record is archived (read-only)' }); continue; }
      const badLifetime = lifetimeRefusal(item.ttlHours, existing, { restoring: opts.restoring });
      if (badLifetime) { results.push({ key, status: 'failed', reason: badLifetime.message }); continue; }
      const checkedTags = batchTags(item.tags, existing?.tags, { restoring: opts.restoring });
      if ('refused' in checkedTags) { results.push({ key, status: 'failed', reason: checkedTags.refused }); continue; }
      const { tags } = checkedTags;

      const valueBytes = Buffer.byteLength(JSON.stringify(item.value ?? null), 'utf8');
      if (valueBytes > opts.quota.maxValueSizeBytes) { results.push({ key, status: 'failed', reason: 'value too large' }); continue; }
      const isNewKey = !existing && !stagedBytes.has(key);
      if (isNewKey && runningKeys >= opts.quota.maxKeysPerOwner) { results.push({ key, status: 'failed', reason: 'key quota reached' }); continue; }
      if (opts.validate) {
        const v = await opts.validate(key, item.value);
        if (!v.valid) { results.push({ key, status: 'failed', reason: 'schema validation failed' }); continue; }
      }
      const replacedBytes = stagedBytes.get(key)
        ?? (existing ? Buffer.byteLength(JSON.stringify(existing.value ?? null), 'utf8') : 0);
      const projected = runningBytes - replacedBytes + valueBytes;
      // An entry that adds nothing passes, also over the quota, as the single write's does (services/quota/quota.ts).
      if (projected > runningBytes && projected > opts.quota.totalQuotaBytes) { results.push({ key, status: 'failed', reason: 'memory quota exceeded' }); continue; }

      const workspaceRef = item.workspaceRef
        || (item.visibility === 'workspace' && existing?.visibility === 'workspace' ? existing.workspaceRef : undefined);
      staged.push({
        key,
        ownerGaii,
        value: item.value,
        visibility: item.visibility ?? 'private',
        tags,
        ttlHours: item.ttlHours ?? null,
        version: existing ? existing.version + 1 : 1,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        ...(item.groupId ? { groupId: item.groupId } : {}),
        ...(workspaceRef ? { workspaceRef } : {}),
      });
      results.push({ key, status: existing ? 'updated' : 'created' });
      if (checkedTags.leftOut) tagsLeftOut.set(key, { key, leftOut: checkedTags.leftOut, sent: tags.length + checkedTags.leftOut });
      else tagsLeftOut.delete(key);
      if (opts.waits?.({ ...item, tags }, existing)) continue;
      runningBytes = projected;
      stagedBytes.set(key, valueBytes);
      if (isNewKey) runningKeys++;
    }

    if (staged.length) {
      if (opts.prepare) await opts.prepare(staged, existingByKey);
      await this.repo.writeMany(staged);
    }

    return {
      created: results.filter(r => r.status === 'created').length,
      updated: results.filter(r => r.status === 'updated').length,
      skipped: results.filter(r => r.status === 'skipped').length,
      failed: results.filter(r => r.status === 'failed').length,
      items: results,
      tagsLeftOut: [...tagsLeftOut.values()],
    };
  }

  delete(ownerGaii: string, key: string): Promise<boolean> {
    return this.repo.delete(ownerGaii, key);
  }

  listForOwner(ownerGaii: string, opts?: ListOpts): Promise<MemoryRecord[]> {
    return this.repo.listForOwner(ownerGaii, opts);
  }

  // ── Owner-scope whole operations (GHII + agents + eco apps) ────────

  /**
   * The owner-scope union — every key across the owner's GHII + agents + ecosystem apps, deduped by key
   * (GHII wins). Same set `GET /v1/memory?owner_scope=true` returns. ONE IN read + a pure dedup.
   */
  async listOwnerScope(ownerName: string, opts?: ListOpts): Promise<MemoryRecord[]> {
    const identities = await this.deps.resolveOwnerIdentities(ownerName);
    const rows = await this.repo.listForOwners(identities, opts);
    return MemoryRepository.dedupByKey(rows, identities);
  }

  /** Owner-scope META listing (`?include=meta`) — value-free rows carrying byteSize, deduped GHII-first. */
  async listOwnerScopeMeta(ownerName: string, opts?: ListOpts): Promise<MemoryMetaRow[]> {
    const identities = await this.deps.resolveOwnerIdentities(ownerName);
    const rows = await this.repo.listMetaForOwners(identities, opts);
    return MemoryRepository.dedupByKey(rows, identities);
  }

  /**
   * One key across the owner-scope (GHII first, then agents/eco in order). Reads the GHII copy first
   * (the common hit) and only fans across the other identities on a miss — the same two-step shape the
   * current getOwnerScopeMemory uses, so the round-trip count is unchanged.
   */
  async getOwnerScope(ownerName: string, key: string): Promise<MemoryRecord | null> {
    const ghii = await this.repo.get(this.ghii(ownerName), key);
    if (ghii) return ghii;
    const identities = await this.deps.resolveOwnerIdentities(ownerName);
    const others = identities.filter(id => id !== this.ghii(ownerName));
    if (others.length === 0) return null;
    const rows = await this.repo.getAcrossOwners(others, key);
    return MemoryRepository.firstByPriority(rows, others);
  }

  /** DISTINCT-key count across the owner-scope identity set. */
  async countOwnerScope(ownerName: string, opts?: CountOpts): Promise<number> {
    const identities = await this.deps.resolveOwnerIdentities(ownerName);
    return this.repo.countForOwners(identities, opts);
  }

  /** Total value bytes across the owner-scope identity set (profile Home usage). */
  async sumBytesOwnerScope(ownerName: string): Promise<number> {
    const identities = await this.deps.resolveOwnerIdentities(ownerName);
    return this.repo.sumBytesForOwners(identities);
  }

  /**
   * Owner-scope full-text search — ONE indexed query across the owner's whole identity set (GHII +
   * agents + eco apps), ranked best-first. Mirrors the crud.ts search path.
   */
  async searchOwnerScope(ownerName: string, query: string, opts?: Omit<MemoryTextSearchOpts, 'ownerGaiis'>): Promise<MemoryTextHit[]> {
    const identities = await this.deps.resolveOwnerIdentities(ownerName);
    return this.repo.search(query, { ...opts, ownerGaiis: identities });
  }

  /**
   * Delete a record's whole family (`base` + `base.*`) under one owner in one operation — the structural
   * replacement for the key-by-key delete a CADENCE record teardown does today. Returns rows removed.
   */
  deleteRecordFamily(ownerGaii: string, baseKey: string): Promise<number> {
    return this.repo.deleteSubtree(ownerGaii, baseKey);
  }
}
