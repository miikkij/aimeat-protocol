/**
 * @file local-server.ts
 * @description Loopback serve daemon for `aimeat connect serve --http` (Phase 4
 *   of the Connector Forward Tunnel). Holds ONE persistent tunnel WS per agent
 *   to its AIMEAT node and exposes everything a local crew needs on
 *   `127.0.0.1:<ephemeral>`:
 *     - `/v1/mcp` — local Streamable-HTTP MCP endpoint (./local-mcp.ts: a fresh
 *       McpServer per 2025 session or per 2026-07-28 request, same tool surface
 *       as stdio serve). Every route, this one too,
 *       sits behind ./local-admission.ts: loopback Host, no Origin, the secret.
 *     - `ALL /v1/*` — REST proxy: method/path/query/body forwarded over the
 *       agent's tunnel (`X-Aimeat-Agent` header picks the agent; defaults to
 *       the registry's primary). Falls back to direct HTTP when degraded.
 *     - `GET /local/tasks/next?wait=ms[&agent=name]` — long-poll fed by the
 *       tunnel's `deliver`/`backlog` frames: realtime task delivery for
 *       synchronous clients, no upstream polling.
 *     - `POST /local/call/:tool` — deterministic shell-callable tool dispatch
 *       (same registry as `aimeat connect call`) routed over the agent's
 *       tunnel-backed client; one loopback POST, no subprocess / fresh TLS.
 *     - `GET /local/status`, `POST /local/shutdown` — introspection + clean stop.
 *   Writes the discovery file `<AIMEAT_HOME>/serve.json` (schema_version, port,
 *   pid, secret, agents, started_at) atomically on start, removes it on clean
 *   exit, and stale-detects a previous daemon by pid.
 *
 *   Graceful degradation: if an agent's node has the tunnel disabled / too old
 *   (`unsupported`/`unreachable`), that agent keeps the direct-fetch transport
 *   and the legacy upstream poll loop. `auth_failed` surfaces the
 *   "Run: aimeat connect" guidance and starts nothing (a dead token must not
 *   hot-loop). With the tunnel online there is NO upstream poll: `deliver`/
 *   `backlog` drive the same wake adapter + task-runner hook the poller used.
 * @structure
 *   - AgentChannel — per-agent push state: task queue + long-poll waiters,
 *     seen-id dedup (live deliver vs backlog), wake/task-runner dispatch.
 *   - runServeDaemon() — tunnel startup per agent, Express loopback server,
 *     discovery-file lifecycle, signal handling.
 * @usage Called by mcp/server.ts `runServe()` when `--http`/`--daemon` is set.
 * @version-history
 *   2026-12-31 -- A call that names no agent is refused with the identities while agents of two owners are
 *     loaded; it ran as the one primary agent (security review portion 98).
 *   2026-12-29 -- The REST proxy gives every model route its own limit (routeWaitMs), on both paths; it did
 *     for the LLM route alone, and there the direct path still ended at fetch's own 300 s
 *     (security review portion 92, I-1).
 *   2026-12-26 -- The REST proxy's direct-HTTP path (proxyDirect) waits at most 120 s for the node's
 *     whole answer (a model call: the LLM turn limit, as over the tunnel) and reads at most 4 MiB,
 *     answered as 504 NODE_TIMEOUT and 502 ANSWER_TOO_LARGE; it read with no limit and no end
 *     (security review U7, item 3, coherence C4).
 *   2026-12-26 -- attachNewAgent carries the commands an enrolment held back into the registry entry, so
 *     an agent enrolled over a credential this machine did not write reports them as waiting (security
 *     review U7, decision item 1; F-305a37f2d7).
 *   2026-12-26 -- `POST /local/call/:tool` takes the agent from the body's `agent_name` when no header or
 *     `?agent=` names one, and refuses when the two name different agents; the field was admitted and
 *     ignored, so the call ran as the primary agent (secaudit 2026-12 p75, F-445ad4b39d). An exit listener
 *     removes serve.json on every exit path that runs JavaScript (lead 173).
 *   2026-12-24 -- An agent already served that gets a new key (a move to a key) presents it on its open
 *     socket and keeps its channel. It was left on the credential the node had just ended, and read
 *     auth_failed until a restart. A call refused during the enrolment waits for it, and enrolments run one
 *     at a time. And the REST proxy sends `?agent=` on when the header named the agent.
 *   2026-12-21 -- v2 turns and tasks and a mark on the agent's message go to GET /local/notices/next
 *     (local-notices.ts), and a delivery kind with no handler is logged once per kind; both were dropped.
 *   2026-12-20 -- GET /local/wake/next answers `wake` beside `woke`: the kinds and counts of the
 *     deliveries that woke the agent, live or backlog, and how many were new (local-channel.ts
 *     WakeReport). A backlog frame is one wake, and a published crew definition counts as `definition`.
 *   2026-12-01 -- The REST proxy gives a call on the LLM route the route's own turn limit over the tunnel
 *     (services/ai/turn-timeout.ts); a crew's model call over 30 seconds no longer ends in TUNNEL_TIMEOUT.
 *   2026-10-31 -- An agent degraded to direct HTTP because the tunnel was 'unreachable' (a refused
 *     credential mint) tries the shared socket again, waiting 1, 2, 4 … 15 minutes, and stops polling once on it.
 *   2026-10-20 -- The local MCP routes moved to ./local-mcp.ts unchanged, where a 2026-07-28 request
 *     is served statelessly beside the 2025 sessions (MCP SDK v2 migration step 10).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-12 -- `GET /local/departed` (./local-departed.ts): who left on the node's word, and why. An identity the node refuses is not counted as carried.
 *   2026-10-31 -- Each agent's programs are reported to the node after it attaches, on every reconnect
 *     and on a `connector.programs_decided` delivery, and the owner's decision is acted on without a
 *     restart (../program-report.ts; wish-koneen-ohjelmaluettelo-nodeen-sallitut-ja-hyv-ksynt-odottava).
 *   2026-10-11 -- An agent the node says was DELETED is removed from this home too (key, token and
 *     config), on the same word from the node as a moved one. It stayed listed, with its key on disk.
 *   2026-10-11 -- An identity whose credential the node refuses: the others on a socket it opened get a new
 *     socket and keep their channels (./tunnel-hub.ts rehome), an agent the node says was MOVED is removed
 *     from this home (../forget-agent.ts), and serve.json is rewritten. It stayed listed, with its key on disk.
 *   2026-10-07 -- Each identity hands the tunnel `forgetToken`, so a refused pinned credential is
 *     re-minted and re-attached before the agent is reported auth_failed; the REST proxy forwards
 *     over the tunnel only while the identity itself is on it.
 *   2026-09-27 -- The /local/call route moved to ./local-call.ts (pure extraction, the file passed 800 lines),
 *     where a tool that moved into aimeat_app_manage answers 410 TOOL_MOVED with the replacing call.
 *   2026-09-24 — The degraded proxy holds back a credential the node refused (../refused-credentials.ts).
 *   2026-09-24 — An enrolment offer is handed the identity whose socket carried it (A9-2).
 *   2026-09-24 — One admission check in front of every route (./local-admission.ts): a loopback Host
 *     for this port, no Origin, and the per-start secret written into serve.json (secaudit A9-1).
 *   2026-09-24 — `GET /local/stats` (./local-stats.ts): uptime, memory, CPU, traffic, delivery feed.
 *   2026-09-07 — The serve.json operations moved to ./local-discovery.ts, which already owns that
 *     file's contract: the refusal when a live pid still holds it, the document builder and the
 *     atomic write. Pure extraction, forced by the cap; nothing changed but where the lines live.
 *   2026-09-07 — Every line this daemon prints starts with a local date and time. The window was
 *     the first place anyone looked and the only clock in it was the binary's BUILD TIME, so the
 *     tunnel's reconnect lines could not say whether they were five seconds or five hours old.
 *     Stamped at the stream (../../../utils/log-timestamps.ts), which is the only place that also
 *     catches what the tunnel client and the dependencies write.
 *   2026-09-05 — The private socket is built with its own `gaii`, like the hub's, so the client can
 *     drop a frame for an identity it does not hold instead of handing it to these handlers.
 *   2026-09-04 — Every call to the node goes through `ch.forward`, which carries the stamp naming
 *     whose call it is. The REST proxy and `/local/subscribe` called `ch.tunnel.forward()` and
 *     `subscribe()` bare, and on a shared socket a frame with no name is the OPENER's — so on a
 *     62-identity fleet one agent was right and sixty-one were attributed to it. Reads
 *     misattributed, writes too, and this path carries `DELETE /v1/memory/…`. An agent asking for
 *     its own tasks was refused as another agent and then served that agent's list. Found by
 *     crewaimeat-dev on a live fleet; nothing here had regressed, the ground moved when the socket
 *     became shared. → pitfalls §43
 *   2026-09-03 — One tunnel client per NODE, not per agent (./tunnel-hub.ts). /local/status reports
 *     each identity's own status rather than its socket's, which on a shared socket is not the
 *     same thing — a deleted agent read `online` until this.
 *   v1.10.0 — 2026-09-02 — An MCP session carries an IDENTITY. The 28 tool modules resolve an agent
 *     once, at registration time, with no identifier; with two owners each holding a default agent
 *     that resolve refuses, and the refusal arrived as an unhandled throw inside a tool module's
 *     constructor — so opening a session killed the daemon, and the wish was telling the runtime
 *     side to attach. `buildMcp` now takes a registry holding the ONE identity the session speaks
 *     as, resolved from the same `X-Aimeat-Agent` header every other loopback route reads. A
 *     session that names none while several are loaded is refused at connect time in the registry's
 *     own words. No tool module changes: the scoping is itself an AgentRegistry.
 *   v1.9.0 — 2026-09-02 — A deleted-and-recreated agent re-attaches without a daemon restart.
 *     `attachNewAgent` treated any registered GAII as "already served" and declined, so after a
 *     delete the daemon kept the dead credential and the new one had nowhere to go — a restart was
 *     the only way out, and a restart drops every other agent's socket. It now replaces an entry
 *     the NODE has refused (transportMode 'auth_failed', arrived at through auth_revoked — a
 *     verdict, not a liveness guess), via detachAgent() + AgentRegistry.remove().
 *   v1.8.2 — 2026-09-02 — A long-poll that cannot name its agent is refused after a pause, not
 *     instantly. All four polls here began with a resolve whose failure answered 400 in under a
 *     millisecond, and every one of those failures is PERSISTENT (unknown agent, a bare name two
 *     owners share, no default among several accounts), so a caller looping on it spun at loopback
 *     speed forever. crewaimeat met the identical shape on their side and counted 14,627 abandoned
 *     polls. Pacing lives in ./local-poll-guard.ts, which also holds the one copy of the `?wait=`
 *     clamp these four had written out separately.
 *   v1.8.1 — 2026-09-01 — `/local/status` carries the SAME projection as serve.json. It holds a
 *     second copy of that shape, and when serve.json's `principals[].id` became the GAII the field
 *     was documented to be, this copy kept the bare agent name and its `agents[]` rows gained no
 *     `gaii`. Two owners each with a `concierge` were one indistinguishable row on the surface an
 *     operator reads. Found by running the two-owner daemon rather than by reading the diff.
 *   v1.8.0 — 2026-08-31 — An agent can join a RUNNING daemon. The startup loop's body is
 *     `attachRegistered()`, and the tunnel's `invoke` frame carries one capability the daemon
 *     answers itself — `aimeat.agents.enrol` — which generates a key per agent, submits signed
 *     cards over the socket it already holds, and calls `attachNewAgent()`. Adding an agent used to
 *     mean a restart, and a restart drops every other agent's socket: 49 of them, measured on
 *     production 2026-08-31. Credentials now come from `resolveToken()`, which mints for a v2 agent
 *     and reads the stored bearer for a v1 one, so neither call site has to know which it holds.
 *   v1.0.0 — 2026-06-10 — Phase 4: initial loopback daemon (local MCP + REST
 *     proxy + long-poll push surface + discovery file + degraded fallback).
 *   v1.1.0 — 2026-06-10 — Add `POST /local/call/:tool` — deterministic
 *     shell-callable tool dispatch over the tunnel (kills `connect call`
 *     subprocess + per-call TLS churn for plain-Python crews).
 *   v1.2.0 — 2026-06-22 — P1 record push: `POST /local/subscribe` (register record-push spaces, held
 *     + re-sent on reconnect via tunnel onConnect) + `GET /local/records/next` (long-poll on a queue
 *     SEPARATE from tasks, so record wakes never intermix with real tasks). `workspace.record` delivers
 *     route to the new queue; `/local/status` exposes per-agent subscriptions + reconnect count (the
 *     consumer's catch-up signal).
 *   v1.3.0 — 2026-06-22 — P3 cancellation push: `task.cancelled` delivers populate a per-agent
 *     cancelled-set, exposed at `GET /local/cancelled` so the daemon checks a loopback set instead of
 *     scanning owner-scoped `agents.cancel.*` memory before every dispatch.
 *   v1.4.0 — 2026-07-12 — Unified wake: `GET /local/wake/next` resolves the instant ANY push source
 *     (task/record/dm/message) arrives, without consuming — a pure signal so the woken daemon drains
 *     each queue as usual. Lets a multi-source agent (records+tasks, dms+tasks, …) wake on EVERY source
 *     instead of only its single parked queue (the per-queue `/next` endpoints stay for older daemons).
 *   v1.5.0 — 2026-08-02 — Build identity: startup announces which artifact is running and shouts when
 *     dist/ is older than the source it was built from; `/local/status` carries the same under `build`.
 *     Clients reach the node only through this daemon, so a stale dist silently drops newly-added
 *     fields — three separate hunts (outbound writes, inbound reads, `provider`) each ended here.
 *   v1.6.0 — 2026-08-17 — Edge-triggered wake: `nextWake` reads a wakeSeq/wakeSeen watermark instead
 *     of the queue lengths. The daemon lists tasks from the node store and never drains the local
 *     task queue, so the level check returned 200 forever after one push — a zero-length idle wait
 *     that cost ~56% of a core per affected agent and 28 req/s against the node from one stuck agent.
 *     AgentChannel is exported for the unit tests (serve-wake-watermark.test.ts).
 *   v1.7.0 — 2026-08-28 — Server-initiated `invoke` reaches a crew: the tunnel's `invoke` frame (the
 *     one ecosystem apps already answer) is queued per agent and offered on `GET /local/invoke/next`
 *     + `POST /local/invoke/:id/result` (./local-invoke.ts), the same long-poll shape as tasks,
 *     records and DMs. This is what lets the node ask a running crew to validate or try a crew
 *     definition without creating a task. AgentChannel moved to ./local-channel.ts (pure extraction,
 *     this file had reached the 800-line cap); re-exported here.
 */
