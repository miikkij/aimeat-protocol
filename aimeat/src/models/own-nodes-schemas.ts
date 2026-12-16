/**
 * @file src/models/own-nodes-schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The input shape of an own-node rule (federation phase C.1): what the people of a role,
 *   or the hub's own people, may attach as their own nodes. The REST routes (routes/federation-peer/
 *   network.ts for a role, own-nodes.ts for the hub's rule) and the MCP catalog entry
 *   (tool-catalog/definitions/federation-network.ts) all read this one shape.
 * @structure OWN_NODE_KIND_WORDS · OwnNodesRuleInput
 * @usage import { OwnNodesRuleInput } from '../models/own-nodes-schemas.js';
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (federation phase C.1).
 */
import { z } from 'zod';

/** The kinds of a person's own node, as services/federation/network/documents.ts OWN_NODE_KINDS names them. */
export const OWN_NODE_KIND_WORDS = ['backup', 'trial', 'device', 'work', 'capability'] as const;

/** { kinds, max, as_role }: the kinds allowed, the most per person (1 to 20) and the role an own node gets. */
export const OwnNodesRuleInput = z.object({
  kinds: z.array(z.enum(OWN_NODE_KIND_WORDS)).min(1).max(OWN_NODE_KIND_WORDS.length),
  max: z.number().int().min(1).max(20),
  as_role: z.string().min(2).max(48),
}).strict();
