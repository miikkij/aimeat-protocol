/**
 * @file src/services/node/invoke.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Run one node capability by name, with the caller's own credential.
 *
 *   ONE IMPLEMENTATION, AND THIS IS NOT A SECOND ONE. The dispatch goes through the shared
 *   name-to-REST table (`CONNECT_CLI_TOOLS`) and lands on the node's own Express stack in process
 *   (services/request/injector.ts: the same HTTP server, no socket), carrying the CALLER'S bearer. So `requireAuth`, `requireScope`, the ownership checks
 *   and the AIMEAT envelope all apply by construction, exactly as they do when the same capability
 *   is reached as a tool or as a route. There is no privileged path here and nothing is re-derived:
 *   an `invoke` of `aimeat_memory_write` IS a `POST /v1/memory` by the same principal.
 *
 *   This is the shape the connect tunnel has used since June (services/connect-tunnel/forward.ts): a
 *   request to the node itself with the principal's pinned token, rather than reaching into storage
 *   behind the gates. It is the reason a wide surface is safe at all.
 *
 *   WHY THE CONNECTOR'S TABLE. It is the only map from a capability NAME to the REST call that
 *   performs it, and it is already wrapped where it matters: `withDeclaredInputOnly` refuses a
 *   parameter the capability does not declare instead of dropping it, and `withProvenanceCarrying`
 *   records an `ai_provenance` block rather than swallowing it. Writing a second map here would
 *   reintroduce the drift those two wrappers exist to end.
 *
 *   WHAT THE CALLER CONTROLS. The capability NAME, which must be in the catalogue, and the input,
 *   which the table filters against the declared contract. Never a URL: paths come from the table,
 *   so there is nothing here for an SSRF to steer.
 *
 *   A ROUTE CAPABILITY (`route:<METHOD> <path>`) goes to services/invoke/route-invoke.ts: the request to that
 *   route of this node, with the path, query and body the input names, the same bearer and the same
 *   in-process dispatch. Its path comes from the contract, never from the caller.
 *
 * @structure invokeNodeCapability(config, args) → { ok, status, body } | refusal
 * @usage
 *   const out = await invokeNodeCapability(config, { id, input, bearer, agentName });
 * @version-history
 *   2026-12-17 — The handler gets the caller's own account name (InvokeArgs.owner), not an empty one: a
 *     handler that lists the caller's own organisms or apps read nothing (local federation check).
 *   2026-12-14 — An id that names a library (its .js file, a /v1/libs path or a library id) is refused
 *     with the capability that answers the library's guide, route:GET /v1/library-packs/{id}, and its input.
 *   2026-11-14 — A route capability runs through services/invoke/route-invoke.ts; its answer carries the
 *     route's status.
 *   2026-11-04 — The request goes to the node's own HTTP server in process (services/request-injector.ts)
 *     instead of a fetch to 127.0.0.1, marked for the caller's bearer (auth/injected-request.ts) instead
 *     of carrying a loopback pass. The route, its gates, the headers it reads and the answer are the
 *     same (codebase analysis 2026-11-03, item D-j).
 *   2026-10-12 — The loopback request carries the node's loopback pass for the caller's bearer
 *     (auth/loopback-pass.ts), so a session bound to the MCP endpoint (RFC 8707) keeps reaching the
 *     REST routes from 4.0.0, when a REST route refuses that token from outside. The caller's
 *     identity, scopes and every gate are unchanged: the request still carries the caller's token.
 *   2026-09-27 — A capability that moved into aimeat_app_manage answers 410 TOOL_MOVED with the replacing call.
 *   v1.0.0 — 2026-09-01 — Initial (Agent v2, V2: discover + invoke).
 */
import type { AimeatConfig } from '../../config.js';
import { CONNECT_CLI_TOOLS } from '../../tool-dispatch/index.js';
import { AimeatClient } from '../../tool-dispatch/api-client.js';
import { findNodeCapability, NON_INVOKABLE, listAllCapabilities, asRouteCapability } from './capabilities.js';
import { invokeRouteCapability } from '../invoke/route-invoke.js';
import { logger } from '../../utils/logger.js';
import { movedToolMessage } from '../../tool-catalog/moved-tools.js';
import { inProcessOrigin, withInProcessFetch } from '../request/injector.js';
import { getLibraryPack } from '../../data/library-packs.js';

