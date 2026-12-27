/**
 * @file src/services/sso/scim-agents.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The SCIM resource type Agent: the read-only list of this node's agents that a
 *   security tool reads with a connection's SCIM token (routes/scim-agents.ts). A resource type
 *   that is not User or Group is declared as RFC 7643 says: a ResourceType entry (section 6) that
 *   names its endpoint and its schema, and a Schema entry (section 7) that lists every attribute.
 *   SCIMMY's own classes build both, coerce each entry against the schema, and apply the filter,
 *   the attribute selection, the sort and the paging of RFC 7644 section 3.4.2.
 *
 *   THE SCHEMA ID. `urn:ietf:params:scim:schemas:extension:aimeat:2.0:Agent`: the organisation name
 *   in the name part, as RFC 7643 section 10 allows. The core namespace is for schemas an RFC
 *   defines, and no RFC defines an agent yet. The attribute names follow the IETF draft
 *   draft-abbey-scim-agent-extension-00 where the meaning is the same (name, displayName, active,
 *   agentType, subject, owners, entitlements), so a tool written for a later standard reads most of
 *   an entry unchanged.
 *
 *   WHAT AN ENTRY CARRIES. Names and codes: the agent's identifier, its display name, its account,
 *   its permission words, its mode, the AI tool it last spoke from, and whether it is stopped. Never
 *   the description, a key, a webhook address or anything the agent stored.
 *
 *   NOT IN SCIMMY'S REGISTRY. A resource declared there is served to every connection, in
 *   /ResourceTypes, /Schemas, /.search and /Bulk, whatever the setting says. The list is off by
 *   default (`sso.scim_agent_list`), so the type is built here and the route adds it to the
 *   discovery answers only while the list is on.
 *
 *   THE CONNECTION'S OWN PEOPLE. As the User resource shows a connection only the accounts it
 *   manages (OwnerRecord.managedBy, services/sso/scim-users.ts), this list shows only the agents of those
 *   accounts: one organisation's directory never reads another's agents on a shared node. The list
 *   stays the operator's to switch on.
 * @structure AGENT_SCHEMA_ID · scimAgentId · agentResourceType · agentSchema · readScimAgents ·
 *   scimAgentExample · managedOwners · noteAgentListRead · agentListLastRead
 * @usage
 *   const list = await readScimAgents(ctx, basepath, req.query);        // a ListResponse
 *   const one = await readScimAgents(ctx, basepath, req.query, id);     // one entry, or a 404 error
 * @version-history
 *   v1.1.2 — 2026-12-06 — The list reads the agents of each managed account (loadOwnerAgents), and the
 *     managed accounts through scim-users.ts managedOwnerRecords, not the node's whole agent table.
 *   v1.1.1 — 2026-12-06 — Moved from src/services/scim-agents.ts into the sso domain folder; nothing else changed.
 *   v1.1.0 — 2026-12-06 — Only the agents of the accounts the connection manages, in the list, one
 *     entry and the operator page's example: every connection read every account's agents.
 *   v1.0.0 — 2026-12-05 — Initial (wish-agentit-n-kyviin-tunnistuspalveluun-ja-siemiin).
 */
import SCIMMY from 'scimmy';
import type { AgentRecord, OwnerRecord } from '../../storage/types/identity.js';
import { managedOwnerRecords, type ScimContext } from './scim-users.js';
import { loadOwnerAgents } from '../owner-scope/owner-identity.js';
import { ownerGhiiOf, parseGaiiLoose } from '../../utils/gaii.js';

export const AGENT_SCHEMA_ID = 'urn:ietf:params:scim:schemas:extension:aimeat:2.0:Agent';
export const AGENT_ENDPOINT = '/Agents';
const AGENT_DESCRIPTION = 'An AI agent that acts in the name of one account on this node. Read only.';

// process-local: each process remembers when a connection's token last read the list through it;
// a second process answers from its own reads.
const lastRead = new Map<string, string>();

/** A connection's token read the list now. */
export function noteAgentListRead(connectionId: string): void {
  lastRead.set(connectionId, new Date().toISOString());
}

/** When a connection's token last read the list through this process, or null. */
export function agentListLastRead(connectionId: string): string | null {
  return lastRead.get(connectionId) ?? null;
}

/** Results in one page when the client names no count, and the most one page holds. */
const PAGE_DEFAULT = 100;
const PAGE_MAX = 500;

const A = SCIMMY.Types.Attribute;
/** Every attribute is the node's to state: read only, outbound. */
const out = (description: string, more: Record<string, unknown> = {}) => ({ direction: 'out', mutable: false, description, ...more });

