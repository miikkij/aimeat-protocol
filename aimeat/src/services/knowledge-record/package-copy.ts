/**
 * @file src/services/knowledge-record/package-copy.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which record at a package's manifest key is "the" package, and where on this node a
 *   package can be stored: the one rule the public read, the catalogue, the operator's list, delete and
 *   review all use.
 *
 *   THE PACKAGE IS THE FIRST COPY. Of the records exactly at `packages/<id>/manifest`, the one written
 *   first. A package id is a server-made uuid, so the import writes its manifest before anybody can know
 *   the key, and any other account's record at that key is later (secaudit2026oct26).
 *
 *   EVERY NAMESPACE. An import by the person in person stores the package under their account's own
 *   identity (alice@node), an import by an agent under the agent's (claude#alice@node). The operator's
 *   list, delete and review read the agents and the operator's own namespace only, so a package imported
 *   in person was served to everyone and out of the operator's reach, and a younger record of an agent at
 *   its key took the operator's action instead (security review 2026-12-13, F-21dd9ee1de, F-1ac7f790f3).
 *
 *   THE CALLER'S OWN ACCOUNT. Which of its own account's copies a caller reads is the owner-scope rule
 *   aimeat_knowledge_list uses (services/owner-scope/scope-read.ts ownerScopeView): the caller's own copy, else
 *   the account's oldest copy the caller may see. The owner in person, an app grant and an agent holding
 *   memory:read-as-owner see every copy; another agent of the owner sees the copies kept at `owner`,
 *   `members` or `public`. GET /v1/knowledge/:id, its export, reputation and links, and the MCP get each
 *   had a rule of their own, so the owner's agent got the owner's package from aimeat_knowledge_get and
 *   404 from the routes (ownPackageCopy; decision 1 of 2026-12-13).
 *
 *   ANOTHER ACCOUNT'S COPY IS NOT THE PACKAGE. The package belongs to the account that holds the first
 *   copy, and for everybody else the package is that copy, when it is public or its audience admits them.
 *   Another account's younger copy at the key is never served as the package (decision 2 of 2026-12-13).
 *
 *   THE CALLER'S OWN COPY COMES FIRST. A read by package id answers the caller's own account's copy when
 *   the account holds one the caller may see, and only then the first copy: another account's older public
 *   copy does not stand in front of what the caller has itself (readablePackageCopy; Jouni, 2026-12-25).
 *   A read that names the holder (GET /v1/memory/:gaii/:key, aimeat_memory_read_public) reads that
 *   holder's copy, and the clone, which copies another account's package, reads the first copy.
 * @structure firstPackageCopy(rows, manifestKey) · packageNamespaces(storage, nodeId) ·
 *   findPackageCopy(storage, nodeId, manifestKey) · PackageReader · ownPackageCopy(storage, caller, manifestKey) ·
 *   readablePackageCopy(storage, nodeId, reader, manifestKey) · packageAudienceAdmits(storage, auth, record) ·
 *   packageDecided(record) · packageWithheld(record) · firstPackageCopies(storage, nodeId, keys)
 * @usage
 *   const hit = await findPackageCopy(storage, config.nodeId, `packages/${id}/manifest`);
 *   const read = await readablePackageCopy(storage, config.nodeId, { caller, auth: req.auth }, `packages/${id}/manifest`);
 * @version-history
 *   2026-12-27 — packageAudienceAdmits refuses a package decided against and the public package of a closed
 *     account; packageWithheld, which the lists ask (consumer accounts phase 5).
 *   2026-12-25 — readablePackageCopy answers the caller's own copy before another account's older public one.
 *   2026-12-13 — ownPackageCopy and readablePackageCopy: one rule for which copy of a package a caller
 *     reads, called by GET /v1/knowledge/:id and its export, reputation and links, and by the MCP get
 *     and links (decisions 1 and 2 of 2026-12-13). firstPackageCopies: the first copy of many keys, for
 *     the public catalogue and the "Shared with you" list, which keep a row only when it is that copy.
 *   v1.0.0 — 2026-12-13 — firstPackageCopy moved here from routes/knowledge/helpers.ts so the operator's
 *     list (a service) uses it too; packageNamespaces and findPackageCopy are the namespaces the public
 *     read always searched, now shared with the operator's list, delete and review (security review
 *     2026-12-13, F-21dd9ee1de, F-1ac7f790f3).
 */
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import { loadOwnerAgents } from '../owner-scope/owner-identity.js';
import { ownerScopeView, readsAsOwner } from '../owner-scope/scope-read.js';
import { isNodeAccount, type AudienceAuth } from '../audience.js';
import { packageAudienceOf, knowledgeAudienceAllows } from './audience.js';
import { isGEAI, localAccountName } from '../../utils/gaii.js';
import { contentWithheld, ownerWithheld } from '../../storage/withheld.js';
import { isOperatorCaller } from '../operator/override.js';

