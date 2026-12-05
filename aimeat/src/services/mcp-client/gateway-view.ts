/**
 * @file src/services/mcp-client/gateway-view.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The calls this node passed on to attached MCP servers, as a page and an AI read them:
 *   one account's own calls (GET /v1/mcp-servers/calls, aimeat_mcp_list with `calls`), and the whole
 *   node's for its operator (GET /v1/mcp-servers/node/calls). Both read the usage rows callRemoteTool
 *   writes (invoke.ts, surface `mcp-remote`) and give each as the same ProxiedCall, so the owner's
 *   page and the operator's page say one thing.
 *
 *   WHAT A CALL CARRIES. When, who, the server's short name and the tool, how it ended, and what the
 *   row holds beside that: the keyed digests of the arguments and of the answer (call-digest.ts), the
 *   classification label and the rules that matched, by id and by the names they had at the call, and
 *   which rule of the classification kept the content. Never an argument, an answer, an address or a
 *   credential: the row never had them.
 *
 *   HOW IT ENDED, in four words a person can act on:
 *     sent          the far side got the call and answered;
 *     tool-refused  the far side got the call and its tool said no (its own answer says why);
 *     stopped       this node did not send it (the classification, registry-only, a grant, a server
 *                   switched off, a missing sign-in);
 *     failed        the far side did not answer, or refused the node's credential.
 *
 *   THE OPERATOR'S READ counts with the database (countUsageCalls) over its window, so the totals are
 *   exact whatever the list's page size; the list and the tally of reasons read at most LIST_MAX rows.
 *   It is a read of what named people did, so the route records it as the raw usage drill does.
 * @structure ProxiedCall · proxiedCallOf() · ownProxiedCalls() · nodeProxiedCalls() · nodeGatewayView()
 * @usage
 *   const { calls, next } = await ownProxiedCalls(storage, ownerGhii, { limit: 30 });
 *   const view = await nodeGatewayView(storage, config, actor, { days: 7, limit: 40 });
 * @version-history
 *   v1.1.0 — 2026-12-05 — nodeGatewayView: the operator's whole read (settings, attached counts, calls)
 *     and its audit row in one function, for the REST route and aimeat_mcp_registry_list alike.
 *   v1.0.0 — 2026-12-05 — Initial (wish-mcp-yhdysk-yt-v-l-htev-n-sis-ll-n-tarkistus-ja-vain-luettelo).
 */
import type { Storage, UsageCallRecord, UsageCallFilter } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { pendingUsageCalls, recordUsageCall } from '../usage/usage-buffer.js';
import { localAccountName, ownerGhiiOf } from '../../utils/gaii.js';

/** The most rows one read lists or tallies. The storage's own ceiling for one list is 2000. */
const LIST_MAX = 2000;
const SURFACE = 'mcp-remote' as const;

export type ProxiedOutcome = 'sent' | 'tool-refused' | 'stopped' | 'failed';

