/**
 * @file src/mcp/area-rate-limit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An MCP tool call counts against the rate limit of its area, the same limit its REST
 *   path counts against. The area limits (memory, work, boards, flags, appeals, catalogue) were
 *   mounted on REST path prefixes in server.ts, and every tool call arrives on /v1/mcp, so the same
 *   act through a tool met only the global limit, at two and a half to five times the area's rate
 *   (coherence C-7).
 *
 *   THE MAP IS BY TOOL NAME: the tools that do what the area's REST paths do, named one by one
 *   (AREA_OF_TOOL). A tool that is not on it counts against the global limit only, as before. A tool
 *   that reaches a REST route in process (aimeat_invoke) is on no list: that route's own limit counts
 *   it, so no call counts twice.
 *
 *   THE KEY IS THE PRINCIPAL. The same `sub` and the same role multiplier the REST limiter uses
 *   (middleware/rate-limit.ts countAreaCall), so an agent that spends half its memory limit on REST
 *   and half through tools has spent it once. The shared anonymous identity is not counted here: the
 *   REST limiter counts it by address, which a tool call does not have, and the global limit counted
 *   this request by address already.
 *
 *   A call over the limit answers RATE_LIMITED with the same sentence the REST 429 gives, and the
 *   tool does not run.
 *
 *   A RESOURCE READ COUNTS AS ITS READ TOOL. aimeat://memory/{key} reads what aimeat_memory_read
 *   reads, and aimeat://storage/{key} what aimeat_storage_download reads (mcp/resource-gate.ts
 *   RESOURCE_READ_TOOL), so the resource gate asks areaLimitRefusal() with that tool's name, once
 *   per read.
 * @structure AREA_OF_TOOL · areaLimitRefusal(tool, deps) · withAreaRateLimit(register, deps)
 * @usage const limited = withAreaRateLimit(register, { principal: () => gaii, roles: () => roles });
 * @version-history
 *   2026-12-29 — aimeat_workspace_follow counts in the limit of its route.
 *   2026-12-23 — aimeat_work_dispute counts in the work limit, as its routes under /v1/work do.
 *   2026-12-22 — aimeat_app_domain_add, _check and _remove count in the limits of their REST routes (F-0bbf46a4b5).
 *   2026-12-20 — aimeat_app_msc_roles counts in the limit of /v1/apps/:appId/msc-roles.
 *   2026-12-17 — aimeat_app_transfer's offer counts in the limit of POST /v1/apps/:appId/transfer
 *     (security review portion 25, F-fec0967db1).
 *   2026-12-17 — aimeat_app_organism's bind counts in the limit of POST /v1/apps/:appId/organism
 *     (security review portion 24, F-0b2946162c).
 *   2026-12-16 — aimeat_provenance_embed, aimeat_company_create, aimeat_company_update (its signatory
 *     proposal and statement only), aimeat_docsign_validate and aimeat_docsign_lookup count in the limits
 *     of their REST routes: over MCP they met only the global limit (security review portion 17,
 *     F-d0224e6276, F-9a84c76d70, F-31ce1d03d7). A route limit may depend on the call's action.
 *   2026-12-16 — aimeat_app_template_propose and aimeat_appdev_proof_attach count in the limits of
 *     POST /v1/appdev/templates and POST /v1/appdev/proofs (30 a minute each): over MCP they met only
 *     the global limit (security review portion 16, coherence C1).
 *   2026-12-15 — The MCP twins of the workspace-writes routes count in their route's own limit
 *     (ROUTE_LIMIT_OF_TOOL): a workspace draft, document edit, space, section index, suggestion
 *     decision, row append, row restore and access request met only the global limit over MCP
 *     (coherence C4, F-66e36c94a7; security review M16). aimeat_workspace_access counts a request
 *     only, aimeat_workspace_suggestions a decision only, once per call.
 *   2026-12-15 — The storage tools (aimeat_storage_upload, _download, _delete) are in the memory area,
 *     as /v1/memory/files is; areaLimitRefusal() is the one count, which the resource gate asks too
 *     (security review M15, F-93a447f2a2).
 *   v1.0.0 — 2026-12-14 — Initial (coherence C-7).
 */
import { countAreaCall, type RateArea, type RouteLimit } from '../middleware/rate-limit.js';
import { isAnonymousPrincipal } from '../auth/anonymous-principal.js';
import { parseGaiiLoose } from '../utils/gaii.js';
import { toolError } from './tool-error.js';

type AnyFn = (...args: unknown[]) => unknown;

