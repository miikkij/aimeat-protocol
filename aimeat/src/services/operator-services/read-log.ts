/**
 * @file src/services/operator-services/read-log.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The line on a person's own feed when an operator service's agent read their data with
 *   memory:read-as-owner: which service, which agent, and which key or how many keys.
 *
 *   WHAT IS A READ. A record of the person (or of another of their agents) that a call gave the agent
 *   while the agent reads as the owner. The agent's own records and public records are not listed: the
 *   word opened neither. A person's OWN agent writes nothing here, whatever words it holds; whether an
 *   agent is a service's is asked of the ledger (./agent-check.ts serviceLineOf), never of its name.
 *
 *   ONE LINE PER CALL. The reads of one HTTP request and one MCP tool are one call. A call that gave
 *   one record names its key; a list or a search says how many and names NAMED_KEYS of them. Outside a
 *   request (a pulse, a queued AI job) each read is its own call.
 *
 *   HOW THE LOG STAYS BOUNDED. An agent at the node's ordinary rate limit makes hundreds of calls a
 *   minute, so per agent and WINDOW_MS (ten minutes): the first LINES_PER_WINDOW different calls write a
 *   line each at once; the same call again is counted and written as one line at the end of the window;
 *   what is past the first lines is one line together. That is at most 2 * LINES_PER_WINDOW + 1 lines in
 *   ten minutes, and no read is left out of the counts. In the feed the kind holds a fifth of the window
 *   (services/account/events.ts), so it never pushes the account's other events out; older lines are in
 *   the archive the feed already has.
 *
 *   BUFFERED, as services/ai-standing/use.ts is: a call never waits on this and a failed write never
 *   fails a call. A process that is killed loses at most the counts of the open windows; a normal stop
 *   writes them.
 * @structure SERVICE_READ_KIND · ReadRow · noteServiceRead(principal, rows) · flushServiceReads(all?) ·
 *   holdServiceReadsForErasure(account) · initServiceReadLog(storage, config) · shutdownServiceReadLog()
 * @usage if (readsAll) noteServiceRead(caller.principal, shownRecords);
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review, item 49.5).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { AccountEventKind } from '../../storage/types/account-events.js';
import { recordAccountEvent } from '../account/events.js';
import { agentPageUrl } from '../permission-ask.js';
import { ownerGhiiOf, parseGAII } from '../../utils/gaii.js';
import { currentCall, currentRequestId } from '../../utils/request-context.js';
import { logger } from '../../utils/logger.js';
import { ErasureHolds, type ErasedAccount } from '../erasure/holds.js';
import { serviceLineOf } from '../operator-services-record/agent-check.js';

/** The account event kind of the line (storage/types/account-events.ts). */
export const SERVICE_READ_KIND: AccountEventKind = 'service_read_entries';

/** The repeats of one agent are counted over this long and written once. */
const WINDOW_MS = 10 * 60_000;
/** The different calls of one agent that get a line of their own in one window. */
const LINES_PER_WINDOW = 20;
/** The keys a line of a list or a search names. */
const NAMED_KEYS = 3;
/** How soon after a call its line is written. */
const WRITE_DELAY_MS = 5_000;
/** How often the ended windows are looked for. */
const FLUSH_INTERVAL_MS = 60_000;
/** The distinct keys counted for one line; a larger answer says this many and more. */
const MAX_KEYS = 10_000;
/** The agents with waiting calls at once; more are dropped and logged. */
const MAX_AGENTS = 5_000;

/** What of a record the line needs. Without `ownerGaii` the caller has already left the agent's own out. */
export interface ReadRow { key: string; ownerGaii?: string; visibility?: string }

/** One call, or several folded into one line. */
interface Reads { keys: Set<string>; times: number; call: string; at: string }
interface Service { id: string }
interface Waiting { service: Promise<Service | null>; calls: Map<string, Reads> }
interface Window { service: Service; since: number; lines: number; repeats: Map<string, Reads | null>; rest: Reads | null }