export interface ProxiedCall {
  at: string;
  /** The account the call was for. */
  account: string;
  /** The exact principal that called, and a name for it: the agent's name, or the account's. */
  actor: string;
  actorName: string;
  actorKind: 'person' | 'agent' | 'app';
  server: string;
  tool: string;
  outcome: ProxiedOutcome;
  /** The refusal or error code, when the call was not sent or did not end well. */
  reason?: string;
  /** Which rule of the classification kept the content: clearance, hidden-from-ai, outside-model, regulated. */
  because?: string;
  label?: string;
  labelName?: { fi: string; en: string; es: string };
  rules?: string[];
  ruleNames?: string[];
  /** The classification rules had no time left to read this call, and it was sent. */
  unchecked?: true;
  argsDigest?: string;
  resultDigest?: string;
  /** A digest that covers only the start of a value longer than the digest's ceiling. */
  argsDigestCut?: true;
  resultDigestCut?: true;
  answerChars: number;
  ms: number;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
const strs = (v: unknown): string[] | undefined => {
  const out = Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  return out.length ? out : undefined;
};

function outcomeOf(row: UsageCallRecord): ProxiedOutcome {
  if (row.outcome === 'ok') return 'sent';
  if (row.outcome === 'error') return 'failed';
  return row.reason === 'TOOL_REFUSED' ? 'tool-refused' : 'stopped';
}

function labelNameOf(v: unknown): ProxiedCall['labelName'] {
  const n = v as { fi?: unknown; en?: unknown; es?: unknown } | null;
  return n && typeof n.fi === 'string' && typeof n.en === 'string' && typeof n.es === 'string' ? { fi: n.fi, en: n.en, es: n.es } : undefined;
}

/** One usage row of the surface as a ProxiedCall. */
export function proxiedCallOf(row: UsageCallRecord): ProxiedCall {
  const slash = row.coordinate.indexOf('/');
  const m = row.meta ?? {};
  const isAgent = row.actorGaii.includes('#');
  return {
    at: row.ts,
    account: row.ownerGhii,
    actor: row.actorGaii,
    actorName: isAgent ? row.actorGaii.slice(0, row.actorGaii.indexOf('#')) : localAccountName(row.actorGaii || row.ownerGhii),
    actorKind: row.actorKind === 'app' || row.actorKind === 'eco' ? 'app' : isAgent ? 'agent' : 'person',
    server: slash > 0 ? row.coordinate.slice(0, slash) : row.coordinate,
    tool: slash > 0 ? row.coordinate.slice(slash + 1) : '',
    outcome: outcomeOf(row),
    ...(row.outcome !== 'ok' && row.reason ? { reason: row.reason } : {}),
    ...(str(m.because) ? { because: str(m.because) } : {}),
    ...(str(m.label) ? { label: str(m.label) } : {}),
    ...(labelNameOf(m.labelName) ? { labelName: labelNameOf(m.labelName) } : {}),
    ...(strs(m.rules) ? { rules: strs(m.rules) } : {}),
    ...(strs(m.ruleNames) ? { ruleNames: strs(m.ruleNames) } : {}),
    ...(m.unchecked === true ? { unchecked: true as const } : {}),
    ...(str(m.argsDigest) ? { argsDigest: str(m.argsDigest) } : {}),
    ...(str(m.resultDigest) ? { resultDigest: str(m.resultDigest) } : {}),
    ...(m.argsDigestCut === true ? { argsDigestCut: true as const } : {}),
    ...(m.resultDigestCut === true ? { resultDigestCut: true as const } : {}),
    answerChars: row.answerChars ?? 0,
    ms: row.durationMs ?? 0,
  };
}

/** The stored rows and the ones not yet written, newest first, without doubles. */
async function rowsOf(storage: Storage, filter: UsageCallFilter): Promise<UsageCallRecord[]> {
  const stored = await storage.listUsageCalls(filter);
  const seen = new Set(stored.map((r) => r.id));
  return [...pendingUsageCalls(filter).filter((r) => !seen.has(r.id)), ...stored]
    .sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0));
}

const pageSize = (limit: number | undefined, fallback: number): number => Math.min(Math.max(Math.floor(limit ?? fallback), 1), 200);

/**
 * One account's own proxied calls, newest first, one page: the account's and its agents' and apps'.
 * `before` is the `next` of the page before. `only: 'stopped'` keeps the calls this node did not send.
 */
export async function ownProxiedCalls(
  storage: Storage, ownerGhii: string, q: { limit?: number; before?: string; only?: 'stopped' } = {},
): Promise<{ calls: ProxiedCall[]; next: string | null }> {
  const limit = pageSize(q.limit, 30);
  const filter: UsageCallFilter = {
    ownerGhii, surface: SURFACE, ...(q.before ? { to: q.before } : {}),
    ...(q.only === 'stopped' ? { outcome: 'refused' as const } : {}),
    // A page of stopped calls skips the far side's own refusals, so it reads further than its size.
    limit: q.only === 'stopped' ? LIST_MAX : limit + 1,
  };
  const rows = (await rowsOf(storage, filter))
    // `to` is inclusive in the store; the page boundary is not.
    .filter((r) => !q.before || r.ts < q.before);
  const calls = rows.map(proxiedCallOf).filter((c) => q.only !== 'stopped' || c.outcome === 'stopped');
  const page = calls.slice(0, limit);
  return { calls: page, next: calls.length > limit && page.length ? page[page.length - 1]!.at : null };
}

