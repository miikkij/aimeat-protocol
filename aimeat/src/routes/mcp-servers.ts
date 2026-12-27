/**
 * @file mcp-servers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description REST surface for the remote MCP servers this node connects OUT to.
 *
 *   NOTHING HERE RETURNS AN ENDPOINT OR A CREDENTIAL. `toPublicMcpServer()` is the only projection
 *   any response uses. The URL is omitted for the same reason the credential is: a caller that
 *   learns the address can call it directly and leave every gate in this system behind, and an app
 *   holding `mcp:use` is meant to be able to USE somebody's Jira, not to reach it independently
 *   with a token of its own choosing.
 *
 *   ABSENT AND NOT-YOURS ANSWER IDENTICALLY. Every lookup goes through requireUsableServer(), which
 *   returns null for both, and the route answers one 404 body — otherwise the difference between
 *   the two answers enumerates other people's servers. The doors that CHANGE a server ask
 *   requireManageableServer() instead: an owner may use a node-wide server and never change it.
 *
 *   THREE WORDS, AND THE SPLIT IS THE DESIGN. `mcp:read` is knowing what is attached, `mcp:use` is
 *   spending it, `mcp:manage` is attaching another. An app granted only the first must not be able
 *   to call a tool, and an agent holding "Full access" still cannot attach: `mcp:manage` is outside
 *   every wildcard. The same three words gate the MCP tools, because a permission word is enforced
 *   on every door or it does not exist.
 * @structure mcpServersRouter(config, storage):
 *   GET    /v1/mcp-servers                  -- the caller's own servers
 *   POST   /v1/mcp-servers                  -- attach one (probes before it is called attached)
 *   POST   /v1/mcp-servers/:id/authorize    -- begin the OAuth round; returns an address for a PERSON
 *   GET    /v1/mcp-servers/callback         -- the far side's redirect (unauthenticated by necessity)
 *   GET    /v1/mcp-servers/:id/tools        -- what it can do, cached unless ?refresh=1
 *   POST   /v1/mcp-servers/:id/call         -- run one of its tools
 *   PATCH  /v1/mcp-servers/:id              -- the editable fields, never the slug or the credential
 *   POST   /v1/mcp-servers/organism         -- attach one for a group (its owners and admins)
 *   GET    /v1/mcp-servers/node             -- the operator's registry (operator in person)
 *   POST   /v1/mcp-servers/node             -- attach one for the whole node
 *   PATCH  /v1/mcp-servers/node/:id         -- who may use it, what it costs, on or off
 *   DELETE /v1/mcp-servers/node/:id         -- take it away from everybody
 *   GET    /v1/mcp-servers/grants           -- who may use what
 *   PUT    /v1/mcp-servers/:id/grants       -- narrow one agent to named tools, with caps
 *   DELETE /v1/mcp-servers/:id/grants/:who  -- remove the narrowing (NOT the access)
 *   DELETE /v1/mcp-servers/:id              -- detach, and forget the credential
 * @usage app.use(mcpServersRouter(config, storage));
 * @version-history
 *   2026-12-26 — PUT /:id/grants refuses a call_cap with no usable count or window (invalidGrantCallCap,
 *     security review portion 66, F-22ca962f85).
 *   2026-12-25 — DELETE /:id/grants/:grantee says that the narrowing is missing; it answered that the server is.
 *   2026-12-24 — POST /node takes a server from an operator's agent also while the node takes only its own
 *     list (security review, item 50.5b; Jouni, 2026-12-24).
 *   2026-12-16 — PUT /v1/mcp-servers/:id/grants writes the grant for that server's id, and DELETE removes
 *     the grant for that server, so a grant no longer decides on another server of the same slug
 *     (services/mcp-client/grants.ts; security review portion 21, coherence C3).
 *   2026-12-06 — GET /node/calls is removed: the operator's view of the calls is the raw drill's,
 *     GET /v1/admin/usage/calls?surface=mcp-remote (`gateway`), one read of the same rows. GET /calls
 *     reads the account's rows where the trail reads them (services/activity/place-trail.ts).
 *   2026-12-05 — POST /node answers 403 PERSON_REQUIRED to an AI credential while the node takes only
 *     its own list (services/mcp-client/internal/registry-only.ts); GET /node/calls answers from nodeGatewayView.
 *   2026-12-05 — GET /calls: the account's own calls to attached servers with how each ended and its
 *     digests. GET /node/calls: the same for the whole node, with the settings and the window's counts,
 *     for its operator; the read is recorded.
 *   2026-12-05 — GET / answers `registry_only`; POST /, POST /organism and POST /:id/authorize answer
 *     403 REGISTRY_ONLY while the node takes only its operator's servers; POST /:id/call answers 403 CLASSIFIED,
 *     503 CLASSIFICATION_BUSY and 403 REGISTRY_ONLY from the chokepoint's status map.
 *   2026-11-20 — A grant's `app:owner/name` grantee is stored with the app's file name, on set and on
 *     remove (services/app/app-ref-inputs.ts); without `.html` it never matched a call.
 *   2026-11-02 — Personal sign-in on a shared server: POST /node and POST /organism take auth
 *     'per-user-oauth'; POST /:id/authorize on such a server starts the caller's OWN sign-in for
 *     anyone the server admits (`personal: true` in the answer); DELETE /:id/sign-in signs the caller
 *     out; GET /:id/tools lists with the caller's own sign-in. The callback asks the registry again
 *     whether the round's owner may still sign in there, so a group's server takes a sign-in at all.
 *   2026-10-31 — A sign-in round started in the owner's browser over https is bound with the `__Host-`
 *     cookie, and the callback reads both cookies and clears both (secaudit2026oct31w2 round 10, W2-19).
 *   2026-10-20 — The OAuth callback hands the authorization server's `iss` (RFC 9207) to finishMcpOAuth.
 *   2026-10-16 — PUT /:id/grants stores a grant on a node-wide server under the caller's owner, where
 *     the access check now reads it; 409 GRANT_NOT_APPLICABLE is for somebody else's personal server
 *     only. An end date that is not a date answers 400 INVALID_INPUT (QA audit F01b-02).
 *   2026-10-15 — PUT /:id/grants answers 409 GRANT_NOT_APPLICABLE on a server whose grants nobody
 *     reads (a node-wide one) instead of storing it with 200 (feature-list audit #12).
 *   2026-10-15 — Comment: the node-wide door admits the operator in person and the operator's own agent holding operator:admin (feature-list audit 18).
 *   2026-10-15 — A grant's end date that is not a date is refused with 400 (feature-list audit 13).
 *   v1.5.0 — 2026-10-09 — POST /:id/authorize binds the round to the owner's browser when the owner
 *     starts it from a page of this node; an agent gets the node's confirmation page as authorize_url
 *     (owner_confirms: true). The callback refuses a browser the round was not bound to with 403
 *     NOT_THIS_BROWSER and seals nothing. POST /node refuses a stdio env with no encryption key, since
 *     its values are sealed at rest (secrets audit 2026-10-09, chapter 2).
 *   v1.4.1 — 2026-09-26 — POST /organism hands the service the caller's owner GHII, which the group's
 *     rolls are compared against whole, so a visitor from another node named like the group's owner
 *     is refused as NOT_ALLOWED (secaudit 2026-09, a0ecb62eafb3).
 *   v1.4.0 — 2026-09-24 — SECURITY (audit A8-1): the node registry doors ask operator:admin of
 *     anything acting for the operator, the word aimeat_mcp_registry_* asks. They asked mcp:manage,
 *     the word for attaching a server to one's OWN account, so an operator's agent allowed that could
 *     also run what the whole node offers.
 *   v1.3.1 — 2026-09-24 — POST /:id/call also says whether the caller is the owner in person
 *     (callAuthority), the one thing the chokepoint spares a scope for.
 *   v1.3.0 — 2026-09-24 — POST /:id/call hands the chokepoint the session's own scopes (heldScopes),
 *     which no longer assumes mcp:use for a caller that names none.
 *   v1.2.0 — 2026-09-24 — The sign-in callback sends the browser only to an address that
 *     safeRedirectPath accepts; any other return address is treated as none.
 *   v1.1.0 — 2026-09-24 — PATCH, DELETE and authorize on /:id resolve the server through
 *     requireManageableServer, so a node-wide server answers 404 there for every owner it admits.
 *   v1.0.0 — 2026-09-16 — Phase 1 of the MCP proxy.
 */