const definition = new SCIMMY.Types.SchemaDefinition('Agent', AGENT_SCHEMA_ID, AGENT_DESCRIPTION, [
  new A('string', 'name', out('The agent\'s identifier on this node, <agent>#<account>@<node>. Unique on the node. The security events of the kind agent name the agent with it.', { required: true, uniqueness: 'server', caseExact: true }) as never),
  new A('string', 'displayName', out('The name people see for the agent.') as never),
  new A('boolean', 'active', out('False while the agent is stopped or its account is closed: it starts no new work.') as never),
  new A('string', 'agentType', out('How the agent runs: autonomous, interactive, task-runner, coordinator or workstation.') as never),
  new A('string', 'subject', out('The subject of the tokens this node issues to the agent.', { caseExact: true }) as never),
  new A('complex', 'owners', out('The account the agent acts for. One entry.', { multiValued: true }) as never, [
    new A('string', 'value', out('The account name. It is the id of the User resource when this connection manages the account.') as never),
    new A('reference', '$ref', out('The User resource of the account, given when this connection manages it.', { referenceTypes: ['User'] }) as never),
    new A('string', 'display', out('The account\'s identifier on this node, <account>@<node>.') as never),
  ]),
  new A('complex', 'entitlements', out('The permission words the agent holds. The word * is every permission.', { multiValued: true }) as never, [
    new A('string', 'value', out('One permission word, such as memory:read.') as never),
    new A('string', 'type', out('Always "scope".') as never),
  ]),
  new A('string', 'client', out('The AI tool the agent last spoke from over MCP, as the tool named itself.') as never),
  new A('string', 'platform', out('The platform the agent reported.') as never),
  new A('string', 'runMode', out('spawn or resident, when the agent has one.') as never),
  new A('string', 'clearance', out('The highest classification label the agent may read, when it has a limit.') as never),
  new A('string', 'registeredBy', out('Who asked for the agent: an account name or another agent\'s identifier.') as never),
  new A('dateTime', 'lastSeen', out('When the agent last called this node.') as never),
  new A('dateTime', 'stoppedAt', out('When the agent was stopped, while it is stopped.') as never),
  new A('string', 'stoppedBy', out('Who stopped it.') as never),
]);

/**
 * The id of an agent's entry: its identifier with the `#` written as a dot, so the id is safe in a
 * path as it stands (`research-helper.alice@node`). An agent name holds no dot, so the first dot is
 * always that separator.
 */
export function scimAgentId(gaii: string): string {
  return gaii.replace('#', '.');
}

const iso = (value: string | null | undefined): string | undefined => {
  if (!value) return undefined;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? undefined : at.toISOString();
};

/** One agent as the plain object the schema coerces. `base` is the connection's SCIM base path. */
function toScimAgent(agent: AgentRecord, owner: OwnerRecord | undefined, connectionId: string, base: string): Record<string, unknown> {
  const scopes = agent.defaultScopes ?? [];
  const managed = owner?.managedBy === connectionId;
  const created = iso(agent.createdAt);
  return {
    id: scimAgentId(agent.gaii),
    name: agent.gaii,
    ...(agent.displayName ? { displayName: agent.displayName } : {}),
    active: !agent.stoppedAt && !owner?.disabledAt,
    ...(agent.mode ? { agentType: agent.mode } : {}),
    subject: agent.gaii,
    owners: [{
      value: agent.owner,
      display: ownerGhiiOf(agent.gaii),
      ...(managed ? { $ref: `${base}/Users/${agent.owner}` } : {}),
    }],
    ...(scopes.length ? { entitlements: scopes.map(value => ({ value, type: 'scope' })) } : {}),
    ...(agent.mcpClient ? { client: agent.mcpClient } : {}),
    ...(agent.platform ? { platform: agent.platform } : {}),
    ...(agent.runMode ? { runMode: agent.runMode } : {}),
    ...(agent.clearance ? { clearance: agent.clearance } : {}),
    // An account name is stored bare; the entry gives the full identifier, as the events do.
    ...(agent.registeredBy ? { registeredBy: agent.registeredBy.includes('@') ? agent.registeredBy : `${agent.registeredBy}@${parseGaiiLoose(agent.gaii).node}` } : {}),
    ...(iso(agent.lastSeen) ? { lastSeen: iso(agent.lastSeen) } : {}),
    ...(agent.stoppedAt && iso(agent.stoppedAt) ? { stoppedAt: iso(agent.stoppedAt), ...(agent.stoppedBy ? { stoppedBy: agent.stoppedBy } : {}) } : {}),
    ...(created ? { meta: { created } } : {}),
  };
}

/** The ResourceType entry (RFC 7643 section 6) under the connection's base path. */
export function agentResourceType(base: string): unknown {
  return new SCIMMY.Schemas.ResourceType(
    { id: 'Agent', name: 'Agent', endpoint: AGENT_ENDPOINT, description: AGENT_DESCRIPTION, schema: AGENT_SCHEMA_ID } as never,
    `${base}/ResourceTypes`,
  );
}

