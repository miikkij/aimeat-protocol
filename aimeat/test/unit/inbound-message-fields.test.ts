/**
 * @file test/unit/inbound-message-fields.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The id, the conversation id and the subject of a message from another node are text within
 *   a limit, or the message is refused with a sentence before anything is stored
 *   (services/message-record/inbound-limits.ts). What this node and the versions before it send passes:
 *   a UUID or a prefixed id, a conversation id of 32 characters, and no subject at all.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/inbound-message-fields.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V8-14).
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { inboundMessageTooLarge } from '../../src/services/message-record/inbound-limits.js';

const sent = (over: Record<string, unknown> = {}) => ({ id: randomUUID(), conversationId: 'c'.repeat(32), subject: 'Garden plan', body: 'Hello', ...over });

describe('the texts of a message from another node', () => {
  it('a subject, a conversation id and an id of another type are refused by name', () => {
    for (const wrong of [7, true, {}, ['x'], { toString: 1 }]) {
      expect(inboundMessageTooLarge(sent({ subject: wrong })), 'subject').toMatch(/subject/);
      expect(inboundMessageTooLarge(sent({ conversationId: wrong })), 'conversationId').toMatch(/conversationId/);
      expect(inboundMessageTooLarge(sent({ id: wrong })), 'id').toMatch(/\bid\b/);
    }
  });

  it('an id and a conversation id over 256 characters are refused', () => {
    expect(inboundMessageTooLarge(sent({ id: 'x'.repeat(257) }))).toMatch(/256/);
    expect(inboundMessageTooLarge(sent({ conversationId: '長'.repeat(257) }))).toMatch(/256/);
  });

  it('USE KEPT: what a node sends passes, an older version\'s message included', () => {
    expect(inboundMessageTooLarge(sent())).toBeNull();
    expect(inboundMessageTooLarge(sent({ id: `ticket-${randomUUID()}`, conversationId: `ticket-${randomUUID()}` }))).toBeNull();
    expect(inboundMessageTooLarge(sent({ id: 'x'.repeat(256), conversationId: 'y'.repeat(256) }))).toBeNull();
    expect(inboundMessageTooLarge({ id: randomUUID(), body: 'Hello' })).toBeNull();
    expect(inboundMessageTooLarge(sent({ subject: null, conversationId: null, attachments: null }))).toBeNull();
    expect(inboundMessageTooLarge(sent({ subject: 'خطة الحديقة \u{1F469}\u200D\u{1F33E}' }))).toBeNull();
  });
});
