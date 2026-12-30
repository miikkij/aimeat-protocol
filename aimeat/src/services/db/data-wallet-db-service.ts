/**
 * @file src/services/db/data-wallet-db-service.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Purpose-built Application DB Service for the profile **Data Wallet** tab — the ONE call
 *   behind GET /v1/data-wallet. The tab mounted three requests: GET /v1/consent (consents), GET
 *   /v1/consent/audit (audit log + not-yet-flushed buffer), and GET /v1/permissions/summary (which
 *   independently re-read the active consents + counted memory keys + storage files). This composes all
 *   three in one read scope, reading the consent list ONCE (the summary derives the active subset from it
 *   in memory) and counting memory via metadata only (no values loaded). Single-master: the Data Wallet
 *   mount only. The individual endpoints stay for interactive re-fetch (grant/revoke, audit day-range).
 *
 *   The audit comes back GROUPED (who × what × outcome → count, first, last, keys) with only the newest
 *   rows verbatim, and the response carries the NAMES of every organism and workspace the consents and
 *   the audit keys point at, so the page says "Pelistudio · Kehitys" instead of a pattern. Both were the
 *   two server additions the Tietolompakko design canvas asked for: aimeat.io served 2 856 audit rows on
 *   a 30-day mount and 1.4 MB on 90 days, and the page had no name for any of its 13 organisms.
 *
 * @structure DataWalletService.overview(ownerGaii, auditDays?, entryLimit?, opts?) → { consents, audit, permSummary, names }
 * @usage const ov = await createDataWalletService(storage).overview(resolve(req), 30);
 * @version-history
 *   2026-12-30 — The registry is read through registryEntriesOf (security review portion 98, V3-4).
 *   2026-12-27 — An agent gets no name of an organism that does not admit it (organismsAdmitting), whoever its
 *     owner is there (security review portion 72/73, 73-2).
 *   2026-12-26 — The names follow the rules of the organism's own endpoints: an organism's name where GET
 *     /v1/organisms/:id shows it to the caller, its workspaces' names to an active member and to an agent on
 *     its agent list. A consent may name any organism id (security review portion 73, F-296ccce43f).
 *   2026-12-26 — permSummary leaves out the permissions for extensions (isExtensionPermission).
 *   2026-11-27 — permSummary's memory keys and files are counted over the account (the GHII and every
 *     agent of it), the set the Memory page counts, where only the GHII's were; the same in GET
 *     /v1/permissions/summary.
 *   2026-11-19 — Additive: each consent carries `holder`, the identity it is filed under, so the page
 *     names the agent that gave a consent.
 *   2026-11-19 — The consents and the trail are the account's, its agents' included, read through
 *     listAccountConsents and consentAuditOf for `opts.consentHolder`: the page neither showed nor let
 *     the person revoke a consent their agent gave, and the active count was short (feature audit 1.4).
 *   2026-11-15 — Comment only: the example organism name is an invented one.
 *   2026-11-09 — Additive: `group_limit` sends only the biggest groups (the page sends 0 and reads the
 *     day buckets instead, 1.23 MB of 1.27 MB at a heavy account's size), `today_from` and
 *     `yesterday_from` add the buckets, and the refusal totals the page summed come from here.
 *   2026-11-09 — The key and file totals are counted (countMemory with excludeExpired,
 *     sumStorageBytesForOwners) instead of listed and measured; the same numbers.
 *   2026-11-09 — The organism names come from one query (storage.organismNames), not one whole record
 *     per organism.
 *   2026-11-04 — No per-organism scan for a storage without getMemoryByKeysAnyOwner: it is required on
 *     Storage (codebase analysis 2026-11-03, item D-e).
 *   v1.1.0 — 2026-09-04 — Audit grouped (consent-audit-groups.ts), newest rows only (entry_limit),
 *     organism + workspace names, the consent quota in the summary.
 *   v1.0.0 — 2026-07-16 — Phase 4: fold the Data Wallet tab's 3 reads into one composite (memory = meta-only).
 */
import { countConsentRecipients } from '../../storage/consent-recipient.js';
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import { runInReadScope } from '../../storage/read-scope/read-scope.js';
import { groupConsentAudit, bucketConsentAudit, organismIdsIn, type AuditGroup, type AuditBucket } from '../consent/audit-groups.js';
import { CONSENT_QUOTA, accountConsentHolders, isExtensionPermission, listAccountConsents } from '../consent/write.js';
import { consentAuditOf } from '../consent/consent-read.js';
import { organismsAdmitting } from '../place/agent-access.js';
import { registryEntriesOf } from '../place/meta-read.js';
import { localAccountOf } from '../../utils/gaii.js';

