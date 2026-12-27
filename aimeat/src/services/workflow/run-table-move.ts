/**
 * @file src/services/workflow/run-table-move.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The start step that moves workflow runs out of their holders' memory into the run table
 *   (storage/types/workflow-runs.ts), 2026-12-08. Until then each run was the memory key
 *   `workflows.run.<workflowId>.<runId>`, and one holder's runs passed the memory key ceiling.
 *
 *   WHAT MOVES, ON EVIDENCE ONLY (CLAUDE.md, Backend). A live memory key under `workflows.run.` whose
 *   name is `<workflowId>.<runId>` and whose value is a workflow run with exactly that workflowId and
 *   runId. Its row is written with the key's version and times, read back and compared, and only then
 *   is the key deleted. Deleted means the holder's bin (storage.deleteMemory), where it no longer counts
 *   toward the key ceiling until the bin is swept. No memory route puts a `workflows.` key back since
 *   2026-12-08 (utils/reserved-keys.ts, service-owned), so the run that moved is read from its row.
 *
 *   WHEN THE TABLE HAS THE RUN ALREADY (a move that stopped between the row and the delete, or another
 *   process that moved it first): a row of a lower version is replaced by the key's run on the row's
 *   version, a row of a higher version is the same run saved since, and a row of the same version must
 *   hold the same run. Then the key goes.
 *
 *   WHAT STAYS. A key whose name names no workflow and run, a value that is no run or is a run of
 *   other ids, an archived key, a run id another account or another workflow already holds in the table,
 *   a row of the same version with different content, and a row that does not read back the same: each
 *   stays exactly as it is, and the ones not named before are ONE incident on the Security page, one
 *   entry per key, each with "delete" (the key goes to its holder's bin) or "keep". A run that stays is
 *   still read and advanced from its key (run-store.ts), as before the table. The incident repeats at
 *   most about 100 characters of any id or key a stored value carries, and a key counts as named only
 *   when its incident was written.
 *
 *   ONLY A PERSON'S KEYS. A run is held by a person (a GHII). A run-shaped key in an agent's, an
 *   ecosystem app's or an extension's namespace is no run of the engine, so it is neither moved nor
 *   named: a row held by such an identity would be read by no route, carried by no export and left by
 *   the person's erasure.
 *
 *   ANOTHER PROCESS. A second node process on the same database may save a run while this step moves
 *   it; run-store.ts writes a memory-held run on its version, so that save fails on the binned key and
 *   lands on the moved row (security review of L1, finding 2).
 *
 *   ERASURE. forgetRunMoveCasesOf takes an erased person's identity out of the step's record and the
 *   incident: their entries take the erasure's pseudonym and the open ones close.
 *
 *   EVERY START, CHEAPLY. The step runs on every start, before the engine resumes and before the node
 *   serves (server-bootstrap/once-only-keep-steps.ts), so a run an older process wrote into memory
 *   during a rolling update moves at the next start. With nothing under the prefix it is one listing of
 *   no rows. The keys already named are kept in `system@<nodeId>` RUN_MOVE_KEY, so a key that stays is
 *   named once, however many starts find it. Nothing here throws on data; a failed storage call is
 *   logged by the caller and the next start tries again.
 * @structure RUN_MOVE_KEY · RUN_MOVE_INCIDENT_TYPE · RunMoveCase · moveRunsOfOwner · moveRunsToTable ·
 *   deleteLeftRunRecord · forgetRunMoveCasesOf
 * @usage await moveRunsToTable(storage, config);   // server-bootstrap/once-only-keep-steps.ts
 *        await forgetRunMoveCasesOf(storage, config, ghii, pseudonym);   // services/owner/erasure.ts
 * @version-history
 *   2026-12-25 — The holders are read in pages by the last row read (security review portion 59, F-bc9dc1a667).
 *   v1.1.1 — 2026-12-08 — The incident's "delete" no longer says the account can take the key back: `workflows.`
 *     is service-owned, so no memory route restores it (security review of L2).
 *   v1.1.0 — 2026-12-08 — Security review of L1: only a person's keys move or are named (finding 1); ids
 *     and keys are cut to about 100 characters in the incident, and a key counts as named only when its
 *     incident was recorded (finding 3); forgetRunMoveCasesOf for the erasure (finding 4).
 *   v1.0.0 — 2026-12-08 — Initial (workflow pipelines plan, landing L1).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import type { WorkflowRun } from '../../models/workflow-schemas.js';
import { logger } from '../../utils/logger.js';
import { updateRecord } from '../record-cas.js';
import {
  recordSecurityIncident, saveSecurityIncident, securityIncidentsOfType,
  type IncidentEntry, type SecurityIncidentValue,
} from '../security-incident.js';
import { emitChange } from '../event-bus.js';
import { isValidGHII } from '../../utils/gaii.js';
import { RUN_KEY_PREFIX, hasRunTable, runRow } from '../workflow-authority/run-store.js';

/** The record under `system@<nodeId>` that keeps the keys already named on the Security page. */
export const RUN_MOVE_KEY = 'migrations.workflow-runs-to-table';

