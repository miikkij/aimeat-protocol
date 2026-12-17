/**
 * @file src/services/usage-watch/steps-enforce.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether a step holds the request in front of it: answered from the steps this
 *   process holds in memory (steps-store.ts), without a wait, for the request guard
 *   (middleware/usage-watch-guard.ts) and the MCP tool wrapper (mcp/tool-usage-wrap.ts).
 *
 *   A STEP HOLDS ONLY WHILE THE WATCH ACTS. With the mode not `live`, or the part `act` off, nothing
 *   holds anyone: the switch is the operator's way to release every step at once.
 *
 *   WHAT STAYS OPEN UNDER `suspend` (E5). Reading: every GET, and a POST that only reads (a search,
 *   a query, a read); the person's own export; signing in and out; the notifications; an appeal of a
 *   flag; and the request to look at a step again. Over MCP every tool marked read-only, the export
 *   and the review request.
 * @structure configureEnforce · sourceBlock · slowFor · accountHold · actionHold · isReadingRequest · STAYS_OPEN_TOOLS
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-, slice 5).
 *   v1.0.1 — 2026-12-17 — Paths compared as the router folds them; the read suffixes stay open for POST only.
 */
import type { AimeatConfig } from '../../config-types.js';
import { usageWatchPartsOn } from '../../config/usage-watch.js';
import { routePathKey } from '../../middleware/route-path-key.js';
import { truncateIp } from '../../utils/ip-precision.js';
import { holdingSteps } from './steps-store.js';
import type { WatchStep } from './types.js';

// process-local: every process binds the same config at boot.
let bound: Pick<AimeatConfig, 'usageWatchMode' | 'usageWatchParts'> | null = null;

export function configureEnforce(config: Pick<AimeatConfig, 'usageWatchMode' | 'usageWatchParts'>): void {
  bound = config;
}

/** Whether steps hold now: live mode with the part `act`. */
function acting(): boolean {
  return !!bound && bound.usageWatchMode === 'live' && usageWatchPartsOn(bound).has('act');
}

/** Whether an address lies in a network written as `a.b.c.0/24` or `x::/48` (or is that address). */
export function inNetwork(ip: string, network: string): boolean {
  if (!ip || !network) return false;
  const m = /^(.+)\/(\d{1,3})$/.exec(network);
  if (!m) return truncateIp(ip, { v4: 32, v6: 128 }) === truncateIp(network, { v4: 32, v6: 128 });
  const bits = Number(m[2]);
  return truncateIp(ip, { v4: bits, v6: bits }) === network;
}

/** A network block that holds an unsigned request from this address. */
export function sourceBlock(ip: string): WatchStep | null {
  if (!acting()) return null;
  return holdingSteps().find(s => s.kind === 'block_source' && !!s.target.source && inNetwork(ip, s.target.source)) ?? null;
}

/** How long a request waits before it runs: the longest slow step on its network or account. */
export function slowFor(ip: string, account: string): number {
  if (!acting()) return 0;
  let ms = 0;
  for (const s of holdingSteps()) {
    if (s.kind !== 'slow') continue;
    if ((s.target.account && s.target.account === account) || (s.target.source && inNetwork(ip, s.target.source))) ms = Math.max(ms, s.delay_ms ?? 2000);
  }
  return ms;
}

/** The suspend step on an account (its GHII, alice@node), if one holds. */
export function accountHold(account: string): WatchStep | null {
  if (!acting() || !account) return null;
  return holdingSteps().find(s => s.kind === 'suspend' && s.target.account === account) ?? null;
}

/** Whether an act names one of a block's acts: a tool name exactly, or `METHOD /path-prefix`. */
function actMatches(list: string, act: string): boolean {
  return list.split(',').map(x => x.trim()).filter(Boolean).some(a => {
    if (!a.includes(' ')) return a === act;
    const [method, prefix] = a.split(/\s+/, 2);
    const [am, ap] = act.split(/\s+/, 2);
    // The router folds letter case, so the path is compared as the router reads it (route-path-key.ts).
    return !!ap && method.toUpperCase() === (am ?? '').toUpperCase() && routePathKey(ap).startsWith(routePathKey(prefix));
  });
}

/**
 * A block_action that refuses this act (`aimeat_mail_send`, or `POST /v1/outbound/send`) to the
 * account (its GHII) or to the principal itself.
 */
export function actionHold(account: string, principal: string, act: string): WatchStep | null {
  if (!acting() || (!account && !principal)) return null;
  return holdingSteps().find(s => s.kind === 'block_action' && ((!!account && s.target.account === account) || (!!principal && s.target.actor === principal))
    && !!s.target.act && actMatches(s.target.act, act)) ?? null;
}

/** The routes a limited account keeps: signing in and out, its own export, notices, appeals, review. */
const OPEN_PREFIXES = ['/v1/auth/', '/v1/ghii/', '/v1/oauth/', '/v1/notifications', '/v1/usage-watch/mine', '/v1/exports/download/'];
const OPEN_PATTERNS = [/^\/v1\/owners\/[^/]+\/exports(\/|$)/, /^\/v1\/flags\/[^/]+\/appeal$/];
/** A read sent as a POST because its question is a body. Only POST: a PUT or a DELETE on a record named `read` writes. */
const POST_READ = /\/(search|query|read|preview)$/;

/** Whether a request only reads, or is one of the doors a limited account keeps (E5). */
export function isReadingRequest(method: string, path: string): boolean {
  const m = method.toUpperCase();
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return true;
  const p = routePathKey(path);
  return OPEN_PREFIXES.some(x => p.startsWith(x)) || OPEN_PATTERNS.some(r => r.test(p)) || (m === 'POST' && POST_READ.test(p));
}

/** MCP tools a limited account keeps beside the read-only ones: its export, its own steps, an appeal. */
export const STAYS_OPEN_TOOLS: ReadonlySet<string> = new Set(['aimeat_account_export', 'aimeat_usage_watch_mine', 'aimeat_flag_appeal', 'aimeat_datapackage_export']);

/** The words a refused caller reads: what holds, until when, and what stays open. */
export function holdMessage(s: WatchStep): string {
  const until = s.until ? ` until ${s.until}` : '';
  switch (s.kind) {
    case 'suspend': return `The operator limited this account to reading and exporting its own data${until}: ${s.reason} You can read and export your data, and ask for this to be looked at again (POST /v1/usage-watch/mine/${s.id}/review, or the tool aimeat_usage_watch_mine).`;
    case 'block_action': return `This act is not allowed for this account${until}: ${s.reason} Everything else works. Ask for this to be looked at again: POST /v1/usage-watch/mine/${s.id}/review.`;
    case 'block_source': return `Requests from this network without a sign-in are blocked${until} because of attacking use from it. Sign in to continue.`;
    default: return s.reason;
  }
}
