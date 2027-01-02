/**
 * @file src/services/activity/place-trail.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The trail of a place: every action on this node as a list a person reads, newest
 *   first: what was done, to what, by whom (a person, their AI, an agent, an app or the operator) and
 *   when. The owner reads their own account's trail (GET /v1/build-with-you/trail, aimeat_trail_list);
 *   the operator and the store's fleet service read the whole node's (GET /v1/operator/activity).
 *
 *   NO NEW STORE. The source is the usage stream the node already keeps (services/usage/usage-buffer.ts,
 *   storage usage_calls): every MCP tool call is recorded there as it runs (mcp/tool-usage-wrap.ts), and
 *   every authenticated REST change since 2026-11-01 too, as surface `http` (middleware/trail-recorder.ts).
 *   A read joins the stored rows and the ones still in the buffer, so an action shows at once. How the
 *   trail goes stale is the usage stream's own answer: rows leave the hot table after usage.hot_days
 *   (services/usage/archive-job.ts), and the trail shows the hot table.
 *
 *   EVENTS. Three entries carry an `event` the fleet keys on (Jouni, 1.11 16.22, part D): agent.approved
 *   when the owner makes an agent, approves one their AI proposed, or approves an agent's device
 *   authorization (routes/agents/device-auth.ts records those two itself),
 *   agent.ran on an agent's successful call (the place's own chat agent excluded: it is not an agent the
 *   person made), and app.published when an app is published by any route or tool. A fourth is for
 *   the owner rather than the fleet: task.started_by_app, when an app the owner granted task:write
 *   starts a task that otherwise waits for the owner in person (services/task/internal/app-start-notice.ts),
 *   with a `detail` sentence naming the app, the task and why it waited.
 * @structure TrailEntry · TRAIL_EVENTS · recordTrailEvent · trailEntryOf · TrailError · readOwnTrail ·
 *   stoppedByNode · readTrailRows · readTrail
 * @usage const { entries, next } = await readTrail(storage, { ownerGhii, since, before, limit });
 * @version-history
 *   2027-01-02 — An entry of a change an app made under its grant names the app: `app` (`owner/filename`), and
 *     actorName is the app's file name and not the account's (Core 2027-01 ID-04).
 *   v1.3.2 — 2026-12-30 — A loaded skill is a line that names it (services/skill/load-usage.ts).
 *   v1.3.1 — 2026-12-07 — readOwnTrail's `app` takes the app's name without `.html` on both surfaces
 *     (wish-app-name-without-html-close-it-for-good-every-input-a-covera).
 *   v1.3.0 — 2026-12-06 — readTrailRows and stoppedByNode: the account's list of the calls passed to
 *     MCP servers reads its rows here and asks this file what a call the node stopped is, so the trail
 *     and that list cannot disagree. Rows are read through services/usage/calls-read.ts.
 *   v1.2.1 — 2026-11-28 — readOwnTrail refuses caller.anonymous, which covers the minted anonymous token (secaudit2026nov26).
 *   v1.2.0 — 2026-11-26 — The owner's trail narrows to one actor (an agent, or the account itself) and
 *     one app, and `summary` sums the window up (summarizeTrail, services/usage/trail-summary.ts); an
 *     entry carries `ms` and, when it failed, `reason`. The node's own record, beside what an agent
 *     reports about itself (wish-a-trace-that-the-node-records-of-what-an-agent-or-app-did).
 *   v1.1.0 — 2026-11-19 — task.started_by_app, TrailEntry.detail, and recordTrailEvent for an app
 *     grant (appId, and the app's name as the entry's actorName) (feature audit 2026-11-19, item 2.1).
 *   v1.0.0 — 2026-11-01 — Initial ("Rakennamme kanssasi", part C; Jouni, 1.11 16.22).
 */
import type { Storage, UsageCallRecord, UsageCallFilter } from '../../storage/interface.js';
import { recordUsageCall } from '../usage/usage-buffer.js';
import { readUsageCalls } from '../usage/calls-read.js';
import { CLI_FALLBACK_TOOL_DEFINITIONS } from '../../tool-catalog/definitions.js';
import { localAccountName, ownerGhiiOf } from '../../utils/gaii.js';
import { SKILL_COORDINATE } from '../../utils/coordinate-kinds.js';
import type { CallerContext } from '../caller-context.js';
import { SUMMARY_ROWS, summarizeTrailRows, type TrailSummary } from '../usage/trail-summary.js';
import { appDisplayName, resolveOwnerAppRef, splitAppRef } from '../app-record/app-ref.js';

/** Who acted, as a person reads it: the person, their AI over MCP or in the chat, an agent, an app, the operator. */
export type TrailActorKind = 'person' | 'ai' | 'agent' | 'app' | 'operator';

