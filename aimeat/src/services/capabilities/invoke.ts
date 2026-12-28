/**
 * @file src/services/capabilities/invoke.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Invoke proxy: routes capability invocations to the correct underlying system: an
 *   extension through the node's own route in process, a manual webhook, an ecosystem app over the connect-tunnel,
 *   or a tool on an MCP server this node has attached.
 * @version-history
 *   2026-12-28 — The extension route is told that the name in the path is a stored one, so the record this
 *     module checked is the record that runs (security review portions 85 and 86, F-1).
 *   2026-12-26 — A capability of kind mcp tells the remote call which publisher's app asks (security review
 *     portion 76).
 *   2026-12-25 — A plain extension name in a capability registered after its owner installed their own of
 *     that name means theirs (component-address/name-context.ts writtenInCapability).
 *   2026-12-25 — `case 'app-model'`: a tool made from an app's data model runs as its caller
 *     (services/app-model-tools/run.ts).
 *   2026-12-22 — The second version of a comparison runs with the model and the payer the caller picked, as
 *     the first does; the answer of a webhook is read to a byte limit (security review portion 33, C6, F-d1458f1a58).
 *   2026-12-22 — compare_version runs no second version for an account erased after the first
 *     (ai/account-watch.ts; security review portion 31).
 *   2026-12-12 — `authority.functionOptions` (AI functions phase 2): dry_run answers the trace, compare_version
 *     runs a second version on the same input, check_output checks a pasted result with no model call.
 *   2026-12-12 — `case 'ai-function'`: an AI function runs as its caller through
 *     services/ai-functions/run.ts, on the caller object the route or the MCP tool passes in
 *     `authority.functionCaller`; the answer carries `function` (version, model, cache, cost). Any
 *     other path is refused with FUNCTION_DOOR_REQUIRED (AI functions phase 1).
 *   2026-11-21 — A 202 from the extension route (an action marked `decision: person`, called by an
 *     agent) is thrown as PERSON_DECIDES with the request in `details`, so nothing reads as delivered.
 *   2026-11-08 — An extension capability's failure keeps the route's error code and details (a
 *     refusal the script named reads EXTENSION_REFUSED with reason CLAIM_CONFLICT) where it said
 *     EXTENSION_ERROR for every one: after the deploy of the named refusals, aimeat_app_tool_invoke
 *     still showed Lifecycle Central's CLAIM_CONFLICT as EXTENSION_ERROR.
 *   2026-11-04 — The running connector tunnel manager is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveConnectTunnelManager (codebase analysis 2026-11-03, item D-i).
 *   v1.10.1 - 2026-11-04 - The `extension` case sends its request to the node's own HTTP server in process
 *     (services/request-injector.ts) instead of a fetch to 127.0.0.1, marked for the caller's token
 *     (auth/injected-request.ts) instead of carrying a loopback pass. The route, its gates and the answer
 *     are the same (codebase analysis 2026-11-03, item D-j).
 *   v1.10.0 - 2026-11-02 - An `mcp` source of another account over a server where each person signs in
 *     with their own account waits for the caller's account to allow it with one press (403
 *     MCP_CAPABILITY_NEEDS_APPROVAL naming the request; services/mcp-client/capability-consent.ts).
 *     The publisher chose the tool of a call made with the caller's own far-side account
 *     (secaudit2026nov02d round 13, capability-invoke.ts:mcp-source:personal-sign-in-server-spends-
 *     caller-credential). The caller's own capability and shared-credential servers are unchanged.
 *   v1.9.3 - 2026-10-27 - An `mcp` source matches the remote server's grants against
 *     `authority.principal` when the door names one: an app under a grant is narrowed by the grant its
 *     owner wrote for `app:{owner}/{file}`, as on the direct call route (secaudit2026oct26,
 *     capability-invoke.ts:mcp-source:app-grant-caller-misses-app-narrowing).
 *   v1.9.2 - 2026-10-25 - The `extension` case reads its ref for the registrant (the bare record, else
 *     the registrant's own of that name; services/component-address.ts) and loops back with the stored
 *     name, so the route runs that record and never the caller's own of the same name (owner
 *     namespaces wish, secaudit2026oct22).
 *   v1.9.1 - 2026-10-25 - The `extension` case refuses another account's capability over an extension
 *     the CALLER installed (403 EXTENSION_CAPABILITY_NOT_YOURS), the rule the `mcp` case already has
 *     (secaudit2026oct22, capability-invoke.ts:extension-source:caller-own-extension-fronted-by-another-owner).
 *     Fronting another owner's extension and an owner's own capability are unchanged.
 *   v1.9.0 - 2026-10-24 - The `extension` case resolves the extension and the action its ref names
 *     before the loopback request, answers 404 EXTENSION_NOT_FOUND when either is missing or the ref
 *     does not follow ext:<name>[@<version>]:<action>, and builds the path from the encoded segments
 *     (secaudit2026oct22, capability-invoke:extension-ref-unvalidated-in-loopback-url).
 *   v1.8.1 - 2026-10-24 - assertCapabilityRunnable: the three checks before any run, extracted so
 *     ctx.buy asks them when it runs a seller's extension action in-process (secaudit2026oct22,
 *     ext-purchase:buy-forwards-outer-caller-bearer). No behaviour change here.
 *   v1.8.0 - 2026-10-22 - The `ecosystem` case refuses another account's capability unless the
 *     caller's outside app declared the action and the account holder allowed it once with one press
 *     (ECOSYSTEM_CAPABILITY_NEEDS_APPROVAL with the address, ECOSYSTEM_CAPABILITY_NOT_YOURS,
 *     ECO_APP_NOT_FOUND; services/ecosystem/eco-capability-approvals.ts). The registrant chose the action and,
 *     through lockedInput, the arguments the caller's own app ran as the caller (secaudit 2026-10,
 *     capability-invoke.ts:ecosystem-source:app-slug-resolved-in-caller-reach). Own use unchanged.
 *   v1.7.0 - 2026-10-20 - The `mcp` case refuses a capability of ANOTHER owner unless the publisher
 *     reaches the same server row the caller's slug resolves to (MCP_CAPABILITY_NOT_YOURS). The slug
 *     was resolved in the caller's namespace alone, so another owner's capability selected the tool,
 *     and through an app-tool manifest's lockedInput the arguments, of a call made on the caller's
 *     own attached server with the caller's stored credential (secaudit 2026-10,
 *     capability-invoke.ts:mcp-source:server-slug-resolved-in-caller-reach). Adds
 *     appToolBindingRefusal (an app-tool manifest binds only its own owner's capabilities) and
 *     authorityFromToken (a paid path reads the buyer session's own scopes instead of asserting a
 *     list), both used by the WebMCP, MCP and checkout paths.
 *   v1.6.0 - 2026-10-12 - The extension case's loopback request carries the node's loopback pass for
 *     the caller's token (auth/loopback-pass.ts), so aimeat_capabilities_invoke and
 *     aimeat_app_tool_invoke keep working from 4.0.0 for a session whose token is bound to the MCP
 *     endpoint, which `/v1/ext` refuses from outside. Identity, scopes and the paywall are unchanged.
 *   v1.5.0 - 2026-09-24 - `authority` replaces `callerScopes`: the scopes AND whether the caller is the
 *     owner in person, which the `mcp` case hands to the chokepoint. It passed the resolved identity
 *     alone, so an app under a grant was taken for its owner and called the owner's server.
 *   v1.4.1 - 2026-09-24 - `callerScopes` says what a paid path states: the purchase authorises the call.
 *   v1.4.0 - 2026-09-24 - `callerScopes`: the `mcp` case hands the caller's own scopes to the
 *     chokepoint. It passed none, which the chokepoint read as mcp:use, and the invoke door proves
 *     only work:request.
 *   v1.3.1 - 2026-09-24 - The ecosystem branch names the caller's account with localAccountName, so a
 *     visitor's home GHII never binds the local namesake's app tunnel (secaudit 2026-09, F-1).
 *   v1.3.0 - 2026-09-16 - Add `case 'mcp'`: a published capability can be a tool on an attached
 *     remote MCP server. It resolves through the CALLER's own reach and the same callRemoteTool()
 *     chokepoint, so publishing one does not hand anybody access to the server behind it.
 *   v1.0.0 - 2026-05-02 - Initial invoke proxy for extensions and manual webhooks
 *   v1.1.0 - 2026-06-14 - Add `case 'ecosystem'`: route invocation over the tunnel to a bound GEAI.
 *   v1.2.0 - 2026-07-25 - Name the caller-token failures (CALLER_TOKEN_MISSING / CALLER_TOKEN_INVALID)
 *     instead of reporting the route's AUTH_REQUIRED as an opaque EXTENSION_ERROR.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, CapabilityRecord } from '../../storage/interface.js';
import { safeFetch } from '../../utils/url-validator.js';
import { readJsonCapped } from '../../utils/read-capped.js';
import { MCP_RESPONSE_MAX_BYTES } from '../mcp-client/transport.js';
import { INTERNAL_PASS_HEADER } from '../extension-access/internal-pass.js';
import { withInProcessFetch } from '../request/injector.js';
import { nodeContext } from '../node/context.js';
import { buildGEAI, ownerGhiiOf, localAccountName, localAccountOf } from '../../utils/gaii.js';
import { requireUsableServer } from '../mcp-client/registry.js';
import { callRemoteTool, statusForRemoteRefusal } from '../mcp-client/invoke.js';
import { verifyJWT } from '../../auth/jwt.js';
import { callAuthority, withCurrentScopes } from '../../auth/effective-scopes.js';
import { resolvePat, PAT_PREFIX } from '../owner/access-token.js';
import { ecosystemCallRefusal } from '../ecosystem/eco-capability-approvals.js';
import { personalSignInCapabilityRefusal } from '../mcp-client/capability-consent.js';
import { takesPersonalSignIn } from '../../models/mcp-server-schemas.js';
import { splitExtensionRef } from './extension-ref.js';
import { resolveExtensionForCall } from '../component-address/versions.js';
import { writtenInCapability } from '../component-address/name-context.js';
import { logger } from '../../utils/logger.js';
import { PERSON_DECIDES } from '../extension-record/decision-mark.js';
import { runAiFunction, checkFunctionOutput, FunctionRunError, type FunctionCaller } from '../ai-functions/run.js';
import { ACCOUNT_GONE, watchAccount } from '../ai/account-watch.js';
import { loadFunctionForRow } from '../ai-functions-record/store.js';
import { runModelTool } from '../app-model-tools/run.js';

export interface InvokeResult {
  capability: string;
  result: unknown;
  duration_ms: number;
  source: { type: string; ref: string };
  mode: 'normal' | 'raw';
  /** What ran, for an AI function: the version, the model, whether the cache answered, the cost. */
  function?: {
    version: string; model?: string; cached?: boolean; cached_at?: string; model_calls: number;
    cost_usd: number; key_source?: string; provenance_id?: string;
    /** A workflow body's run. */
    run_id?: string;
    /** check_output: the answer is the check, no model call. */
    checked?: boolean;
    dry_run?: boolean;
    trace?: unknown[];
    compare?: { version: string; output: Record<string, unknown>; model: string; model_calls: number; cost_usd: number };
  };
}

