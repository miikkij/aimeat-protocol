/**
 * @file task-runner.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Subprocess-based task runner for AIMEAT connector agents that
 *   are configured with a `runner` block in their per-agent config. When a
 *   queued task arrives for such an agent, the connector launches the
 *   configured executable as a subprocess, passes the task prompt + id + token
 *   via env vars, captures stdout (or a file), and posts the result back as
 *   `task_complete` (or `task_fail` on non-zero exit).
 *
 *   The subprocess is treated as a black box. Internal noise (CrewAI agent
 *   chatter, intermediate LLM calls) is intentionally NOT surfaced to AIMEAT;
 *   only the final deliverable shows up on the task. Subprocesses that want
 *   richer integration can call back to AIMEAT themselves via
 *   `aimeat connect call <tool> --agent <name> --json '{...}'`: the runner sets
 *   AIMEAT_HOME to this connector home, so that command reaches this daemon and
 *   a current credential for as long as the task runs. The token env var is the
 *   credential at launch, asked for then, and it ends with its own expiry.
 *
 *   SECURITY: `runner.command` is exec'd verbatim. Same foot-gun as
 *   `wake.command` in wakeup.ts. Trust your own ~/.aimeat/ contents.
 *
 * @structure
 *   - `isRunner(agent)` -- does this agent have runner config?
 *   - `launchTaskRunner(agent, task)` -- spawn subprocess, capture output, post result
 *   - In-flight task tracking prevents the same task being launched twice while
 *     the previous subprocess is still alive.
 *   - `postToNode()` -- one POST whose envelope is read; retried with backoff while the tunnel is
 *     down (a thrown error, 503 TUNNEL_DISCONNECTED or 504 TUNNEL_TIMEOUT), a bounded number of times
 *   - `keepResult()` -- a result the node never took is written to
 *     <connector home>/runner-results/<owner>/<agent>/<task id>.json
 *
 * @version-history
 *   v1.3.0 -- 2026-12-26 -- buildPrompt is exported and takes the agent's GAII: a task whose writer
 *     (`createdBy`, or a commerce order's `buyer`) is not of the agent's own account gets one first line
 *     that names the writer; the rest of the prompt is unchanged, and an owner-written task gets the
 *     prompt of before. The child read a buyer's order as its owner's instruction (security review U7,
 *     decision 4).
 *   v1.2.0 -- 2026-10-16 -- completeTask, failTask and postEvent read the envelope client.post
 *     returns and print the node's code and message when it is not ok; "done" is printed only after
 *     the node accepted the completion. A completion or failure sent while the tunnel is down is
 *     retried with backoff (RUNNER_POST_RETRY), and a result the node never took is kept in a file in
 *     the connector home, whose path is printed. They read no answer before, so a refused completion
 *     (409 INVALID_STATE) or one sent during a reconnect was dropped after "done" (QA audit E5-02).
 *   v1.0.0 -- 2026-05-29 -- Initial subprocess task runner
 *   v1.1.0 -- 2026-09-24 -- The child gets a CURRENT credential, asked for at launch (a key mints),
 *     not the one the daemon's client was built with, which for an agent moved onto a key was the
 *     stray stored bearer; and AIMEAT_HOME, so its own `aimeat connect call` reaches this daemon
 *     (production refusal log L-3).
 *   v1.2.1 -- 2026-10-27 -- On Windows with AIMEAT_HOME set and no runner.cwd, a bare runner command
 *     that the working directory and PATH both hold runs the PATH program (command-path.ts;
 *     secaudit2026oct26, commandHash:home-bound-not-resolution-directory).
 */
import { spawn } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { RegisteredAgent } from './agent-registry.js';
import { resolveToken } from './agent-key.js';
import { getConfigDir } from './config.js';
import { pathPreferredProgram } from './command-path.js';
import { logger } from '../../utils/logger.js';
import { isSameOwner, ownerGhiiOf } from '../../utils/gaii.js';
import { writePrivateFile, ensurePrivateDir } from '../../utils/private-file.js';

