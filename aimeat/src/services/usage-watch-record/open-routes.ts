/**
 * @file src/services/usage-watch-record/open-routes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The routes and tools that stay open while a step of the usage watch holds
 *   (steps-enforce.ts). Each is named by its method and its whole path, because the last segment of
 *   many routes is a name the caller chooses, and a route read by its ending opened writes too
 *   (security review portion 49, F-08ef677591).
 *
 *   A LIMITED ACCOUNT (`suspend`) reads, over REST and over MCP alike: toolOnlyReads() is the MCP
 *   answer, READS_BY_POST is the same answer for the routes those tools call, and
 *   test/unit/usage-watch-open-routes.test.ts calls every tool of the catalogue and compares the two.
 *   It also keeps its own export, the erasure of the account, signing in and out, its notifications, an
 *   appeal and the request to look at a step again. It does not send notifications.
 *
 *   A BLOCKED NETWORK keeps the sign-in: the pages, the served code and the endpoints a person or an
 *   agent signs in through, with their own rate limits (F-321ad9ae7a). A block refuses what an
 *   unidentified caller does here, and the refusal tells people to sign in. Registering an account, an
 *   app or an MCP client is not signing in and stays closed. middleware/content-access-gate.ts
 *   OPEN_ROUTES is the wider list of a node that shows its content to its own accounts only; every
 *   route here is on it, which the same test holds.
 *
 *   A new route that reads by POST, and one a sign-in needs, is added here.
 * @structure toolOnlyReads(tool) · readsOnly(method, path, body) · keptByLimitedAccount(method, path) ·
 *   isSignInRoute(method, path) · STAYS_OPEN_TOOLS · READS_BY_POST
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial: the lists of steps-enforce.ts as exact routes, and the sign-in routes
 *     (security review portion 49, F-08ef677591, F-321ad9ae7a).
 */
import { SPA_PAGE_PATHS } from '../../data/spa-page-paths.js';
import { routePathKey } from '../../middleware/route-path-key.js';
import { getAimeatToolDefinition } from '../../tool-catalog/definitions.js';

/** Route templates as one test of a whole path: `:x` is one segment. The path is folded by routePathKey. */
function anyOf(templates: readonly string[]): RegExp {
  const one = (t: string) => t.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/:[a-z]+/g, '[^/]+');
  return new RegExp(`^(?:${templates.map(one).join('|')})$`);
}

/** MCP tools a limited account keeps beside the read-only ones: its exports, its own steps, an appeal. */
export const STAYS_OPEN_TOOLS: ReadonlySet<string> = new Set([
  'aimeat_account_export', 'aimeat_usage_watch_mine', 'aimeat_flag_appeal', 'aimeat_datapackage_export',
  // The trail and its export file; it changes nothing else.
  'aimeat_trail_list',
]);

/** Whether a limited account may call this tool. */
export function toolOnlyReads(tool: string): boolean {
  return STAYS_OPEN_TOOLS.has(tool) || getAimeatToolDefinition(tool)?.annotations?.readOnlyHint === true;
}

/** Reads that are sent as a POST because the question is a body. */
export const READS_BY_POST: readonly string[] = [
  '/v1/memory/list-home', '/v1/memory/list-remote',
  '/v1/connections/:id/read/:resource', '/v1/connections/attempts/:id/replies',
  '/v1/contacts/resolve', '/v1/help/find', '/v1/messages/conversations/:id/read',
  '/v1/intake/:org/:ws/:form/thread/read', '/v1/federation/publications/:owner/:id/query',
  '/v1/dataproducts/:name/preview', '/v1/parties/invites/preview', '/v1/themes/preview',
  // No route today; a search sent as a POST stays a read (test/unit/usage-watch-steps.test.ts).
  '/v1/memory/search',
  // Checks that answer whether something is right and keep nothing.
  '/v1/validate', '/v1/docsign/validate', '/v1/mandates/check', '/v1/agents/:name/crew/validate',
  '/v1/datapackages/validate', '/v1/apps/ui/validate', '/v1/apps/backup/inspect', '/v1/cultivar/parts/:name/try',
  // A copy of what the person has here, or may read.
  '/v1/agents/:gaii/export', '/v1/owners/:name/approvals-export', '/v1/organisms/:id/approvals-export',
  // The ticket the live stream of the pages is opened with.
  '/v1/events/ticket',
];
const READ_POST = anyOf(READS_BY_POST);

