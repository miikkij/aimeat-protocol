/**
 * @file src/services/discovery/public-memory.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Public cross-owner memory discovery; keeps the page-count response contract.
 * @version-history
 *   2027-01-02 — Each record is asked the classification, for every reader, and a page is filled with what
 *     the reader may see (Core 2027-01 DATA-27).
 *   2026-12-30 — A stored tag that is no text is left out of the comparison and of the row (security review portion 98).
 *   2026-12-27 — A closed account's records and those decided against are left out (consumer accounts phase 5).
 *   2026-12-26 — What the node keeps in public about an agent it hides is left out (known/agent-records.ts;
 *     consumer accounts phase 3).
 *   2026-12-26 The tool manifest of an app that opens for some is named to those people only, so the
 *     caller's session comes along (services/app-rights/tools-manifest-reach.ts).
 *   2026-12-16 The workspace links of an app behind an access code are named only to that app's account
 *     and the operator, through the same rule (services/app-rights/tools-manifest-reach.ts; decision 2026-12-17).
 *   1.2.0 2026-11-14 The tool manifest of an app the operator hid is named only to that app's account and
 *     the operator, as GET /v1/memory/:gaii/:key answers the record (unit 2b, B12).
 *   1.1.0 2026-10-05 An organism's public record whose classification keeps it inside the organism is
 *     not listed to a reader outside it, the rule GET /v1/memory/:gaii/:key already applies to the
 *     record itself (organismKeysCarried). The listing named those keys (secaudit 2026-10, DATA-3).
 *   1.0.0 2026-09-27 Extract the discovery query for provider contract tests.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { organismKeysCarried } from '../classification/group-shares-classification.js';
import { withoutHiddenToolManifests, type ManifestReader } from '../app-rights/tools-manifest-reach.js';
import { withoutHiddenAgents } from '../known/agent-records.js';
import { withoutWithheldRecords } from '../known/withheld.js';
import { readerFor, type ContentReader } from '../classification/reader.js';
import { memoryTarget } from '../classification/labels.js';

/** The row with the tags that are text: a package install before 2026-12-30 stored a tag of any type. */
function withTextTags<T extends { tags: string[] }>(row: T): T {
  if (Array.isArray(row.tags) && row.tags.every(t => typeof t === 'string')) return row;
  return { ...row, tags: Array.isArray(row.tags) ? row.tags.filter(t => typeof t === 'string') : [] };
}

export async function discoverMemory(storage: Storage, config: AimeatConfig, caller: string, opts: {
  prefix?: string; owner?: string; q?: string; limit: number; offset: number;
  /** The caller's account and session, and whether it passes the operator check: the records of an app
   *  that is closed for the caller are not named (app-rights/tools-manifest-reach.ts). */
  reader?: ManifestReader; readerIsOperator?: boolean;
  /** The caller's classification reader. Left out, the list is what a caller with no account may see. */
  content?: ContentReader;
}) {
  const content = opts.content ?? readerFor({ storage, config }, null);
  // Keep JavaScript's Unicode substring semantics on both providers. SQL lower/LIKE differs
  // between SQLite and PostgreSQL. Project metadata once; page only the matching public rows.
  const result = await storage.listAllMemoryMeta({ prefix: opts.prefix, ownerPrefix: opts.owner,
    visibility: 'public' });
  const query = opts.q?.toLowerCase();
  const matching = result.items.map(withTextTags).filter(row => row.ownerGaii !== caller && (!query ||
    row.key.toLowerCase().includes(query) || row.ownerGaii.toLowerCase().includes(query) ||
    row.tags.some(tag => tag.toLowerCase().includes(query))));
  // Before paging, so a page never comes back short because of what it may not show.
  const { kept } = await organismKeysCarried({ storage, config }, matching, caller);
  const open = opts.readerIsOperator ? kept : await withoutHiddenToolManifests(storage, withoutWithheldRecords(kept), opts.reader ?? null);
  // An agent is read for each of its records, and a record's label with it, so only as many rows are
  // asked about as the page needs.
  const end = opts.offset + opts.limit;
  const shown: typeof open = [];
  for (let at = 0; at < open.length && shown.length < end; at += opts.limit) {
    const rows = open.slice(at, at + opts.limit);
    const reachable = opts.readerIsOperator ? rows : await withoutHiddenAgents(storage, config, rows, { principal: caller });
    shown.push(...await content.show(reachable, r => memoryTarget(r.ownerGaii, r.key)));
  }
  return shown.slice(opts.offset, end);
}
