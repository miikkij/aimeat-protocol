/**
 * @file src/services/sso/internal/scim-groups.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The SCIM Group resource handlers: how a directory's groups arrive on this node through
 *   an SSO connection's SCIM endpoint (/v1/scim/v2/:id/Groups). SCIMMY carries the protocol (schema,
 *   filter grammar, PATCH semantics, response and error shapes); this file keeps the groups
 *   (services/sso-record/directory-groups.ts) and tells the bound organism that they changed
 *   (services/organism-groups/groups-directory.ts onDirectoryChanged), which applies the organism's mode.
 *
 *   THE RULES:
 *   - The fence: a connection reads and writes ONLY its own directory groups; another connection's
 *     group answers 404, as a user of another connection does (scim-users.ts).
 *   - A member value counts only when it is an account this connection manages (owner.managedBy is
 *     the connection's id; the SCIM id of a user is its account name, scim-users.ts toScimUser). A
 *     value that is not is left out and the push still succeeds: a directory sends a group's members
 *     before or after it provisions them, and a member it never provisioned here is not ours to keep.
 *   - Uniqueness: a create whose displayName or externalId another group of the connection holds is
 *     answered 409 uniqueness, so a repeated POST does not make a twin.
 *   - Limits (directory-groups.ts): at most 500 groups per connection and 5000 members per group; a
 *     push past one is answered 400 invalidValue with the limit in its detail, which the directory's
 *     provisioning log shows.
 *   - DELETE removes the directory group. A group of an organism linked to it stays, with no members,
 *     until a person deletes or unlinks it.
 * @structure declareScimGroups() (from scim-users.ts declareScimResources)
 * @usage declareScimGroups(); // once, inside declareScimResources
 * @version-history
 *   v1.0.1 -- 2026-12-15 -- A push naming more member values than a group may hold is answered 400
 *     invalidValue before any account is read; the accounts were read one per value first (F-675b678e4c).
 *   v1.0.0 -- 2026-12-05 -- Initial (moved from services/scim-groups.ts into services/sso/ before main).
 */
import { randomUUID } from 'node:crypto';
import SCIMMY from 'scimmy';
import type { AimeatConfig } from '../../../config.js';
import type { Storage, SsoConnectionRecord } from '../../../storage/interface.js';
import { readDirectoryGroups, updateDirectoryGroups, DirectoryLimitError, DIRECTORY_GROUP_MEMBERS_MAX, type DirectoryGroup } from '../../sso-record/directory-groups.js';
import { onDirectoryChanged } from '../../organism-groups/groups-directory.js';
import { UNCHANGED } from '../../record-cas.js';
import { logger } from '../../../utils/logger.js';

/** What every handler receives, the same shape as scim-users.ts ScimContext (declared here so the two files import in one direction). */
interface ScimContext { storage: Storage; config: AimeatConfig; conn: SsoConnectionRecord }

const scimError = (status: number, scimType: string | null, message: string) =>
  new SCIMMY.Types.Error(status, scimType as never, message);

/** The SCIM view of one directory group. */
function toScimGroup(g: DirectoryGroup): Record<string, unknown> {
  return {
    id: g.id,
    displayName: g.displayName,
    ...(g.externalId ? { externalId: g.externalId } : {}),
    members: g.members.map(value => ({ value, type: 'User' })),
    meta: { created: g.createdAt, lastModified: g.updatedAt },
  };
}

/** Anything leaving a handler is a SCIM error, as in scim-users.ts asScimError. */
function asScimError(err: unknown): never {
  if (err instanceof SCIMMY.Types.Error) throw err;
  if (err instanceof DirectoryLimitError) throw scimError(400, 'invalidValue', err.message);
  logger.error('SCIM group handler failed', { error: String(err) });
  throw scimError(500, null, 'Provisioning failed on this node');
}

/** The member values of a payload that are accounts this connection manages; the rest are left out. */
async function managedMembers(ctx: ScimContext, data: Record<string, unknown>): Promise<string[]> {
  const list = Array.isArray(data.members) ? data.members : [];
  const values = [...new Set(list.map(m => (m && typeof m === 'object' ? (m as { value?: unknown }).value : undefined))
    .filter((v): v is string => typeof v === 'string' && v.length > 0 && v.length <= 100))];
  // The member limit before the account reads: one request may not make the node read more accounts
  // than a group may hold (F-675b678e4c). The same answer as the limit inside updateDirectoryGroups.
  if (values.length > DIRECTORY_GROUP_MEMBERS_MAX) {
    throw new DirectoryLimitError(`A group holds at most ${DIRECTORY_GROUP_MEMBERS_MAX} members on this node; this one names ${values.length}.`);
  }
  const out: string[] = [];
  for (const v of values) {
    if ((await ctx.storage.getOwner(v))?.managedBy === ctx.conn.id) out.push(v);
  }
  if (out.length < values.length) {
    logger.info('SCIM group push named members this connection does not manage; they were left out', { connection: ctx.conn.id, left_out: values.length - out.length });
  }
  return out;
}