/** The Schema entry (RFC 7643 section 7) under the connection's base path. */
export function agentSchema(base: string): unknown {
  return definition.describe(`${base}/Schemas`);
}

type Query = Record<string, unknown>;

/** `startIndex` and `count` arrive as text; RFC 7644 section 3.4.2.4 reads a value below its floor as the floor. */
function paging(query: Query): Query {
  const number = (raw: unknown): number | undefined => {
    const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
    return Number.isFinite(n) ? Math.trunc(n) : undefined;
  };
  const startIndex = number(query.startIndex);
  const count = number(query.count);
  return {
    ...query,
    startIndex: Math.max(startIndex ?? 1, 1),
    count: Math.min(Math.max(count ?? PAGE_DEFAULT, 0), PAGE_MAX),
  };
}

/**
 * The agent list, or one entry. The agents of the accounts this connection manages, in the order of their identifiers so
 * that pages are stable; then the client's filter, attribute selection, sort and paging. Throws a
 * SCIMMY error (400 for a filter it cannot read, 404 for an id that names no agent), which the route
 * sends in the SCIM error shape.
 */
export async function readScimAgents(ctx: ScimContext, base: string, query: Query, id?: string): Promise<unknown> {
  // SCIMMY's base resource reads the query the way it does for User: the filter, the attribute
  // selection and the constraints, with its own errors for a value it cannot read.
  const Base = SCIMMY.Types.Resource as unknown as new (...args: unknown[]) => {
    filter?: { match(values: Query[]): Query[] };
    attributes?: unknown;
    constraints?: { startIndex?: number; count?: number; sortBy?: string; sortOrder?: string };
  };
  const request = id ? new Base(id, query) : new Base(paging(query));

  const owners = await managedOwners(ctx.storage, ctx.conn.id);
  const agents = (await agentsOf(ctx.storage, owners))
    .sort((a, b) => (a.gaii < b.gaii ? -1 : a.gaii > b.gaii ? 1 : 0))
    .map(a => toScimAgent(a, owners.get(a.owner), ctx.conn.id, base));
  const matched = request.filter ? request.filter.match(agents) : agents;
  const coerce = (entry: Query): unknown =>
    definition.coerce(entry, 'out', `${base}${AGENT_ENDPOINT}`, request.attributes as never);

  if (id) {
    const one = matched[0];
    if (!one) throw new SCIMMY.Types.Error(404, null as never, `Resource ${id} not found`);
    return coerce(one);
  }
  // SCIMMY sorts; the page is cut here, because its own cut answers the first page for a startIndex
  // past the end, where RFC 7644 section 3.4.2.4 gives an empty page with the total.
  const { startIndex = 1, count = PAGE_DEFAULT, sortBy, sortOrder } = request.constraints ?? {};
  const sorted = new SCIMMY.Messages.ListResponse(matched.map(coerce) as never, {
    ...(sortBy ? { sortBy, ...(sortOrder ? { sortOrder } : {}) } : {}), startIndex: 1, count: Math.max(matched.length, 1),
  } as never) as unknown as { schemas: string[]; Resources: unknown[] };
  const page = sorted.Resources.slice(startIndex - 1, startIndex - 1 + count);
  return { schemas: sorted.schemas, totalResults: matched.length, startIndex, itemsPerPage: page.length, Resources: page };
}

/** One entry as the connection's list gives it, for the operator's page: its first agent, or none. */
export async function scimAgentExample(ctx: Omit<ScimContext, 'conn'>, connectionId: string, base: string): Promise<{ entry: unknown; total: number }> {
  const owners = await managedOwners(ctx.storage, connectionId);
  const all = await agentsOf(ctx.storage, owners);
  const first = [...all].sort((a, b) => (a.gaii < b.gaii ? -1 : a.gaii > b.gaii ? 1 : 0))[0];
  if (!first) return { entry: null, total: 0 };
  return {
    entry: definition.coerce(toScimAgent(first, owners.get(first.owner), connectionId, base), 'out', `${base}${AGENT_ENDPOINT}`),
    total: all.length,
  };
}

/**
 * The accounts this connection manages (OwnerRecord.managedBy), by name: the same fence the user
 * list keeps (services/sso/scim-users.ts), so a connection's directory reads only its own people's agents.
 */
async function managedOwners(storage: ScimContext['storage'], connectionId: string): Promise<Map<string, OwnerRecord>> {
  return new Map((await managedOwnerRecords(storage, connectionId)).map(o => [o.name, o] as const));
}

/** The agents of the managed accounts, read per account (not the node's whole agent table). */
async function agentsOf(storage: ScimContext['storage'], owners: Map<string, OwnerRecord>): Promise<AgentRecord[]> {
  const out: AgentRecord[] = [];
  for (const name of owners.keys()) out.push(...(await loadOwnerAgents(storage, name)));
  return out;
}