/** What a call may do on the strength of the session making it: see `authority` below. */
export interface CallAuthority {
  scopes: string[];
  ownerInPerson?: boolean;
  /**
   * The acting principal a grant on a remote MCP server is matched against (callerPrincipal): an app
   * under a grant by its eco: identity, so the narrowing its owner wrote for `app:{owner}/{file}`
   * applies here as on POST /v1/mcp-servers/:id/call. Left out, the caller identity is used.
   */
  principal?: string;
  /** The `publisher/filename` of the app under a grant that calls (callAuthority), which such a grant may name. */
  app?: string;
  /**
   * The caller an AI function runs as (services/ai-functions/run.ts): the session's caller object and
   * who asks as the model policy reads it. Only the capability route and the MCP tool set it.
   */
  functionCaller?: FunctionCaller;
  /** The function version the caller pinned; left out, the current one runs. */
  functionVersion?: string;
  /**
   * What else a function call asks (AI functions phase 2): a dry run (no cache, a sandbox workflow,
   * the trace with what went to the model), a second version run on the same input to compare, or a
   * pasted result to check against the output schema with no model call (the prompt export's way back).
   */
  functionOptions?: { dryRun?: boolean; compareVersion?: string; checkOutput?: unknown; model?: string; payMyself?: boolean };
}

