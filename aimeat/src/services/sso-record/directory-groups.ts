/**
 * @file src/services/sso-record/directory-groups.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The groups an organisation's directory pushes through an SSO connection's SCIM
 *   endpoint (services/sso/internal/scim-groups.ts writes them; services/organism-groups/groups.ts and
 *   groups-directory.ts read them for the organism the connection is bound to).
 *
 *   STORAGE. One memory record per connection under the node's own principal (`system@<node>`), key
 *   `sso.directory-groups.<connection>`, as the workspace workflow index is kept
 *   (services/workflow/team-registry.ts): no member or owner can write it, only the connection's
 *   SCIM token through the SCIM route. The value is `{ connection, connection_created_at, groups:
 *   { <id>: DirectoryGroup } }`. `connection_created_at` ties the record to the connection that
 *   wrote it: a connection deleted and made again with the same id reads an empty directory and does
 *   not inherit the old one's groups. Every write is on the record's version (record-cas.ts
 *   updateRecord).
 *
 *   LIMITS. The value is one memory record, so it stays under the value limit (1024 kB by default):
 *   at most DIRECTORY_GROUPS_MAX groups per connection, DIRECTORY_GROUP_MEMBERS_MAX members per
 *   group, and the whole record at most DIRECTORY_RECORD_MAX_BYTES as JSON. A write that would pass
 *   one of them is refused with a DirectoryLimitError, which the SCIM handler answers as a SCIM error
 *   the directory logs.
 *
 *   MEMBERS. A member value is the SCIM id of a user, which is the account name (scim-users.ts
 *   toScimUser). Only an account the connection manages (owner.managedBy) is stored; scim-groups.ts
 *   decides that before it writes.
 * @structure DirectoryGroup · DIRECTORY_GROUPS_MAX · DIRECTORY_GROUP_MEMBERS_MAX · DIRECTORY_RECORD_MAX_BYTES ·
 *   DirectoryLimitError · directoryKey · readDirectoryGroups · updateDirectoryGroups · deleteDirectoryGroups ·
 *   forgetInDirectoryGroups · boundConnections
 * @usage const groups = await readDirectoryGroups(storage, nodeId, conn);
 * @version-history
 *   v1.2.0 -- 2026-12-05 -- forgetInDirectoryGroups pages the directory records; boundConnections reads only the organism's connections (listSsoConnectionsOfOrganism), never the whole table.
 *   v1.1.0 -- 2026-12-05 -- deleteDirectoryGroups: a deleted connection takes its directory groups with it.
 *   v1.0.0 -- 2026-12-05 -- Initial.
 */
import type { Storage, SsoConnectionRecord } from '../../storage/interface.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';

export interface DirectoryGroup {
  /** The SCIM id this node gave the group: a random UUID, unique across connections. */
  id: string;
  displayName: string;
  externalId?: string;
  /** The account names of its members, every one an account the connection manages. */
  members: string[];
  createdAt: string;
  updatedAt: string;
}

export const DIRECTORY_GROUPS_MAX = 500;
export const DIRECTORY_GROUP_MEMBERS_MAX = 5000;
export const DIRECTORY_RECORD_MAX_BYTES = 900 * 1024;

/** A write that would pass one of the limits above. `message` says which, in words a directory log shows. */
export class DirectoryLimitError extends Error {}

interface DirectoryRecord {
  connection: string;
  connection_created_at: string;
  groups: Record<string, DirectoryGroup>;
}

const systemGhiiFor = (nodeId: string): string => `system@${nodeId}`;

/** The memory key of one connection's directory groups, under `system@<node>`. */
export const directoryKey = (connectionId: string): string => `sso.directory-groups.${connectionId}`;

/** The record as stored when it belongs to this connection; an empty one otherwise. */
function parseFor(conn: SsoConnectionRecord) {
  return (v: unknown): DirectoryRecord => {
    const rec = v as Partial<DirectoryRecord> | null;
    const groups = rec && rec.connection === conn.id && rec.connection_created_at === conn.createdAt
      && rec.groups && typeof rec.groups === 'object' && !Array.isArray(rec.groups) ? rec.groups : {};
    return { connection: conn.id, connection_created_at: conn.createdAt, groups: { ...groups } };
  };
}