import express, { type Request, type Response } from 'express';
import type { Server } from 'node:http';
import { existsSync, unlinkSync } from 'node:fs';
import type { McpServer } from '@modelcontextprotocol/server';
import { ConnectTunnelClient, type TunnelIdentity } from '../tunnel-client.js';
import { TunnelHub, statusOfIdentity, principalRow, rehome } from './tunnel-hub.js';
import { resolveToken, forgetCachedToken } from '../agent-key.js';
import { forgetOnNodeWord } from '../forget-agent.js';
import { refusedCredential, noteCredentialAnswer } from '../refused-credentials.js';
import { type AimeatPerAgentConfig } from '../config.js';
import { AimeatClient } from '../api-client.js';
import { handleEnrolOffer, ENROL_CAPABILITY } from '../enrolment.js';
import { EnrolmentHold, ENROLMENT_TURN_MAX_MS } from '../tunnel-enrolment-hold.js';
import { reportPrograms } from '../program-report.js';
import { AgentRegistry, type RegisteredAgent } from '../agent-registry.js';
import { displayName } from '../agent-registry.js';
import { startPollerForAgent, type PollerHandle } from './poller.js';
import { AgentChannel, unhandledDelivery, type SpaceRef } from './local-channel.js';
import { InvokeChannel, registerLocalInvokeRoutes } from './local-invoke.js';
import { registerLocalMcp } from './local-mcp.js';
import { pollWaitMs, refuseUnknownAgent } from './local-poll-guard.js';
import { DaemonStats, registerLocalStats } from './local-stats.js';
import { admitLoopbackCaller, newLoopbackSecret } from './local-admission.js';