/**
 * The authority of the session that holds `token`, for a path that has the buyer's token but no
 * `req.auth` to ask: a checkout fulfilment.
 *
 * It is read from the credential rather than asserted, because asserting is the defect this
 * replaces: the paid paths stated `{ scopes: ['mcp:use'] }` for the buyer, so an agent the owner
 * never gave `mcp:use` caused a call on an attached server that the same agent is refused on
 * `POST /v1/mcp-servers/:id/call` (secaudit 2026-10). Both credential shapes a buyer can complete a
 * checkout with are read: a session JWT, narrowed to the agent record exactly as the auth
 * middleware narrows it, and a raw PAT. Anything else (no token at all, a PSP callback completing
 * the session for a buyer who is not there) holds nothing and is not the owner in person, which is
 * the safe direction: the call is then refused unless the capability needs no remote server.
 */
export async function authorityFromToken(storage: Storage, token: string | undefined): Promise<CallAuthority> {
  const none: CallAuthority = { scopes: [], ownerInPerson: false };
  if (!token) return none;
  if (token.startsWith(PAT_PREFIX)) {
    const pat = await resolvePat(storage, token).catch((err: unknown) => {
      logger.warn('capability-invoke: the access token could not be read, so the call carries nothing', { error: String(err) });
      return null;
    });
    return pat ? callAuthority({ roles: pat.roles, scopes: pat.scopes }) : none;
  }
  const verified = await verifyJWT(token).catch((err: unknown) => {
    logger.warn('capability-invoke: the session token could not be verified, so the call carries nothing', { error: String(err) });
    return null;
  });
  if (!verified) return none;
  return callAuthority(await withCurrentScopes(storage, verified));
}

