/**
 * @file src/services/config/internal/schema-mcp-gateway.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The config rows of the node as an MCP gateway (config/types-mcp-proxy.ts): what the
 *   node does with a call it proxies to an attached MCP server. Its own file because schema.ts is at
 *   the line ceiling; spread into the schema after the stdio rows.
 * @structure MCP_GATEWAY_CONFIG_FIELDS
 * @usage import { MCP_GATEWAY_CONFIG_FIELDS } from './schema-mcp-gateway.js';
 * @version-history
 *   2026-12-24 — An operator's agent with the operator permission switches the three either way (security
 *     review, item 50.5a; Jouni, 2026-12-24).
 *   v1.0.0 — 2026-12-05 — Initial: mcp.remote_classification_check, mcp.remote_digests and
 *     mcp.remote_registry_only (wish-mcp-yhdysk-yt-v-l-htev-n-sis-ll-n-tarkistus-ja-vain-luettelo).
 */
import type { McpProxyConfig } from '../../../config/types-mcp-proxy.js';
import type { ConfigFieldShape } from '../field-def.js';

const bool = (v: unknown): boolean => typeof v === 'boolean';

export const MCP_GATEWAY_CONFIG_FIELDS: ConfigFieldShape<keyof McpProxyConfig>[] = [
  {
    key: 'mcpRemoteClassificationCheck', dotPath: 'mcp.remote_classification_check', envVar: 'AIMEAT_MCP_REMOTE_CLASSIFICATION_CHECK',
    type: 'boolean', validate: bool, immutable: false,
    description: 'Before this server passes an AI\'s call on to an attached MCP server, it reads the text of the call\'s arguments with the classification detection rules. '
      + 'When a rule matches, the classification decides as it does for every other way out: content the AI may not read or send is not sent, the AI is told why, and the stopped call is recorded. '
      + 'It reads the arguments only: content no rule matches goes through, and so does a call a person makes signed in themselves. It decides nothing while classification is off',
  },
  {
    key: 'mcpRemoteDigests', dotPath: 'mcp.remote_digests', envVar: 'AIMEAT_MCP_REMOTE_DIGESTS',
    type: 'boolean', validate: bool, immutable: false,
    description: 'Each call this server passes on to an attached MCP server is recorded with a digest of its arguments and a digest of the answer, so two records can be compared without keeping the content. '
      + 'The digests are keyed with a secret that stays on this server, so nobody can find a short argument by trying values',
  },
  {
    key: 'mcpRemoteRegistryOnly', dotPath: 'mcp.remote_registry_only', envVar: 'AIMEAT_MCP_REMOTE_REGISTRY_ONLY',
    type: 'boolean', validate: bool, immutable: false,
    description: 'Only the MCP servers the operator put in this server\'s own list can be attached and called. A person or a group cannot attach a server of their own, '
      + 'and one attached before stays listed but is not called, with the reason. Off by default',
  },
];