const AREAS: Record<RateArea, readonly string[]> = {
  // The storage tools do what /v1/memory/files does (routes/memory/files.ts), which the memory limit counts.
  memory: ['aimeat_memory_delete', 'aimeat_memory_hands', 'aimeat_memory_history', 'aimeat_memory_list',
    'aimeat_memory_read', 'aimeat_memory_read_public', 'aimeat_memory_restore', 'aimeat_memory_search',
    'aimeat_memory_write', 'aimeat_storage_delete', 'aimeat_storage_download', 'aimeat_storage_upload'],
  work: ['aimeat_work_accept', 'aimeat_work_deliver', 'aimeat_work_dispute', 'aimeat_work_inbox'],
  boards: ['aimeat_board_create', 'aimeat_board_delete', 'aimeat_board_list', 'aimeat_board_members',
    'aimeat_board_post', 'aimeat_board_react', 'aimeat_board_read', 'aimeat_board_reply',
    'aimeat_board_rules_set', 'aimeat_board_subscribe'],
  flags: ['aimeat_flag_report', 'aimeat_flag_appeal', 'aimeat_admin_flags', 'aimeat_admin_flag_review'],
  appeals: ['aimeat_appeals', 'aimeat_appeal_review'],
  catalogue: ['aimeat_catalogue_agents', 'aimeat_catalogue_boards', 'aimeat_catalogue_directory',
    'aimeat_catalogue_search'],
};

/** The area a tool's REST twin is limited in, by tool name. */
// process-local: nothing breaks; a constant table built from the source, the same in every process.
const AREA_OF_TOOL: ReadonlyMap<string, RateArea> = new Map(
  (Object.entries(AREAS) as Array<[RateArea, readonly string[]]>).flatMap(([area, tools]) => tools.map(t => [t, area] as [string, RateArea])),
);

/**
 * A tool whose REST twin is ONE route with a limit of its own, and the calls of the tool that are that
 * route's act. `limit` may be a function of the call's arguments, for a tool whose actions are the acts of
 * different routes, each with its own limit (aimeat_company_update); null there means no route's act.
 */
interface RouteLimitOfTool {
  limit: RouteLimit | ((args: Record<string, unknown>) => RouteLimit | null);
  counts?: (args: Record<string, unknown>) => boolean;
}

/** The actions of aimeat_company_update that are a limited route's act (routes/company/company-verification.ts). */
const COMPANY_ACTION_LIMIT: Readonly<Record<string, RouteLimit>> = {
  signatories_propose: 'companies.signatories-proposal',
  statement: 'companies.statement',
};

/**
 * The tools whose REST twin carries a named route limit (middleware/rate-limit.ts RouteLimit): the
 * workspace-writes routes, and the appdev template proposal and proof routes. A tool that does more than its twin's act counts only the calls that are
 * that act: aimeat_workspace_access only a request, aimeat_workspace_suggestions only a decision, as
 * the list routes beside them have no limit (coherence C4, security review M16). aimeat_contact_invite
 * is not here: its twin's per-principal limit is the same number in the same window as the account-wide
 * count the invitation service itself takes on both surfaces (services/contact/invitations.ts
 * takeEmailLookup), which every principal of the account fills first.
 */