/** Every directory group of the connection, by id. */
export async function readDirectoryGroups(storage: Storage, nodeId: string, conn: SsoConnectionRecord): Promise<Record<string, DirectoryGroup>> {
  return parseFor(conn)((await storage.getMemory(systemGhiiFor(nodeId), directoryKey(conn.id)))?.value).groups;
}

/**
 * Change the connection's directory groups on the record's version. `mutate` gets the groups by id
 * and answers the new map, or UNCHANGED; it may run more than once. Throws DirectoryLimitError when
 * the result passes a limit, and writes nothing then. Answers the groups as stored.
 */
export async function updateDirectoryGroups(
  storage: Storage, nodeId: string, conn: SsoConnectionRecord,
  mutate: (groups: Record<string, DirectoryGroup>) => Record<string, DirectoryGroup> | typeof UNCHANGED,
): Promise<Record<string, DirectoryGroup>> {
  const out = await updateRecord(storage, systemGhiiFor(nodeId), directoryKey(conn.id), parseFor(conn), cur => {
    const next = mutate({ ...cur.groups });
    if (next === UNCHANGED) return UNCHANGED;
    const list = Object.values(next);
    if (list.length > DIRECTORY_GROUPS_MAX) {
      throw new DirectoryLimitError(`This connection holds at most ${DIRECTORY_GROUPS_MAX} groups on this node.`);
    }
    const big = list.find(g => g.members.length > DIRECTORY_GROUP_MEMBERS_MAX);
    if (big) throw new DirectoryLimitError(`A group holds at most ${DIRECTORY_GROUP_MEMBERS_MAX} members on this node; "${big.displayName}" has ${big.members.length}.`);
    const record: DirectoryRecord = { connection: conn.id, connection_created_at: conn.createdAt, groups: next };
    if (Buffer.byteLength(JSON.stringify(record)) > DIRECTORY_RECORD_MAX_BYTES) {
      throw new DirectoryLimitError(`The groups of this connection would pass ${Math.round(DIRECTORY_RECORD_MAX_BYTES / 1024)} kB on this node. Push fewer groups or fewer members.`);
    }
    return record;
  }, { tag: 'sso-directory-groups' });
  return out.groups;
}

/**
 * Delete one connection's directory groups, when the connection itself is deleted. Nothing else
 * reads them then: a connection made again under the same id starts empty, because the record
 * names the creation time of the connection it belongs to, and its directory pushes its groups
 * again. An organism's linked groups stay; they have no members until a connection fills them.
 */
export async function deleteDirectoryGroups(storage: Storage, nodeId: string, connectionId: string): Promise<void> {
  await storage.deleteMemory(systemGhiiFor(nodeId), directoryKey(connectionId), systemGhiiFor(nodeId));
}

/** How many directory records one page of forgetInDirectoryGroups reads. */
const ERASE_PAGE = 100;

/**
 * Remove an erased account's name from every directory group on this node. It reads the stored
 * directory records page by page (one per connection that ever pushed groups), not the connection
 * table, so a record whose connection is gone is found too, and deleted. Answers how many records
 * it changed.
 */
export async function forgetInDirectoryGroups(storage: Storage, nodeId: string, name: string): Promise<number> {
  const system = systemGhiiFor(nodeId);
  let changed = 0;
  let after: string | undefined;
  for (;;) {
    const page = await storage.listMemory(system, { prefix: directoryKey(''), limit: ERASE_PAGE, ...(after ? { after } : {}) });
    for (const rec of page) {
      const connectionId = rec.key.slice(directoryKey('').length);
      const conn = await storage.getSsoConnection(connectionId);
      if (!conn) {
        await storage.deleteMemory(system, rec.key, system);
        changed++;
        continue;
      }
      let hit = false;
      await updateDirectoryGroups(storage, nodeId, conn, groups => {
        hit = Object.values(groups).some(g => g.members.includes(name));
        if (!hit) return UNCHANGED;
        return Object.fromEntries(Object.entries(groups).map(([id, g]) => [id, g.members.includes(name) ? { ...g, members: g.members.filter(m => m !== name) } : g]));
      });
      if (hit) changed++;
    }
    if (page.length < ERASE_PAGE) return changed;
    after = page[page.length - 1].key;
  }
}

/** The SSO connections bound to this organism, so their directories reach it. */
export async function boundConnections(storage: Storage, organismId: string): Promise<SsoConnectionRecord[]> {
  return storage.listSsoConnectionsOfOrganism(organismId);
}
