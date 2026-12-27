/**
 * @file src/services/ai-functions/remote.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Running an AI function that lives on another AIMEAT node (AI functions phase 5,
 *   federation; spec doc-mxjp18xajruw section 20). A function on another node is named with its
 *   owner's full identity, `aifn:<owner>@<node>/<name>`, and runs THERE, as the caller's own account
 *   on that node, on that account's AI and under that node's rules.
 *
 *   HOW THE CALL TRAVELS. Through the MCP proxy, not through a new route: the caller attaches the
 *   other node as an MCP server (`aimeat_mcp_attach` with `peer`, which this node resolves through
 *   its federation peer list on every call and allows only for a peering with routing), signed in
 *   as themselves there: a node's /v1/mcp takes an agent of a person, so it is an agent of theirs on
 *   that node. That stored credential is the caller's identity on the far side,
 *   so the far node's own checks (who may see the function, who pays, its quota, its contract)
 *   answer for the person who asked, and its trace and data map record the run as theirs. This
 *   node calls the far node's `aimeat_capabilities_invoke` with the local id there, through
 *   callRemoteTool, which is the one place a proxied call is checked, attributed and logged
 *   (services/mcp-client/invoke.ts): the person's own usage page lists it as a call to that node.
 *
 *   WHAT IT DOES NOT DO. A workflow, an extension body, an AI job and a schedule call functions of
 *   this node only; a far function is called directly (chat, REST, MCP). A sale on the far node is
 *   that node's contract, made there by the caller's account there.
 * @structure remoteFunctionRef · localFunctionId · remoteCallerOf · runRemoteFunction
 * @usage const remote = remoteFunctionRef(id, config.nodeId); if (remote) return runRemoteFunction(deps, call, remote, input, opts);
 * @version-history
 *   2026-12-26 — The caller also names the publisher's app, so a grant the owner wrote for that app decides
 *     here too (security review portion 76).
 *   v1.1.0 — 2026-12-13 — The door names the acting principal (an app by its GEAI), so the owner's per-server
 *     grant narrows an app here as on POST /v1/mcp-servers/:id/call; only an enabled server, the node's
 *     registry when it takes only the operator's servers, and a node-wide server only where each person
 *     signs in as themselves; an answer that is not a function result is refused; an id naming this node
 *     is this node's function (change-prover run on 81551e5d4f).
 *   v1.0.0 — 2026-12-13 — Initial (AI functions phase 5, federation).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { McpServerRecord } from '../../models/mcp-server-schemas.js';
import { callRemoteTool, statusForRemoteRefusal } from '../mcp-client/invoke.js';
import { nodeWideAdmits } from '../mcp-client/registry.js';
import { takesPersonalSignIn } from '../../models/mcp-server-schemas.js';
import { FUNCTION_NAME_RE } from '../ai-functions-record/definition.js';
import { FunctionRunError } from '../ai-functions-record/run-error.js';
import type { CallerContext } from '../caller-context.js';

/** An AI function on another node, as its full id names it. */
export interface RemoteFunctionRef {
  /** The id as the caller wrote it, `aifn:<owner>@<node>/<name>`. */
  id: string;
  owner: string;
  node: string;
  name: string;
  /** The id the far node knows it by, `aifn:<owner>/<name>`. */
  localId: string;
}

const REMOTE_RE = /^aifn:([a-z0-9][a-z0-9_.-]{0,63})@([A-Za-z0-9][A-Za-z0-9._-]{0,127})\/([a-z0-9][a-z0-9-]{1,59})$/;

/** The far function an id names, or null when the id is this node's own (or not a function id). */
export function remoteFunctionRef(id: string, thisNodeId: string): RemoteFunctionRef | null {
  const m = REMOTE_RE.exec(id);
  if (!m || !FUNCTION_NAME_RE.test(m[3]!)) return null;
  // Its owner's identity on this node is a local function, named without the node.
  if (m[2]!.toLowerCase() === thisNodeId.toLowerCase()) return null;
  return { id, owner: m[1]!, node: m[2]!, name: m[3]!, localId: `aifn:${m[1]}/${m[3]}` };
}

/** An id that names this node's own function with the node (`aifn:<owner>@<this node>/<name>`), as the local id. */
export function localFunctionId(id: string, thisNodeId: string): string {
  const m = REMOTE_RE.exec(id);
  return m && m[2]!.toLowerCase() === thisNodeId.toLowerCase() ? `aifn:${m[1]}/${m[3]}` : id;
}

/** Who asks, as the MCP proxy needs it (services/mcp-client/invoke.ts RemoteCallInput). */
export interface RemoteCaller {
  /** The caller's account on this node: whose attached servers are looked in. */
  ownerGhii: string;
  /** The exact principal that asked. */
  principal: string;
  callerKind: 'owner' | 'agent' | 'app' | 'eco' | 'operator';
  scopes: string[];
  ownerInPerson: boolean;
  /** The `publisher/filename` of an app under a grant (callAuthority), which the owner's grant may name. */
  app?: string;
}

/**
 * The caller as the proxy needs it, or the refusal. A visitor from another node and an anonymous
 * session have no attached servers here; a run on the far node makes model calls in the person's name
 * there, so it asks ai:use here as every function run does (auth/ai-gate.ts).
 */
