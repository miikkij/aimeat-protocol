/**
 * @file src/services/workflow/team-registry.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which member's engine keyspace holds a workspace workflow. A workspace workflow is a
 *   record in its workspace, and the engine runs the copy that was installed under the member who
 *   published it. This index answers "who holds it and under which id" for a workflow named by
 *   organism, workspace and id. It is kept under the node's own principal, because the workspace
 *   record is writable by every member: a holder read from that record would let a member point a
 *   workflow's routes at another person's runs.
 * @structure teamRef · installedIdOf · readTeamEntry · listTeamEntries · listOrganismEntries · readAllTeamEntries · setTeamEntry ·
 *   claimTeamEntry · sameInstall · markTeamStopped · removeTeamEntry · readTeamDrafts · noteTeamDraft · clearTeamDraft · forgetTeamHolder
 * @usage import { readTeamEntry, installedIdOf } from './team-registry.js';
 * @version-history
 *   v1.3.0 -- 2026-12-23 -- claimTeamEntry writes a publish's entry over the one it read, so of two publishes at once one
 *     holds the workflow (F-4696a070b8), and keeps the earlier holders, whose runs stay in their keyspaces;
 *     markTeamStopped is the mark of a copy whose holder no longer reads the workspace (F-37fd79ebfb). Security review portion 40.
 *   v1.2.0 -- 2026-12-23 -- forgetTeamHolder: an erased account stayed in both indexes (security review portion 39, F-3af283db3b).
 *   v1.1.0 -- 2026-12-05 -- The drafts index (which workspace holds a draft that waits for a publish) and readAllTeamEntries.
 *   v1.0.0 -- 2026-12-05 -- Initial.
 */
import { createHash } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { localAccountName } from '../../utils/gaii.js';

/** One record under `system@<node>`: every installed workspace workflow of the node, by its reference. */
const TEAM_INDEX_KEY = 'workflows.team';

const systemGhiiFor = (nodeId: string): string => `system@${nodeId}`;

export interface TeamEntry {
  /** The member whose keyspace holds the installed definition and its runs. */
  holderGhii: string;
  /** The id the engine knows it by, in that member's keyspace. */
  installedId: string;
  /** The published version of the workspace record that is installed. */
  version: number;
  at: string;
  /**
   * The GHIIs of the members who held it before, newest first: a publish by another member leaves the earlier
   * holder's runs in that member's keyspace. Absent on an entry written before 2026-12-23.
   */
  earlier?: string[];
  /** Set while the holder no longer reads the workspace, once its managers are told (team-holder.ts). */
  stoppedAt?: string;
}

/** How many earlier holders an entry keeps. */
export const EARLIER_HOLDERS_MAX = 20;

type TeamIndex = Record<string, TeamEntry>;

const parseIndex = (v: unknown): TeamIndex => (v && typeof v === 'object' && !Array.isArray(v) ? { ...(v as TeamIndex) } : {});

/** The reference of a workspace workflow in the index. None of the three parts holds a slash. */
export const teamRef = (organism: string, ws: string, id: string): string => `${organism}/${ws}/${id}`;

/** The longest id a workspace workflow takes, so that its installed id stays a valid workflow id. */
export const TEAM_ID_MAX = 80;

/**
 * The id of the installed copy in the holder's keyspace. It differs from the workspace id so that it
 * never collides with a personal workflow of the holder or with a workflow of the same id in another
 * workspace, and it is the same whoever publishes.
 */
export function installedIdOf(organism: string, ws: string, id: string): string {
  const where = createHash('sha256').update(`${organism}:${ws}`).digest('hex').slice(0, 8);
  return `ws-${where}-${id}`;
}

export async function readTeamEntry(storage: Storage, nodeId: string, organism: string, ws: string, id: string): Promise<TeamEntry | null> {
  const rec = await storage.getMemory(systemGhiiFor(nodeId), TEAM_INDEX_KEY);
  const index = parseIndex(rec?.value);
  const ref = teamRef(organism, ws, id);
  return Object.hasOwn(index, ref) ? index[ref]! : null;
}

