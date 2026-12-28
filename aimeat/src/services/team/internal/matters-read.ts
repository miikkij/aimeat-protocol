/**
 * @file src/services/team/internal/matters-read.ts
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
 * @structure TeamMatter · ReadMatter · isOpenMatter · sameAccount · latestRecords · withoutHeld · matterById ·
 *   forAiOf · HIDDEN · nameableTo · identityOf · mayReadPlace · TeamMatters · teamMatters
 * @version-history
 *   v1.5.0 — 2026-12-28 — nameableTo asks the permission to use AI of the record's place too (Jouni, 2026-12-28).
 *   v1.4.2 — 2026-12-26 — labelledForAi is a part of forAiOf only: the copied prompt asks forAiOf too.
 *   v1.4.1 — 2026-12-26 — labelledForAi: the label's part of forAiOf, for the copied prompt; teamMatters says
 *     how many matters were held from its reader.
 *   v1.4.0 — 2026-12-26 — forAiOf and nameableTo: what the node itself may put into words that an AI of
 *     this person reads. sameAccount: one account, however its name is written. A matter carries its record
 *     (security review portion 80: F-d26ad3ff99, F-385172974b, C8).
 *   v1.3.0 — 2026-12-24 — matterById tells a withheld record from one that is not there; mayReadPlace.
 *   v1.2.0 — 2026-12-24 — isOpenMatter: a work on its way to another team is no open matter of its own.
 *   v1.1.0 — 2026-12-24 — A matter carries when it was first written (`created`).
 *   v1.0.0 — 2026-12-24 — Initial; latestRecords moved from prompt.ts and now carries the id and the time.
 */
import type { Storage, MemoryRecord } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import { localAccountOf } from '../../../utils/gaii.js';
import { canReadWorkspace } from '../../access-guard.js';
import { everyAiMayRead } from '../../ai-permission/in-short.js';
import type { CallerContext } from '../../caller-context.js';
import { containersOf } from '../../classification/containers.js';
import { labelById } from '../../classification/defaults.js';
import { effectiveLabels } from '../../classification/effective.js';
import { memoryTarget, targetId } from '../../classification/labels.js';
import { refusesExternalAi } from '../../classification/levels.js';
import { scopeOrganism } from '../../classification/policy.js';
import { activePolicies, readerFor, type ContentReader } from '../../classification/reader.js';
import { loadWorkspaceContent } from '../../workspace-read/content.js';
import { riskReaderOfContent } from '../../content/risk-read.js';
import { heldRecords } from '../../content/risk-titles.js';
import type { TeamRecord } from '../../team-record/record.js';

/**
 * `at`: the latest change. `created`: when the matter was first written, in any of its copies. `rec`: the
 * record it was read from, for a decision about who wrote it or who may read it; never put into an answer.
 */
export interface TeamMatter { id: string; at: string; created: string; value: Record<string, unknown>; rec?: MemoryRecord }
/** A matter with the stored record it was read from. */
export type ReadMatter = TeamMatter & { rec: MemoryRecord };

/** Whether a matter is open in its own team: not done, and not on its way to another team (handovers.ts). */
export const isOpenMatter = (v: Record<string, unknown>): boolean => (v.status ?? 'open') === 'open' && !v.to;

/** Whether what somebody wrote as a person (`alice`, `Alice`, `alice@this-node`) names this account. */
export const sameAccount = (written: unknown, account: string): boolean =>
  typeof written === 'string' && written !== '' && (localAccountOf(written) ?? written).trim().toLowerCase() === account.toLowerCase();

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
  return matters.filter(m => !held.has(m.rec));
}

/**
 * Which of these records' words the node may write into a text that this person gives to their own AI, or
 * that an AI of theirs reads as the node's own words: not one held from them for its content risk marks,
 * and not one whose label hides it from AI or refuses a model elsewhere. Asked for words that leave their
 * record, where no later read decides any more. Which AI program may have the material is a separate rule,
 * which a prompt says in words (ai-permission/in-short.ts). The caller has settled that the person reads them.
 */
export async function forAiOf(deps: { storage: Storage; config: AimeatConfig }, account: string, records: readonly MemoryRecord[]): Promise<ReadonlySet<MemoryRecord>> {
  const ghii = `${account}@${deps.config.nodeId}`;
  const held = await heldRecords(deps, { principal: ghii, ownerGhii: ghii, inPerson: false }, records);
  return labelledForAi(deps, records.filter(r => !held.has(r)));
}

/**
 * The part of forAiOf that a label decides: the records whose label neither hides them from AI nor refuses
 * a model elsewhere.
 */
async function labelledForAi(deps: { storage: Storage; config: AimeatConfig }, records: readonly MemoryRecord[]): Promise<ReadonlySet<MemoryRecord>> {
  const rest = records.map(rec => ({ rec, target: memoryTarget(rec.ownerGaii, rec.key) }));
  const hidden = new Set<MemoryRecord>();
  for (const [scope, policy] of await activePolicies(deps, rest.map(r => r.target.scope))) {
    const here = rest.filter(r => r.target.scope === scope);
    const labels = await effectiveLabels(deps.storage, policy, here.map(r => r.target));
    for (const { rec, target } of here) {
      const label = labelById(policy, labels.get(targetId(target))?.label) ?? labelById(policy, policy.defaultLabel);
      if (label?.aiVisibility === 'hidden' || refusesExternalAi(label)) hidden.add(rec);
    }
  }
  return new Set(rest.map(r => r.rec).filter(r => !hidden.has(r)));
}

/** What a notice says in place of words that this person, or an AI of theirs, does not get. */
export const HIDDEN = '…';

/**
 * The records a notice to this person may name: the ones they may read, and an AI of theirs too, because it
 * reads their notices. Whichever AI that is: a record of a place whose rule leaves some AI out is not named.
 */
export async function nameableTo(deps: { storage: Storage; config: AimeatConfig }, account: string, records: readonly MemoryRecord[]): Promise<MemoryRecord[]> {
  const shown = await readerFor(deps, { sub: account, owner: account, roles: ['owner'] }).show(records, r => memoryTarget(r.ownerGaii, r.key));
  const free = await forAiOf(deps, account, shown);
  const open = new Map<string, boolean>();
  const named: MemoryRecord[] = [];
  for (const r of shown) {
    if (!free.has(r)) continue;
    const target = memoryTarget(r.ownerGaii, r.key);
    const orgId = scopeOrganism(target.scope);
    const ws = containersOf(target).find(c => c.from === 'workspace')?.target.key ?? null;
    const place = `${orgId} ${ws}`;
    if (!open.has(place)) open.set(place, !orgId || await everyAiMayRead(deps.storage, deps.config, orgId, ws));
    if (open.get(place)) named.push(r);
  }
  return named;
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

/** `held`: how many decisions and open matters were kept back from an AI reader for their risk marks. */
export interface TeamMatters { decisions: TeamMatter[]; items: TeamMatter[]; waiting: TeamMatter[]; held?: number }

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
  const openIn = (list: TeamMatter[]) => list.filter(m => isOpenMatter(m.value)).length;
  return { decisions: d, items: i, waiting: w, held: decisions.length - d.length + openIn(items) - openIn(i) };
}