/** The Security page incident for the keys the step left in place; services/incident-acts/decisions.ts dispatches on it. */
export const RUN_MOVE_INCIDENT_TYPE = 'workflow_run_move_left';

/** The entry kind of one key that stayed. */
const ENTRY_KIND = 'workflow_run_record';

/** Rows per page of the listings. */
const PAGE = 500;

/** The most entries one incident names; the rest are named by a later start, once these are decided. */
const ENTRIES_MAX = 200;

/** One key that stayed where it is, and why. */
export interface RunMoveCase { owner: string; key: string; why: string }

interface MoveRecord { reported: string[]; moved: number; lastRunAt: string }

const caseId = (owner: string, key: string): string => `${owner}/${key}`;

/** The most characters of a stored value's text the incident repeats: a 200 kB run id made a 600 kB incident. */
const CLIP = 100;
const clip = (s: string): string => (s.length > CLIP ? `${s.slice(0, CLIP)}… (${s.length} characters)` : s);

/**
 * Whether a holder is a person. A run is held by the person who owns the workflow, or for a workspace
 * workflow by the member who published it, always a GHII. A run-shaped key in an agent's, an ecosystem
 * app's or an extension's namespace is no run of the engine: no route reads such a row, the export does
 * not carry it and the person's erasure would not reach it, so the step leaves it where it is, unnamed.
 */
const isPersonHolder = (holder: string): boolean => isValidGHII(holder);

/** `<workflowId>.<runId>` out of a key, or null. A workflow id has no dot (WORKFLOW_ID_RE). */
function idsOfKey(key: string): { workflowId: string; runId: string } | null {
  const rest = key.slice(RUN_KEY_PREFIX.length);
  const dot = rest.indexOf('.');
  if (dot <= 0 || dot === rest.length - 1) return null;
  return { workflowId: rest.slice(0, dot), runId: rest.slice(dot + 1) };
}

/** The run the value is, when it is a run of exactly these ids; otherwise why it is not. */
function runOfValue(value: unknown, ids: { workflowId: string; runId: string }): { run: WorkflowRun } | { why: string } {
  const v = value as Partial<WorkflowRun> | null;
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { why: 'the value is not a workflow run' };
  if (typeof v.runId !== 'string' || typeof v.workflowId !== 'string' || typeof v.status !== 'string'
    || typeof v.mode !== 'string' || typeof v.startedAt !== 'string' || !v.steps || typeof v.steps !== 'object') {
    return { why: 'the value is not a workflow run' };
  }
  if (v.runId !== ids.runId || v.workflowId !== ids.workflowId) {
    return { why: `the value is run "${clip(v.runId)}" of workflow "${clip(v.workflowId)}", not the run its key names` };
  }
  return { run: v as WorkflowRun };
}

/** JSON with the keys of every object sorted, so two copies of one value compare equal whatever order a backend kept. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().filter(k => (v as Record<string, unknown>)[k] !== undefined)
      .map(k => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

/** Move one key, or say why it stays. True when the key went; null for a holder that is no person (not named). */
async function moveOne(storage: Storage, nodeId: string, owner: string, rec: MemoryRecord): Promise<true | string | null> {
  if (!isPersonHolder(owner) || rec.ownerGaii !== owner) return null;
  if (rec.archived) return 'the key is archived';
  const ids = idsOfKey(rec.key);
  if (!ids) return 'the key does not name a workflow and a run';
  const parsed = runOfValue(rec.value, ids);
  if ('why' in parsed) return parsed.why;
  const { run } = parsed;

  let row = await storage.getWorkflowRun(owner, ids.runId);
  if (!row) {
    if (!await storage.putWorkflowRun(runRow(owner, run, rec.version, rec.createdAt, rec.updatedAt), 0)) {
      row = await storage.getWorkflowRun(owner, ids.runId);
      if (!row) return 'another account holds a run with this id in the run table';
    }
  }
  if (row) {
    if (row.workflowId !== ids.workflowId) return `the run table holds this run id for workflow "${row.workflowId}"`;
    if (row.version < rec.version) {
      if (!await storage.putWorkflowRun(runRow(owner, run, rec.version, row.createdAt, rec.updatedAt), row.version)) {
        return 'the run changed in the run table while it was moved';
      }
    } else if (row.version === rec.version && canonical(row.value) !== canonical(rec.value)) {
      return 'the run table holds a different run of the same version';
    }
  }
  const back = await storage.getWorkflowRun(owner, ids.runId, ids.workflowId);
  const same = !!back && (back.version > rec.version || (back.version === rec.version && canonical(back.value) === canonical(rec.value)));
  if (!same) return 'its row did not read back the same';
  await storage.deleteMemory(owner, rec.key, `system@${nodeId}`);
  return true;
}

