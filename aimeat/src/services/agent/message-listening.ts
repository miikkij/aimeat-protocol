/**
 * @file src/services/agent/message-listening.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether an agent reads the messages people send it, as far as this node knows.
 *
 *   The node does not run the agent: a crew runtime on the owner's machine decides what wakes it,
 *   from the definition's `listen_for` (tasks, messages, records, dms). An agent that listens only
 *   for tasks never reads a message, so a message sent to it waits unread for ever and its sender is
 *   told nothing (crewaimeat recommendation 01, 2026-12-20: two such owner messages had waited since
 *   2026-05-30 on a production fleet). POST /v1/agents/:name/messages tells the sender, from this.
 *
 *   TWO SOURCES, BOTH RECORDS THE NODE ALREADY HOLDS, and the node never guesses past them:
 *     1. `crews.runtime.<agent>`, written by the runtime when it loads the agent. When it carries a
 *        `listen_for` list, that is what actually runs, so it is read first.
 *     2. `crews.registry.<agent>`, the definition published on this node. Its `listen_for`, or the
 *        runtime's default `["tasks"]` when the definition names none.
 *   An agent with neither (a crew defined only in a file on the owner's machine, an agent run by
 *   something that is not a crew runtime) answers `reads: null`: unknown, and the sender is told
 *   nothing rather than something that may be false.
 * @structure messageListening(storage, agentGaii) → { reads, listenFor, source } · notReadNotice()
 * @usage const l = await messageListening(storage, agentGaii); if (l.reads === false) answer.notice = notReadNotice(l.listenFor);
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial (wish-liittimen-her-tys-kertoo-mik-her-tti-suositus-01-solmu-ja-li).
 */
import type { Storage } from '../../storage/interface.js';
import { crewKeysFor } from '../crews/def-store.js';
import { unwrapEnvelope } from '../crews-record/def-envelope.js';
import { parseGaiiLoose } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';

/** What the crew runtime does when a definition names no `listen_for` (tool-catalog crew.ts). */
const RUNTIME_DEFAULT_LISTEN: readonly string[] = ['tasks'];

export interface MessageListening {
  /** true: the agent reads messages; false: it does not; null: this node cannot tell. */
  reads: boolean | null;
  /** What wakes the agent, when known. */
  listenFor: string[] | null;
  /** Which record said so. */
  source: 'runtime' | 'definition' | null;
}

const UNKNOWN: MessageListening = { reads: null, listenFor: null, source: null };

function stringList(value: unknown): string[] | null {
  return Array.isArray(value) && value.every(x => typeof x === 'string') ? value as string[] : null;
}

function verdict(listenFor: string[], source: 'runtime' | 'definition'): MessageListening {
  return { reads: listenFor.includes('messages'), listenFor, source };
}

/** Whether `agentGaii` reads the messages sent to it. A failed read answers unknown, never false. */
export async function messageListening(storage: Storage, agentGaii: string): Promise<MessageListening> {
  const name = parseGaiiLoose(agentGaii).agent;
  if (!name) return UNKNOWN;
  const keys = crewKeysFor(name);
  try {
    const [runtime, live] = await Promise.all([
      storage.getMemory(agentGaii, keys.runtime),
      storage.getMemory(agentGaii, keys.base),
    ]);
    const ran = stringList((runtime?.value as { listen_for?: unknown } | null | undefined)?.listen_for);
    if (ran) return verdict(ran, 'runtime');
    const doc = live ? unwrapEnvelope(live.value, name)?.doc : null;
    if (!doc) return UNKNOWN;
    return verdict(stringList(doc.listen_for) ?? [...RUNTIME_DEFAULT_LISTEN], 'definition');
  } catch (err) {
    logger.warn('messageListening: crew records not read', { agentGaii, error: String(err) });
    return UNKNOWN;
  }
}

/** The sentence the sender reads when the agent does not read messages. */
export function notReadNotice(listenFor: string[]): string {
  const what = listenFor.length ? listenFor.join(', ') : 'nothing';
  return `This agent does not read messages: it starts only on ${what}. Your message is kept and waits unread. `
    + 'To have it acted on, give it to the agent as a task.';
}
