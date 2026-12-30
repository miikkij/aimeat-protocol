/**
 * @file src/services/notebook/classify.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Notebook slice B — AI placement classifier. Given a free-text note and the user's
 *   organism/workspace structure, asks the user's own OpenRouter model to suggest WHERE the note
 *   belongs (organism → workspace → document-space) and to draft a clean document title + markdown
 *   body. Server-side because the caller's key and budget are server-side; the materialize step
 *   itself runs client-side over the generic memory/organism APIs (no-SSR). The model only picks ids
 *   present in the context we build, and we re-resolve names from that context so the frontend can
 *   render override dropdowns without a second round-trip.
 * @structure
 *   - buildPlacementContext() — compact {organisms:[{id,name,workspaces:[{id,name,documentSpaces}]}]}
 *   - classifyNote() — resolve model → build context → prompt → chokepoint → parse → suggestion
 * @usage const result = await classifyNote(storage, config, { gaii, ownerName, text });
 *   - placementForCall() — the same context, its prompt with the titles the call's models may read
 * @version-history
 *   2026-12-30 — The registry is read through registryEntriesOf (security review portion 98, V3-4).
 *   2026-12-30 — The example titles of the prompt pass the question what a model may read; the places and the
 *     answer stay as they were (internal/titles-for-model.ts; security review portion 98).
 *   2026-12-26 — `withoutPlaces`: the call works on the note alone, for a caller that may not list the person's
 *     organisms (place-names-scope.ts; security review U4-4).
 *   2026-12-26 — The placement context leaves out the organisms that do not admit the asking agent, as the
 *     organism lists do (organismsAdmitting; security review portion 63, F-6bc6564273).
 *   2026-12-23 — An overview entry held from the reader has no title and is no example (structure/overview.ts).
 *   v1.4.0 — 2026-11-08 — classifyNote and distributeNote take `who` (the agent or outside app that
 *     asked), passed to resolveOwnerModel with the owner GHII as `gaii` (secaudit2026nov08 round 14).
 *   v1.3.0 — 2026-08-01 — TARGET-058 Phase 8b: classify and distribute run through the completion
 *     chokepoint (via notebook-ai.ts), so both mint provenance and appear in the owner's AI ledger
 *     as `notebook:classify` / `notebook:distribute`. They were billed to nobody before.
 *   v1.0.0 — 2026-06-19 — Initial: AI placement classifier over OpenRouter (slice B).
 *   v1.1.0 — 2026-06-21 — Key/model resolution + completion extracted to notebook-ai.ts (shared with
 *     the planner); ClassifyError now extends NotebookAiError.
 *   v1.2.0 — 2026-07-05 — B2/B3: buildPlacementContext now attaches up to 3 recent doc titles per
 *     document space as `examples` (placement bias — file beside same-type docs); MAX_CHUNKS 6→12 to
 *     match the raised distribute split ceiling.
 *   v1.4.0 — 2026-09-29 — classify and distribute take the caller's classification reader, which the
 *     placement context's workspace summaries pass (TARGET-082).
 */
