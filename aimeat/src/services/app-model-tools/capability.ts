/**
 * @file src/services/app-model-tools/capability.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The capability behind an app tool made from a data model. Such a tool has no stored
 *   capability: its `action_id` (`model:<app file>:<kind>:<verb>`) names the app of the account that
 *   holds the manifest, and the record every surface runs is made here from that name. So the REST
 *   route, the MCP tool, the metered call and the checkout reach it through the one lookup they already
 *   use (services/component-address/address.ts findBackingCapability), and nothing can be registered in its place:
 *   the capability writes take no source of the type `app-model`.
 * @structure modelCapability(actionId, ownerName) → CapabilityRecord | null
 * @usage const cap = modelCapability('model:deals.html:deal:list', 'alice');
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import type { CapabilityRecord } from '../../storage/interface.js';
import { parseBinding } from './binding.js';

const NEVER = '1970-01-01T00:00:00.000Z';

export function modelCapability(actionId: string, ownerName: string): CapabilityRecord | null {
  const binding = parseBinding(actionId);
  if (!binding) return null;
  return {
    id: actionId,
    name: `${binding.kind}_${binding.verb}`,
    summary: `The "${binding.verb}" of the "${binding.kind}" records that the app ${binding.filename} keeps, for the caller.`,
    ownerGhii: ownerName,
    visibility: 'public', scope: 'local', status: 'active',
    rejectionReason: null, deprecationMessage: null, replacedBy: null,
    source: { type: 'app-model', ref: actionId, version: '1' },
    authRequired: 'registered', callable: true,
    inputSchema: null, outputSchema: null, exports: null,
    usage: 'Call it as a tool of its app.', whenToUse: '', whenNotToUse: '', examples: [], dependencies: [],
    schemaHash: '', webhookUrl: null, cost: null, trustRequired: null,
    trust: { operatorReviewed: false, reviewedAt: null, vouchCount: 0, publisherTrustScore: 0, codeAudited: false, auditNotes: null },
    redactedFields: [], operatorOverride: null,
    stats: { totalInvocations: 0, successCount: 0, errorCount: 0, lastInvokedAt: null, avgResponseMs: 0, lastError: null },
    tags: [], createdAt: NEVER, updatedAt: NEVER,
  };
}
