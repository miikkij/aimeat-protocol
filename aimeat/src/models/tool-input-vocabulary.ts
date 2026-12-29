/**
 * @file src/models/tool-input-vocabulary.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The word lists and limits a tool's input schema states, kept where both the tool
 *   catalog and the code that acts on them can import them (secaudit 2026-10, M3). The catalog
 *   imports nothing above utils/ and models/, and each of these lived in a service or a route
 *   module, so they moved here unchanged and the module they came from re-exports them.
 * @structure OWNER_REPORTS · NODE_REPORTS · USAGE_REPORT_PARAMS · FLAG_TARGET_TYPES · FLAG_REASONS ·
 *   OVERVIEW_SECTIONS · BENEFICIARIES_MAX · MEMORY_LIST_MAX_LIMIT · FONT_KINDS
 * @usage import { FLAG_REASONS } from '../models/tool-input-vocabulary.js';
 * @version-history
 *   2026-12-30 — OWNER_REPORTS and NODE_REPORTS gain skill, and REPORT_SURFACE says which rows it reads.
 *   2026-12-27 — FLAG_TARGET_TYPES: every kind of content, the account, and a bare link (consumer accounts phase 5).
 *   2026-12-25 — OVERVIEW_SECTIONS gains parts, the search over every kind of ready part.
 *   2026-12-23 — The limits of a revenue split declaration: weight, texts, splits per account (security review
 *     portion 43, F-dc545d91dd, F-fc3216e7c9).
 *   2026-11-20 — OWNER_REPORTS gains value, NODE_REPORTS value and rhythm (value signals, phase 2).
 *   v1.1.0 — 2026-11-14 — NODE_REPORTS moved unchanged from services/usage/usage-read.ts, and
 *     USAGE_REPORT_PARAMS: aimeat_admin_usage states the node reports and reads them.
 *   v1.0.0 — 2026-10-05 — Moved from services/usage/usage-read.ts, services/moderation/flags.ts,
 *     services/appdev-overview.ts, commerce/beneficiary-split.ts, routes/memory/shared.ts and
 *     services/themes/font-registry.ts (secaudit 2026-10, M3).
 */

/** Reports an owner may ask about their OWN usage. Every cut here carries ownerGhii (services/usage/usage-read.ts). */
export const OWNER_REPORTS: Record<string, string> = {
  day: 'llm.owner',
  model: 'llm.owner.model',
  app: 'llm.owner.app',
  agent: 'llm.actor',
  tool: 'call.owner.tool',
  skill: 'call.owner.tool',
  surface: 'call.owner.surface',
  'apps-used': 'call.owner.app',
  activity: 'call.owner',
  sold: 'call.provider.coordinate',
  /** What the person's AI made and what happened to it (services/value/report.ts); not a usage cut. */
  value: 'value',
  /** What data of the person's passed through, without the data (services/value/data-report.ts); not a usage cut. */
  data: 'data',
};

/** Reports across every owner. Operator-only: the calling route MUST gate on the operator role (services/usage/usage-read.ts). */
export const NODE_REPORTS: Record<string, string> = {
  day: 'llm.node',
  model: 'llm.model',
  app: 'llm.app',
  'app-model': 'llm.app.model',
  agent: 'llm.actor',
  user: 'llm.owner',
  tool: 'call.tool',
  skill: 'call.tool',
  surface: 'call.surface',
  'apps-used': 'call.app',
  activity: 'call.node',
  provider: 'call.provider.coordinate',
  /** What the node's AI made and what happened to it, per feature (services/value/report.ts); not a usage cut. */
  value: 'value',
  /** What the node is used for and when: features, bursts, week, season (services/value/usage-rhythm.ts). */
  rhythm: 'rhythm',
  /** What data passed through the node, without the data, five owners at least behind a group (services/value/data-report.ts). */
  data: 'data',
};

/** A report that reads one surface's rows of its cut: which skills were loaded (services/skill/load-usage.ts). */
export const REPORT_SURFACE: Readonly<Record<string, string>> = { skill: 'skill' };

/**
 * The aimeat_admin_usage parameters only a usage report reads (GET /v1/admin/usage/summary). A call
 * naming any of them reads a report; a call naming none reads the AI-cost page (GET
 * /v1/admin/usage/page). The node MCP handler and the CLI dispatch both decide by this list.
 */
export const USAGE_REPORT_PARAMS = ['report', 'owner', 'grain', 'series', 'limit'] as const;

/**
 * What a moderation flag may point at, and why (services/moderation/flags.ts). `ai_provenance` takes
 * a record id because that is the identifier a reader actually holds; `link` takes an address that the
 * node cannot turn into one of the other kinds. The id of each kind: services/moderation/target.ts.
 */
export const FLAG_TARGET_TYPES = [
    'memory', 'board_post', 'action', 'agent', 'app', 'ai_provenance',
    'file', 'skill', 'message', 'extension', 'cortex', 'data_package', 'knowledge', 'portfolio', 'organism', 'account', 'link',
] as const;
/** The longest target id: an identity and a memory key, or the address of a page. */
export const FLAG_TARGET_ID_MAX = 1280;
export const FLAG_REASONS = ['unreliable', 'inappropriate', 'illegal', 'spam', 'other', 'undisclosed_ai'] as const;

/** The sections of aimeat_appdev_overview (services/appdev/overview.ts). `parts` alone answers part_matches and nothing else. */
export const OVERVIEW_SECTIONS = [
    'apps', 'library_packs', 'app_templates', 'skills',
    'pitfalls_curated', 'pitfalls_learned', 'template_proposals', 'parts',
] as const;

/** How many beneficiary rows one split may carry, static and dynamic together (commerce/beneficiary-split.ts). */
export const BENEFICIARIES_MAX = 32;
/** The largest weight a declaration takes. Weights are relative, so any ratio in use fits below it. */
export const BENEFICIARY_WEIGHT_MAX = 1_000_000_000;
/** The longest texts of a split a declaration takes, the same on REST and MCP (commerce/beneficiary-split-declare.ts). */
export const SPLIT_TEXT_MAX = { coordinate: 200, capability: 2_000, role: 80, ghii: 200 } as const;
/** How many splits one account may declare, one per capability it sells. */
export const SPLITS_PER_ACCOUNT_MAX = 1_000;

/** The most memory entries one list returns (routes/memory/shared.ts). */
export const MEMORY_LIST_MAX_LIMIT = 1000;

/** The generic family an added font face falls back to, named as CSS names it (services/themes/font-registry.ts). */
export const FONT_KINDS = ['sans-serif', 'serif', 'monospace', 'cursive'] as const;
