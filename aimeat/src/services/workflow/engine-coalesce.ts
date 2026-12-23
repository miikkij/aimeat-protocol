/**
 * @file src/services/workflow/engine-coalesce.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The events that wait for a run to end. A workflow whose trigger sets `coalesce`
 *   starts ONE more run when its in-flight run ends, for every event that arrived meanwhile; this
 *   module keeps what waits.
 *
 *   WHY. One live run per workflow is the default (engine.ts, the overlap guard), and a start that
 *   meets a live run starts nothing. For a schedule that is right: the next tick comes anyway. For
 *   an event it loses work: three messages arrive while the first is handled, and the workflow
 *   never learns of them. `parallel` is the other answer and it is the wrong one for an agent that
 *   reads "everything new": three runs do the same reading three times. Folding gives one run that
 *   knows how many events it stands for and when the first one happened.
 *
 *   ONE ENTRY PER OWNER AND WORKFLOW, in the node's own namespace beside the active-run index
 *   (lifecycle.ts), because the run that ends may end after a restart. The record is read, changed
 *   and written, so every change goes through one chain per node: two events that arrive together
 *   fold into one entry instead of one of them overwriting the other.
 *
 *   IT IS THE AUTHOR'S CHOICE, NOT THE DEFAULT. A workflow whose own step writes what its trigger
 *   matches would start itself again for ever, where today its second start is dropped. So an event
 *   waits only where the definition says `coalesce: true`.
 * @structure
 *   - holdEvent(storage, nodeId, ownerGhii, workflowId, event)
 *   - takeWaitingEvent(storage, nodeId, ownerGhii, workflowId)
 *   - dropWaitingEvents(storage, nodeId, ownerGhii, workflowId)
 *   - readWaitingEvents(storage, nodeId)
 *   - forgetWaitingEventsOf(storage, nodeId, ownerGhii)
 * @usage imported by engine-triggers.ts (hold, take), lifecycle.ts (drop on delete) and erased-holder.ts.
 * @version-history
 *   v1.1.0 — 2026-12-23 — forgetWaitingEventsOf: an erased account's entries stayed, with the fields of
 *     the events they held. Every change is written on the record's version (security review portion 39,
 *     F-3af283db3b).
 *   v1.0.1 — 2026-12-23 — WAITING_KEY is exported for the erasure of an account (index-erasure.ts).
 *   v1.0.0 — 2026-10-13 — Initial.
 */
import type { Storage } from '../../storage/interface.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { foldEvents, type WorkflowEvent } from './workflow-event.js';

/** Exported for the erasure, which takes an erased owner's entries out (index-erasure.ts). */
export const WAITING_KEY = 'workflows.waitingevents';
const systemGhiiFor = (nodeId: string): string => `system@${nodeId}`;

export interface WaitingEvent {
  ownerGhii: string;
  workflowId: string;
  event: WorkflowEvent;
}

/** One chain per node: a change to the record starts when the one before it has finished. */
const chains = new Map<string, Promise<unknown>>();
function inOrder<T>(nodeId: string, fn: () => Promise<T>): Promise<T> {
  const next = (chains.get(nodeId) ?? Promise.resolve()).then(fn, fn);
  // The caller gets a failure through `next`. The chain only waits for the change to end, either way.
  const ended = (): void => undefined;
  chains.set(nodeId, next.then(ended, ended));
  return next;
}

export async function readWaitingEvents(storage: Storage, nodeId: string): Promise<WaitingEvent[]> {
  const rec = await storage.getMemory(systemGhiiFor(nodeId), WAITING_KEY);
  const arr = rec?.value as WaitingEvent[] | undefined;
  return Array.isArray(arr) ? arr : [];
}

/** Change the record on its version: a change of another process, or of an erasure, is read again and kept. */
async function editWaitingEvents(storage: Storage, nodeId: string, change: (entries: WaitingEvent[]) => WaitingEvent[] | typeof UNCHANGED): Promise<void> {
  await updateRecord(storage, systemGhiiFor(nodeId), WAITING_KEY, v => (Array.isArray(v) ? v as WaitingEvent[] : []), change, { tag: 'workflow-index' });
}

const same = (e: WaitingEvent, ownerGhii: string, workflowId: string): boolean =>
  e.ownerGhii === ownerGhii && e.workflowId === workflowId;

/** Keep an event until the workflow's run ends. A second one folds into the first. */
export function holdEvent(storage: Storage, nodeId: string, ownerGhii: string, workflowId: string, event: WorkflowEvent): Promise<void> {
  return inOrder(nodeId, () => editWaitingEvents(storage, nodeId, entries => (entries.some(e => same(e, ownerGhii, workflowId))
    ? entries.map(e => (same(e, ownerGhii, workflowId) ? { ...e, event: foldEvents(e.event, event) } : e))
    : [...entries, { ownerGhii, workflowId, event }])));
}

/** Take what waits for this workflow, so that exactly one caller gets it. */
export function takeWaitingEvent(storage: Storage, nodeId: string, ownerGhii: string, workflowId: string): Promise<WorkflowEvent | null> {
  return inOrder(nodeId, async () => {
    let taken: WorkflowEvent | null = null;
    await editWaitingEvents(storage, nodeId, entries => {
      taken = entries.find(e => same(e, ownerGhii, workflowId))?.event ?? null;
      return taken ? entries.filter(e => !same(e, ownerGhii, workflowId)) : UNCHANGED;
    });
    return taken;
  });
}

/** A deleted workflow's waiting events go with it. */
export function dropWaitingEvents(storage: Storage, nodeId: string, ownerGhii: string, workflowId: string): Promise<void> {
  return inOrder(nodeId, () => editWaitingEvents(storage, nodeId, entries => (entries.some(e => same(e, ownerGhii, workflowId))
    ? entries.filter(e => !same(e, ownerGhii, workflowId)) : UNCHANGED)));
}

/**
 * An erased account's waiting events, with what they carried, go with it. True when there were some.
 * Not through the chain: the caller is the erasure's transaction, and a change earlier in the chain
 * may itself wait for that transaction to end. The version check orders the two.
 */
export async function forgetWaitingEventsOf(storage: Storage, nodeId: string, ownerGhii: string): Promise<boolean> {
  let had = false;
  await editWaitingEvents(storage, nodeId, entries => {
    had = entries.some(e => e.ownerGhii === ownerGhii);
    return had ? entries.filter(e => e.ownerGhii !== ownerGhii) : UNCHANGED;
  });
  return had;
}
