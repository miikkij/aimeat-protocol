/**
 * @file src/mcp/mcp-proxy.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description MCP tools for the remote MCP servers this node connects OUT to.
 *
 *   THREE GATEWAY TOOLS, AND THE COUNT NEVER GROWS. list, tools, call — whether the owner attached
 *   one server or twenty. This node already publishes about 340 tools, and a proxy that spilled
 *   every remote tool into that list would make the list the problem. It is the same shape
 *   `aimeat_discover` + `aimeat_invoke` already argue for: twelve tools instead of three hundred,
 *   everything else found rather than carried. Flattening a chosen server into the list WITH its
 *   real schemas is phase 3, per server, because the owner knows which ones they use enough to
 *   spend the list space on.
 *
 *   THEY HOLD NO LOGIC OF THEIR OWN. Each calls the same service function the REST route calls, so
 *   the access check and the metering cannot answer differently on one door than on the other.
 *
 *   WHOSE SERVERS AN AGENT SEES, and this is a phase-1 decision worth stating plainly: an agent
 *   session reaches its OWNER's servers, gated by the `mcp:use` scope. That differs from
 *   connections, where an agent's mailbox is its own and it inherits nothing — and it differs on
 *   purpose. A connected mailbox is the most private thing on this node and an agent starting its
 *   own authorization is the right friction. A remote MCP server is a TOOL the person attached in
 *   order to be able to use it, and the whole point is that the AI they already talk to can reach
 *   it. So the grant is the scope, which the owner hands over deliberately at device authorization.
 *   Phase 2 narrows it further — per server, per tool, with budgets — and until then `mcp:use`
 *   means all of them, which is why it is the scope an owner should think about before granting.
 *
 *   `mcp:manage` is OUTSIDE the wildcard. Attaching a server to somebody's account is a human act:
 *   an agent holding "Full access" still cannot do it.
 * @structure registerMcpProxyTools(mcp, storage, config, agentGaii, scopes)
 * @usage registerMcpProxyTools(mcp, storage, config, () => agentGaii, scopes);
 * @version-history
 *   2026-12-16 — aimeat_mcp_grant_set writes the grant for the server's id and aimeat_mcp_grant_revoke
 *     removes the grant for that server, as their REST twins do (services/mcp-client/grants.ts; security
 *     review portion 21, coherence C3).
 *   2026-12-06 — aimeat_mcp_registry_list `calls` answers the `gateway` of GET
 *     /v1/admin/usage/calls?surface=mcp-remote (the same function and read) and records the read as
 *     that route does; GET /v1/mcp-servers/node/calls is gone.
 *   2026-12-05 — aimeat_mcp_attach takes `node`: the server goes on the node's own list, for the
 *     operator's agent holding operator:admin, and is refused PERSON_REQUIRED while the node takes only
 *     that list. aimeat_mcp_registry_list takes `calls` (with `days`, `limit`): the operator's view of
 *     the calls. aimeat_mcp_list takes
 *     `calls`: the account's own calls.
 *   2026-12-05 — aimeat_mcp_list answers `registry_only`, as GET /v1/mcp-servers does.
 *   2026-11-02 — Personal sign-in on a shared server: aimeat_mcp_attach takes `auth` ('oauth' to sign in
 *     afterwards, 'per-user-oauth' on a group's server so each member signs in with their own
 *     account); aimeat_mcp_authorize starts the caller's own sign-in on such a server; the new
 *     aimeat_mcp_sign_out removes it. aimeat_mcp_list, _tools, _call and the grant tools pass config,
 *     so a group's server is found at all (it was missing from every one of them).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-16 — aimeat_mcp_grant_set stores a grant on a node-wide server (the access check now reads
 *     it for the caller's own owner) and refuses an expires value that is not a date with
 *     INVALID_INPUT, as the REST route does (QA audit F01b-02).
 *   2026-10-15 — aimeat_mcp_grant_set refuses GRANT_NOT_APPLICABLE on a server whose grants nobody
 *     reads (a node-wide one), as PUT /v1/mcp-servers/:id/grants does (feature-list audit #12).
 *   v1.4.0 — 2026-10-09 — aimeat_mcp_authorize hands back the node's confirmation page, where the
 *     owner confirms the sign-in in their own browser, never the far side's address (secrets audit
 *     2026-10-09, chapter 2).
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.3.1 — 2026-09-26 — Attaching to a group hands the service the owner GHII, not a name cut from it,
 *     the same identity POST /v1/mcp-servers/organism hands it (secaudit 2026-09, a0ecb62eafb3).
 *   v1.3.0 — 2026-09-24 — SECURITY (audit A8-1): the registry pair asks the operator:admin word as
 *     well as the account (services/owner-lifecycle.ts resolveOperatorAgentName). The account alone
 *     let any agent of the operator switch a node-wide server off for everybody.
 *   v1.2.0 — 2026-09-24 — Takes the session's scopes, and aimeat_mcp_call hands them to the
 *     chokepoint, which no longer reads a missing list as mcp:use.
 *   v1.1.0 — 2026-09-24 — aimeat_mcp_update, aimeat_mcp_authorize and aimeat_mcp_detach resolve the
 *     server through requireManageableServer, the question their REST twins ask: a node-wide server
 *     is used by the owners it admits and changed by none of them.
 *   v1.0.0 — 2026-09-16 — Phase 1 of the MCP proxy.
 */
