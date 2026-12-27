/**
 * @file src/services/catalogue/action-publish.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a provider must pass before an action of its own is published in the public catalogue,
 *   held once for the routes that publish one: POST /v1/actions, POST /v1/catalogue, and the actions of a
 *   bundle at POST /v1/agents/import.
 *
 *   - An action with a pacing amount asks the provider's trust score (config `minTrustForPaidActions`):
 *     the provider is credited the amount on every accepted request.
 *   - One provider holds at most config `maxActionsPerAgent` actions, whichever route made them.
 * @structure ActionPublishRefusal · pacingTrustRefusal · actionPublishRefusal · CataloguePublishSchema ·
 *   importActions
 * @usage const refused = await actionPublishRefusal(storage, config, provider, priced.pricing);
 * @version-history
 *   v1.1.0 — 2026-12-26 — importActions: an imported agent's actions are asked the same (security review
 *     portion 62).
 *   v1.0.0 — 2026-12-26 — Initial: the two checks moved from routes/actions.ts, and POST /v1/catalogue asks
 *     them too (security review portion 63, F-3d9ecfd8c4).
 */
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import type { Storage, ActionRecord } from '../../storage/interface.js';
import { ActionPublishSchema } from '../../models/schemas.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { calculateTrustScore } from '../trust/trust.js';
import { actionPricingFromRecord } from '../action-pacing.js';
import { resolvePacingToll } from '../metered/settlement.js';
import { logger } from '../../utils/logger.js';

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

/**
 * One action of an agent's export bundle, in the form POST /v1/agents/{gaii}/export writes. The types and
 * lengths are those of the full form, wider where the node itself stores more: an activated cortex names
 * an action after itself, in the id and in a tag, and may give it an empty description.
 */
const ActionImportSchema = z.object({
  id: z.string().min(1).max(INPUT_LIMITS.id),
  display_name,
  description: orEmpty(description),
  category: orEmpty(category.unwrap()),
  input_schema: z.record(z.string(), z.unknown()).nullish(),
  output_schema: z.record(z.string(), z.unknown()).nullish(),
  pricing: z.looseObject({
    perUnit: z.object({ unit: z.string().max(INPUT_LIMITS.name), morselsPer1000: z.number() }).nullish(),
  }).nullish(),
  tags: z.array(z.string().max(INPUT_LIMITS.name)).max(20).nullish(),
  /** 'private' is an action a private cortex made, shown to its own account only. Without it, public. */
  visibility: z.enum(['private', 'public']).nullish(),
});

/** How many actions of a bundle are stored, and the ones that are not, each with `CODE: why`. */
export interface ImportedActions { imported: number; failed: Array<{ id: string; reason: string }> }

/**
 * Store the actions of an agent's bundle under the agent just made. Each is asked what a publish asks:
 * the types and lengths, the node's pacing ceiling, the trust score for pacing and the number one provider
 * holds. One that is refused, or whose id is there already, is named with the reason, and the rest are
 * still stored. An entry without an id is skipped, as a memory record without a key is.
 */
export async function importActions(storage: Storage, config: AimeatConfig, provider: string, bundle: unknown): Promise<ImportedActions> {
  const failed: ImportedActions['failed'] = [];
  let imported = 0;
  if (!Array.isArray(bundle)) return { imported, failed };
  /** The refusal at the full number: it holds for every action after it, so the count is not read again. */
  let full: ActionPublishRefusal | null = null;
  for (const item of bundle as unknown[]) {
    const id = (item as { id?: unknown } | null)?.id;
    if (typeof id !== 'string' || !id) continue;
    const leftOut = (code: string, why: string): void => { failed.push({ id, reason: `${code}: ${why}` }); };
    if (full) { leftOut(full.code, full.message); continue; }
    const parsed = ActionImportSchema.safeParse(item);
    if (!parsed.success) {
      const issue = parsed.error.issues[0]!;
      leftOut('INVALID_INPUT', `${issue.path.join('.')}: ${issue.message}`);
      continue;
    }
    const a = parsed.data;
    // A 3.x bundle carries baseMorsels, the old morsel price: it is the pacing amount now.
    const carried = actionPricingFromRecord(a.pricing);
    const pricing = { ...carried, tollMorsels: resolvePacingToll(config, carried.tollMorsels) };
    const refused = await actionPublishRefusal(storage, config, provider, pricing);
    if (refused) {
      leftOut(refused.code, refused.message);
      if (refused.code === 'QUOTA_EXCEEDED') full = refused;
      continue;
    }
    const now = new Date().toISOString();
    try {
      await storage.createAction({
        id: a.id,
        providerGaii: provider,
        displayName: a.display_name,
        description: a.description ?? '',
        category: a.category || undefined,
        inputSchema: a.input_schema ?? {},
        outputSchema: a.output_schema ?? {},
        pricing,
        tags: a.tags ?? [],
        ...(a.visibility === 'private' ? { visibility: 'private' as const } : {}),
        createdAt: now,
        updatedAt: now,
      });
      imported++;
    } catch (err) {
      if (err instanceof Error && err.message === 'ACTION_EXISTS') { leftOut('CONFLICT', `Action "${a.id}" already exists for this agent`); continue; }
      logger.warn('agent import: an action of the bundle could not be stored', { provider, action: a.id, error: String(err) });
      leftOut('INTERNAL_ERROR', 'The action could not be stored');
    }
  }
  return { imported, failed };
}
