/**
 * @file src/services/structure/snapshot.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Organism STRUCTURE TIMELINE — captures how an organism's shape changes over time. It
 *   keeps a single trackable memory key `organism.{id}.meta.structure` holding the current structural
 *   FINGERPRINT (workspaces, their spaces + counts, member/agent counts — NO content, NO timestamps in
 *   the compared part). Each time the shape actually changes, the key is rewritten; the trackable-memory
 *   mechanism (Osa D1) archives the previous version to memory_history, which IS the timeline. Dedup:
 *   if the fingerprint is unchanged, nothing is written (no churn). The newest value embeds `_event`,
 *   `_actor` and a `_diff` summary so each history row carries who/why.
 * @structure
 *   - updateOrganismStructure(storage, config, orgId, { event?, actor? }) — record a snapshot iff changed
 *   - structureKey(orgId) — the trackable memory key
 *   - readStructureRecord(storage, orgId) — the copy that counts
 *   - storedFingerprint(value) — the fingerprint of a stored record, field by field (history-view.ts too)
 *   - diffSummary(prev, next) — the change line between two fingerprints (history-view.ts too)
 * @usage
 *   import { updateOrganismStructure } from './snapshot.js';
 *   void updateOrganismStructure(storage, config, orgId, { event: 'workspace created', actor }).catch(()=>{});
 * @version-history
 *   2026-12-30 — storedFingerprint(): a stored fingerprint is read field by field, so a record of another
 *     form ends neither the next snapshot nor the timeline (security review portion 98, V1-12).
 *   v1.0.0 — 2026-06-22 — Initial: structural fingerprint as a trackable key (Osa D2), timeline via D1.
 *   v1.1.0 — 2026-09-29 — The graph is collected with a system classification reader (TARGET-082).
 *   v1.2.0 — 2026-12-11 — The previous snapshot is the copy that counts (readStructureRecord), not the
 *     first copy the store returned; diffSummary is exported for the reader's view of the timeline
 *     (history-view.ts, F-dffed8c1b9).
 */
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { readOrganismMetaCopy } from '../place/record-helpers.js';
import { collectOrganismGraph, type OrganismGraph } from './graph.js';
import { stableStringify } from '../../utils/stable-json.js';
import { logger } from '../../utils/logger.js';
import { systemReader } from '../classification/reader.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { deeperThan } from '../../utils/json-depth.js';
import { listValue, numberValue, objectValue, textValue } from '../../utils/stored-value.js';

export function structureKey(orgId: string): string {
  return `organism.${orgId}.meta.structure`;
}

/** The structure record that counts (readOrganismMetaCopy: a current creator's or admin's copy, else the organism's own). */
export async function readStructureRecord(storage: Storage, orgId: string): Promise<MemoryRecord | null> {
  return readOrganismMetaCopy(storage, orgId, 'meta.structure');
}

interface SpaceFingerprint { name: string; mode: string; count: number }
interface WorkspaceFingerprint { id: string; name: string; totalRecords: number; totalDocuments: number; spaces: SpaceFingerprint[] }
export interface StructureFingerprint {
  workspaces: WorkspaceFingerprint[];
  memberCount: number;
  agentCount: number;
}

/** The entries of a stored list that `read` takes; a value that is no list has none. */
const entriesOf = <T>(raw: unknown, read: (item: unknown) => T | undefined): T[] => listValue(raw, Number.MAX_SAFE_INTEGER, read) ?? [];

/**
 * The fingerprint of a stored structure record. The record is a memory row its organism's managers can
 * write, so each field is asked for its type: an entry without a text id is left out, a name that is no
 * text gives the id, and a count that is no number is 0. Null when the record has no fingerprint.
 */
export function storedFingerprint(value: unknown): StructureFingerprint | null {
  const fp = objectValue(objectValue(value)?.fingerprint);
  if (!fp) return null;
  return {
    ...fp,
    workspaces: entriesOf(fp.workspaces, (item) => {
      const w = objectValue(item);
      const id = textValue(w?.id, INPUT_LIMITS.id);
      if (!w || id === undefined) return undefined;
      return {
        ...w, id, name: typeof w.name === 'string' ? w.name : id,
        totalRecords: numberValue(w.totalRecords) ?? 0, totalDocuments: numberValue(w.totalDocuments) ?? 0,
        spaces: entriesOf(w.spaces, (entry) => {
          const s = objectValue(entry);
          return s && typeof s.name === 'string'
            ? { ...s, name: s.name, mode: typeof s.mode === 'string' ? s.mode : '', count: numberValue(s.count) ?? 0 } : undefined;
        }),
      };
    }),
    memberCount: numberValue(fp.memberCount) ?? 0,
    agentCount: numberValue(fp.agentCount) ?? 0,
  };
}

/** Build the timestamp-free structural fingerprint from a graph. Sorted deterministically so that an
 *  unchanged structure always serialises identically (dedup) — reordering that isn't a real change
 *  never produces a false history row. */
function fingerprint(graph: OrganismGraph): StructureFingerprint {
  return {
    workspaces: graph.workspaces
      .map(w => ({
        id: w.id,
        name: w.name,
        totalRecords: w.totalRecords,
        totalDocuments: w.totalDocuments,
        spaces: w.spaces
          .map(s => ({ name: s.name, mode: s.mode, count: s.count }))
          .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
      }))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    memberCount: graph.members.length,
    agentCount: graph.agents.length,
  };
}

