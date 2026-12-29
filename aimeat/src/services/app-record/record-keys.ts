/**
 * @file src/services/app-record/record-keys.ts
 * @description Collision-free app record identities and verified legacy migration.
 * @version-history
 *   2026-12-29 - eraseAppRecordsOfAuthor also removes the author's records that lie in the bin (security review portion 92, part K).
 *   2026-12-26 - canonicalAppId and equalAppId moved unchanged to utils/app-name-match.ts and are re-exported here.
 *   2026-12-25 - A record another writer removes while the pages are read leaves none out (security review portion 59, F-bc9dc1a667).
 *   2026-12-22 - listAppRecordsOfAuthor: one app owner's records by the start of their keys, not a scan of the node's (security review portion 34, F-a095120cdf).
 *   2026-11-19 - eraseAppRecordsOfAuthor: an erasure deletes the author's records for good, not to the bin.
 *   2026-11-19 - legacyAppSegment: the app delete reaches a record still under the lossy segment.
 *   2026-11-04 - No guard for a storage without createMemoryIfAbsent: it is required on Storage (codebase analysis 2026-11-03, item D-e).
 *   2026-10-27 - readAuthorAppRecord and appRecordsOfAuthor: an author's records (the design spec, the roadmap) do not pass to the next holder of an erased name (secaudit2026oct26).
 *   2026-10-05 - tokenOfThisApp moved here from auth/app-own-gate.ts (which re-exports it), so the roster services ask it; aimeat_app_manage calls the service in place of the route over loopback HTTP (secaudit 2026-10, M6).
 *   v1.0.0 - 2026-09-08 - Keep owner boundaries and filename case.
 */
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import { deletedMemoryPages, listAllMemoryPages } from '../../storage/memory-pages.js';
import { madeAfter, recordIssuedAt } from '../../auth/credential-age.js';
import { canonicalAppId, equalAppId } from '../../utils/app-name-match.js';

export { canonicalAppId, equalAppId };

export const appKeySegment = (id: string): string => `v2-${Buffer.from(canonicalAppId(id)).toString('hex')}`;
const legacySegment = (id: string): string => id.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
/** The pre-v2 (lossy) segment, for a caller that must reach a record written before the v2 keys (services/app/delete-sweep.ts). */
export const legacyAppSegment = legacySegment;

/**
 * Was this token minted for the app `appId` ("owner/filename")? A role-'app' token carries the app
 * it was minted for in its `app` claim; on that app's own routes it is the app acting on itself
 * (auth/app-own-gate.ts requireScopeOrOwnApp).
 */
export function tokenOfThisApp(auth: { roles: string[]; app?: string } | undefined, appId: string): boolean {
  return !!auth && auth.roles.includes('app') && typeof auth.app === 'string' && equalAppId(auth.app, appId);
}

/** Copy only an identity-verified legacy row, then retire it in the same transaction. */
export async function readAppRecord(storage: Storage, ns: string, key: string, appId: string): Promise<MemoryRecord | null> {
  const current = await storage.getMemory(ns, key);
  if (current) return equalAppId((current.value as { appId: string })?.appId, appId) ? current : null;
  const legacyKey = key.replace(appKeySegment(appId), legacySegment(appId));
  const legacy = await storage.getMemory(ns, legacyKey);
  if (!legacy || !equalAppId((legacy.value as { appId: string })?.appId, appId)) return null;
  return storage.transaction(async () => {
    const existing = await storage.getMemory(ns, key);
    if (existing) return existing;
    const live = await storage.getMemory(ns, legacyKey);
    if (!live || !equalAppId((live.value as { appId: string })?.appId, appId)) return null;
    const migrated = await storage.createMemoryIfAbsent({ ...live, key, visibility: 'private' });
    await storage.deleteMemory(ns, legacyKey);
    return migrated ?? await storage.getMemory(ns, key);
  });
}

/**
 * readAppRecord for a record that belongs to the app's AUTHOR account (the design spec, the roadmap).
 * The app id `<name>/<filename>` is reused when an erased account's name is registered again, so a
 * record written before the account that now holds the name was created is an earlier holder's: it is
 * deleted here and answered as absent, and the new holder starts their own (secaudit2026oct26,
 * owner-erasure:app-builder-records-keyed-by-reusable-name-survive). The owner's own records are
 * always younger than the owner's account, so they read as before.
 */
export async function readAuthorAppRecord(storage: Storage, ns: string, key: string, appId: string): Promise<MemoryRecord | null> {
  const rec = await readAppRecord(storage, ns, key, appId);
  if (!rec) return rec;
  const slash = canonicalAppId(appId).indexOf('/');
  const author = slash > 0 ? canonicalAppId(appId).slice(0, slash) : '';
  const owner = author ? await storage.getOwner(author) : null;
  if (!owner || !madeAfter(owner.createdAt, recordIssuedAt(rec.createdAt))) return rec;
  await storage.deleteMemory(ns, rec.key);
  return null;
}

