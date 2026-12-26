/**
 * @file cli/connect/mcp/local-discovery.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description `serve.json` — the file a serve daemon writes so its own clients can find it: which
 *   port it listens on, which pid holds it, which identities it is serving, and the secret every
 *   request to it must present.
 *
 *   PURE EXTRACTION from local-server.ts, which passed the 800-line cap. Its own unit: this is a
 *   CONTRACT with other processes, read by crew runtimes and sidecars that never import the daemon,
 *   and its schema version moves for reasons that have nothing to do with how the daemon is built.
 *   Nothing changed in the move; local-server.ts re-exports every name so no importer notices.
 *
 * @structure SERVE_DISCOVERY_SCHEMA_VERSION · ServeDiscoveryAgent · ServeDiscoveryPrincipal ·
 *   ServeDiscovery · serveDiscoveryPath() · pidAlive() · readLiveDiscovery() ·
 *   exitIfAnotherDaemonOwns() · buildDiscoveryDoc() · writeDiscoveryFile()
 * @usage import { serveDiscoveryPath, type ServeDiscovery } from './local-discovery.js';
 * @version-history
 *   v1.5.0 — 2026-12-26 — readLiveDiscovery() (and the TUI, through pidAliveAsThisUser()) takes a pid that answers EPERM as no daemon of this user,
 *     so a caller sends no secret and no call to a port when another user's process holds the
 *     recorded pid (secaudit 2026-12 p74, F-c208855c23). removeDiscoveryFileIfOurs() for the daemon's
 *     exit listener (lead 173). exitIfAnotherDaemonOwns and pidAlive are unchanged.
 *   v1.4.0 — 2026-12-21 — An `agents[]` row of the computer's connector anchor carries `anchor: true`,
 *     from its per-agent config, so a local runtime never starts, lists or retires it as an agent
 *     (crewfive recommendation 09). Other rows are unchanged.
 *   v1.3.3 — 2026-10-09 — writeDiscoveryFile prepares the home first: 0700 and a .gitignore of `*`
 *     (cli/connect/home-dir.ts; secrets audit 2026-10-09, S4).
 *   v1.3.2 — 2026-09-29 — The note on schema 3 says that from 3.20.0 a request that sends no secret
 *     gets 401. No code change.
 *   v1.3.1 — 2026-09-26 — The note on schema 3 says from which release the daemon refuses a request
 *     that sends no secret. No code change.
 *   v1.3.0 — 2026-09-24 — `readLiveDiscovery()`: the running daemon, for a local program that calls
 *     it (`aimeat connect call` goes through it when it serves the agent; L-3).
 *   v1.2.0 — 2026-09-24 — Schema 3: the file carries `secret`, which every request to the daemon must
 *     present (./local-admission.ts), and it is written readable by its owner only where the OS
 *     supports modes. Secaudit 2026-09, A9-1.
 *   v1.1.0 — 2026-09-07 — The two operations ON the file follow the file's own contract here:
 *     refusing to start when a live pid still owns it, and the atomic write. Pure extraction from
 *     local-server.ts, which passed the cap again; nothing changed but where the lines live.
 *   v1.0.0 — 2026-09-03 — Extracted from local-server.ts (max-file-lines).
 */
import { join } from 'node:path';
import { writeFileSync, renameSync, existsSync, readFileSync, chmodSync, unlinkSync } from 'node:fs';
import { getConfigDir } from '../config.js';
import { prepareConnectorHome } from '../home-dir.js';

/**
 * 3 since 2026-09-24: the file carries `secret`, which every request to the daemon presents. From
 * aimeat 3.20.0 the daemon refuses a request that sends none with 401 (./local-admission.ts).
 * Secaudit 2026-09, A9-1.
 *
 * 2 since 2026-09-01: `principals[].id` is the GAII it was always documented to be (it carried the
 * bare agent name instead), and every `agents[]` row gained a `gaii`. Two owners with one agent
 * name were one indistinguishable row before that, so the file described a daemon that does not
 * exist.
 */