/**
 * Move one holder's run keys, a page at a time. The pages follow the key order, so a key that went
 * does not move the next page's start. Returns how many went and the keys that stayed.
 */
export async function moveRunsOfOwner(storage: Storage, nodeId: string, owner: string): Promise<{ moved: number; left: RunMoveCase[] }> {
  let moved = 0;
  const left: RunMoveCase[] = [];
  if (!isPersonHolder(owner)) return { moved, left };
  let after: string | undefined;
  for (;;) {
    const page = await storage.listMemory(owner, { prefix: RUN_KEY_PREFIX, archived: 'include', limit: PAGE, ...(after !== undefined ? { after } : {}) });
    for (const rec of page) {
      const r = await moveOne(storage, nodeId, owner, rec);
      if (r === true) moved++;
      else if (r !== null) left.push({ owner, key: rec.key, why: r });
    }
    if (page.length < PAGE) return { moved, left };
    after = page[page.length - 1]!.key;
  }
}

/** Every person that holds a key under the prefix, from the value-free listing; other holders are left out. */
async function holders(storage: Storage): Promise<string[]> {
  const out = new Set<string>();
  for (let after: { key: string; ownerGaii: string } | undefined; ;) {
    const { items } = await storage.listAllMemoryMeta({ prefix: RUN_KEY_PREFIX, archived: 'include', excludeVersionRows: true, limit: PAGE, after });
    for (const r of items) if (isPersonHolder(r.ownerGaii)) out.add(r.ownerGaii);
    if (items.length < PAGE) return [...out];
    after = items.at(-1);
  }
}

const parseMoveRecord = (v: unknown): MoveRecord => {
  const r = v as Partial<MoveRecord> | null | undefined;
  return {
    reported: Array.isArray(r?.reported) ? r.reported.filter((x): x is string => typeof x === 'string') : [],
    moved: typeof r?.moved === 'number' ? r.moved : 0, lastRunAt: typeof r?.lastRunAt === 'string' ? r.lastRunAt : '',
  };
};

/** One key that stayed, as an entry of the incident. */
function entryOf(c: RunMoveCase): IncidentEntry {
  return {
    id: caseId(c.owner, c.key), kind: ENTRY_KIND, where: c.key,
    what: `${clip(c.key)} of ${c.owner}: ${c.why}`,
    params: { owner: c.owner, key: clip(c.key), why: c.why },
    action: 'delete', status: 'open',
  };
}

/**
 * Move every holder's run keys into the run table, and name what stayed and was not named before in
 * one incident. Returns the counts; on a storage without the run table it does nothing.
 */
