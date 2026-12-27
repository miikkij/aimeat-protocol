/**
 * @file src/services/ai-permission/ending.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The end of a permission to use AI on an organism's material. The permission stops by
 *   itself (record.ts hasEnded, read at every use); this hourly sweep only tells the managers: once two
 *   weeks before the last day, so there is time to ask for a new one, and once when it has passed.
 *
 *   The mark is written on the record's version before anybody is told, so two processes never tell twice.
 * @structure ENDING_NOTICE_DAYS · sweepPermissionEnds · schedulePermissionSweep
 * @usage schedulePermissionSweep({ storage, config });   // server-bootstrap/service-init.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (wish-asiakkaan-lupa-ohjaa-teko-ly).
 */
import type { OrganismRecord, Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { logger } from '../../utils/logger.js';
import { managesByMembership } from '../access-guard.js';
import { notify } from '../notify.js';
import { claimedSweep } from '../process-lease.js';
import { listWorkspaces } from '../place/workspace-list.js';
import { allAiPermissions, changeAiPermission, hasEnded, type AiPermissionRecord, type AiPermissionRule } from '../ai-permission-record/record.js';
import { permissionPath } from './service.js';

/** How many days before the last day the managers are told. */
export const ENDING_NOTICE_DAYS = 14;
const DAY_MS = 86_400_000;

type Told = 'reminded' | 'ended_told';
interface Due { ws: string | null; until: string; told: Told }

/** What a rule's managers have to be told now, or null. */
function dueOf(rule: AiPermissionRule, now: number): Told | null {
  if (!rule.until || rule.allow === 'none') return null;
  if (hasEnded(rule, now)) return rule.ended_told === rule.until ? null : 'ended_told';
  const near = hasEnded(rule, now + ENDING_NOTICE_DAYS * DAY_MS);
  return near && rule.reminded !== rule.until ? 'reminded' : null;
}

const rulesOf = (r: AiPermissionRecord): [string | null, AiPermissionRule][] =>
  [...(r.organism ? [[null, r.organism] as [null, AiPermissionRule]] : []), ...Object.entries(r.workspaces)];

async function tell(storage: Storage, config: AimeatConfig, organism: OrganismRecord, due: Due, place: string): Promise<void> {
  const key = due.told === 'reminded' ? 'ai_permission_ending' : 'ai_permission_ended';
  const title = due.told === 'reminded' ? `${place}: the permission to use AI ends on ${due.until}` : `${place}: the permission to use AI ended on ${due.until}`;
  for (const m of await storage.listMembers(organism.id, { status: 'active' })) {
    if (!managesByMembership(m)) continue;
    await notify(storage, `${m.ghii}@${config.nodeId}`, {
      type: key, title, link: permissionPath(organism.id), i18n: { key, vars: { place, date: due.until } }, existingAccountOnly: true,
    });
  }
}

async function sweepOne(storage: Storage, config: AimeatConfig, orgId: string, record: AiPermissionRecord, now: number): Promise<number> {
  if (!rulesOf(record).some(([, rule]) => dueOf(rule, now))) return 0;
  const organism = await storage.getOrganism(orgId);
  if (!organism || organism.archived) return 0;
  let due: Due[] = [];
  await changeAiPermission(storage, orgId, live => {
    due = [];
    for (const [ws, rule] of rulesOf(live)) {
      const told = dueOf(rule, now);
      if (!told) continue;
      rule[told] = rule.until!;
      due.push({ ws, until: rule.until!, told });
    }
    return due.length ? [] : null;
  });
  const names = due.some(d => d.ws) ? new Map((await listWorkspaces(storage, orgId)).map(w => [w.id, w.name || w.id])) : new Map<string, string>();
  for (const d of due) await tell(storage, config, organism, d, d.ws ? `${organism.name} / ${names.get(d.ws) ?? d.ws}` : organism.name);
  return due.length;
}

/** Every permission with an end date: tell what is near and what has passed. Never throws per organism. */
export async function sweepPermissionEnds(storage: Storage, config: AimeatConfig, now = Date.now()): Promise<{ told: number }> {
  let told = 0;
  for (const { orgId, record } of await allAiPermissions(storage)) {
    try { told += await sweepOne(storage, config, orgId, record, now); }
    catch (err) { logger.warn('ai-permission: the end sweep failed for one organism', { orgId, error: String(err) }); }
  }
  return { told };
}

export function schedulePermissionSweep({ storage, config }: { storage: Storage; config: AimeatConfig }): void {
  const HOUR_MS = 3_600_000;
  const run = claimedSweep(storage, config, 'ai-permission-ends', HOUR_MS, () => {
    sweepPermissionEnds(storage, config).catch(err => logger.warn('ai-permission: the end sweep failed', { error: String(err) }));
  });
  setTimeout(run, 55_000);
  // process-local: nothing; each process ticks, and claimedSweep lets one of them run the sweep.
  setInterval(run, HOUR_MS);
}
