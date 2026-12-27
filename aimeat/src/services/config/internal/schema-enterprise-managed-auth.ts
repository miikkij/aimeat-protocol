/**
 * @file src/services/config/internal/schema-enterprise-managed-auth.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The config row of MCP Enterprise-Managed Authorization (config/types-enterprise-sso.ts):
 *   whether the MCP token endpoint exchanges an identity assertion from an SSO connection's trusted
 *   issuer for an access token (services/sso/ema/). Its own file because schema.ts is at the line
 *   ceiling; placed in the schema after the SSO rows.
 * @structure ENTERPRISE_MANAGED_AUTH_FIELD
 * @usage import { ENTERPRISE_MANAGED_AUTH_FIELD } from './schema-enterprise-managed-auth.js';
 * @version-history
 *   2026-12-24 — An operator's agent with the operator permission switches it either way (security review,
 *     item 50.5a; Jouni, 2026-12-24).
 *   v1.0.0 — 2026-12-05 — Initial: mcp.enterprise_managed_auth
 *     (wish-yrityksen-tunnistuspalvelu-p-tt-mcp-p-syst).
 */
import type { EnterpriseSsoConfig } from '../../../config/types-enterprise-sso.js';
import type { ConfigFieldShape } from '../field-def.js';

export const ENTERPRISE_MANAGED_AUTH_PATH = 'mcp.enterprise_managed_auth';

export const ENTERPRISE_MANAGED_AUTH_FIELD: ConfigFieldShape<keyof EnterpriseSsoConfig> = {
  key: 'mcpEnterpriseManagedAuth', dotPath: ENTERPRISE_MANAGED_AUTH_PATH, envVar: 'AIMEAT_MCP_ENTERPRISE_MANAGED_AUTH',
  type: 'boolean', validate: (v: unknown): boolean => typeof v === 'boolean', immutable: false,
  description: 'An organisation\'s identity provider decides who may connect an AI to this server over MCP (MCP Enterprise-Managed Authorization). '
    + 'The AI program presents a signed statement from the identity provider of an organisation sign-in connection, and this server gives it access as that person without the person\'s approval step. '
    + 'The person\'s group at the identity provider selects a ready-made permission set, the person sees the agent and can narrow or delete it, and nobody can give it more than the group\'s set. '
    + 'Works only while organisation sign-in (sso.enabled) is on and a connection names the identity provider. Off by default',
};