export async function moveRunsToTable(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>,
): Promise<{ moved: number; left: number; named: number }> {
  if (!hasRunTable(storage)) return { moved: 0, left: 0, named: 0 };
  const owners = await holders(storage);
  if (!owners.length) return { moved: 0, left: 0, named: 0 };

  let moved = 0;
  const left: RunMoveCase[] = [];
  for (const owner of owners) {
    const r = await moveRunsOfOwner(storage, config.nodeId, owner);
    moved += r.moved;
    left.push(...r.left);
    if (r.moved) emitChange('workflows', owner);
  }

  const system = `system@${config.nodeId}`;
  const known = new Set(parseMoveRecord((await storage.getMemory(system, RUN_MOVE_KEY))?.value).reported);
  const fresh = left.filter(c => !known.has(caseId(c.owner, c.key))).slice(0, ENTRIES_MAX);
  // A key counts as named only when its incident was written: recordSecurityIncident does not throw on a
  // failed write, and a key marked named without an incident would never reach the operator.
  let named: RunMoveCase[] = [];
  if (fresh.length) {
    const more = left.filter(c => !known.has(caseId(c.owner, c.key))).length - fresh.length;
    const { recorded } = await recordSecurityIncident(storage, config, {
      type: RUN_MOVE_INCIDENT_TYPE,
      code: 'WORKFLOW_RUN_LEFT_IN_MEMORY',
      actorGhii: system,
      actorName: 'node',
      source: 'boot',
      detail: `${fresh.length} memory key(s) under "${RUN_KEY_PREFIX}" stayed in their accounts' memory when the workflow runs moved to their own table on this start, and nothing about them was changed: `
        + fresh.slice(0, 50).map(c => `${clip(c.key)} of ${c.owner} (${c.why})`).join('; ') + (fresh.length > 50 ? `; and ${fresh.length - 50} more` : '') + '. '
        + (more > 0 ? `${more} more are named once these are decided. ` : '')
        + 'A key that holds a run is still read and continued from memory as before. Decide each key on the Security page, with POST /v1/admin/security/incidents/{id}/resolve '
        + '{ "name": "<entry id>", "resolution": "delete" | "keep" } or with the MCP tool aimeat_admin_incident_resolve. '
        + '"delete" moves the key to its account\'s bin, where it stays until the bin is swept; no memory route puts a workflow record back. The incident resolves with the last entry.',
      params: { count: String(fresh.length) },
      entries: fresh.map(entryOf),
    });
    if (recorded) named = fresh;
    else logger.warn(`Workflow runs: the incident naming ${fresh.length} key(s) left in memory was not recorded; the next start names them again`);
  }
  await updateRecord<MoveRecord>(storage, system, RUN_MOVE_KEY, parseMoveRecord, (cur) => ({
    reported: [...new Set([...cur.reported, ...named.map(c => caseId(c.owner, c.key))])],
    moved: cur.moved + moved, lastRunAt: new Date().toISOString(),
  }), { tag: 'migration' });
  if (moved || named.length) logger.info(`Workflow runs: ${moved} moved from memory to the run table, ${left.length} left in memory, ${named.length} named on the Security page`);
  return { moved, left: left.length, named: named.length };
}

/**
 * The erasure of a person (services/owner/erasure.ts, step workflow_runs): their identity leaves the
 * step's record of named keys and the incident. Each of their entries takes `pseudonym` in place of
 * their identity, an open one is closed (their key went with their memory), and an incident with no
 * open entry left is resolved. Another person's entry stays as it was. Returns the entries changed.
 */
export async function forgetRunMoveCasesOf(storage: Storage, config: AimeatConfig, ghii: string, pseudonym: string): Promise<number> {
  const system = `system@${config.nodeId}`;
  const prefix = `${ghii}/`;
  const rec = await storage.getMemory(system, RUN_MOVE_KEY);
  if (rec && parseMoveRecord(rec.value).reported.some(r => r.startsWith(prefix))) {
    await updateRecord<MoveRecord>(storage, system, RUN_MOVE_KEY, parseMoveRecord,
      (cur) => ({ ...cur, reported: cur.reported.filter(r => !r.startsWith(prefix)) }), { tag: 'migration' });
  }
  const now = new Date().toISOString();
  const swap = (s: string): string => s.split(ghii).join(pseudonym);
  let changed = 0;
  for (const r of await securityIncidentsOfType(storage, config, RUN_MOVE_INCIDENT_TYPE)) {
    const value = r.value as SecurityIncidentValue;
    if (!JSON.stringify(value).includes(ghii)) continue;
    const entries = (value.entries ?? []).map((e): IncidentEntry => {
      if (e.params?.owner !== ghii) return e;
      changed++;
      const closed = e.status === 'open'
        ? { status: 'done' as const, decidedAt: now, decidedBy: system, done: 'the account was erased, and its key went with its memory' }
        : {};
      return { ...e, id: swap(e.id), what: swap(e.what), params: { ...e.params, owner: pseudonym }, ...closed };
    });
    const open = entries.some(e => e.status === 'open');
    const status = value.status === 'open' && !open ? 'resolved' : value.status;
    await saveSecurityIncident(storage, r, {
      ...value, detail: swap(value.detail), entries, status, ...(status !== value.status ? { resolvedAt: now } : {}),
    });
  }
  return changed;
}

/**
 * The offered action of one entry of the incident (services/incident/incident-entries.ts EntryActor): the key
 * goes to its holder's bin. Returns what it did, in one line.
 */
export async function deleteLeftRunRecord(storage: Storage, config: AimeatConfig, entry: IncidentEntry): Promise<string> {
  const owner = typeof entry.params?.owner === 'string' ? entry.params.owner : '';
  if (entry.kind !== ENTRY_KIND || !owner || !entry.where.startsWith(RUN_KEY_PREFIX)) throw new Error(`An entry of kind "${entry.kind}" has no action here.`);
  const gone = await storage.deleteMemory(owner, entry.where, `system@${config.nodeId}`);
  if (gone) emitChange('memory');
  return gone ? `the key went to the bin of ${owner}` : 'the key was no longer there';
}
