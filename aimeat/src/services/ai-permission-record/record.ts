/**
 * @file src/services/ai-permission-record/record.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which AI may be given the material of an organism or of one of its workspaces, as the one
 *   whose material it is said: who gave the permission, for which AI, and until when. One record per
 *   organism under the node's own namespace, so no member's agent writes it as ordinary memory.
 *
 *   THE NEAREST RULE DECIDES. A workspace with a rule of its own is decided by that rule alone; every
 *   other place of the organism by the organism's rule. No rule is no limit: the content's label and the
 *   other checks decide as before.
 *
 *   THE FOUR ANSWERS. `none`: no AI. `local`: a model that runs on this machine. `named`: a local model
 *   and the programs named. `approved`: every AI this node takes in. A permission with an end date holds
 *   through that day (UTC) and reads as `none` after it, until somebody writes a new one.
 * @structure AI_ALLOW · AiAllow · AiPermissionRule · AiPermissionRecord · PermissionPlace · LiveRule ·
 *   ruleAt · hasEnded · namesProgram · readAiPermission · changeAiPermission · allAiPermissions · forgetAiPermission ·
 *   forgetWorkspacePermission · renameInAiPermissions
 * @usage const live = ruleAt(await readAiPermission(storage, orgId), ws);
 * @version-history
 *   2026-12-25 — allAiPermissions pages by the last row read (security review portion 59, F-bc9dc1a667).
 *   v1.0.0 — 2026-12-24 — Initial (wish-asiakkaan-lupa-ohjaa-teko-ly).
 */
import type { Storage } from '../../storage/interface.js';
import { UNCHANGED, updateRecord } from '../record-cas.js';

const NS = 'ai-permission';
const PREFIX = 'aiperm.';
const PAGE = 500;
const HISTORY_KEPT = 20;

export const AI_ALLOW = ['none', 'local', 'named', 'approved'] as const;
export type AiAllow = (typeof AI_ALLOW)[number];

export interface AiPermissionRule {
  allow: AiAllow;
  /** Program ids (ai-tools-inventory/program-id.ts), for `named` only. */
  programs: string[];
  /** Who gave the permission, in the words of the person who wrote it down. */
  given_by: string;
  /** The last day the permission holds (YYYY-MM-DD), or null for no end. */
  until: string | null;
  note: string;
  /** The account that wrote it, and the agent it used, when it used one. */
  by: string;
  agent?: string;
  at: string;
  /** The end date the managers were reminded of, and the one they were told has passed (ending.ts). */
  reminded?: string;
  ended_told?: string;
}

export interface AiPermissionChange {
  at: string;
  by: string;
  agent?: string;
  /** The workspace, or null for the whole organism. */
  ws: string | null;
  /** The rule as it was set, or null when it was taken away. */
  rule: Pick<AiPermissionRule, 'allow' | 'programs' | 'given_by' | 'until'> | null;
}

export interface AiPermissionRecord {
  type: 'aimeat.ai-permission/v1';
  organism: AiPermissionRule | null;
  workspaces: Record<string, AiPermissionRule>;
  /** The latest changes, newest first. */
  history: AiPermissionChange[];
}

const EMPTY = (): AiPermissionRecord => ({ type: 'aimeat.ai-permission/v1', organism: null, workspaces: {}, history: [] });
const keyOf = (orgId: string) => `${PREFIX}${orgId}`;

function parse(v: unknown): AiPermissionRecord {
  const r = v as Partial<AiPermissionRecord> | null | undefined;
  if (!r || typeof r !== 'object') return EMPTY();
  return { type: 'aimeat.ai-permission/v1', organism: r.organism ?? null, workspaces: { ...(r.workspaces ?? {}) }, history: [...(r.history ?? [])] };
}

export async function readAiPermission(storage: Pick<Storage, 'getMemory'>, orgId: string): Promise<AiPermissionRecord> {
  return parse((await storage.getMemory(NS, keyOf(orgId)))?.value);
}

