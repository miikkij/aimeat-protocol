/**
 * @file src/services/mcp-client/gateway-view.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The calls this node passed on to attached MCP servers, as a page and an AI read them:
 *   one account's own calls (GET /v1/mcp-servers/calls, aimeat_mcp_list with `calls`), read where the
 *   account's trail reads its rows (place-trail.ts readTrailRows), and the whole node's for its
 *   operator, from the rows of the operator's raw drill (GET /v1/admin/usage/calls?surface=mcp-remote,
 *   which answers this view as `gateway`). Both read the usage rows callRemoteTool writes (invoke.ts,
 *   surface `mcp-remote`) through services/usage/calls-read.ts and give each as the same ProxiedCall,
 *   so the owner's page and the operator's page say one thing. A call the node stopped is what the
 *   trail says it is (place-trail.ts stoppedByNode).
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
 *   exact whatever the list's page size; the lists and the tally of reasons come from ONE read of at
 *   most LIST_MAX rows. It is a read of what named people did, so its caller records it as the raw
 *   usage drill does (services/usage/calls-read.ts recordOperatorCallsRead).
 * @structure ProxiedCall · proxiedCallOf() · ownProxiedCalls() · GatewayRead · nodeProxiedCalls() · nodeGatewayView()
 * @usage
 *   const { calls, next } = await ownProxiedCalls(storage, ownerGhii, { limit: 30 });
 *   const { view, rows } = await nodeGatewayView(storage, config, { days: 7, limit: 40 });
 * @version-history
 *   2026-12-23 — The total holds a call that is being written from the buffer (usage-buffer.ts
 *     readWithWaitingCalls, security review portion 49).
 *   v1.2.0 — 2026-12-06 — No route of its own for the operator: GET /v1/mcp-servers/node/calls is gone,
 *     and the view comes from one read of the raw drill's rows. The account's list reads its rows and
 *     the stopped rule from the trail (place-trail.ts). The audit row moved to the caller.
 *   v1.1.0 — 2026-12-05 — nodeGatewayView: the operator's whole read (settings, attached counts, calls)
 *     and its audit row in one function, for the REST route and aimeat_mcp_registry_list alike.
 *   v1.0.0 — 2026-12-05 — Initial (wish-mcp-yhdysk-yt-v-l-htev-n-sis-ll-n-tarkistus-ja-vain-luettelo).
 */
import type { Storage, UsageCallRecord, UsageCallFilter } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { readWithWaitingCalls } from '../usage/usage-buffer.js';
import { readUsageCalls } from '../usage/calls-read.js';
import { readTrailRows, stoppedByNode } from '../activity/place-trail.js';
import { localAccountName } from '../../utils/gaii.js';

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
  // What a call the node stopped is, the trail decides (services/activity/place-trail.ts stoppedByNode).
  return stoppedByNode(row) ? 'stopped' : 'tool-refused';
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

const pageSize = (limit: number | undefined, fallback: number): number => Math.min(Math.max(Math.floor(limit ?? fallback), 1), 200);

/**
 * One account's own proxied calls, newest first, one page: the account's and its agents' and apps'.
 * `before` is the `next` of the page before. `only: 'stopped'` keeps the calls this node did not send.
 */