/**
 * The copy of a package's manifest that names the package: of the records exactly at `manifestKey`,
 * the one written first. The store returns rows in no set order, and a copy picked by scan order let a
 * younger record answer for another account's package and absorb its moderation (secaudit2026oct26).
 */
export function firstPackageCopy<T extends Pick<MemoryRecord, 'key' | 'createdAt' | 'ownerGaii'>>(rows: readonly T[], manifestKey: string): T | undefined {
  return rows.filter(r => r.key === manifestKey)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.ownerGaii.localeCompare(b.ownerGaii))[0];
}

/** Every namespace a package of this node can be stored in: each account's own identity and each agent's. */
export async function packageNamespaces(storage: Storage, nodeId: string): Promise<string[]> {
  const [owners, agents] = await Promise.all([storage.listOwners(), storage.listAgents()]);
  return [...owners.map(o => `${o.name}@${nodeId}`), ...agents.map(a => a.gaii)];
}

/** The package at `manifestKey`, whoever on this node stored it, by the first-copy rule; null when none. */
export async function findPackageCopy(storage: Storage, nodeId: string, manifestKey: string): Promise<MemoryRecord | null> {
  const rows = await storage.listMemoryForOwners(await packageNamespaces(storage, nodeId), { prefix: manifestKey });
  return firstPackageCopy(rows, manifestKey) ?? null;
}

/** Whether `ownerGaii` is a holder a package import of this node writes under: an account or an agent of the node. */
function nodePackageHolder(ownerGaii: string, nodeId: string): boolean {
  return !isGEAI(ownerGaii) && ownerGaii.endsWith(`@${nodeId}`);
}

/** How many keys one keyed read asks for. */
const KEY_CHUNK = 500;

/**
 * For each of `keys`, the first copy on this node of any visibility (see ANOTHER ACCOUNT'S COPY IS NOT
 * THE PACKAGE), by keyed reads; a key no account or agent of the node holds is absent. A listing keeps a
 * row only when it is this copy, so another account's younger record at a package's key is never listed
 * as the package. Unchecked by classification.
 */
export async function firstPackageCopies(storage: Storage, nodeId: string, keys: readonly string[]): Promise<Map<string, MemoryRecord>> {
  const wanted = [...new Set(keys)];
  const out = new Map<string, MemoryRecord>();
  for (let i = 0; i < wanted.length; i += KEY_CHUNK) {
    const byKey = new Map<string, MemoryRecord[]>();
    for (const r of await storage.getMemoryByKeysAnyOwner(wanted.slice(i, i + KEY_CHUNK))) {
      if (!nodePackageHolder(r.ownerGaii, nodeId)) continue;
      const list = byKey.get(r.key);
      if (list) list.push(r); else byKey.set(r.key, [r]);
    }
    for (const [key, copies] of byKey) {
      const first = firstPackageCopy(copies, key);
      if (first) out.set(key, first);
    }
  }
  return out;
}

/** The facts of a caller (services/caller-context.ts) the package rule asks. Null: no account (no credential, the anonymous one). */
export type PackageReader = Pick<CallerContext, 'principal' | 'owner' | 'ownerGhii' | 'visitor' | 'anonymous' | 'kind' | 'has'>;

/** The identities whose copies count as the caller's own: its account's GHII and agents, or its own principal alone. */
async function ownIdentities(storage: Storage, caller: PackageReader): Promise<Set<string>> {
  if (caller.visitor || !caller.owner || isGEAI(caller.principal)) return new Set([caller.principal]);
  return new Set([caller.principal, caller.ownerGhii, ...(await loadOwnerAgents(storage, caller.owner)).map(a => a.gaii)]);
}

/** Every live copy at exactly `manifestKey`, whoever holds it, in one keyed read. */
async function copiesAt(storage: Storage, manifestKey: string): Promise<MemoryRecord[]> {
  return (await storage.getMemoryByKeysAnyOwner([manifestKey])).filter(r => r.key === manifestKey);
}