export interface TrailEntry {
  at: string;
  /** The acting identity as recorded (an account, an agent's GAII, an app). */
  actor: string;
  actorName: string;
  actorKind: TrailActorKind;
  /** The app that did it under its grant, `owner/filename`; absent when no app did. */
  app?: string;
  /** What was done, as a short English phrase. */
  action: string;
  /** The MCP tool name, or the REST method and route template (`POST /v1/apps`). */
  code: string;
  /** What it was done to, when the call named it: a key, a filename, an id. Empty otherwise. */
  target: string;
  /** agent.approved, agent.ran, app.published or task.started_by_app; absent on every other entry. */
  event?: string;
  /** A sentence that says what happened, on an entry a route wrote itself with one; absent otherwise. */
  detail?: string;
  /** True for a call that only read. */
  readOnly: boolean;
  outcome: 'ok' | 'error';
  /** How long the node took, in milliseconds, when it was measured. */
  ms?: number;
  /** The refusal or error code, on an entry whose outcome is error. */
  reason?: string;
}

export const TRAIL_EVENTS = ['agent.approved', 'agent.ran', 'app.published', 'task.started_by_app'] as const;

/** The codes that publish an app, whichever door: the MCP tools and the REST routes behind them. */
const APP_PUBLISH_CODES = new Set([
  'aimeat_app_publish', 'aimeat_app_draft_publish',
  'POST /v1/apps', 'POST /v1/apps/:owner/:filename/publish-draft',
]);

/**
 * The routes where the owner makes or approves an agent in one press: registering one, and approving
 * an agent their AI proposed. The two device approval routes write their own line (recordTrailEvent).
 */
const AGENT_APPROVE_CODES = new Set(['POST /v1/agents', 'POST /v1/agents/v2/agent-proposals/:id/approve']);

const MAX_LIMIT = 500;
/** The place's own chat agent (services/chat/agent.ts): the person's chat, not an agent they made. */
const CHAT_AGENT = 'chat';

let toolInfo: Map<string, { title: string; readOnly: boolean }> | null = null;
function toolOf(name: string): { title: string; readOnly: boolean } | undefined {
  if (!toolInfo) {
    toolInfo = new Map(CLI_FALLBACK_TOOL_DEFINITIONS.map((d) => [d.name, {
      title: d.annotations?.title ?? d.name, readOnly: d.annotations?.readOnlyHint === true,
    }]));
  }
  return toolInfo.get(name);
}

/**
 * Record one action a route decides on its own, for an entry the REST middleware cannot write (a
 * route whose credential arrives in the body, as the device approval's does). The caller sets
 * `res.locals.trailRecorded` so the middleware does not write the same request twice.
 */
export function recordTrailEvent(input: {
  actor: string; code: string; target?: string; event?: string;
  /** An app grant acting: its `owner/filename`, so the row is the app's and not the account's own. */
  appId?: string;
  /** A sentence for the person reading the trail (TrailEntry.detail). */
  detail?: string;
  /** The name the entry shows for its actor (an app's display name), instead of the account's. */
  actorName?: string;
}): void {
  recordUsageCall({
    ownerGhii: ownerGhiiOf(input.actor),
    actorGaii: input.actor,
    actorKind: input.appId ? 'app' : input.actor.includes('#') ? 'agent' : 'owner',
    ...(input.appId ? { appId: input.appId } : {}),
    surface: 'http',
    coordinate: input.code,
    outcome: 'ok',
    meta: {
      ...(input.target ? { target: input.target } : {}), ...(input.event ? { event: input.event } : {}),
      ...(input.detail ? { detail: input.detail.slice(0, 500) } : {}),
      ...(input.actorName ? { actorName: input.actorName.slice(0, 200) } : {}),
    },
  });
}

function agentName(actor: string): string {
  return actor.includes('#') ? actor.slice(0, actor.indexOf('#')) : actor;
}

function kindOf(row: UsageCallRecord): TrailActorKind {
  switch (row.actorKind) {
    case 'operator': return 'operator';
    case 'app': case 'eco': return 'app';
    case 'agent': return agentName(row.actorGaii) === CHAT_AGENT ? 'ai' : 'agent';
    // An account acting over MCP is that person's AI: a person does not call MCP tools by hand.
    default: return row.surface === 'mcp' || row.surface === 'skill' ? 'ai' : 'person';
  }
}