// Re-exported so the unit test (serve-wake-watermark.test.ts) and any importer keep resolving
// after the class moved to ./local-channel.ts.
export { AgentChannel } from './local-channel.js';
import { logger } from '../../../utils/logger.js';
import { checkBuildFreshness, announceBuild, buildIdentity } from '../../../utils/build-stamp.js';
import { installTimestampedOutput } from '../../../utils/log-timestamps.js';
import { registerLocalCallRoute } from './local-call.js';
import { registerLocalDepartedRoute } from './local-departed.js';
import { registerLocalNoticesRoute } from './local-notices.js';
import { routeWaitMs } from '../../../services/ai/turn-timeout.js';
import { longWaitOption } from '../../../utils/long-wait-dispatcher.js';
import { readBodyCapped } from '../../../utils/read-capped.js';

// The `serve.json` contract -- schema version, its two row shapes, where the file lives and
// whether the pid in an existing one is still alive -- is its own unit in ./local-discovery.ts:
// other processes read that file without importing this daemon. Re-exported so no importer moved.
export {
  SERVE_DISCOVERY_SCHEMA_VERSION, serveDiscoveryPath,
  type ServeDiscovery, type ServeDiscoveryAgent, type ServeDiscoveryPrincipal,
} from './local-discovery.js';
import {
  serveDiscoveryPath, exitIfAnotherDaemonOwns, buildDiscoveryDoc, writeDiscoveryFile, removeDiscoveryFileIfOurs,
} from './local-discovery.js';
import { routingAgentName } from '../../../tool-dispatch/index.js';

/** How long an agent left off the tunnel waits before trying again, doubling up to the cap. */
const TUNNEL_REJOIN_FIRST_MS = 60_000;
const TUNNEL_REJOIN_MAX_MS = 15 * 60_000;

/** The most of one node answer the REST proxy's direct-HTTP path reads: a JSON envelope (security review U7, item 3). */
export const PROXY_ANSWER_MAX_BYTES = 4 * 1024 * 1024;
/** How long the REST proxy's direct-HTTP path waits for the node's whole answer, headers and body together. */
export const PROXY_DIRECT_TIMEOUT_MS = 120_000;

/** What the direct-HTTP path answers: the node's own answer, or the proxy's when the node's did not end in bounds. */
export type DirectProxyAnswer =
  | { fromNode: true; status: number; body: unknown }
  | { fromNode: false; status: 502 | 504; body: { ok: false; error: { code: 'ANSWER_TOO_LARGE' | 'NODE_TIMEOUT'; message: string } } };

/**
 * One call of the REST proxy over direct HTTP, when the agent is not on the tunnel. One signal for
 * the request and the body, so a node that sends its headers and then stalls ends too, and the body
 * is read under the byte limit as it arrives (utils/read-capped.ts). A node that does not answer in
 * time is 504 NODE_TIMEOUT, one that answers more than the limit is 502 ANSWER_TOO_LARGE; any other
 * failure is thrown, and the route answers it as before (security review U7, item 3).
 */
export async function proxyDirect(
  url: URL, init: RequestInit, limits: { timeoutMs: number; maxBytes: number } = { timeoutMs: PROXY_DIRECT_TIMEOUT_MS, maxBytes: PROXY_ANSWER_MAX_BYTES },
): Promise<DirectProxyAnswer> {
  let status: number;
  let bytes: Buffer | null;
  try {
    const r = await fetch(url, { ...init, ...longWaitOption(limits.timeoutMs), signal: AbortSignal.timeout(limits.timeoutMs) });
    status = r.status;
    bytes = await readBodyCapped(r, limits.maxBytes);
  } catch (err) {
    const name = (err as { name?: string })?.name;
    if (name !== 'TimeoutError' && name !== 'AbortError') throw err;
    return { fromNode: false, status: 504, body: { ok: false, error: { code: 'NODE_TIMEOUT', message: `${url.host} did not answer within ${Math.round(limits.timeoutMs / 1000)} seconds, so the call was stopped. The node may still have done the work: read the result back before you call again.` } } };
  }
  if (bytes === null) {
    return { fromNode: false, status: 502, body: { ok: false, error: { code: 'ANSWER_TOO_LARGE', message: `The answer from ${url.host} passed ${Math.round(limits.maxBytes / (1024 * 1024))} MiB, so the connector stopped reading it. Ask for less (a smaller limit or page), or fetch a large file from its download address.` } } };
  }
  const text = bytes.toString('utf-8');
  let parsed: unknown;
  // eslint-disable-next-line aimeat/no-silent-catch -- the exception IS the answer here: the input is not of that shape
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  return { fromNode: true, status, body: parsed };
}

