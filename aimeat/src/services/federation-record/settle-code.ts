/**
 * @file src/services/federation-record/settle-code.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whose a settlement's tracking code is, and how much of a peer's text this node keeps.
 *
 *   A CODE BELONGS TO THE NODE THAT SENT IT. A node of this version sends `<its id>/<code>`
 *   (settle-outbound.ts), an earlier one sends the code alone, and the ledger holds one row per credited
 *   identity and code. Read without its sender, a code one peer had used made another peer's settlement
 *   with the same code "already processed": the sender reads 409 as settled, so its payer lost the
 *   morsels and the person here never got them. So a code that carries another node's id is refused, and a
 *   code without one that another node has used already is filed under its own sender.
 *
 *   A PEER'S TEXTS are cut to a fixed length without line breaks, and quoted where a person reads them.
 * @structure SETTLEMENT_CODE_MAX · OUTBOUND_CODE_MAX · otherNodeOfCode · settlementLedgerCode · peerText
 * @usage const filed = await settlementLedgerCode(storage, gaii, from_node, tracking_code);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 43, F-8b7cb52944, F-707d1268a3).
 */
import type { Storage } from '../../storage/interface.js';

/** The longest tracking code a peer's settlement may carry, the sending node's id included. */
export const SETTLEMENT_CODE_MAX = 500;
/** The longest code an operator here may give an outbound settlement; the wire adds this node's id. */
export const OUTBOUND_CODE_MAX = 200;

/** The node another settlement code belongs to, when `code` carries the id of a node that is not its sender. */
export function otherNodeOfCode(code: string, fromNode: string, knownNodes: Iterable<string>): string | null {
  const slash = code.indexOf('/');
  if (slash <= 0) return null;
  const head = code.slice(0, slash);
  if (head === fromNode) return null;
  for (const id of knownNodes) if (id === head) return head;
  return null;
}

/**
 * Where the ledger files this settlement, and whether the same node's settlement is there already.
 * `settle:<code>`, as before; when that row is another node's, `settle:<from node>/<code>`.
 */
export async function settlementLedgerCode(storage: Storage, gaii: string, fromNode: string, code: string): Promise<{ ledgerCode: string; duplicate: boolean }> {
  const plain = `settle:${code}`;
  const row = await storage.findTransactionByTrackingCode(gaii, plain, 'federation_settlement');
  if (!row) return { ledgerCode: plain, duplicate: false };
  if (!row.counterpartyGaii || row.counterpartyGaii === fromNode) return { ledgerCode: plain, duplicate: true };
  const own = `settle:${fromNode}/${code}`;
  return { ledgerCode: own, duplicate: Boolean(await storage.findTransactionByTrackingCode(gaii, own, 'federation_settlement')) };
}

/** A text a peer sent, for a record or a line a person reads: one line, at most `max` characters. */
export function peerText(value: unknown, max = 200): string {
  // eslint-disable-next-line no-control-regex -- control characters are what this takes out
  const one = String(value ?? '').slice(0, max + 1).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max)}…` : one;
}