// process-local: the storage this process writes the lines with, bound at start.
let storageRef: Storage | null = null;
// process-local: the config this process reads service names and page links from, bound at start.
let configRef: AimeatConfig | null = null;
// process-local: each process writes the reads its own requests made.
let timer: ReturnType<typeof setInterval> | null = null;
// process-local: the write of this process's first waiting call.
let soon: ReturnType<typeof setTimeout> | null = null;
// process-local: this process's write in progress, so an erasure waits for it.
let inFlight: Promise<void> | null = null;
/** Agent GAII → its calls since the last write. */
// process-local: the calls this process served; a kill before the write loses at most five seconds of them.
let waiting = new Map<string, Waiting>();
/** Agent GAII → the window its lines are counted in. */
// process-local: with two processes an agent has two windows, so at most twice the lines.
const windows = new Map<string, Window>();
let unnamed = 0; // process-local: tells apart the reads made outside a request.
/** The accounts whose erasure runs now: their data's reads are not noted. */
const erasing = new ErasureHolds();

function addKeys(into: Set<string>, keys: Iterable<string>): void {
  for (const k of keys) { if (into.size >= MAX_KEYS) return; into.add(k); }
}

/** Is `gaii` a service's agent now? Asked while the call runs, so a service removed right after still gets its line. */
async function serviceOf(storage: Storage, config: AimeatConfig, gaii: string): Promise<Service | null> {
  try {
    const line = await serviceLineOf(storage, config, gaii);
    return line ? { id: line.id } : null;
  } catch (err) {
    logger.warn('[operator-services] could not tell whether a reader is a service\'s agent', { gaii, error: String(err) });
    return null;
  }
}

/**
 * Note that the call running now gave `principal` these records while it reads as the owner. Call it
 * only then, with the records of the answer. Synchronous, never throws, never waits. A principal that
 * is not an agent (the person, an app grant) writes nothing.
 */
export function noteServiceRead(principal: string, rows: readonly ReadRow[]): void {
  try {
    if (!storageRef || !configRef || rows.length === 0 || !parseGAII(principal) || erasing.covers(principal)) return;
    const keys = rows.filter((r) => r.ownerGaii !== principal && r.visibility !== 'public').map((r) => r.key);
    if (keys.length === 0) return;
    let agent = waiting.get(principal);
    if (!agent) {
      if (waiting.size >= MAX_AGENTS) {
        logger.warn('[operator-services] the read buffer is full; a read was not written to the feed', { principal });
        return;
      }
      agent = { service: serviceOf(storageRef, configRef, principal), calls: new Map() };
      waiting.set(principal, agent);
    }
    const call = currentCall().slice(0, 200);
    const request = currentRequestId();
    const id = request ? `${request}|${call}` : `-${++unnamed}`;
    const open = agent.calls.get(id);
    if (open) addKeys(open.keys, keys);
    else {
      const fresh: Reads = { keys: new Set(), times: 1, call, at: new Date().toISOString() };
      addKeys(fresh.keys, keys);
      agent.calls.set(id, fresh);
    }
    if (!soon && timer) {
      soon = setTimeout(() => { soon = null; void flushServiceReads(); }, WRITE_DELAY_MS);
      soon.unref?.();
    }
  } catch (err) {
    logger.warn('[operator-services] a read could not be noted', { principal, error: String(err) });
  }
}

/** Two calls that gave the same records are the same read, however they were made. */
const signatureOf = (r: Reads): string => [...r.keys].sort().join('\u0000');

function fold(into: Reads | null, more: Reads): Reads {
  if (!into) return { ...more, keys: new Set(more.keys) };
  addKeys(into.keys, more.keys);
  into.times += more.times;
  into.at = more.at;
  if (into.call !== more.call) into.call = '';
  return into;
}

