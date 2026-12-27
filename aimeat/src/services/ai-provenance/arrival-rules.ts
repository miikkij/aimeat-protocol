/**
 * @file arrival-rules.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The generation rules in force on content that arrives here, read from the node's
 *     setting and the owner's record.
 * @structure GEN_RULES_KEY · boundConfig · modesCache · bindGenRulesConfig · nodeGenRuleModes · readOwn
 * @usage import { GEN_RULES_KEY } from '../ai-provenance/arrival-rules.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from ai/gen-rules-store.ts unchanged (folder boundaries, phase 4).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { AiMediaKind } from '../../models/ai-provenance-schemas.js';
import { currentAppGrant } from '../../utils/request-context.js';
import { principalCaller } from '../caller-facts.js';
import { logger } from '../../utils/logger.js';
import {
  arrivalMarks, isGenRuleMedia, parseNodeGenRules, readOwnerGenRules, resolveGenRules, type GenRuleMark,
  type NodeGenRuleMode, type OwnerGenRules,
} from '../ai-record/gen-rules.js';

/** The owner's generation rules. Under the reserved `ai.policy.` prefix (utils/reserved-keys.ts). */
export const GEN_RULES_KEY = 'ai.policy.gen-rules';

let boundConfig: Pick<AimeatConfig, 'aiGenRules'> | null = null;

let modesCache: { raw: string; modes: Record<string, NodeGenRuleMode> } | null = null;

/** Keep the node's live config object, for the mint paths that carry none. Called at start. */
export function bindGenRulesConfig(config: Pick<AimeatConfig, 'aiGenRules'>): void {
  boundConfig = config;
}

/**
 * The operator's level per rule. Parsed once per distinct value. A malformed entry is left out and
 * logged; the Config tab refuses one, so only an environment value can carry it.
 */
export function nodeGenRuleModes(config?: Pick<AimeatConfig, 'aiGenRules'>): Record<string, NodeGenRuleMode> {
  const raw = (config ?? boundConfig)?.aiGenRules ?? '';
  if (modesCache?.raw === raw) return modesCache.modes;
  const { modes, problems } = parseNodeGenRules(raw);
  if (problems.length) logger.warn('[ai] AIMEAT_AI_GEN_RULES has entries the node left out', { problems });
  modesCache = { raw, modes };
  return modes;
}

export async function readOwnerGenRulesRecord(storage: Storage, ownerGhii: string): Promise<OwnerGenRules> {
  return readOwnerGenRules((await storage.getMemory(ownerGhii, GEN_RULES_KEY))?.value);
}

/**
 * The marks for an image or a video a writer brought in (made elsewhere): each rule in force is
 * `declared` when the writer said it followed it, `unknown` otherwise, `bypassed` under an exception
 * of the owner's for that agent or app. Undefined for any other medium, or when no rule is in force.
 */
export async function arrivalGenRuleMarks(
  storage: Storage, input: { ownerGhii: string; principal: string; mediaKind?: AiMediaKind; rulesFollowed?: readonly string[] },
): Promise<GenRuleMark[] | undefined> {
  if (!isGenRuleMedia(input.mediaKind)) return undefined;
  // The same names a generation call gives (caller-context.ts): the owner's exception for an agent, an
  // ecosystem app or a published app covers what that caller brings in as it covers what it has made.
  const { agent, ecoApp } = principalCaller(input.principal).payer;
  const app = ecoApp ?? currentAppGrant()?.app;
  const decision = resolveGenRules({
    medium: input.mediaKind, nodeModes: nodeGenRuleModes(), owner: await readOwnerGenRulesRecord(storage, input.ownerGhii),
    caller: { ownerInPerson: false, ...(agent ? { agent } : {}), ...(app ? { app } : {}) },
  });
  const marks = arrivalMarks(decision, input.rulesFollowed);
  return marks.length ? marks : undefined;
}
