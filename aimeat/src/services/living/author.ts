/**
 * @file src/services/living/author.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Living Documents — AI template author (Phase 1). Turns a user's plain-language need into
 *   a reusable living-document template (title + description + charter + sections), using the caller's
 *   own OpenRouter model (shared resolution in notebook-ai.ts) and grounded by a compact catalogue of
 *   the owner's agent offers so sections can be assigned to real agents. Returns a template in the
 *   exact shape the client editor (living.js) consumes; the user can edit everything by hand after.
 * @structure authorPayer(caller) · authorLivingTemplate() — resolve model → prompt(need + catalogue) →
 *   chokepoint → template
 * @usage const result = await authorLivingTemplate(storage, config, { caller, need, catalogue });
 * @version-history
 *   2026-12-30 — The prompt template is filled in one pass (security review portion 98).
 *   2026-12-30 — A model's answer that is no object is a PARSE_ERROR, and a trigger in it that is no object is
 *     left out (security review portion 98).
 *   v1.2.0 — 2026-11-19 — Takes the caller (services/caller-context.ts) instead of an identity: the
 *     owner pays, and an agent or an ecosystem app that asks is named, so the owner's AI policy for
 *     that agent, the agent's cap and the owner's allowance apply to it. POST /v1/living/author and
 *     the MCP tool aimeat_living_author both pass their caller (feature audit 2026-11-19, 4.4 item 5).
 *   v1.0.0 — 2026-06-21 — Phase 1: author a living-document template from a description.
 *   v1.1.0 — 2026-08-01 — TARGET-058 Phase 8b: the completion runs through the chokepoint, minted and
 *     metered as `living:author`.
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { stripCodeblock } from '../ai/llm-strip.js';
import { NotebookAiError, resolveOwnerModel, completeOwner } from '../notebook/ai.js';
import { LIVING_AUTHOR_SYSTEM, LIVING_AUTHOR_TEMPLATE } from './author-prompt.js';
import { aiCallerFromCredential, type AiCallerContext } from '../ai/caller-context.js';
import type { CallerContext } from '../caller-context.js';
import { logger } from '../../utils/logger.js';
import { listValue, objectValue, oneOfValue } from '../../utils/stored-value.js';
import { numberOf } from './internal/living-config.js';

export interface LivingSlot { section: string; desc: string; slot: string; kind: 'derived' | 'aggregate' | 'static'; rules: { max_words?: number }; agent: string | null }
export interface LivingTemplate {
  title: string;
  description: string;
  charter: {
    scope: string; tracks: string[]; include: string[]; exclude: string[];
    cadence: 'hourly' | 'daily' | 'weekly';
    trust: { derive: 'gated' | 'auto' };
    triggers?: Array<{ kind: 'activity'; changed_gte: number }>;
    stop_when?: string;
  };
  template: LivingSlot[];
  charterReadable: string;
}
export interface AuthorResult { template: LivingTemplate; model: string }

const MAX_SLOTS = 6;
const MAX_CATALOGUE = 60;

async function loadTemplate(storage: Storage): Promise<string> {
  try {
    const rec = await storage.getSystemPrompt('living-author');
    if (rec && rec.active && typeof rec.content === 'string' && rec.content.trim()) return rec.content;
  } catch (err) { logger.warn('loadTemplate: fall through', { error: String(err) }); }
  return LIVING_AUTHOR_TEMPLATE;
}

function normaliseCatalogue(raw: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(raw)) return [];
  return (raw as Record<string, unknown>[])
    .filter(r => typeof r?.agent === 'string' && typeof r?.offerId === 'string')
    .slice(0, MAX_CATALOGUE)
    .map(r => ({ agent: r.agent, offerId: r.offerId, title: r.title, ask: r.ask }));
}

const str = (v: unknown, fallback = ''): string => (typeof v === 'string' && v.trim() ? v.trim() : fallback);
const strArr = (v: unknown): string[] => (Array.isArray(v) ? v.filter(x => typeof x === 'string') as string[] : []);

const KINDS = new Set(['derived', 'aggregate', 'static']);

/** Keep only known catalogue agent refs (no hallucinated agents). */
function resolveSlots(raw: unknown, catalogue: Array<Record<string, unknown>>): LivingSlot[] {
  if (!Array.isArray(raw)) return [];
  const known = new Set(catalogue.map(c => `${c.agent}/${c.offerId}`));
  const out: LivingSlot[] = [];
  for (const r of raw as Record<string, unknown>[]) {
    const section = str(r?.section);
    if (!section) continue;
    const kind = typeof r?.kind === 'string' && KINDS.has(r.kind) ? r.kind as LivingSlot['kind'] : 'derived';
    const agent = typeof r?.agent === 'string' && known.has(r.agent) ? r.agent : null;
    const maxWords = typeof (r?.rules as { max_words?: unknown })?.max_words === 'number' ? (r.rules as { max_words: number }).max_words : 150;
    out.push({
      section,
      desc: str(r?.desc),
      slot: str(r?.slot, `slot${out.length + 1}`).toLowerCase().replace(/[^a-z0-9_-]/g, '-'),
      kind,
      rules: { max_words: maxWords },
      agent,
    });
    if (out.length >= MAX_SLOTS) break;
  }
  return out;
}

