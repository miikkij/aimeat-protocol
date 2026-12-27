/**
 * @file src/services/workflow-record/def-versions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The earlier versions of a workflow definition. A save used to overwrite the
 *   definition record and nothing kept what it replaced, so a change that broke a workflow had no
 *   way back. The definition record is now written `trackable`: storage archives the version each
 *   save replaces (memory_history), the newest DEF_VERSIONS_KEEP are kept, and this file reads them:
 *   the list with what each version changed, said as step ids and setting names, and one version's
 *   whole definition. Restoring a version is a new save of it (routes/workflows.ts), so it is held
 *   to the same checks as any save and becomes the newest version; nothing is rewound.
 *
 *   A workflow saved before 2026-12-05 has its version number and no earlier versions: its history
 *   starts with its next save.
 * @structure DEF_VERSIONS_KEEP · readWorkflow · describeDefChange · listDefVersions · getDefVersion ·
 *   defInputOf
 * @usage  const { versions } = await listDefVersions(storage, ownerGhii, 'weekly-digest');
 * @version-history
 *   v1.2.0 — 2026-12-08 — defInputOf keeps `cost_confirmation`, `on_cost_limit` and `on_no_progress` (L4b); a restore
 *     is held to the structure the node confirms then.
 *   v1.1.0 — 2026-12-08 — defInputOf keeps `loops` (L3) and `log_retention_days`, so a restored version has them.
 *   v1.0.0 — 2026-12-05 — Initial.
 */
import type { Storage } from '../../storage/interface.js';
import type { WorkflowDef, WorkflowSaver } from '../../models/workflow-schemas.js';

/** Earlier versions kept per definition; older ones are pruned after a save. */
export const DEF_VERSIONS_KEEP = 50;

const defKey = (id: string): string => `workflows.def.${id}`;

/** A definition with the version of the record that holds it. */
export async function readWorkflow(storage: Storage, ownerGhii: string, id: string): Promise<{ def: WorkflowDef; version: number } | null> {
  const rec = await storage.getMemory(ownerGhii, defKey(id));
  return rec ? { def: rec.value as WorkflowDef, version: rec.version } : null;
}

/** What one version changed compared with the one before it, as ids and names a page can word. */
export interface DefChange {
  stepsAdded: string[];
  stepsRemoved: string[];
  stepsChanged: string[];
  trigger: boolean;
  /** The settings that differ: title, description, vars, notify_on_finish, resume, fresh, skip_done, parallel, llm, maxCostUsd. */
  settings: string[];
}

const SETTINGS = ['title', 'description', 'vars', 'notify_on_finish', 'resume', 'fresh', 'skip_done', 'parallel', 'llm', 'maxCostUsd'] as const;
/** Compared as JSON with keys in a fixed order, so the order a client wrote its fields in is no change. */
function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).filter(k => o[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${canon(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}

export function describeDefChange(prev: WorkflowDef, next: WorkflowDef): DefChange {
  const before = new Map((prev.steps ?? []).map(s => [s.id, s]));
  const after = new Map((next.steps ?? []).map(s => [s.id, s]));
  return {
    stepsAdded: [...after.keys()].filter(id => !before.has(id)),
    stepsRemoved: [...before.keys()].filter(id => !after.has(id)),
    stepsChanged: [...after.keys()].filter(id => before.has(id) && canon(before.get(id)) !== canon(after.get(id))),
    trigger: canon(prev.trigger) !== canon(next.trigger),
    settings: SETTINGS.filter(k => canon(prev[k] ?? null) !== canon(next[k] ?? null)),
  };
}

export interface DefVersion {
  version: number;
  savedAt: string;
  /** The principal whose save this version is, when the definition recorded it. */
  savedBy?: WorkflowSaver;
  current: boolean;
  /** What this version changed; null for the oldest version kept, which has nothing to compare with. */
  change: DefChange | null;
}

/** The current version and the kept earlier ones, newest first. Null when the workflow does not exist. */
export async function listDefVersions(storage: Storage, ownerGhii: string, id: string): Promise<{ current: number; kept: number; keeps: number; versions: DefVersion[] } | null> {
  const rec = await storage.getMemory(ownerGhii, defKey(id));
  if (!rec) return null;
  const archived = await storage.listMemoryHistory(ownerGhii, defKey(id), { limit: DEF_VERSIONS_KEEP });
  const rows = [
    { version: rec.version, def: rec.value as WorkflowDef, current: true },
    ...archived.map(a => ({ version: a.version, def: a.value as WorkflowDef, current: false })),
  ].sort((a, b) => b.version - a.version);
  const versions: DefVersion[] = rows.map((r, i) => {
    const prev = rows[i + 1];
    return {
      version: r.version, savedAt: r.def.updatedAt, ...(r.def.savedBy ? { savedBy: r.def.savedBy } : {}), current: r.current,
      change: prev ? describeDefChange(prev.def, r.def) : null,
    };
  });
  return { current: rec.version, kept: archived.length, keeps: DEF_VERSIONS_KEEP, versions };
}

/** One kept version's whole definition, the current one included; null when it is not kept. */
export async function getDefVersion(storage: Storage, ownerGhii: string, id: string, version: number): Promise<WorkflowDef | null> {
  const rec = await storage.getMemory(ownerGhii, defKey(id));
  if (!rec) return null;
  if (rec.version === version) return rec.value as WorkflowDef;
  const archived = await storage.listMemoryHistory(ownerGhii, defKey(id), { limit: DEF_VERSIONS_KEEP });
  return (archived.find(a => a.version === version)?.value as WorkflowDef | undefined) ?? null;
}

/** A stored definition as the body a save takes: what the author wrote, without what the node stamps on it. */
export function defInputOf(def: WorkflowDef): Record<string, unknown> {
  return {
    title: def.title, description: def.description, trigger: def.trigger, vars: def.vars, steps: def.steps,
    on_step_fail: def.on_step_fail,
    ...(def.notify_on_finish ? { notify_on_finish: true } : {}),
    ...(def.resume ? { resume: true } : {}),
    ...(def.fresh ? { fresh: true } : {}),
    ...(def.skip_done ? { skip_done: true } : {}),
    ...(def.parallel ? { parallel: true } : {}),
    ...(def.llm ? { llm: def.llm } : {}),
    ...(typeof def.maxCostUsd === 'number' ? { maxCostUsd: def.maxCostUsd } : {}),
    ...(def.cost_confirmation ? { cost_confirmation: def.cost_confirmation } : {}),
    ...(def.on_cost_limit ? { on_cost_limit: def.on_cost_limit } : {}),
    ...(def.on_no_progress ? { on_no_progress: def.on_no_progress } : {}),
    ...(def.loops?.length ? { loops: def.loops } : {}),
    ...(typeof def.log_retention_days === 'number' ? { log_retention_days: def.log_retention_days } : {}),
  };
}