export async function ownProxiedCalls(
  storage: Storage, ownerGhii: string, q: { limit?: number; before?: string; only?: 'stopped' } = {},
): Promise<{ calls: ProxiedCall[]; next: string | null }> {
  const limit = pageSize(q.limit, 30);
  // The account's rows of the surface, read where the account's trail reads them (place-trail.ts).
  const rows = await readTrailRows(storage, {
    ownerGhii, surface: SURFACE, ...(q.before ? { before: q.before } : {}),
    ...(q.only === 'stopped' ? { outcome: 'refused' as const } : {}),
  // A page of stopped calls skips the far side's own refusals, so it reads further than its size.
  }, q.only === 'stopped' ? LIST_MAX : limit + 1);
  const calls = rows.filter((r) => q.only !== 'stopped' || stoppedByNode(r)).map(proxiedCallOf);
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

/** What the operator's read of the gateway may narrow to: the raw drill's own filter (routes/admin/usage.ts). */
export interface GatewayRead {
  /** The window's length in days, 1 to 90 (default 7), when `from` is not given. */
  days?: number;
  /** The most rows in each of the two lists, 1 to 200 (default 30). */
  limit?: number;
  from?: string;
  to?: string;
  ownerGhii?: string;
  actorGaii?: string;
}

/**
 * The whole node's proxied calls in a window, from ONE read of the usage rows of the surface (the
 * rows GET /v1/admin/usage/calls?surface=mcp-remote answers), with the database's count of the
 * window. Answers the rows themselves too, so the raw drill lists the same rows it summed.
 */
export async function nodeProxiedCalls(storage: Storage, q: GatewayRead = {}): Promise<{ view: NodeProxiedCalls; rows: UsageCallRecord[] }> {
  const days = Math.min(Math.max(Math.floor(q.days ?? 7), 1), 90);
  const limit = pageSize(q.limit, 30);
  const since = q.from ?? new Date(Date.now() - days * 86_400_000).toISOString();
  const window: UsageCallFilter = {
    surface: SURFACE, from: since, ...(q.to ? { to: q.to } : {}),
    ...(q.ownerGhii ? { ownerGhii: q.ownerGhii } : {}), ...(q.actorGaii ? { actorGaii: q.actorGaii } : {}),
  };
  const [rows, count] = await Promise.all([
    readUsageCalls(storage, { ...window, limit: LIST_MAX }),
    readWithWaitingCalls(window, () => storage.countUsageCalls(window)),
  ]);
  const proxied = rows.map(proxiedCallOf);
  const stoppedRows = proxied.filter((c) => c.outcome === 'stopped');
  const tally = new Map<string, { reason: string; because?: string; count: number }>();
  for (const c of stoppedRows) {
    const key = `${c.reason ?? ''}\u0000${c.because ?? ''}`;
    const had = tally.get(key);
    if (had) had.count++;
    else tally.set(key, { reason: c.reason ?? '', ...(c.because ? { because: c.because } : {}), count: 1 });
  }
  const view: NodeProxiedCalls = {
    since, days,
    // The rows still in the write buffer are not in the database's count yet.
    total: count.stored + count.waiting.length,
    stopped: stoppedRows.length,
    // The read is cut at LIST_MAX rows; past that the stopped count and the reasons are a floor.
    stoppedAtLeast: rows.length >= LIST_MAX,
    unchecked: rows.filter((r) => r.meta?.unchecked === true).length,
    reasons: [...tally.values()].sort((a, b) => b.count - a.count),
    calls: proxied.slice(0, limit),
    stoppedCalls: stoppedRows.slice(0, limit),
  };
  return { view, rows };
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
 * The operator's whole read: GET /v1/admin/usage/calls?surface=mcp-remote answers it as `gateway`
 * beside the rows it was made of, and aimeat_mcp_registry_list with `calls` answers it whole. The
 * caller has proven it acts for the operator and records the read (services/usage/calls-read.ts
 * recordOperatorCallsRead), as the raw drill does.
 */
export async function nodeGatewayView(
  storage: Storage, config: AimeatConfig, q: GatewayRead = {},
): Promise<{ view: NodeGatewayView; rows: UsageCallRecord[] }> {
  const [read, own, group] = await Promise.all([
    nodeProxiedCalls(storage, q),
    storage.listMcpServers({ ownership: 'owner' }),
    storage.listMcpServers({ ownership: 'organism' }),
  ]);
  const view = read.view;
  return { rows: read.rows, view: {
    settings: {
      registry_only: config.mcpRemoteRegistryOnly,
      classification_check: config.mcpRemoteClassificationCheck,
      digests: config.mcpRemoteDigests,
      classification_mode: config.classificationMode,
    },
    attached: { own: own.length, group: group.length },
    ...view,
  } };
}
