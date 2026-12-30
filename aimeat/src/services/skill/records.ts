/**
 * @file src/services/skill/records.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reading the skills registry's memory records across the members who hold copies of
 *   them. Moved unchanged out of services/skills.ts (max-file-lines).
 * @structure listAcrossOwners(storage, prefix) · listMetaAcrossOwners(storage, prefix) ·
 *   manifestsAcrossOwners(storage, prefix, re, opts) · freshestByKey(records) ·
 *   writtenByWsWriters(deps, org, ws, records)
 * @usage const freshest = freshestByKey(await listAcrossOwners(storage, mKey)).get(mKey);
 * @version-history
 *   2026-12-30 — manifestsAcrossOwners reads each value through readSkillManifests and leaves out a record
 *     that is no manifest (security review portion 98, V4-6).
 *   v1.2.0 — 2026-12-03 — No 2000-row window: listAcrossOwners reads every row under the prefix, and
 *     the reads of a whole registry (an app's bound skills, a workspace's or an organism's skills)
 *     read the manifests alone by key shape (manifestsAcrossOwners), the binding compared in SQL.
 *     listMetaAcrossOwners lists a skill's versions without loading the snapshots. A bound skill whose
 *     key sorted after the 2000th `skills.*` row was invisible to its app, and the publish gate
 *     refused the app's update for a missing bound skill.
 *   v1.1.0 — 2026-10-20 — writtenByWsWriters(): a workspace copy whose OWNER may not write that
 *     workspace's content is left out before freshest-wins (secaudit 2026-10, defence in depth for
 *     `component-registrar.ts:memory-component:organism-workspace-skill-key-write`). A package
 *     install used to write an organism key under a non-member's identity, and these readers then
 *     served that copy to the organism's members as their operating instructions.
 *   v1.0.0 — 2026-10-08 — Moved from services/skills.ts (max-file-lines).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import type { MemoryMetaRow } from '../../storage/repositories/memory.repository.js';
import { checkOrganismNamespaceAccess } from '../place/namespace-access.js';
import { localAccountName } from '../../utils/gaii.js';
import { readSkillManifests } from './types.js';

/**
 * All owners' copies of the records under a key prefix (workspace records may be published by
 * different members — the organism content-ownership invariant). EVERY row, no window: a window over
 * key order is an alphabetical slice, and the rows past it were cut without a word. Callers ask for
 * ONE skill's records (its manifest key, its files, its versions), so the count is that skill's rows
 * times the members holding a copy. A whole registry is read by shape (manifestsAcrossOwners).
 */
export async function listAcrossOwners(storage: Storage, prefix: string): Promise<MemoryRecord[]> {
  const { items } = await storage.listAllMemory({ prefix });
  return items;
}

/** The same rows as listAcrossOwners without their values: key, owner and the timestamps. */
export async function listMetaAcrossOwners(storage: Storage, prefix: string): Promise<MemoryMetaRow[]> {
  const { items } = await storage.listAllMemoryMeta({ prefix });
  return items;
}

/**
 * Every owner's skill MANIFESTS under `prefix`, whatever else is stored there: the key shape
 * `<prefix>…[<infix>…].manifest` is matched in SQL, so no file body, version snapshot or other
 * record leaves the database, and `binding`, when given, is compared in SQL too. `re` is the
 * manifest key's exact form (MANIFEST_KEY_RE, WS_MANIFEST_KEY_RE): the shape also matches a file
 * whose own name ends in `.manifest`, which `re` leaves out.
 *
 * Until 2026-12-03 these reads took the first 2000 rows under the prefix, every file and version row
 * included, and filtered in JavaScript, so on a node with more rows than that a skill whose key
 * sorted late was missing from an app's bound skills, from a workspace's list and from the library.
 *
 * Each value is as readSkillManifest (services/skill/types.ts) reads it, and a record that is no manifest is left out:
 * an account writes its own records, and one of another shape ended the list of everybody reading them.
 * `asStored` answers every record of the key shape as it is, for a step that is about the records.
 */
export async function manifestsAcrossOwners(
  storage: Storage, prefix: string, re: RegExp, opts: { infix?: string; binding?: string; asStored?: boolean } = {},
): Promise<MemoryRecord[]> {
  const rows = await storage.listAllMemoryByKeyShape(prefix, '.manifest', {
    ...(opts.infix ? { infix: opts.infix } : {}),
    ...(opts.binding !== undefined ? { valueEquals: { field: 'binding', value: opts.binding } } : {}),
  });
  const manifests = rows.filter(r => re.test(r.key));
  return opts.asStored ? manifests : readSkillManifests(manifests);
}

/**
 * The copies whose OWNER may write workspace content here, which is the only copy a reader should
 * take: a workspace skill is read as instructions, and freshest-wins means one copy replaces the
 * rest. Every write path asks this rule first (services/skill/workspace-gate.ts over
 * services/place/namespace-access.ts), so this is the read side of the same rule, not a second
 * copy of it: a record that arrived some other way, as a package install's raw write did until
 * 2026-10-20, is left where it is and never served.
 *
 * ONE CHECK PER DISTINCT OWNER, not per record. The owners holding copies of a workspace's skills
 * are its members, so a workspace with twenty skills and two publishers costs two checks whatever
 * the list is. The question is about the PERSON, so the probe caller carries the owner role: the
 * same owner's agent gets the owner's answer, which is what a user-level workspace role means
 * (Core 2026-11 COL-09). The probe key is the skills prefix of this workspace, which is what every
 * key here shares (the form services/schema-lock/rule.ts uses).
 */
export async function writtenByWsWriters<R extends { ownerGaii: string }>(
  deps: { storage: Storage; config: AimeatConfig }, org: string, ws: string, records: R[],
): Promise<R[]> {
  const verdicts = new Map<string, Promise<boolean>>();
  const mayWrite = (ownerGaii: string): Promise<boolean> => {
    let verdict = verdicts.get(ownerGaii);
    if (!verdict) {
      verdict = checkOrganismNamespaceAccess(
        deps,
        { principal: ownerGaii, owner: localAccountName(ownerGaii), roles: ['owner'] },
        `organism.${org}.w.${ws}.skills._writer`, 'write',
      ).then(refusal => refusal === null);
      verdicts.set(ownerGaii, verdict);
    }
    return verdict;
  };
  const kept = await Promise.all(records.map(r => mayWrite(r.ownerGaii)));
  return records.filter((_, i) => kept[i]);
}

/** Collapse multi-owner copies of the same key to the freshest one (freshest-wins). */
export function freshestByKey(records: MemoryRecord[]): Map<string, MemoryRecord> {
  const best = new Map<string, MemoryRecord>();
  for (const r of records) {
    const cur = best.get(r.key);
    if (!cur || String(r.updatedAt) > String(cur.updatedAt)) best.set(r.key, r);
  }
  return best;
}
