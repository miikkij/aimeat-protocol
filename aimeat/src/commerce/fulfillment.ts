/**
 * @file src/commerce/fulfillment.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The commerce TASK fulfillment: create the agent TASK for one settled checkout line
 *   item. Extracted from session-service.ts (TARGET-034 phase B) so the app-tool resolver's
 *   task-path fulfillment — tools without a callable binding — reuses the exact same record shape
 *   and realtime push as the default offer-ask path, instead of growing a second task factory.
 *
 *   THE ORDER TEXT IS READ LINE BY LINE by the seller's agent, and the buyer, a guest's name and a
 *   caller's app reference are in it. So no value starts a line of its own: a value stands on one line,
 *   and each further line of the buyer's note is marked with "> ".
 * @structure createFulfillmentTask (onOneLine, buyerNote and toolInput inside)
 * @usage
 *   const taskId = await createFulfillmentTask(storage, session, item);            // seller agent
 *   const taskId = await createFulfillmentTask(storage, session, item, assignee);  // explicit target
 * @version-history
 *   2026-12-27 — No value in the order text starts a line of its own (security review portion 78).
 *   v1.0.1 — 2026-10-11 — The order text names money only: no session is in morsels, which are
 *     pacing, never a currency (decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa). A free
 *     item says it had no money price.
 *   v1.0.0 — 2026-07-14 — Extracted from session-service.ts; optional assignee override +
 *     app-tool wording (TARGET-034 phase B)
 */
import { randomUUID } from 'node:crypto';
import type { Storage, AgentTaskRecord } from '../storage/interface.js';
import type { CheckoutSessionRecord, CheckoutLineItem } from './types.js';
import { emitDelivery } from '../services/event-bus.js';

/** What ends a line for some reader of the text: a program's own line split, or a pattern with the m flag. */
// eslint-disable-next-line no-control-regex -- three control characters end a line for Python's splitlines
const LINE_BREAK = /\r\n|[\n\v\f\r\u001c-\u001e\u0085\u2028\u2029]/;

const onOneLine = (value: string): string => String(value).split(LINE_BREAK).join(' ');

/** The buyer's note, whole and readable: its first line after our words, every further line marked as the buyer's. */
const buyerNote = (note: string): string => `Buyer note: ${note.split(LINE_BREAK).join('\n> ')}`;

/** The input as JSON on one line. JSON leaves three line breaks as they are inside a text; escaped, they read the same. */
const toolInput = (input: Record<string, unknown>): string =>
  `Tool input: ${JSON.stringify(input).replace(/[\u0085\u2028\u2029]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}`;

/**
 * Create the fulfillment TASK for one line item. `assigneeGaii` overrides the default assignee
 * (`item.agent`, the seller agent of an offer item) — the app-tool task path targets the
 * manifest-declared agent, or the seller owner's GHII when the manifest names none (the task then
 * lands in the owner's own task space instead of a specific agent queue).
 */
export async function createFulfillmentTask(
  storage: Storage,
  session: CheckoutSessionRecord,
  item: CheckoutLineItem,
  assigneeGaii?: string,
): Promise<string> {
  const target = assigneeGaii ?? item.agent;
  const isTool = item.kind === 'app-tool';
  const now = new Date().toISOString();
  const [title, offerId, app, buyer] = [item.title, item.offerId, item.app ?? '', session.buyerIdentity].map(onOneLine);
  const record: AgentTaskRecord = {
    id: randomUUID(),
    agentGaii: target,
    ownerGaii: session.sellerGhii,
    title: `Order: ${title}${item.quantity > 1 ? ` ×${item.quantity}` : ''}`,
    description: [
      `Commerce order from checkout session ${session.id}.`,
      // A session is always in money (a morsel is pacing, never a currency), and a free item says so.
      item.unitPrice > 0
        ? `Buyer: ${buyer} (paid ${item.unitPrice * item.quantity} ${onOneLine(session.currency)} micro-units).`
        : `Buyer: ${buyer} (free: no money price).`,
      session.note ? buyerNote(session.note) : '',
      isTool
        ? `Run the tool "${offerId}" of app ${app} and deliver the result to the buyer.`
        : `Deliver the offer "${title}" (${offerId})${item.quantity > 1 ? ` ×${item.quantity}` : ''}.`,
      isTool && item.input ? toolInput(item.input) : '',
    ].filter(Boolean).join('\n'),
    scope: [
      { name: 'kind', value: 'commerce-order', type: 'text' },
      { name: isTool ? 'app_tool' : 'offer_id', value: item.offerId, type: 'text' },
      ...(isTool && item.app ? [{ name: 'app', value: item.app, type: 'text' as const }] : []),
      { name: 'commerce_session', value: session.id, type: 'text' },
      { name: 'buyer', value: session.buyerIdentity, type: 'text' },
    ],
    rules: [],
    verification: {
      userExpects: isTool
        ? `The result of tool ${offerId} (app ${app}) reaches the buyer ${buyer}`
        : `The deliverable of offer ${offerId} reaches the buyer ${buyer}`,
      technicalChecks: [],
    },
    resources: {},
    todos: [],
    status: 'queued',
    createdAt: now,
    updatedAt: now,
  };
  const created = await storage.createAgentTask(record);
  // Realtime push to the assignee (tunnel replays from backlog when offline; no-op otherwise).
  emitDelivery({ target, kind: 'task_assigned', id: record.id, payload: created });
  return record.id;
}