export const SERVE_DISCOVERY_SCHEMA_VERSION = 3;

export interface ServeDiscoveryAgent {
  /** The bare name, kept for sidecars that read it. Not unique across owners — use `gaii`. */
  agent: string;
  /** `agent#owner@node`. The identity, and what tells two owners' `concierge` apart. */
  gaii: string;
  owner: string;
  node_url: string;
  /** How this agent's API calls reach the node right now. */
  transport: 'tunnel' | 'direct' | 'auth_failed';
  /**
   * Present, and true, only on the computer's connector anchor: it holds the connection, takes on
   * approved agents and reads the owner's agent list, and does no work. Never start it as a worker.
   */
  anchor?: true;
}

/**
 * Neutral principal entry (connector profile §2.1) — covers both agent (GAII) and ecosystem (GEAI)
 * principals. `id` is the full identity (`agent#owner@node` or `eco:{app}#{owner}@{node}`).
 */
export interface ServeDiscoveryPrincipal {
  type: 'agent' | 'ecosystem';
  id: string;
  owner: string;
  node_url: string;
  transport: 'tunnel' | 'direct' | 'auth_failed';
}

export interface ServeDiscovery {
  schema_version: number;
  port: number;
  pid: number;
  /**
   * What every request to this daemon presents, as `Authorization: Bearer <secret>`. Made fresh at
   * each start, so a client reads it from here together with the port. A credential: the file is
   * written readable by its owner only.
   */
  secret: string;
  /** Neutral principal list (agents + ecosystem apps). Prefer this over `agents`. */
  principals: ServeDiscoveryPrincipal[];
  /** Transitional alias of the agent-typed principals — kept so existing sidecars keep working. */
  agents: ServeDiscoveryAgent[];
  started_at: string;
}

export function serveDiscoveryPath(): string {
  return join(getConfigDir(), 'serve.json');
}

/** Is the pid recorded in an existing discovery file still alive? */
export function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM'; }
}

/**
 * Is the pid a live process of THIS operating-system user? EPERM means a process of another user
 * holds the number, and the daemon a caller sends its secret and its call to runs as the same user
 * as the caller (its home is 0700). pidAlive() counts EPERM as alive, which is right for refusing to
 * start a second daemon, and wrong here: after a crash the recorded pid could be reused by another
 * user's process while that user listens on the recorded port (secaudit 2026-12 p74, F-c208855c23).
 */
export function pidAliveAsThisUser(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  // eslint-disable-next-line aimeat/no-silent-catch -- the exception IS the answer: no such process, or not this user's
  catch { return false; }
}

/**
 * Remove serve.json when it still names this process. Called on the daemon's last exit path
 * (`process.on('exit')`): an uncaught error or a process.exit from anywhere else left the file, and a
 * stale file with a live-looking pid is what a caller then trusts (secaudit 2026-12 p74, lead 173).
 * Synchronous, because an exit listener cannot wait. A file another daemon wrote is left alone.
 */
export function removeDiscoveryFileIfOurs(discoveryFile: string): void {
  try {
    if (!existsSync(discoveryFile)) return;
    const doc = JSON.parse(readFileSync(discoveryFile, 'utf-8')) as Partial<ServeDiscovery>;
    if (doc.pid === process.pid) unlinkSync(discoveryFile);
  // eslint-disable-next-line aimeat/no-silent-catch -- at exit nothing can be reported; the next start overwrites a dead pid's file
  } catch { /* see above */ }
}

/**
 * The daemon this home's serve.json names, when its pid is alive as a process of this user and the
 * file carries a secret (schema 3 and later); null otherwise. For a local program that calls the
 * daemon; the caller then goes to the node itself.
 */