/** Change the record on the version it was read at. `change` may run again; it answers what happened, or null for no change. */
export async function changeAiPermission(
  storage: Storage, orgId: string, change: (live: AiPermissionRecord) => AiPermissionChange[] | null,
): Promise<AiPermissionRecord> {
  return updateRecord(storage, NS, keyOf(orgId), parse, cur => {
    const next: AiPermissionRecord = structuredClone(cur);
    const events = change(next);
    if (!events) return UNCHANGED;
    next.history = [...events, ...next.history].slice(0, HISTORY_KEPT);
    return next;
  }, { tag: 'ai-permission' });
}

/** Past its last day: the permission has ended and nobody has written a new one. */
export function hasEnded(rule: Pick<AiPermissionRule, 'until'>, now: number = Date.now()): boolean {
  return !!rule.until && new Date(now).toISOString().slice(0, 10) > rule.until;
}

/** Whether a rule that names programs lets this one in. "claude" covers "claude-code" too: a customer allows a product, not one of its apps. */
export function namesProgram(programs: readonly string[], program: string): boolean {
  return program !== '' && programs.some(p => program === p || program.startsWith(`${p}-`));
}

export type PermissionPlace = 'workspace' | 'organism';

/** The rule that decides in one place. `allow` is what holds today: an ended permission is `none`. */
export interface LiveRule { rule: AiPermissionRule; from: PermissionPlace; ws: string | null; allow: AiAllow; ended: boolean }

export function ruleAt(record: AiPermissionRecord, ws: string | null, now?: number): LiveRule | null {
  const own = ws && Object.hasOwn(record.workspaces, ws) ? record.workspaces[ws] : undefined;
  const rule = own ?? record.organism;
  if (!rule) return null;
  const ended = hasEnded(rule, now);
  return { rule, from: own ? 'workspace' : 'organism', ws: own ? ws : null, allow: ended ? 'none' : rule.allow, ended };
}

/** Every organism that has a record, a page at a time (the hourly sweep, the operator's count, erasure). */
export async function allAiPermissions(storage: Storage): Promise<{ orgId: string; record: AiPermissionRecord }[]> {
  const out: { orgId: string; record: AiPermissionRecord }[] = [];
  for (let after: { key: string; ownerGaii: string } | undefined; ;) {
    const { items } = await storage.listAllMemory({ ownerPrefix: NS, prefix: PREFIX, limit: PAGE, after });
    for (const row of items) if (row.ownerGaii === NS) out.push({ orgId: row.key.slice(PREFIX.length), record: parse(row.value) });
    if (items.length < PAGE) return out;
    after = items.at(-1);
  }
}

/** The organism is deleted: its record goes, and the versions the store kept of it. */
export async function forgetAiPermission(storage: Storage, orgId: string): Promise<void> {
  await storage.bulkDeleteMemory([{ ownerGaii: NS, key: keyOf(orgId) }]);
  await storage.pruneMemoryHistory(NS, keyOf(orgId), 0);
}

/** A workspace is deleted, or without `ws` every one of them: their own rules go with them. */
export async function forgetWorkspacePermission(storage: Storage, orgId: string, ws?: string): Promise<void> {
  const gone = (id: string | null) => id !== null && (ws === undefined || id === ws);
  if (!Object.keys((await readAiPermission(storage, orgId)).workspaces).some(gone)) return;
  await changeAiPermission(storage, orgId, live => {
    const own = Object.keys(live.workspaces).filter(gone);
    if (!own.length) return null;
    for (const id of own) delete live.workspaces[id];
    live.history = live.history.filter(h => !gone(h.ws));
    return [];
  });
}

/** An erased account's name leaves every record it wrote in. Answers how many records changed (team/erasure.ts). */
export async function renameInAiPermissions(storage: Storage, rename: <T>(value: T) => T): Promise<number> {
  let changed = 0;
  for (const { orgId, record } of await allAiPermissions(storage)) {
    if (JSON.stringify(rename(record)) === JSON.stringify(record)) continue;
    await updateRecord(storage, NS, keyOf(orgId), parse, live => rename(live), { tag: 'ai-permission' });
    await storage.pruneMemoryHistory(NS, keyOf(orgId), 0);
    changed++;
  }
  return changed;
}
