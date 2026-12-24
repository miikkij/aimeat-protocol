/**
 * @file src/services/message/inbound-fields.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The optional fields of a message or a broadcast from another node, read into the shape a
 *   message written here has. The text is what a person sent, so a field that does not have its shape is
 *   left out and logged, and the message itself is delivered.
 *
 *   `interactive` is the question form or the answers the inbox renders, held to the schema a local send
 *   is held to; `broadcastId` and `replyToId` are ids; `createdAt` orders the thread, so a time that is
 *   no time, or more than five minutes ahead of this node's clock, becomes the time it arrived.
 * @structure InboundFields · readInboundFields
 * @usage const message = { ...wire, ...readInboundFields(wire, { sourceNode, id }) };
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 48).
 */
import { InteractivePayloadSchema } from '../../models/message-schemas.js';
import type { InteractivePayload } from '../../storage/types/direct-messages.js';
import { logger } from '../../utils/logger.js';
import { NONCE_WINDOW_MS } from '../request/nonce.js';

const ID_MAX = 128;

export interface InboundFields {
  interactive: InteractivePayload | undefined;
  broadcastId: string | undefined;
  replyToId: string | undefined;
  respondable: boolean | undefined;
  createdAt: string;
}

/** The optional fields of `wire`, each in its own shape or left out. `from` is named in the log only. */
export function readInboundFields(
  wire: { interactive?: unknown; broadcastId?: unknown; replyToId?: unknown; respondable?: unknown; createdAt?: unknown },
  from: { sourceNode: string; id: string },
  now: Date = new Date(),
): InboundFields {
  const leftOut: string[] = [];
  const read = <T>(name: string, value: unknown, fits: (v: unknown) => T | undefined): T | undefined => {
    if (value === undefined || value === null) return undefined;
    const out = fits(value);
    if (out === undefined) leftOut.push(name);
    return out;
  };
  const id = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 && v.length <= ID_MAX ? v : undefined);

  const fields: InboundFields = {
    interactive: read('interactive', wire.interactive, (v) => {
      const parsed = InteractivePayloadSchema.safeParse(v);
      return parsed.success ? parsed.data as InteractivePayload : undefined;
    }),
    broadcastId: read('broadcastId', wire.broadcastId, id),
    replyToId: read('replyToId', wire.replyToId, id),
    respondable: read('respondable', wire.respondable, v => (typeof v === 'boolean' ? v : undefined)),
    createdAt: read('createdAt', wire.createdAt, (v) => {
      const at = typeof v === 'string' ? Date.parse(v) : NaN;
      return Number.isNaN(at) || at > now.getTime() + NONCE_WINDOW_MS ? undefined : new Date(at).toISOString();
    }) ?? now.toISOString(),
  };
  if (leftOut.length > 0) logger.warn('A message from another node had a field without its shape; the message is kept without it', { from: from.sourceNode, message: from.id.slice(0, 200), fields: leftOut });
  return fields;
}
