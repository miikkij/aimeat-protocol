/**
 * @file src/routes/pat-approval-hooks.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The live-connection close that services/pat-approvals.ts needs when it ends what a
 *   revoked personal access token's session approved: the principal's connector tunnel and its open
 *   MCP sessions, both of which verified their credential once. Kept on the route side, because a
 *   service does not import the MCP layer, and one copy serves the four routes that end approvals
 *   (DELETE /v1/access/tokens/:id, POST /v1/agents/verify and device-authorize, the app-grant code
 *   exchange, POST /v1/ecosystem-apps/:userCode/approve).
 * @structure patApprovalHooks
 * @usage await revokePatAndChildren(storage, id, owner, patApprovalHooks);
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (security review M3).
 */
import type { PatApprovalHooks } from '../services/pat-approvals.js';
import { nodeContext } from '../services/node/context.js';
import { closeMcpSessionsForGaii } from '../mcp/session-registry.js';

/** Close a principal's tunnel and open MCP sessions, as a key rotation does (routes/agents/rekey.ts). */
export const patApprovalHooks: PatApprovalHooks = {
  closeConnections(principal: string): void {
    // The MCP sessions close even when the tunnel close throws; the caller logs what was thrown.
    try { nodeContext().tunnel?.closeForGaii(principal, 'rekeyed'); } finally { closeMcpSessionsForGaii(principal); }
  },
};
