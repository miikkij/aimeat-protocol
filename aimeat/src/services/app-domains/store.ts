/**
 * @file src/services/app-domains/store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reading and writing an app's own domains. Every change goes through updateDomain, which
 *   reads the row, applies the change to its record and writes it back on the version it read (the
 *   table's compare-and-set), so two changes at once never lose one. The row's state column is
 *   written from the record (contract.ts stateOf) on every write.
 *
 *   WHOSE. The row's columns say whose address it is and on which app, and a record is read with the
 *   owner and file name they name: an app transfer moves the columns (storage moveAppDomains), and the
 *   record's own copy still names the former owner.
 *
 *   REMOVED only through removeRow: the row goes on the version that was read, after the two marks that
 *   outlive it are written. An operator's suspension is kept by name (suspensions.ts), and a name whose
 *   certificate the server's task got goes to the RETIRED list, one memory record under the node's
 *   system owner that holds names only: the task deletes the certificate and reports it (cert-task.ts). A
 *   name the task never got a certificate for is never on that list, because the server may hold a
 *   certificate of that name for another site.
 * @structure DomainCtx · rowOf · recordOf · readDomain · listDomainsOfApp · listDomainsOfOwner ·
 *   listAllRows · listAllDomains · insertDomain · updateDomain · removeRow · retire · retireIssued · readRetired ·
 *   forgetRetired
 * @usage const next = await updateDomain(ctx, 'calendar.example.com', r => ({ ...r, primary: true }));
 * @version-history
 *   2026-12-25 — insertDomain stores the row only while the account it is for stands, 410 ACCOUNT_GONE
 *     (services/account/late-write.ts; security review portion 60).
 *   v1.1.1 — 2026-12-22 — insertDomain writes what outlives the row it replaces only when it replaced it
 *     (change-prover, portion 30).
 *   v1.1.0 — 2026-12-22 — The record's owner and file name come from the row; removeRow is the one removal;
 *     only a name with a certificate of the task's is retired, and the list has no cap; every page of the
 *     table is read; the limits are counted with the insert (security review portion 30, F-a7bee05be2,
 *     F-bf85bf7c4b, F-b9b1be5f52, F-07530c3f46, F-14ae24c5f0, F-2067368c8b).
 *   v1.0.0 — 2026-12-01 — Initial.
 */
import { randomInt } from 'node:crypto';
import type { Storage, AppDomainRow, AppDomainInsertOutcome } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { localAccountName } from '../../utils/gaii.js';
import type { AccountsNow } from '../account/late-write.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { keepSuspension, dropSuspension } from './internal/suspensions.js';
import { parseRecord, stateOf, appIdOf, hasCertificate, suspendedByOperator, type AppDomainRecord } from './internal/contract.js';

export interface DomainCtx { storage: Storage; config: AimeatConfig }

/**
 * The table row of a record. A new row starts at a random version, so a row that was removed and added
 * again is never on the version somebody read before (a removal on a version would take the new one).
 */
export function rowOf(ctx: DomainCtx, r: AppDomainRecord, base?: AppDomainRow): AppDomainRow {
  const now = new Date().toISOString();
  return {
    domain: r.domain, ownerGhii: `${r.owner}@${ctx.config.nodeId}`, appId: appIdOf(r.owner, r.filename),
    state: stateOf(r, now), record: r as unknown as Record<string, unknown>,
    createdAt: base?.createdAt ?? r.addedAt, updatedAt: now, version: base?.version ?? randomInt(1, 1_000_000_000),
  };
}

/** The record of a row, its owner and file name taken from the row's columns; null when it is not one. */
export function recordOf(row: AppDomainRow): AppDomainRecord | null {
  const r = parseRecord(row.record);
  if (!r) return null;
  const slash = row.appId.indexOf('/');
  return { ...r, domain: row.domain, owner: localAccountName(row.ownerGhii), filename: slash > 0 ? row.appId.slice(slash + 1) : r.filename };
}

