/**
 * @file src/models/network-agreement-schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The input shapes of a network agreement (federation phase 4, 4.4; 5.4) that the REST
 *   routes (routes/federation-peer/agreements.ts) and the MCP tool's catalog entry
 *   (tool-catalog/definitions/network-agreement.ts) both read: the role map, the settlement terms and
 *   the agreement id. Each surface wrote them out before 2026-12-16; they were the same that day
 *   (portion 17 coherence remark 23).
 * @structure AgreementRoleId · AgreementRoleMap · AgreementSettlementInput · AgreementIdInput
 * @usage import { AgreementRoleMap, AgreementSettlementInput } from '../models/network-agreement-schemas.js';
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial: moved as they were from the route and the catalog entry.
 */
import { z } from 'zod';

/** A role id of a network. */
export const AgreementRoleId = z.string().min(1).max(63);

/** One network's role map: the partner's role id → this network's role id. */
export const AgreementRoleMap = z.record(AgreementRoleId, AgreementRoleId);

/** How the members of two networks settle work between their servers, signed with the agreement. */
export const AgreementSettlementInput = z.object({
  period_days: z.number().int().min(1).max(366),
  cap_morsels: z.number().int().min(0).optional(),
}).strict();

/** An agreement id, `agr-…`. */
export const AgreementIdInput = z.string().min(8).max(80).regex(/^agr-[A-Za-z0-9_-]+$/);