/** The installed workflows of one workspace. */
export async function listTeamEntries(storage: Storage, nodeId: string, organism: string, ws: string): Promise<Array<TeamEntry & { id: string }>> {
  const rec = await storage.getMemory(systemGhiiFor(nodeId), TEAM_INDEX_KEY);
  const head = `${organism}/${ws}/`;
  return Object.entries(parseIndex(rec?.value))
    .filter(([ref]) => ref.startsWith(head))
    .map(([ref, entry]) => ({ ...entry, id: ref.slice(head.length) }));
}

/** The installed workflows of every workspace of one organism. */
export async function listOrganismEntries(storage: Storage, nodeId: string, organism: string): Promise<Array<TeamEntry & { ws: string; id: string }>> {
  return Object.entries(await readAllTeamEntries(storage, nodeId)).filter(([ref]) => ref.startsWith(`${organism}/`))
    .map(([ref, entry]) => { const [, ws = '', ...rest] = ref.split('/'); return { ...entry, ws, id: rest.join('/') }; });
}

export async function setTeamEntry(storage: Storage, nodeId: string, organism: string, ws: string, id: string, entry: TeamEntry): Promise<void> {
  const ref = teamRef(organism, ws, id);
  await updateRecord(storage, systemGhiiFor(nodeId), TEAM_INDEX_KEY, parseIndex, cur => ({ ...cur, [ref]: entry }), { tag: 'workflow-index' });
}

/** Whether two reads of an entry name the same install. */
export const sameInstall = (a: TeamEntry | null, b: TeamEntry | null): boolean =>
  (a?.holderGhii ?? '') === (b?.holderGhii ?? '') && (a?.version ?? 0) === (b?.version ?? 0) && (a?.at ?? '') === (b?.at ?? '');

/**
 * Write the entry of a publish over the one the publish read (`prior`, null when there was none). When another
 * publish or a delete changed it meanwhile nothing is written, and `current` is what it says now. The earlier
 * holders go along, with the one this entry replaces.
 */
export async function claimTeamEntry(
  storage: Storage, nodeId: string, organism: string, ws: string, id: string,
  entry: Pick<TeamEntry, 'holderGhii' | 'installedId' | 'version' | 'at'>, prior: TeamEntry | null,
): Promise<{ ok: true } | { ok: false; current: TeamEntry | null }> {
  const ref = teamRef(organism, ws, id);
  let lost: TeamEntry | null | undefined;
  await updateRecord(storage, systemGhiiFor(nodeId), TEAM_INDEX_KEY, parseIndex, cur => {
    const now = Object.hasOwn(cur, ref) ? cur[ref]! : null;
    lost = sameInstall(now, prior) ? undefined : now;
    if (lost !== undefined) return UNCHANGED;
    const earlier = [...new Set([...(now && now.holderGhii !== entry.holderGhii ? [now.holderGhii] : []), ...(now?.earlier ?? [])])]
      .filter(h => h !== entry.holderGhii).slice(0, EARLIER_HOLDERS_MAX);
    return { ...cur, [ref]: { ...entry, ...(earlier.length ? { earlier } : {}) } };
  }, { tag: 'workflow-index' });
  return lost === undefined ? { ok: true } : { ok: false, current: lost };
}

/**
 * Mark that the installed copy stopped because its holder no longer reads the workspace (`at`), or take the
 * mark off (null). Answers whether this call changed it, so its managers are told once.
 */
export async function markTeamStopped(storage: Storage, nodeId: string, organism: string, ws: string, id: string, holderGhii: string, at: string | null): Promise<boolean> {
  const ref = teamRef(organism, ws, id);
  let changed = false;
  await updateRecord(storage, systemGhiiFor(nodeId), TEAM_INDEX_KEY, parseIndex, cur => {
    const now = Object.hasOwn(cur, ref) ? cur[ref]! : null;
    changed = !!now && now.holderGhii === holderGhii && !!now.stoppedAt !== !!at;
    if (!changed) return UNCHANGED;
    const next: TeamEntry = { ...now! };
    if (at) next.stoppedAt = at; else delete next.stoppedAt;
    return { ...cur, [ref]: next };
  }, { tag: 'workflow-index' });
  return changed;
}