async function writeLine(gaii: string, service: Service, reads: Reads): Promise<void> {
  const ownerGhii = ownerGhiiOf(gaii);
  if (erasing.covers(ownerGhii)) return;
  const name = parseGAII(gaii)?.agent ?? gaii;
  const keys = [...reads.keys];
  await recordAccountEvent(storageRef!, {
    ownerGhii, kind: SERVICE_READ_KIND, actorGaii: gaii, at: reads.at, subject: service.id,
    link: configRef ? agentPageUrl(configRef.baseUrl, name) : '',
    data: {
      service: service.id,
      service_name: (configRef?.operatorServices ?? []).find((e) => e.id === service.id)?.display_name ?? service.id,
      name,
      ...(keys.length === 1 ? { key: keys[0] } : { keys: keys.slice(0, NAMED_KEYS).join(', ') }),
      count: String(keys.length), times: String(reads.times), call: reads.call,
    },
  }, configRef ?? undefined);
}

/** The lines the calls of one agent write now; the repeats and the rest wait in its window. */
function linesNow(gaii: string, service: Service, calls: Iterable<Reads>): Reads[] {
  let w = windows.get(gaii);
  if (!w) { w = { service, since: Date.now(), lines: 0, repeats: new Map(), rest: null }; windows.set(gaii, w); }
  const out: Reads[] = [];
  for (const reads of calls) {
    const sig = signatureOf(reads);
    if (w.repeats.has(sig)) w.repeats.set(sig, fold(w.repeats.get(sig) ?? null, reads));
    else if (w.lines < LINES_PER_WINDOW) { w.lines += 1; w.repeats.set(sig, null); out.push(reads); }
    else w.rest = fold(w.rest, reads);
  }
  return out;
}

/** Write the waiting calls, and the counts of the windows that ended (`all`: of every window). */
export async function flushServiceReads(all = false): Promise<void> {
  while (inFlight) await inFlight;
  if (!storageRef || (waiting.size === 0 && windows.size === 0)) return;
  const batch = waiting;
  waiting = new Map();
  inFlight = (async () => {
    for (const [gaii, agent] of batch) {
      const service = await agent.service;
      if (!service || erasing.covers(gaii)) continue;
      for (const reads of linesNow(gaii, service, agent.calls.values())) await writeLine(gaii, service, reads);
    }
    for (const [gaii, w] of [...windows]) {
      if (!all && Date.now() - w.since < WINDOW_MS) continue;
      windows.delete(gaii);
      for (const reads of [...w.repeats.values(), w.rest]) if (reads) await writeLine(gaii, w.service, reads);
    }
  })().catch((err) => { logger.warn('[operator-services] the reads could not be written to the feed', { error: String(err) }); });
  try { await inFlight; } finally { inFlight = null; }
}

/**
 * An account erasure: drop the account's waiting reads and counts, wait for a write in progress, and
 * note none until the returned release is called (services/owner/internal/erasure-holds.ts).
 */
export async function holdServiceReadsForErasure(account: ErasedAccount): Promise<() => void> {
  const release = erasing.hold(account);
  while (inFlight) await inFlight;
  for (const map of [waiting, windows]) {
    for (const gaii of [...map.keys()]) if (ErasureHolds.isOf(gaii, account)) map.delete(gaii);
  }
  return release;
}

/** Arm the buffer and its timer (server-bootstrap/process-buffers.ts). */
export function initServiceReadLog(storage: Storage, config: AimeatConfig): void {
  storageRef = storage;
  configRef = config;
  if (timer) clearInterval(timer);
  timer = setInterval(() => { void flushServiceReads(); }, FLUSH_INTERVAL_MS);
  timer.unref?.();
}

/** Write what waits, the open windows included, and stop the timer (shutdown, tests). */
export async function shutdownServiceReadLog(): Promise<void> {
  if (timer) { clearInterval(timer); timer = null; }
  if (soon) { clearTimeout(soon); soon = null; }
  await flushServiceReads(true);
}
