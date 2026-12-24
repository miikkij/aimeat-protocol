/**
 * @file src/services/team/matters-read.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What one person may read of a team's own records: its decisions, its open matters and
 *   what waits for a person, newest first. Each workspace is read through loadWorkspaceContent with the
 *   person's own reader, so a record above their clearance is never in the answer. A record held from an
 *   AI for its content risk marks is left out of what that AI gets (services/content/risk-titles.ts).
 *
 *   Used by whatever compares with the team's records or quotes them: the prompt for an AI without a
 *   connection (prompt.ts), the proposals (proposals.ts) and the message that starts the work
 *   (start-message.ts).
 * @structure TeamMatter · latestRecords · TeamMatters · teamMatters
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial; latestRecords moved from prompt.ts and now carries the id and the time.
 */
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { ContentReader } from '../classification/reader.js';
import { loadWorkspaceContent } from '../workspace/content.js';
import { riskReaderOfContent } from '../content/risk-read.js';
import { heldRecords } from '../content/risk-titles.js';
import type { TeamRecord } from './record.js';

export interface TeamMatter { id: string; at: string; value: Record<string, unknown> }
/** A matter with the stored record it was read from. */
type ReadMatter = TeamMatter & { rec: MemoryRecord };

/** The newest value of each record under `prefix` (`.latest` over `.draft` over the bare key), newest first. */
export function latestRecords(rows: MemoryRecord[], prefix: string): ReadMatter[] {
  const rank = (key: string) => (key.endsWith('.latest') ? 3 : key.endsWith('.draft') ? 2 : 1);
  const best = new Map<string, { rank: number; at: string; rec: MemoryRecord }>();
  for (const r of rows) {
    if (!r.key.startsWith(prefix) || !r.value || typeof r.value !== 'object') continue;
    const id = r.key.slice(prefix.length).replace(/\.(latest|draft)$/, '');
    if (!id || id.includes('.')) continue;
    const k = rank(r.key);
    if ((best.get(id)?.rank ?? 0) < k) best.set(id, { rank: k, at: r.updatedAt ?? '', rec: r });
  }
  return [...best.entries()].map(([id, v]) => ({ id, at: v.at, value: v.rec.value as Record<string, unknown>, rec: v.rec })).sort((a, b) => b.at.localeCompare(a.at));
}

/** The person a read is made for: the principal, the account name and the account's full identity. */
export interface TeamReaderIdentity { sub: string; ownerName: string; accessorGaii: string }

export interface TeamMatters { decisions: TeamMatter[]; items: TeamMatter[]; waiting: TeamMatter[] }

export async function teamMatters(
  deps: { storage: Storage; config: AimeatConfig }, reader: ContentReader, who: TeamReaderIdentity,
  orgId: string, workspaces: TeamRecord['workspaces'],
): Promise<TeamMatters> {
  const read = async (ws: string, namespace: string): Promise<ReadMatter[]> => {
    const got = await loadWorkspaceContent(deps, reader, who, { organismId: orgId, ws });
    return got.ok ? latestRecords(got.items, `organism.${orgId}.w.${ws}.${namespace}.`) : [];
  };
  const [decisions, items, waiting] = await Promise.all([
    read(workspaces.decisions, 'shared.decisions'), read(workspaces.shared, 'shared.items'), read(workspaces.waiting, 'shared.waiting'),
  ]);
  const held = await heldRecords(deps, riskReaderOfContent(reader), [...decisions, ...items, ...waiting].map(m => m.rec));
  const given = (matters: ReadMatter[]): TeamMatter[] => matters.filter(m => !held.has(m.rec)).map(({ id, at, value }) => ({ id, at, value }));
  return { decisions: given(decisions), items: given(items), waiting: given(waiting) };
}