const records = (rows: AppDomainRow[]) => rows.map(recordOf).filter((r): r is AppDomainRecord => r !== null);

export async function readDomain(ctx: DomainCtx, domain: string): Promise<AppDomainRecord | null> {
  const row = await ctx.storage.getAppDomain(domain);
  return row ? recordOf(row) : null;
}

export async function listDomainsOfApp(ctx: DomainCtx, owner: string, filename: string): Promise<AppDomainRecord[]> {
  return records(await ctx.storage.listAppDomainsOfApp(appIdOf(owner, filename)));
}

export async function listDomainsOfOwner(ctx: DomainCtx, owner: string): Promise<AppDomainRecord[]> {
  return records(await ctx.storage.listAppDomainsOfOwner(`${owner}@${ctx.config.nodeId}`));
}

const PAGE = 1000;

/** Every row of the table, by name, read a page at a time. */
export async function listAllRows(ctx: DomainCtx): Promise<AppDomainRow[]> {
  const out: AppDomainRow[] = [];
  for (let after: string | undefined; ;) {
    const page = await ctx.storage.listAppDomains({ limit: PAGE, ...(after ? { after } : {}) });
    out.push(...page);
    if (page.length < PAGE) return out;
    after = page[page.length - 1].domain;
  }
}

/** Every address on the node, by name. */
export async function listAllDomains(ctx: DomainCtx): Promise<AppDomainRecord[]> {
  return records(await listAllRows(ctx));
}

/**
 * Insert a new address under the node's limits per app and per owner, counted with the insert. With
 * `replaces`, it takes the place of the name's present row in the same transaction, on the version
 * named (claim.ts decides when). What outlives that row is written in the same transaction and only
 * when the insert took its place: on a refusal the row was read before somebody changed it, and a mark
 * from it could bring back a suspension an operator had just lifted.
 *
 * `accounts` is the account of the new address, read before the name was proven over DNS.
 */
export async function insertDomain(ctx: DomainCtx, r: AppDomainRecord, accounts: AccountsNow, replaces?: AppDomainRow): Promise<AppDomainInsertOutcome> {
  const limits = { perApp: ctx.config.appDomainsMaxPerApp, perOwner: ctx.config.appDomainsMaxPerOwner };
  const former = replaces ? recordOf(replaces) : null;
  if (!replaces || !former) return accounts.write(() => ctx.storage.insertAppDomainCapped(rowOf(ctx, r), limits));
  return accounts.write(async () => {
    const outcome = await ctx.storage.insertAppDomainCapped(rowOf(ctx, r), { ...limits, replaces: replaces.version });
    if (outcome === 'created') await outlive(ctx, former);
    return outcome;
  });
}

/**
 * Change one address. `mutate` gets the current record and returns the next one, or UNCHANGED.
 * Retried on a version conflict with the record read again. Null when the address does not exist.
 */
export async function updateDomain(
  ctx: DomainCtx, domain: string,
  mutate: (cur: AppDomainRecord) => AppDomainRecord | typeof UNCHANGED,
): Promise<AppDomainRecord | null> {
  for (let attempt = 0; attempt < 10; attempt++) {
    const row = await ctx.storage.getAppDomain(domain);
    const cur = row ? recordOf(row) : null;
    if (!row || !cur) return null;
    const next = mutate(cur);
    if (next === UNCHANGED) return cur;
    if (await ctx.storage.updateAppDomain(rowOf(ctx, next, row), row.version)) return next;
  }
  throw new Error(`app-domains: ${domain} changed under ten writes in a row`);
}

/** Write what outlives a row that is about to go. True when an operator's suspension was kept. */
async function outlive(ctx: DomainCtx, r: AppDomainRecord): Promise<boolean> {
  await retire(ctx, [r]);
  if (!r.suspended || !suspendedByOperator(r)) return false;
  await keepSuspension(ctx, r.domain, r.suspended);
  return true;
}

