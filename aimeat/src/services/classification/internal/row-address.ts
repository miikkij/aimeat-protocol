/**
 * @file src/services/classification/internal/row-address.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The label address of a workspace row and of its row space, built and read in this one
 *   module.
 *
 *   THE FORM. A row's label is stored under kind `row`, scope `organism:<id>` and the key
 *   `<ws>/<namespace>/<rowId>`; the space's own label is under `<ws>/<namespace>`. The namespace is
 *   the one the rows are stored under, never the space's display name, so a label set by either name
 *   is one label and a renamed space keeps the labels of its rows. In the namespace `%` is written
 *   `%25` and `/` is written `%2F`, so the first two slashes always end the workspace and the
 *   namespace, and everything after them is the row id as it is.
 *
 *   Until 2026-12-22 the key held the display name as it was. A slash in it made the row's space
 *   unreadable from the key, and two rows could share one key; services/classification/
 *   row-address-move.ts carries the labels stored in that form to this one at the node's start.
 * @structure RowAddress · rowTarget() · rowSpaceTarget() · parseRowKey() · rowSpaceOf() · isRowSpaceTarget()
 * @usage
 *   const t = rowTarget(orgId, ws, space.namespace, row.rowId);
 *   const { ws, namespace, rowId } = parseRowKey(t.key)!;   // rowId null: the space itself
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import type { ContentLabelTarget } from '../../../storage/interface.js';

/** What a row label's key names. `rowId` null is the row space itself. */
export interface RowAddress {
  ws: string;
  namespace: string;
  rowId: string | null;
}

const encode = (namespace: string): string => namespace.replaceAll('%', '%25').replaceAll('/', '%2F');
const decode = (part: string): string => part.replaceAll('%2F', '/').replaceAll('%25', '%');

/** The label address of a row space: the label its rows take when they have none of their own. */
export function rowSpaceTarget(organismId: string, ws: string, namespace: string): ContentLabelTarget {
  return { kind: 'row', scope: `organism:${organismId}`, key: `${ws}/${encode(namespace)}` };
}

/** The label address of one row, by the NAMESPACE it is stored under (RowSpace.namespace), not the space's name. */
export function rowTarget(organismId: string, ws: string, namespace: string, rowId: string): ContentLabelTarget {
  const space = rowSpaceTarget(organismId, ws, namespace);
  return { ...space, key: `${space.key}/${rowId}` };
}

/** The parts of a row label's key, or null when it is not one rowTarget or rowSpaceTarget builds. */
export function parseRowKey(key: string): RowAddress | null {
  const a = key.indexOf('/');
  if (a <= 0) return null;
  const b = key.indexOf('/', a + 1);
  const part = b < 0 ? key.slice(a + 1) : key.slice(a + 1, b);
  const namespace = decode(part);
  if (!part || encode(namespace) !== part || b === key.length - 1) return null;
  return { ws: key.slice(0, a), namespace, rowId: b < 0 ? null : key.slice(b + 1) };
}

/** The address of the space a row's address is in; a space's address is its own. */
export function rowSpaceOf(t: ContentLabelTarget): ContentLabelTarget {
  return { kind: t.kind, scope: t.scope, key: t.key.split('/').slice(0, 2).join('/') };
}

/** Is this the address of a row space itself, and not of a row in one? */
export function isRowSpaceTarget(t: Pick<ContentLabelTarget, 'kind' | 'key'>): boolean {
  return t.kind === 'row' && parseRowKey(t.key)?.rowId === null;
}
