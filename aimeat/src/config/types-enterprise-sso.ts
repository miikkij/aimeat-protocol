/**
 * @file src/config/types-enterprise-sso.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Enterprise SSO configuration (BR-04): the two runtime switches for organisation
 *   sign-in (SAML) and provisioning (SCIM). Mixed into AimeatConfig the same way
 *   SocialLoginConfig is. Both are ORDINARY runtime-mutable config keys on purpose: an
 *   organisation node's host pins them read-only with AIMEAT_SEALED_CONFIG_KEYS
 *   (services/config/sealing.ts) rather than with a new immutable flag — sealing is the existing
 *   mechanism for "the second party may read this and must not change it".
 * @structure EnterpriseSsoConfig.
 * @usage export interface AimeatConfig extends …, EnterpriseSsoConfig { … }
 * @version-history
 *   v1.1.2 — 2026-12-24 — A comment only: who switches the MCP grant on (security review, item 50.5a).
 *   v1.1.1 — 2026-12-06 — The agent list's route file is named at its new path (routes/scim/scim-agents.ts).
 *   v1.1.0 — 2026-12-05 — mcpEnterpriseManagedAuth: the organisation's identity provider may decide MCP access.
 *   v1.1.0 — 2026-12-05 — ssoScimAgentList: the read-only agent list on the SCIM endpoint, off by default.
 *   v1.0.0 — 2026-08-23 — Initial (BR-04 phase 1).
 */

export interface EnterpriseSsoConfig {
  /**
   * Master switch for the public SSO doors: SAML login, the ACS, the SCIM endpoint and the public
   * SP metadata all answer 503 FEATURE_DISABLED when off. The operator's connection-management
   * routes stay available either way, so a node is configured first and switched on second.
   * Default false. Env AIMEAT_SSO_ENABLED, dot-path sso.enabled.
   */
  ssoEnabled: boolean;
  /**
   * Freeze connection management: every write to /v1/admin/sso/* answers 403 while set. For an
   * organisation node whose host wants "who may sign in" to take a deploy, seal THIS key —
   * then no operator session can thaw it. Default false. Env AIMEAT_SSO_CONNECTIONS_LOCKED,
   * dot-path sso.connections_locked.
   */
  ssoConnectionsLocked: boolean;
  /**
   * MCP Enterprise-Managed Authorization: the MCP token endpoint exchanges an identity assertion
   * (ID-JAG) from an SSO connection's trusted issuer for an access token, and makes the agent
   * without the owner's approval step (services/sso/ema/). Works only while ssoEnabled is on too.
   * Default false. The operator, or an operator's agent holding operator:admin, switches it on and off.
   * Env AIMEAT_MCP_ENTERPRISE_MANAGED_AUTH, dot-path mcp.enterprise_managed_auth.
   */
  mcpEnterpriseManagedAuth: boolean;
  /**
   * The read-only agent list on the SCIM endpoint (routes/scim/scim-agents.ts): a security tool that
   * holds a connection's SCIM token reads every agent of every account with its permission words.
   * While false the address answers as an address that does not exist, to every caller.
   * Default false. Env AIMEAT_SSO_SCIM_AGENT_LIST, dot-path sso.scim_agent_list.
   */
  ssoScimAgentList: boolean;
}