export interface DataWalletOverview {
  consents: { consents: Array<Record<string, unknown>>; total: number };
  audit: {
    entries: Array<Record<string, unknown>>;
    total: number;
    period_days: number;
    entry_limit: number;
    /** Every group, biggest first; only the first `group_limit` when the caller asked for a limit. */
    groups: AuditGroup[];
    group_total: number;
    /** Refused rows in the window, the groups they fall in, and those that were a workspace manifest. */
    denied_total: number;
    denied_groups: number;
    manifest_denied: number;
    /** Today, yesterday and earlier, when the caller gave its own day boundaries. */
    buckets?: AuditBucket[];
  };
  permSummary: {
    total_memory_keys: number;
    total_storage_files: number;
    active_consents: number;
    consent_quota: number;
    rules_by_recipient_type: Record<string, number>;
    data_patterns: unknown[];
  };
  names: {
    organisms: Record<string, string>;
    workspaces: Record<string, Record<string, string>>;
  };
}

/** What the page asks beyond the window: how many groups to send, and the reader's own midnights. */
export interface OverviewOptions {
  /**
   * Whose consents and trail the page shows (consentHolderOf: the account for the person in person,
   * the agent itself for an agent without consent:read-as-owner). Absent: `ownerGaii`.
   */
  consentHolder?: string;
  groupLimit?: number;
  todayFrom?: string;
  yesterdayFrom?: string;
}

const DEFAULT_ENTRY_LIMIT = 20;
const wsRegistryKey = (orgId: string) => `organism.${orgId}.meta.workspaces`;

export class DataWalletService {
  constructor(private readonly storage: Storage) {}

  /**
   * The Data Wallet mount for one owner in a single read scope. The consents and the permission summary
   * mirror the folded endpoints' `.data`; the audit merges the pending (not-yet-flushed) buffer ahead of
   * persisted rows, same as GET /v1/consent/audit, then groups every row and returns only the newest
   * `entryLimit` verbatim (the rows of one group are read on demand through GET /v1/consent/audit with
   * `key_prefix`). The names cover every organism the consents or the audit keys point at.
   */
  overview(ownerGaii: string, auditDays = 30, entryLimit = DEFAULT_ENTRY_LIMIT, opts: OverviewOptions = {}): Promise<DataWalletOverview> {
    return runInReadScope(async () => {
      // The two totals are counted, not listed: listing 17 782 keys and 1 275 files to take their
      // length cost about 75 ms on PostgreSQL at a heavy account's size (2026-11-09). The same rows:
      // live keys that are not archived or in the bin, and every stored file.
      // The consents and the trail are the account's, the ones its agents gave included, as GET
      // /v1/consent lists them: `consentHolder` is the route's consentHolderOf(caller), and its
      // holders (the account and every agent) are read once for both, in one query each.
      const holder = opts.consentHolder ?? ownerGaii;
      const holders = await accountConsentHolders(this.storage, holder);
      // The keys and files are the account's too: the person's own and those their agents keep in
      // their name, the set the Memory page counts (services/db/memory-tab-db-service.ts). Counted over
      // the GHII alone, the two pages gave two numbers for the same data (131 against 140).
      const keepers = holders.includes(ownerGaii) ? holders : [ownerGaii];
      const [consents, auditEntries, memoryKeys, fileTotals] = await Promise.all([
        listAccountConsents(this.storage, holder, {}, holders),
        consentAuditOf(this.storage, holders, { days: auditDays }),
        this.storage.countMemory(keepers, { excludeExpired: true }),
        this.storage.sumStorageBytesForOwners(keepers),
      ]);

      // Permission summary — derived from the active subset of the SAME consent list (no re-read).
      // Without the permissions for extensions, which have a part of the page of their own and do not
      // count against the quota (services/extension/person-permission.ts).
      const active = consents.filter(c => c.status === 'active' && !isExtensionPermission(c));
      const byType = countConsentRecipients(active);

      const groups = groupConsentAudit(auditEntries);
      const deniedGroups = groups.filter(g => !g.allowed);

      const names = await this.namesFor(organismIdsIn(
        consents.flatMap(c => [c.dataPattern, c.recipient]),
        auditEntries.map(e => e.memoryKey),
      ), ownerGaii);

      return {
        consents: {
          consents: consents.map(c => ({
            id: c.id, data_pattern: c.dataPattern, recipient: c.recipient, purpose: c.purpose,
            scope: c.scope, expires: c.expires, status: c.status, granted_at: c.grantedAt,
            revoked_at: c.revokedAt, metadata: c.metadata,
            // Who the consent is filed under: the account, or the agent of theirs that gave it.
            holder: c.ownerGaii,
          })),
          total: consents.length,
        },
        audit: {
          entries: auditEntries.slice(0, Math.max(0, entryLimit)).map(e => ({
            id: e.id, consent_id: e.consentId, accessor_gaii: e.accessorGaii, memory_key: e.memoryKey,
            action: e.action, timestamp: e.timestamp, allowed: e.allowed,
          })),
          total: auditEntries.length,
          period_days: auditDays,
          entry_limit: Math.max(0, entryLimit),
          groups: opts.groupLimit === undefined ? groups : groups.slice(0, opts.groupLimit),
          group_total: groups.length,
          denied_total: deniedGroups.reduce((s, g) => s + g.count, 0),
          denied_groups: deniedGroups.length,
          manifest_denied: deniedGroups.filter(g => g.target.rest === 'meta.manifest').reduce((s, g) => s + g.count, 0),
          ...(opts.todayFrom && opts.yesterdayFrom ? { buckets: bucketConsentAudit(auditEntries, opts.todayFrom, opts.yesterdayFrom) } : {}),
        },
        permSummary: {
          total_memory_keys: memoryKeys,
          total_storage_files: fileTotals.count,
          active_consents: active.length,
          consent_quota: CONSENT_QUOTA,
          rules_by_recipient_type: byType,
          data_patterns: [...new Set(active.map(c => c.dataPattern))],
        },
        names,
      };
    });
  }

