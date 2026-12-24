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
 * @structure TeamMatter · ReadMatter · isOpenMatter · latestRecords · withoutHeld · matterById ·
 *   identityOf · mayReadPlace · TeamMatters · teamMatters
 * @version-history
 *   v1.3.0 — 2026-12-24 — matterById tells a withheld record from one that is not there; mayReadPlace.
 *   v1.2.0 — 2026-12-24 — isOpenMatter: a work on its way to another team is no open matter of its own.
 *   v1.1.0 — 2026-12-24 — A matter carries when it was first written (`created`).
 *   v1.0.0 — 2026-12-24 — Initial; latestRecords moved from prompt.ts and now carries the id and the time.
 */
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { canReadWorkspace } from '../access-guard.js';
import type { CallerContext } from '../caller-context.js';
import { memoryTarget } from '../classification/labels.js';
import type { ContentReader } from '../classification/reader.js';
import { loadWorkspaceContent } from '../workspace/content.js';
import { riskReaderOfContent } from '../content/risk-read.js';
import { heldRecords } from '../content/risk-titles.js';
import type { TeamRecord } from './record.js';

/** `at`: the latest change. `created`: when the matter was first written, in any of its copies. */
export interface TeamMatter { id: string; at: string; created: string; value: Record<string, unknown> }
/** A matter with the stored record it was read from. */
export type ReadMatter = TeamMatter & { rec: MemoryRecord };

/** Whether a matter is open in its own team: not done, and not on its way to another team (handovers.ts). */
export const isOpenMatter = (v: Record<string, unknown>): boolean => (v.status ?? 'open') === 'open' && !v.to;

/** The newest value of each record under `prefix` (`.latest` over `.draft` over the bare key), newest first. */
export function latestRecords(rows: MemoryRecord[], prefix: string): ReadMatter[] {
  const rank = (key: string) => (key.endsWith('.latest') ? 3 : key.endsWith('.draft') ? 2 : 1);
  const best = new Map<string, { rank: number; at: string; rec: MemoryRecord }>();
  const first = new Map<string, string>();
  for (const r of rows) {
    if (!r.key.startsWith(prefix) || !r.value || typeof r.value !== 'object') continue;
    const id = r.key.slice(prefix.length).replace(/\.(latest|draft)$/, '');
    if (!id || id.includes('.')) continue;
    const k = rank(r.key);
    const made = r.createdAt || r.updatedAt || '';
    if (made && (!first.has(id) || made < first.get(id)!)) first.set(id, made);
    if ((best.get(id)?.rank ?? 0) < k) best.set(id, { rank: k, at: r.updatedAt ?? '', rec: r });
  }
  return [...best.entries()].map(([id, v]) => ({ id, at: v.at, created: first.get(id) ?? v.at, value: v.rec.value as Record<string, unknown>, rec: v.rec })).sort((a, b) => b.at.localeCompare(a.at));
}

/** The matters this reader gets the words of: one held from an AI for its content risk marks is left out. */
export async function withoutHeld(deps: { storage: Storage; config: AimeatConfig }, reader: ContentReader, matters: ReadMatter[]): Promise<TeamMatter[]> {
  const held = await heldRecords(deps, riskReaderOfContent(reader), matters.map(m => m.rec));
  return matters.filter(m => !held.has(m.rec)).map(({ id, at, created, value }) => ({ id, at, created, value }));
}

/**
 * One matter by its id: what is stored, and what this reader gets of it. `shown` is null when the record is
 * withheld from them, which an act must not take for a record that is not there: it would write over it.
 * `stored` decides such an act and never goes into an answer. The caller has settled the right to ask.
 */
export async function matterById(deps: { storage: Storage; config: AimeatConfig }, reader: ContentReader, prefix: string, id: string): Promise<{ stored: TeamMatter | null; shown: TeamMatter | null }> {
  const { items } = await deps.storage.listAllMemory({ prefix: `${prefix}${id}`, limit: 1000, excludeVersionRows: true });
  const only = (rows: MemoryRecord[]) => latestRecords(rows, prefix).filter(m => m.id === id);
  const shown = await withoutHeld(deps, reader, only(await reader.show(items, r => memoryTarget(r.ownerGaii, r.key))));
  return { stored: only(items)[0] ?? null, shown: shown[0] ?? null };
}

/** The person a read is made for: the principal, the account name and the account's full identity. */
export interface TeamReaderIdentity { sub: string; ownerName: string; accessorGaii: string }

export const identityOf = (caller: CallerContext): TeamReaderIdentity => ({ sub: caller.principal, ownerName: caller.owner, accessorGaii: caller.ownerGhii });

/** Whether they may read that workspace of their own team: the node's one workspace read rule. Membership alone does not open it. */
export async function mayReadPlace(deps: { storage: Storage; config: AimeatConfig }, who: TeamReaderIdentity, orgId: string, ws: string): Promise<boolean> {
  const organism = await deps.storage.getOrganism(orgId);
  return !!organism && canReadWorkspace(deps.storage, deps.config, organism, who.sub, who.ownerName, who.accessorGaii, ws);
}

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
  const [d, i, w] = await Promise.all([decisions, items, waiting].map(list => withoutHeld(deps, reader, list)));
  return { decisions: d, items: i, waiting: w };
}
