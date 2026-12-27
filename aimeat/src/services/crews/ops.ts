/**
 * @file src/services/crews/ops.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Crew operations, once, for every door: read, draft, validate, try, publish,
 *   restore a JSON crew definition on one of the caller's own agents. routes/agent-crew.ts renders
 *   these over HTTP for the Crew tab; mcp/agent-crew.ts renders the same calls for a chat session,
 *   which is how a person builds an agent from their own AI without a browser or this repo. The
 *   storage contract lives in crew-def-store.ts; this file adds who may do what, the questions to
 *   the agent's runtime over the tunnel, and the trial runs the node holds in memory.
 *
 *   WHO MAY. The target is resolved against the CALLER'S OWNER: an owner session reaches every
 *   agent of theirs, and an agent reaches itself and its same-owner siblings (the rule tags and
 *   mode already follow, and what lets a chat session, which is an agent principal, publish). An
 *   ecosystem app of the same account passes the same owner question; it is consented like an
 *   agent (CLAUDE.md, Identity). An app grant is refused for anything that changes the definition: consent to use the account is
 *   not consent to change what an agent is. Scopes stay at the doors: REST gates the writes with
 *   requireScope('memory:write') and MCP registers the tools by the same scope.
 * @structure
 *   - CrewCaller / CrewRefusal / CrewDeps — the contract every door supplies
 *   - resolveCrewAgent() — bare name or GAII → the caller's own agent, or a refusal
 *   - askCrew() — one invoke over the tunnel, every failure named for the person
 *   - crewState / crewValidate / crewTryStart / crewTryPoll / crewTryWait
 *   - crewDraftSave / crewDraftDiscard / crewPublish / crewRestore
 * @usage
 *   const out = await crewPublish({ storage, config }, caller, 'json-demo', doc);
 *   if (!out.ok) return renderRefusal(out);
 * @version-history
 *   2026-12-26 — An unlisted agent hidden from the caller's account is not found (known/agent.ts knownAgent).
 *   2026-12-26 — A trial asks browserListRefusal as every publishing path does, so an agent's trial
 *     with a site list other than the live one is refused OWNER_APPROVES_SITES (F-c041a4bfb6). crewSeed
 *     and crewSeedAuthored write the live key only while it is absent (publishCrewDef firstOnly), so a
 *     definition published during the validator's round trip is never replaced (F-4fbba3817d).
 *     Security review portion 71.
 *   2026-12-22 — crewState answers `node_features`: the node sends the tool-limit notice
 *     (tool-limit-notice.ts; wish-ty-kalun-k-ytt-raja-tool-limits-solmun-puoli).
 *   2026-12-20 — crewState answers `consumption`: the last runs' tokens, model calls, median and the
 *     ledger's price for a caller with wallet:read, and the live definition's `run_budget` beside them
 *     (consumption.ts; wish-agentin-crew-v-lilehti-n-ytt-ajojen-kulutuksen-ja-ajon-katon).
 *   2026-12-20 — `crew_runtime` and the refusals name the computer only to the connector list's
 *     audience: an app grant and an ecosystem app get the view without it (callerSeesComputers).
 *   2026-12-20 — CREW_RUNTIME_MISSING for an agent with no definition yet says that crewaimeat does
 *     not start such an agent and how a first one is checked; it told the person to update a runtime
 *     that was current (seen on a fresh crewaimeat install in WSL).
 *   2026-12-20 — Whether a crew runtime runs the agent (runtime-presence.ts) is read before the runtime
 *     is asked: crewState answers it as `crew_runtime`, and an agent that no crew runtime runs is
 *     refused CREW_RUNTIME_ABSENT where it read AGENT_OFFLINE, which sent a chat agent to start a
 *     connector that would not help. askCrew takes the deps for it. A seed's sibling validator is an
 *     agent a crew runtime runs, so a Claude Code agent on a plain connector is no longer asked
 *     (wish-crew-valikot-vain-koneelle-jolla-crewaimeat-ajaa-agenttia).
 *   2026-12-16 — resolveCrewAgent calls agentGaiiFromIdentifier (utils/gaii.ts) instead of a copy of
 *     its expression (coherence remark 2), and WHO MAY names the ecosystem app of the account, which
 *     the owner question admits (remark 12); no behaviour changed. Security review portion 20.
 *   v1.3.1 — 2026-12-03 — Texts that sent a person to "Profile → …" name the page as the menu shows it, "Settings & Controls > …".
 *   2026-11-19 — A trial run that ends emits the live domain `crew-try` to the agent's owner, so the
 *     crew tab reads the result on the event instead of every 2 s (feature audit 2026-11-19, 4.6).
 *   2026-11-04 — The running connector tunnel manager is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveConnectTunnelManager (codebase analysis 2026-11-03, item D-i).
 *   2026-10-15 — Every publishing path (publish, seed, restore) checks the browser site list: its shape, and
 *     a changed list only from the owner in person (browserListRefusal; feature-list audit 73).
 *   v1.3.0 — 2026-10-15 — A trial and a validation refuse an app grant (refuseAppRun), as every change
 *     to the definition does (feature-list audit 81).
 *   v1.2.0 — 2026-10-11 — A trial on a stopped agent is refused, AGENT_STOPPED (agent-stop-rules.ts).
 *   v1.1.0 — 2026-10-11 — Publish, restore and seed answer with `warnings` for the definition
 *     (crew-def-warnings.ts).
 *   v1.0.0 — 2026-08-28 — Extracted from routes/agent-crew.ts so the MCP tools call the same code.
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage, AgentRecord } from '../../storage/interface.js';
import { agentGaiiFromIdentifier, isOwnerInPerson } from '../../utils/gaii.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { readCrewConsumption, type CrewConsumption } from './internal/consumption.js';
import { NODE_CREW_FEATURES } from './tool-limit-notice.js';
import { readerForCaller } from '../classification/reader.js';
import { browserDomainsError } from './browser-domains.js';
import { nodeContext } from '../node/context.js';
import {
  readCrewState, saveCrewDraft, discardCrewDraft, publishCrewDef, readCrewRevision, crewKeysFor,
  CREW_VERSION_WINDOW, type CrewState,
} from './def-store.js';
import { logger } from '../../utils/logger.js';
import { crewDefWarnings, type CrewDefWarning } from './def-warnings.js';
import { isStopped } from '../agent-record/stop-rules.js';
import { knownAgent } from '../known/agent.js';
import { emitChange } from '../event-bus.js';
import {
  crewRuntimeOf, crewRuntimesFor, crewRuntimeAbsentRefusal, callerSeesComputers, viewForReader, type CrewRuntimeView,
} from './runtime-presence.js';

/** The live domain told to the agent's owner when a trial run of its crew ends (done or failed). */
export const CREW_TRY_DOMAIN = 'crew-try';