/** Whether a request only reads. A call forwarded to another node is what the tool it carries is. */
export function readsOnly(method: string, path: string, body?: unknown): boolean {
  const m = method.toUpperCase();
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return true;
  if (m !== 'POST') return false;
  const p = routePathKey(path);
  if (p === '/v1/federation/forward') {
    const tool = (body as { tool?: unknown } | null | undefined)?.tool;
    return typeof tool === 'string' && toolOnlyReads(tool);
  }
  return READ_POST.test(p);
}

/** What a limited account keeps beside reading, for the methods named (all when none is). */
const KEPT: ReadonlyArray<{ methods?: readonly string[]; path: RegExp }> = [
  { path: /^\/v1\/auth\/./ },
  // Signing in and the account's own sign-in methods; not the account's other settings.
  { path: /^\/v1\/ghii\/(?!me\/|cors$)./ },
  { path: /^\/v1\/oauth\/./ },
  { path: /^\/v1\/notifications\/./ },
  { methods: ['DELETE'], path: /^\/v1\/notifications$/ },
  { path: /^\/v1\/usage-watch\/mine(\/|$)/ },
  { path: /^\/v1\/exports\/download\/./ },
  { path: /^\/v1\/owners\/[^/]+\/exports(\/|$)/ },
  { methods: ['DELETE'], path: /^\/v1\/(owners\/[^/]+|(owners|organisms)\/[^/]+\/approvals-export\/current)$/ },
  { path: /^\/v1\/flags\/[^/]+\/appeal$/ },
];

/** Whether a request is one of the acts a limited account keeps beside reading. */
export function keptByLimitedAccount(method: string, path: string): boolean {
  const m = method.toUpperCase();
  const p = routePathKey(path);
  return KEPT.some(k => (!k.methods || k.methods.includes(m)) && k.path.test(p));
}

/** The pages a person signs in on, and what those pages load. */
const SIGN_IN_PAGES = anyOf([
  '/', '/v1/portal', '/v1/echat', ...SPA_PAGE_PATHS, '/v1/admin/ui', '/v1/oauth/consent', '/v1/agents/verify',
  '/v1/portal/cookie-consent.js', '/v1/site/header-nav', '/v1/themes/fonts.css', '/v1/themes/fonts/:family/:file', '/v1/themes/:name/theme.css',
  '/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/v1/mcp',
]);
/** The endpoints a sign-in, a new token and a recovery go through, whatever the method. */
const SIGN_IN_STEPS = [
  /^\/v1\/auth\/(?!anonymous$)./,
  /^\/v1\/ghii\/(login|magic-link)(\/|$)/,
  /^\/v1\/ghii\/(totp\/verify|account\/recover|email\/(verify|confirm)|password\/(reset|reset-request))$/,
  /^\/v1\/libs\/./,
  /^\/v1\/mcp\/(authorize|authorize-consent|token|token\/revoke)$/,
  // An agent signs in by device authorization; its owner, signed in, approves it.
  /^\/v1\/agents\/(v2\/token|device-authorize|device-token)$/,
  /^\/v1\/app-grants\/token$/,
];

/** Whether a blocked network may send this request without a sign-in, because it is how one signs in. */
export function isSignInRoute(method: string, path: string): boolean {
  const m = method.toUpperCase();
  if (m === 'OPTIONS') return true;
  const p = routePathKey(path);
  return SIGN_IN_STEPS.some(r => r.test(p)) || ((m === 'GET' || m === 'HEAD') && SIGN_IN_PAGES.test(p));
}