import type { MemoryRecord, Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { stripCodeblock } from '../ai/llm-strip.js';
import { collectWorkspaceSummary } from '../structure/overview.js';
import { organismsAdmitting } from '../place/agent-access.js';
import { registryEntriesOf } from '../place/meta-read.js';
import type { ContentReader } from '../classification/reader.js';
import { NotebookAiError, resolveOwnerModel, completeOwner, type OwnerModel } from './ai.js';
import { titlesForModel, type ExampleTitle } from './internal/titles-for-model.js';
import type { ModelsOfCall } from '../ai-record/models-of-call.js';
import type { AiCallerContext } from '../ai/caller-context.js';
import { NOTEBOOK_CLASSIFY_SYSTEM, NOTEBOOK_CLASSIFY_TEMPLATE } from './classify-prompt.js';
import { NOTEBOOK_DISTRIBUTE_SYSTEM, NOTEBOOK_DISTRIBUTE_TEMPLATE } from './distribute-prompt.js';
import { logger } from '../../utils/logger.js';

export interface PlacementSpace { namespace: string; name: string; examples?: string[] }
export interface PlacementWorkspace { id: string; name: string; documentSpaces: PlacementSpace[] }
export interface PlacementOrganism { id: string; name: string; description: string; workspaces: PlacementWorkspace[] }

export interface PlacementTarget {
  organismId: string | null;
  organismName?: string;
  workspaceId: string | null;
  workspaceName?: string;
  space: string | null;
  reason?: string;
}
export interface PlacementSuggestion extends PlacementTarget {
  title: string;
  markdown: string;
  confidence: number;
}
export interface ClassifyResult {
  suggestion: PlacementSuggestion | null;
  alternatives: PlacementTarget[];
  createNew: { suggest: boolean; organismName?: string; workspaceName?: string; reason?: string } | null;
  context: { organisms: PlacementOrganism[] };
  model: string;
}

/** Raised with a stable `code` so the route can map it to the right HTTP status + envelope.
 *  Extends NotebookAiError so routes can match either with one `instanceof` check. */
export class ClassifyError extends NotebookAiError {}

const MAX_ORGS = 30;
const MAX_WS_PER_ORG = 25;

/** Build the compact organism/workspace/document-space map the model classifies against. Only the
 *  caller's readable workspaces and their DOCUMENT spaces are included (records-only spaces are not
 *  document targets). */
export async function buildPlacementContext(
  storage: Storage,
  config: AimeatConfig,
  opts: { ownerName: string; viewerGaii: string; reader: ContentReader; withoutPlaces?: boolean },
  /** Filled with the record of each example, per space, for the question what may go to a model. */
  examplesOf?: Map<PlacementSpace, ExampleTitle[]>,
): Promise<PlacementOrganism[]> {
  // The caller may use the AI and not list the person's organisms (place-names-scope.ts): the note alone.
  if (opts.withoutPlaces) return [];
  // An organism that does not admit the asking agent is not one it files into, and its name is its own.
  const orgItems = organismsAdmitting(await storage.listOrganisms({ member: opts.ownerName }), opts.viewerGaii).slice(0, MAX_ORGS);
  const organisms: PlacementOrganism[] = [];

  for (const org of orgItems) {
    const regKey = `organism.${org.id}.meta.workspaces`;
    const { items: regItems } = await storage.listAllMemory({ prefix: regKey, limit: 1000 });
    const wsSeen = new Map<string, { id: string; name?: string }>();
    for (const rec of regItems) {
      if (rec.key !== regKey) continue;
      for (const w of registryEntriesOf(rec.value)) if (!wsSeen.has(w.id)) wsSeen.set(w.id, { id: w.id, name: w.name });
    }

    const workspaces: PlacementWorkspace[] = [];
    for (const w of [...wsSeen.values()].slice(0, MAX_WS_PER_ORG)) {
      const records = new Map<string, MemoryRecord>();
      const summary = await collectWorkspaceSummary(storage, config, {
        orgId: org.id, ws: w.id, name: w.name, viewerGaii: opts.viewerGaii, reader: opts.reader,
        // The copy the summary takes its title from: a published one, else the bare one.
        ...(examplesOf ? { onItems: items => { for (const r of items) if (r.key.endsWith('.latest') || !records.has(r.key)) records.set(r.key, r); } } : {}),
      });
      if (!summary.readable) continue;
      // B2 (placement bias): carry a few recent document titles per space as "examples" so the
      // classifier can prefer the space where the SAME TYPE of material already lives, rather than
      // filing on topical keyword overlap alone. `recent` is already newest-first (collectWorkspaceSummary).
      const documentSpaces = summary.spaces
        .filter(s => s.mode === 'document')
        .map(s => {
          const shown = s.recent.slice(0, 3).filter((e): e is typeof e & { title: string } => !!e.title);
          const space: PlacementSpace = { namespace: s.namespace, name: s.name, ...(shown.length ? { examples: shown.map(e => e.title) } : {}) };
          examplesOf?.set(space, shown.flatMap(e => {
            const key = `organism.${org.id}.w.${w.id}.${s.namespace}.${e.id}`;
            const record = records.get(`${key}.latest`) ?? records.get(key);
            return record ? [{ title: e.title, record }] : [];
          }));
          return space;
        });
      workspaces.push({ id: w.id, name: summary.name, documentSpaces });
    }
    organisms.push({ id: org.id, name: org.name, description: org.description || '', workspaces });
  }
  return organisms;
}

/**
 * The placement context of one AI call: `context` as the caller reads it, for the answer; `forPrompt` the
 * same places with the example titles the call's models may read (internal/titles-for-model.ts); `models`
 * for the call itself. The planner asks here too.
 */
export async function placementForCall(
  owner: OwnerModel, opts: { ownerName: string; viewerGaii: string; reader: ContentReader; withoutPlaces?: boolean },
): Promise<{ context: PlacementOrganism[]; forPrompt: PlacementOrganism[]; models: ModelsOfCall }> {
  const examplesOf = new Map<PlacementSpace, ExampleTitle[]>();
  const context = await buildPlacementContext(owner.storage, owner.config, opts, examplesOf);
  const groups = context.flatMap(o => o.workspaces.map(w => w.documentSpaces.flatMap(s => examplesOf.get(s) ?? [])));
  const { titles, models } = await titlesForModel(owner, opts.reader, groups);
  const forPrompt = context.map(o => ({
    ...o,
    workspaces: o.workspaces.map(w => ({
      ...w,
      documentSpaces: w.documentSpaces.map(s => {
        const examples = (examplesOf.get(s) ?? []).flatMap(e => titles.get(e.record) ?? []);
        return { namespace: s.namespace, name: s.name, ...(examples.length ? { examples } : {}) };
      }),
    })),
  }));
  return { context, forPrompt, models };
}

/** The classify prompt template — the operator-managed `notebook-classify` system prompt if present
 *  and active, else the code fallback (same text; they share one source). */
async function loadClassifyTemplate(storage: Storage): Promise<string> {
  try {
    const rec = await storage.getSystemPrompt('notebook-classify');
    if (rec && rec.active && typeof rec.content === 'string' && rec.content.trim()) return rec.content;
  } catch (err) { logger.warn('loadClassifyTemplate: fall through to the code default', { error: String(err) }); }
  return NOTEBOOK_CLASSIFY_TEMPLATE;
}

function fillPrompt(template: string, context: PlacementOrganism[], text: string): string {
  return template
    .split('{{structure}}').join(JSON.stringify({ organisms: context }, null, 2))
    .split('{{note}}').join(text);
}

interface RawSuggestion { organismId?: unknown; workspaceId?: unknown; space?: unknown; title?: unknown; markdown?: unknown; confidence?: unknown; reason?: unknown }

/** Resolve a model's chosen ids against the real context: drop ids that don't exist, attach names. */
function resolveTarget(context: PlacementOrganism[], raw: RawSuggestion): PlacementTarget {
  const organismId = typeof raw.organismId === 'string' ? raw.organismId : null;
  const org = organismId ? context.find(o => o.id === organismId) : undefined;
  const workspaceId = org && typeof raw.workspaceId === 'string' ? raw.workspaceId : null;
  const ws = org && workspaceId ? org.workspaces.find(w => w.id === workspaceId) : undefined;
  const space = ws && typeof raw.space === 'string' && ws.documentSpaces.some(s => s.namespace === raw.space)
    ? (raw.space as string) : null;
  return {
    organismId: org ? org.id : null,
    organismName: org?.name,
    workspaceId: ws ? ws.id : null,
    workspaceName: ws?.name,
    space,
    reason: typeof raw.reason === 'string' ? raw.reason : undefined,
  };
}

export async function classifyNote(
  storage: Storage,
  config: AimeatConfig,
  opts: { gaii: string; ownerName: string; viewerGaii: string; text: string; reader: ContentReader; who?: AiCallerContext; withoutPlaces?: boolean },
): Promise<ClassifyResult> {
  const text = opts.text.trim();
  if (!text) throw new ClassifyError('INVALID_INPUT', 'text is required');

  // Owner's own model (shared resolution; throws NO_OPENROUTER_KEY when no key is configured).
  const owner = await resolveOwnerModel(storage, config, opts.gaii, 'notebook:classify', opts.who);

  const { context, forPrompt, models } = await placementForCall(owner, { ownerName: opts.ownerName, viewerGaii: opts.viewerGaii, reader: opts.reader, withoutPlaces: opts.withoutPlaces });
  const prompt = fillPrompt(await loadClassifyTemplate(storage), forPrompt, text);

  const result = await completeOwner(owner, prompt, NOTEBOOK_CLASSIFY_SYSTEM, { temperature: 0.2 }, models);

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(stripCodeblock(result.content).trim());
  } catch {
    throw new ClassifyError('PARSE_ERROR', 'The model did not return valid JSON. Try again.', 502);
  }

  const rawSug = (parsed.suggestion as RawSuggestion) ?? {};
  const target = resolveTarget(context, rawSug);
  const suggestion: PlacementSuggestion = {
    ...target,
    title: typeof rawSug.title === 'string' && rawSug.title.trim() ? rawSug.title.trim() : 'Untitled',
    markdown: typeof rawSug.markdown === 'string' ? rawSug.markdown : text,
    confidence: typeof rawSug.confidence === 'number' ? Math.max(0, Math.min(1, rawSug.confidence)) : 0.5,
  };
  const alternatives = Array.isArray(parsed.alternatives)
    ? (parsed.alternatives as RawSuggestion[]).slice(0, 2).map(a => resolveTarget(context, a)).filter(t => t.organismId)
    : [];
  const cn = parsed.createNew as { suggest?: unknown; organismName?: unknown; workspaceName?: unknown; reason?: unknown } | undefined;
  const createNew = cn && cn.suggest
    ? {
        suggest: true,
        organismName: typeof cn.organismName === 'string' ? cn.organismName : undefined,
        workspaceName: typeof cn.workspaceName === 'string' ? cn.workspaceName : undefined,
        reason: typeof cn.reason === 'string' ? cn.reason : undefined,
      }
    : null;

  return { suggestion, alternatives, createNew, context: { organisms: context }, model: result.model };
}

