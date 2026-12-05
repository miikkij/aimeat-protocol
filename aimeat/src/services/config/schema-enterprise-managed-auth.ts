/**
 * @file src/services/config/schema-enterprise-managed-auth.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The config row of MCP Enterprise-Managed Authorization (config/types-enterprise-sso.ts):
 *   whether the MCP token endpoint exchanges an identity assertion from an SSO connection's trusted
 *   issuer for an access token (services/sso/ema/). Its own file because schema.ts is at the line
 *   ceiling; placed in the schema after the SSO rows.
 *
 *   AN AI MAY ONLY SWITCH IT OFF (services/config/strictness.ts). Off is the strict value: while it
 *   is on, an organisation's identity provider connects an AI to a person's account without that
 *   person's approval step. Switching it on, or removing its saved value, is refused to an AI
 *   credential with PERSON_REQUIRED on every path that writes settings.
 * @structure ENTERPRISE_MANAGED_AUTH_FIELD
 * @usage import { ENTERPRISE_MANAGED_AUTH_FIELD } from './schema-enterprise-managed-auth.js';
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial: mcp.enterprise_managed_auth
 *     (wish-yrityksen-tunnistuspalvelu-p-tt-mcp-p-syst).
 */
import type { EnterpriseSsoConfig } from '../../config/types-enterprise-sso.js';
import type { ConfigFieldShape } from './field-def.js';

export const ENTERPRISE_MANAGED_AUTH_PATH = 'mcp.enterprise_managed_auth';

export const ENTERPRISE_MANAGED_AUTH_FIELD: ConfigFieldShape<keyof EnterpriseSsoConfig> = {
  key: 'mcpEnterpriseManagedAuth', dotPath: ENTERPRISE_MANAGED_AUTH_PATH, envVar: 'AIMEAT_MCP_ENTERPRISE_MANAGED_AUTH',
  type: 'boolean', validate: (v: unknown): boolean => typeof v === 'boolean', immutable: false,
  aiMayOnlyTighten: {
    order: [],
    // Off is strict: any move to on loosens, whatever the value was before.
    loosens: (from, to) => from !== true && to === true,
    refusal: () => ({
      details: { setting: ENTERPRISE_MANAGED_AUTH_PATH, from: false, to: true },
      message: `Switching ${ENTERPRISE_MANAGED_AUTH_PATH} on lets an organisation's identity provider connect an AI to a person's account without that person approving it, so an AI does not make that change. `
        + 'The operator makes it on the admin Config page, signed in themselves. An AI may still switch it off.',
    }),
  },
  description: 'An organisation\'s identity provider decides who may connect an AI to this server over MCP (MCP Enterprise-Managed Authorization). '
    + 'The AI program presents a signed statement from the identity provider of an organisation sign-in connection, and this server gives it access as that person without the person\'s approval step. '
    + 'The person\'s group at the identity provider selects a ready-made permission set, the person sees the agent and can narrow or delete it, and nobody can give it more than the group\'s set. '
    + 'Works only while organisation sign-in (sso.enabled) is on and a connection names the identity provider. Off by default',
};
