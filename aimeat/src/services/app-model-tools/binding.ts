/**
 * @file src/services/app-model-tools/binding.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The `action_id` of an app tool made from a data model: `model:<app file>:<kind>:<verb>`.
 *   It names the app of the account that holds the tool manifest.
 * @structure MODEL_BINDING · bindingOf(filename, kind, verb) · parseBinding(actionId) · isModelTool(tool)
 * @usage parseBinding('model:deals.html:deal:list');   // { filename: 'deals.html', kind: 'deal', verb: 'list' }
 * @version-history
 *   v1.1.0 — 2026-12-26 — A tool the model binds to an action of the app's own extension carries `fromModel`.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import type { ModelTool } from '../app-model/data-model.js';

/** How the `action_id` of a tool made from a data model begins. */
export const MODEL_BINDING = 'model:';
const BINDING_RE = /^model:(.+):([a-z][A-Za-z0-9_]{0,39}):(list|save|move|remove|propose)$/;

export const bindingOf = (filename: string, kind: string, verb: ModelTool): string => `${MODEL_BINDING}${filename}:${kind}:${verb}`;

export interface ModelBinding { filename: string; kind: string; verb: ModelTool }

/** What a `model:` binding names, or null for any other. */
export function parseBinding(actionId: string): ModelBinding | null {
  const m = BINDING_RE.exec(actionId);
  return m ? { filename: m[1]!, kind: m[2]!, verb: m[3] as ModelTool } : null;
}

/** Whether a tool of a manifest was made from the app's data model: by its binding, or by the mark of one bound to an extension's action. */
export const isModelTool = (tool: unknown): boolean => {
  const { action_id: id, fromModel } = (tool ?? {}) as { action_id?: unknown; fromModel?: unknown };
  if (fromModel === true) return true;
  return typeof id === 'string' && id.startsWith(MODEL_BINDING);
};