export interface CrewDeps { storage: Storage; config: AimeatConfig }

/** Who is asking, in the terms every door can supply. */
export interface CrewCaller {
  /** The principal doing this: an owner GHII, or an agent GAII (a chat session is one). */
  principal: string;
  /** The bare owner name behind the session. The target agent has to belong to it. */
  owner: string;
  scopes: string[];
  roles: string[];
  /** Which road this came down, for provenance: 'rest.agent-crew.publish', 'mcp.crew_publish' … */
  pipeline: string;
}

export interface CrewRefusal { ok: false; status: number; code: string; message: string; details?: unknown }

/** A success result without its `ok` flag, for a door that renders the data and its own envelope. */
export function crewData<T extends { ok: true }>(out: T): Omit<T, 'ok'> {
  const copy: Record<string, unknown> = { ...out };
  delete copy.ok;
  return copy as Omit<T, 'ok'>;
}

type Doc = Record<string, unknown>;

/** How long a finished trial stays readable before the node forgets it. Nothing is ever stored. */
const TRY_RESULT_TTL_MS = 15 * 60 * 1000;

interface TryRun {
  id: string;
  agentGaii: string;
  status: 'running' | 'done' | 'failed';
  result: unknown;
  error: { code: string; message: string } | null;
  startedAt: string;
  finishedAt: string | null;
}

/** Trial runs, node-wide, in memory. Shared by every door so a trial started from chat can be polled from the tab. */
const tries = new Map<string, TryRun>();

function sweepTries(): void {
  const cutoff = Date.now() - TRY_RESULT_TTL_MS;
  for (const [id, t] of tries) {
    if (t.finishedAt && Date.parse(t.finishedAt) < cutoff) tries.delete(id);
  }
}

function tryView(run: TryRun) {
  return { try_id: run.id, status: run.status, result: run.result, error: run.error, started_at: run.startedAt, finished_at: run.finishedAt };
}