export interface InvokeRefusal { ok: false; status: number; code: string; message: string; details?: unknown }
/** `status` is the route's own HTTP status, for a route capability. */
export interface InvokeSuccess { ok: true; capability: string; result: unknown; duration_ms: number; status?: number }

export interface InvokeArgs {
  /** The capability id, e.g. `aimeat_memory_write`. */
  id: unknown;
  /** The capability's own input. Filtered against its declared contract by the shared table. */
  input: unknown;
  /** The caller's raw bearer. The loopback call carries this and nothing else. */
  bearer: string | undefined;
  /** The caller's agent name, for the handful of handlers that address `/v1/agents/:name/…`. */
  agentName: string;
  /**
   * The caller's own account name: the handlers that address the caller's own things read it (their
   * organisms as a member, their apps, their export). It was always empty, so aimeat_organism_list run
   * this way listed only public organisms, a forwarded call too (local federation check 2026-12-17).
   */
  owner?: string;
}

/** How close a suggestion has to be before naming it is help rather than noise. */
const SUGGEST_LIMIT = 5;

/** The route capability that answers one library's guide: its calls, their arguments and its changelog. */
const LIBRARY_GUIDE = 'route:GET /v1/library-packs/{id}';
/** The route capability that lists every library with its id. */
const LIBRARY_LIST = 'route:GET /v1/library-packs';

/**
 * The refusal for an id that names a library (its served file, a /v1/libs path, or a library id)
 * instead of a capability, or null for any other id. The served .js file is browser code and no
 * capability; the guide is LIBRARY_GUIDE, so the answer names it with the input that runs it.
 */
function libraryGuideRefusal(id: string): InvokeRefusal | null {
  const lower = id.toLowerCase();
  const named = /aimeat-[a-z0-9-]*[a-z0-9]/.exec(lower)?.[0];
  const pack = named ? getLibraryPack(named) : undefined;
  if (!pack && !/\/v1\/libs\b|\/v1\/library-packs|library/.test(lower)) return null;
  const packId = pack?.id ?? '<library id>';
  return {
    ok: false, status: 404, code: 'NO_SUCH_CAPABILITY',
    message: `A library file is not a capability. A library's guide, with every call, its arguments and what it answers, `
      + `is the capability ${LIBRARY_GUIDE}: run it with input { "path": { "id": "${packId}" } }. `
      + `${LIBRARY_LIST} lists every library id.`,
    details: {
      did_you_mean: [LIBRARY_GUIDE, LIBRARY_LIST],
      run: { capability: LIBRARY_GUIDE, input: { path: { id: packId } } },
    },
  };
}

