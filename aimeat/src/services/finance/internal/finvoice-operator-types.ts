/**
 * @file src/services/finance/internal/finvoice-operator-types.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The interface every e-invoice operator adapter implements, in a file of its own so
 *   that an adapter file and the selection in finvoice-operator.ts import it without importing each
 *   other.
 * @structure FinvoiceOperator
 * @usage import type { FinvoiceOperator } from './finvoice-operator-types.js';
 * @version-history
 *   v1.0.0 — 2026-12-05 — Moved unchanged from finvoice-operator.ts when the Maventa adapter got its own file.
 */
import type { InvoiceRecord, InvoiceDeliveryStatus } from '../../../models/finance-schemas.js';

export interface FinvoiceOperator {
  readonly id: string;
  /** Submits the Finvoice XML for delivery. Returns the operator-side message id. */
  submit(invoice: InvoiceRecord, xml: string): Promise<{ messageId: string }>;
  /** Reports the delivery outcome for an earlier submission. */
  status(messageId: string): Promise<InvoiceDeliveryStatus>;
}