/** The caller's own agent by bare name or GAII, or a refusal that names the problem. */
export async function resolveCrewAgent(
  deps: CrewDeps, caller: CrewCaller, identifier: string,
): Promise<{ ok: true; agent: AgentRecord } | CrewRefusal> {
  const gaii = agentGaiiFromIdentifier(identifier, caller.owner, deps.config.nodeId);
  const agent = await knownAgent(deps, caller.owner, gaii);
  if (!agent) {
    return { ok: false, status: 404, code: 'AGENT_NOT_FOUND', message: `There is no agent called ${identifier} on your account. Check the name in Settings & Controls > Agents.` };
  }
  if (agent.owner !== caller.owner) {
    return { ok: false, status: 403, code: 'ACCESS_DENIED', message: `${identifier} belongs to someone else, so its definition cannot be reached from here. See your own agents in Settings & Controls > Agents.` };
  }
  return { ok: true, agent };
}

/** An app grant may use the account; it may not change what an agent is. */
function refuseAppGrant(caller: CrewCaller): CrewRefusal | null {
  if (!caller.roles.includes('app')) return null;
  return {
    ok: false, status: 403, code: 'ACCESS_DENIED',
    message: 'An app cannot change an agent\'s definition. Do it from the Crew tab in Settings & Controls > Agents, or from your own AI connected over MCP.',
  };
}

/**
 * An app grant may not run the owner's runtime either: a trial runs the crew and spends on a model,
 * and a validation asks the runtime. Both were open to an app holding memory:write while every change
 * to the definition refused it (feature-list audit 81).
 */
function refuseAppRun(caller: CrewCaller): CrewRefusal | null {
  if (!caller.roles.includes('app')) return null;
  return {
    ok: false, status: 403, code: 'ACCESS_DENIED',
    message: 'An app cannot run or check an agent\'s crew. Do it from the Crew tab in Settings & Controls > Agents, or from your own AI connected over MCP.',
  };
}

type AskOutcome = { ok: true; result: unknown } | CrewRefusal;
type Tunnel = NonNullable<ReturnType<typeof nodeContext>['tunnel']>;

/**
 * The tunnel to the agent's crew runtime, or why it cannot be asked now. Read before anything is
 * asked or started: when no crew runtime runs the agent at all, starting something would not help,
 * and the refusal says what would (CREW_RUNTIME_ABSENT); when one does but the agent is not on the
 * tunnel, its runtime is only stopped (AGENT_OFFLINE).
 */
async function reachRuntime(deps: CrewDeps, agent: AgentRecord, what: string, seesComputers: boolean): Promise<{ ok: true; mgr: Tunnel } | CrewRefusal> {
  const seen = await crewRuntimeOf(deps, agent);
  if (!seen.present) return crewRuntimeAbsentRefusal(agent, seen, seesComputers);
  const mgr = nodeContext().tunnel;
  if (mgr && mgr.isConnected(agent.gaii)) return { ok: true, mgr };
  const view = viewForReader(seen, seesComputers);
  return {
    ok: false, status: 409, code: 'AGENT_OFFLINE',
    message: `${agent.name} is not connected right now, so it cannot ${what}. Start crewaimeat on ${view.computer?.name ? `the computer "${view.computer.name}"` : 'its computer'} and try again.`,
  };
}

/**
 * Ask the agent's runtime to run `capability` and wait for the answer. Every way this can fail is
 * named for the person: not connected, connected but no runtime collecting calls, too slow.
 * `seesComputers` is the reader's (callerSeesComputers): a refusal names the computer only to the
 * connector list's audience.
 */
