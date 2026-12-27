/**
 * @file src/services/quota-record/account-scope.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whose records and files one quota counts: one principal's, or the whole account's.
 *
 *   A quota is asked of each principal by itself (a person, each of their agents, each connected app), so
 *   an account with ten agents has eleven quotas. With quota.per_account (AIMEAT_QUOTA_PER_ACCOUNT) the
 *   person and all their agents and apps are counted together against ONE quota, the person's. This file
 *   answers which principals those are and what they hold; services/quota/quota.ts, services/quota/room.ts and
 *   services/memory/ceilings.ts ask it, so the check, the lock and the usage figures count the same.
 *
 *   WITHOUT THE SETTING every function here answers for the principal alone, with the storage reads that
 *   were made before it existed.
 *
 *   WHO KEEPS A RULE OF ITS OWN, setting or not: an extension's namespace (`ext:`), an app's own space,
 *   the node's service records (`svc:`), a party of a contract, and an identity of another node.
 *
 *   AN APP THE PERSON REMOVED is still counted. What it stored stays under its identity as the person's
 *   data (services/ecosystem/owner-apps.ts), so without it an account would connect an app, fill it and
 *   remove it, again and again. A deleted agent takes its records and files with it.
 *
 *   The principals and the totals are read from storage at every check, never from a read scope, because
 *   the last question of a write is asked under the account's lock.
 * @structure accountOf · countsTogether · quotaKeyOf · quotaPrincipals · memoryTotalsOf · binnedBytesOf ·
 *   skillVersionBytesOf · filesOf · countedFileBytes · fileBytesOf · accountUsage · accountWords · keysTogetherWords
 * @usage
 *   const { keys, bytes } = await memoryTotalsOf({ storage, config }, gaii);
 *   await storage.lockAppSpaceWrites(`quota:memory:${quotaKeyOf(config, gaii)}`);
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial: quota.per_account (consumer accounts phase 5). accountOf moved here from
 *     services/quota/over-quota.ts.
 */
import type { AimeatConfig } from '../../config.js';
import type { MemoryTotals } from '../../storage/repositories/memory.repository.js';
import type { Storage, StorageFileRecord } from '../../storage/interface.js';
import { localAccountOf } from '../../utils/gaii.js';
import { loadOwnerAgents } from '../owner-scope/owner-identity.js';
import { isPartyRef } from '../parties/contract.js';

type Deps = { storage: Storage; config: AimeatConfig };
type ScopeConfig = Pick<AimeatConfig, 'nodeId' | 'quotaPerAccount'>;

/**
 * The name of the account of this node behind a principal, or null for a service, an extension, an app
 * space, a party, or an identity of another node.
 */
export function accountOf(principal: string, nodeId: string): string | null {
  if (!principal.endsWith(`@${nodeId}`) || /^(svc|ext|app):/.test(principal) || isPartyRef(principal)) return null;
  return localAccountOf(principal) || null;
}

/** The account whose quota counts this principal, or null when the principal has a quota of its own. */
function countedAccount(config: ScopeConfig, principal: string): string | null {
  return config.quotaPerAccount === true ? accountOf(principal, config.nodeId) : null;
}

/** Whether this principal is counted together with the rest of its account. */
export const countsTogether = (config: ScopeConfig, principal: string): boolean => countedAccount(config, principal) !== null;

/** What the quota of this principal is kept under, for a lock or a process-local count: the person's GHII when the account is counted together, else the principal. */
export function quotaKeyOf(config: ScopeConfig, principal: string): string {
  const account = countedAccount(config, principal);
  return account === null ? principal : `${account}@${config.nodeId}`;
}

/** How long the list of removed apps is used before it is read again. */
const REMOVED_APPS_MS = 10 * 60_000;

/** The apps with stored data and no app record, by account. */
interface EarlierApps { readAt: number; byAccount: Map<string, Set<string>>; reading: Promise<void> | null }
// process-local: a copy of what storage answers. An app this process saw connected is remembered too, so one
// removed after its write stays counted here at once; another process counts it from its next read on.
const earlierApps = new WeakMap<Storage, EarlierApps>();

async function readEarlierApps(storage: Storage, nodeId: string, known: EarlierApps): Promise<void> {
  // One read for the whole node: the lookup scans tables, so it is not made for each account or each write.
  for (const geai of await storage.listRemovedAppIdentities(nodeId)) remember(known, accountOf(geai, nodeId), geai);
  known.readAt = performance.now();
}

function remember(known: EarlierApps, account: string | null, geai: string): void {
  if (account === null) return;
  const apps = known.byAccount.get(account);
  if (apps) apps.add(geai); else known.byAccount.set(account, new Set([geai]));
}

