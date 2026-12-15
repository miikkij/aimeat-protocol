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
 *   2026-12-15 — The storage tools (aimeat_storage_upload, _download, _delete) are in the memory area,
 *     as /v1/memory/files is; areaLimitRefusal() is the one count, which the resource gate asks too
 *     (security review M15, F-93a447f2a2).
 *   v1.0.0 — 2026-12-14 — Initial (coherence C-7).
 */
import { countAreaCall, type RateArea } from '../middleware/rate-limit.js';
import { isAnonymousPrincipal } from '../auth/anonymous-principal.js';
import { parseGaiiLoose } from '../utils/gaii.js';
import { toolError } from './tool-error.js';

type AnyFn = (...args: unknown[]) => unknown;

const AREAS: Record<RateArea, readonly string[]> = {
  // The storage tools do what /v1/memory/files does (routes/memory/files.ts), which the memory limit counts.
  memory: ['aimeat_memory_delete', 'aimeat_memory_hands', 'aimeat_memory_history', 'aimeat_memory_list',
    'aimeat_memory_read', 'aimeat_memory_read_public', 'aimeat_memory_restore', 'aimeat_memory_search',
    'aimeat_memory_write', 'aimeat_storage_delete', 'aimeat_storage_download', 'aimeat_storage_upload'],
  work: ['aimeat_work_accept', 'aimeat_work_deliver', 'aimeat_work_inbox'],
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
 * Count one call of the area `tool` belongs to, for this principal. The sentence the REST 429 gives
 * when the call is over the limit; null when it is within it, or the tool is in no area.
 */
export function areaLimitRefusal(tool: string, deps: AreaRateLimitDeps): string | null {
  const area = AREA_OF_TOOL.get(tool);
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
    if (typeof handler !== 'function' || !AREA_OF_TOOL.has(name)) return register(...args);
    const wrapped = (...handlerArgs: unknown[]): unknown => {
      const over = areaLimitRefusal(name, deps);
      if (over) return toolError('RATE_LIMITED', over);
      return (handler as AnyFn)(...handlerArgs);
    };
    const next = [...args];
    next[last] = wrapped;
    return register(...next);
  };
}
