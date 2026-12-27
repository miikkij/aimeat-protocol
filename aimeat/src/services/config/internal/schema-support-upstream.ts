/**
 * @file src/services/config/internal/schema-support-upstream.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The config rows of how this node offers support (config/support-upstream.ts): the
 *   switch for the Support item and form, and the node that answers this node's support. Its own
 *   file because schema.ts is at the line ceiling; the section `support` is a group of its own on the
 *   Config page (public/views/admin/config-layout.js DOMAINS).
 *
 *   The switch applies at once (services/federation/support-upstream.ts supportKind reads it on every
 *   request). The link is made at start, so the four node rows apply at the next restart. The
 *   operator switches the link itself off on the Federation page, and that choice holds over a
 *   restart whatever these rows say.
 * @structure SUPPORT_UPSTREAM_CONFIG_FIELDS
 * @usage import { SUPPORT_UPSTREAM_CONFIG_FIELDS } from './schema-support-upstream.js';
 * @version-history
 *   v1.1.0 — 2026-12-11 — support.enabled, the rows move from federation.support_upstream_* to the
 *     section support (support.upstream_*), and the support node may be this node itself.
 *   v1.0.0 — 2026-12-11 — Initial (wish-myyty-paikka-k-ynnistyy-tukiyhteys-valmiina-ja-yl-palkissa-o).
 */
import type { SupportUpstreamConfig } from '../../../config/support-upstream.js';
import type { ConfigFieldShape } from '../field-def.js';

/** An https address, or http on this machine for a local pair of nodes; empty for none. */
const address = (v: unknown): boolean => v === '' || (typeof v === 'string' && v.length <= 300
  && /^(https:\/\/[^\s/@]+|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)(\/\S*)?$/.test(v));
const nodeId = (v: unknown): boolean => v === '' || (typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(v));
const ed25519 = (v: unknown): boolean => v === '' || (typeof v === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(v));
const invite = (v: unknown): boolean => typeof v === 'string' && v.length <= 200;
const bool = (v: unknown): boolean => typeof v === 'boolean';

export const SUPPORT_UPSTREAM_CONFIG_FIELDS: ConfigFieldShape<keyof SupportUpstreamConfig>[] = [
  {
    key: 'supportEnabled', dotPath: 'support.enabled', envVar: 'AIMEAT_SUPPORT_ENABLED',
    type: 'boolean', validate: bool, immutable: false,
    description: 'A signed-in person finds Support in the top bar and a short form (subject, message) when there is a way to support: the support node below, '
      + 'this server as its own support node, or a contact address. Off: no Support item, no form, and the chat\'s link writes to the operator as before. support@operators still works either way. On by default',
  },
  {
    key: 'supportUpstreamUrl', dotPath: 'support.upstream_url', envVar: 'AIMEAT_SUPPORT_UPSTREAM_URL',
    type: 'string', validate: address, immutable: false, applies: 'restart',
    description: 'The node that answers this server\'s support. With its node id and key below, this server links to it at start, and support@operators and the Support form reach the people who run that node instead of this server\'s own operators. '
      + 'Empty for none (the default), or when the node id below is this server\'s own: support reaches this server\'s operators. https, or http on this machine for a local test',
  },
  {
    key: 'supportUpstreamNodeId', dotPath: 'support.upstream_node_id', envVar: 'AIMEAT_SUPPORT_UPSTREAM_NODE_ID',
    type: 'string', validate: nodeId, immutable: false, applies: 'restart',
    description: 'The node id of that node, checked against its node card before anything is linked. This server\'s own node id makes this server its own support node: nothing is linked, and the Support form reaches this server\'s operators',
  },
  {
    key: 'supportUpstreamPublicKey', dotPath: 'support.upstream_public_key', envVar: 'AIMEAT_SUPPORT_UPSTREAM_PUBLIC_KEY',
    type: 'string', validate: ed25519, immutable: false, applies: 'restart',
    description: 'The Ed25519 key of that node (base64), checked against its node card; a card with another key links nothing. Not needed when the support node is this server',
  },
  {
    key: 'supportUpstreamInvite', dotPath: 'support.upstream_invite', envVar: 'AIMEAT_SUPPORT_UPSTREAM_INVITE',
    type: 'string', validate: invite, immutable: false, applies: 'restart', adminDisplay: 'configured',
    description: 'The one-time code that node made for this server, so it accepts the link without its operator. Without one, or once it is used, the link waits until that node\'s operator allows it (secret)',
  },
];
