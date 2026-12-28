/**
 * @file src/services/workspace/internal/transfer-labels.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The classification labels of a workspace that is exported and imported. They are NOT
 *   carried: a label names a class of the node it was set on, and who may set one there is decided per
 *   item (classification/labels.ts), which an archive cannot say for the node it lands on. The export
 *   counts the labels of what it holds, and the import says that they did not come along, so a person
 *   who restores classified material knows to classify it again.
 * @structure ExportLabels · labelsOf · labelsIn · labelsNote
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 88).
 */
import type { ContentLabelTarget, Storage } from '../../../storage/interface.js';
import { workspaceTarget } from '../../classification/containers.js';

/** `items`: how many records, rows and files of the archive had a label. `workspace`: the workspace itself had one. */
export interface ExportLabels { items: number; workspace: boolean }

/** The labels on what an export holds, or null when there are none. */
export async function labelsOf(storage: Storage, orgId: string, ws: string, targets: readonly ContentLabelTarget[]): Promise<ExportLabels | null> {
  const places = new Map<string, { kind: ContentLabelTarget['kind']; scope: string; keys: Set<string> }>();
  for (const t of targets) {
    const place = `${t.kind}\u0000${t.scope}`;
    const had = places.get(place) ?? { kind: t.kind, scope: t.scope, keys: new Set<string>() };
    had.keys.add(t.key);
    places.set(place, had);
  }
  let items = 0;
  for (const p of places.values()) items += (await storage.getContentLabels(p.kind, p.scope, [...p.keys])).filter(l => l.label).length;
  const workspace = !!(await storage.getContentLabel(workspaceTarget(orgId, ws)))?.label;
  return items || workspace ? { items, workspace } : null;
}

/** The labels an archive names, or null when it names none. */
export function labelsIn(raw: unknown): ExportLabels | null {
  const l = (raw && typeof raw === 'object' ? raw : {}) as Partial<ExportLabels>;
  const items = Number.isSafeInteger(l.items) && l.items! > 0 ? l.items! : 0;
  return items || l.workspace === true ? { items, workspace: l.workspace === true } : null;
}

/** What an import says of them. */
export function labelsNote(name: string, { items, workspace }: ExportLabels): string {
  const had = [...(items ? [`${items} ${items === 1 ? 'item' : 'items'}`] : []), ...(workspace ? ['the workspace itself'] : [])];
  return `In "${name}", ${had.join(' and ')} had a classification label. Labels do not come along with an import: the new workspace follows this place's own defaults until somebody classifies it again.`;
}
