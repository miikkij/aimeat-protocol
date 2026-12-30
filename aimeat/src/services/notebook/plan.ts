/**
 * @file src/services/notebook/plan.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Notebook stage 2 — AI enrichment PLANNER. Given a free-text note and the user's
 *   organism/workspace structure, asks the user's own OpenRouter model to reason about the note's
 *   intent and propose an ordered plan of enrichment steps that EXPAND the note before it is filed.
 *   Server-side because the caller's key and budget are server-side (shared resolution in
 *   notebook-ai.ts); the steps themselves run client-side (no-SSR) — see public/js/services/notebook-plan.js.
 *   Phase 1 supports two self-fulfilled step kinds: `llm_reason` and `librarian_assess`. The model
 *   only ever produces those; unknown kinds are dropped defensively (same spirit as classify's
 *   resolveTarget).
 * @structure
 *   - resolveSteps() — the model's steps as the plan keeps them; a delegate step always asks first
 *   - planNote() — resolve model → build context → prompt → chokepoint → parse → validated plan
 * @usage const result = await planNote(storage, config, { gaii, ownerName, viewerGaii, text });
 * @version-history
 *   2026-12-30 — The prompt names the example titles the call's models may read (classify.ts placementForCall;
 *     security review portion 98).
 *   2026-12-26 — `withoutPlaces`, as classifyNote takes it (place-names-scope.ts; security review U4-4).
 *   v1.4.0 — 2026-12-26 — A delegate step asks the person first whatever the model answered: the
 *     automatic run read the model's word, and the model reads names and titles that other people
 *     wrote (security review, F-cfedb8458c).
 *   v1.3.0 — 2026-11-08 — planNote takes `who` (the agent or outside app that asked), passed to
 *     resolveOwnerModel with the owner GHII as `gaii` (secaudit2026nov08 round 14).
 *   v1.0.0 — 2026-06-21 — Initial (Phase 1): reason + librarian-assess planning over OpenRouter.
 *   v1.1.0 — 2026-06-21 — Phase 2: `delegate` step kind + offer catalogue grounding (the client passes a
 *     compact catalogue of the owner's agent offers; delegate steps are validated against it).
 *   v1.2.0 — 2026-08-01 — TARGET-058 Phase 8b: the completion runs through the chokepoint, so the
 *     plan is minted and metered as `notebook:plan`.
 *   v1.3.0 — 2026-09-29 — planNote takes the caller's classification reader (TARGET-082).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { stripCodeblock } from '../ai/llm-strip.js';
import { NotebookAiError, resolveOwnerModel, completeOwner } from './ai.js';
import type { AiCallerContext } from '../ai/caller-context.js';
import { placementForCall, type PlacementOrganism } from './classify.js';
import { NOTEBOOK_PLAN_SYSTEM, NOTEBOOK_PLAN_TEMPLATE } from './plan-prompt.js';
import { logger } from '../../utils/logger.js';
import type { ContentReader } from '../classification/reader.js';

/** Step kinds the planner is allowed to emit (and the client can execute). `delegate` hands work to a
 *  fleet agent offer (async task); the others are self-run over OpenRouter + the librarian. */
export const PLAN_STEP_KINDS = ['llm_reason', 'librarian_assess', 'delegate'] as const;
export type PlanStepKind = typeof PLAN_STEP_KINDS[number];

/** One compact offer the client passes so the planner can ground its delegate choices. */
export interface CatalogueOffer { agent: string; offerId: string; title?: string; ask?: string; latency?: string; cost?: string }

export interface PlanStep {
  id: string;
  title: string;
  description: string;
  rationale: string;
  kind: PlanStepKind;
  mode: 'sync' | 'async';
  gate: boolean;
  query: string;
  /** delegate-only: the chosen fleet agent + offer (validated against the catalogue). */
  agent?: string;
  offerId?: string;
  status: 'proposed';
}
export interface NotebookPlan {
  id: string;
  summary: string;
  confidence: number;
  steps: PlanStep[];
  createdAt: string;
}
export interface PlanResult {
  plan: NotebookPlan;
  context: { organisms: PlacementOrganism[] };
  model: string;
}

const MAX_STEPS = 5;

/** The planner prompt template — the operator-managed `notebook-plan` system prompt if present and
 *  active, else the code fallback (same text; they share one source). */
async function loadPlanTemplate(storage: Storage): Promise<string> {
  try {
    const rec = await storage.getSystemPrompt('notebook-plan');
    if (rec && rec.active && typeof rec.content === 'string' && rec.content.trim()) return rec.content;
  } catch (err) { logger.warn('loadPlanTemplate: fall through to the code default', { error: String(err) }); }
  return NOTEBOOK_PLAN_TEMPLATE;
}

const MAX_CATALOGUE = 60;

