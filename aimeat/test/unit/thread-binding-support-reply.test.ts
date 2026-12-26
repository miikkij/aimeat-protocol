/**
 * @file test/unit/thread-binding-support-reply.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description change-prover run 2026-12-11: boundInboundConversationId (thread-binding.ts v1.1.0) with
 *   a support thread a person on this node holds with `support@<peer node>`.
 * @version-history
 *   v1.1.0 — 2026-12-11 — The node that answers this node's support is named (`supportNode`); a node that
 *     does not answer it, and the first operator's answer, get a case each.
 *   v1.0.0 — 2026-12-11 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { boundInboundConversationId } from '../../src/services/message/internal/thread-binding.js';
import { conversationIdFor } from '../../src/utils/messaging.js';

const LOCAL = 'aimeat-local-001-a';
const PEER = 'aimeat-peer-001-x';
const alice = `alice@${LOCAL}`;
const supportX = `support@${PEER}`;

type Row = { conversationId: string; senderGhii: string; recipientGhii: string };

function storageWith(mailbox: string, rows: Row[]) {
  return {
    async listConversation(mb: string, id: string) {
      return { messages: mb === mailbox ? rows.filter(r => r.conversationId === id) : [] };
    },
    async listAgentDmThread() { return { messages: [] }; },
  } as never;
}

describe('boundInboundConversationId and a support thread with another node', () => {
  it('a user of the peer node who is not its support does not land in the person\'s thread with support@<peer>', async () => {
    // alice wrote to `support@<peer>` without a subject: send.ts gives the pair hash as the thread id.
    const supportThread = conversationIdFor(alice, supportX);
    const storage = storageWith(alice, [{ conversationId: supportThread, senderGhii: alice, recipientGhii: supportX }]);
    const bob = `bob@${PEER}`;
    // Even from the node that answers this node's support: the id is a hash anyone can compute.
    const got = await boundInboundConversationId(storage, {
      requested: supportThread, senderGhii: bob, recipientGhii: alice, recipientMailbox: alice, supportNode: PEER,
    });
    expect(got).toBe(conversationIdFor(bob, alice));
  });

  it('a node that does not answer this node\'s support does not land in a ticket with support@<that node>', async () => {
    const ticket = 'f3b1c0de-0000-4000-8000-000000000002';
    const storage = storageWith(alice, [{ conversationId: ticket, senderGhii: alice, recipientGhii: supportX }]);
    const op = `op1@${PEER}`;
    const got = await boundInboundConversationId(storage, {
      requested: ticket, senderGhii: op, recipientGhii: alice, recipientMailbox: alice,
    });
    expect(got).toBe(conversationIdFor(op, alice));
  });

  it('the support node\'s first operator answering lands in the ticket', async () => {
    const ticket = 'f3b1c0de-0000-4000-8000-000000000003';
    const storage = storageWith(alice, [{ conversationId: ticket, senderGhii: alice, recipientGhii: supportX }]);
    const got = await boundInboundConversationId(storage, {
      requested: ticket, senderGhii: `op1@${PEER}`, recipientGhii: alice, recipientMailbox: alice, supportNode: PEER,
    });
    expect(got).toBe(ticket);
  });

  it('a second operator of the support node replying in a ticket the first operator answered lands in the ticket', async () => {
    const ticket = 'f3b1c0de-0000-4000-8000-000000000001';
    const op1 = `op1@${PEER}`;
    const op2 = `op2@${PEER}`;
    const storage = storageWith(alice, [
      { conversationId: ticket, senderGhii: alice, recipientGhii: supportX },
      { conversationId: ticket, senderGhii: op1, recipientGhii: alice },
    ]);
    const got = await boundInboundConversationId(storage, {
      requested: ticket, senderGhii: op2, recipientGhii: alice, recipientMailbox: alice, supportNode: PEER,
    });
    expect(got).toBe(ticket);
  });
});
