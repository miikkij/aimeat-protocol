/**
 * @file src/services/catalogue/action-publish.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a provider must pass before an action of its own is published in the public catalogue,
 *   held once for the two routes that publish one: POST /v1/actions and POST /v1/catalogue.
 *
 *   - An action with a pacing amount asks the provider's trust score (config `minTrustForPaidActions`):
 *     the provider is credited the amount on every accepted request.
 *   - One provider holds at most config `maxActionsPerAgent` actions, whichever route made them.
 * @structure ActionPublishRefusal · pacingTrustRefusal · actionPublishRefusal · CataloguePublishSchema
 * @usage const refused = await actionPublishRefusal(storage, config, provider, priced.pricing);
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial: the two checks moved from routes/actions.ts, and POST /v1/catalogue asks
 *     them too (security review portion 63, F-3d9ecfd8c4).
 */
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import type { Storage, ActionRecord } from '../../storage/interface.js';
import { ActionPublishSchema } from '../../models/schemas.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { calculateTrustScore } from '../trust.js';

/** A refusal as the route answers it: status, code and sentence. */
export interface ActionPublishRefusal { status: 403 | 413; code: 'TRUST_TOO_LOW' | 'QUOTA_EXCEEDED'; message: string }

/** The trust score an action with a pacing amount asks of its provider; one without asks none. */
export async function pacingTrustRefusal(
  storage: Storage, config: AimeatConfig, provider: string, pricing: ActionRecord['pricing'],
): Promise<ActionPublishRefusal | null> {
  if (!(pricing.tollMorsels > 0)) return null;
  const trust = await calculateTrustScore(provider, storage);
  if (trust.score >= config.minTrustForPaidActions) return null;
  return { status: 403, code: 'TRUST_TOO_LOW',
    message: `Trust score ${trust.score} is below minimum ${config.minTrustForPaidActions} for an action with pacing` };
}

/** Why this provider may not publish one more action with this pricing, or null when it may. */
export async function actionPublishRefusal(
  storage: Storage, config: AimeatConfig, provider: string, pricing: ActionRecord['pricing'],
): Promise<ActionPublishRefusal | null> {
  const trust = await pacingTrustRefusal(storage, config, provider, pricing);
  if (trust) return trust;
  if ((await storage.listActionsByProvider(provider)).length < config.maxActionsPerAgent) return null;
  return { status: 413, code: 'QUOTA_EXCEEDED',
    message: `Maximum ${config.maxActionsPerAgent} actions per agent. Delete unused actions first.` };
}

const { display_name, description, category, webhook_url } = ActionPublishSchema.shape;
/** An optional field that is left empty, by null or by an empty text, is a field not sent. */
const orEmpty = <T extends z.ZodType>(field: T) => z.union([z.literal(''), z.null(), field]).optional();

/**
 * The short form POST /v1/catalogue takes, with the types and lengths of the full form. The category is
 * free text here ('general' when none is sent), and the route reads the pacing amount as a number or a text.
 */
export const CataloguePublishSchema = z.object({
  display_name, description,
  category: orEmpty(category.unwrap()),
  webhook_url: orEmpty(webhook_url.unwrap()),
  unit: orEmpty(z.string().max(INPUT_LIMITS.name)),
});