/** Normalise + bound the client-supplied offer catalogue (defensive: it comes from the request body). */
function normaliseCatalogue(raw: unknown): CatalogueOffer[] {
  if (!Array.isArray(raw)) return [];
  const out: CatalogueOffer[] = [];
  for (const r of raw as Record<string, unknown>[]) {
    const agent = typeof r?.agent === 'string' ? r.agent : '';
    const offerId = typeof r?.offerId === 'string' ? r.offerId : '';
    if (!agent || !offerId) continue;
    out.push({
      agent, offerId,
      title: typeof r?.title === 'string' ? r.title : undefined,
      ask: typeof r?.ask === 'string' ? r.ask : undefined,
      latency: typeof r?.latency === 'string' ? r.latency : undefined,
      cost: typeof r?.cost === 'string' ? r.cost : undefined,
    });
    if (out.length >= MAX_CATALOGUE) break;
  }
  return out;
}

function fillPrompt(template: string, context: PlacementOrganism[], catalogue: CatalogueOffer[], text: string): string {
  return template
    .split('{{structure}}').join(JSON.stringify({ organisms: context }, null, 2))
    .split('{{capabilities}}').join(JSON.stringify({ offers: catalogue }, null, 2))
    .split('{{note}}').join(text);
}

interface RawStep { id?: unknown; title?: unknown; description?: unknown; rationale?: unknown; kind?: unknown; gate?: unknown; query?: unknown; agent?: unknown; offerId?: unknown }

const str = (v: unknown, fallback = ''): string => (typeof v === 'string' && v.trim() ? v.trim() : fallback);

/** Keep only steps with a known kind and a non-empty query; assign stable ids + defaults. A `delegate`
 *  step is dropped unless its agent+offerId exist in the catalogue (no hallucinated agents), and it
 *  always asks first: it gives one of the person's agents a task in words the person has not read. */
export function resolveSteps(raw: unknown, catalogue: CatalogueOffer[]): PlanStep[] {
  if (!Array.isArray(raw)) return [];
  const steps: PlanStep[] = [];
  for (const r of raw as RawStep[]) {
    const kind = r?.kind;
    if (typeof kind !== 'string' || !PLAN_STEP_KINDS.includes(kind as PlanStepKind)) continue;
    const query = str(r?.query);
    if (!query) continue;

    let agent: string | undefined;
    let offerId: string | undefined;
    if (kind === 'delegate') {
      agent = str(r?.agent);
      offerId = str(r?.offerId);
      const known = catalogue.some(o => o.agent === agent && o.offerId === offerId);
      if (!known) continue;   // drop ungrounded delegate steps
    }

    const defaultTitle = kind === 'librarian_assess' ? 'Assess my material'
      : kind === 'delegate' ? `Delegate to ${agent}` : 'Reason about this';
    steps.push({
      id: str(r?.id, `s${steps.length + 1}`),
      title: str(r?.title, defaultTitle),
      description: str(r?.description),
      rationale: str(r?.rationale),
      kind: kind as PlanStepKind,
      mode: kind === 'delegate' ? 'async' : 'sync',
      gate: kind === 'delegate' || r?.gate !== false,
      query,
      ...(kind === 'delegate' ? { agent, offerId } : {}),
      status: 'proposed',
    });
    if (steps.length >= MAX_STEPS) break;
  }
  return steps;
}

export async function planNote(
  storage: Storage,
  config: AimeatConfig,
  opts: { gaii: string; ownerName: string; viewerGaii: string; text: string; catalogue?: unknown; reader: ContentReader; who?: AiCallerContext; withoutPlaces?: boolean },
): Promise<PlanResult> {
  const text = opts.text.trim();
  if (!text) throw new NotebookAiError('INVALID_INPUT', 'text is required');

  const owner = await resolveOwnerModel(storage, config, opts.gaii, 'notebook:plan', opts.who);
  const { context, forPrompt, models } = await placementForCall(owner, { ownerName: opts.ownerName, viewerGaii: opts.viewerGaii, reader: opts.reader, withoutPlaces: opts.withoutPlaces });
  const catalogue = normaliseCatalogue(opts.catalogue);
  const prompt = fillPrompt(await loadPlanTemplate(storage), forPrompt, catalogue, text);

  // Slightly higher temperature than classify: planning benefits from a little exploration.
  const result = await completeOwner(owner, prompt, NOTEBOOK_PLAN_SYSTEM, { temperature: 0.4 }, models);

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(stripCodeblock(result.content).trim());
  } catch {
    throw new NotebookAiError('PARSE_ERROR', 'The model did not return valid JSON. Try again.', 502);
  }

  const steps = resolveSteps(parsed.steps, catalogue);
  const plan: NotebookPlan = {
    id: `plan-${Date.now()}`,
    summary: str(parsed.summary, steps.length ? 'Enrichment plan' : 'No enrichment needed'),
    confidence: typeof parsed.confidence === 'number' ? Math.max(0, Math.min(1, parsed.confidence)) : 0.5,
    steps,
    createdAt: new Date().toISOString(),
  };
  return { plan, context: { organisms: context }, model: result.model };
}