/** CREATE and UPDATE (PUT and an applied PATCH alike). */
async function writeGroup(ctx: ScimContext, id: string | undefined, data: Record<string, unknown>): Promise<Record<string, unknown>> {
  const displayName = typeof data.displayName === 'string' ? data.displayName.trim() : '';
  if (!displayName) throw scimError(400, 'invalidValue', 'displayName is required');
  if (displayName.length > 256) throw scimError(400, 'invalidValue', 'displayName is at most 256 characters');
  const externalId = typeof data.externalId === 'string' && data.externalId ? data.externalId.slice(0, 256) : undefined;
  const members = await managedMembers(ctx, data);
  const now = new Date().toISOString();
  let written = null as DirectoryGroup | null;
  let created = undefined as DirectoryGroup | undefined;
  await updateDirectoryGroups(ctx.storage, ctx.config.nodeId, ctx.conn, groups => {
    if (id) {
      const cur = groups[id];
      if (!cur) throw scimError(404, null, `Group ${id} not found`);
      const next: DirectoryGroup = { ...cur, displayName, members, updatedAt: now };
      if (externalId) next.externalId = externalId; else delete next.externalId;
      written = next;
      return { ...groups, [id]: next };
    }
    const twin = Object.values(groups).find(g => g.displayName === displayName || (externalId && g.externalId === externalId));
    if (twin) throw scimError(409, 'uniqueness', `Group "${displayName}" already exists`);
    const fresh: DirectoryGroup = { id: randomUUID(), displayName, ...(externalId ? { externalId } : {}), members, createdAt: now, updatedAt: now };
    written = fresh;
    created = fresh;
    return { ...groups, [fresh.id]: fresh };
  });
  await onDirectoryChanged({ storage: ctx.storage, config: ctx.config }, ctx.conn, { ...(created ? { created } : {}) });
  return toScimGroup(written!);
}

/** Every directory group of this connection, in SCIM shape. */
async function scimGroupsOf(ctx: ScimContext): Promise<Record<string, unknown>[]> {
  return Object.values(await readDirectoryGroups(ctx.storage, ctx.config.nodeId, ctx.conn))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(toScimGroup);
}

/** The resource SCIMMY reads: `filter` when the request carries one (SCIMMY leaves filtering to the handler). */
interface ScimResource { id?: string; filter?: { match: (values: unknown[]) => unknown[] } }

/** Declare the SCIM Group resource on SCIMMY's process-wide singleton. Called once, by declareScimResources. */
export function declareScimGroups(): void {
  SCIMMY.Resources.declare(SCIMMY.Resources.Group)
    .ingress((async (resource: ScimResource, data: unknown, ctx: unknown) => {
      try {
        return await writeGroup(ctx as ScimContext, resource.id, data as Record<string, unknown>);
      } catch (err) {
        asScimError(err);
      }
    }) as never)
    .egress((async (resource: ScimResource, ctx: unknown) => {
      const all = await scimGroupsOf(ctx as ScimContext);
      if (resource.id) {
        const one = all.find(g => g.id === resource.id);
        if (!one) throw scimError(404, null, `Group ${resource.id} not found`);
        return [one];
      }
      return resource.filter ? resource.filter.match(all) : all;
    }) as never)
    .degress(async (resource: ScimResource, ctx: unknown) => {
      const context = ctx as ScimContext;
      try {
        let found = false;
        await updateDirectoryGroups(context.storage, context.config.nodeId, context.conn, groups => {
          found = !!resource.id && Object.hasOwn(groups, resource.id);
          if (!found) return UNCHANGED;
          const next = { ...groups };
          delete next[resource.id!];
          return next;
        });
        if (!found) throw scimError(404, null, `Group ${resource.id} not found`);
        await onDirectoryChanged({ storage: context.storage, config: context.config }, context.conn, {});
        logger.info('SCIM deleted a directory group; a group of the organism linked to it stays without members', { connection: context.conn.id, group: resource.id });
      } catch (err) {
        asScimError(err);
      }
    });
}