export interface NodeProxiedCalls {
  /** The window's start, and its length in days. */
  since: string;
  days: number;
  /** Counted by the database over the window. */
  total: number;
  /** The calls this node did not send. Counted from at most LIST_MAX refused rows; `stoppedAtLeast` says when there were more. */
  stopped: number;
  stoppedAtLeast: boolean;
  unchecked: number;
  /** The reasons this node did not send a call, the most frequent first. */
  reasons: Array<{ reason: string; because?: string; count: number }>;
  /** The newest calls of every account, one page. */
  calls: ProxiedCall[];
  /** The newest calls this node did not send. */
  stoppedCalls: ProxiedCall[];
}

/** The whole node's proxied calls over the last `days` days, for its operator. */
export async function nodeProxiedCalls(storage: Storage, q: { days?: number; limit?: number } = {}): Promise<NodeProxiedCalls> {
  const days = Math.min(Math.max(Math.floor(q.days ?? 7), 1), 90);
  const limit = pageSize(q.limit, 30);
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const window: UsageCallFilter = { surface: SURFACE, from: since };
  const pending = pendingUsageCalls(window);
  const [storedTotal, newest, refused] = await Promise.all([
    storage.countUsageCalls(window),
    rowsOf(storage, { ...window, limit: Math.max(limit, 200) }),
    rowsOf(storage, { ...window, outcome: 'refused', limit: LIST_MAX }),
  ]);
  const stoppedRows = refused.map(proxiedCallOf).filter((c) => c.outcome === 'stopped');
  const tally = new Map<string, { reason: string; because?: string; count: number }>();
  for (const c of stoppedRows) {
    const key = `${c.reason ?? ''}\u0000${c.because ?? ''}`;
    const had = tally.get(key);
    if (had) had.count++;
    else tally.set(key, { reason: c.reason ?? '', ...(c.because ? { because: c.because } : {}), count: 1 });
  }
  return {
    since, days,
    // The rows still in the write buffer are not in the database's count yet.
    total: storedTotal + pending.length,
    stopped: stoppedRows.length,
    stoppedAtLeast: refused.length >= LIST_MAX,
    unchecked: newest.filter((r) => r.meta?.unchecked === true).length,
    reasons: [...tally.values()].sort((a, b) => b.count - a.count),
    calls: newest.slice(0, limit).map(proxiedCallOf),
    stoppedCalls: stoppedRows.slice(0, limit),
  };
}

/** What the operator reads about the gateway: the three settings, what the registry setting holds back, and the calls. */
export interface NodeGatewayView extends NodeProxiedCalls {
  settings: {
    registry_only: boolean;
    classification_check: boolean;
    digests: boolean;
    /** Without classification the check reads nothing, whatever its own switch says. */
    classification_mode: AimeatConfig['classificationMode'];
  };
  /** The servers people and groups attached themselves: what "registry only" holds back, or would. */
  attached: { own: number; group: number };
}

/**
 * The operator's whole read, for GET /v1/mcp-servers/node/calls and aimeat_mcp_registry_list with
 * `calls`. The caller has proven `actor` acts for the operator. It names what people's agents did, so
 * the read is recorded as the raw usage drill is (routes/admin/usage.ts).
 */
export async function nodeGatewayView(
  storage: Storage, config: AimeatConfig, actor: string, q: { days?: number; limit?: number } = {},
): Promise<NodeGatewayView> {
  const [view, own, group] = await Promise.all([
    nodeProxiedCalls(storage, q),
    storage.listMcpServers({ ownership: 'owner' }),
    storage.listMcpServers({ ownership: 'organism' }),
  ]);
  recordUsageCall({
    ownerGhii: ownerGhiiOf(actor), actorGaii: actor, actorKind: 'operator', surface: 'operator',
    coordinate: 'mcp-gateway.calls', outcome: 'ok',
    meta: { inspected: '(all owners)', returned: view.calls.length + view.stoppedCalls.length, from: view.since },
  });
  return {
    settings: {
      registry_only: config.mcpRemoteRegistryOnly,
      classification_check: config.mcpRemoteClassificationCheck,
      digests: config.mcpRemoteDigests,
      classification_mode: config.classificationMode,
    },
    attached: { own: own.length, group: group.length },
    ...view,
  };
}
