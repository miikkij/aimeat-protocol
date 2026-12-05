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
 * @structure teamRef · installedIdOf · readTeamEntry · listTeamEntries · setTeamEntry · removeTeamEntry
 * @usage import { readTeamEntry, installedIdOf } from './team-registry.js';
 * @version-history
 *   v1.0.0 -- 2026-12-05 -- Initial.
 */
import { createHash } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';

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
}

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

export async function setTeamEntry(storage: Storage, nodeId: string, organism: string, ws: string, id: string, entry: TeamEntry): Promise<void> {
  const ref = teamRef(organism, ws, id);
  await updateRecord(storage, systemGhiiFor(nodeId), TEAM_INDEX_KEY, parseIndex, cur => ({ ...cur, [ref]: entry }), { tag: 'workflow-index' });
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
