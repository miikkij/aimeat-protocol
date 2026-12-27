/**
 * @file src/services/db/memory-tab-db-service.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Purpose-built Application DB Service for the profile Memory tab — the ONE call behind
 *   GET /v1/memory/tab. The tab mounts a 6-request fan-out: agents + owner-scope memory (metadata-only) +
 *   files + consent + sharing-groups + organisms. This composes all six in ONE read scope. The memory
 *   section is METADATA-ONLY (no values — the tab lists keys/sizes and fetches values per-row on expand),
 *   reusing MemoryDbService.listOwnerScopeMeta so a keyspace of thousands of keys lists cheaply. The
 *   memory list is re-fetched interactively (agent filter / archived toggle), so this serves the MOUNT
 *   default; the individual /v1/memory endpoint stays for those. Single-master: the Memory tab mount only.
 *
 * @structure MemoryTabService.overview(reader, ownerName, ownerGhii) → { agents, memory, files, consents, groups, organisms }
 * @usage const m = await createMemoryTabService(config, storage).overview(readerFor({ storage, config }, req.auth), owner, `${owner}@${nodeId}`);
 * @version-history
 *   2026-12-27 — The quota shown is the account's own when the operator gave it one (consumer accounts phase 6).
 *   2026-12-27 — A consent says its `holder`, as GET /v1/consent does (security review portion 73, 73-5).
 *   2026-12-27 — With quota.per_account the memory quota shows what the account's one quota is checked with
 *     (services/quota-record/account-scope.ts; consumer accounts phase 5).
 *   2026-12-26 — The consents are listAccountConsents', the list GET /v1/consent and the Data Wallet show: the
 *     ones the account's agents gave were missing here (security review portion 73, coherence C3). `organisms`
 *     says that the route applies the member-list rule to its records (F-924d222497).
 *   v1.6.0 — 2026-11-10 — `filesLimit` and `filesExcludePrefix` (additive): the first files and the count
 *     of all of them, not every file (365 kB of the page's 515 kB at 1 700 files).
 *   v1.5.0 — 2026-11-10 — `summary` (additive): the memory section carries the cover's summary
 *     (memory-tab-summary.ts) and no rows, 6.4 MB less at a heavy account's size; without it the answer
 *     is unchanged.
 *   v1.4.0 — 2026-10-30 — Each file row says its `store`, as GET /v1/memory/files does: the tab's first
 *     load showed no place until the list was read again (wish-useampi-tiedostos-il-yksi-oletus-ja-tallentaja-voi-valita-s-).
 *   v1.3.0 — 2026-10-09 — The agents go out without their webhook signing secret (agentRecordView),
 *     found by e2e-secret-canary-sweep (secrets audit 2026-10-09).
 *   v1.2.1 — 2026-10-05 — A file's workspace binding goes to fileTarget (secaudit 2026-10, DATA-4).
 *   v1.2.0 — 2026-09-29 — TARGET-082 review: the memory keys and the files pass the caller's
 *     classification reader, as the two endpoints this composite folds already did.
 *   v1.1.0 — 2026-07-31 — files carries max_file_size_bytes so the upload form states the node's real limit.
 *   v1.0.0 — 2026-07-16 — Phase 4: fold the Memory tab's 6-request fan-out into one composite (meta-only memory).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, OrganismRecord } from '../../storage/interface.js';
import { runInReadScope } from '../../storage/read-scope/read-scope.js';
import { LegacyMemoryAdapter } from '../../storage/adapter/legacy-memory-adapter.js';
import { MemoryRepository } from '../../storage/repositories-impl/memory-repository.js';
import { MemoryDbService } from './memory-db-service.js';
import { resolveOwnerIdentities, loadOwnerAgents } from '../owner-scope/owner-identity.js';
import { metaRowView, summarizeMemory, type MemorySummary } from './memory-tab-summary.js';
import { memoryTarget, fileTarget } from '../classification/labels.js';
import type { ContentReader } from '../classification/reader.js';
import { agentRecordView } from '../agent/record-view.js';
import { limitsFor } from '../quota-record/own-limits.js';
import { listAccountConsents } from '../consent/write.js';
import { choiceIdOf } from '../file-store/file-store-resolver.js';
import { parseBlobRef } from '../../storage/blob/blob-types.js';

export interface MemoryTabOverview {
  agents: unknown[];
  memory: { items: Array<Record<string, unknown>>; summary?: MemorySummary; total: number; quota: Record<string, number> };
  files: { files: Array<Record<string, unknown>>; total: number; max_file_size_bytes: number };
  consents: { consents: Array<Record<string, unknown>>; total: number };
  groups: { groups: unknown[] };
  /** The records as stored, member lists included: the route answers them through organismsSeenBy. */
  organisms: { organisms: OrganismRecord[] };
}

/** What the account keeps, when its quota counts its agents and apps together, else null (quota-record/account-scope.ts accountUsage). Passed in, because the quota folder reads this one. */
export type AccountUsageReader = (deps: { storage: Storage; config: AimeatConfig }, ownerGhii: string) => Promise<{ used_keys: number; used_bytes: number } | null>;