export async function askCrew(
  deps: CrewDeps, agent: AgentRecord, capability: string, input: unknown, caller: string, timeoutMs: number,
  seesComputers = true,
): Promise<AskOutcome> {
  const reach = await reachRuntime(deps, agent, 'check this definition', seesComputers);
  if (!reach.ok) return reach;
  const { mgr } = reach;
  try {
    const reply = await mgr.invokeOnPrincipal(agent.gaii, { capability, input, caller }, timeoutMs);
    if (reply.ok) return { ok: true, result: reply.result };
    const r = (reply.result && typeof reply.result === 'object') ? reply.result as { code?: unknown; message?: unknown } : {};
    const code = typeof r.code === 'string' ? r.code : 'CREW_RUNTIME_ERROR';
    if (code === 'NO_HANDLER' || code === 'UNSUPPORTED') {
      // crewaimeat does not start an agent that has no definition, so a new agent's computer holds
      // its socket and nothing answers: that is not an old runtime, and "update" would not help.
      const defined = !!(await readCrewState(deps.storage, agent)).published;
      return {
        ok: false, status: 409, code: 'CREW_RUNTIME_MISSING',
        message: defined
          ? `${agent.name} is connected, but nothing on its side answers "${capability}" calls. Its runtime has to be the JSON crew runtime (aimeat-crewai 0.22+ with on_invoke); update and restart it, then try again.`
          : `${agent.name} has no crew definition yet, and crewaimeat does not start an agent without one, so nothing on its computer answers this check. Another agent of yours that crewaimeat runs can check its first definition while it is connected (aimeat_crew_seed).`,
        details: reply.result,
      };
    }
    return {
      ok: false, status: 502, code: 'CREW_RUNTIME_ERROR',
      message: typeof r.message === 'string' ? r.message : `${agent.name}'s runtime could not complete "${capability}". Check its log and try again.`,
      details: reply.result,
    };
  } catch (err) {
    const e = err as { code?: string; message?: string };
    if (e.code === 'ECOSYSTEM_TIMEOUT') {
      return {
        ok: false, status: 504, code: 'AGENT_TIMEOUT',
        message: `${agent.name} did not answer within ${Math.round(timeoutMs / 1000)} seconds. Check that its runtime is running and not busy, then try again.`,
      };
    }
    if (e.code === 'ECOSYSTEM_OFFLINE') {
      return { ok: false, status: 409, code: 'AGENT_OFFLINE', message: `${agent.name} went offline before it could answer. Start its runtime and try again.` };
    }
    logger.warn('crew-ops: invoke failed', { agent: agent.gaii, capability, error: String(err) });
    return { ok: false, status: 502, code: 'CREW_RUNTIME_ERROR', message: `Asking ${agent.name} failed: ${e.message ?? String(err)}. Try again in a moment.` };
  }
}

/** The runtime's validation answer, as strings and nothing else — they are shown verbatim. */
function errorsOf(result: unknown): string[] | null {
  const r = (result && typeof result === 'object') ? result as { errors?: unknown } : null;
  if (!r || !Array.isArray(r.errors)) return null;
  return r.errors.filter((e): e is string => typeof e === 'string');
}

function unreadableVerdict(agent: AgentRecord, result: unknown): CrewRefusal {
  return {
    ok: false, status: 502, code: 'CREW_RUNTIME_ERROR',
    message: `${agent.name}'s runtime answered in a shape this server does not understand. Update the runtime and try again.`,
    details: result,
  };
}

/** Everything the Crew tab shows, in one read, plus whether the agent is on the tunnel now. */
export async function crewState(deps: CrewDeps, caller: CrewCaller, identifier: string): Promise<
  | ({ ok: true; agent: string; gaii: string; key: string; online: boolean; crew_runtime: CrewRuntimeView; node_features: readonly string[]; consumption: CrewConsumption | null; version_window: number; try_timeout_ms: number } & CrewState)
  | CrewRefusal
> {
  const target = await resolveCrewAgent(deps, caller, identifier);
  if (!target.ok) return target;
  const { agent } = target;
  const [state, crewRuntime] = await Promise.all([readCrewState(deps.storage, agent), crewRuntimeOf(deps, agent)]);
  // The price comes from the usage ledger, which is read with wallet:read (routes/ledger.ts).
  const priceVisible = isOwnerInPerson({ roles: caller.roles }) || scopeIsCovered(caller.scopes, 'wallet:read');
  const consumption = await readCrewConsumption(deps.storage, agent, {
    nodeId: deps.config.nodeId, priceVisible, budget: state.published?.doc?.run_budget,
    reader: readerForCaller(deps, { gaii: caller.principal, owner: caller.owner, roles: caller.roles, scopes: caller.scopes }),
  });
  const mgr = nodeContext().tunnel;
  return {
    ok: true,
    agent: agent.name,
    gaii: agent.gaii,
    key: crewKeysFor(agent.name).base,
    online: !!mgr && mgr.isConnected(agent.gaii),
    // Whether a crew runtime runs the agent at all; `online` says only whether it is on the tunnel now.
    crew_runtime: viewForReader(crewRuntime, callerSeesComputers(caller.roles)),
    // What this node does for a crew runtime, so the runtime does not do it too.
    node_features: NODE_CREW_FEATURES,
    // What the last runs used, as the runtime reported them, and the price where the ledger has it.
    consumption,
    ...state,
    version_window: CREW_VERSION_WINDOW,
    try_timeout_ms: deps.config.crewTryTimeoutMs,
  };
}

/** The runtime's verdict, verbatim. Nothing is stored. */
export async function crewValidate(deps: CrewDeps, caller: CrewCaller, identifier: string, doc: Doc): Promise<
  { ok: true; valid: boolean; errors: string[] } | CrewRefusal
