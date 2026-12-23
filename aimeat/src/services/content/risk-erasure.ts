/**
 * @file src/services/content/risk-erasure.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An account erasure (services/owner/erasure.ts) and the content risk marks.
 *
 *   The person's own marks go with their memory: their facts shards and `contentclass.risk` are their
 *   records. What stays is the marks of content they wrote into other people's places: a message in
 *   another person's inbox, a post on another person's board, a document, a comment or a row of a
 *   workspace. Those entries name the writer (`writtenBy`, `hold.decidedBy` when they released a hold,
 *   and `accepted.by` when they accepted its marks as a workspace's admin), and the erasure gives each
 *   of them the erasure's pseudonym, as it does every other record it keeps for the other side. The
 *   marks themselves keep no words of the content (risk-store.ts).
 *
 *   WHOSE NAME. The person, and every identity that acts for them: an agent or an ecosystem app that was
 *   removed before the erasure is not in the caller's list, and its name still carries the account's.
 *
 *   WHERE IT LOOKS. Every person's `contentclass.risk`, and the risk record of every workspace of the
 *   node: a person who left an organism, or was removed from it, is in no membership any more, and what
 *   they wrote there stays.
 * @structure eraseContentRiskOf
 * @usage const renamed = await eraseContentRiskOf(storage, nodeId, name, identities, pseudonym);
 * @version-history
 *   2026-12-23 — The entries of the other records at a workspace key too (risk-copies.ts; security review
 *     portion 41).
 *   v1.2.0 — 2026-12-23 — Every identity of the account by its owner part, and every workspace of the node
 *     (security review portion 41, F-a0f01cbe4f).
 *   v1.1.0 — 2026-11-21 — An entry's `accepted.by` gets the pseudonym too
 *     (wish-riskimerkinn-t-oma-sis-lt-ei-merkitse-ja-ihminen-voi-hyv-ksy).
 *   v1.0.0 — 2026-11-21 — Initial (wish-sis-ll-n-riskimerkinn-t-merkit-n-metadatalla-alkuper-ist-ei-).
 */
import type { Storage } from '../../storage/interface.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { personRiskKey } from './risk-keys.js';
import { systemOwnerOf } from './shared-profile-key.js';

interface Entry { writtenBy?: string; hold?: { decidedBy?: string }; accepted?: { by?: string }; copies?: Entry[] }
interface Items { v: 1; items: Record<string, Entry> }
const parse = (v: unknown): Items => ({ v: 1, items: { ...((v as Items | null)?.items ?? {}) } });

/** How many record names one page of the workspaces' risk records carries. */
const PAGE = 1000;

/** The entry with the pseudonym in place of the account, in its copies too (risk-copies.ts); null when it names it nowhere. */
function renamedEntry(e: Entry, isTheirs: (who: string | undefined) => boolean, pseudonym: string): Entry | null {
  let changed = false;
  const next: Entry = { ...e };
  if (isTheirs(e.writtenBy)) { next.writtenBy = pseudonym; changed = true; }
  if (isTheirs(e.hold?.decidedBy)) { next.hold = { ...e.hold, decidedBy: pseudonym }; changed = true; }
  if (isTheirs(e.accepted?.by)) { next.accepted = { ...e.accepted, by: pseudonym }; changed = true; }
  if (Array.isArray(e.copies)) {
    next.copies = e.copies.map((c) => {
      const copy = renamedEntry(c, isTheirs, pseudonym);
      if (copy) changed = true;
      return copy ?? c;
    });
  }
  return changed ? next : null;
}

async function rename(storage: Storage, rec: { ownerGaii: string; key: string }, isTheirs: (who: string | undefined) => boolean, pseudonym: string): Promise<number> {
  let n = 0;
  await updateRecord(storage, rec.ownerGaii, rec.key, parse, (cur) => {
    n = 0;
    for (const [id, e] of Object.entries(cur.items)) {
      if (!e || typeof e !== 'object') continue;
      const next = renamedEntry(e, isTheirs, pseudonym);
      if (next) { cur.items[id] = next; n++; }
    }
    return n ? cur : UNCHANGED;
  }, { tag: 'contentrisk', visibility: 'private' });
  return n;
}

/**
 * Give the erasure's pseudonym to every entry that names the account (its name, its GHII, one of
 * `identities`, or any identity that acts for it) as its writer, as who released its hold or as who
 * accepted its marks. Answers how many entries were renamed.
 */
export async function eraseContentRiskOf(
  storage: Storage, nodeId: string, name: string, identities: readonly string[], pseudonym: string,
): Promise<number> {
  const known = new Set(identities);
  const ghii = `${name}@${nodeId}`;
  const isTheirs = (who: string | undefined): boolean => !!who && (known.has(who) || ownerGhiiOf(who) === ghii);
  let renamed = 0;
  const { items: people } = await storage.listAllMemoryMeta({ prefix: personRiskKey, limit: 100_000 });
  for (const rec of people) if (rec.key === personRiskKey) renamed += await rename(storage, rec, isTheirs, pseudonym);
  const system = systemOwnerOf(nodeId);
  for (let after: string | undefined; ;) {
    const page = await storage.listMemoryMeta(system, { prefix: 'organism.', tags: ['contentrisk'], limit: PAGE, ...(after ? { after } : {}) });
    for (const rec of page) if (rec.key.endsWith('.meta.contentrisk')) renamed += await rename(storage, rec, isTheirs, pseudonym);
    if (page.length < PAGE) return renamed;
    after = page[page.length - 1]!.key;
  }
}
