/**
 * @file src/services/exchange/notice.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node's own message to the other party of an EXCHANGE contract: a change was proposed or
 *   decided, work was started or delivered, the contract was ended. Written once for the REST routes and
 *   the MCP tools, which had a copy each.
 *
 *   A NOTICE IS NOT AN INTRODUCTION. It reaches the inbox without the first-contact question, because the
 *   two are parties to a contract, and it leaves the address book of both as it was: it had made the
 *   sender an accepted contact of the recipient, so everything they wrote after it skipped the question too.
 *
 *   WHAT A PERSON WROTE GOES THROUGH THE CONTACT GATE. The note on a proposal is the sender's own text. It
 *   is in the message only when the recipient has accepted the sender; otherwise the message says where the
 *   note is, and it stays on the proposal.
 *
 *   A LIMIT PER PAIR AND KIND (NOTICE_LIMIT). A message over it is not sent and is logged, and the act it
 *   told of stands: the proposal, the work item and the contract are on their own lists (security review
 *   portion 36, F-0a86fbf23e).
 * @structure NOTICE_LIMIT · ExchangeNotice · sendExchangeNotice(deps, notice)
 * @usage await sendExchangeNotice({ storage, config }, { kind: 'proposal', from: 'alice', to: 'bob', subject, body, note });
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial: from routes/exchange.ts and mcp/exchange-run.ts (F-0a86fbf23e; coherence remark 7).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../federation.js';
import { logger } from '../../utils/logger.js';
import { sendDirectMessage } from '../message/send.js';
import { rateBuckets } from '../rate-buckets.js';

/**
 * The most notices of one kind one account sends to one other account in an hour. A buyer who starts more
 * than thirty tasks an hour with one seller, or a seller who delivers more, reads the rest on the work list; a
 * person who negotiates sends a few in a day.
 */
export const NOTICE_LIMIT = { max: 30, windowMs: 3_600_000 } as const;

const take = rateBuckets(NOTICE_LIMIT.windowMs);

export interface ExchangeNotice {
  kind: 'proposal' | 'work' | 'contract';
  /** The account names of the two parties. */
  from: string;
  to: string;
  subject: string;
  body: string;
  /** Text the sender wrote themselves, and where the recipient reads it when it is not in the message. */
  note?: { text: string; where: string } | null;
}

/** Send the notice. Never throws: the act it tells of has succeeded already. */
export async function sendExchangeNotice({ storage, config }: { storage: Storage; config: AimeatConfig }, n: ExchangeNotice): Promise<void> {
  try {
    const senderGhii = `${n.from}@${config.nodeId}`, recipientGhii = `${n.to}@${config.nodeId}`;
    if (!take(`${n.kind}|${senderGhii}|${recipientGhii}`, NOTICE_LIMIT.max).ok) {
      logger.warn('exchange notice: over the limit for one pair, not sent', { kind: n.kind, from: n.from, to: n.to });
      return;
    }
    const known = n.note?.text ? (await storage.getContact(recipientGhii, senderGhii))?.state === 'accepted' : false;
    const note = !n.note?.text ? '' : known ? ` Note: ${n.note.text}` : ` They wrote a note with it: read it in ${n.note.where}.`;
    await sendDirectMessage({ config, storage, peers: new Map<string, PeerInfo>() }, {
      senderGhii, recipientGhii, subject: n.subject, body: `${n.body}${note}`, respondable: false,
      skipContactGate: true, leaveContacts: true,
      sendLimit: 'exempt', // the node's own notice, not a message the owner sent; NOTICE_LIMIT bounds it
    });
  } catch (err) { logger.warn('exchange notice: a notice that fails must not fail the act it tells of', { error: String(err) }); }
}