export interface ServeDaemonOptions {
  registry: AgentRegistry;
  /**
   * Fresh, fully tool-registered MCP server (one per Streamable-HTTP session), built against the
   * registry the SESSION is scoped to — which holds exactly the one identity the session speaks as.
   *
   * The 28 tool modules call `registry.resolve()` once, at registration time, with no identifier.
   * That was harmless while a daemon served one owner. With two owners each holding a default
   * agent, resolve() refuses — correctly — and the refusal became an unhandled throw inside a tool
   * module's constructor, which killed the daemon the moment anyone opened a session.
   *
   * A session talking to a daemon that holds two owners is principal-shaped and has to say who it
   * is. That is the registry's own lesson one level up, and binding it here answers it once instead
   * of asking 28 modules to answer "as whom" on every call.
   */
  buildMcp: (sessionRegistry: AgentRegistry) => McpServer;
}

export async function runServeDaemon(opts: ServeDaemonOptions): Promise<void> {
  const { registry, buildMcp } = opts;

  // Every line from here on carries a local date and time. It goes in at the STREAM, before the
  // first line is written, so the tunnel's reconnects and anything a dependency prints are stamped
  // too — those are the lines somebody reads when the fleet is misbehaving, and a reconnect with no
  // clock cannot say whether it was five seconds or five hours ago. Stdio serve does not do this:
  // there stdout is the MCP transport. AIMEAT_LOG_TIMESTAMPS=0 turns it off.
  installTimestampedOutput();

  // Say what artifact this is BEFORE anything else, because clients reach the node only through
  // this daemon: when dist/ is behind the source, nothing errors — a field added in source is
  // simply absent from every write, and the search starts at the node.
  const freshness = checkBuildFreshness();
  announceBuild(freshness, line => console.error(line));

  const discoveryFile = serveDiscoveryPath();
  exitIfAnotherDaemonOwns(discoveryFile);

  const startedAt = new Date().toISOString();
  // Keyed by GAII, not by name: two owners on one daemon both have `concierge`, and a name-keyed
  // map gave the second one the first one's channel. A task for alice's concierge reaching bob's
  // runtime is the failure that keying prevents.
  const channels = new Map<string, AgentChannel>();
  const invokeChannels = new Map<string, InvokeChannel>();
  const enrolments = new EnrolmentHold();
  const stats = new DaemonStats();   // GET /local/stats, read by `aimeat connect tui`

  /**
   * Give ONE agent its channel and its tunnel. Extracted from the startup loop so the same code
   * path serves an agent that arrives later: enrolment calls this on a running daemon, and nothing
   * else has to be restarted or rebuilt. That is the whole point of the extraction — adding an
   * agent used to mean a restart, and a restart drops every other agent's socket.
   */
  /** One socket per node, shared by every identity on it. See ./tunnel-hub.ts. */
  const hubs = new TunnelHub();
  // Rewrites serve.json once it exists. A no-op until the startup write: an auth failure during startup must not call a function declared later.
  let identityChanged: () => void = () => { /* the startup write covers it */ };
  // `kept`: an identity that is given a NEW socket keeps its channel and its invoke queue (rehome).
  async function attachRegistered(entry: RegisteredAgent, kept?: AgentChannel): Promise<void> {
    const ch = kept ?? new AgentChannel(entry);
    ch.onActivity = (kind, item) => stats.record(entry, kind, item);
    channels.set(entry.gaii, ch);
    // Server-initiated invokes (Crew tab validate/try) queue here and are answered back over the
    // same socket. `tunnel` is assigned just below; the reply closure only runs after it exists.
    // Answered on whichever socket this identity ended up on, named so a shared one routes it.
    const inv = (kept && invokeChannels.get(entry.gaii)) || new InvokeChannel((id, ok, result) => ch.tunnel?.replyInvoke(id, ok, result, entry.gaii));
    invokeChannels.set(entry.gaii, inv);

    // THE WIRE THIS IDENTITY ENDS UP ON lives on the channel (`ch.forward`), filled in by whichever
    // branch below gets it a socket, and it is the ONLY way anything here talks to the node.
    //
    // It was a `let` in this function until 2026-09-04, and before that a `const` inside one branch:
    // `identity.onInvoke` closed over the `tunnel` declared in the NO-shared-socket branch, which
    // the shared path returns before reaching, so the binding sat in its temporal dead zone for the
    // daemon's life and every invoke threw `Cannot access 'tunnel' before initialization`. Enrolment
    // is an invoke, so the migration button failed for every agent on a shared socket — all of them,
    // since one-socket-per-node.
    //
    // It moved onto the channel because the REST proxy and the subscribe route, which are handlers
    // registered far below this function and could not see the `let` at all, each reached for
    // `ch.tunnel.forward()` instead and lost the stamp that says whose call it is. → pitfalls §43

    // What this identity needs from a socket, whichever socket it turns out to be. Built once and
    // handed either to the shared hub (as an attachment) or to a private client (as its options) —
    // the handlers are the same either way, which is the point: nothing below this line knows or
    // cares how many identities share the wire.
    const identity: TunnelIdentity = {
      gaii: entry.gaii,
      // Not getToken(): a v2 agent has no stored bearer, it has a key and mints a credential per
      // use. resolveToken answers for both kinds, so this line does not have to know which it is.
      getToken: () => resolveToken(entry.agent, entry.owner, entry.config.node_url),
      // When the node refuses the pinned credential, the tunnel drops this cache, mints once more and
      // re-attaches before it gives the identity up. For a stored bearer the next read is the same
      // string, and the tunnel gives up at once as before.
      forgetToken: () => forgetCachedToken(entry.agent, entry.owner),
      onInvoke: (frame) => {
        // The one capability the DAEMON answers itself rather than offering to a crew runtime:
        // taking on new agents. A crew cannot do it — it has no access to the keychain and no way
        // to add a tunnel — and queueing it would answer NO_HANDLER to an owner pressing a button.
        if (frame.capability === ENROL_CAPABILITY) {
          const id = frame.id;
          // One at a time: this one may be carried by an agent whose credential a running one replaces.
          const enrolment = enrolments.inTurn(() => handleEnrolOffer(frame.input, {
            // The identity whose socket carried this offer: the offer is checked against it (A9-2).
            receiver: entry,
            // Never `tunnel` directly: see the note above. A refusal naming the missing wire beats
            // a TDZ ReferenceError, which reaches the owner's button as a stack-trace phrase.
            forward: (m, p, o) => {
              if (!ch.forward) throw new Error('This agent has no connection to the node yet.');
              return ch.forward(m, p, { ...o, enrolment: true });
            },
            attach: (a) => attachNewAgent(a),
            version: freshness.stamp?.version ?? undefined,
          }), ENROLMENT_TURN_MAX_MS);
          // The agent this enrols may be served here already (a move to a key), on this socket or another.
          for (const t of new Set([...channels.values()].map(c => c.tunnel))) t?.holdVerdictsDuring(enrolment);
          void enrolment.then(r => { if (id) ch.tunnel?.replyInvoke(id, r.ok, r.result, entry.gaii); });
          return;
        }
        stats.record(entry, 'invoke', frame);
        inv.handleInvoke(frame);
      },
      onDeliver: (kind, payload, id) => {
        if (kind === 'task_assigned') ch.handleTask(payload, 'deliver');
        else if (kind === 'workspace.record') ch.handleRecord(payload);
        // A published crew definition: the runtime parked on records/wake reads its key and reloads.
        else if (kind === 'crew.def_updated') ch.handleRecord(payload, 'definition');
        else if (kind === 'dm.inbound') ch.handleDm(payload);
        // An inbound agent message, pushed when it is written (services/agent/message-push.ts).
        else if (kind === 'agent.message') ch.handleMessage(payload);
        else if (kind === 'task.cancelled') ch.handleCancelled(payload);
        // The owner allowed or stopped a program on the node: report again and act on the answer.
        else if (kind === 'connector.programs_decided') void reportPrograms(entry);
        // v2 turns and tasks, a mark on the agent's message: queued for the runtime (local-notices.ts).
        else if (!ch.handleNotice(kind, payload, id)) unhandledDelivery(kind, `${entry.agent}@${entry.owner}`);
      },
      // One frame, one wake (local-channel.ts handleBacklog).
      onBacklog: (backlog) => ch.handleBacklog(backlog),
      onConnect: (connectCount) => {
        // Per-socket subscriptions die with the old socket — re-send them after every (re)connect.
        ch.reconnects = connectCount;
        const subs = ch.getSubscriptions();
        if (subs.length) ch.tunnel?.subscribe(subs, entry.gaii);
        // Every connection tells the node what this machine may start for the agent, and picks up a
        // decision the owner made while it was away (../program-report.ts).
        if (connectCount > 1) void reportPrograms(entry);
      },
      onAuthFailure: (_message, reason) => {
        // Token died mid-session: fall back to direct fetch so already-running
        // tool calls fail with the node's own 401 (clear guidance) instead of
        // "Tunnel not connected".
        ch.transportMode = 'auth_failed';
        entry.client.setTransport(null);
        // The identity that OPENED the shared socket takes the socket with it, so every other
        // identity on it is given a new one (./tunnel-hub.ts rehome).
        const stopped = hubs.retire(entry);
        if (stopped) void rehome<RegisteredAgent, AgentChannel>(stopped, entry.gaii, registry.list(), g => channels.get(g), attachRegistered, (e, c) => c.tunnel?.subscribe(c.getSubscriptions(), e.gaii)).then(identityChanged);
        // The owner moved it to another connector, or deleted it on the node: either way it is not
        // this home's agent any more, and the node said so itself (../forget-agent.ts).
        forgetOnNodeWord(reason, entry.agent, entry.owner, () => detachAgent(entry.gaii), entry.gaii);
        identityChanged();
      },
    };

    // THE SHARED SOCKET FIRST. `attach` costs one frame on a connection that already exists, and
    // on the way it removes the restart: the tunnel set used to be built from the registry at
    // startup, so taking on a new agent meant restarting the daemon and briefly dropping every
    // other agent it served (measured 2026-08-31, 49 of them).
    const useShared = (joined: { client: ConnectTunnelClient; who?: string }): void => {
      ch.tunnel = joined.client;
      ch.transportMode = 'tunnel';
      // `joined.who` is what routes a frame to this identity on a socket someone else opened, and
      // it is undefined for the identity that opened it — which is why a call site that forgets the
      // stamp looks correct for exactly one agent out of however many share the socket.
      ch.forward = (m, pth, o) => joined.client.forward(m, pth, o ?? {}, joined.who);
      entry.client.setTransport({ request: (m, pth, o) => joined.client.forward(m, pth, o ?? {}, joined.who) });
      console.error(`[serve] ${entry.agent}@${entry.owner}: on the shared tunnel to ${entry.config.node_url} (${joined.client.identityCount()} identities, 1 socket)`);
    };
    const joined = await hubs.join(entry, identity);
    if (joined) { useShared(joined); return; }

    // NO SHARED SOCKET: an older node, or an attach the node refused. One socket for this identity,
    // exactly as before this change — the degradation is per agent and nobody else notices.
    const tunnel = new ConnectTunnelClient({
      nodeUrl: entry.config.node_url,
      // Its own identity, for the same reason the hub passes one: a frame for an identity this
      // socket does not hold must be dropped, never handed to these handlers by default.
      gaii: entry.gaii,
      getToken: identity.getToken,
      label: `tunnel:${displayName(entry)}`,
      onInvoke: identity.onInvoke,
      onDeliver: identity.onDeliver,
      onBacklog: identity.onBacklog,
      onConnect: identity.onConnect,
      onAuthFailure: identity.onAuthFailure,
    });

    const outcome = await tunnel.start();
    if (outcome === 'online') {
      ch.tunnel = tunnel;
      ch.transportMode = 'tunnel';
      // No stamp here, and that is right: this socket carries this identity and nobody else, so the
      // node reads every frame on it as this agent's own.
      ch.forward = (m, p, o) => tunnel.forward(m, p, o ?? {});
      entry.client.setTransport({ request: (m, p, o) => tunnel.forward(m, p, o ?? {}) });
      console.error(`[serve] ${entry.agent}@${entry.owner}: tunnel online — API + realtime delivery over one WS (no upstream polling)`);
    } else if (outcome === 'auth_failed') {
      ch.transportMode = 'auth_failed';
      // Guidance already printed by the tunnel client; do NOT start a poller —
      // it would hot-fail against the same dead credential.
    } else {
      ch.transportMode = 'direct';
      console.error(`[serve] ${entry.agent}@${entry.owner}: tunnel ${outcome} — degraded to direct HTTP + poll loop`);
      const poller = startPollerForAgent(entry);
      // 'unreachable' PASSES, so this agent goes back on the tunnel. It is what a refused credential
      // mint answers, and on 2026-10-31 a restart of 74 agents met the node's per-minute mint limit:
      // two were refused, and with nothing trying again they polled over direct HTTP for the daemon's
      // whole life while the other 72 were on the tunnel. 'unsupported' is a node without one.
      if (outcome === 'unreachable') rejoinLater(entry, ch, identity, useShared, poller);
    }
  }

  /**
   * Try the shared socket again after a wait that doubles (1, 2, 4 … 15 minutes), until this agent is
   * on it, has left this daemon, or got a transport some other way. On success the poll loop ends.
   */
  function rejoinLater(entry: RegisteredAgent, ch: AgentChannel, identity: TunnelIdentity, useShared: (j: { client: ConnectTunnelClient; who?: string }) => void, poller: PollerHandle, delayMs = TUNNEL_REJOIN_FIRST_MS): void {
    setTimeout(() => {
      if (channels.get(entry.gaii) !== ch || ch.transportMode !== 'direct') return;
      void hubs.join(entry, identity).then((joined) => {
        if (channels.get(entry.gaii) !== ch || ch.transportMode !== 'direct') return;
        if (!joined) { rejoinLater(entry, ch, identity, useShared, poller, Math.min(delayMs * 2, TUNNEL_REJOIN_MAX_MS)); return; }
        poller.stop();
        useShared(joined);
        // The record spaces it asked for while it had no socket go to the node now; until this they
        // were only kept on the channel, and a records agent would hear nothing.
        const subs = ch.getSubscriptions();
        if (subs.length) joined.client.subscribe(subs, entry.gaii);
        identityChanged();
      }, (err: unknown) => {
        console.error(`[serve] ${entry.agent}@${entry.owner}: rejoining the tunnel failed (${String(err)}); trying again later`);
        rejoinLater(entry, ch, identity, useShared, poller, Math.min(delayMs * 2, TUNNEL_REJOIN_MAX_MS));
      });
    }, delayMs).unref();
  }

  /**
   * An agent the owner has just created and the node has just credentialled. Registered and attached
   * on the running daemon: no restart, and nobody else's socket is touched.
   *
   * Its client is built with NO baked token on purpose. A v2 agent's credential is short-lived and
   * comes from resolveToken(); a token frozen into the client at construction would be the exact
   * thing this identity model removes, and it would go stale in an hour.
   */
  /**
   * Forget one identity: stop its tunnel and drop every per-agent map keyed by its GAII. Used when
   * the node has refused the credential we hold, so that the identity can be attached again with a
   * new one. Deliberately narrow — it touches nothing belonging to any other agent on this daemon.
   */
  function detachAgent(gaii: string): void {
    hubs.release(channels.get(gaii)?.tunnel, gaii);
    channels.delete(gaii);
    invokeChannels.delete(gaii);
    registry.remove(gaii);
  }

  async function attachNewAgent(a: { agent: string; owner: string; gaii: string; config: AimeatPerAgentConfig; heldCommands?: RegisteredAgent['heldCommands'] }): Promise<void> {
    // By GAII: another owner's agent of the same name is a different identity and must still attach.
    const already = registry.get(a.gaii);
    if (already) {
      // A LIVE entry has just been given a new key (a move to a key), and the node ended the credential
      // its socket identity stands on in the same write. It keeps its channel, its invoke queue and
      // its socket, and presents the new credential there. An agent on direct HTTP has no socket: its
      // next call reads the new credential by itself (../agent-key.ts resolveToken).
      //
      // A DEAD one is attached as new. Treating the two alike is what forced a daemon restart: delete
      // an agent and recreate it under the same name, and the daemon went on holding the deleted
      // agent's credential while the new one had nowhere to attach. `auth_failed` is the node's own
      // verdict, arrived at through the tunnel's auth_revoked; it is not a liveness guess, so an idle
      // or briefly disconnected agent never takes that branch.
      const live = channels.get(a.gaii);
      if (live && live.transportMode !== 'auth_failed') {
        const renewed = await live.tunnel?.renewCredential(a.gaii);
        console.error(`[serve] ${a.agent}@${a.owner}: already served, ${renewed ? 'now on its new credential' : 'and its next connection uses its new credential'}`);
        return;
      }
      console.error(`[serve] ${a.agent}@${a.owner}: replacing a credential the node has refused`);
      detachAgent(a.gaii);
    }
    const client = new AimeatClient(a.config.node_url, undefined, { agent: a.agent, owner: a.owner });
    // The commands the enrolment held back go with the entry, so the programs report names them as
    // waiting and the owner's decision acts on them (../enrolment.ts, ../program-report.ts).
    const entry: RegisteredAgent = { gaii: a.gaii, agent: a.agent, owner: a.owner, client, config: a.config, heldCommands: a.heldCommands ?? null };
    registry.add(entry);
    await attachRegistered(entry);
    void reportPrograms(entry);
    writeDiscovery();
    console.error(`[serve] ${a.agent}@${a.owner}: attached without a restart (${registry.size()} agents served)`);
  }

  // ── One tunnel client per agent, with graceful degradation ──
  for (const entry of registry.list()) {
    await attachRegistered(entry);
  }
  // Each agent's programs, once every agent is on its socket (../program-report.ts).
  for (const entry of registry.list()) void reportPrograms(entry);

  // ── Loopback HTTP server ──
  // Admission FIRST, before the body parser and every route: nothing below is reachable without a
  // loopback Host for this port, no Origin, and the secret this start writes into serve.json.
  const secret = newLoopbackSecret();
  const app = express();
  app.use(admitLoopbackCaller(secret));
  app.use(express.json({ limit: '25mb' }));
  registerLocalStats(app, stats, { startedAt, agents: () => registry.list(), channel: g => channels.get(g), mcpSessions: () => localMcp.sessions() });

  /**
   * Which identity this loopback call is for.
   *
   * `X-Aimeat-Agent` (or `?agent=`) may carry a BARE NAME, because that is what every existing
   * caller sends and nothing about them should have to change. The registry resolves it to one
   * identity when exactly one loaded agent has that name — every single-owner daemon, unchanged —
   * and REFUSES, naming both GAIIs, when two owners on this daemon share it. A caller that knows
   * exactly which it means may send the full GAII in the same header instead. A call that names no
   * agent gets the primary one of a single-owner daemon, and is refused with the identities when
   * agents of two owners are loaded.
   */
  const resolveAgent = (req: Request): RegisteredAgent => {
    const header = req.headers['x-aimeat-agent'];
    const q = req.query.agent;
    const identifier = (typeof header === 'string' && header)
      || (typeof q === 'string' && q)
      || undefined;
    // On /local/call the body's `agent_name` names the agent too, as the connector MCP documents it.
    // It was admitted and ignored, so a call meant for a narrow agent ran as the primary one
    // (secaudit 2026-12 p75, F-445ad4b39d). With no header it picks the agent; with a header that
    // names another agent the call is refused, because one of the two would be dropped in silence.
    const callPath = req.path.startsWith('/local/call/') ? decodeURIComponent(req.path.slice('/local/call/'.length)) : null;
    const bodyName = callPath ? routingAgentName(callPath, req.body) : undefined;
    if (!bodyName) return identifier ? registry.resolve(identifier) : registry.resolveUnnamed();
    const named = registry.resolve(bodyName);
    if (identifier) {
      const routed = registry.resolve(identifier);
      if (routed.gaii !== named.gaii) {
        throw new Error(`agent_name '${bodyName}' names ${named.gaii}, but this request is routed to ${routed.gaii} by X-Aimeat-Agent or ?agent=. Name one agent, or the same agent in both.`);
      }
    }
    return named;
  };

  // GET /local/invoke/next + POST /local/invoke/:id/result — the invoke surface (./local-invoke.ts).
  registerLocalInvokeRoutes(app, resolveAgent, invokeChannels);

  // ── Local MCP (Streamable HTTP): both MCP eras, admitted above (./local-mcp.ts) ──
  const localMcp = registerLocalMcp(app, { resolveAgent, buildMcp });

  // ── Push surface: long-poll fed by deliver/backlog (realtime, no spin) ──
  app.get('/local/tasks/next', async (req: Request, res: Response) => {
    // The wait is read BEFORE the agent is resolved, because a refusal is paced by it too — see
    // local-poll-guard.ts for why an instant 400 here is a hot loop.
    const waitMs = pollWaitMs(req);
    let entry: RegisteredAgent;
    try { entry = resolveAgent(req); }
    catch (err) { await refuseUnknownAgent(res, err, waitMs); return; }
    const item = await channels.get(entry.gaii)!.nextTask(waitMs);
    if (!item) { res.status(204).end(); return; }
    res.json({
      ok: true,
      data: { agent: entry.agent, owner: entry.owner, via: item.via, received_at: item.receivedAt, task: item.task },
    });
  });

  // Event long-poll for ecosystem (GEAI) sidecars + any synchronous language (connector profile §2.3).
  // Same per-principal push channel as /local/tasks/next, shaped as an event: an AIMEAT→ecosystem
  // deliver payload is the event envelope, so `kind` comes from its `event` field.
  app.get('/local/events/next', async (req: Request, res: Response) => {
    let entry: RegisteredAgent;
    try { entry = resolveAgent(req); }
    catch (err) {
      res.status(400).json({ ok: false, error: { code: 'UNKNOWN_PRINCIPAL', message: (err as Error).message } });
      return;
    }
    const rawWait = typeof req.query.wait === 'string' ? parseInt(req.query.wait, 10) : NaN;
    const waitMs = Math.min(Math.max(Number.isFinite(rawWait) ? rawWait : 25_000, 0), 120_000);
    const item = await channels.get(entry.gaii)!.nextTask(waitMs);
    if (!item) { res.status(204).end(); return; }
    const payload = item.task as Record<string, unknown> | undefined;
    res.json({
      ok: true,
      data: { principal: entry.agent, owner: entry.owner, via: item.via, received_at: item.receivedAt, kind: (payload?.event as string) ?? null, payload },
    });
  });

  // ── Workspace record push (P1): subscribe + long-poll, on a queue SEPARATE from tasks ──
  // POST /local/subscribe { spaces:[{organism_id, ws, space}] } — register record-push subscriptions
  // for this agent. The daemon forwards a `subscribe` frame over the tunnel now (if online) and holds
  // the list so it re-subscribes automatically on every reconnect.
  app.post('/local/subscribe', (req: Request, res: Response) => {
    let entry: RegisteredAgent;
    try { entry = resolveAgent(req); }
    catch (err) {
      res.status(400).json({ ok: false, error: { code: 'UNKNOWN_AGENT', message: (err as Error).message } });
      return;
    }
    const rawSpaces = Array.isArray((req.body as { spaces?: unknown })?.spaces) ? (req.body as { spaces: unknown[] }).spaces : [];
    const spaces: SpaceRef[] = [];
    for (const s of rawSpaces) {
      const r = s as Record<string, unknown>;
      if (typeof r?.organism_id === 'string' && typeof r?.ws === 'string' && typeof r?.space === 'string') {
        spaces.push({ organism_id: r.organism_id, ws: r.ws, space: r.space });
      }
    }
    const ch = channels.get(entry.gaii)!;
    ch.setSubscriptions(spaces);
    // The same omission as the REST proxy had, in the second place nobody looked: without the name
    // this registers the subscription under the socket's opener, so another agent's records would
    // wake this one. The reconnect path already passed `entry.gaii`, so the two disagreed and the
    // first reconnect silently corrected what the first subscribe got wrong. → pitfalls §43
    ch.tunnel?.subscribe(spaces, entry.gaii);
    res.json({ ok: true, data: { agent: entry.agent, subscribed: spaces.length, online: ch.transportMode === 'tunnel' } });
  });

  // GET /local/records/next?wait=ms[&agent=name] — long-poll for the next workspace record event.
  // Distinct from /local/tasks/next: a separate queue, so record wakes never intermix with real tasks.
  app.get('/local/records/next', async (req: Request, res: Response) => {
    const waitMs = pollWaitMs(req);
    let entry: RegisteredAgent;
    try { entry = resolveAgent(req); }
    catch (err) { await refuseUnknownAgent(res, err, waitMs); return; }
    const item = await channels.get(entry.gaii)!.nextRecord(waitMs);
    if (!item) { res.status(204).end(); return; }
    res.json({
      ok: true,
      data: { agent: entry.agent, owner: entry.owner, received_at: item.receivedAt, reconnects: channels.get(entry.gaii)!.reconnects, event: item.event },
    });
  });

  // GET /local/dm/next?wait=ms[&agent=name] — long-poll for the next federated-inbox `dm.inbound` wake.
  // Distinct queue from tasks + records (no intermixing). The wake carries a lightweight summary; read the
  // full body/attachments via aimeat_dm_thread(conversation_id) when the responder needs them.
  app.get('/local/dm/next', async (req: Request, res: Response) => {
    const waitMs = pollWaitMs(req);
    let entry: RegisteredAgent;
    try { entry = resolveAgent(req); }
    catch (err) { await refuseUnknownAgent(res, err, waitMs); return; }
    const item = await channels.get(entry.gaii)!.nextDm(waitMs);
    if (!item) { res.status(204).end(); return; }
    res.json({
      ok: true,
      data: { agent: entry.agent, owner: entry.owner, received_at: item.receivedAt, reconnects: channels.get(entry.gaii)!.reconnects, event: item.event },
    });
  });

  // GET /local/wake/next?wait=ms[&agent=name] — UNIFIED wake long-poll: resolves the instant ANY push
  // source (task / workspace-record / DM / message) arrives for this agent, or 204 after waitMs. Unlike
  // the per-queue /next endpoints it does NOT consume — it is a pure wake signal, so the woken daemon
  // then drains each queue (records/dm) and re-lists tasks/messages exactly as it does on a timeout.
  // This lets a multi-source agent (e.g. records+tasks like image-maker) wake on EVERY source instead of
  // only its single parked queue; older daemons keep using the per-queue endpoints, so this is additive.
  // `wake` says what woke it (local-channel.ts WakeReport): every delivery since the previous answer,
  // by kind, live or backlog, and how many were new to this daemon. A runtime that reads only `woke`
  // is unaffected by the field.
  app.get('/local/wake/next', async (req: Request, res: Response) => {
    const waitMs = pollWaitMs(req);
    let entry: RegisteredAgent;
    try { entry = resolveAgent(req); }
    catch (err) { await refuseUnknownAgent(res, err, waitMs); return; }
    const ch = channels.get(entry.gaii)!;
    const report = await ch.nextWakeReport(waitMs);
    if (!report) { res.status(204).end(); return; }
    res.json({ ok: true, data: { agent: entry.agent, owner: entry.owner, woke: true, wake: { ...report, reconnects: ch.reconnects } } });
  });

  // GET /local/cancelled?agent= — task ids the node has pushed as cancelled (P3). The daemon checks
  // this loopback set before a dispatch instead of scanning the owner-scoped `agents.cancel.*` memory.
  app.get('/local/cancelled', (req: Request, res: Response) => {
    let entry: RegisteredAgent;
    try { entry = resolveAgent(req); }
    catch (err) {
      res.status(400).json({ ok: false, error: { code: 'UNKNOWN_AGENT', message: (err as Error).message } });
      return;
    }
    res.json({ ok: true, data: { agent: entry.agent, cancelled: channels.get(entry.gaii)!.getCancelledIds() } });
  });

  // `POST /local/call/:tool`: the shell-callable tool dispatch over the tunnel (./local-call.ts).
  registerLocalCallRoute(app, resolveAgent);
  registerLocalNoticesRoute(app, resolveAgent, g => channels.get(g));
  registerLocalDepartedRoute(app, () => registry.list().filter(e => channels.get(e.gaii)?.transportMode !== 'auth_failed').map(e => e.gaii));

  app.get('/local/status', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      data: {
        pid: process.pid,
        started_at: startedAt,
        build: buildIdentity(freshness),   // which artifact is answering — see utils/build-stamp.ts
        // The SAME projection serve.json carries, and it has to stay the same: this is a second
        // copy of one shape, and when serve.json's `id` became the GAII it was documented to be,
        // this copy was missed and kept the bare name. Two owners' `concierge` were one id here.
        principals: registry.list().map(e => principalRow(e, channels.get(e.gaii))),
        agents: registry.list().map(e => ({
          agent: e.agent,
          gaii: e.gaii,
          owner: e.owner,
          node_url: e.config.node_url,
          transport: channels.get(e.gaii)!.transportMode,
          tunnel_status: statusOfIdentity(channels.get(e.gaii)),
          // Record-push: how many spaces the agent subscribed to, and the (re)connect count. A consumer
          // that sees `reconnects` increase between cycles does its one catch-up read (per-socket subs).
          subscriptions: channels.get(e.gaii)!.getSubscriptions().length,
          reconnects: channels.get(e.gaii)!.reconnects,
          // Server-initiated invokes queued or being worked on, and whether a runtime is collecting them.
          invokes_pending: invokeChannels.get(e.gaii)?.pendingCount() ?? 0,
          invoke_handler: invokeChannels.get(e.gaii)?.hasHandler() ?? false,
        })),
      },
    });
  });

  app.post('/local/shutdown', (_req: Request, res: Response) => {
    res.json({ ok: true, data: { stopping: true } });
    setTimeout(() => { void shutdown(0); }, 50);
  });

  // ── REST proxy: everything else under /v1 funnels into the tunnel ──
  app.all('/v1/*splat', async (req: Request, res: Response) => {
    let entry: RegisteredAgent;
    try { entry = resolveAgent(req); }
    catch (err) {
      res.status(400).json({ ok: false, error: { code: 'UNKNOWN_AGENT', message: (err as Error).message } });
      return;
    }
    const ch = channels.get(entry.gaii)!;

    const query: Record<string, string> = {};
    // `?agent=` is this daemon's routing parameter only when the header did not name the agent
    // (resolveAgent). With the header it is the route's own filter (GET /v1/ledger/usage?agent=), and
    // without it the node answered the sum of every agent.
    const routedByQuery = !req.headers['x-aimeat-agent'];
    for (const [k, v] of Object.entries(req.query)) {
      if (k === 'agent' && routedByQuery) continue;
      query[k] = Array.isArray(v) ? String(v[0]) : String(v);
    }
    const hasBody = req.method !== 'GET' && req.method !== 'HEAD'
      && req.body !== undefined && req.body !== null
      && (typeof req.body !== 'object' || Object.keys(req.body as object).length > 0);
    const body = hasBody ? req.body : undefined;
    const routeWait = routeWaitMs(req.path);

    try {
      // `ch.forward`, NEVER `ch.tunnel.forward`. This handler proxies for whichever agent the
      // request names, and on a shared socket a bare forward carries no name, so the node read
      // every one of these as the agent that opened the socket. Measured on a live 62-identity
      // fleet on 2026-09-04: `news-fetcher` asked for its own tasks, was refused as
      // `activity-reporter`, and was then served `activity-reporter`'s list when it asked for that
      // one. Reads misattributed, writes misattributed AND landed under the wrong agent — this
      // path carries `DELETE /v1/memory/…`. Found by crewaimeat-dev. → pitfalls §43
      // Over the tunnel only while THIS identity is on it. The socket stays online for the others
      // after one identity's credential is refused, and a call stamped with the refused identity is
      // then answered UNKNOWN_IDENTITY; the direct path below gives the node's own answer instead.
      if (ch.transportMode === 'tunnel' && ch.tunnel?.isOnline() && ch.forward) {
        // A model call (a crew's node_llm, a transcription) waits as long as its route allows; every
        // other call keeps the node's tunnel setting. The node grants the longer wait on those routes only.
        const r = await ch.forward(req.method, req.path, { query, body, ...(routeWait ? { timeoutMs: routeWait } : {}) });
        res.status(r.status).json(r.body);
        return;
      }
      // Degraded (or tunnel mid-reconnect): direct HTTP with the stored token.
      const url = new URL(entry.config.node_url.replace(/\/+$/, '') + req.path);
      for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
      const token = await resolveToken(entry.agent, entry.owner, entry.config.node_url);
      const held = token ? refusedCredential(token) : null;   // refused before: no request (L-3)
      if (held) { res.status(401).json(held); return; }
      const headers: Record<string, string> = { 'Content-Type': 'application/json', Connection: 'close' };
      if (token) headers['Authorization'] = `Bearer ${token}`;
      // Bounded in time and size. A model call keeps the limit the tunnel path gives it.
      const a = await proxyDirect(url, { method: req.method, headers, body: body !== undefined ? JSON.stringify(body) : undefined }, {
        timeoutMs: routeWait ?? PROXY_DIRECT_TIMEOUT_MS, maxBytes: PROXY_ANSWER_MAX_BYTES,
      });
      if (token && a.fromNode) noteCredentialAnswer(token, a.status, a.body);
      res.status(a.status).json(a.body);
    } catch (err) {
      res.status(502).json({ ok: false, error: { code: 'PROXY_ERROR', message: (err as Error).message } });
    }
  });

  // ── Start, write discovery, wire shutdown ──
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = (server.address() as { port: number }).port;

  const writeDiscovery = (): void => {
    const doc = buildDiscoveryDoc(port, startedAt, registry.list(), gaii => channels.get(gaii)!.transportMode, secret);
    writeDiscoveryFile(discoveryFile, doc);
  };
  writeDiscovery(); identityChanged = writeDiscovery;
  // Every exit path removes the file, not only shutdown(): an uncaught error or a process.exit from
  // anywhere else left it naming a dead pid and a free port (secaudit 2026-12 p74, lead 173).
  process.once('exit', () => removeDiscoveryFileIfOurs(discoveryFile));

  let shuttingDown = false;
  async function shutdown(code: number): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    try { if (existsSync(discoveryFile)) unlinkSync(discoveryFile); } catch (err) { logger.warn('shutdown: best effort', { error: String(err) }); }
    for (const ch of channels.values()) {
      ch.drainWaiters();
      invokeChannels.get(ch.entry.gaii)?.drainWaiters();
      try { await ch.tunnel?.close(); } catch (err) { logger.warn('shutdown: ignore', { error: String(err) }); }
    }
    await new Promise<void>((resolve) => {
      const t = setTimeout(() => resolve(), 1_000);
      server.close(() => { clearTimeout(t); resolve(); });
    });
    process.exit(code);
  }
  process.on('SIGINT', () => { void shutdown(0); });
  process.on('SIGTERM', () => { void shutdown(0); });

  const tunnelCount = [...channels.values()].filter(c => c.transportMode === 'tunnel').length;
  const summary = registry.list()
    .map(e => `${e.agent}@${e.owner} [${channels.get(e.gaii)!.transportMode}]`)
    .join(', ');
  console.error(`AIMEAT serve daemon listening on http://127.0.0.1:${port} (MCP: /v1/mcp, proxy: /v1/*, tool-call: /local/call/:tool, push: /local/tasks/next, wake: /local/wake/next)`);
  console.error(`[serve] discovery: ${discoveryFile}`);
  console.error(`[serve] ${registry.size()} agent(s): ${summary} — ${tunnelCount} over tunnel`);
}
