/**
 * @file src/commerce/order-refund.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a payment that went back in full ends of the order it paid for: the tasks that are not
 *   delivered (Jouni, 2026-12-24). The order is a checkout's, an AI shopping agent's
 *   (agent-order-intake.ts) or one of a buyer without an account (ucp-guest-checkout.ts); each keeps its
 *   tasks under `fulfillment.taskIds`.
 *
 *   DELIVERED WORK STAYS. A task ends with one conditional write (storage endAgentTaskUnlessEnded), so one its
 *   agent completes at the same moment keeps its result. An ended task is `declined`: nothing the agent did
 *   failed, so no failure counter moves.
 *
 *   ONLY THIS ORDER'S TASKS. The seller can write the order record, so a task ends only when it is the
 *   seller's own and names this order itself.
 * @structure endOrderTasks
 * @usage const n = await endOrderTasks(storage, sellerGhii, 'pi_…', 'refund');
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { randomUUID } from 'node:crypto';
import type { Storage } from '../storage/interface.js';
import type { CheckoutSessionRecord } from './types.js';
import type { WentBackBy } from './membership-end.js';
import { orderOf } from './went-back.js';
import { updateMemoryRecord, UNCHANGED } from '../services/record-cas.js';
import { emitChange } from '../services/event-bus.js';

const WHY: Record<WentBackBy, string> = {
  refund: 'The payment of this order was returned to the buyer in full, so the order is not delivered.',
  chargeback: 'The buyer got the payment of this order back in a chargeback, so the order is not delivered.',
};

/** Write on the seller's order and the buyer's checkout which tasks ended, once for each task. */
async function noteEnded(storage: Storage, order: CheckoutSessionRecord, taskIds: string[], at: string, why: WentBackBy): Promise<void> {
  for (const [owner, key] of [[order.sellerGhii, `commerce.order.${order.id}`], [order.buyerGhii, `commerce.session.${order.id}`]] as const) {
    if (!owner) continue;
    await updateMemoryRecord(storage, owner, key, rec => {
      const cur = (rec?.value ?? null) as CheckoutSessionRecord | null;
      const had = cur?.fulfillment?.ended?.taskIds ?? [];
      const fresh = taskIds.filter(id => !had.includes(id));
      if (!cur?.fulfillment || !fresh.length) return UNCHANGED;
      return { value: { ...cur, fulfillment: { ...cur.fulfillment, ended: { taskIds: [...had, ...fresh], at, why } } } as unknown as Record<string, unknown> };
    });
  }
}

/** End the undelivered tasks of the order `payment` paid for. Answers how many this call ended. */
export async function endOrderTasks(storage: Storage, sellerGhii: string, payment: string, why: WentBackBy = 'refund'): Promise<number> {
  const order = await orderOf(storage, sellerGhii, payment);
  if (!order) return 0;
  const at = new Date().toISOString();
  const ended: string[] = [];
  for (const id of new Set(order.fulfillment?.taskIds ?? [])) {
    const task = await storage.getAgentTask(id);
    if (task?.ownerGaii !== sellerGhii || !task.scope.some(s => s.name === 'commerce_session' && s.value === order.id)) continue;
    if (!await storage.endAgentTaskUnlessEnded(id, 'declined', at)) continue;
    ended.push(id);
    await storage.appendTaskEvent({ id: randomUUID(), taskId: id, type: 'declined', message: WHY[why], timestamp: at });
  }
  if (!ended.length) return 0;
  await noteEnded(storage, order, ended, at, why);
  emitChange('agent-tasks', sellerGhii);
  emitChange('commerce', sellerGhii);
  if (order.buyerGhii) emitChange('commerce', order.buyerGhii);
  return ended.length;
}