export class MemoryTabService {
  private readonly memoryDb: MemoryDbService;
  constructor(private readonly config: AimeatConfig, private readonly storage: Storage, private readonly accountUsage: AccountUsageReader) {
    // Assemble the memory service the same way createMemoryDbService does — inline to avoid a circular
    // import through services/db/index.js (which re-exports this file).
    this.memoryDb = new MemoryDbService(new MemoryRepository(new LegacyMemoryAdapter(storage)), {
      nodeId: config.nodeId,
      resolveOwnerIdentities: (owner: string) => resolveOwnerIdentities(storage, config.nodeId, owner),
    });
  }

  /**
   * The Memory tab mount for one owner in a single read scope. The memory section is metadata-only
   * (owner-scope: GHII + agents + eco apps, via MemoryDbService — the same set the standalone endpoint
   * returns), so a large keyspace never loads a single value.
   */
  overview(reader: ContentReader, ownerName: string, ownerGhii: string, opts: { summary?: boolean; todayFrom?: string; filesLimit?: number; filesExcludePrefix?: string } = {}): Promise<MemoryTabOverview> {
    return runInReadScope(async () => {
      // The scope's copy, which listOwnerScopeMeta's identity set reads too.
      const agents = await loadOwnerAgents(this.storage, ownerName);
      const gaiis = [ownerGhii, ...agents.map(a => a.gaii)];

      const [allMeta, filesByOwner, consents, ownedGroups, memberGroups, organisms] = await Promise.all([
        this.memoryDb.listOwnerScopeMeta(ownerName, {}),
        this.storage.listStorageFilesForOwners(gaiis),
        listAccountConsents(this.storage, ownerGhii),
        this.storage.listSharingGroups(ownerGhii),
        this.storage.listSharingGroupsByMember(ownerGhii),
        this.storage.listOrganisms({ member: ownerName }),
      ]);
      // The same classification reader GET /v1/memory?include=meta and GET /v1/memory/files pass
      // (TARGET-082 review): a key or file this reader may not see is neither listed nor counted.
      const metaRows = await reader.show(allMeta, r => memoryTarget(r.ownerGaii, r.key));

      // memory (mirrors GET /v1/memory?include=meta): metadata rows + quota, no values.
      const limits = await limitsFor({ storage: this.storage, config: this.config }, ownerGhii);
      let totalBytes = 0;
      for (const r of metaRows) totalBytes += r.byteSize;
      // With `summary` the page asked for its cover instead of every row (memory-tab-summary.ts):
      // `items` is empty and `summary` carries what the cover shows; total and quota are the same.
      const memory = {
        items: opts.summary ? [] : metaRows.map(metaRowView),
        ...(opts.summary ? { summary: summarizeMemory(metaRows, opts.todayFrom) } : {}),
        total: metaRows.length,
        quota: {
          max_keys: limits.memoryMaxKeysPerAgent, used_keys: metaRows.length,
          max_bytes: limits.memoryQuotaMb * 1024 * 1024, used_bytes: totalBytes,
          ...(await this.accountUsage({ storage: this.storage, config: this.config }, ownerGhii)),
        },
      };

      // files (mirrors GET /v1/memory/files owner session: GHII files first, then each agent).
      const fileRows: Array<Record<string, unknown>> = [];
      for (const g of gaiis) {
        for (const f of await reader.show(filesByOwner[g] ?? [], x => fileTarget(x.ownerGaii, x.key, x.workspaceRef))) {
          fileRows.push({
            key: f.key, owner_gaii: f.ownerGaii, size: f.size, mime_type: f.mimeType,
            visibility: f.visibility, tags: f.tags || [], created_at: f.createdAt,
            // Where the bytes are, as GET /v1/memory/files says it: `database`, `node:<name>`, `own:<name>`.
            store: choiceIdOf(parseBlobRef(f.blobRef)?.storeId),
          });
        }
      }

      // consent (mirrors GET /v1/consent).
      const consentRows = consents.map(c => ({
        id: c.id, data_pattern: c.dataPattern, recipient: c.recipient, purpose: c.purpose,
        scope: c.scope, expires: c.expires, status: c.status, granted_at: c.grantedAt,
        revoked_at: c.revokedAt, metadata: c.metadata, holder: c.ownerGaii,
      }));

      // groups (mirrors GET /v1/groups owner branch: owned + member-of, deduped by id).
      const seen = new Set<string>();
      const groupList = [...ownedGroups, ...memberGroups].filter(g => {
        const id = (g as { id?: string }).id ?? '';
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      });

      return {
        // Without the webhook signing secret (services/agent/record-view.ts).
        agents: agents.map(agentRecordView),
        memory,
        // The tab states the upload limit from this number. Hardcoding it in the form is how it
        // came to say "Max 10MB per file" on a node configured for 50.
        // filesExcludePrefix and filesLimit (additive) hand the page its first files and the count of
        // all of them; GET /v1/memory/files pages the rest.
        files: (() => {
          const kept = opts.filesExcludePrefix ? fileRows.filter(f => !String(f.key).startsWith(opts.filesExcludePrefix!)) : fileRows;
          return { files: opts.filesLimit !== undefined ? kept.slice(0, opts.filesLimit) : kept, total: kept.length, max_file_size_bytes: this.config.storageMaxFileSizeMb * 1024 * 1024 };
        })(),
        consents: { consents: consentRows, total: consentRows.length },
        groups: { groups: groupList },
        organisms: { organisms },
      };
    });
  }
}

/** Assemble the Memory tab composite over the given storage. */
export function createMemoryTabService(config: AimeatConfig, storage: Storage, accountUsage: AccountUsageReader): MemoryTabService {
  return new MemoryTabService(config, storage, accountUsage);
}