export function remoteCallerOf(
  session: Pick<CallerContext, 'principal' | 'ownerGhii' | 'kind' | 'visitor' | 'anonymous' | 'has'>,
  authority: { scopes: string[]; ownerInPerson: boolean; app?: string },
  /**
   * Who acts, as the door names it for the MCP proxy: an app grant by its GEAI (callerPrincipal), whose
   * `sub` is its owner's GHII, so the owner's grant for that app narrows it here as on
   * POST /v1/mcp-servers/:id/call. Required: the session's principal would name the owner for an app.
   */
  actingAs: string,
): RemoteCaller {
  if (session.visitor || session.anonymous) {
    throw new FunctionRunError('FUNCTION_CALLER_NOT_SUPPORTED', 403, 'A function on another node runs through a node you have attached as your own account; a visitor or an anonymous session has none here.');
  }
  if (!session.has('ai:use')) {
    throw new FunctionRunError('SCOPE_DENIED', 403,
      'Running an AI function makes model calls in your owner\'s name, which needs the permission ai:use. The owner gives it to this agent or app on its page in Settings & Controls.',
      { required: 'ai:use' });
  }
  const callerKind = session.kind === 'ecosystem' ? 'eco' : session.kind === 'agent' || session.kind === 'app' ? session.kind : 'owner';
  return { ownerGhii: session.ownerGhii, principal: actingAs, callerKind, scopes: authority.scopes, ownerInPerson: authority.ownerInPerson, ...(authority.app ? { app: authority.app } : {}) };
}

/**
 * The enabled server naming that node: the caller's own first, unless the node calls only its operator's
 * servers (mcp.remote_registry_only), then one the operator offers them. A node-wide server counts only
 * when each person signs in to it as themselves (per-user-oauth): one shared credential would run the
 * function as that credential's account, not as the caller.
 */
async function peerServerFor(storage: Storage, config: AimeatConfig, ownerGhii: string, node: string): Promise<McpServerRecord | null> {
  const names = (s: McpServerRecord) => s.enabled && s.transport.kind === 'aimeat' && s.transport.peerNodeId.toLowerCase() === node.toLowerCase();
  if (!config.mcpRemoteRegistryOnly) {
    const own = (await storage.listMcpServers({ ownership: 'owner', ownerGhii })).find(names);
    if (own) return own;
  }
  return (await storage.listMcpServers({ ownership: 'node', enabled: true }))
    .find(s => names(s) && takesPersonalSignIn(s) && nodeWideAdmits(s, ownerGhii)) ?? null;
}

/** The far side's refusal as `Invoke failed: CODE: message`, which aimeat_capabilities_invoke answers. */
function refusalOf(content: unknown): { code: string; message: string } {
  const first = Array.isArray(content) ? content[0] as { text?: unknown } | undefined : undefined;
  const text = typeof first?.text === 'string' ? first.text : '';
  const m = /^Invoke failed: ([A-Z][A-Z0-9_]{1,63}): ([\s\S]*)$/.exec(text);
  if (m) return { code: m[1]!, message: m[2]!.slice(0, 1000) };
  const coded = /^([A-Z][A-Z0-9_]{1,63}): ([\s\S]*)$/.exec(text);
  if (coded) return { code: coded[1]!, message: coded[2]!.slice(0, 1000) };
  return { code: 'PEER_REFUSED', message: text.slice(0, 1000) || 'The other node refused the call.' };
}

/**
 * Run a far function as the caller's account on its node and answer what that node answered: the
 * result, the version and the place, plus `node`. A refusal from the far node keeps its code.
 */
export async function runRemoteFunction(
  deps: { storage: Storage; config: AimeatConfig },
  caller: RemoteCaller,
  ref: RemoteFunctionRef,
  input: unknown,
  opts: { version?: string; dryRun?: boolean } = {},
): Promise<Record<string, unknown>> {
  const server = await peerServerFor(deps.storage, deps.config, caller.ownerGhii, ref.node);
  if (!server) {
    throw new FunctionRunError('PEER_NOT_ATTACHED', 404,
      `${ref.id} is on the node ${ref.node}. To run it, attach that node first (aimeat_mcp_attach with peer "${ref.node}"), signed in as yourself there (an agent of yours on that node); the function then runs as you there, on your AI on that node.`,
      { node: ref.node });
  }
  const args: Record<string, unknown> = {
    id: ref.localId, input: input ?? {},
    ...(opts.version ? { version: opts.version } : {}),
    ...(opts.dryRun ? { dry_run: true } : {}),
  };
  const r = await callRemoteTool({
    storage: deps.storage, config: deps.config, server, tool: 'aimeat_capabilities_invoke', args,
    caller: caller.principal, callerKind: caller.callerKind, scopes: caller.scopes, ownerInPerson: caller.ownerInPerson, app: caller.app,
  });
  if (!r.ok) throw new FunctionRunError(r.code, statusForRemoteRefusal(r.code), `${ref.node}: ${r.message}`, { node: ref.node });
  if (r.isError) {
    const refused = refusalOf(r.content);
    throw new FunctionRunError(refused.code, 502, `${ref.node} refused the run: ${refused.message}`, { node: ref.node, peer_code: refused.code });
  }
  const first = Array.isArray(r.content) ? r.content[0] as { text?: unknown } | undefined : undefined;
  const unreadable = () => new FunctionRunError('PEER_ANSWER_UNREADABLE', 502, `${ref.node} answered, but not with a function result.`, { node: ref.node });
  let parsed: unknown;
  try {
    parsed = JSON.parse(typeof first?.text === 'string' ? first.text : '');
  } catch {
    throw unreadable();
  }
  // A function's answer is an object whose `result` is an object (services/capabilities/invoke.ts).
  const answer = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  if (!answer || !answer.result || typeof answer.result !== 'object' || Array.isArray(answer.result)) throw unreadable();
  return { ...answer, capability: ref.id, node: ref.node };
}
