/**
 * @file src/services/team/tools-store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which app each team uses, one record per team and app, and the state of an app that
 *   follows from them: none while no team uses it, a team's tool from the first team on, everyone's
 *   when a unit takes it into use for all its teams.
 *
 *   WHY ONE RECORD PER PAIR. The state of one app is asked for a whole list of apps at once, across
 *   teams the reader is not in. One read by prefix answers that; a list inside each team's own record
 *   would read every team of the node. The records are in a namespace no account signs in as, so no
 *   memory route writes them. The app is named by its stable id, so a move to another owner keeps it.
 * @structure ToolUse · ToolState · AppUse · usesOfTeam · writeUse · dropUse · appUse · stateOf ·
 *   forgetTeamTools · forgetAppUse · renameInUses
 * @version-history
 *   2026-12-25 — readUses pages by the last row read (security review portion 59, F-bc9dc1a667).
 *   v1.0.0 — 2026-12-24 — Initial (wish-yhden-tekem-st-ty-kalusta-tulee-kaikkien-ty-kalu).
 */
import type { Storage } from '../../storage/interface.js';
import type { AppIdentityRow } from '../../storage/types/app-identity.js';
import { UNCHANGED, updateRecord } from '../record-cas.js';
import { readTeamRecord } from './record.js';

const NS = 'team-tools';
const PREFIX = 'teamtool.';
const PAGE = 1000;

export interface ToolUse {
  organism_id: string;
  app_id: string;
  by: string;
  at: string;
  /** What the team uses it for, in a sentence. */
  note?: string;
  /** Set by a unit's lead: every team of the unit uses it. */
  everyone?: { by: string; at: string };
}

export type ToolState = 'none' | 'team' | 'everyone';

/** The teams that use one app, the teams of a unit that took it into use for all of them included, and those units. */
export interface AppUse { app: AppIdentityRow; teams: string[]; everyone: string[] }

const keyOf = (orgId: string, appId: string) => `${PREFIX}${orgId}.${appId}`;

function asUse(v: unknown): ToolUse | null {
  const u = v as Partial<ToolUse> | null;
  return u && typeof u === 'object' && typeof u.organism_id === 'string' && typeof u.app_id === 'string' ? u as ToolUse : null;
}

async function readUses(storage: Storage, prefix: string): Promise<ToolUse[]> {
  const out: ToolUse[] = [];
  for (let after: { key: string; ownerGaii: string } | undefined; ;) {
    const { items } = await storage.listAllMemory({ ownerPrefix: NS, prefix, limit: PAGE, after });
    for (const row of items) {
      const use = row.ownerGaii === NS ? asUse(row.value) : null;
      if (use) out.push(use);
    }
    if (items.length < PAGE) return out;
    after = items.at(-1);
  }
}

/** What one team uses, the latest first. */
export async function usesOfTeam(storage: Storage, orgId: string): Promise<ToolUse[]> {
  return (await readUses(storage, `${PREFIX}${orgId}.`)).sort((a, b) => b.at.localeCompare(a.at));
}

/** Write one use on the version it was read at. `change` gets the live record, or null when there is none. */
export async function writeUse(storage: Storage, orgId: string, appId: string, change: (live: ToolUse | null) => ToolUse): Promise<ToolUse> {
  return (await updateRecord<ToolUse | null>(storage, NS, keyOf(orgId, appId), asUse, change, { tag: 'team-tool' }))!;
}

export async function dropUse(storage: Storage, orgId: string, appId: string): Promise<void> {
  const key = keyOf(orgId, appId);
  await storage.bulkDeleteMemory([{ ownerGaii: NS, key }]);
  await storage.pruneMemoryHistory(NS, key, 0);
}

/**
 * Every app some team uses, by its owner and file name. A team that is archived counts no more, and an
 * app that is gone is left out. A unit is read only when it took an app into use for all its teams.
 */
export async function appUse(storage: Storage): Promise<Map<string, AppUse>> {
  const uses = await readUses(storage, PREFIX);
  if (!uses.length) return new Map();
  const units = [...new Set(uses.filter(u => u.everyone).map(u => u.organism_id))];
  const partsOf = new Map(await Promise.all(units.map(async id => {
    const parts = (await readTeamRecord(storage, id))?.parts ?? [];
    return [id, parts.filter(p => p.state === 'active').map(p => p.organism_id)] as const;
  })));
  const live = new Set<string>();
  await Promise.all([...new Set([...uses.map(u => u.organism_id), ...[...partsOf.values()].flat()])].map(async id => {
    const org = await storage.getOrganism(id);
    if (org && !org.archived) live.add(id);
  }));
  const byApp = new Map<string, ToolUse[]>();
  for (const u of uses) if (live.has(u.organism_id)) byApp.set(u.app_id, [...(byApp.get(u.app_id) ?? []), u]);
  const out = new Map<string, AppUse>();
  await Promise.all([...byApp].map(async ([appId, rows]) => {
    const app = await storage.getAppIdentity(appId);
    if (!app) return;
    const teams = rows.flatMap(r => [r.organism_id, ...(r.everyone ? (partsOf.get(r.organism_id) ?? []).filter(id => live.has(id)) : [])]);
    out.set(useKey(app.ownerGhii, app.filename), {
      app, teams: [...new Set(teams)], everyone: rows.filter(r => r.everyone).map(r => r.organism_id),
    });
  }));
  return out;
}

export const useKey = (ownerGhii: string, filename: string) => `${ownerGhii} ${filename}`;

export function stateOf(use: AppUse | undefined): ToolState {
  if (!use?.teams.length) return 'none';
  return use.everyone.length ? 'everyone' : 'team';
}

/** The team is deleted: what it used goes too. */
export async function forgetTeamTools(storage: Storage, orgId: string): Promise<void> {
  for (const u of await usesOfTeam(storage, orgId)) await dropUse(storage, orgId, u.app_id);
}

/** An erased account's name leaves every use. Returns how many records changed (team/erasure.ts). */
export async function renameInUses(storage: Storage, rename: (use: ToolUse) => ToolUse): Promise<number> {
  const same = (a: ToolUse, b: ToolUse): boolean => JSON.stringify(a) === JSON.stringify(b);
  let changed = 0;
  for (const u of await readUses(storage, PREFIX)) {
    if (same(rename(u), u)) continue;
    await updateRecord<ToolUse | null>(storage, NS, keyOf(u.organism_id, u.app_id), asUse, live => (live ? rename(live) : UNCHANGED), { tag: 'team-tool' });
    changed++;
  }
  return changed;
}

/** The app is deleted: no team uses it any more. */
export async function forgetAppUse(storage: Storage, appId: string): Promise<void> {
  for (const u of await readUses(storage, PREFIX)) if (u.app_id === appId) await dropUse(storage, u.organism_id, appId);
}