> {
  const target = await resolveCrewAgent(deps, caller, identifier);
  if (!target.ok) return target;
  const app = refuseAppRun(caller);
  if (app) return app;
  const asked = await askCrew(deps, target.agent, 'crew.validate', { doc }, caller.principal, deps.config.connectTunnelRequestTimeoutMs, callerSeesComputers(caller.roles));
  if (!asked.ok) return asked;
  const errors = errorsOf(asked.result);
  if (!errors) return unreadableVerdict(target.agent, asked.result);
  return { ok: true, valid: errors.length === 0, errors };
}

/** Start ONE trial run on the runtime. Returns at once; the run can take minutes. */
export async function crewTryStart(deps: CrewDeps, caller: CrewCaller, identifier: string, doc: Doc, prompt: string): Promise<
  { ok: true; try_id: string; status: 'running'; started_at: string; timeout_ms: number } | CrewRefusal
> {
  const target = await resolveCrewAgent(deps, caller, identifier);
  if (!target.ok) return target;
  const app = refuseAppRun(caller);
  if (app) return app;
  const { agent } = target;
  // A trial is work: it runs the crew and spends on a model. A stopped agent starts none.
  if (isStopped(agent)) {
    return { ok: false, status: 409, code: 'AGENT_STOPPED', message: `${agent.displayName ?? agent.name} is stopped, so it does not run a trial. Start the agent, then try again.` };
  }
  // A trial runs the given document on the owner's computer, its browser and its site list
  // included, so the list is held to the rule every publishing path applies: a list other than the
  // live one runs only for the owner in person (security review portion 71, F-c041a4bfb6).
  const sitesRefusal = await browserListRefusal(deps, caller, agent, doc, undefined, 'try');
  if (sitesRefusal) return sitesRefusal;
  // Refused before the trial is started: a 202 for a trial no crew runtime can run would only fail later.
  const reach = await reachRuntime(deps, agent, 'run a trial', callerSeesComputers(caller.roles));
  if (!reach.ok) return reach;
  sweepTries();
  const run: TryRun = { id: randomUUID(), agentGaii: agent.gaii, status: 'running', result: null, error: null, startedAt: new Date().toISOString(), finishedAt: null };
  tries.set(run.id, run);
  void askCrew(deps, agent, 'crew.try', { doc, prompt }, caller.principal, deps.config.crewTryTimeoutMs, callerSeesComputers(caller.roles)).then(asked => {
    run.finishedAt = new Date().toISOString();
    if (asked.ok) { run.status = 'done'; run.result = asked.result; }
    else { run.status = 'failed'; run.error = { code: asked.code, message: asked.message }; run.result = asked.details ?? null; }
    // The page that started it reads the result on this event instead of asking every 2 s. Scoped to
    // the agent's owner: the timing of a trial is that person's business.
    emitChange(CREW_TRY_DOMAIN, agent.gaii);
  });
  return { ok: true, try_id: run.id, status: 'running', started_at: run.startedAt, timeout_ms: deps.config.crewTryTimeoutMs };
}

/** One look at a trial. */
export async function crewTryPoll(deps: CrewDeps, caller: CrewCaller, identifier: string, tryId: string): Promise<
  ({ ok: true } & ReturnType<typeof tryView>) | CrewRefusal
> {
  const target = await resolveCrewAgent(deps, caller, identifier);
  if (!target.ok) return target;
  const run = tries.get(tryId);
  if (!run || run.agentGaii !== target.agent.gaii) {
    return { ok: false, status: 404, code: 'TRY_NOT_FOUND', message: 'That trial is not here any more: results are kept for 15 minutes and never stored. Run the trial again.' };
  }
  return { ok: true, ...tryView(run) };
}

/** Wait up to `waitMs` for a trial to finish, polling once a second. What chat wants: one call, one answer. */
export async function crewTryWait(deps: CrewDeps, caller: CrewCaller, identifier: string, tryId: string, waitMs: number): Promise<
  ({ ok: true } & ReturnType<typeof tryView>) | CrewRefusal
> {
  const deadline = Date.now() + Math.max(0, waitMs);
  for (;;) {
    const look = await crewTryPoll(deps, caller, identifier, tryId);
    if (!look.ok || look.status !== 'running' || Date.now() >= deadline) return look;
    await new Promise(r => setTimeout(r, Math.min(1000, Math.max(50, deadline - Date.now()))));
  }
}

export async function crewDraftSave(deps: CrewDeps, caller: CrewCaller, identifier: string, doc: Doc): Promise<
  { ok: true; saved: true; savedAt: string } | CrewRefusal
