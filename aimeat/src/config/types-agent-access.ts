/**
 * @file src/config/types-agent-access.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The settings that bound what an agent, an ecosystem app or an app may reach, mixed
 *   into AimeatConfig. Moved out of config-types.ts unchanged when that file reached the 800-line
 *   ceiling, in the change that added appOriginSignInRefuse.
 * @structure MCP_CAPABILITY_USE_APPROVAL_VALUES · McpCapabilityUseApproval · CAPABILITY_USE_APPROVAL_LABEL ·
 *   mcpCapabilityUseApprovalFrom · AgentAccessConfig
 * @usage import type { AgentAccessConfig } from './types-agent-access.js';
 * @version-history
 *   2026-12-24 — A comment no longer says an AI may only tighten a setting (security review, item 50.5a).
 *   2026-12-05 — approvedClients, approvedClientList: the operator's list of approved AI programs
 *     (services/ai-tools-inventory/approved-clients.ts).
 *   2026-12-03 — agentPolicyLevel, agentPolicyAlwaysAsk: the node's floor for the agent policy of
 *     every organism and workspace (services/place/agent-policy.ts).
 *   2026-11-26 — operatorServices (agents.operator_services, config/operator-services.ts).
 *   2026-11-20 — standingEnabled, standingMoney, standingDelete (services/ai-standing/words.ts).
 *   2026-11-04 —CAPABILITY_USE_APPROVAL_LABEL moved here from services/mcp-client/internal/capability-use-setting.ts
 *     unchanged, which re-exports it (codebase analysis 2026-11-03, item B4).
 *   v1.1.0 — 2026-11-03 — mcpCapabilityUseApproval (AIMEAT_MCP_CAPABILITY_USE_APPROVAL: off, operators,
 *     ask; default operators), secaudit2026nov02d round 13b.
 *   v1.0.0 — 2026-10-04 — Moved from config-types.ts (a pure move), with appOriginSignInRefuse added.
 */
import type { OperatorServiceEntry } from './operator-services.js';

/**
 * Whether another account's capability over an MCP server where each person signs in with their own
 * account asks the caller's account first (services/mcp-client/capability-consent.ts). Ordered from
 * open to strict: off (nothing asks), operators (a capability of an operator account runs unasked,
 * every other account's asks once), ask (every other account's asks once).
 */
export const MCP_CAPABILITY_USE_APPROVAL_VALUES = ['off', 'operators', 'ask'] as const;
export type McpCapabilityUseApproval = typeof MCP_CAPABILITY_USE_APPROVAL_VALUES[number];

/**
 * The setting's name as the Config tab shows it in English (dashboard.cfg_mcp_capability_use_approval).
 * services/mcp-client/internal/capability-use-setting.ts exports it under the same name.
 */
export const CAPABILITY_USE_APPROVAL_LABEL = 'Approval for other accounts\' tools';

/** The environment's value when it is one of the values, `operators` otherwise. */
export function mcpCapabilityUseApprovalFrom(raw: string | undefined): McpCapabilityUseApproval {
  const v = (raw ?? '').trim().toLowerCase();
  return (MCP_CAPABILITY_USE_APPROVAL_VALUES as readonly string[]).includes(v) ? v as McpCapabilityUseApproval : 'operators';
}

export interface AgentAccessConfig {
  // Scoped Agent Capabilities (REQ-006)
  defaultAgentScopes: string[];
  maxAgentScopes: string[];
  /** An owner may give permissions to every one of their AIs at once, so the AIs act without asking
   *  each time (services/ai-standing/). Default true. */
  standingEnabled: boolean;
  /** An owner may give the money permissions that way too (payment keys, payable beneficiaries). Default false. */
  standingMoney: boolean;
  /** An owner may give the delete permissions that way too (purge memory, delete an agent, delete mail). Default false. */
  standingDelete: boolean;
  /** The node's floor for every organism's and workspace's agent policy (services/place/agent-policy.ts):
   *  the loosest autonomy level any of them may have, L1 to L5, or '' for no floor. Default ''. */
  agentPolicyLevel: string;
  /** Acts every agent asks a person before on this node, whatever an organism or a workspace says
   *  (write, publish, structure, delete, send, pay, or an always-gate class). Default empty. */
  agentPolicyAlwaysAsk: string[];
  /** Same-owner device-auth auto-approval (owner or same-owner agent; no cross-owner, no scope escalation). Default true. */
  sameOwnerAutoApprove: boolean;
  /** The operator may give a person's connector its anchor and move their named agents onto a key
   *  (routes/admin/owner-connector.ts), AIMEAT_AGENT_OPERATOR_ANCHORS. Default false. */
  agentOperatorAnchors: boolean;
  /** Agent mandates (services/mandate/): an owner may have the node sign a statement of what an agent
   *  may do in whose name, for a counterparty to check. Default false: no mandate is made or shown. */
  agentMandates: boolean;
  /** The longest validity a mandate may have, in days (AIMEAT_AGENT_MANDATE_MAX_DAYS). Default 365. */
  agentMandateMaxDays: number;
  /** Only the AI programs on approvedClientList sign in over MCP OAuth (agents.approved_clients,
   *  services/ai-tools-inventory/approved-clients.ts). Default false: no program is refused. */
  approvedClients: boolean;
  /** The approved AI programs, by the id the inventory shows (agents.approved_client_list). Default empty. */
  approvedClientList: string[];
  /** The outside services the operator switched on for every account (agents.operator_services,
   *  config/operator-services.ts). Default empty: none. */
  operatorServices: OperatorServiceEntry[];
  /** The operator may stop every agent on the node (agents.operator_stop_all, services/agent/stop-all.ts).
   *  Default false: an operator stops another person's agents only by closing the account. Every
   *  owner sees whether it is on. */
  operatorStopAll: boolean;
  /** Refuse sign-in and registration from an app (middleware/app-origin-sign-in.ts). Default false:
   *  each request that would be refused is logged, and nothing is refused yet. */
  appOriginSignInRefuse: boolean;
  /** F1: enforce per-agent scopes on the /v1/mcp tool surface (default true; false = warn-only). */
  mcpEnforceScopes: boolean;
  /** Close an MCP session after this many minutes without a request (fractions allowed, floor
   *  0.05 -- the sub-minute range exists for tests; run production at 30-120). Each session
   *  holds a full tool catalog in memory, and most clients never send the DELETE that would
   *  end it — they just stop talking. A reaped client re-initializes on its next call. */
  mcpSessionIdleMinutes: number;
  /** How often the idle sweep looks, in ms. Read once at boot; the E2E runner pins it to 1000. */
  mcpSessionSweepMs: number;
  /** MCP Tasks extension (mcp/tasks-extension.ts): a tools/call from a client that declares the
   *  extension and has not finished after this many ms answers with a task handle. 0 = at once. */
  mcpTaskAfterMs: number;
  /** Another account's capability on a personal sign-in MCP server: off · operators (default) · ask.
   *  Read on every call (services/mcp-client/capability-consent.ts). */
  mcpCapabilityUseApproval: McpCapabilityUseApproval;

  // Ecosystem application (GEAI) scope bounds — parallel to the agent knobs above, so an operator
  // can bound ecosystem connections independently of agents.
  defaultEcoScopes: string[];
  maxEcoScopes: string[];
}
