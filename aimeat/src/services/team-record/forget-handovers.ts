/**
 * @file forget-handovers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Takes a deleted team out of the handed-over work of other teams.
 * @structure Value · itemsPrefix · backHome · forgetHandovers
 * @usage import { Value } from '../team-record/forget-handovers.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from team/handovers.ts unchanged (folder boundaries, phase 4).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { readTeamRecord, updateTeamRecord, type TeamRecord } from './record.js';

export type Value = Record<string, unknown>;

export const itemsPrefix = (orgId: string, team: TeamRecord) => `organism.${orgId}.w.${team.workspaces.shared}.shared.items.`;

/** The item as an open matter of its own team again. */
export const backHome = (v: Value): Value => { const { to: _to, checks: _checks, ...rest } = v; void _to; void _checks; return { ...rest, status: 'open' }; };

/**
 * A team was deleted. What it had sent leaves the teams that received it, and what others had sent to it and
 * it did not finish is an open matter of their own again. `team` was read before the deletion.
 */
export async function forgetHandovers(storage: Storage, config: AimeatConfig, orgId: string, team: Pick<TeamRecord, 'sentTo' | 'incoming'>): Promise<void> {
  for (const target of team.sentTo ?? []) {
    if (!(await readTeamRecord(storage, target))?.incoming?.some(e => e.organism_id === orgId)) continue;
    await updateTeamRecord(storage, config, target, t => { t.incoming = t.incoming?.filter(e => e.organism_id !== orgId); });
  }
  for (const e of (team.incoming ?? []).filter(x => !x.done_at)) {
    const from = await readTeamRecord(storage, e.organism_id);
    if (!from) continue;
    const { items } = await storage.listAllMemory({ prefix: `${itemsPrefix(e.organism_id, from)}${e.item}`, limit: 1000, excludeVersionRows: true });
    for (const row of items) {
      const v = row.value as Value | null;
      if ((v?.to as { handover?: unknown } | undefined)?.handover !== e.id) continue;
      await storage.setMemoryIfVersion({ ...row, value: backHome(v!), version: (row.version ?? 1) + 1, updatedAt: new Date().toISOString() }, row.version ?? 1);
    }
  }
}
