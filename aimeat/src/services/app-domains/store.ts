/**
 * @file src/services/app-domains/store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reading and writing an app's own domains. Every change goes through updateDomain, which
 *   reads the row, applies the change to its record and writes it back on the version it read (the
 *   table's compare-and-set), so two changes at once never lose one. The row's state column is
 *   written from the record (contract.ts stateOf) on every write.
 *
 *   RETIRED ADDRESSES. A removed address can still have a certificate on the server. Its name goes to
 *   one memory record under the node's system owner, and the certificate task removes the certificate
 *   and reports it (cert-task.ts). The record holds names only.
 * @structure DomainCtx · rowOf · readDomain · listDomainsOfApp · listAllDomains · insertDomain ·
 *   updateDomain · removeDomain · retire · readRetired · forgetRetired
 * @usage const next = await updateDomain(ctx, 'calendar.example.com', r => ({ ...r, primary: true }));
 * @version-history
 *   v1.0.0 — 2026-12-01 — Initial.
 */
import type { Storage, AppDomainRow } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { parseRecord, stateOf, appIdOf, type AppDomainRecord } from './contract.js';

export interface DomainCtx { storage: Storage; config: AimeatConfig }

/** The table row of a record. */
export function rowOf(ctx: DomainCtx, r: AppDomainRecord, base?: AppDomainRow): AppDomainRow {
  const now = new Date().toISOString();
  return {
    domain: r.domain, ownerGhii: `${r.owner}@${ctx.config.nodeId}`, appId: appIdOf(r.owner, r.filename),
    state: stateOf(r, now), record: r as unknown as Record<string, unknown>,
    createdAt: base?.createdAt ?? r.addedAt, updatedAt: now, version: base?.version ?? 1,
  };
}

export async function readDomain(ctx: DomainCtx, domain: string): Promise<AppDomainRecord | null> {
  const row = await ctx.storage.getAppDomain(domain);
  return row ? parseRecord(row.record) : null;
}

export async function listDomainsOfApp(ctx: DomainCtx, owner: string, filename: string): Promise<AppDomainRecord[]> {
  const rows = await ctx.storage.listAppDomainsOfApp(appIdOf(owner, filename));
  return rows.map(r => parseRecord(r.record)).filter((r): r is AppDomainRecord => r !== null);
}

export async function listDomainsOfOwner(ctx: DomainCtx, owner: string): Promise<AppDomainRecord[]> {
  const rows = await ctx.storage.listAppDomainsOfOwner(`${owner}@${ctx.config.nodeId}`);
  return rows.map(r => parseRecord(r.record)).filter((r): r is AppDomainRecord => r !== null);
}

/** Every address on the node, by name. */
export async function listAllDomains(ctx: DomainCtx): Promise<AppDomainRecord[]> {
  const rows = await ctx.storage.listAppDomains({ limit: 5000 });
  return rows.map(r => parseRecord(r.record)).filter((r): r is AppDomainRecord => r !== null);
}

/** Insert a new address. False when the name is taken. */
export async function insertDomain(ctx: DomainCtx, r: AppDomainRecord): Promise<boolean> {
  return ctx.storage.insertAppDomain(rowOf(ctx, r));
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
    const cur = row ? parseRecord(row.record) : null;
    if (!row || !cur) return null;
    const next = mutate(cur);
    if (next === UNCHANGED) return cur;
    if (await ctx.storage.updateAppDomain(rowOf(ctx, next, row), row.version)) return next;
  }
  throw new Error(`app-domains: ${domain} changed under ten writes in a row`);
}

// ── Retired addresses: certificates the server task removes ────────────────────────────────────

const RETIRED_KEY = 'app-domains.retired';
const systemOwner = (nodeId: string) => `system@${nodeId}`;

interface RetiredRecord { spec: 'aimeat.app-domains-retired/v1'; domains: Array<{ domain: string; at: string }> }

const parseRetired = (v: unknown): RetiredRecord => {
  const r = v as RetiredRecord | null | undefined;
  return r && r.spec === 'aimeat.app-domains-retired/v1' && Array.isArray(r.domains) ? r : { spec: 'aimeat.app-domains-retired/v1', domains: [] };
};

/** Name addresses whose certificate the server task removes. */
export async function retire(ctx: DomainCtx, domains: string[]): Promise<void> {
  if (domains.length === 0) return;
  const at = new Date().toISOString();
  await updateRecord<RetiredRecord>(ctx.storage, systemOwner(ctx.config.nodeId), RETIRED_KEY, parseRetired, cur => {
    const known = new Set(cur.domains.map(d => d.domain));
    const add = domains.filter(d => !known.has(d)).map(domain => ({ domain, at }));
    // A name added again later is a new address; the list keeps at most the newest 2000.
    return add.length ? { ...cur, domains: [...cur.domains, ...add].slice(-2000) } : UNCHANGED;
  }, { tag: 'app-domains' });
}

export async function readRetired(ctx: DomainCtx): Promise<string[]> {
  const rec = await ctx.storage.getMemory(systemOwner(ctx.config.nodeId), RETIRED_KEY);
  return parseRetired(rec?.value).domains.map(d => d.domain);
}

/** The task removed these certificates, or the name is in use again: take them off the list. */
export async function forgetRetired(ctx: DomainCtx, domains: string[]): Promise<void> {
  if (domains.length === 0) return;
  const drop = new Set(domains);
  await updateRecord<RetiredRecord>(ctx.storage, systemOwner(ctx.config.nodeId), RETIRED_KEY, parseRetired, cur => {
    const keep = cur.domains.filter(d => !drop.has(d.domain));
    return keep.length === cur.domains.length ? UNCHANGED : { ...cur, domains: keep };
  }, { tag: 'app-domains' });
}

export { UNCHANGED };