/** A short human diff between two fingerprints, for the history row's event label. */
export function diffSummary(prev: StructureFingerprint | null, next: StructureFingerprint): string {
  if (!prev) return 'initial snapshot';
  const parts: string[] = [];
  const prevWs = new Map(prev.workspaces.map(w => [w.id, w]));
  const nextWs = new Map(next.workspaces.map(w => [w.id, w]));
  for (const w of next.workspaces) if (!prevWs.has(w.id)) parts.push(`+workspace "${w.name}"`);
  for (const w of prev.workspaces) if (!nextWs.has(w.id)) parts.push(`−workspace "${w.name}"`);
  for (const w of next.workspaces) {
    const p = prevWs.get(w.id);
    if (!p) continue;
    const prevSp = new Set(p.spaces.map(s => s.name));
    for (const s of w.spaces) if (!prevSp.has(s.name)) parts.push(`+space "${s.name}" in ${w.name}`);
    const dDocs = w.totalDocuments - p.totalDocuments;
    const dRecs = w.totalRecords - p.totalRecords;
    if (dDocs) parts.push(`${dDocs > 0 ? '+' : ''}${dDocs} doc${Math.abs(dDocs) === 1 ? '' : 's'} in ${w.name}`);
    if (dRecs) parts.push(`${dRecs > 0 ? '+' : ''}${dRecs} record${Math.abs(dRecs) === 1 ? '' : 's'} in ${w.name}`);
  }
  const dMembers = next.memberCount - prev.memberCount;
  if (dMembers) parts.push(`${dMembers > 0 ? '+' : ''}${dMembers} member${Math.abs(dMembers) === 1 ? '' : 's'}`);
  const dAgents = next.agentCount - prev.agentCount;
  if (dAgents) parts.push(`${dAgents > 0 ? '+' : ''}${dAgents} agent${Math.abs(dAgents) === 1 ? '' : 's'}`);
  return parts.length ? parts.slice(0, 8).join(', ') : 'structure changed';
}

// Per-organism serialization: updateOrganismStructure is called fire-and-forget from many sites (publish,
// view safety-net, workspace ops) that overlap in time. Two overlapping runs both read prev=vN and both
// decide to write, double-archiving (vN+1 then vN+2). The read→compare→write is not atomic at the storage
// layer, so we serialise per orgId in-process: each call chains after the previous one for the same org.
// (Single-node best-effort timeline — a cross-node lock isn't warranted for a derived snapshot.)
const structureLocks = new Map<string, Promise<void>>();

/** Record a structural snapshot for an organism IFF its shape changed since the last one. Best-effort
 *  and idempotent: call it after any structural mutation (or on read as a safety net). The viewer is
 *  the organism creator (full read of their own workspaces) so counts reflect the real structure. */
export async function updateOrganismStructure(
  storage: Storage,
  config: AimeatConfig,
  orgId: string,
  opts: { event?: string; actor?: string } = {},
): Promise<void> {
  const prior = structureLocks.get(orgId) ?? Promise.resolve();
  const run = prior.catch(err => { logger.warn('updateOrganismStructure: isolate the previous links failure', { error: String(err) }); })
    .then(() => updateOrganismStructureInner(storage, config, orgId, opts));
  // Chain tail becomes the new lock (failures swallowed so the chain never breaks). Drop the map entry
  // once this is still the tail, so idle organisms don't leak entries.
  const tail = run.catch(err => { logger.warn('updateOrganismStructure: swallow for the chain', { error: String(err) }); });
  structureLocks.set(orgId, tail);
  void tail.then(() => { if (structureLocks.get(orgId) === tail) structureLocks.delete(orgId); });
  return run;
}

async function updateOrganismStructureInner(
  storage: Storage,
  config: AimeatConfig,
  orgId: string,
  opts: { event?: string; actor?: string },
): Promise<void> {
  const org = await storage.getOrganism(orgId);
  if (!org) return;
  const creatorGhii = org.creatorGhii.includes('@') ? org.creatorGhii : `${org.creatorGhii}@${config.nodeId}`;
  // The node's own bookkeeping, with no caller: a system classification reader (TARGET-082).
  const graph = await collectOrganismGraph(storage, config, { orgId, viewerGaii: creatorGhii, reader: systemReader({ storage, config }, creatorGhii) });
  const fp = fingerprint(graph);

  const key = structureKey(orgId);
  // The copy that counts, not the first the store returned: that could be held by someone no longer
  // running the organism, who then received every later snapshot in their own memory.
  const prev = await readStructureRecord(storage, orgId);
  const prevFp = storedFingerprint(prev?.value);

  // Canonical (key-sorted) compare: the stored prevFp round-trips through the storage layer, and a
  // jsonb backend (Postgres) does not preserve object key order — a naive JSON.stringify would then read
  // an unchanged structure as changed and churn a new version on every read. stableStringify is order-
  // insensitive, so dedup holds identically across SQLite/Mongo/Postgres.
  // The stored fingerprint as it is, not as storedFingerprint reads it, so a field that reads as its
  // default is no change of the structure.
  const stored = prevFp ? objectValue(prev?.value)?.fingerprint : undefined;
  if (prevFp && !deeperThan(stored) && stableStringify(stored) === stableStringify(fp)) return;   // no structural change → no churn

  const diff = diffSummary(prevFp, fp);
  const now = new Date().toISOString();
  const value = {
    fingerprint: fp,
    _event: opts.event ? `${opts.event}: ${diff}` : diff,
    _actor: opts.actor ?? null,
    _diff: diff,
    _recordedAt: now,
  };
  await storage.setMemory({
    key,
    ownerGaii: prev?.ownerGaii ?? creatorGhii,
    value,
    trackable: true,
    visibility: prev?.visibility ?? 'private',
    tags: prev?.tags ?? [],
    ttlHours: null,
    version: (prev?.version ?? 0) + 1,
    createdAt: prev?.createdAt ?? now,
    updatedAt: now,
  });
}
