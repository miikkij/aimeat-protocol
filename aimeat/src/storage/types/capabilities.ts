/**
 * @file src/storage/types/capabilities.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The CAPABILITY LAYER record types — a capability, what it exports, what it depends
 *   on, how far it is trusted, and the filter the discovery list is read through.
 *
 *   Extracted from ./agents-messaging.ts, which had grown past the 800-line ceiling and was carrying
 *   two unrelated subjects under one name: a capability is not a message. Pure extraction — the
 *   declarations below are byte-identical to what that file held, and it re-exports them, so every
 *   existing `import { CapabilityRecord } from '../storage/interface.js'` keeps resolving.
 * @usage
 *   import type { CapabilityRecord } from '../storage/interface.js';
 * @version-history
 *   2026-12-27 — CapabilityFilter.leaveOutWithheld (consumer accounts phase 5).
 *   2026-12-25 — Source type 'app-model': a tool made from an app's data model.
 *   2026-12-22 — CapabilityStats.lastErrorReported: whose words the last error text is (security review portion 33).
 *   2026-12-16 — CapabilityVisibility adds network and tag:<t>; CapabilityFilter.alsoVisibilities lists the active entries a network caller reaches (federation phase C.2).
 *   v1.0.0 — 2026-08-01 — Extracted from types/agents-messaging.ts (max-file-lines).
 *   v1.1.0 — 2026-09-03 — Source types 'app-tool' and 'offering': the registry is a projection of
 *     every source an agent can find by name here (wish-kyvykkyydet-rekisteri-ja-sivu).
 *   v1.2.0 — 2026-10-13 — CapabilityRecord.cost.toll_morsels; `cost.morsels` is its deprecated name
 *     (decision-4-0-0-sharing-morsel-price-ja-cost-morsels-saavat-nimen-toll).
 */
// ── Capability Layer ────────────────────────────────────────────────

/** Who reaches a capability: its owner's side, any signed-in account, anyone, or a network (federation phase C.2). */
export type CapabilityVisibility = 'private' | 'owner' | 'public' | 'network' | `tag:${string}`;

export interface CapabilitySource {
  // 'ecosystem' = invocation routed over the connect-tunnel to a bound GEAI; ref = 'eco:{app}:{capId}'.
  // 'app-tool' = a sellable tool from an app's `apps.{appId}.tools` manifest; ref = 'app-tool:{owner}/{appId}:{tool}'.
  // 'offering' = an agent's published offer from `agents.{agent}.offers`; ref = 'offering:{owner}/{agent}:{offerId}'.
  // Both are discovery entries (callable: false): the call goes through the contract door their usage names.
  /**
   * `mcp` is a tool on a remote MCP server this node has attached. `ref` is `{serverSlug}/{tool}`,
   * and the invoke path resolves it through the SAME access rule, grant and meter a direct call
   * would go through — publishing a capability over one does not widen what it can reach.
   */
  /**
   * `ai-function` is an AI function (services/ai-functions/): `ref` is `aifn:{owner}/{name}`, equal to
   * the row's id, and the row is written by the function service only, never by a capability write.
   * `app-model` is a tool made from an app's data model (services/app-model-tools/): `ref` is
   * `model:{app file}:{kind}:{verb}`. Never stored: the record is made when the tool is called.
   */
  type: 'extension' | 'action' | 'cortex' | 'app' | 'manual' | 'ecosystem' | 'app-tool' | 'offering' | 'mcp' | 'ai-function' | 'app-model';
  ref: string;
  version: string;
}

export interface CapabilityExport {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  example: { input: Record<string, unknown>; output: Record<string, unknown> } | null;
}

export interface CapabilityDependency {
  type: 'sdk' | 'capability';
  id: string;
  required: boolean;
  minVersion: string | null;
}

export interface CapabilityTrust {
  operatorReviewed: boolean;
  reviewedAt: string | null;
  vouchCount: number;
  publisherTrustScore: number;
  codeAudited: boolean;
  auditNotes: string | null;
}

export interface CapabilityStats {
  totalInvocations: number;
  successCount: number;
  errorCount: number;
  lastInvokedAt: string | null;
  avgResponseMs: number;
  lastError: string | null;
  /** `lastError` was reported to the telemetry route by the owner's side. Absent: the node took it from a caller's failed call. */
  lastErrorReported?: true;
}

export interface CapabilityOverride {
  summary?: string;
  visibility?: CapabilityVisibility;
  disabled?: boolean;
  notes?: string;
}

export interface CapabilityRecord {
  id: string;
  name: string;
  summary: string;
  ownerGhii: string;
  visibility: CapabilityVisibility;
  scope: 'local';
  status: 'draft' | 'pending_review' | 'active' | 'deprecated' | 'rejected' | 'disabled';
  rejectionReason: string | null;
  deprecationMessage: string | null;
  replacedBy: string | null;
  source: CapabilitySource;
  authRequired: 'none' | 'anonymous' | 'registered';
  callable: boolean;
  inputSchema: Record<string, unknown> | null;
  outputSchema: Record<string, unknown> | null;
  exports: CapabilityExport[] | null;
  usage: string;
  whenToUse: string;
  whenNotToUse: string;
  examples: Array<{ description: string; input: Record<string, unknown>; output: Record<string, unknown> }>;
  dependencies: CapabilityDependency[];
  schemaHash: string;
  webhookUrl: string | null;
  /**
   * The pacing amount in morsels per use, never a price. `morsels` was its name until 4.0.0: a write
   * may still send it (services/morsel/toll-morsels-names.ts) and a row stored with it reads as toll_morsels
   * (utils/toll-name.ts).
   */
  cost: { toll_morsels: number; perUnit?: string } | null;
  trustRequired: number | null;
  trust: CapabilityTrust;
  redactedFields: string[];
  operatorOverride: CapabilityOverride | null;
  stats: CapabilityStats;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface CapabilityLogEntry {
  id: string;
  capabilityId: string;
  callerGhii: string;
  input: Record<string, unknown>;
  status: 'success' | 'error';
  durationMs: number;
  error: string | null;
  timestamp: string;
}

export interface CapabilityFilter {
  ownerGhii?: string;
  /** A GHII: the entries this person registered and the ones their agents did (`claude#<this>`). */
  ownerSideOf?: string;
  visibility?: string;
  /** When set to a GHII, restricts results to `(visibility='public' AND status='active') OR
   *  ownerGhii=<this>`: other owners' published capabilities plus the caller's OWN (any visibility,
   *  any status). Stops a registered non-owner from seeing other owners' private rows
   *  (webhookUrl/ownerGhii), drafts, entries waiting for review and rejected ones via the list. */
  publicOrOwner?: string;
  /**
   * Network visibility words the caller reaches (`network`, `tag:<t>`; federation phase C.2,
   * services/federation/network/visibility-reach.ts): an active entry carrying one of them is listed
   * too, beside what `visibility` or `publicOrOwner` lets through.
   */
  alsoVisibilities?: string[];
  /** Only entries for a network: visibility `network` or `tag:<t>` (federation phase C.3, the network's directory). */
  networkVisible?: boolean;
  /** Without the entries of closed accounts and of actions decided against (storage/withheld-state.ts): every list a stranger reads. */
  leaveOutWithheld?: boolean;
  status?: string;
  sourceType?: string;
  callable?: boolean;
  authRequired?: string;
  tags?: string[];
  search?: string;
  page?: number;
  perPage?: number;
}