const SUMMARY_MAX_BYTES = 64 * 1024;
const STDERR_MAX_BYTES = 8 * 1024;
const HEARTBEAT_INTERVAL_MS = 5 * 60 * 1000;
const DEFAULT_TIMEOUT_SECONDS = 3600;

// Keyed by GAII, not by name: two owners on one daemon both have `concierge`, and a name-keyed
// set is one dedup window shared by two identities.
const inFlight = new Map<string, Set<string>>(); // gaii -> Set<taskId>

function markInFlight(gaii: string, taskId: string): boolean {
  if (!inFlight.has(gaii)) inFlight.set(gaii, new Set());
  const set = inFlight.get(gaii)!;
  if (set.has(taskId)) return false;
  set.add(taskId);
  return true;
}

function clearInFlight(gaii: string, taskId: string): void {
  inFlight.get(gaii)?.delete(taskId);
}

export function isRunner(agent: RegisteredAgent): boolean {
  return !!agent.config.runner?.command;
}

export interface TaskRunnerInput {
  id: string;
  title?: string;
  description?: string;
  /** The task record's `createdBy`: the principal that wrote the task, as the node recorded it. */
  createdBy?: string | null;
  /** The task record's `scope`. A commerce order names its buyer here and records no `createdBy`. */
  scope?: unknown;
}

/** One line of at most 200 characters: control and line-separator characters become one space. */
function oneLine(value: string): string {
  const spaced = Array.from(value, ch => {
    const c = ch.codePointAt(0) ?? 0;
    return c < 0x20 || c === 0x7f || c === 0x2028 || c === 0x2029 ? ' ' : ch;
  }).join('');
  return spaced.replace(/\s+/g, ' ').trim().slice(0, 200);
}

/**
 * The writer of a task: its `createdBy`, or for a commerce order (scope `kind` = `commerce-order`)
 * the scope's `buyer`, because the order path (commerce/fulfillment.ts) records the buyer there and
 * no `createdBy`. Null when the record names no writer.
 */
function taskWriter(task: TaskRunnerInput): string | null {
  if (typeof task.createdBy === 'string' && task.createdBy.trim()) return oneLine(task.createdBy);
  if (!Array.isArray(task.scope)) return null;
  const entry = (name: string): unknown =>
    (task.scope as unknown[]).find(e => !!e && typeof e === 'object' && (e as { name?: unknown }).name === name);
  const kind = entry('kind') as { value?: unknown } | undefined;
  if (kind?.value !== 'commerce-order') return null;
  const buyer = (entry('buyer') as { value?: unknown } | undefined)?.value;
  return typeof buyer === 'string' && buyer.trim() ? oneLine(buyer) : null;
}

/**
 * The prompt the child process gets. When the task's writer is not of the agent's own account (a
 * buyer who ordered the work, an agent or person of another account, the same name on another node),
 * the prompt starts with one line that names the writer; the rest is the prompt of before, byte for
 * byte. A task the owner or one of the owner's agents wrote gives the prompt of before (security
 * review U7, decision 4).
 */
export function buildPrompt(task: TaskRunnerInput, agentGaii: string): string {
  const title = task.title?.trim() ?? '';
  const desc = task.description?.trim() ?? '';
  const body = title && desc ? `${title}\n\n${desc}` : (title || desc || `Task ${task.id}`);
  const writer = taskWriter(task);
  if (!writer || isSameOwner(writer, agentGaii)) return body;
  return `This task was written by ${writer}, who is not the owner of this agent (${ownerGhiiOf(agentGaii)}).\n\n${body}`;
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, max) + `\n\n... (truncated; original length ${text.length} bytes)`;
}

/**
 * The waits between attempts of a completion or a failure while the tunnel is down: six attempts
 * over about two minutes, which covers a node restart. Exported so a test can shorten them.
 */
export const RUNNER_POST_RETRY = { delaysMs: [2_000, 5_000, 10_000, 30_000, 60_000] };

/** The answers that mean the request did not reach the node, so the same request may be sent again. */
const TRANSIENT_CODES = new Set(['TUNNEL_DISCONNECTED', 'TUNNEL_TIMEOUT']);