> {
  const target = await resolveCrewAgent(deps, caller, identifier);
  if (!target.ok) return target;
  const app = refuseAppGrant(caller);
  if (app) return app;
  const out = await saveCrewDraft(deps, caller, target.agent, doc);
  if (!out.ok) return out;
  return { ok: true, saved: true, savedAt: (out.record.value as { savedAt?: string }).savedAt ?? out.record.updatedAt };
}

export async function crewDraftDiscard(deps: CrewDeps, caller: CrewCaller, identifier: string): Promise<
  { ok: true; discarded: boolean } | CrewRefusal
> {
  const target = await resolveCrewAgent(deps, caller, identifier);
  if (!target.ok) return target;
  const app = refuseAppGrant(caller);
  if (app) return app;
  return { ok: true, discarded: await discardCrewDraft(deps.storage, target.agent) };
}

/** The shared publish gate: the runtime validates first, and only a clean verdict is written. */
/**
 * The sites a crew's browser may open are the owner's to approve. The node checked the list only when
 * an agent was proposed, so a later publish, seed or restore by the agent itself, or by a sibling,
 * changed it with nobody asked (feature-list audit 73). Every publishing path asks this: the list has
 * the shape a proposal asks for, and a list that differs from the live definition's is published only
 * by the owner in person.
 */
async function browserListRefusal(
  deps: CrewDeps, caller: CrewCaller, agent: AgentRecord, doc: Doc, live?: CrewState, act: 'publish' | 'try' = 'publish',
): Promise<CrewRefusal | null> {
  const shape = browserDomainsError(doc);
  if (shape) return { ok: false, status: 400, code: 'INVALID_CREW_DEF', message: shape };
  const sites = (d: unknown) => JSON.stringify([...(((d as { browser_domains?: unknown } | null)?.browser_domains as string[] | undefined) ?? [])].sort());
  const state = live ?? await readCrewState(deps.storage, agent);
  if (sites(doc) === sites(state.published?.doc ?? null)) return null;
  if (isOwnerInPerson({ roles: caller.roles })) return null;
  return {
    ok: false, status: 403, code: 'OWNER_APPROVES_SITES',
    message: act === 'try'
      ? `This trial lets ${agent.displayName ?? agent.name}'s browser open sites other than the ones its published definition names, and the owner approves that list. Try it with the published site list, or ask your owner to run the trial or publish the list from the Crew tab in Settings & Controls > Agents.`
      : `This changes the sites ${agent.displayName ?? agent.name}'s browser may open, and the owner approves that list. Ask your owner to publish it from the Crew tab in Settings & Controls > Agents.`,
  };
}

async function validateThenPublish(deps: CrewDeps, caller: CrewCaller, agent: AgentRecord, doc: Doc): Promise<
  { ok: true; published: true; revision: number; publishedAt: string; key: string; warnings: CrewDefWarning[] } | CrewRefusal
> {
  const sitesRefusal = await browserListRefusal(deps, caller, agent, doc);
  if (sitesRefusal) return sitesRefusal;
  const asked = await askCrew(deps, agent, 'crew.validate', { doc }, caller.principal, deps.config.connectTunnelRequestTimeoutMs, callerSeesComputers(caller.roles));
  if (!asked.ok) return asked;
  const errors = errorsOf(asked.result);
  if (!errors) return unreadableVerdict(agent, asked.result);
  if (errors.length > 0) {
    return {
      ok: false, status: 422, code: 'CREW_INVALID',
      message: `${agent.name}'s validator found ${errors.length} problem${errors.length === 1 ? '' : 's'}, so nothing was published. Fix them and publish again.`,
      details: { errors },
    };
  }
  const out = await publishCrewDef(deps, caller, agent, doc);
  if (!out.ok) return out;
  return { ok: true, published: true, revision: out.revision, publishedAt: out.publishedAt, key: out.key, warnings: crewDefWarnings(doc) };
}

/** Becomes the live definition the runtime reloads — after the runtime itself has accepted it. */
export async function crewPublish(deps: CrewDeps, caller: CrewCaller, identifier: string, doc: Doc) {
  const target = await resolveCrewAgent(deps, caller, identifier);
  if (!target.ok) return target;
  const app = refuseAppGrant(caller);
  if (app) return app;
  return validateThenPublish(deps, caller, target.agent, doc);
}

