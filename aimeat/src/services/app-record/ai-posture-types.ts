/**
 * @file ai-posture-types.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shape of what an app says about its use of AI.
 * @structure AppAiPosture
 * @usage import { AppAiPosture } from '../app-record/ai-posture-types.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from app/ai-posture.ts unchanged (folder boundaries, phase 4).
 */
import type { AiCapability } from '../ai-record/types.js';
import { type AppAiRole } from './ai-roles.js';

/**
 * An app's transparency posture — its own statement, plus what the node observed at publish time.
 *
 * Stored on the MANIFEST rather than as a column: the manifest is already a JSON blob on both
 * storage providers, so this needs no migration and no second place to keep in sync, and it rides
 * along with every mechanism that already copies a manifest (update, fork, backup, purchase
 * snapshot).
 */
export interface AppAiPosture {
  /** What the app says it generates. Empty = it says it generates nothing. */
  generates: AiGeneratesKind[];
  /** Does it show the user a label? */
  discloses: boolean;
  /** Does it publish on matters of public interest (which raises the labelling duty)? */
  publicInterest: boolean;
  /** `declared` = the app carries `<meta name="aimeat-ai">`; `observed` = the node worked it out. */
  source: 'declared' | 'observed';
  /** Did the published source actually contain a disclosure call? The observed half. */
  disclosureCallFound: boolean;
  /** Does the app request `ai:use`? */
  usesAi: boolean;
  /** The publish check's finding, when there is one. OWNER-ONLY — publicPosture() strips it. */
  gap?: { code: string; message: string; at: string };
  /**
   * The models the app allows ITSELF to use, from `models=` in its meta, as `<type>:<model id>`
   * references (services/ai/policy.ts). The node applies it to every AI call the app makes, beside
   * the owner's policy; it can only tighten. Absent means the app states no list.
   */
  models?: string[];
  /**
   * The app's order of preference per capability, from `prefer.<capability>=` in its meta: a provider
   * type (`anthropic`) or a model reference (`openrouter:black-forest-labs/flux.2-pro`), in order.
   * It orders the owner's candidates and never adds one or loosens a rule (plan 11, section 9).
   */
  prefer?: Partial<Record<AiCapability, string[]>>;
  /** The capabilities the app wants answered only on this machine, from `local.<capability>=yes`. */
  local?: AiCapability[];
  /**
   * The AI roles the app declares, from `role.<name>=` in its meta (app-ai-roles.ts): what each is for
   * and what it needs. The owner binds each one to a role of theirs before it runs (ai/roles.ts).
   */
  roles?: AppAiRole[];
}

export type AiGeneratesKind = (typeof AI_GENERATES_KINDS)[number];

/** The modalities Article 50(2) names. Frozen here so the meta and the catalogue agree. */
export const AI_GENERATES_KINDS = ['text', 'image', 'audio', 'video'] as const;