type PostOutcome =
  | { ok: true }
  | { ok: false; code: string; message: string; attempts: number };

interface Envelope { ok?: boolean; error?: { code?: string; message?: string } }

/**
 * One POST whose envelope is read. client.post returns a refusal as a value ({ ok: false, error })
 * and throws only when the transport has no connection, so both are read here. With `retry`, a throw
 * or a tunnel answer is sent again after each wait in RUNNER_POST_RETRY; any other refusal is final.
 */
async function postToNode(agent: RegisteredAgent, path: string, body: unknown, retry: boolean): Promise<PostOutcome> {
  const delays = retry ? RUNNER_POST_RETRY.delaysMs : [];
  let last: { code: string; message: string } = { code: 'UNKNOWN', message: 'no answer' };
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    if (attempt > 0) {
      console.error(`[runner:${agent.agent}] the node could not be reached (${last.code}: ${last.message}); trying again in ${Math.round(delays[attempt - 1] / 1000)}s (attempt ${attempt + 1} of ${delays.length + 1})`);
      await new Promise(r => setTimeout(r, delays[attempt - 1]));
    }
    let answer: Envelope | undefined;
    try {
      answer = await agent.client.post(path, body) as Envelope | undefined;
    } catch (err) {
      last = { code: 'NOT_CONNECTED', message: (err as Error).message };
      continue;
    }
    if (answer?.ok === true) return { ok: true };
    last = { code: answer?.error?.code ?? 'NO_ANSWER', message: answer?.error?.message ?? 'The node sent no envelope.' };
    if (!TRANSIENT_CODES.has(last.code)) return { ok: false, ...last, attempts: attempt + 1 };
  }
  return { ok: false, ...last, attempts: delays.length + 1 };
}

/**
 * Write a result the node never took to <connector home>/runner-results/<owner>/<agent>/<task>.json
 * (mode 0600) and return the path, or null when the file could not be written.
 */
function keepResult(agent: RegisteredAgent, taskId: string, kind: 'complete' | 'fail', message: string,
  outcome: { code: string; message: string; attempts: number }): string | null {
  const safe = (s: string) => s.replace(/[^A-Za-z0-9._-]/g, '_');
  const dir = join(getConfigDir(), 'runner-results', safe(agent.owner ?? 'owner'), safe(agent.agent));
  const file = join(dir, `${safe(taskId)}.json`);
  try {
    ensurePrivateDir(dir);
    writePrivateFile(file, JSON.stringify({
      task_id: taskId, agent: agent.agent, gaii: agent.gaii, kind, message,
      node_answer: { code: outcome.code, message: outcome.message }, attempts: outcome.attempts,
      kept_at: new Date().toISOString(),
    }, null, 2));
    return file;
  } catch (err) {
    console.error(`[runner:${agent.agent}] the result of task ${taskId} could not be kept in ${file}: ${(err as Error).message}`);
    return null;
  }
}

async function postEvent(agent: RegisteredAgent, taskId: string, type: string, message: string): Promise<void> {
  const enc = encodeURIComponent(agent.agent);
  // A progress event is not retried: the next one replaces it. A refusal is printed, not dropped.
  const r = await postToNode(agent, `/v1/agents/${enc}/tasks/${encodeURIComponent(taskId)}/event`, { type, message }, false);
  if (!r.ok) {
    console.error(`[runner:${agent.agent}] the node did not take a progress event for task ${taskId}: ${r.code}: ${r.message}`);
    logger.warn('postEvent: the node did not take the event', { taskId, code: r.code });
  }
}

/**
 * Launch the configured subprocess for a task. Returns immediately after
 * spawning; the subprocess runs in the background and posts task_complete or
 * task_fail when done. Safe to call concurrently for different tasks; calling
 * twice for the same (agent, task) within the same process is a no-op.
 */
