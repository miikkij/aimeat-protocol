/**
 * @file src/services/mcp-client/internal/capability-use-setting.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node setting mcp.capability_use_approval (AIMEAT_MCP_CAPABILITY_USE_APPROVAL): who is
 *   asked before another account's capability runs a tool on an MCP server where each person signs in
 *   with their own account (capability-consent.ts). Three values, ordered from open to strict:
 *     off        nothing asks; another account's capability runs on the caller's own sign-in.
 *     operators  (default) a capability published by an account with the operator role runs without
 *                asking; every other account's asks once. The operator already holds every right on
 *                the node, so exempting the operator's own capabilities gives no protection away.
 *     ask        every first use of another account's capability asks once, the operator's included.
 *   It is a setting because one operator wants the automation and another wants the question
 *   (Jouni, 2026-11-03). The operator, or an operator's agent with the operator permission, changes it.
 * @structure CAPABILITY_USE_APPROVAL_PATH · CAPABILITY_USE_APPROVAL_LABEL
 * @usage import { CAPABILITY_USE_APPROVAL_PATH } from './capability-use-setting.js';
 * @version-history
 *   v1.2.0 — 2026-12-24 — An operator's agent changes it either way; capabilityUseApprovalLoosens and
 *     capabilityUseApprovalChangeRefusal are removed (security review, item 50.5a; Jouni, 2026-12-24).
 *   v1.1.0 — 2026-11-04 — The order and the refusal's words moved onto the setting's row
 *     (config-schema-access.ts), judged by config-strictness.ts, which every config write and reset path
 *     asks; the answers are the same (codebase analysis 2026-11-03, item B4).
 *   v1.0.0 — 2026-11-03 — Initial (secaudit2026nov02d round 13b).
 */
import { CAPABILITY_USE_APPROVAL_LABEL } from '../../../config/types-agent-access.js';

export const CAPABILITY_USE_APPROVAL_PATH = 'mcp.capability_use_approval';
/** The setting's name as the Config tab shows it in English (dashboard.cfg_mcp_capability_use_approval). */
export { CAPABILITY_USE_APPROVAL_LABEL };