/**
 * Remove one address, on the version read: the one removal every path uses. `still` is asked of the
 * current record, again after a conflict, so a caller that decided on an earlier read removes nothing
 * that changed since. The marks are written before the row goes, so a stop between the two never loses
 * an operator's suspension. Answers the record removed, or null when nothing was.
 */
export async function removeRow(ctx: DomainCtx, domain: string, still: (cur: AppDomainRecord) => boolean = () => true): Promise<AppDomainRecord | null> {
  let kept = false;
  for (let attempt = 0; attempt < 10; attempt++) {
    const row = await ctx.storage.getAppDomain(domain);
    const cur = row ? recordOf(row) : null;
    if (!row || !cur) return null;
    // Resumed by an operator while this removal was under way: the mark written for it goes again.
    if (kept && !suspendedByOperator(cur)) { await dropSuspension(ctx, domain); kept = false; }
    if (!still(cur)) return null;
    kept = await outlive(ctx, cur) || kept;
    if (await ctx.storage.deleteAppDomain(domain, row.version)) return cur;
  }
  throw new Error(`app-domains: ${domain} changed under ten removals in a row`);
}

// ── Retired addresses: certificates the server task removes ────────────────────────────────────

const RETIRED_KEY = 'app-domains.retired';
const systemOwner = (nodeId: string) => `system@${nodeId}`;

/** `issued` says the task had got a certificate for the name; an entry without it is from before 2026-12-22 and proves nothing. */
interface RetiredRecord { spec: 'aimeat.app-domains-retired/v1'; domains: Array<{ domain: string; at: string; issued?: true }> }

const parseRetired = (v: unknown): RetiredRecord => {
  const r = v as RetiredRecord | null | undefined;
  return { spec: 'aimeat.app-domains-retired/v1', domains: r && r.spec === 'aimeat.app-domains-retired/v1' && Array.isArray(r.domains) ? r.domains.filter(d => d?.issued === true) : [] };
};

/** Name addresses whose certificate the server task removes: only those the task got a certificate for. */
export async function retire(ctx: DomainCtx, list: AppDomainRecord[]): Promise<void> {
  await retireIssued(ctx, list.filter(hasCertificate).map(r => r.domain));
}

/**
 * Names the task got a certificate for, whose address is gone: removed addresses (retire), and one that
 * went while certbot ran, which the task's own report names. The list holds every one until the
 * task reports it removed, however many they are.
 */
export async function retireIssued(ctx: DomainCtx, domains: string[]): Promise<void> {
  if (domains.length === 0) return;
  const at = new Date().toISOString();
  await updateRecord<RetiredRecord>(ctx.storage, systemOwner(ctx.config.nodeId), RETIRED_KEY, parseRetired, cur => {
    const known = new Set(cur.domains.map(d => d.domain));
    const add = domains.filter(d => !known.has(d)).map(domain => ({ domain, at, issued: true as const }));
    return add.length ? { ...cur, domains: [...cur.domains, ...add] } : UNCHANGED;
  }, { tag: 'app-domains' });
}

export async function readRetired(ctx: DomainCtx): Promise<string[]> {
  const rec = await ctx.storage.getMemory(systemOwner(ctx.config.nodeId), RETIRED_KEY);
  return parseRetired(rec?.value).domains.map(d => d.domain);
}

/** The task removed these certificates, or got a new one for the name: take them off the list. */
export async function forgetRetired(ctx: DomainCtx, domains: string[]): Promise<void> {
  if (domains.length === 0) return;
  const drop = new Set(domains);
  await updateRecord<RetiredRecord>(ctx.storage, systemOwner(ctx.config.nodeId), RETIRED_KEY, parseRetired, cur => {
    const keep = cur.domains.filter(d => !drop.has(d.domain));
    return keep.length === cur.domains.length ? UNCHANGED : { ...cur, domains: keep };
  }, { tag: 'app-domains' });
}

export { UNCHANGED };