import type { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { toolError } from './tool-error.js';
import { ownerGhiiOf } from '../utils/gaii.js';
import { agentSessionCaller } from '../services/caller-context.js';
import { MandateError } from '../services/mandate/types.js';
import { mandateForMcpCall } from '../services/mandate/present.js';
import {
  attachMcpServer, attachOrganismServer, attachNodeServer, listUsableServers, requireUsableServer, detachMcpServer,
  updateMcpServerSettings, listNodeServers, setNodeServerPolicy, findNodeServer,
  requireManageableServer,
} from '../services/mcp-client/registry.js';
import { callRemoteTool, listRemoteTools } from '../services/mcp-client/invoke.js';
import { ownProxiedCalls, nodeGatewayView } from '../services/mcp-client/gateway-view.js';
import { recordOperatorCallsRead } from '../services/usage/calls-read.js';
import { registryOnlyAddRefusal } from '../services/mcp-client/registry-only.js';
import { startMcpOAuth } from '../services/mcp-client/oauth.js';
import {
  listMcpGrants, putMcpGrant, removeMcpGrant, grantCannotNarrow, invalidGrantExpiry, type McpGrant,
} from '../services/mcp-client/grants.js';
import { emitChange } from '../services/event-bus.js';
import { resolveOperatorAgentName, OPERATOR_AGENT_REFUSAL } from '../services/owner/lifecycle.js';
import {
  toPublicMcpServer, takesPersonalSignIn, type McpTransport, type McpServerCredential,
} from '../models/mcp-server-schemas.js';
import { signOutPersonal } from '../services/mcp-client/personal-sign-in.js';
import { applyMcpTemplate } from '../models/mcp-server-templates.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';

type TextResult = { content: { type: 'text'; text: string }[]; isError?: boolean };

export function registerMcpProxyTools(
  mcp: McpServer,
  storage: Storage,
  config: AimeatConfig,
  getAgentGaii: () => string,
  /** What this session holds. aimeat_mcp_call hands it to the chokepoint, which assumes nothing, and
   *  the registry pair asks operator:admin of it at call time. */
  scopes: string[],
): void {
  const ok = (obj: unknown): TextResult => ({ content: [{ type: 'text', text: JSON.stringify(obj) }] });
  const fail = (msg: string): TextResult => ({ content: [{ type: 'text', text: msg }], isError: true });

  /** The human behind this session. An agent's servers are its owner's — see the file header. */
  const ownerGhii = (): string => ownerGhiiOf(getAgentGaii());

  const notFound = (name: string): TextResult => fail(
    // Absent and not-yours answer alike: naming another owner's server must not confirm it exists.
    `There is no server called "${name}" you can use. aimeat_mcp_list shows the ones you have.`,
  );

  /**
   * The server this session may CHANGE, the question the REST write doors ask. A node-wide server
   * shows in aimeat_mcp_list and is still not one of these, so the refusal says why in general terms.
   */
  const manageable = (name: string) => requireManageableServer(storage, ownerGhii(), name, config);
  const notManageable = (name: string): TextResult => toolError('NOT_FOUND',
    `There is no server called "${name}" that you can change. You can change or remove a server `
    + 'attached to your own account or to a group you run; one this node offers is changed by whoever runs the node.',
  );

  // ── Using what is attached ──────────────────────────────────────────────────────────────────

  mcp.registerTool('aimeat_mcp_list', { description: descriptionFor('aimeat_mcp_list'),
    inputSchema: zodShapeFor('aimeat_mcp_list'),
    annotations: annotationsFor('aimeat_mcp_list') },
    async ({ calls, limit }): Promise<TextResult> => ok({
      servers: await listUsableServers(storage, ownerGhii(), config),
      // As GET /v1/mcp-servers: true while the node takes only its operator's servers.
      registry_only: config.mcpRemoteRegistryOnly,
      // As GET /v1/mcp-servers/calls: the person's own calls, when asked for.
      ...(calls ? await ownProxiedCalls(storage, ownerGhii(), { ...(limit ? { limit } : {}), ...(calls === 'stopped' ? { only: 'stopped' as const } : {}) }) : {}),
    }));

  mcp.registerTool('aimeat_mcp_tools', { description: descriptionFor('aimeat_mcp_tools'),
    inputSchema: zodShapeFor('aimeat_mcp_tools'),
    annotations: annotationsFor('aimeat_mcp_tools') },
    async ({ server, refresh }): Promise<TextResult> => {
      const row = await requireUsableServer(storage, ownerGhii(), server, config);
      if (!row) return notFound(server);

      // The cache is the normal answer. Asking the far side on every list would make this tool as
      // slow as the slowest thing anyone attached, and the cache is refreshed on attach, on a
      // timer, and whenever the server itself says its list changed.
      if (!refresh && row.toolCache.length) {
        return ok({ server: row.slug, tools: row.toolCache, listed_at: row.lastListedAt });
      }
      // A server each person signs in to is asked with this person's own sign-in.
      const listed = await listRemoteTools(storage, config, row, takesPersonalSignIn(row) ? ownerGhii() : 'node');
      if (!listed.ok) return fail(listed.message);
      return ok({ server: row.slug, tools: listed.tools, listed_at: new Date().toISOString() });
    });

  mcp.registerTool('aimeat_mcp_call', { description: descriptionFor('aimeat_mcp_call'),
    inputSchema: zodShapeFor('aimeat_mcp_call'),
    annotations: annotationsFor('aimeat_mcp_call') },
    async ({ server, tool, arguments: args, mandate }): Promise<TextResult> => {
      const row = await requireUsableServer(storage, ownerGhii(), server, config);
      if (!row) return notFound(server);

      // A mandate this agent shows to the far side (services/mandate/present.ts): refused before the call.
      let shown: Awaited<ReturnType<typeof mandateForMcpCall>> | null = null;
      if (mandate) {
        try {
          const me = agentSessionCaller(getAgentGaii(), '', scopes, config.nodeId, storage);
          shown = await mandateForMcpCall({ storage, config }, me, mandate, row);
        } catch (err) {
          if (err instanceof MandateError) return toolError(err.code, err.message);
          throw err;
        }
      }
      const result = await callRemoteTool({
        storage, config, server: row, tool, args: args ?? {},
        caller: getAgentGaii(), callerKind: 'agent', scopes,
        ...(shown ? { requestMeta: shown.meta } : {}),
      });
      if (!result.ok) return fail(result.message);
      shown?.landed();
      // isError is carried through rather than flattened: the far side's tool said no, and the
      // caller needs to see that as a refusal from the tool and not as a broken proxy.
      return {
        content: [{ type: 'text', text: JSON.stringify(result.content) }],
        ...(result.isError ? { isError: true } : {}),
      };
    });

  // ── Attaching, which is a human act ─────────────────────────────────────────────────────────
  //
  // These two are gated on `mcp:manage` through TOOL_SCOPES, which createMcpServer applies to every
  // registration, so they are not offered to a session that cannot use them. NOT re-checked here:
  // the explicit guard in connections.ts exists because aimeat_mail_send needs TWO words at once
  // and that map holds one per tool. A second check for a single word would be a second answer to
  // a question already answered, and it hid these two from the surface audit when it was tried —
  // `mcp:manage` sits outside the wildcard, so the audit's `scopes: ['*']` did not carry it.

  mcp.registerTool('aimeat_mcp_attach', { description: descriptionFor('aimeat_mcp_attach'),
    inputSchema: zodShapeFor('aimeat_mcp_attach'),
    annotations: annotationsFor('aimeat_mcp_attach') },
    async (input): Promise<TextResult> => {
      const group = input.organism_id;
      const ws = input.ws;
      // `node`: the node's own list, for everyone with an account here. The operator's act, asked as
      // POST /v1/mcp-servers/node asks it: the account's operator role and the operator:admin word.
      const forNode = input.node === true;
      if (forNode) {
        if (group) return toolError('INVALID_INPUT', "Give node or organism_id, not both: a server is on the node's own list or it is a group's.");
        const operator = await resolveOperatorAgentName(storage, getAgentGaii(), scopes);
        if (!operator) return fail(OPERATOR_AGENT_REFUSAL);
        // While the node takes only its own list, adding to it is a loosening, and this session is an
        // agent's: the operator adds the server in their own session (registry-only.ts).
        const loosening = registryOnlyAddRefusal(config, agentSessionCaller(getAgentGaii(), '', scopes, config.nodeId, storage).auth);
        if (loosening) return toolError(loosening.code, loosening.message);
      }
      // A ready-made server (`template`) fills the address and the sign-in, as on the REST doors.
      const applied = applyMcpTemplate({ ...input }, forNode ? 'node' : group ? 'organism' : 'owner');
      if (!applied.ok) return toolError('UNKNOWN_TEMPLATE', applied.message);
      const a = applied.body as typeof input;
      const { name, url, peer, title, description, transport, token, header, auth } = a;
      if (!name) return toolError('INVALID_INPUT', 'Give the server a short name, or name a template.');
      if (!url && !peer) {
        return fail('Give either the server address, or the id of a peer node as peer.');
      }
      // Each member signing in with their own account belongs to a server many people share.
      if (auth === 'per-user-oauth' && !group && !forNode) {
        return toolError('INVALID_INPUT', "auth 'per-user-oauth' is for a group's server (organism_id): on your own server you are the only one who signs in, so use auth 'oauth'.");
      }
      const signIn = auth === 'per-user-oauth' ? { personalSignIn: true as const }
        : auth === 'oauth' ? { deferCredential: true as const } : {};
      const t: McpTransport = peer
        ? { kind: 'aimeat', peerNodeId: peer }
        : { kind: transport === 'sse' ? 'sse' : 'http', url: url as string };
      const credential: McpServerCredential | undefined = token
        ? { shape: 'static', accessToken: token, ...(header ? { headerName: header } : {}) }
        : undefined;

      // A group server and a personal one are the same act with a different owner, so they share
      // one tool rather than growing a second. The authority check lives in the service, because
      // the answer depends on the organism record and every door would otherwise have to fetch it
      // and get the test right.
      if (forNode) {
        // The service POST /v1/mcp-servers/node calls. Who may use the server is a second, explicit
        // act (aimeat_mcp_registry_set), so a server is never offered to everyone by default.
        const added = await attachNodeServer({
          storage, config,
          createdBy: getAgentGaii(),
          slug: name,
          title: title ?? name,
          ...(description ? { description } : {}),
          transport: t,
          ...(credential ? { credential } : {}),
          ...signIn,
        });
        if (!added.ok) return toolError(added.code, added.message);
        return ok({
          server: added.server,
          tools: added.tools,
          next: `It is on this node's own list, and nobody may use it yet: aimeat_mcp_registry_set with server "${added.server.slug}" and availability 'all-owners' or 'allowlist' decides who.`
            + (auth === 'oauth' || auth === 'per-user-oauth' ? ` It also needs a sign-in: aimeat_mcp_authorize with server "${added.server.id}".` : ''),
        });
      }

      const result = group
        ? await attachOrganismServer({
          storage, config,
          organismId: group,
          ...(ws ? { ws } : {}),
          // The owner GHII, which the organism's rolls are compared against whole, as the REST twin does.
          callerGhii: ownerGhii(),
          createdBy: getAgentGaii(),
          slug: name,
          title: title ?? name,
          ...(description ? { description } : {}),
          transport: t,
          ...(credential ? { credential } : {}),
          ...signIn,
        })
        : await attachMcpServer({
          storage, config,
          ownerGhii: ownerGhii(),
          createdBy: getAgentGaii(),
          slug: name,
          title: title ?? name,
          ...(description ? { description } : {}),
          transport: t,
          ...(credential ? { credential } : {}),
          ...signIn,
        });
      if (!result.ok) return fail(result.message);
      return ok({
        server: result.server,
        tools: result.tools,
        next: auth === 'per-user-oauth'
          ? `Each member signs in with their own account: aimeat_mcp_authorize with server "${result.server.id}" gives the address for the person you act for.`
          : auth === 'oauth'
            ? `Sign in to it next: aimeat_mcp_authorize with server "${result.server.slug}" gives the address to send to the person.`
            : `Call them with aimeat_mcp_call, naming server "${result.server.slug}".`,
      });
    });

  mcp.registerTool('aimeat_mcp_authorize', { description: descriptionFor('aimeat_mcp_authorize'),
    inputSchema: zodShapeFor('aimeat_mcp_authorize'),
    annotations: annotationsFor('aimeat_mcp_authorize') },
    async ({ server, return_url }): Promise<TextResult> => {
      // On a shared server each person signs in to, the sign-in is the person's own and asks the
      // USE question, as POST /v1/mcp-servers/:id/authorize does.
      const usable = await requireUsableServer(storage, ownerGhii(), server, config);
      const personal = !!usable && takesPersonalSignIn(usable);
      // Anywhere else a sign-in writes the credential onto the row, so it is a change like the two tools below.
      const row = personal ? usable : await manageable(server);
      if (!row) return notManageable(server);

      const started = await startMcpOAuth({
        storage, config, server: row, ownerGhii: ownerGhii(),
        startedBy: getAgentGaii(),
        ...(return_url ? { returnUrl: return_url } : {}),
        ...(personal ? { personal: true } : {}),
      });
      if (!started.ok) return fail(started.message);
      // An empty address means the far side needed nobody: a client already registered with a
      // grant in place. Saying so beats handing an agent an address that goes nowhere.
      if (!started.authorizeUrl) {
        return ok({ server: row.slug, connected: true, note: 'That server needed nobody to sign in.' });
      }
      return ok({
        server: row.slug,
        // The node's confirmation page, never the far side's address: the round waits until the
        // owner signs in there and confirms it in their own browser (secrets audit 2026-10-09).
        authorize_url: started.approvalUrl,
        owner_confirms: true,
        personal,
        next: 'Give this address to your owner and wait. They sign in to this node, confirm, and sign in at '
          + 'the server; nothing here can approve it for them, and fetching it yourself does nothing. '
          + (personal ? 'They sign in with their OWN account there, which only they and their agents will use. ' : '')
          + 'Say in one sentence what it is for.',
      });
    });

  mcp.registerTool('aimeat_mcp_sign_out', { description: descriptionFor('aimeat_mcp_sign_out'),
    inputSchema: zodShapeFor('aimeat_mcp_sign_out'),
    annotations: annotationsFor('aimeat_mcp_sign_out') },
    async ({ server }): Promise<TextResult> => {
      const row = await requireUsableServer(storage, ownerGhii(), server, config);
      if (!row) return notFound(server);
      if (!takesPersonalSignIn(row)) {
        return toolError('NOT_PERSONAL', `Nobody signs in to "${row.slug}" with their own account, so there is nothing of yours to remove.`);
      }
      // The same service DELETE /v1/mcp-servers/:id/sign-in calls.
      if (!(await signOutPersonal(storage, row, ownerGhii()))) {
        return toolError('NOT_SIGNED_IN', `You are not signed in to "${row.slug}".`);
      }
      return ok({
        signed_out: row.slug,
        note: 'The sign-in stored here is gone. Access granted on that server is still the person\'s to revoke there.',
      });
    });

  mcp.registerTool('aimeat_mcp_update', { description: descriptionFor('aimeat_mcp_update'),
    inputSchema: zodShapeFor('aimeat_mcp_update'),
    annotations: annotationsFor('aimeat_mcp_update') },
    async ({ server, enabled, title, description, exposure }): Promise<TextResult> => {
      const row = await manageable(server);
      if (!row) return notManageable(server);

      // The same service the REST door calls, so neither can switch a server off in a way the
      // other does not: the pool invalidation and the live-update announcement live in there.
      const updated = await updateMcpServerSettings(storage, row, {
        ...(enabled !== undefined ? { enabled } : {}),
        ...(title !== undefined ? { title } : {}),
        ...(description !== undefined ? { description } : {}),
        ...(exposure !== undefined ? { exposure } : {}),
      });
      return ok({ server: toPublicMcpServer(updated) });
    });

  // ── The operator's registry ──
  //
  // Asked at runtime of the OWNER record's operator role AND of the operator:admin word, the way
  // every other operator tool asks it (services/owner/lifecycle.ts resolveOperatorAgentName). The
  // word is not mcp:manage: an operator's agent that may attach a server to its owner's account must
  // not thereby control what the whole node offers, and the role alone armed every agent the
  // operator connected (security audit A8-1).

  /** The operator's view of the calls: GET /v1/admin/usage/calls?surface=mcp-remote's `gateway`, and its audit row. */
  const gatewayCalls = async (days?: number, limit?: number) => {
    const { view } = await nodeGatewayView(storage, config, {
      ...(days && days > 0 ? { days } : {}),
      ...(limit && limit > 0 ? { limit } : {}),
    });
    recordOperatorCallsRead(getAgentGaii(), { returned: view.calls.length + view.stoppedCalls.length, from: view.since });
    return view;
  };

  mcp.registerTool('aimeat_mcp_registry_list', { description: descriptionFor('aimeat_mcp_registry_list'),
    inputSchema: zodShapeFor('aimeat_mcp_registry_list'),
    annotations: annotationsFor('aimeat_mcp_registry_list') },
    async ({ calls, days, limit }): Promise<TextResult> => {
      const operator = await resolveOperatorAgentName(storage, getAgentGaii(), scopes);
      if (!operator) return fail(OPERATOR_AGENT_REFUSAL);
      const servers = await listNodeServers(storage);
      return ok({
        servers: servers.map((s) => ({
          ...toPublicMcpServer(s),
          availability: s.availability,
          allowlist: s.allowlist,
          price: s.price,
        })),
        // `calls`: the `gateway` GET /v1/admin/usage/calls?surface=mcp-remote answers, from the same
        // function and the same one read of the rows, with the same audit row.
        ...(calls ? await gatewayCalls(days, limit) : {}),
      });
    });

  mcp.registerTool('aimeat_mcp_registry_set', { description: descriptionFor('aimeat_mcp_registry_set'),
    inputSchema: zodShapeFor('aimeat_mcp_registry_set'),
    annotations: annotationsFor('aimeat_mcp_registry_set') },
    async ({ server, availability, allowlist, price, exposure, enabled }): Promise<TextResult> => {
      const operator = await resolveOperatorAgentName(storage, getAgentGaii(), scopes);
      if (!operator) return fail(OPERATOR_AGENT_REFUSAL);

      const row = await findNodeServer(storage, server);
      if (!row) return fail(`This node offers no server called "${server}".`);

      // The same service the operator's REST door calls, so switching a server off cannot stop the
      // pool on one door and leave it answering on the other, and so the price is refused in one
      // place for both. A price of 0 reads as free, because that is how somebody says "free again".
      const set = await setNodeServerPolicy(storage, row, {
        ...(availability ? { availability } : {}),
        ...(allowlist ? { allowlist } : {}),
        ...(price ? { price: { unit: 'money', ...price } } : {}),
        ...(exposure ? { exposure } : {}),
        ...(enabled !== undefined ? { enabled } : {}),
      });
      if (!set.ok) return fail(set.message);
      return ok({
        server: toPublicMcpServer(set.server),
        availability: set.server.availability,
        price: set.server.price,
      });
    });

  mcp.registerTool('aimeat_mcp_grant_list', { description: descriptionFor('aimeat_mcp_grant_list'),
    inputSchema: zodShapeFor('aimeat_mcp_grant_list'),
    annotations: annotationsFor('aimeat_mcp_grant_list') },
    async ({ server }): Promise<TextResult> =>
      ok({ grants: await listMcpGrants(storage, ownerGhii(), server) }));

  mcp.registerTool('aimeat_mcp_grant_set', { description: descriptionFor('aimeat_mcp_grant_set'),
    inputSchema: zodShapeFor('aimeat_mcp_grant_set'),
    annotations: annotationsFor('aimeat_mcp_grant_set') },
    async ({ server, grantee, tools, locked_input, call_cap, expires, read_only }): Promise<TextResult> => {
      const row = await requireUsableServer(storage, ownerGhii(), server, config);
      if (!row) return notFound(server);
      // The REST twin's refusals: somebody else's personal server (feature-list audit #12), and an end
      // date that is not a date, which was stored as given and never ran out (QA audit F01b-02). On a
      // node-wide server the grant narrows this owner's own agents and apps.
      const cannot = grantCannotNarrow(row, ownerGhii());
      if (cannot) return toolError('GRANT_NOT_APPLICABLE', cannot);
      const badExpiry = invalidGrantExpiry(expires);
      if (badExpiry) return toolError('INVALID_INPUT', badExpiry);

      const grant: McpGrant = {
        type: 'aimeat:McpGrant',
        ownerGhii: ownerGhii(),
        server: row.slug,
        // The grant is for this server alone, as PUT /v1/mcp-servers/:id/grants writes it (coherence C3).
        serverId: row.id,
        grantee,
        tools,
        ...(locked_input ? { lockedInput: locked_input } : {}),
        ...(call_cap ? { callCap: call_cap } : {}),
        ...(read_only === true ? { readOnly: true } : {}),
        expires: expires ?? null,
        grantedBy: getAgentGaii(),
        grantedAt: new Date().toISOString(),
      };
      await putMcpGrant(storage, grant);
      emitChange('mcp-servers', ownerGhii());
      return ok({ grant });
    });

  mcp.registerTool('aimeat_mcp_grant_revoke', { description: descriptionFor('aimeat_mcp_grant_revoke'),
    inputSchema: zodShapeFor('aimeat_mcp_grant_revoke'),
    annotations: annotationsFor('aimeat_mcp_grant_revoke') },
    async ({ server, grantee }): Promise<TextResult> => {
      const row = await requireUsableServer(storage, ownerGhii(), server, config);
      if (!row) return notFound(server);
      const removed = await removeMcpGrant(storage, ownerGhii(), row, grantee);
      if (!removed) return fail(`There is no narrowing for "${grantee}" on "${row.slug}".`);
      emitChange('mcp-servers', ownerGhii());
      return ok({
        removed: grantee,
        note: 'That narrowing is gone. What this agent may do is decided by its permissions again.',
      });
    });

  mcp.registerTool('aimeat_mcp_detach', { description: descriptionFor('aimeat_mcp_detach'),
    inputSchema: zodShapeFor('aimeat_mcp_detach'),
    annotations: annotationsFor('aimeat_mcp_detach') },
    async ({ server }): Promise<TextResult> => {
      const row = await manageable(server);
      if (!row) return notManageable(server);
      await detachMcpServer(storage, row);
      return ok({ removed: row.slug });
    });
}
