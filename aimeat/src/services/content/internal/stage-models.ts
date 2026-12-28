/**
 * @file src/services/content/internal/stage-models.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The models the model stages of one inspection may use, for the read of the item
 *   (ai-record/models-of-call.ts). An inspection asks once whether a model may read the item and then makes
 *   several calls: a text, a picture or a file, the fingerprint, a transcript and a decision. Each of them
 *   is planned with its own options, and each is then held on its own to what the item allows.
 * @structure modelsOfStages(ctx)
 * @usage
 *   const models = modelsOfStages(ctx);
 *   await reader.useForAi([item.target], { capability: 'contentclass', models });
 *   await runModelStages(deps, { ...ctx, models }, run);
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 89).
 */
import { planOfAiCall } from '../../ai/call-models.js';
import { modelsOfCall, type ModelsOfCall } from '../../ai-record/models-of-call.js';
import { planOfDecision } from '../../decide/call-models.js';
import { decideCallerOf, profileModelOf, stageCall, type StageCtx } from './ai-stages.js';

export function modelsOfStages(ctx: StageCtx): ModelsOfCall {
  const { storage, config } = ctx.deps;
  const { approval, approvalRule } = ctx.settings;
  const { text, vision } = ctx.settings.models;
  const plan = (call: Omit<Parameters<typeof planOfAiCall>[3], 'appId' | 'caller'>) =>
    planOfAiCall(storage, config, ctx.ownerGhii, { ...call, ...stageCall(ctx) });
  const profile = profileModelOf(ctx);
  return modelsOfCall(
    plan({ model: text || undefined }),
    plan({ model: vision || undefined, hasImages: true }),
    plan({ model: vision || undefined, capability: 'files' }),
    ...(profile ? [plan({ model: profile })] : []),
    plan({ op: 'transcribe' }),
    planOfDecision(storage, config, decideCallerOf(ctx), {}),
    ...(approval === 'rule' && approvalRule ? [planOfDecision(storage, config, decideCallerOf(ctx), { rule: approvalRule })] : []),
  );
}