/**
 * The FIRST definition for an agent that has none, validated by a sibling when the agent itself
 * cannot answer.
 *
 * THE CHICKEN AND EGG THIS EXISTS FOR. `crewPublish` asks the TARGET's own runtime to validate, and
 * that is the right validator: it is the thing that will run the definition. But an agent the
 * basic-agents button just created has no runtime and nothing to load, because what it would load
 * is the definition being published. So the ordinary path answers AGENT_OFFLINE forever, and
 * crew-forge cannot give an agent it just made anything to be.
 *
 * WHY IT IS A SEPARATE DOOR AND NOT A FLAG ON PUBLISH. It refuses an agent that already has a
 * published definition, so it can only ever ADD a first one and never replace one. That is what
 * makes a weaker validator acceptable here: the worst case is a brand-new agent whose first
 * definition a sibling approved, and the owner can see who that was.
 *
 * WHO VALIDATES, in order: the agent itself when it is connected (unchanged from publish, and the
 * best answer); otherwise the sibling named in `validateWith`; otherwise any connected same-owner
 * agent, chosen deterministically so a retry asks the same one. Whoever it was is recorded on the
 * envelope as `validatedBy`, because "checked" and "checked by something else" are different
 * claims. With nothing of this owner's connected at all, the refusal stands as before.
 */
export async function crewSeed(
  deps: CrewDeps, caller: CrewCaller, identifier: string, doc: Doc, validateWith?: string,
): Promise<{ ok: true; seeded: true; revision: number; publishedAt: string; key: string; validatedBy: string; warnings: CrewDefWarning[] } | CrewRefusal> {
  const target = await resolveCrewAgent(deps, caller, identifier);
  if (!target.ok) return target;
  const app = refuseAppGrant(caller);
  if (app) return app;
  const agent = target.agent;

  // Seed means FIRST. An agent that already has one goes through publish, where its own runtime
  // has the say — refusing here is what keeps this door from becoming a way around that.
  const state = await readCrewState(deps.storage, agent);
  if (state.published) {
    return {
      ok: false, status: 409, code: 'ALREADY_DEFINED',
      message: `${agent.name} already has a definition, so this is not a first one. Change it with publish, which asks ${agent.name}'s own runtime first.`,
    };
  }
  const sitesRefusal = await browserListRefusal(deps, caller, agent, doc, state);
  if (sitesRefusal) return sitesRefusal;

  const chosen = await chooseSeedValidator(deps, caller, agent, validateWith);
  if (!chosen.ok) return chosen;

  const asked = await askCrew(deps, chosen.validator, 'crew.validate', { doc }, caller.principal, deps.config.connectTunnelRequestTimeoutMs, callerSeesComputers(caller.roles));
  if (!asked.ok) return asked;
  const errors = errorsOf(asked.result);
  if (!errors) return unreadableVerdict(chosen.validator, asked.result);
  if (errors.length > 0) {
    return {
      ok: false, status: 422, code: 'CREW_INVALID',
      message: `${chosen.validator.name}'s validator found ${errors.length} problem${errors.length === 1 ? '' : 's'} in this definition, so nothing was written. Fix them and seed again.`,
      details: { errors, validated_by: chosen.validator.gaii },
    };
  }

  const validatedBy = chosen.validator.gaii === agent.gaii ? undefined : chosen.validator.gaii;
  // The check above ran before the validator's round trip; the write itself only adds a first one.
  const out = await publishCrewDef(deps, caller, agent, doc, validatedBy, true);
  if (!out.ok) return out;
  return { ok: true, seeded: true, revision: out.revision, publishedAt: out.publishedAt, key: out.key, validatedBy: chosen.validator.gaii, warnings: crewDefWarnings(doc) };
}