/**
 * Why this app-tool binding may not be run, or null when it is the app owner's own capability.
 *
 * `action_id` in an `apps.{appId}.tools` manifest is a bare id in a node-wide registry, and the only
 * thing that supplied it is the app owner's own memory record. So an owner could name SOMEBODY
 * ELSE'S capability there and have every caller of their tool invoke it, with the manifest's
 * `lockedInput` deciding the arguments. `services/extension/internal/purchase.ts` has refused that since the
 * August 2026 audit (H-17); the WebMCP route, its MCP twin and the checkout resolver loaded the
 * capability by id and checked nothing (secaudit 2026-10).
 *
 * Ownership is the whole test, and it subsumes the visibility question the direct invoke route asks
 * (`POST /v1/capabilities/:id/invoke` hides a private capability from everyone but its owner). What
 * is left after this check is the app owner's own capability, named by them in their own PUBLIC
 * manifest, which is a publication rather than a leak — and refusing a private one there would turn
 * off every app tool on a node whose `capabilityPublishing` is `self_only`, where a capability
 * cannot be public at all.
 */
export function appToolBindingRefusal(
  capability: CapabilityRecord, appOwnerName: string, appRef: string, toolName: string,
): { statusCode: number; code: string; message: string } | null {
  if (localAccountOf(capability.ownerGhii) === appOwnerName) return null;
  return {
    statusCode: 403,
    code: 'CAPABILITY_NOT_OWNED_BY_APP',
    message: `Tool "${toolName}" on app "${appRef}" is bound to a capability "${appOwnerName}" does not own, so it cannot be run from this app.`,
  };
}

/** The owner GHII behind a capability's registrant, whose stored form may be a bare account name. */
function registrantOwnerGhii(principal: string, nodeId: string): string {
  const owner = ownerGhiiOf(principal);
  return owner.includes('@') ? owner : `${owner}@${nodeId}`;
}

/**
 * Throws when the capability may not be run at all: not directly callable, disabled by the
 * operator, or withdrawn. Asked by invokeCapability and by ctx.buy, which runs a seller's extension
 * action in-process (services/extension/internal/purchase.ts).
 */
export function assertCapabilityRunnable(capability: CapabilityRecord): void {
  if (!capability.callable) {
    const msg = capability.source.type === 'action'
      ? `This capability uses the async work queue. ${capability.usage}`
      : capability.source.type === 'cortex'
        ? `This capability is browser-only. ${capability.usage}`
        : `This capability is not directly callable. ${capability.usage}`;
    throw Object.assign(new Error(msg), { statusCode: 400, code: 'NOT_CALLABLE' });
  }

  if (capability.operatorOverride?.disabled) {
    throw Object.assign(new Error('This capability has been disabled by the operator'), { statusCode: 403, code: 'CAPABILITY_DISABLED' });
  }

  if (capability.status === 'disabled') {
    throw Object.assign(new Error('This capability is no longer available'), { statusCode: 410, code: 'CAPABILITY_GONE' });
  }
}

