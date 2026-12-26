/**
 * @file src/services/classification/internal/row-target.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description From what a caller names (a workspace, a row space by its name or its namespace, and a
 *   row id) to the label address of the row or, with no row id, of the space itself. The space is
 *   looked up in the workspace manifest with the lookup the row endpoints use (resolveRowSpace), so a
 *   label can only be stored where the row reads look for it.
 *
 *   An item of the explorer or of the exceptions list is named by its own `key` instead, which is
 *   exact also when one space's name is another space's namespace.
 *
 *   ONE REFUSAL. A workspace without a manifest, a space it does not have and a space that holds no
 *   rows are answered with the words and the status a caller who may not read the workspace gets, so
 *   the answer does not tell somebody outside which spaces a workspace has. The caller asks whether
 *   the actor may read the target before anything else is checked (labels.ts namedTargetOf).
 * @structure NOT_A_READER · NamedRow · namedRowTarget()
 * @usage const target = await namedRowTarget(deps, { organismId, ws, space: 'Event log', rowId: 'r1' });
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import type { ContentLabelTarget } from '../../../storage/interface.js';
import { readWorkspaceManifest } from '../../workspace/meta.js';
import { isRowBackedSpace } from '../../place/meta-read.js';
import { resolveRowSpace, WorkspaceRowError, type RowObjectType } from '../../workspace-rows/row-space.js';
import { ClassificationError, type ClassificationDeps } from '../label-core.js';
import { parseRowKey, rowSpaceTarget, rowTarget } from './row-address.js';

/** The one refusal for organism content that is absent or not the caller's to read. */
export const NOT_A_READER = 'No such content or row space, or you may not read the workspace or the part of the organism it belongs to.';

/** A row or a row space as a caller names it: by its parts, or by the `key` a list gave out. */
export type NamedRow = { organismId: string } & ({ ws: string; space: string; rowId: string | null } | { key: string });

/** The label address of a named row or row space; 404 for a space the workspace does not have. */
export async function namedRowTarget(deps: ClassificationDeps, named: NamedRow): Promise<ContentLabelTarget> {
  const refuse = () => new ClassificationError('NOT_FOUND', 404, NOT_A_READER);
  const typesOf = async (ws: string): Promise<RowObjectType[]> =>
    ((await readWorkspaceManifest(deps.storage, named.organismId, ws, deps.config.nodeId))?.objectTypes ?? []) as RowObjectType[];

  if ('key' in named) {
    const at = parseRowKey(named.key);
    if (!at) throw refuse();
    const target: ContentLabelTarget = { kind: 'row', scope: `organism:${named.organismId}`, key: named.key };
    // A stored label names itself also after its space left the manifest: the list still shows it.
    if ((await typesOf(at.ws)).some(t => isRowBackedSpace(t) && (t.namespace ?? t.name) === at.namespace) || await deps.storage.getContentLabel(target)) return target;
    throw refuse();
  }
  let namespace: string;
  try {
    namespace = resolveRowSpace(await typesOf(named.ws), named.space).namespace;
  } catch (err) {
    if (err instanceof WorkspaceRowError) throw refuse();
    throw err;
  }
  return named.rowId === null ? rowSpaceTarget(named.organismId, named.ws, namespace)
    : rowTarget(named.organismId, named.ws, namespace, named.rowId);
}