/**
 * The FIRST definition for an agent the NODE ITSELF just created, written without asking any
 * runtime, because at that moment there is none to ask.
 *
 * THIS IS NOT A WEAKER `crewPublish` AND MUST NOT BE MERGED WITH ONE. Publish validates a
 * definition against the runtime that will run it, and that is the whole value of the gate —
 * crewaimeat named the alternative of relaxing it and rejected it for that reason. Three things
 * make this a different door with a different justification, and all three have to hold:
 *
 *   1. THE NODE AUTHORED THE DOCUMENT. It is `data/basic-agents.ts`, compiled into this binary,
 *      not input from a caller. There is no user text in it to validate.
 *   2. THERE IS NO RUNTIME, BY DEFINITION. `run_json_agent` refuses to start without a definition,
 *      so the agent whose definition this is cannot be up to check it. Measured by crewaimeat on
 *      2026-09-01: publish answered AGENT_OFFLINE, and the start refused with "an agent with no
 *      definition has nothing to be".
 *   3. IT CAN ONLY EVER ADD A FIRST ONE. An agent that already has a published definition is
 *      refused here, so nothing an owner has since edited can be reached from this path.
 *
 *   `crewSeed` above is the sibling-validated door for a definition somebody ELSE wrote; it keeps a
 *   validator because its document did not come from us. This one has no caller to distrust.
 *
 * A SECOND CALLER, WITH ITS OWN CHECK (2026-12-20). The approval of an agent proposal writes the
 * proposer's definition here, and point 1 does not hold for it: a proposer wrote that document. It
 * is checked before it gets here instead: proposeAgent asks a connected crew runtime of the owner
 * when the proposal is made (services/agent/internal/proposal-def-check.ts), refuses what it finds wrong, and
 * marks the proposal unchecked when no runtime could be asked, which the owner sees before approving.
 * Points 2 and 3 hold for it as for the button.
 *
 * NOT EXPOSED ON ANY ROUTE. Server-side only, called by the basic-agents button and the proposal
 * approval (routes/agents-v2/agent-proposals.ts). A door with no validator that anything could reach
 * would be the weakening this comment exists to prevent.
 */
export async function crewSeedAuthored(
  deps: CrewDeps, caller: CrewCaller, agent: AgentRecord, doc: Doc,
): Promise<{ ok: true; seeded: true; revision: number; key: string } | CrewRefusal> {
  const state = await readCrewState(deps.storage, agent);
  if (state.published) {
    return {
      ok: false, status: 409, code: 'ALREADY_DEFINED',
      message: `${agent.name} already has a definition, so this is not a first one.`,
    };
  }
  const out = await publishCrewDef(deps, caller, agent, doc, undefined, true);
  if (!out.ok) return out;
  return { ok: true, seeded: true, revision: out.revision, key: out.key };
}

/** The agent itself when it can answer, else a named sibling, else any connected one. */
async function chooseSeedValidator(
  deps: CrewDeps, caller: CrewCaller, agent: AgentRecord, validateWith?: string,
): Promise<{ ok: true; validator: AgentRecord } | CrewRefusal> {
  const mgr = nodeContext().tunnel;
  // Only an agent a crew runtime runs can validate; a connected one on a plain connector cannot.
  const runtimeOf = await crewRuntimesFor(deps, caller.owner);
  if (mgr?.isConnected(agent.gaii) && runtimeOf(agent).present) return { ok: true, validator: agent };

  if (validateWith) {
    const named = await resolveCrewAgent(deps, caller, validateWith);
    if (!named.ok) return named;
    if (!mgr?.isConnected(named.agent.gaii)) {
      return {
        ok: false, status: 409, code: 'AGENT_OFFLINE',
        message: `${named.agent.name} is not connected, so it cannot check this definition. Start its runtime, or leave the validator unset and any connected agent of yours will do it.`,
      };
    }
    return { ok: true, validator: named.agent };
  }

  // Sorted, so a retry asks the same runtime and two attempts cannot disagree for a reason nobody
  // can see. The target is excluded: it was already tried above and is not connected. A sibling no
  // crew runtime runs (an agent a plain connector holds for Claude Code) cannot validate, so it is
  // not chosen.
  const siblings = (await deps.storage.getAgentsByOwner(caller.owner))
    .filter(a => a.gaii !== agent.gaii && !!mgr?.isConnected(a.gaii) && runtimeOf(a).present)
    .sort((x, y) => x.gaii.localeCompare(y.gaii));
  const validator = siblings[0];
  if (!validator) {
    return {
      ok: false, status: 409, code: 'NO_VALIDATOR',
      message: `${agent.name} has no runtime yet, and none of your other agents that crewaimeat runs is connected to check its first definition. Start crewaimeat on one of your computers and try again.`,
    };
  }
  return { ok: true, validator };
}

/** A kept revision goes back through the same gate and becomes a new revision. */
export async function crewRestore(deps: CrewDeps, caller: CrewCaller, identifier: string, revision: number) {
  const target = await resolveCrewAgent(deps, caller, identifier);
  if (!target.ok) return target;
  const app = refuseAppGrant(caller);
  if (app) return app;
  const kept = await readCrewRevision(deps.storage, target.agent, revision);
  if (!kept) {
    return {
      ok: false as const, status: 404, code: 'REVISION_NOT_FOUND',
      message: `Revision ${revision} of ${target.agent.name}'s definition is not kept any more (the last ${CREW_VERSION_WINDOW} are). Pick one from the list.`,
    };
  }
  return validateThenPublish(deps, caller, target.agent, kept.doc);
}