  /**
   * The organism names (from the organism records) and the workspace names (from each organism's
   * workspace registry record, whoever owns it) for the given organism ids, as far as `principal` may
   * read them: an id in a consent or in the trail is no proof of membership. A private organism has a
   * name for its active members (GET /v1/organisms/:id), a workspace for the active members (GET
   * /v1/organisms/:id/workspaces), and an agent on the organism's agent list has both. An organism
   * that does not admit the calling agent (organismsAdmitting) gives it no name, though its owner is a
   * member; the owner in person has the names. An organism that is hidden or no longer exists, or one
   * without a registry, is absent; the page falls back to the id.
   */
  private async namesFor(asked: string[], principal: string): Promise<DataWalletOverview['names']> {
    const organisms: Record<string, string> = {};
    const workspaces: Record<string, Record<string, string>> = {};
    if (asked.length === 0) return { organisms, workspaces };
    // Only an agent can be barred, so a person's page needs no read of the whole organisms.
    const orgIds = principal.includes('#')
      ? organismsAdmitting(await this.storage.getOrganismsByIds(asked), principal).map(o => o.id)
      : asked;
    if (orgIds.length === 0) return { organisms, workspaces };
    const account = localAccountOf(principal);
    // The names and the memberships in one query each: each organism read whole was 51 queries at 51
    // organisms. Only an organism the account is no member of is read whole, for its visibility.
    const [names, memberships] = await Promise.all([
      this.storage.organismNames(orgIds),
      account ? this.storage.listMembershipsByGhii(account) : [],
    ]);
    const memberOf = new Set(memberships.filter(m => m.status === 'active').map(m => m.organismId));
    const inside: string[] = [];
    await Promise.all(orgIds.filter(id => names[id]).map(async (id) => {
      const other = memberOf.has(id) ? null : await this.storage.getOrganism(id);
      const reads = memberOf.has(id) || !!other?.agentGaiis?.includes(principal);
      if (reads) inside.push(id);
      if (reads || (other && other.visibility !== 'private')) organisms[id] = names[id]!;
    }));
    if (inside.length === 0) return { organisms, workspaces };
    const keyToOrg = new Map(inside.map(id => [wsRegistryKey(id), id]));
    const regs: MemoryRecord[] = await this.storage.getMemoryByKeysAnyOwner([...keyToOrg.keys()]);
    for (const rec of regs) {
      const orgId = keyToOrg.get(rec.key);
      if (!orgId) continue;
      const names = workspaces[orgId] ?? (workspaces[orgId] = {});
      for (const w of registryEntriesOf(rec.value)) if (!Object.hasOwn(names, w.id)) names[w.id] = w.name ?? w.id;
    }
    return { organisms, workspaces };
  }
}

/** Assemble the Data Wallet composite over the given storage. */
export function createDataWalletService(storage: Storage): DataWalletService {
  return new DataWalletService(storage);
}
