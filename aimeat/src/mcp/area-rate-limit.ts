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
 * @structure AREA_OF_TOOL · withAreaRateLimit(register, deps)
 * @usage const limited = withAreaRateLimit(register, { principal: () => gaii, roles: () => roles });
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (coherence C-7).
 */
import { countAreaCall, type RateArea } from '../middleware/rate-limit.js';
import { isAnonymousPrincipal } from '../auth/anonymous-principal.js';
import { parseGaiiLoose } from '../utils/gaii.js';
import { toolError } from './tool-error.js';

type AnyFn = (...args: unknown[]) => unknown;

const AREAS: Record<RateArea, readonly string[]> = {
  memory: ['aimeat_memory_delete', 'aimeat_memory_hands', 'aimeat_memory_history', 'aimeat_memory_list',
    'aimeat_memory_read', 'aimeat_memory_read_public', 'aimeat_memory_restore', 'aimeat_memory_search',
    'aimeat_memory_write'],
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
export const AREA_OF_TOOL: ReadonlyMap<string, RateArea> = new Map(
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

/** Wrap a tool registrar so a tool of an area counts against that area's limit before it runs. */
export function withAreaRateLimit(register: AnyFn, deps: AreaRateLimitDeps): AnyFn {
  return (...args: unknown[]) => {
    const name = args[0] as string;
    const last = args.length - 1;
    const handler = args[last];
    const area = AREA_OF_TOOL.get(name);
    if (typeof handler !== 'function' || !area) return register(...args);
    const wrapped = (...handlerArgs: unknown[]): unknown => {
      const sub = deps.principal();
      const given = deps.roles?.() ?? [];
      if (sub && !isAnonymousPrincipal({ sub })) {
        const counted = countAreaCall(area, { sub, roles: given.length ? given : rolesByShape(sub) });
        if (counted && !counted.ok) {
          return toolError('RATE_LIMITED', `Too many requests. Limit: ${counted.limit} per ${counted.windowMs / 1000}s. `
            + `Try again at ${new Date(counted.resetAt).toISOString()}`);
        }
      }
      return (handler as AnyFn)(...handlerArgs);
    };
    const next = [...args];
    next[last] = wrapped;
    return register(...next);
  };
}