/** The app identities of one account: the connected ones, and the removed ones that can still hold something. */
async function appsOf({ storage, config }: Deps, account: string): Promise<string[]> {
  let known = earlierApps.get(storage);
  if (!known) earlierApps.set(storage, known = { readAt: -Infinity, byAccount: new Map(), reading: null });
  if (performance.now() - known.readAt > REMOVED_APPS_MS) {
    const state = known;
    state.reading ??= readEarlierApps(storage, config.nodeId, state).finally(() => { state.reading = null; });
    await state.reading;
  }
  for (const app of await storage.getEcosystemAppsByOwner(account)) remember(known, account, app.geai);
  return [...known.byAccount.get(account) ?? []];
}

/** Every principal the quota of `principal` counts: itself, or the person, then their agents, then their apps. */
export async function quotaPrincipals(deps: Deps, principal: string): Promise<string[]> {
  const account = countedAccount(deps.config, principal);
  if (account === null) return [principal];
  const agents = await loadOwnerAgents(deps.storage, account);
  return [...new Set([`${account}@${deps.config.nodeId}`, ...agents.map(a => a.gaii), ...await appsOf(deps, account), principal])];
}

/** One number summed over the principals. One after the other, because an open transaction has one connection. */
async function sumOver(deps: Deps, principal: string, read: (p: string) => Promise<number>): Promise<number> {
  let sum = 0;
  for (const p of await quotaPrincipals(deps, principal)) sum += await read(p);
  return sum;
}

/** The kept totals (storage/memory-totals.ts) the quota of this principal counts. `except` leaves one principal out. */
export async function memoryTotalsOf(deps: Deps, principal: string, except?: string): Promise<MemoryTotals> {
  const sum: MemoryTotals = { keys: 0, bytes: 0 };
  for (const p of await quotaPrincipals(deps, principal)) {
    if (p === except) continue;
    const t = await deps.storage.getMemoryTotals(p);
    sum.keys += t.keys;
    sum.bytes += t.bytes;
  }
  return sum;
}

/** How many of those bytes lie in the bin. */
export const binnedBytesOf = (deps: Deps, principal: string): Promise<number> =>
  sumOver(deps, principal, p => deps.storage.binnedMemoryBytes(p));

/** The bytes of the kept skill versions, which the kept totals leave out. */
export const skillVersionBytesOf = (deps: Deps, principal: string): Promise<number> =>
  sumOver(deps, principal, p => deps.storage.skillVersionBytes(p));

/** The files the quota of this principal counts, each with its owner. */
export async function filesOf(deps: Deps, principal: string): Promise<StorageFileRecord[]> {
  if (!countsTogether(deps.config, principal)) return deps.storage.listStorageFiles(principal);
  return Object.values(await deps.storage.listStorageFilesForOwners(await quotaPrincipals(deps, principal))).flat();
}

/** What one stored file uses of a storage quota: its size, or nothing for no file and for one kept in the
 *  storage its owner connected (an `owner:` reference), which is kept at their expense. */
export function countedFileBytes(file: Pick<StorageFileRecord, 'size' | 'blobRef'> | null | undefined): number {
  return !file || file.blobRef?.startsWith('owner:') ? 0 : file.size;
}

export async function fileBytesOf(deps: Deps, principal: string): Promise<number> {
  return (await filesOf(deps, principal)).reduce((sum, f) => sum + countedFileBytes(f), 0);
}

/**
 * The memory figures of an account counted together, as the quota check counts them: what lies in the bin
 * takes no room. Null when the principal has a quota of its own, and the caller shows what it always did.
 */
export async function accountUsage(deps: Deps, principal: string): Promise<{ used_keys: number; used_bytes: number } | null> {
  if (!countsTogether(deps.config, principal)) return null;
  const { keys, bytes } = await memoryTotalsOf(deps, principal);
  return { used_keys: keys, used_bytes: bytes - await binnedBytesOf(deps, principal) };
}

/** Where a person sees what takes the room of their account. */
const WHERE = 'The Memory page (/v1/profile#memory) shows what takes the room.';

/** What a refusal for a full quota adds when the account is counted together, with the space before it; else nothing. */
export const accountWords = (config: ScopeConfig, principal: string): string => (countsTogether(config, principal)
  ? ` This is one quota for the whole account: what the person, their agents and their apps store is counted together. ${WHERE}` : '');

/** The same for the key limit. */
export const keysTogetherWords = (config: ScopeConfig, principal: string): string => (countsTogether(config, principal)
  ? ` The limit is one for the whole account: the keys of the person, their agents and their apps are counted together. ${WHERE}` : '');
