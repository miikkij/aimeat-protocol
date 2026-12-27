/**
 * @file src/services/app-model-tools/store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Writes the tools of an app's data model into the app's tool manifest
 *   (`apps.<file>.tools`), at every publish and at a fork. The manifest then follows the model: a new
 *   field, choice or step is in the tool at the next publish, and a kind that stops offering a tool takes
 *   it away. The tools the owner wrote by hand stay, and one of the same name wins over the model's.
 *
 *   The manifest is public, as every manifest is, also for an app that is not open to everyone: it holds
 *   the names of the fields and never a record.
 *   A manifest the owner keeps private stays private.
 *
 *   A tool bound to an action that the extension marks as the person's own decision is refused by the write
 *   (services/app-tools-record/decision-binding.ts). Such a tool is left out and named, and the others are stored.
 * @structure storeModelTools(deps, caller, app, pipeline) → { tools, shadowed, refused?, code? } ·
 *   publishModelTools(deps, caller, app, report)
 * @usage const made = await storeModelTools({ storage, config }, caller, { filename, html }, 'publish');
 * @version-history
 *   v1.1.0 — 2026-12-26 — Tools bound to the app's own extension; one the write refuses does not hold back the others.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { isDeepStrictEqual } from 'node:util';
import type { MemoryWriteCaller, MemoryWriteFanout } from '../memory/write.js';
import { writeMemoryRecord } from '../memory/write.js';
import { AppToolsDocSchema, appToolsKey, type AppTool } from '../../models/app-tool-schemas.js';
import { modelBlock, parseAppModel } from '../app-model/data-model.js';
import { logger } from '../../utils/logger.js';
import { PERSON_DECIDES } from '../extension-record/decision-mark.js';
import { isModelTool } from './binding.js';
import { toolsFromModel } from './internal/tools.js';

/** How often a write starts again on a newer manifest before it gives up. */
const TRIES = 3;

export interface ModelToolsStored {
  /** The names of the tools that stand in the manifest and come from the model. */
  tools: string[];
  /** The model's tools left out because the owner wrote one of the same name. */
  shadowed: string[];
  /** The tools left out because their action is the person's own decision. */
  refused?: string[];
  /** Why the manifest was not written. */
  code?: string;
}

/** The tools of the model in a page's HTML; none when it has no model or the model cannot be used. */
function toolsOfPage(filename: string, html: string): AppTool[] {
  const parsed = parseAppModel(html);
  const block = modelBlock(html);
  // As JSON, so that a tool reads the same here as it does from the stored manifest.
  return parsed && 'model' in parsed && block ? JSON.parse(JSON.stringify(toolsFromModel(filename, block, parsed.model))) as AppTool[] : [];
}

/** The names of the tools a refused write listed (decisionToolRefusal's `details.tools`). */
function refusedNames(details: unknown): string[] {
  const list = (details as { tools?: unknown } | undefined)?.tools;
  return Array.isArray(list) ? list.map((t) => String((t as { tool?: unknown } | null)?.tool)) : [];
}

export async function storeModelTools(
  deps: MemoryWriteFanout, caller: MemoryWriteCaller, app: { filename: string; html: string }, pipeline: string,
): Promise<ModelToolsStored> {
  let made = toolsOfPage(app.filename, app.html);
  let refused: string[] = [];
  const key = appToolsKey(app.filename);
  let code: string | undefined;
  for (let n = 0; n < TRIES; n++) {
    const now = await deps.storage.getMemory(caller.targetGaii, key);
    const doc = (now?.value ?? {}) as { version?: number; tools?: AppTool[] };
    const old = Array.isArray(doc.tools) ? doc.tools : [];
    const own = old.filter((t) => !isModelTool(t));
    const taken = new Set(own.map((t) => t.name));
    const mine = made.filter((t) => !taken.has(t.name));
    const answer: ModelToolsStored = { tools: mine.map((t) => t.name), shadowed: made.filter((t) => taken.has(t.name)).map((t) => t.name), ...(refused.length ? { refused } : {}) };
    const tools = [...own, ...mine];
    // Nothing was there and nothing comes, or the manifest says this already: no write, no new version.
    if (isDeepStrictEqual(old, tools)) return answer;
    const value = AppToolsDocSchema.safeParse({ ...doc, version: (doc.version ?? 0) + 1, updatedAt: new Date().toISOString(), tools });
    if (!value.success) return { tools: [], shadowed: [], code: 'INVALID_TOOL_MANIFEST' };
    // The tools are a part of the app that was just published, so the permission to publish covers them.
    const put = await writeMemoryRecord(deps, caller, {
      key, value: value.data, visibility: now?.visibility ?? 'public', tags: now?.tags ?? ['commerce', 'app-tools'], pipeline,
      ownerScoped: true, authorisingScope: 'app:write', expectedVersion: now?.version ?? 0,
    });
    if (put.ok) return answer;
    code = put.code;
    const bad = code === PERSON_DECIDES ? refusedNames(put.details) : [];
    const left = made.filter((t) => !bad.includes(t.name));
    if (left.length < made.length) {
      refused = [...refused, ...bad];
      made = left;
      continue;
    }
    if (code !== 'VERSION_CONFLICT') break;
  }
  return { tools: [], shadowed: [], ...(refused.length ? { refused } : {}), code };
}

/**
 * The tools a published version offers; a version without a model loses those of the version before. The
 * version is stored already, so a failure never ends the publish: it is said in the model's report.
 */
export async function publishModelTools(
  deps: MemoryWriteFanout, caller: MemoryWriteCaller, app: { filename: string; html: string }, report: { problems: string[]; tools?: string[] } | null,
): Promise<void> {
  const put = await storeModelTools(deps, caller, app, 'publish.app-model-tools')
    .catch((err: unknown): ModelToolsStored => ({ tools: [], shadowed: [], code: String(err) }));
  // The answer names what stands in the manifest, not what the model asked for.
  if (report?.tools) {
    if (put.tools.length) report.tools = put.tools; else delete report.tools;
  }
  if (put.code) logger.warn('publishApp: the tools of the data model were not stored', { filename: app.filename, owner: caller.targetGaii, code: put.code });
  if (put.code) report?.problems.push(`The app's tools were not stored (${put.code}). Publish the app again.`);
  if (put.refused?.length) report?.problems.push(`The tools ${put.refused.join(', ')} were left out: their action is the person's own decision, so no tool may take it.`);
  if (put.shadowed.length) report?.problems.push(`The app's tool manifest has tools of its own called ${put.shadowed.join(', ')}, so the model's tools of those names were left out. Take them off the manifest to use the model's.`);
}