/**
 * Who pays for the author call and who asks, from the caller: the owner GHII pays
 * (caller-facts.ts payerOfPrincipal), and an agent or an ecosystem app is named as the asker, so the
 * owner's allowance and budget, the owner's AI policy for that agent or app and the agent's own cap
 * apply. The owner in person is the owner, as before. An app grant is not a caller here: the route
 * refuses it, because its app name is not on the caller.
 */
export function authorPayer(caller: CallerContext): { gaii: string; who: AiCallerContext } {
  return { gaii: caller.payer.payer, who: aiCallerFromCredential({ roles: caller.roles }, caller.principal) };
}

export async function authorLivingTemplate(
  storage: Storage,
  config: AimeatConfig,
  opts: { caller: CallerContext; need: string; catalogue?: unknown },
): Promise<AuthorResult> {
  const need = opts.need.trim();
  if (!need) throw new NotebookAiError('INVALID_INPUT', 'need is required');

  const { gaii, who } = authorPayer(opts.caller);
  const owner = await resolveOwnerModel(storage, config, gaii, 'living:author', who);
  const catalogue = normaliseCatalogue(opts.catalogue);
  // Filled in one pass, so a need that holds a placeholder itself brings no copy of the catalogue.
  const parts: Record<string, string> = { need, capabilities: JSON.stringify({ offers: catalogue }, null, 2) };
  const prompt = (await loadTemplate(storage)).replace(/\{\{(need|capabilities)\}\}/g, (_m, name: string) => parts[name]);

  const result = await completeOwner(owner, prompt, LIVING_AUTHOR_SYSTEM, { temperature: 0.4 });

  const noJson = () => new NotebookAiError('PARSE_ERROR', 'The model did not return valid JSON. Try again.', 502);
  let answer: unknown;
  try {
    answer = JSON.parse(stripCodeblock(result.content).trim());
  } catch {
    throw noJson();
  }
  const parsed = objectValue(answer);
  if (!parsed) throw noJson();

  const rawCharter = objectValue(parsed.charter) ?? {};
  const triggers = listValue(rawCharter.triggers, MAX_SLOTS, (raw) => {
    const tr = objectValue(raw);
    const changed = tr?.kind === 'activity' ? numberOf(tr.changed_gte) ?? 0 : 0;
    return changed > 0 ? { kind: 'activity' as const, changed_gte: changed } : undefined;
  });
  const slots = resolveSlots(parsed.template, catalogue);
  const template: LivingTemplate = {
    title: str(parsed.title, 'Living document'),
    description: str(parsed.description),
    charter: {
      scope: str(rawCharter.scope),
      tracks: strArr(rawCharter.tracks),
      include: strArr(rawCharter.include),
      exclude: strArr(rawCharter.exclude),
      cadence: oneOfValue(rawCharter.cadence, ['hourly', 'daily', 'weekly'] as const) ?? 'daily',
      trust: { derive: (rawCharter.trust as { derive?: unknown })?.derive === 'auto' ? 'auto' : 'gated' },
      ...(triggers ? { triggers } : {}),
      ...(typeof rawCharter.stop_when === 'string' && rawCharter.stop_when.trim() ? { stop_when: rawCharter.stop_when.trim() } : {}),
    },
    template: slots.length ? slots : [{ section: 'Overview', desc: 'A short, current summary.', slot: 'overview', kind: 'derived', rules: { max_words: 150 }, agent: null }],
    charterReadable: str(parsed.charterReadable),
  };
  return { template, model: result.model };
}