// ── Distribute: split a note into placed chunks (notebook stage 3) ──

export interface DistributeChunk extends PlacementTarget {
  title: string;
  markdown: string;
  createNew?: { suggest: boolean; organismName?: string; workspaceName?: string } | null;
}
export interface DistributeResult {
  chunks: DistributeChunk[];
  context: { organisms: PlacementOrganism[] };
  model: string;
}

const MAX_CHUNKS = 12;   // B3: the distribute prompt now allows up to 12 chunks — keep the code cap in step

async function loadDistributeTemplate(storage: Storage): Promise<string> {
  try {
    const rec = await storage.getSystemPrompt('notebook-distribute');
    if (rec && rec.active && typeof rec.content === 'string' && rec.content.trim()) return rec.content;
  } catch (err) { logger.warn('loadDistributeTemplate: fall through to the code default', { error: String(err) }); }
  return NOTEBOOK_DISTRIBUTE_TEMPLATE;
}

interface RawChunk extends RawSuggestion { createNew?: { suggest?: unknown; organismName?: unknown; workspaceName?: unknown } }

/** Split a (typically enriched) note into self-contained chunks, each resolved to a real home (or a
 *  create-new hint). Reuses the same OpenRouter resolution + placement context + id-resolution as the
 *  classifier so the frontend can render/override homes the same way; the per-chunk materialize runs
 *  client-side over the generic memory/organism APIs (no-SSR). */