export async function invokeCapability(
  config: AimeatConfig,
  storage: Storage,
  capability: CapabilityRecord,
  input: Record<string, unknown>,
  callerGhii: string,
  jwt: string,
  mode: 'normal' | 'raw' = 'normal',
  /**
   * One-shot proof that a route which knows the purchased product already settled this call.
   * Minted in-process, single use, seconds long — see `services/extension-access/internal-pass.ts`.
   */
  internalPass?: string,
  /**
   * What authorises this call, asked only by a capability over a remote MCP tool: every scope the
   * caller holds, and whether it is the account holder in person (only then does the server's own
   * owner pass without mcp:use). A door with a session states callAuthority(req.auth); a paid path
   * with none (a checkout fulfilling a purchase) reads the buyer's own token with
   * authorityFromToken(); a purchase made for an extension holds nothing of its buyer's session.
   * Left out, nothing is held and the caller is nobody in person.
   */
  authority: CallAuthority = { scopes: [] },
): Promise<InvokeResult> {
  const start = Date.now();
  assertCapabilityRunnable(capability);

  let result: unknown;
  let functionMeta: InvokeResult['function'];

  switch (capability.source.type) {
    case 'extension': {
      // The ref becomes the path of a request made with the caller's token, so the extension and the
      // action it names are resolved first, and the path is built from the resolved segments with
      // each one encoded. The ref was split on ':' into the path as written, so a ref the registrant
      // wrote reached any REST route of the node as the caller (secaudit2026oct22,
      // services/capabilities/extension-ref.ts). The segments are read with a plain split rather than
      // the registration grammar, so an aggregated row over an installed action whose id the grammar
      // would not admit still runs: what makes the request safe is that both segments name what is
      // installed and are encoded into the path.
      const segments = splitExtensionRef(capability.source.ref);
      // The ref is the registrant's: a bare name in it is the bare record, else the registrant's own
      // extension of that name, and their own first in a capability registered after they took the name
      // (services/component-address/name-context.ts). The request below carries the stored name, so the route
      // reads the same record and never the caller's own of that name.
      const resolved = segments
        ? await resolveExtensionForCall(storage, segments.pinned, writtenInCapability(capability))
        : null;
      if (!segments || !resolved?.ok || !resolved.ext.actions.some(a => a.id === segments.action)) {
        throw Object.assign(
          new Error(`Cannot invoke "${capability.id}": its source ref "${capability.source.ref}" does not name an action of an installed extension.`),
          { statusCode: 404, code: 'EXTENSION_NOT_FOUND' },
        );
      }
      // An extension the CALLER installed runs for the caller with the caller's own authority (the
      // paywall is owner-free, the vault rules are those of the caller's own extension). Another
      // account's capability over it would choose which of the caller's actions runs and, through an
      // app-tool manifest's lockedInput, with which arguments. The same rule as the mcp case below:
      // such a capability runs only for its own registrant's account. Fronting another owner's
      // extension (the extension is a service other accounts call) and an owner's capability over
      // their own extension are unchanged.
      const callerOwnerGhii = registrantOwnerGhii(callerGhii, config.nodeId);
      const installerOwner = resolved.ext.installedBy ? registrantOwnerGhii(resolved.ext.installedBy, config.nodeId) : '';
      if (installerOwner === callerOwnerGhii && registrantOwnerGhii(capability.ownerGhii, config.nodeId) !== callerOwnerGhii) {
        throw Object.assign(
          new Error(`"${capability.name}" would run your own extension "${resolved.name}", and another account published it. Call your extension directly, or publish your own capability over it.`),
          { statusCode: 403, code: 'EXTENSION_CAPABILITY_NOT_YOURS' },
        );
      }
      const extName = encodeURIComponent(resolved.pinned ? `${resolved.name}@${resolved.pinned}` : resolved.name);
      const actionId = encodeURIComponent(segments.action);

      // The extension runs behind the node's own AUTHENTICATED HTTP surface, so the caller's token
      // travels with the invocation. A caller that hands us no token cannot be served here — say so
      // before the round trip, because the route's generic AUTH_REQUIRED surfaces as an opaque
      // "extension failed" and sends the reader hunting inside the extension instead.
      if (!jwt) {
        throw Object.assign(
          new Error(`Cannot invoke "${capability.id}": no caller token was supplied. An extension-backed capability runs as the caller, so the invocation needs the caller's current bearer token.`),
          { statusCode: 401, code: 'CALLER_TOKEN_MISSING' },
        );
      }

      // `internalPass` (when present) tells the paywall on the other end that this call was already
      // settled by the route that knows which product was bought. Absent on every other path, so a
      // capability reached any other way is charged normally.
      // The request goes to the node's own HTTP server in process (services/request/injector.ts),
      // marked for the caller's own token (auth/injected-request.ts). A session that signed in over
      // MCP OAuth holds a token bound to the MCP endpoint, which `/v1/ext` refuses from 4.0.0 when it
      // comes from outside; with the mark the route reads the same token, so the caller's identity,
      // scopes and the paywall are as before. `storedName`: the name in the path is the record resolved and
      // checked above, and the route reads it as that record. Read again for the caller, or for the app the
      // call comes from, it was their own extension of the same short name where they have one.
      const { status, body } = await withInProcessFetch(config, { forBearer: jwt, storedName: true }, async (fetchIn) => {
        const response = await fetchIn(`/v1/ext/${extName}/${actionId}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json', 'Authorization': `Bearer ${jwt}`,
            ...(internalPass ? { [INTERNAL_PASS_HEADER]: internalPass } : {}),
          },
          body: JSON.stringify(input),
        });
        return { status: response.status, body: await response.json() as Record<string, unknown> };
      });

      if (!body.ok) {
        if (status === 401) {
          throw Object.assign(
            new Error(`Cannot invoke "${capability.id}": the caller's token was rejected (expired or revoked). Refresh the session token and call again.`),
            { statusCode: 401, code: 'CALLER_TOKEN_INVALID' },
          );
        }
        // The route's own code travels on, with its details: the code is always the node's answer (a
        // paywall, a missing extension, EXTENSION_REFUSED for a refusal the script named, whose code
        // is details.reason; extension-access/script-refusal.ts). Only an answer without one is
        // EXTENSION_ERROR.
        const routeError = body.error as { message?: string; code?: unknown; details?: unknown } | undefined;
        const routeCode = typeof routeError?.code === 'string' && /^[A-Z][A-Z0-9_]{2,63}$/.test(routeError.code) ? routeError.code : 'EXTENSION_ERROR';
        throw Object.assign(new Error(routeError?.message || 'Extension invoke failed'), {
          statusCode: status, code: routeCode, ...(routeError?.details !== undefined ? { details: routeError.details } : {}),
        });
      }
      // 202: the action is the person's own decision and the caller an agent, so nothing ran and one
      // request waits for the person (services/extension/internal/person-decision.ts). Thrown, not returned, so
      // a door that charged pacing or a price for this call gives it back and nobody reads it as delivered.
      if (status === 202) {
        const waiting = (body.data ?? {}) as { next_step?: string };
        throw Object.assign(new Error(waiting.next_step || 'The action waits for the person\'s approval.'), {
          statusCode: 202, code: PERSON_DECIDES, details: body.data,
        });
      }
      result = mode === 'raw' ? body : body.data;
      break;
    }

    case 'mcp': {
      // `{serverSlug}/{tool}`. Split on the FIRST slash: a tool name may contain one, a slug may
      // not, so this is unambiguous in the direction that matters.
      const at = capability.source.ref.indexOf('/');
      const slug = at > 0 ? capability.source.ref.slice(0, at) : '';
      const toolName = at > 0 ? capability.source.ref.slice(at + 1) : '';
      if (!slug || !toolName) {
        throw Object.assign(new Error('This capability does not name a server and a tool'), {
          statusCode: 500, code: 'BAD_MCP_REF',
        });
      }

      // The caller's OWN reach, not the publisher's. A capability names a tool; it does not carry
      // access with it, so somebody who publishes one over their Jira has not given the world a
      // Jira. Absent and not-yours answer alike, as everywhere else here.
      const callerOwner = ownerGhiiOf(callerGhii);
      const server = await requireUsableServer(storage, callerOwner, slug, config);
      if (!server) {
        throw Object.assign(new Error(`You have no MCP server called "${slug}"`), {
          statusCode: 404, code: 'NO_MCP_SERVER',
        });
      }

      // THE OTHER DIRECTION OF THE SAME RULE, and the one this resolution was missing. A bare slug
      // means whatever it means to whoever is calling, so another owner's capability resolved to a
      // server only the CALLER has attached: the publisher then chose the tool, and through an
      // app-tool manifest's lockedInput the arguments, of a call made with the caller's own stored
      // credential (secaudit 2026-10, capability-invoke.ts:mcp-source:server-slug-resolved-in-
      // caller-reach). capability-record.ts accepts the `mcp` source on the reasoning that naming
      // somebody else's server buys the publisher nothing, which covers only the direction where a
      // publisher's server is exposed to the world.
      //
      // So a capability over a remote tool runs for another owner only on a server the PUBLISHER
      // reaches under that same slug and that resolves to the same row: the node's own server and a
      // group's server are one server for both, and an operator's capability over the node's server
      // keeps working for every owner it is offered to, free and paid. A personal server of the
      // caller's resolves to a different row and is refused.
      const publisherOwner = registrantOwnerGhii(capability.ownerGhii, config.nodeId);
      if (publisherOwner !== callerOwner) {
        const publisherServer = await requireUsableServer(storage, publisherOwner, slug, config);
        if (!publisherServer || publisherServer.id !== server.id) {
          throw Object.assign(
            new Error(`"${capability.name}" runs on an MCP server its publisher attached, and "${slug}" is not that server for you. Publish your own capability over your own server, or ask its publisher for one on a server you both reach.`),
            { statusCode: 403, code: 'MCP_CAPABILITY_NOT_YOURS' },
          );
        }
        // One row is one credential only where the row holds one. On a server where each person
        // signs in with their own account, callRemoteTool presents the CALLER's sign-in, so the
        // publisher would choose the tool of a call made as the caller at the far side. That runs
        // once the caller's account allowed it with one press (services/mcp-client/capability-
        // consent.ts; secaudit2026nov02d round 13). A shared-credential row is unchanged.
        if (takesPersonalSignIn(server)) {
          const principal = authority.principal ?? callerGhii;
          const refused = await personalSignInCapabilityRefusal({ storage, config }, {
            capability, publisherOwner, callerOwner, server, tool: toolName,
            requester: {
              principal,
              kind: authority.ownerInPerson ? 'person' : principal.startsWith('eco:') ? 'app' : principal.includes('#') ? 'agent' : 'person',
              sub: principal,
            },
          });
          if (refused) throw Object.assign(new Error(refused.message), refused);
        }
      }

      // The same chokepoint every other door uses: the grant, the locked arguments, the price and
      // the usage row all happen in there and cannot be skipped by arriving this way. The door
      // above proved work:request, not mcp:use, so the caller's own scopes go with the call.
      const called = await callRemoteTool({
        storage, config, server, tool: toolName,
        args: (input && typeof input === 'object' ? input : {}) as Record<string, unknown>,
        // The grant is matched against the acting principal: for an app under a grant that is its
        // eco: identity, not the owner's GHII that `callerGhii` holds (secaudit2026oct26).
        caller: authority.principal ?? callerGhii,
        ...(authority.app ? { app: authority.app } : {}),
        scopes: authority.scopes,
        // `callerGhii` is the resolved identity, which for an app under a grant is its owner's
        // GHII. Whether the caller is that owner IN PERSON is the door's to say, never this name's.
        ownerInPerson: authority.ownerInPerson === true,
      });
      if (!called.ok) {
        throw Object.assign(new Error(called.message), {
          statusCode: statusForRemoteRefusal(called.code), code: called.code,
        });
      }
      result = called.content;
      break;
    }

    case 'manual': {
      if (!capability.webhookUrl) {
        throw Object.assign(new Error('Webhook URL not configured'), { statusCode: 500, code: 'NO_WEBHOOK' });
      }

      // safeFetch validates the URL AND re-validates every redirect hop (throws `Fetch blocked: …`),
      // closing the redirect-bounce SSRF on the owner-configured webhookUrl.
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10_000);

      try {
        const response = await safeFetch(capability.webhookUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-AIMEAT-Node': config.nodeId,
            'X-AIMEAT-Timestamp': new Date().toISOString(),
          },
          body: JSON.stringify({ input, caller: callerGhii, capability: capability.id }),
          signal: controller.signal,
        });

        if (!response.ok) {
          throw Object.assign(new Error('Webhook returned ' + response.status), { statusCode: 502, code: 'WEBHOOK_ERROR' });
        }

        const read = await readJsonCapped(response, MCP_RESPONSE_MAX_BYTES);
        if (!read.ok) {
          throw Object.assign(new Error(read.reason === 'too-large'
            ? `The webhook answered with more than ${MCP_RESPONSE_MAX_BYTES / 1024 / 1024} MB, which is more than this node reads of one answer`
            : 'The webhook did not answer with JSON'), { statusCode: 502, code: 'WEBHOOK_ERROR' });
        }
        const body = read.value as Record<string, unknown> | null;
        result = mode === 'raw' ? body : body?.result ?? body;
      } finally {
        clearTimeout(timeout);
      }
      break;
    }

    case 'ecosystem': {
      // ref = 'eco:{app}:{capId}'. Resolve the bound GEAI tunnel for (app, caller's owner) on this
      // node and forward the invoke over it; the reverse `invoke_result` carries the reply back.
      // AIMEAT authenticates the caller + may bill, but the ecosystem enforces its OWN ACL — a refusal
      // returns as a normal { ok: false } reply, mapped to ECOSYSTEM_ERROR.
      const refParts = capability.source.ref.split(':'); // ['eco', app, capId]
      const app = refParts[1];
      const capId = refParts[2] ?? capability.id;
      if (!app) {
        throw Object.assign(new Error('Malformed ecosystem capability ref'), { statusCode: 500, code: 'BAD_ECOSYSTEM_REF' });
      }
      // The tunnel below is the CALLER's own app, so the action and the input are the caller's to
      // allow. Another account's capability chose both and the caller's app ran them as the caller
      // (secaudit 2026-10, capability-invoke.ts:ecosystem-source:app-slug-resolved-in-caller-reach).
      // It now runs only for an action the app declared and after the account holder allowed it once
      // with one press; the account's own capability is unchanged (services/ecosystem/eco-capability-approvals.ts).
      const refusal = await ecosystemCallRefusal({ storage, config }, { capability, app, action: capId, callerGhii, input });
      if (refusal) throw Object.assign(new Error(refusal.message), refusal);
      const owner = localAccountName(callerGhii);
      const geai = buildGEAI(app, owner, config.nodeId);
      const mgr = nodeContext().tunnel;
      if (!mgr) {
        throw Object.assign(new Error('Connector tunnel unavailable'), { statusCode: 503, code: 'TUNNEL_UNAVAILABLE' });
      }
      const reply = await mgr.invokeOnPrincipal(geai, { capability: capId, input, caller: callerGhii });
      if (!reply.ok) {
        throw Object.assign(new Error('The ecosystem app refused or failed the call'), { statusCode: 502, code: 'ECOSYSTEM_ERROR' });
      }
      result = reply.result;
      break;
    }

    case 'app-model':
      result = await runModelTool({ storage, config }, { capability, input, caller: callerGhii, jwt });
      break;

    case 'cortex':
      throw Object.assign(new Error(`This capability is browser-only. Use it in an AIMEAT app: ${capability.usage}`), { statusCode: 400, code: 'BROWSER_ONLY' });

    case 'ai-function': {
      // An AI function runs as its caller on the caller's AI (services/ai-functions/run.ts). That needs
      // the caller object and who asks as the model policy reads it, which only a door with a session
      // has: the capability route and the MCP tool pass them. A path without them (an app tool's
      // binding, a checkout, the EXCHANGE runner) is refused rather than run as nobody.
      if (!authority.functionCaller) {
        throw Object.assign(new Error('An AI function is called with aimeat_capabilities_invoke or POST /v1/capabilities/:id/invoke.'), { statusCode: 400, code: 'FUNCTION_DOOR_REQUIRED' });
      }
      const rec = await loadFunctionForRow(storage, capability);
      if (!rec) throw Object.assign(new Error('The function behind this capability is gone.'), { statusCode: 404, code: 'NOT_FOUND' });
      const fo = authority.functionOptions ?? {};
      const account = watchAccount(storage, authority.functionCaller.session.ownerGhii);
      try {
        if (fo.checkOutput !== undefined) {
          // The way back of the prompt export: what a person's own AI answered, checked, with no model call.
          const checked = checkFunctionOutput(rec, fo.checkOutput, authority.functionVersion);
          result = checked;
          functionMeta = { version: checked.version, checked: true, model_calls: 0, cost_usd: 0 };
          break;
        }
        // What the caller asked of the run, which holds for both versions of a comparison.
        const asked = {
          ...(fo.model ? { model: fo.model } : {}), ...(fo.payMyself ? { payMyself: true } : {}),
          ...(fo.dryRun ? { dryRun: true } : {}), ...(fo.compareVersion ? { noCache: true, comparing: true } : {}),
        };
        const run = await runAiFunction({ storage, config }, authority.functionCaller, rec, input, { ...asked, ...(authority.functionVersion ? { version: authority.functionVersion } : {}) });
        result = run.output;
        functionMeta = {
          version: run.version, model: run.model, cached: run.cached, ...(run.cachedAt ? { cached_at: run.cachedAt } : {}),
          model_calls: run.modelCalls, cost_usd: run.costUsd, ...(run.keySource ? { key_source: run.keySource } : {}),
          ...(run.provenanceId ? { provenance_id: run.provenanceId } : {}), ...(run.runId ? { run_id: run.runId } : {}),
          ...(fo.dryRun ? { dry_run: true, trace: run.trace } : {}),
        };
        if (fo.compareVersion) {
          // The other version on the same input, uncached, so the two answers are both fresh.
          if (await account.gone()) throw new FunctionRunError(ACCOUNT_GONE, 410, 'The account this call was made for was removed after the first version ran, so the second did not run.');
          const other = await runAiFunction({ storage, config }, authority.functionCaller, rec, input, { ...asked, version: fo.compareVersion });
          functionMeta.compare = { version: other.version, output: other.output, model: other.model, model_calls: other.modelCalls, cost_usd: other.costUsd };
        }
      } catch (err) {
        if (err instanceof FunctionRunError) {
          throw Object.assign(new Error(err.message), { statusCode: err.statusCode, code: err.code, ...(err.details ? { details: err.details } : {}) });
        }
        throw err;
      }
      break;
    }

    default:
      throw Object.assign(new Error(`Cannot invoke source type: ${capability.source.type}`), { statusCode: 400, code: 'UNSUPPORTED_SOURCE' });
  }

  return {
    capability: capability.id,
    result,
    duration_ms: Date.now() - start,
    source: { type: capability.source.type, ref: capability.source.ref },
    mode,
    ...(functionMeta ? { function: functionMeta } : {}),
  };
}
