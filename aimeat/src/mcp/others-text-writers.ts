/**
 * @file src/mcp/others-text-writers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A tool states who wrote the text in its answer, beside the answer and never in it, for the
 *   others' text notice (mcp/others-text-notice.ts). For a tool whose answer does not name the writers: the
 *   answer stays as it was, and the caller's own text is not marked. The statement is under a symbol, which
 *   JSON leaves out and an object spread keeps.
 * @structure WRITERS · withWriters(result, writers) · writersOf(result) · withOutsideWriter(result, outside) ·
 *   withReceiverRecords(result, records) · wroteAnything(otherServers) · writersByInput(tool, input, answer) · taskWriter(task)
 * @usage return withWriters({ content: [...] }, tasks.map(taskWriter));
 * @version-history
 *   v1.3.0 — 2026-12-29 — writersByInput: the errors of all apps hold text of visitors (security review portion 90, D-1).
 *   v1.2.0 — 2026-12-28 — withOutsideWriter: an answer from an incoming webhook or another node states an unknown
 *     writer; writersByInput knows aimeat_memory_read (security review portion 87).
 *   v1.1.0 — 2026-12-26 — writersByInput: only part `book` of the handbook lists what people published. The
 *     writer of a workspace workflow step's task is not known; it counted as the reading member.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import type { AgentTaskRecord } from '../storage/interface.js';
import { fromReceiver } from '../tool-catalog/others-text.js';

const WRITERS = Symbol('aimeat.othersTextWriters');

/** `writers`: account names or identities; null for text whose writer is not known. */
export function withWriters<T extends object>(result: T, writers: ReadonlyArray<string | null>): T {
  return Object.assign(result, { [WRITERS]: writers });
}

export function writersOf(result: object): ReadonlyArray<string | null> | undefined {
  return (result as { [WRITERS]?: ReadonlyArray<string | null> })[WRITERS];
}

/** The answer with an unknown writer stated when `outside` holds; otherwise as it was. */
export function withOutsideWriter<T extends object>(result: T, outside: boolean): T {
  return outside ? withWriters(result, [null]) : result;
}

/** A read of the person's own memory, with an unknown writer stated when an incoming webhook wrote one of the
 *  records: the answer names no writer, and the concise form leaves the tags out. */
export function withReceiverRecords<T extends object>(result: T, records: ReadonlyArray<{ tags?: unknown; pipeline?: unknown }>): T {
  return withOutsideWriter(result, records.some(fromReceiver));
}

/** Whether the `other_servers` part of an aimeat_discover answer holds words of another node: an entry it found,
 *  or its own refusal. That a node did not answer is this node's sentence. Both MCP servers ask here. */
export function wroteAnything(otherServers: unknown): boolean {
  const o = (otherServers ?? {}) as { entries?: unknown; unreached?: unknown };
  return (Array.isArray(o.entries) && o.entries.length > 0)
    || (Array.isArray(o.unreached) && o.unreached.some(u => (u as { refused_there?: unknown } | null)?.refused_there === true));
}

/** The handbook parts that list what people published: part `book` of the Atelier specification carries the
 *  Design Book's map, also at the address of the retired Classic one (services/builder/classic-retired.ts). */
const HANDBOOK_PARTS_OF_OTHERS = new Set(['build-app-atelier/book', 'build-app-atelier-2/book', 'build-app/book']);

/**
 * The writers of an answer that its input decides, or undefined; `answer` is the answer as data, for a tool
 * that answers with nothing at times. For a tool whose handler runs in two places (the node MCP, and the
 * connector over REST): both read it here.
 */
export function writersByInput(tool: string, input: unknown, answer?: unknown): ReadonlyArray<string | null> | undefined {
  // A record of the caller's own memory: the handlers state the writer of one that came from outside.
  if (tool === 'aimeat_memory_read') return ['node'];
  // The errors of every app: the words are its visitors', and the only account the answer names is the apps' owner.
  if (tool === 'aimeat_app_manage') {
    const { action, filename } = (input ?? {}) as { action?: unknown; filename?: unknown };
    const { apps } = (answer ?? {}) as { apps?: unknown };
    return action === 'errors' && !filename && Array.isArray(apps) && apps.length ? [null] : undefined;
  }
  if (tool !== 'aimeat_handbook_get') return undefined;
  const tier = (input as { tier?: unknown } | null | undefined)?.tier;
  return typeof tier === 'string' && HANDBOOK_PARTS_OF_OTHERS.has(tier) ? [null] : ['node'];
}

/**
 * Who a task's words come from: the one who ordered it. A task the node made has no `createdBy`: one for
 * a purchase carries the buyer's note, one for a work request the requester's input, and one for a step of
 * a workspace workflow (the entry `workflow-holder`, services/workflow/internal/engine-steps.ts) the
 * publisher's words and the values another member may have started the run with, so its writer is not
 * known. The rest (a step of a person's own workflow, a schedule, the onboarding test) are the account's own.
 */
export function taskWriter(task: Pick<AgentTaskRecord, 'createdBy' | 'ownerGaii' | 'scope' | 'workTrackingCode'>): string | null {
  if (task.createdBy) return task.createdBy;
  if (task.workTrackingCode) return null;
  const buyer = task.scope?.find(s => s.name === 'buyer')?.value;
  if (buyer !== undefined) return typeof buyer === 'string' ? buyer : null;
  if (task.scope?.some(s => s.name === 'workflow-holder')) return null;
  return task.ownerGaii;
}
