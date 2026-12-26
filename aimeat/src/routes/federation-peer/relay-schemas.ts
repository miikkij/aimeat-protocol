/**
 * @file src/routes/federation-peer/relay-schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The body schema of a relayed envelope (services/federation/network/internal/relay-envelope.ts),
 *   one for every route that takes one: a member to its hub and a hub to a member (network.ts), and a
 *   hub to the partner hub of an agreement (agreements.ts; federation phase 5.2).
 * @structure HubIdSchema · SignedDocumentSchema · EnvelopeSchema
 * @version-history
 *   v1.1.0 — 2026-12-15 — The envelope type `work`: a step of work between two servers (federation phase 5.3).
 *   v1.0.0 — 2026-12-15 — Moved from network.ts, with the partner network's fields (federation phase 5.2).
 */
import { z } from 'zod';

/** A node id, as a network names its hub or a member. */
export const HubIdSchema = z.string().min(3).max(128).regex(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
export const SignedDocumentSchema = z.object({ text: z.string().min(1).max(65536), signature: z.string().min(1).max(512), pq_signature: z.string().max(16384).optional() }).strict();
const NetworkId = z.string().min(2).max(48);

/** An envelope one member sends another through the hub, or through two hubs of an agreement. */
export const EnvelopeSchema = z.object({
  kind: z.literal('aimeat.relayed/v1'),
  type: z.enum(['message', 'receipt', 'reaction', 'work']),
  id: z.string().uuid(),
  network: NetworkId,
  hub: HubIdSchema,
  from_node: HubIdSchema,
  to_node: HubIdSchema,
  /** A member of the partner network of an agreement: its network, its hub, and the agreement. */
  to_network: NetworkId.optional(),
  to_hub: HubIdSchema.optional(),
  agreement: z.string().min(8).max(80).regex(/^agr-[A-Za-z0-9_-]+$/).optional(),
  sent_at: z.string().min(10).max(40),
  sender_credential: SignedDocumentSchema,
  box: z.object({
    v: z.literal(1), epk: z.string().max(100), kct: z.string().max(2000), iv: z.string().max(40),
    ct: z.string().max(3_000_000), tag: z.string().max(40),
  }).strict(),
  signature: z.string().min(1).max(512),
}).strict();