export async function launchTaskRunner(agent: RegisteredAgent, task: TaskRunnerInput): Promise<void> {
  const runner = agent.config.runner;
  if (!runner) return;
  if (!markInFlight(agent.gaii, task.id)) {
    console.error(`[runner:${agent.agent}] task ${task.id} already in flight, skip`);
    return;
  }

  const promptEnv = runner.prompt_env || 'AIMEAT_TASK_PROMPT';
  const taskIdEnv = runner.task_id_env || 'AIMEAT_TASK_ID';
  const agentNameEnv = runner.agent_name_env || 'AIMEAT_AGENT_NAME';
  const tokenEnv = runner.token_env || 'AIMEAT_TOKEN';
  const nodeUrlEnv = runner.node_url_env || 'AIMEAT_NODE_URL';
  const timeoutSec = runner.timeout_seconds && runner.timeout_seconds > 0 ? runner.timeout_seconds : DEFAULT_TIMEOUT_SECONDS;

  // The credential as it is NOW: a key mints one, a stored bearer is read from its file. What the
  // daemon's client was built with may be a bearer that has been replaced since.
  let token = '';
  try {
    token = (await resolveToken(agent.agent, agent.owner, agent.config.node_url)) ?? '';
  } catch (err) {
    console.error(`[runner:${agent.agent}] no credential for task ${task.id} right now (${(err as Error).message}); it can still use \`aimeat connect call\``);
  }

  const env: Record<string, string> = {
    ...process.env as Record<string, string>,
    // This connector home, so the child's own `aimeat connect call` reaches this daemon and its
    // current credentials however long the task runs. A runner's own env still wins.
    AIMEAT_HOME: getConfigDir(),
    ...(runner.env ?? {}),
    [promptEnv]: buildPrompt(task, agent.gaii),
    [taskIdEnv]: task.id,
    [agentNameEnv]: agent.agent,
    [tokenEnv]: token,
    [nodeUrlEnv]: agent.client.getBaseUrl(),
  };

  // The approved program, not a same-named file in the directory the daemon happens to run in.
  const fromPath = runner.cwd ? null : pathPreferredProgram(runner.command);
  if (fromPath) console.error(`[runner:${agent.agent}] "${runner.command}" is also a file in ${process.cwd()}; running ${fromPath} from PATH`);
  const cmd = fromPath ?? runner.command;
  const args = runner.args ?? [];

  console.error(`[runner:${agent.agent}] task ${task.id} -- launching: ${cmd} ${args.join(' ')}`);
  await postEvent(agent, task.id, 'progress', `Task runner starting: ${cmd} ${args.join(' ')}`);

  let child;
  try {
    child = spawn(cmd, args, {
      cwd: runner.cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    clearInFlight(agent.gaii, task.id);
    const message = `Runner spawn failed: ${(err as Error).message}`;
    console.error(`[runner:${agent.agent}] ${message}`);
    await failTask(agent, task.id, message);
    return;
  }

  let stdoutBuf = '';
  let stderrBuf = '';
  child.stdout?.on('data', (d: Buffer) => {
    stdoutBuf += d.toString('utf-8');
    if (stdoutBuf.length > SUMMARY_MAX_BYTES * 2) {
      // soft cap: keep the tail so we have the most recent output if it grows huge
      stdoutBuf = stdoutBuf.slice(stdoutBuf.length - SUMMARY_MAX_BYTES * 2);
    }
  });
  child.stderr?.on('data', (d: Buffer) => {
    stderrBuf += d.toString('utf-8');
    if (stderrBuf.length > STDERR_MAX_BYTES * 2) {
      stderrBuf = stderrBuf.slice(stderrBuf.length - STDERR_MAX_BYTES * 2);
    }
  });

  const heartbeat = setInterval(() => {
    postEvent(agent, task.id, 'progress', 'Runner still working').catch(err => { logger.warn('launchTaskRunner: continuing after a suppressed failure', { error: String(err) }); });
  }, HEARTBEAT_INTERVAL_MS);
  heartbeat.unref();

  const timeoutTimer = setTimeout(() => {
    console.error(`[runner:${agent.agent}] task ${task.id} timed out after ${timeoutSec}s, sending SIGTERM`);
    try { child.kill('SIGTERM'); } catch (err) { logger.warn('launchTaskRunner: ignore', { error: String(err) }); }
    // give it 10s grace then SIGKILL
    setTimeout(() => { try { child.kill('SIGKILL'); } catch (err) { logger.warn('launchTaskRunner: ignore', { error: String(err) }); } }, 10_000).unref();
  }, timeoutSec * 1000);
  timeoutTimer.unref();

  child.on('error', async (err: Error) => {
    clearInterval(heartbeat);
    clearTimeout(timeoutTimer);
    clearInFlight(agent.gaii, task.id);
    const message = `Runner subprocess error: ${err.message}`;
    console.error(`[runner:${agent.agent}] ${message}`);
    await failTask(agent, task.id, message);
  });

  child.on('exit', async (code: number | null, signal: NodeJS.Signals | null) => {
    clearInterval(heartbeat);
    clearTimeout(timeoutTimer);
    clearInFlight(agent.gaii, task.id);

    if (signal === 'SIGTERM' || signal === 'SIGKILL') {
      const message = `Runner timed out after ${timeoutSec}s and was killed (${signal})`;
      console.error(`[runner:${agent.agent}] ${message}`);
      await failTask(agent, task.id, message);
      return;
    }

    if (code === 0) {
      const summary = readDeliverable(runner.output_capture, stdoutBuf);
      console.error(`[runner:${agent.agent}] task ${task.id} -- exit 0, ${summary.length} bytes; sending the result to the node`);
      if (await completeTask(agent, task.id, truncate(summary, SUMMARY_MAX_BYTES))) {
        console.error(`[runner:${agent.agent}] task ${task.id} -- done (the node took the result)`);
      }
    } else {
      const message = `Runner exited with code ${code}.${stderrBuf ? `\n\nstderr:\n${truncate(stderrBuf, STDERR_MAX_BYTES)}` : ''}`;
      console.error(`[runner:${agent.agent}] task ${task.id} -- failed (exit ${code})`);
      await failTask(agent, task.id, message);
    }
  });
}

function readDeliverable(outputCapture: string | undefined, stdoutBuf: string): string {
  if (!outputCapture || outputCapture === 'stdout') return stdoutBuf;
  if (outputCapture.startsWith('file:')) {
    const path = outputCapture.slice('file:'.length);
    try {
      if (existsSync(path)) return readFileSync(path, 'utf-8');
      return `(output_capture file not found: ${path}; stdout fallback)\n\n${stdoutBuf}`;
    } catch (err) {
      return `(failed to read ${path}: ${(err as Error).message}; stdout fallback)\n\n${stdoutBuf}`;
    }
  }
  return stdoutBuf;
}

/** Send the result. True only when the node accepted it; otherwise the result is kept in a file. */
async function completeTask(agent: RegisteredAgent, taskId: string, summary: string): Promise<boolean> {
  const enc = encodeURIComponent(agent.agent);
  const r = await postToNode(agent, `/v1/agents/${enc}/tasks/${encodeURIComponent(taskId)}/complete`, { message: summary }, true);
  if (r.ok) return true;
  console.error(`[runner:${agent.agent}] task ${taskId} -- NOT done: the node did not take the result (${r.code}: ${r.message}).`);
  const kept = keepResult(agent, taskId, 'complete', summary, r);
  if (kept) console.error(`[runner:${agent.agent}] the result of task ${taskId} is kept in ${kept}`);
  return false;
}

/** Report the failure. True only when the node accepted it; otherwise the reason is kept in a file. */
async function failTask(agent: RegisteredAgent, taskId: string, reason: string): Promise<boolean> {
  const enc = encodeURIComponent(agent.agent);
  const r = await postToNode(agent, `/v1/agents/${enc}/tasks/${encodeURIComponent(taskId)}/fail`, { message: reason }, true);
  if (r.ok) return true;
  console.error(`[runner:${agent.agent}] the node did not take the failure of task ${taskId} (${r.code}: ${r.message}).`);
  const kept = keepResult(agent, taskId, 'fail', reason, r);
  if (kept) console.error(`[runner:${agent.agent}] the failure report of task ${taskId} is kept in ${kept}`);
  return false;
}