import { Router } from 'express';
import type { Request, Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { success, error } from '../middleware/envelope.js';
import {
  requireAuth, requireScope, requireAnyScope, requireOperatorPrincipal,
} from '../auth/middleware.js';
import { callAuthority } from '../auth/effective-scopes.js';
import { resolveIdentity, ownerGhiiOf, callerPrincipal } from '../utils/gaii.js';
import { OPERATOR_ADMIN_SCOPE } from '../utils/scope-coverage.js';
import {
  toPublicMcpServer, takesPersonalSignIn,
  type McpTransport, type McpServerCredential, type McpServerRecord,
} from '../models/mcp-server-schemas.js';
import { signOutPersonal } from '../services/mcp-client/personal-sign-in.js';
import { applyMcpTemplate } from '../models/mcp-server-templates.js';
import {
  attachMcpServer, listUsableServers, requireUsableServer, requireManageableServer, detachMcpServer,
  updateMcpServerSettings, attachNodeServer, listNodeServers, setNodeServerPolicy,
  attachOrganismServer,
} from '../services/mcp-client/registry.js';
import { callRemoteTool, listRemoteTools, statusForRemoteRefusal } from '../services/mcp-client/invoke.js';
import { startMcpOAuth, finishMcpOAuth } from '../services/mcp-client/oauth.js';
import { requireEncryptionKey } from '../services/mcp-client/credential.js';
import { ownProxiedCalls } from '../services/mcp-client/gateway-view.js';
import {
  listMcpGrants, putMcpGrant, removeMcpGrant, grantCannotNarrow, invalidGrantExpiry, invalidGrantCallCap, type McpGrant,
} from '../services/mcp-client/grants.js';
import { emitChange } from '../services/event-bus.js';
import { recordAccountEvent } from '../services/account/events.js';
import { safeRedirectPath } from '../utils/same-origin-path.js';
import { browserCanBind, browserRoundBinding, roundCookiesOf, endRoundBinding } from '../middleware/oauth-round-cookie.js';
import { callerOf } from '../middleware/caller.js';
import { MandateError } from '../services/mandate/types.js';
import { mandateForMcpCall } from '../services/mandate/present.js';
import { appRefCtxFor, normalizeAppRefInput, refBinding } from '../services/app/app-ref-inputs.js';

/** The callback's path, which the round cookie is scoped to (services/mcp-client/oauth.ts mcpCallbackUrl). */
const MCP_CALLBACK_PATH = '/v1/mcp-servers/callback';

export function mcpServersRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();

  /** The human this call is for. An agent's servers are its owner's — see src/mcp/mcp-proxy.ts. */
  const ownerOf = (req: Request): string =>
    ownerGhiiOf(resolveIdentity(req.auth!, config.nodeId));

  /** Absent and not-yours, in one body. */
  const notFound = (res: Response): Response =>
    res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such MCP server.'));

  /** The server a write door may change, or null. Node-wide rows change at /v1/mcp-servers/node/:id. */
  const manageable = (req: Request) =>
    requireManageableServer(storage, ownerOf(req), req.params.id as string, config);

  // ── Reading ─────────────────────────────────────────────────────────────────────────────────

  // read OR use, because an app granted only `mcp:use` still has to learn the names it may call.
  router.get('/v1/mcp-servers', requireAuth(), requireAnyScope('mcp:read', 'mcp:use'),
    async (req: Request, res: Response) => {
      res.json(success(config.nodeId, {
        servers: await listUsableServers(storage, ownerOf(req), config),
        // True while the node takes only its operator's servers: one attached to an account or a
        // group is listed and not called, and none can be attached (mcp.remote_registry_only).
        registry_only: config.mcpRemoteRegistryOnly,
      }));
    });

  // The account's own calls to attached servers, newest first: how each ended, why this node stopped
  // one, and the digests of what was sent and answered (services/mcp-client/gateway-view.ts). Never
  // the content. `only=stopped` keeps the calls this node did not send; `before` is the page's `next`.
  router.get('/v1/mcp-servers/calls', requireAuth(), requireAnyScope('mcp:read', 'mcp:use'),
    async (req: Request, res: Response) => {
      const q = req.query as Record<string, unknown>;
      const limit = Number(q.limit);
      res.json(success(config.nodeId, {
        ...(await ownProxiedCalls(storage, ownerOf(req), {
          ...(Number.isFinite(limit) && limit > 0 ? { limit } : {}),
          ...(typeof q.before === 'string' && q.before ? { before: q.before } : {}),
          ...(q.only === 'stopped' ? { only: 'stopped' as const } : {}),
        })),
        registry_only: config.mcpRemoteRegistryOnly,
        classification_check: config.mcpRemoteClassificationCheck,
        digests: config.mcpRemoteDigests,
      }));
    });

  router.get('/v1/mcp-servers/:id/tools', requireAuth(), requireAnyScope('mcp:read', 'mcp:use'),
    async (req: Request, res: Response) => {
      const server = await requireUsableServer(storage, ownerOf(req), req.params.id as string, config);
      if (!server) return notFound(res);

      // The cache is the normal answer: asking the far side on every read would make this route as
      // slow as the slowest thing anyone attached.
      if (req.query.refresh !== '1' && server.toolCache.length) {
        return res.json(success(config.nodeId, {
          server: server.slug, tools: server.toolCache, listed_at: server.lastListedAt, cached: true,
        }));
      }
      // A server each person signs in to is asked with this person's own sign-in.
      const listed = await listRemoteTools(storage, config, server, takesPersonalSignIn(server) ? ownerOf(req) : 'node');
      if (!listed.ok) {
        return res.status(statusForRemoteRefusal(listed.code)).json(error(config.nodeId, listed.code, listed.message));
      }
      return res.json(success(config.nodeId, {
        server: server.slug, tools: listed.tools, listed_at: new Date().toISOString(), cached: false,
      }));
    });

  // ── Calling ─────────────────────────────────────────────────────────────────────────────────

  router.post('/v1/mcp-servers/:id/call', requireAuth(), requireScope('mcp:use'),
    async (req: Request, res: Response) => {
      const server = await requireUsableServer(storage, ownerOf(req), req.params.id as string, config);
      if (!server) return notFound(res);

      const { tool, arguments: args, mandate } = (req.body ?? {}) as {
        tool?: unknown; arguments?: unknown; mandate?: unknown;
      };
      if (typeof tool !== 'string' || !tool) {
        return res.status(400).json(error(config.nodeId, 'BAD_REQUEST', 'Name the tool to call.'));
      }
      // A mandate the calling agent shows to the far side (services/mandate/present.ts): refused before the call.
      let shown: Awaited<ReturnType<typeof mandateForMcpCall>> | null = null;
      if (mandate !== undefined && mandate !== null) {
        try {
          shown = await mandateForMcpCall({ storage, config }, callerOf(req, config.nodeId, storage), mandate, server);
        } catch (err) {
          if (err instanceof MandateError) return res.status(err.status).json(error(config.nodeId, err.code, err.message, undefined, err.extra));
          throw err;
        }
      }

      const result = await callRemoteTool({
        ...(shown ? { requestMeta: shown.meta } : {}),
        storage, config, server, tool,
        args: (args && typeof args === 'object' ? args : {}) as Record<string, unknown>,
        // The EXACT principal, for attribution. Authorisation happened above, against the owner.
        caller: callerPrincipal(req.auth!, config.nodeId),
        callerKind: req.auth!.roles.includes('owner') ? 'owner' : 'agent',
        // What this session holds and whether it is the owner in person; the chokepoint assumes nothing.
        ...callAuthority(req.auth!),
      });

      if (!result.ok) {
        // The status says WHO has to act: 403 this caller may not, 402 it costs money, 503 this node
        // cannot serve it yet, 502 the far side failed. A single 502 for all four told an agent whose
        // grant did not cover a tool that the server was broken.
        return res.status(statusForRemoteRefusal(result.code)).json(error(config.nodeId, result.code, result.message));
      }
      shown?.landed();
      return res.json(success(config.nodeId, {
        content: result.content,
        ...(result.structuredContent !== undefined ? { structured_content: result.structuredContent } : {}),
        // The TOOL said no. Kept distinct from the proxy failing, which is the 502 above.
        is_error: result.isError,
      }));
    });


  // ── A group's server ────────────────────────────────────────────────────────────────────────

  router.post('/v1/mcp-servers/organism', requireAuth(), requireScope('mcp:manage'),
    async (req: Request, res: Response) => {
      // A ready-made server (`template`) fills the address and the sign-in (models/mcp-server-templates.ts).
      const applied = applyMcpTemplate((req.body ?? {}) as Record<string, unknown>, 'organism');
      if (!applied.ok) return res.status(400).json(error(config.nodeId, 'UNKNOWN_TEMPLATE', applied.message));
      const b = applied.body;
      const organismId = typeof b.organism_id === 'string' ? b.organism_id : '';
      const name = typeof b.name === 'string' ? b.name : '';
      const url = typeof b.url === 'string' ? b.url : '';
      if (!organismId || !name || !url) {
        return res.status(400).json(error(
          config.nodeId, 'BAD_REQUEST', 'A group server needs a group, a short name and an address.',
        ));
      }

      const credential: McpServerCredential | undefined = typeof b.token === 'string' && b.token
        ? {
          shape: 'static',
          accessToken: b.token,
          ...(typeof b.header === 'string' && b.header ? { headerName: b.header } : {}),
        }
        : undefined;

      const result = await attachOrganismServer({
        storage, config,
        organismId,
        ...(typeof b.ws === 'string' && b.ws ? { ws: b.ws } : {}),
        // The HUMAN behind the caller, as a whole identity: an owner session, an agent, an app grant
        // and an ecosystem token all resolve to the same owner GHII here, and the group's rolls are
        // compared in whole identities too, so a principal of another node is on none of them.
        // (Splitting resolveIdentity() into a name gave an agent `claude#alice`, on nobody's roll;
        // check:field-reach found that when this door had no agent twin.)
        callerGhii: ownerOf(req),
        createdBy: callerPrincipal(req.auth!, config.nodeId),
        slug: name,
        title: typeof b.title === 'string' && b.title ? b.title : name,
        ...(typeof b.description === 'string' ? { description: b.description } : {}),
        transport: { kind: b.transport === 'sse' ? 'sse' : 'http', url },
        ...(credential ? { credential } : {}),
        ...(b.auth === 'oauth' ? { deferCredential: true as const } : {}),
        // Each member signs in with their own account at the far side; the group holds no token.
        ...(b.auth === 'per-user-oauth' ? { personalSignIn: true as const } : {}),
      });

      if (!result.ok) {
        const status = result.code === 'SLUG_TAKEN' ? 409
          : result.code === 'NOT_ALLOWED' || result.code === 'REGISTRY_ONLY' ? 403
            : result.code === 'NO_ENCRYPTION_KEY' ? 503
              : result.code === 'UNREACHABLE' ? 502 : 400;
        return res.status(status).json(error(config.nodeId, result.code, result.message));
      }
      return res.status(201).json(success(config.nodeId, {
        server: result.server,
        tools: result.tools,
        note: (b.ws
          ? 'Everyone who can contribute to that workspace can use it; viewers can see it is there.'
          : 'Everyone in that group can use it.')
          + (b.auth === 'per-user-oauth' ? ' Each of them signs in with their own account first (POST /v1/mcp-servers/{id}/authorize).' : ''),
      }));
    });

  // ── The operator's registry ─────────────────────────────────────────────────────────────────
  //
  // requireOperatorPrincipal with operator:admin: the operator in person, or an agent the operator
  // ticked that word for, the same answer aimeat_mcp_registry_* gives. Attaching a server to the whole
  // node, deciding who reaches it and pricing it are node administration, and mcp:manage, the word
  // for attaching a server to one's OWN account, must not carry them.

  router.get('/v1/mcp-servers/node', requireAuth(), requireOperatorPrincipal(storage, OPERATOR_ADMIN_SCOPE),
    async (_req: Request, res: Response) => {
      const servers = await listNodeServers(storage);
      // The operator's own view carries availability and price, which PublicMcpServer omits because
      // an ordinary caller has no business knowing who else is on the list.
      return res.json(success(config.nodeId, {
        servers: servers.map((s) => ({
          ...toPublicMcpServer(s),
          availability: s.availability,
          allowlist: s.allowlist,
          price: s.price,
        })),
      }));
    });

  // What the node passed on to attached servers and what it stopped, for its operator, is the raw
  // drill's: GET /v1/admin/usage/calls?surface=mcp-remote answers the gateway's view as `gateway`
  // (routes/admin/usage.ts, services/mcp-client/gateway-view.ts). This router has no read of its own.

  router.post('/v1/mcp-servers/node', requireAuth(), requireOperatorPrincipal(storage, OPERATOR_ADMIN_SCOPE),
    async (req: Request, res: Response) => {
      const applied = applyMcpTemplate((req.body ?? {}) as Record<string, unknown>, 'node');
      if (!applied.ok) return res.status(400).json(error(config.nodeId, 'UNKNOWN_TEMPLATE', applied.message));
      const b = applied.body;
      const name = typeof b.name === 'string' ? b.name : '';
      const url = typeof b.url === 'string' ? b.url : '';
      // A LOCAL PROCESS, and this is the only door in the system that can write one. It stands
      // behind requireOperatorPrincipal, which admits the operator in person and the operator's own
      // agent holding operator:admin (decision 2026-10-05), and refuses everything else acting in
      // their name; what then runs is decided again by the node's own allowlist at the line that spawns. Neither the owner's attach door nor any agent tool can name a command.
      const command = typeof b.command === 'string' ? b.command.trim() : '';
      if (!name || (!url && !command)) {
        return res.status(400).json(error(
          config.nodeId, 'BAD_REQUEST',
          'A server needs a short name and either an address or a command to run.',
        ));
      }
      if (command && !config.mcpStdioEnabled) {
        // Refused here as well as at the spawn, so an operator learns it while they are still
        // looking at the form rather than by attaching something that never answers.
        // The setting goes in `details`, where a technical reader looks for it, and the sentence
        // says what happened in words anybody can act on.
        return res.status(400).json(error(
          config.nodeId, 'STDIO_DISABLED',
          'This node does not start programs of its own to answer with. Whoever runs it has to '
          + 'allow that first, and then name which programs may run.',
          400,
          { settings: ['AIMEAT_MCP_STDIO_ENABLED', 'AIMEAT_MCP_STDIO_ALLOWED_COMMANDS'] },
        ));
      }
      // A process's environment is sealed at rest like a token (services/mcp-client/transport-secrets.ts),
      // so a node that cannot seal it does not store it.
      if (command && b.env && typeof b.env === 'object' && Object.keys(b.env).length && !requireEncryptionKey(config)) {
        return res.status(503).json(error(config.nodeId, 'NO_ENCRYPTION_KEY',
          'This node has no encryption key configured, so it cannot hold the environment values of that program. Set AIMEAT_ENCRYPTION_KEY.'));
      }
      const credential: McpServerCredential | undefined = typeof b.token === 'string' && b.token
        ? {
          shape: 'static',
          accessToken: b.token,
          ...(typeof b.header === 'string' && b.header ? { headerName: b.header } : {}),
        }
        : undefined;

      const result = await attachNodeServer({
        storage, config,
        createdBy: callerPrincipal(req.auth!, config.nodeId),
        slug: name,
        title: typeof b.title === 'string' && b.title ? b.title : name,
        ...(typeof b.description === 'string' ? { description: b.description } : {}),
        transport: command
          ? {
            kind: 'stdio',
            command,
            args: Array.isArray(b.args) ? b.args.filter((x): x is string => typeof x === 'string') : [],
            ...(b.env && typeof b.env === 'object' ? { env: b.env as Record<string, string> } : {}),
          }
          : { kind: b.transport === 'sse' ? 'sse' : 'http', url },
        ...(credential ? { credential } : {}),
        ...(b.auth === 'oauth' ? { deferCredential: true as const } : {}),
        // Each owner it admits signs in with their own account at the far side; the node holds no token.
        ...(b.auth === 'per-user-oauth' && !command ? { personalSignIn: true as const } : {}),
        ...(b.availability === 'all-owners' || b.availability === 'allowlist'
          ? { availability: b.availability } : {}),
        ...(Array.isArray(b.allowlist)
          ? { allowlist: b.allowlist.filter((x): x is string => typeof x === 'string') } : {}),
        // Passed as sent. attachNodeServer reads it before anything is probed or stored, and refuses
        // a morsel price with BAD_PRICE, which falls through to 400 below.
        ...('price' in b ? { price: b.price } : {}),
      });

      if (!result.ok) {
        const status = result.code === 'SLUG_TAKEN' ? 409
          : result.code === 'NO_ENCRYPTION_KEY' ? 503
            : result.code === 'UNREACHABLE' ? 502 : 400;
        return res.status(status).json(error(config.nodeId, result.code, result.message));
      }
      return res.status(201).json(success(config.nodeId, {
        server: result.server,
        tools: result.tools,
        // Said out loud because it is the one thing an operator gets wrong: attaching is not
        // offering, and a server nobody may use yet looks identical to a broken one.
        note: result.server.status === 'active' && !b.availability
          ? 'Attached, and nobody may use it yet. Set availability to all-owners or allowlist.'
          : '',
      }));
    });

  router.patch('/v1/mcp-servers/node/:id', requireAuth(), requireOperatorPrincipal(storage, OPERATOR_ADMIN_SCOPE),
    async (req: Request, res: Response) => {
      const server = await storage.getMcpServer(req.params.id as string);
      // Scoped to node-wide rows on purpose: this door must not become a way for an operator to
      // edit somebody's personal server, which is theirs and not the house's.
      if (!server || server.ownership !== 'node') return notFound(res);

      const b = (req.body ?? {}) as Record<string, unknown>;
      const set = await setNodeServerPolicy(storage, server, {
        ...(b.availability === 'all-owners' || b.availability === 'allowlist'
          ? { availability: b.availability } : {}),
        ...(Array.isArray(b.allowlist)
          ? { allowlist: b.allowlist.filter((x): x is string => typeof x === 'string') } : {}),
        // Only when a price was sent at all: leaving `price` out of a PATCH leaves it as it is. The
        // service reads it, and refuses a morsel price before anything in this policy is written.
        ...('price' in b ? { price: b.price } : {}),
        ...(typeof b.enabled === 'boolean' ? { enabled: b.enabled } : {}),
        ...(b.exposure === 'gateway' || b.exposure === 'flatten' ? { exposure: b.exposure } : {}),
      }, callerPrincipal(req.auth!, config.nodeId));
      if (!set.ok) return res.status(400).json(error(config.nodeId, set.code, set.message));
      return res.json(success(config.nodeId, {
        server: {
          ...toPublicMcpServer(set.server),
          availability: set.server.availability,
          price: set.server.price,
        },
      }));
    });

  router.delete('/v1/mcp-servers/node/:id', requireAuth(), requireOperatorPrincipal(storage, OPERATOR_ADMIN_SCOPE),
    async (req: Request, res: Response) => {
      const server = await storage.getMcpServer(req.params.id as string);
      if (!server || server.ownership !== 'node') return notFound(res);
      await detachMcpServer(storage, server);
      return res.json(success(config.nodeId, {
        removed: server.slug,
        // Everyone loses it at once, which is worth saying before an operator finds out from
        // support tickets.
        note: 'Every owner on this node has lost those tools.',
      }));
    });

  // ── Grants: which agent may use which tools ─────────────────────────────────────────────────

  router.get('/v1/mcp-servers/grants', requireAuth(), requireAnyScope('mcp:read', 'mcp:manage'),
    async (req: Request, res: Response) => {
      const server = typeof req.query.server === 'string' ? req.query.server : undefined;
      const grants = await listMcpGrants(storage, ownerOf(req), server);
      return res.json(success(config.nodeId, { grants }));
    });

  router.put('/v1/mcp-servers/:id/grants', requireAuth(), requireScope('mcp:manage'),
    async (req: Request, res: Response) => {
      const server = await requireUsableServer(storage, ownerOf(req), req.params.id as string, config);
      if (!server) return notFound(res);
      // A grant on somebody else's personal server is refused, not stored. On a node-wide server the
      // grant is stored under this owner and narrows this owner's own agents and apps (QA audit F01b-02).
      const cannot = grantCannotNarrow(server, ownerOf(req));
      if (cannot) {
        return res.status(409).json(error(config.nodeId, 'GRANT_NOT_APPLICABLE', cannot, 409, { server: server.slug }));
      }

      const b = (req.body ?? {}) as Record<string, unknown>;
      // `app:alice/shop` names `app:alice/shop.html`, the grantee a call is matched against
      // (services/app/app-ref-inputs.ts).
      await normalizeAppRefInput('aimeat_mcp_grant_set', b, appRefCtxFor(storage, config.nodeId, req.auth?.owner));
      const grantee = typeof b.grantee === 'string' ? b.grantee.trim() : '';
      if (!grantee) {
        return res.status(400).json(error(
          config.nodeId, 'BAD_REQUEST', 'Name who the permission is for, or "*" for everything.',
        ));
      }
      // `tools` is required and has no default. A grant written without it would be read as "every
      // tool", which is the OPPOSITE of what somebody writing a grant is trying to say.
      const tools = b.tools === '*' ? '*' as const
        : Array.isArray(b.tools) ? b.tools.filter((x): x is string => typeof x === 'string')
          : null;
      if (tools === null) {
        return res.status(400).json(error(
          config.nodeId, 'BAD_REQUEST',
          'Say which tools this may use: a list of names, or "*" for all of them.',
        ));
      }

      // An end date that is not a date was stored as given and never ran out (feature-list audit 13;
      // the same check as aimeat_mcp_grant_set, QA audit F01b-02).
      const badExpiry = invalidGrantExpiry(b.expires);
      if (badExpiry) {
        return res.status(400).json(error(config.nodeId, 'INVALID_INPUT', badExpiry));
      }
      const badCap = invalidGrantCallCap(b.call_cap);
      if (badCap) {
        return res.status(400).json(error(config.nodeId, 'INVALID_INPUT', badCap));
      }

      const grant: McpGrant = {
        type: 'aimeat:McpGrant',
        ownerGhii: ownerOf(req),
        server: server.slug,
        // The grant is for this server alone (services/mcp-client/grants.ts; coherence C3).
        serverId: server.id,
        grantee,
        tools,
        ...(b.locked_input && typeof b.locked_input === 'object'
          ? { lockedInput: b.locked_input as Record<string, unknown> } : {}),
        ...(b.call_cap && typeof b.call_cap === 'object'
          ? { callCap: b.call_cap as { count: number; windowHours: number } } : {}),
        // Only tools the server marks read-only (services/mcp-client/grants.ts).
        ...(b.read_only === true ? { readOnly: true } : {}),
        expires: typeof b.expires === 'string' ? b.expires : null,
        grantedBy: callerPrincipal(req.auth!, config.nodeId),
        grantedAt: new Date().toISOString(),
      };
      await putMcpGrant(storage, grant);
      // The list of who may use what is a live surface too: an owner narrowing an agent on one
      // screen should see it on the other without a reload.
      emitChange('mcp-servers', ownerOf(req));
      return res.json(success(config.nodeId, { grant }));
    });

  router.delete('/v1/mcp-servers/:id/grants/:grantee', requireAuth(), requireScope('mcp:manage'),
    async (req: Request, res: Response) => {
      const server = await requireUsableServer(storage, ownerOf(req), req.params.id as string, config);
      if (!server) return notFound(res);

      const grantee = String(await refBinding(appRefCtxFor(storage, config.nodeId, req.auth?.owner), req.params.grantee as string));
      const removed = await removeMcpGrant(storage, ownerOf(req), server, grantee);
      if (!removed) {
        return res.status(404).json(error(config.nodeId, 'NOT_FOUND', `There is no narrowing for "${req.params.grantee as string}" on "${req.params.id as string}".`));
      }
      emitChange('mcp-servers', ownerOf(req));
      // Worth saying: removing a grant does not remove access, it removes the NARROWING. The scope
      // is what decides again, and somebody expecting the opposite would be badly surprised.
      return res.json(success(config.nodeId, {
        removed: grantee,
        note: 'That narrowing is gone. What this agent may do is decided by its permissions again.',
      }));
    });

  // ── The OAuth round ─────────────────────────────────────────────────────────────────────────

  router.post('/v1/mcp-servers/:id/authorize', requireAuth(), requireScope('mcp:manage'),
    async (req: Request, res: Response) => {
      // On a shared server each person signs in to, the sign-in is the caller's own and lands on
      // them, so it asks the USE question: everyone the server admits signs in for themselves.
      const usable = await requireUsableServer(storage, ownerOf(req), req.params.id as string, config);
      const personal = !!usable && takesPersonalSignIn(usable);
      // Anywhere else a sign-in writes the credential onto the row, so it asks the manage question.
      const server = personal ? usable : await manageable(req);
      if (!server) return notFound(res);

      const b = (req.body ?? {}) as Record<string, unknown>;
      // The owner on a page of this node binds the round to this browser now; an agent or a CLI gets
      // the node's confirmation page instead (middleware/oauth-round-cookie.ts; secrets audit
      // 2026-10-09, chapter 2).
      const inBrowser = browserCanBind(req, callerOf(req, config.nodeId, storage).inPerson);
      const started = await startMcpOAuth({
        storage, config, server,
        ownerGhii: ownerOf(req),
        startedBy: callerPrincipal(req.auth!, config.nodeId),
        ...(typeof b.return_url === 'string' ? { returnUrl: b.return_url } : {}),
        ...(inBrowser ? browserRoundBinding(req, res, MCP_CALLBACK_PATH) : {}),
        ...(personal ? { personal: true } : {}),
      });
      if (!started.ok) {
        const status = started.code === 'NO_ENCRYPTION_KEY' ? 503
          : started.code === 'UNREACHABLE' ? 502
            : started.code === 'REGISTRY_ONLY' ? 403 : 400;
        return res.status(status).json(error(config.nodeId, started.code, started.message));
      }
      // An empty address means the far side needed nothing from a person: a client that was already
      // registered with a grant in place. Saying which happened beats an address that goes nowhere.
      return res.json(success(config.nodeId, {
        authorize_url: started.authorizeUrl && !inBrowser ? started.approvalUrl : started.authorizeUrl,
        state: started.state,
        needs_person: started.authorizeUrl !== '',
        owner_confirms: started.authorizeUrl !== '' && !inBrowser,
        // The sign-in is this person's own account at the far side, not one the group shares.
        personal,
      }));
    });

  /**
   * Sign out of a shared server each person signs in to. Only the caller's own sign-in goes; the
   * server, and everybody else's sign-in on it, stay as they are.
   */
  router.delete('/v1/mcp-servers/:id/sign-in', requireAuth(), requireScope('mcp:manage'),
    async (req: Request, res: Response) => {
      const server = await requireUsableServer(storage, ownerOf(req), req.params.id as string, config);
      if (!server) return notFound(res);
      if (!takesPersonalSignIn(server)) {
        return res.status(409).json(error(config.nodeId, 'NOT_PERSONAL',
          `Nobody signs in to "${server.slug}" with their own account, so there is nothing of yours to remove.`));
      }
      const removed = await signOutPersonal(storage, server, ownerOf(req));
      if (!removed) {
        return res.status(404).json(error(config.nodeId, 'NOT_SIGNED_IN', `You are not signed in to "${server.slug}".`));
      }
      return res.json(success(config.nodeId, {
        signed_out: server.slug,
        note: 'The sign-in stored here is gone. Access you granted on the other server is still yours to revoke there.',
      }));
    });

  /**
   * THE ONE UNAUTHENTICATED ROUTE HERE, and it has to be: the far side redirects a BROWSER to it,
   * and that browser carries no bearer of ours. Its gates are the single-use `state`, consumed before
   * the code is exchanged, and the round's browser binding: a browser the round was not bound to is
   * refused and nothing is sealed.
   */
  router.get('/v1/mcp-servers/callback', async (req: Request, res: Response) => {
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    if (state) endRoundBinding(req, res, state, MCP_CALLBACK_PATH);
    if (!state || !code) {
      return res.status(400).json(error(
        config.nodeId, 'BAD_REQUEST', 'That sign-in did not come back complete. Start again.',
      ));
    }

    const iss = typeof req.query.iss === 'string' ? req.query.iss : '';
    const done = await finishMcpOAuth({
      storage, config, state, code, iss, ...roundCookiesOf(req, state),
      // Asked again at the callback with the registry's own tests: a membership that ended while
      // the round was open must not still land a sign-in.
      roundAdmits: async (server: McpServerRecord, ownerGhii: string, personal: boolean) => {
        const found = personal
          ? await requireUsableServer(storage, ownerGhii, server.id, config)
          : await requireManageableServer(storage, ownerGhii, server.id, config);
        return found?.id === server.id;
      },
    });
    if (!done.ok) {
      return res.status(done.code === 'BAD_STATE' ? 400 : done.code === 'NOT_THIS_BROWSER' ? 403 : 502)
        .json(error(config.nodeId, done.code, done.message));
    }
    // Now that it has a credential, learn what it can do. Done HERE and not in the OAuth service
    // because invoke.ts already imports that service for the refresh, and calling back the
    // other way would be an import cycle. A failure is not fatal: the round DID succeed, and
    // the first aimeat_mcp_tools call fills the cache instead.
    await listRemoteTools(storage, config, done.server, done.personalFor ?? 'node');

    // A person is looking at this in a browser, so send them back where they came from rather than
    // leaving them on a JSON page. Only a path of our own, as safeRedirectPath reads one: anything
    // else is treated as no address at all, and the person gets the JSON answer.
    const back = safeRedirectPath(done.returnUrl, '');
    if (back) return res.redirect(back);
    return res.json(success(config.nodeId, { connected: done.server.slug }));
  });

  // ── Attaching, which is a human act ─────────────────────────────────────────────────────────

  router.post('/v1/mcp-servers', requireAuth(), requireScope('mcp:manage'),
    async (req: Request, res: Response) => {
      const applied = applyMcpTemplate((req.body ?? {}) as Record<string, unknown>, 'owner');
      if (!applied.ok) return res.status(400).json(error(config.nodeId, 'UNKNOWN_TEMPLATE', applied.message));
      const b = applied.body;
      const name = typeof b.name === 'string' ? b.name : '';
      const url = typeof b.url === 'string' ? b.url : '';
      // A peer AIMEAT node is named, not addressed: the address is looked up on every call, so a
      // peering that ends or is demoted stops the calls with it.
      const peer = typeof b.peer === 'string' ? b.peer.trim() : '';
      if (!name || (!url && !peer)) {
        return res.status(400).json(error(
          config.nodeId, 'BAD_REQUEST',
          'A server needs a short name and either an address or the id of a peer node.',
        ));
      }
      // Each member signing in with their own account belongs to a server many people share.
      if (b.auth === 'per-user-oauth') {
        return res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
          "auth 'per-user-oauth' is for a group's server (POST /v1/mcp-servers/organism) or the node's: on your own server you are the only one who signs in, so use auth 'oauth'."));
      }

      const transport: McpTransport = peer
        ? { kind: 'aimeat', peerNodeId: peer }
        : { kind: b.transport === 'sse' ? 'sse' : 'http', url };
      const credential: McpServerCredential | undefined = typeof b.token === 'string' && b.token
        ? {
          shape: 'static',
          accessToken: b.token,
          ...(typeof b.header === 'string' && b.header ? { headerName: b.header } : {}),
        }
        : undefined;

      const result = await attachMcpServer({
        storage, config,
        ownerGhii: ownerOf(req),
        // A server the person will sign in to rather than paste a token for: it is attached
        // unreachable-but-present, and POST …/authorize starts the round. Attaching first is
        // deliberate — the round needs a row to hang the credential on, and a person who abandons
        // the consent screen leaves something they can see and remove rather than nothing at all.
        ...(b.auth === 'oauth' ? { deferCredential: true as const } : {}),
        createdBy: callerPrincipal(req.auth!, config.nodeId),
        slug: name,
        title: typeof b.title === 'string' && b.title ? b.title : name,
        ...(typeof b.description === 'string' ? { description: b.description } : {}),
        transport,
        ...(credential ? { credential } : {}),
      });

      if (!result.ok) {
        // 409 for a name already taken, 503 for a node that cannot hold a secret, 502 for a server
        // that would not answer, 400 for a name this node will not accept, 403 while the node takes
        // only its operator's servers. Five different things a person does five different things about.
        const status = result.code === 'SLUG_TAKEN' ? 409
          : result.code === 'REGISTRY_ONLY' ? 403
          : result.code === 'NO_ENCRYPTION_KEY' ? 503
            : result.code === 'UNREACHABLE' ? 502 : 400;
        return res.status(status).json(error(config.nodeId, result.code, result.message));
      }
      return res.status(201).json(success(config.nodeId, {
        server: result.server, tools: result.tools,
      }));
    });

  router.patch('/v1/mcp-servers/:id', requireAuth(), requireScope('mcp:manage'),
    async (req: Request, res: Response) => {
      const server = await manageable(req);
      if (!server) return notFound(res);

      const b = (req.body ?? {}) as Record<string, unknown>;
      // Named one by one rather than spread: the slug and the credential are NOT editable here,
      // and a spread would make that a matter of what the client happened to send.
      const updated = await updateMcpServerSettings(storage, server, {
        ...(typeof b.title === 'string' ? { title: b.title } : {}),
        ...(typeof b.description === 'string' ? { description: b.description } : {}),
        ...(b.exposure === 'gateway' || b.exposure === 'flatten' ? { exposure: b.exposure } : {}),
        ...(typeof b.enabled === 'boolean' ? { enabled: b.enabled } : {}),
      });
      return res.json(success(config.nodeId, { server: toPublicMcpServer(updated) }));
    });

  router.delete('/v1/mcp-servers/:id', requireAuth(), requireScope('mcp:manage'),
    async (req: Request, res: Response) => {
      const server = await manageable(req);
      if (!server) return notFound(res);

      await detachMcpServer(storage, server);
      await recordAccountEvent(storage, {
        ownerGhii: ownerOf(req),
        kind: 'mcp_server_removed',
        actorGaii: callerPrincipal(req.auth!, config.nodeId),
        subject: server.slug,
      }, config);

      return res.json(success(config.nodeId, {
        removed: server.slug,
        // Worth saying, because it is the thing a person cutting access actually cares about.
        note: 'The credential stored here is gone. A token you created on the other server is still '
          + 'yours to revoke there.',
      }));
    });

  return router;
}