/** Every installed workspace workflow of the node, by reference `<organism>/<ws>/<id>`. */
export async function readAllTeamEntries(storage: Storage, nodeId: string): Promise<Record<string, TeamEntry>> {
  return parseIndex((await storage.getMemory(systemGhiiFor(nodeId), TEAM_INDEX_KEY))?.value);
}

/**
 * The drafts that wait for a publish, by the same reference: who drafted and when. A draft is a
 * workspace record like any other, and this second index only says where one is, so the page that
 * lists a member's workspaces with workflows finds a workspace that holds nothing but a draft.
 */
const TEAM_DRAFTS_KEY = 'workflows.team.drafts';
/** `by` is absent when the account that wrote the draft was erased. */
export interface TeamDraftNote { by?: string; at: string }
type DraftIndex = Record<string, TeamDraftNote>;
const parseDrafts = (v: unknown): DraftIndex => (v && typeof v === 'object' && !Array.isArray(v) ? { ...(v as DraftIndex) } : {});

export async function readTeamDrafts(storage: Storage, nodeId: string): Promise<DraftIndex> {
  return parseDrafts((await storage.getMemory(systemGhiiFor(nodeId), TEAM_DRAFTS_KEY))?.value);
}

export async function noteTeamDraft(storage: Storage, nodeId: string, organism: string, ws: string, id: string, by: string): Promise<void> {
  const ref = teamRef(organism, ws, id);
  await updateRecord(storage, systemGhiiFor(nodeId), TEAM_DRAFTS_KEY, parseDrafts, cur => ({ ...cur, [ref]: { by, at: new Date().toISOString() } }), { tag: 'workflow-index' });
}

export async function clearTeamDraft(storage: Storage, nodeId: string, organism: string, ws: string, id: string): Promise<void> {
  const ref = teamRef(organism, ws, id);
  await updateRecord(storage, systemGhiiFor(nodeId), TEAM_DRAFTS_KEY, parseDrafts, cur => {
    if (!Object.hasOwn(cur, ref)) return UNCHANGED;
    const next = { ...cur };
    delete next[ref];
    return next;
  }, { tag: 'workflow-index' });
}

/**
 * An erased account in both indexes. Its installed copies went with its keyspace, so their entries go;
 * the workspace records stay, and another member may publish them again. A draft is the workspace's
 * record too, so its note stays and loses the name, as an entry another member holds loses it from its
 * earlier holders. Answers in how many of the two the account was.
 */
export async function forgetTeamHolder(storage: Storage, nodeId: string, holderGhii: string): Promise<number> {
  const name = localAccountName(holderGhii);
  let held = false;
  let drafted = false;
  await updateRecord(storage, systemGhiiFor(nodeId), TEAM_INDEX_KEY, parseIndex, cur => {
    held = Object.values(cur).some(e => e.holderGhii === holderGhii || e.earlier?.includes(holderGhii));
    if (!held) return UNCHANGED;
    return Object.fromEntries(Object.entries(cur).filter(([, e]) => e.holderGhii !== holderGhii).map(([ref, e]) => {
      if (!e.earlier?.includes(holderGhii)) return [ref, e];
      const { earlier, ...rest } = e;
      const left = earlier.filter(h => h !== holderGhii);
      return [ref, { ...rest, ...(left.length ? { earlier: left } : {}) }];
    }));
  }, { tag: 'workflow-index' });
  await updateRecord(storage, systemGhiiFor(nodeId), TEAM_DRAFTS_KEY, parseDrafts, cur => {
    drafted = Object.values(cur).some(d => d.by === name);
    return drafted ? Object.fromEntries(Object.entries(cur).map(([ref, d]) => [ref, d.by === name ? { at: d.at } : d])) : UNCHANGED;
  }, { tag: 'workflow-index' });
  return Number(held) + Number(drafted);
}

export async function removeTeamEntry(storage: Storage, nodeId: string, organism: string, ws: string, id: string): Promise<void> {
  const ref = teamRef(organism, ws, id);
  await updateRecord(storage, systemGhiiFor(nodeId), TEAM_INDEX_KEY, parseIndex, cur => {
    if (!Object.hasOwn(cur, ref)) return UNCHANGED;
    const next = { ...cur };
    delete next[ref];
    return next;
  }, { tag: 'workflow-index' });
}