/** A REST code's phrase: the verb from the method, the thing from the route's first segment. */
function restAction(code: string): string {
  const [method, path = ''] = code.split(' ');
  const thing = path.replace(/^\/v1\//, '').split('/')[0] || 'the node';
  const verb = method === 'POST' ? 'created or sent' : method === 'DELETE' ? 'removed' : 'changed';
  return `${verb} ${thing.replace(/-/g, ' ')}`;
}

function eventOf(row: UsageCallRecord, kind: TrailActorKind): string | undefined {
  const named = typeof row.meta?.event === 'string' ? row.meta.event : '';
  if (named) return named;
  if (row.outcome !== 'ok') return undefined;
  if (APP_PUBLISH_CODES.has(row.coordinate)) return 'app.published';
  if (AGENT_APPROVE_CODES.has(row.coordinate)) return 'agent.approved';
  if (kind === 'agent') return 'agent.ran';
  return undefined;
}

/** One usage row as a trail entry, or null for a row that is no action on the place (an anonymous visit). */
export function trailEntryOf(row: UsageCallRecord): TrailEntry | null {
  if (row.actorKind === 'anon' || !row.actorGaii) return null;
  const kind = kindOf(row);
  const tool = row.surface === 'mcp' ? toolOf(row.coordinate) : undefined;
  const action = row.surface === 'mcp' ? (tool ? `used "${tool.title}"` : `used ${row.coordinate}`)
    : row.surface === 'http' ? restAction(row.coordinate)
      : row.surface === 'skill' ? `loaded the skill ${row.coordinate.slice(SKILL_COORDINATE.length).replace(/^node:/, '')}`
        : `used ${row.coordinate}`;
  const target = typeof row.meta?.target === 'string' ? row.meta.target : (row.appId || '');
  const event = eventOf(row, kind);
  const app = kind === 'app' && typeof row.meta?.app === 'string' ? row.meta.app : '';
  return {
    at: row.ts,
    actor: row.actorGaii,
    actorName: typeof row.meta?.actorName === 'string' && row.meta.actorName ? row.meta.actorName
      : app ? appDisplayName(splitAppRef(app).name)
      : row.actorGaii.includes('#') ? agentName(row.actorGaii) : localAccountName(row.actorGaii),
    actorKind: kind,
    ...(app ? { app } : {}),
    action,
    code: row.coordinate,
    target,
    ...(event ? { event } : {}),
    ...(typeof row.meta?.detail === 'string' && row.meta.detail ? { detail: row.meta.detail } : {}),
    readOnly: tool?.readOnly ?? row.surface === 'skill',
    outcome: row.outcome === 'ok' ? 'ok' : 'error',
    ...(typeof row.durationMs === 'number' && row.durationMs > 0 ? { ms: row.durationMs } : {}),
    ...(row.outcome !== 'ok' && row.reason ? { reason: row.reason } : {}),
  };
}

export interface TrailQuery {
  /** One account's trail (its own calls and its agents'); absent: the whole node. */
  ownerGhii?: string;
  /** Only what one identity did: an account, an agent's GAII, an app grant's principal. */
  actorGaii?: string;
  /** Only what was done through or to one app (`owner/filename`). */
  appId?: string;
  /** Inclusive lower bound (ISO). */
  since?: string;
  /** Exclusive upper bound (ISO): the `next` of the page before. */
  before?: string;
  limit?: number;
}

export class TrailError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

/** What a caller names to narrow its own trail: an agent or the account (`actor`), an app (`app`), and whether to sum it up. */
export interface OwnTrailAsk extends Omit<TrailQuery, 'ownerGhii' | 'actorGaii' | 'appId'> {
  /** An agent's name, its GAII, or "me" for the account itself. */
  actor?: string;
  /** An app of the account: its filename, or `owner/filename`. */
  app?: string;
  /** Answer the summary of the window (default the last 24 hours) instead of the entries. */
  summary?: boolean;
}

/** One identity of the caller's own account, from what the caller named; null when it is not one. */
function ownActor(caller: CallerContext, named: string, nodeId: string): string | null {
  const owner = localAccountName(caller.ownerGhii);
  if (named === 'me' || named === owner || named === caller.ownerGhii) return caller.ownerGhii;
  const gaii = named.includes('#') ? named : `${named}#${owner}@${nodeId}`;
  // Only an agent of this account: the owner part after the # must be this account.
  return ownerGhiiOf(gaii) === caller.ownerGhii ? gaii : null;
}

/** The caller's own account's trail: its owner, or one of its agents holding memory:read. */
export async function readOwnTrail(storage: Storage, caller: CallerContext, q: OwnTrailAsk, nodeId: string) {
  if (caller.visitor || caller.kind === 'app' || caller.kind === 'ecosystem' || caller.anonymous) {
    throw new TrailError(403, 'FORBIDDEN', 'The trail is the account\'s own: its owner or one of its agents reads it.');
  }
  if (!caller.has('memory:read')) throw new TrailError(403, 'SCOPE_DENIED', 'This needs the permission memory:read.');
  const actorGaii = q.actor ? ownActor(caller, q.actor.trim(), nodeId) : undefined;
  if (q.actor && !actorGaii) throw new TrailError(400, 'INVALID_INPUT', 'actor names an agent of this account ("name" or "name#owner@node"), or "me" for the account itself.');
  const owner = localAccountName(caller.ownerGhii);
  const app = q.app?.trim();
  const named = app ? (app.includes('/') ? app : `${owner}/${app}`) : undefined;
  if (named && named.slice(0, named.indexOf('/')) !== owner) throw new TrailError(400, 'INVALID_INPUT', 'app names an app of this account: its filename, or owner/filename.');
  // The rows carry the stored `owner/filename`: `shop` finds `shop.html` (services/app-record/app-ref.ts).
  // A name that matches no app of this account, a deleted one included, is read as sent.
  const appId = named ? await resolveOwnerAppRef(storage, named) : undefined;
  const query: TrailQuery = { ...q, ownerGhii: caller.ownerGhii, ...(actorGaii ? { actorGaii } : {}), ...(appId ? { appId } : {}) };
  if (q.summary) return summarizeTrail(storage, query);
  return readTrail(storage, query);
}

/**
 * What the node recorded in a window (default the last 24 hours), summed up: the calls, the refusals
 * and errors, the times, the tools and reasons seen most (services/usage/trail-summary.ts).
 */
export async function summarizeTrail(storage: Storage, q: TrailQuery): Promise<{ since: string; until: string; summary: TrailSummary }> {
  const since = q.since ?? new Date(Date.now() - 86_400_000).toISOString();
  const until = q.before ?? new Date().toISOString();
  const filter: UsageCallFilter = {
    ...(q.ownerGhii ? { ownerGhii: q.ownerGhii } : {}),
    ...(q.actorGaii ? { actorGaii: q.actorGaii } : {}),
    ...(q.appId ? { appId: q.appId } : {}),
    from: since, to: until, limit: SUMMARY_ROWS + 1,
  };
  const rows = (await readUsageCalls(storage, filter))
    .filter(r => r.actorKind !== 'anon' && !!r.actorGaii && r.ts < until);
  const truncated = rows.length > SUMMARY_ROWS;
  return { since, until, summary: summarizeTrailRows(rows.slice(0, SUMMARY_ROWS), truncated) };
}

/**
 * Did this node stop the call itself? A refusal the node made (a permission, the classification,
 * registry-only, a switched-off server), as opposed to a far side's own refusal (TOOL_REFUSED), which
 * reached its target. The one rule the trail and the gateway views (mcp-client/gateway-view.ts) read.
 */
export function stoppedByNode(row: Pick<UsageCallRecord, 'outcome' | 'reason'>): boolean {
  return row.outcome === 'refused' && row.reason !== 'TOOL_REFUSED';
}

/**
 * The trail's rows, newest first, at most `max`: the account's, an actor's or an app's, of one surface
 * and one outcome when the query names them. `before` is exclusive. readTrail reads its page here, and
 * so does the account's own list of the calls passed to MCP servers (mcp-client/gateway-view.ts).
 */
export async function readTrailRows(storage: Storage, q: TrailQuery & { surface?: UsageCallFilter['surface']; outcome?: UsageCallFilter['outcome'] }, max: number): Promise<UsageCallRecord[]> {
  const filter: UsageCallFilter = {
    ...(q.ownerGhii ? { ownerGhii: q.ownerGhii } : {}),
    ...(q.actorGaii ? { actorGaii: q.actorGaii } : {}),
    ...(q.appId ? { appId: q.appId } : {}),
    ...(q.surface ? { surface: q.surface } : {}),
    ...(q.outcome ? { outcome: q.outcome } : {}),
    ...(q.since ? { from: q.since } : {}),
    ...(q.before ? { to: q.before } : {}),
    limit: max,
  };
  // `to` is inclusive in the store; the page boundary is not, so the row the last page ended on is not repeated.
  return (await readUsageCalls(storage, filter)).filter((r) => !q.before || r.ts < q.before);
}

/** The trail, newest first: the stored rows and the ones not yet written, one page of them. */
export async function readTrail(storage: Storage, q: TrailQuery): Promise<{ entries: TrailEntry[]; next: string | null }> {
  const limit = Math.min(Math.max(Math.floor(q.limit ?? 100), 1), MAX_LIMIT);
  const rows = await readTrailRows(storage, q, limit + 1);
  const entries: TrailEntry[] = [];
  let last = '';
  for (const row of rows) {
    if (entries.length >= limit) break;
    last = row.ts;
    const entry = trailEntryOf(row);
    if (entry) entries.push(entry);
  }
  const more = rows.length > limit;
  return { entries, next: more && last ? last : null };
}