/** Of `copies`, the caller's own account's copy it reads by the owner-scope rule (see THE CALLER'S OWN ACCOUNT). */
function pickOwnCopy(copies: readonly MemoryRecord[], caller: PackageReader, identities: Set<string>): { record: MemoryRecord | null; omitted: boolean } {
  const own = copies.filter(r => identities.has(r.ownerGaii));
  const seen = ownerScopeView(own, caller.principal, readsAsOwner(caller));
  const record = seen.find(r => r.ownerGaii === caller.principal) ?? firstPackageCopy(seen, own[0]?.key ?? '') ?? null;
  return { record, omitted: !record && own.length > 0 };
}

/**
 * The copy of a package of the caller's own account that the caller reads, by the owner-scope rule of
 * aimeat_knowledge_list: null when the account holds none the caller may see. `omitted` says the account
 * holds one the rule left out, so an answer can name memory:read-as-owner. Unchecked by classification:
 * a caller that hands the record out passes it through presentMemory.
 */
export async function ownPackageCopy(storage: Storage, caller: PackageReader | null, manifestKey: string): Promise<{ record: MemoryRecord | null; omitted: boolean }> {
  if (!caller || caller.anonymous) return { record: null, omitted: false };
  return pickOwnCopy(await copiesAt(storage, manifestKey), caller, await ownIdentities(storage, caller));
}

/** Did a moderator decide against the package this manifest names, as a package or as the memory record? */
export function packageDecided(r: { ownerGaii: string; key: string }): boolean {
  const packageId = r.key.split('/')[1] ?? '';
  return contentWithheld(null, 'memory', `${r.ownerGaii}::${r.key}`)
    || contentWithheld(null, 'knowledge', packageId) || contentWithheld(null, 'knowledge', `${r.ownerGaii}::${packageId}`);
}

/** Is the package of this manifest kept from the public: decided against, or its owner's account closed? */
export const packageWithheld = (r: { ownerGaii: string; key: string }): boolean => ownerWithheld(r.ownerGaii) || packageDecided(r);

/** A public copy, or one whose members or organism audience admits `auth`, a node account. */
export async function packageAudienceAdmits(storage: Storage, auth: AudienceAuth | null | undefined, r: MemoryRecord): Promise<boolean> {
  if (packageDecided(r) && !(auth?.sub && await isOperatorCaller(storage, { ...auth, sub: auth.sub }))) return false;
  // A closed account's package stays with the organism it was shared with, and with nobody else.
  if (r.visibility === 'public') return !ownerWithheld(r.ownerGaii);
  if (!isNodeAccount(auth)) return false;
  const audience = packageAudienceOf(r.value);
  if (audience !== 'members' && !audience.startsWith('organism:')) return false;
  return knowledgeAudienceAllows(storage, audience, auth, localAccountName(r.ownerGaii));
}

/**
 * The package at `manifestKey` as this reader may read it (see ANOTHER ACCOUNT'S COPY IS NOT THE
 * PACKAGE): its own account's copy by ownPackageCopy's rule, else the first copy on this node when it is
 * public or its audience admits the caller. `own` says the record is the caller's account's. Unchecked
 * by classification.
 */
export async function readablePackageCopy(
  storage: Storage, nodeId: string,
  reader: { caller: PackageReader | null; auth: AudienceAuth | null | undefined },
  manifestKey: string,
): Promise<{ record: MemoryRecord | null; own: boolean; omitted: boolean }> {
  const copies = await copiesAt(storage, manifestKey);
  const caller = reader.caller && !reader.caller.anonymous ? reader.caller : null;
  const identities = caller ? await ownIdentities(storage, caller) : new Set<string>();
  const mine = caller ? pickOwnCopy(copies, caller, identities) : { record: null, omitted: false };
  if (mine.record) return { record: mine.record, own: true, omitted: false };
  // The holders a package import writes under: this node's accounts and agents. An ecosystem app or a
  // visitor's namespace holds no package of this node.
  const first = firstPackageCopy(copies.filter(r => nodePackageHolder(r.ownerGaii, nodeId)), manifestKey);
  // The account's own package that the owner-scope rule leaves out still opens when its audience admits
  // the caller, as it opens for any member of that audience (an organism the owner shares it with).
  if (first && await packageAudienceAdmits(storage, reader.auth, first)) {
    return { record: first, own: identities.has(first.ownerGaii), omitted: false };
  }
  return { record: null, own: false, omitted: mine.omitted };
}