export async function distributeNote(
  storage: Storage,
  config: AimeatConfig,
  opts: { gaii: string; ownerName: string; viewerGaii: string; text: string; reader: ContentReader; who?: AiCallerContext; withoutPlaces?: boolean },
): Promise<DistributeResult> {
  const text = opts.text.trim();
  if (!text) throw new ClassifyError('INVALID_INPUT', 'text is required');

  const owner = await resolveOwnerModel(storage, config, opts.gaii, 'notebook:distribute', opts.who);
  const { context, forPrompt, models } = await placementForCall(owner, { ownerName: opts.ownerName, viewerGaii: opts.viewerGaii, reader: opts.reader, withoutPlaces: opts.withoutPlaces });
  const prompt = fillPrompt(await loadDistributeTemplate(storage), forPrompt, text);

  const result = await completeOwner(owner, prompt, NOTEBOOK_DISTRIBUTE_SYSTEM, { temperature: 0.2 }, models);

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(stripCodeblock(result.content).trim());
  } catch {
    throw new ClassifyError('PARSE_ERROR', 'The model did not return valid JSON. Try again.', 502);
  }

  const rawChunks = Array.isArray(parsed.chunks) ? (parsed.chunks as RawChunk[]).slice(0, MAX_CHUNKS) : [];
  const chunks: DistributeChunk[] = rawChunks.map((rc) => {
    const target = resolveTarget(context, rc);
    const cn = rc.createNew;
    const createNew = cn && cn.suggest
      ? {
          suggest: true,
          organismName: typeof cn.organismName === 'string' ? cn.organismName : undefined,
          workspaceName: typeof cn.workspaceName === 'string' ? cn.workspaceName : undefined,
        }
      : null;
    return {
      ...target,
      title: typeof rc.title === 'string' && rc.title.trim() ? rc.title.trim() : 'Untitled',
      markdown: typeof rc.markdown === 'string' ? rc.markdown : '',
      createNew,
    };
  }).filter(c => c.markdown.trim());

  return { chunks, context: { organisms: context }, model: result.model };
}