export function readLiveDiscovery(discoveryFile = serveDiscoveryPath()): ServeDiscovery | null {
  if (!existsSync(discoveryFile)) return null;
  let doc: ServeDiscovery | null = null;
  try {
    doc = JSON.parse(readFileSync(discoveryFile, 'utf-8')) as ServeDiscovery;
  } catch (err) {
    // A hand-edited or foreign file names no daemon the caller can use; it goes to the node instead.
    console.error(`[connect] ${discoveryFile} could not be read (${String(err)}); not using the serve daemon`);
  }
  if (!doc?.pid || !pidAliveAsThisUser(doc.pid) || typeof doc.secret !== 'string' || !doc.secret || !Array.isArray(doc.agents)) return null;
  return doc;
}

/**
 * A live daemon OWNS this file; a dead pid's is overwritten. Exits the process when somebody else
 * still holds it, because two daemons on one home would race for the same port record and the
 * second one's clients would be told to talk to a port that is not its own.
 */
export function exitIfAnotherDaemonOwns(discoveryFile: string): void {
  if (!existsSync(discoveryFile)) return;
  try {
    const prev = JSON.parse(readFileSync(discoveryFile, 'utf-8')) as ServeDiscovery;
    if (prev.pid && prev.pid !== process.pid && pidAlive(prev.pid)) {
      console.error(`Another serve daemon appears to be running (pid ${prev.pid}, port ${prev.port}).`);
      console.error(`Stop it first, or delete ${discoveryFile} if it is stale.`);
      process.exit(1);
    }
  // eslint-disable-next-line aimeat/no-silent-catch -- unreadable file — treat as stale and overwrite
  } catch { /* unreadable file — treat as stale and overwrite */ }
}

/**
 * What this file needs to know about one served identity. Structural on purpose: `RegisteredAgent`
 * satisfies it, and stating it this way keeps the contract module free of the daemon's registry.
 */
export interface DiscoverySource {
  agent: string;
  gaii: string;
  owner: string;
  config: { node_url: string; anchor?: boolean };
}

/**
 * The document, from the identities a daemon is serving. `transportOf` is asked per identity rather
 * than read from a map here, because on a shared socket an identity's transport is its own and not
 * its socket's — the distinction that made a deleted agent read `online` until 2026-09-03.
 */
export function buildDiscoveryDoc(
  port: number,
  startedAt: string,
  entries: DiscoverySource[],
  transportOf: (gaii: string) => ServeDiscoveryAgent['transport'],
  secret: string,
): ServeDiscovery {
  return {
    schema_version: SERVE_DISCOVERY_SCHEMA_VERSION,
    port,
    pid: process.pid,
    secret,
    started_at: startedAt,
    // Neutral principal list — an `eco:`-prefixed id is type 'ecosystem', else 'agent'.
    principals: entries.map(e => ({
      type: e.agent.startsWith('eco:') ? 'ecosystem' as const : 'agent' as const,
      // The FULL identity, which is what this field has always said it was. It carried the bare
      // name, so two owners' `concierge` were one row and the file described a daemon that does
      // not exist.
      id: e.gaii,
      owner: e.owner,
      node_url: e.config.node_url,
      transport: transportOf(e.gaii),
    })),
    // Transitional alias (agent-typed only) for sidecars that still read `agents`.
    agents: entries.filter(e => !e.agent.startsWith('eco:')).map(e => ({
      agent: e.agent,
      gaii: e.gaii,
      owner: e.owner,
      node_url: e.config.node_url,
      transport: transportOf(e.gaii),
      ...(e.config.anchor === true ? { anchor: true as const } : {}),
    })),
  };
}

/**
 * Write it whole or not at all: a reader must never catch this file half-written.
 *
 * Owner-only, because it holds the daemon's secret. `mode` applies only when a file is created, so
 * the temporary file is also chmod-ed in case one was left from an earlier write. Windows keeps the
 * mode bits it cannot express and relies on the ACL of the connector home instead.
 */
export function writeDiscoveryFile(discoveryFile: string, doc: ServeDiscovery): void {
  // 0700 and a .gitignore of `*`, so the project's git never sees the daemon's secret (home-dir.ts).
  prepareConnectorHome(getConfigDir());
  const tmp = `${discoveryFile}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(doc, null, 2), { encoding: 'utf-8', mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, discoveryFile); // atomic replace on the same volume
}