export async function invokeNodeCapability(
  config: AimeatConfig, args: InvokeArgs,
): Promise<InvokeSuccess | InvokeRefusal> {
  const id = typeof args.id === 'string' ? args.id.trim() : '';
  if (!id) {
    return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'Name the capability to run. Find one with discover first.' };
  }
  if (NON_INVOKABLE.has(id)) {
    return { ok: false, status: 400, code: 'NOT_INVOKABLE', message: 'That one cannot run itself. Name the capability you actually want.' };
  }
  const capability = findNodeCapability(id);
  // A tool that became an action of another names the call that replaces it (tool-catalog/moved-tools.ts).
  const moved = capability ? null : movedToolMessage(id);
  if (moved) return { ok: false, status: 410, code: 'TOOL_MOVED', message: moved };
  if (!capability) {
    // A library's guide has a capability of its own; a guess at the served file or at /v1/libs gets it by name.
    const library = libraryGuideRefusal(id);
    if (library) return library;
    // A near-miss list beats "not found" for a caller that guessed at a name, and it is free: the
    // catalogue is in memory.
    const near = listAllCapabilities()
      .filter(c => c.id.includes(id) || id.includes(c.segment))
      .slice(0, SUGGEST_LIMIT).map(c => c.id);
    return {
      ok: false, status: 404, code: 'NO_SUCH_CAPABILITY',
      message: 'This node has nothing by that name. Search for what you need with discover, then run it by the id it gives you.',
      details: near.length ? { did_you_mean: near } : undefined,
    };
  }
  if (!args.bearer) {
    return { ok: false, status: 401, code: 'AUTH_REQUIRED', message: 'Sign in first. A capability runs as whoever called it, so this needs your credential.' };
  }

  // A REST route of the contract: the request to that route, with this bearer and nothing else
  // (services/invoke/route-invoke.ts). The route's own middleware decides, exactly as over REST.
  const route = asRouteCapability(capability);
  if (route) return invokeRouteCapability(config, route, args.input, args.bearer);

  const tool = CONNECT_CLI_TOOLS.find(t => t.name === id);
  if (!tool) {
    // The catalogue is built FROM this table, so this is unreachable unless the two are edited
    // apart. Named rather than crashed, because the honest answer is "this node is inconsistent".
    logger.warn('node-invoke: catalogue names a capability the dispatch table does not', { capability: id });
    return { ok: false, status: 500, code: 'CAPABILITY_UNROUTABLE', message: 'This node lists that capability but cannot run it. Tell whoever runs this node.' };
  }

  const input = (args.input && typeof args.input === 'object' && !Array.isArray(args.input))
    ? args.input as Record<string, unknown>
    : {};

  // In process (services/request/injector.ts), so the request runs through the real Express stack,
  // the node's own HTTP server included, with no socket. The address is the loopback one, NOT
  // config.baseUrl, which would add a public-internet hop for a call that never leaves this process.
  // The dispatch is marked for this bearer (auth/injected-request.ts): a session that signed in over
  // MCP OAuth holds a token bound to the MCP endpoint, which a REST route refuses from 4.0.0 from
  // outside, and the mark says this request is the node calling itself for that session. Identity
  // and scopes are still the bearer's, read by the route as before.
  const origin = inProcessOrigin(config);
  const bearer = args.bearer;
  return withInProcessFetch<InvokeSuccess | InvokeRefusal>(config, { forBearer: bearer }, async (fetchIn) => {
    const client = new AimeatClient(origin, bearer);
    client.setFetch(fetchIn);
    const started = Date.now();
    try {
      const response = await tool.handler({
        client,
        config: { node_url: origin, agent: args.agentName, owner: args.owner ?? '' },
        agentPath: encodeURIComponent(args.agentName),
      }, input);
      const duration = Date.now() - started;
      // The capability's own refusal is an ANSWER, not a failure of the dispatcher: hand it back whole
      // so the caller reads the same envelope it would have got calling the route directly.
      if (response && typeof response === 'object' && (response as { ok?: unknown }).ok === false) {
        const err = (response as { error?: { code?: string; message?: string } }).error;
        // THE STATUS IS THE ROUTE'S, NOT OURS. This door's whole claim is that it can do exactly what
        // its caller can do and nothing more, which means a refusal here has to be the refusal the
        // caller would have got at the route — same code AND same status. It reported 400 for
        // everything until 2026-09-01, so a caller could not tell "you are not allowed" (403) from
        // "there is no such thing" (404) from "you asked wrongly" (400), and the equivalence the
        // catalogue's safety rests on was untrue in the one place anyone would look.
        return {
          ok: false,
          status: client.lastStatus >= 400 ? client.lastStatus : 400,
          code: err?.code ?? 'CAPABILITY_REFUSED',
          message: err?.message ?? 'That capability refused the call.',
          details: response,
        };
      }
      return { ok: true, capability: id, result: (response as { data?: unknown })?.data ?? response, duration_ms: duration };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // A thrown handler is usually a contract problem the caller can fix (an undeclared parameter,
      // a missing required one), so it comes back as 400 with the message rather than as a 500.
      return { ok: false, status: 400, code: 'CAPABILITY_ERROR', message };
    }
  });
}