// process-local: nothing breaks; a constant table built from the source, the same in every process.
const ROUTE_LIMIT_OF_TOOL: ReadonlyMap<string, RouteLimitOfTool> = new Map<string, RouteLimitOfTool>([
  ['aimeat_workspace_write', { limit: 'workspace.drafts' }],
  ['aimeat_workspace_doc_append', { limit: 'workspace.doc-append' }],
  ['aimeat_workspace_doc_section_replace', { limit: 'workspace.doc-section' }],
  ['aimeat_workspace_space_add', { limit: 'workspace.spaces-add' }],
  ['aimeat_workspace_sections_set', { limit: 'workspace.sections-set' }],
  ['aimeat_workspace_suggestions', { limit: 'workspace.suggestion-decide', counts: (a) => a.action === 'decide' }],
  ['aimeat_workspace_follow', { limit: 'workspace.follow' }],
  ['aimeat_workspace_rows_append', { limit: 'workspace.rows-append' }],
  ['aimeat_workspace_rows_restore', { limit: 'workspace.row-restore' }],
  ['aimeat_workspace_access', { limit: 'workspace.access-request', counts: (a) => a.action === 'request' }],
  // POST /v1/appdev/templates and POST /v1/appdev/proofs, 30 a minute each (security review portion 16, coherence C1).
  ['aimeat_app_template_propose', { limit: 'appdev.templates' }],
  ['aimeat_appdev_proof_attach', { limit: 'appdev.proofs' }],
  // Security review portion 17. POST /v1/provenance/embed shares its limit with POST /v1/provenance (F-d0224e6276).
  ['aimeat_provenance_embed', { limit: 'provenance.declare' }],
  // POST /v1/companies, and a company's signatory proposal and statement routes (F-9a84c76d70). An update of
  // the details, a register check (counted by its service on both surfaces) and a discard are not counted.
  ['aimeat_company_create', { limit: 'companies.create' }],
  ['aimeat_company_update', { limit: (a) => (typeof a.action === 'string' && Object.hasOwn(COMPANY_ACTION_LIMIT, a.action) ? COMPANY_ACTION_LIMIT[a.action] : null) }],
  // POST /v1/docsign/validate and GET /v1/docsign/lookup/:sha256, 20 and 120 a minute (F-31ce1d03d7).
  ['aimeat_docsign_validate', { limit: 'docsign.validate' }],
  ['aimeat_docsign_lookup', { limit: 'docsign.lookup' }],
  // POST /v1/apps/:appId/organism, 30 a minute: a request to bind an app tells the organism's owners and
  // admins (security review portion 24, F-0b2946162c). Only the bind action is that route's act.
  ['aimeat_app_organism', { limit: 'apps.organism-request', counts: (a) => a.action === 'bind' }],
  // POST /v1/apps/:appId/transfer, 10 a minute: an offer tells the named account (security review
  // portion 25, F-fec0967db1). Only the offer action is that route's act.
  ['aimeat_app_transfer', { limit: 'apps.transfer-offer', counts: (a) => a.action === 'offer' }],
  // /v1/apps/:appId/msc-roles, 60 a minute: every action reads the service's catalogue on Central.
  ['aimeat_app_msc_roles', { limit: 'apps.msc-roles', counts: () => true }],
  // /v1/apps/:owner/:filename/domains (routes/apps/app-domains.ts): an add tells every operator, and an
  // add and a check ask DNS (security review portion 30, F-0bbf46a4b5).
  ['aimeat_app_domain_add', { limit: 'apps.domain-add' }],
  ['aimeat_app_domain_check', { limit: 'apps.domain-change' }],
  ['aimeat_app_domain_remove', { limit: 'apps.domain-change' }],
]);

/** The limit one call of `tool` with `args` counts in: its area's, its route's, or none. */
function limitOfCall(tool: string, args: unknown): RateArea | RouteLimit | null {
  const area = AREA_OF_TOOL.get(tool);
  if (area) return area;
  const route = ROUTE_LIMIT_OF_TOOL.get(tool);
  if (!route) return null;
  const given = args && typeof args === 'object' ? args as Record<string, unknown> : {};
  const limit = typeof route.limit === 'function' ? route.limit(given) : route.limit;
  return limit && (!route.counts || route.counts(given)) ? limit : null;
}

export interface AreaRateLimitDeps {
  principal: () => string;
  /** The roles of this request's token, for the role multiplier; empty when the caller has none. */
  roles?: () => readonly string[];
}

/** The roles a principal's own name implies, for a session that hands no roles over. */
function rolesByShape(principal: string): string[] {
  if (principal.startsWith('eco:')) return ['ecosystem'];
  return parseGaiiLoose(principal).agent ? ['agent'] : ['owner'];
}

/**
 * Count one call of the area `tool` belongs to (or of its REST twin's route limit, for the call's
 * `args`), for this principal. The sentence the REST 429 gives when the call is over the limit; null
 * when it is within it, or the call is in no limit.
 */
export function areaLimitRefusal(tool: string, deps: AreaRateLimitDeps, args?: unknown): string | null {
  const area = limitOfCall(tool, args);
  const sub = deps.principal();
  if (!area || !sub || isAnonymousPrincipal({ sub })) return null;
  const given = deps.roles?.() ?? [];
  const counted = countAreaCall(area, { sub, roles: given.length ? given : rolesByShape(sub) });
  if (!counted || counted.ok) return null;
  return `Too many requests. Limit: ${counted.limit} per ${counted.windowMs / 1000}s. `
    + `Try again at ${new Date(counted.resetAt).toISOString()}`;
}

/** Wrap a tool registrar so a tool of an area counts against that area's limit before it runs. */
export function withAreaRateLimit(register: AnyFn, deps: AreaRateLimitDeps): AnyFn {
  return (...args: unknown[]) => {
    const name = args[0] as string;
    const last = args.length - 1;
    const handler = args[last];
    if (typeof handler !== 'function' || (!AREA_OF_TOOL.has(name) && !ROUTE_LIMIT_OF_TOOL.has(name))) return register(...args);
    const wrapped = (...handlerArgs: unknown[]): unknown => {
      // Once per call: the tool's arguments decide whether this call is its twin route's act.
      const over = areaLimitRefusal(name, deps, handlerArgs[0]);
      if (over) return toolError('RATE_LIMITED', over);
      return (handler as AnyFn)(...handlerArgs);
    };
    const next = [...args];
    next[last] = wrapped;
    return register(...next);
  };
}