/** The records of a namespace whose app id names `account` as the app's author. For an erasure. */
export async function appRecordsOfAuthor(storage: Storage, ns: string, prefix: string, account: string): Promise<MemoryRecord[]> {
  const who = account.toLowerCase();
  const { items } = await listAppRecords(storage, ns, prefix);
  return items.filter(r => {
    const id = canonicalAppId(String((r.value as { appId?: unknown } | null)?.appId ?? ''));
    return id.startsWith(`${who}/`);
  });
}

/**
 * The start of every key a record about an app of `account` has: the v2 segment is the hex of
 * "<owner>/<filename>", so every app of the owner starts the same way, and the segment from before v2
 * is flattened. An app of another owner can share the flattened start, so a caller also reads the app id.
 */
const authorKeyPrefixes = (prefix: string, who: string): string[] =>
  [`${prefix}v2-${Buffer.from(`${who}/`).toString('hex')}`, `${prefix}${legacySegment(who)}-`];

/** The keys of appRecordsOfAuthor that lie in the bin: a record that was cleared, or one moved to its v2 key. */
async function binnedAppKeysOfAuthor(storage: Storage, ns: string, prefix: string, account: string): Promise<string[]> {
  const who = account.toLowerCase();
  if (!who) return [];
  const keys: string[] = [];
  for (const start of authorKeyPrefixes(prefix, who)) {
    for await (const page of deletedMemoryPages(storage, { ownerPrefix: ns, prefix: start }, 200)) {
      for (const r of page) {
        const id = canonicalAppId(String((r.value as { appId?: unknown } | null)?.appId ?? ''));
        if (r.ownerGaii === ns && id.startsWith(`${who}/`)) keys.push(r.key);
      }
    }
  }
  return keys;
}

/**
 * Delete for good the records of a namespace whose app id names `account` as the app's author, and
 * their stored versions. For an erasure: a record in the bin would still hold the erased person's
 * text until the sweeper's grace period ends, and the bin can give it back. So the ones that already
 * lie there go too, such as a design spec its owner cleared. Returns how many went.
 */
export async function eraseAppRecordsOfAuthor(storage: Storage, ns: string, prefix: string, account: string): Promise<number> {
  const live = (await appRecordsOfAuthor(storage, ns, prefix, account)).map(r => r.key);
  const refs = [...new Set([...live, ...await binnedAppKeysOfAuthor(storage, ns, prefix, account)])].map(key => ({ ownerGaii: ns, key }));
  if (!refs.length) return 0;
  await storage.bulkDeleteMemory(refs);
  for (const r of refs) await storage.pruneMemoryHistory(r.ownerGaii, r.key, 0);
  return refs.length;
}

/**
 * The records of a namespace that belong to the apps of `account`, read by the start of their keys and
 * not by a scan of the whole namespace. For a caller that acts for one app owner at a time, such as the
 * seller's own payment webhook (security review portion 34, F-a095120cdf).
 */
export async function listAppRecordsOfAuthor(storage: Storage, ns: string, prefix: string, account: string): Promise<{ items: MemoryRecord[] }> {
  const who = account.toLowerCase();
  if (!who) return { items: [] };
  const { items } = await scanAppRecords(storage, ns, authorKeyPrefixes(prefix, who));
  return { items: items.filter(r => canonicalAppId(String((r.value as { appId?: unknown } | null)?.appId ?? '')).startsWith(`${who}/`)) };
}

/** Complete, namespace-pinned scans. Canonical rows take precedence over legacy duplicates. */
export async function listAppRecords(storage: Storage, ns: string, prefix: string, appId?: string): Promise<{ items: MemoryRecord[] }> {
  return scanAppRecords(storage, ns, appId ? [`${prefix}${appKeySegment(appId)}.`, `${prefix}${legacySegment(appId)}.`] : [prefix], appId);
}

async function scanAppRecords(storage: Storage, ns: string, prefixes: string[], appId?: string): Promise<{ items: MemoryRecord[] }> {
  const rows: MemoryRecord[] = [];
  for (const scanPrefix of prefixes) {
    rows.push(...(await listAllMemoryPages(storage, { ownerPrefix: ns, prefix: scanPrefix })).items.filter(r => r.ownerGaii === ns));
  }
  const unique = new Map<string, MemoryRecord>();
  for (const row of rows.sort((a, b) => Number(a.key.includes('.v2-')) - Number(b.key.includes('.v2-')))) {
    const id = (row.value as { appId?: string })?.appId;
    if (appId && (!id || !equalAppId(id, appId))) continue;
    const key = id ? row.key.replace(legacySegment(id), appKeySegment(id)) : row.key;
    unique.set(key, row);
  }
  return { items: [...unique.values()] };
}
