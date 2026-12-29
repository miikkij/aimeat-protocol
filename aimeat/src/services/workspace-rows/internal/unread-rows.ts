/**
 * @file src/services/workspace-rows/internal/unread-rows.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which rows a delete is about to remove that the agent asking may not read, for the owner's
 *   notice (services/classification/unread-delete.ts). One row is asked at its own address. A delete of
 *   everything before a cutoff reads no row for it: a row without a label of its own takes its space's, so the
 *   space is asked once, and after that only the rows that carry a label, and of those only the ones the agent
 *   may not read are looked up, many in one statement, until one is older than the cutoff. A space the agent
 *   may not read is said without looking at its rows. A row has no bin, so the notice says that it cannot be
 *   restored.
 * @structure RowsAt · unreadRow() · unreadRowsBefore()
 * @usage const unread = await unreadRow(reader, { organismId, wsId, namespace }, rowId);
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (wish-the-owner-hears-when-an-agent-deletes-content-it-may-not-rea).
 */
import type { Storage } from '../../../storage/interface.js';
import type { ContentReader } from '../../classification/reader.js';
import { parseRowKey, rowSpaceTarget, rowTarget } from '../../classification/row-address.js';
import { unreadBy, type UnreadItem } from '../../classification/unread-delete.js';
import { logger } from '../../../utils/logger.js';

/** Rows looked up in one statement. */
const ROW_CHUNK = 500;

export interface RowsAt { organismId: string; wsId: string; namespace: string }

const nameOf = (at: RowsAt, what: string): string => `organism.${at.organismId}.w.${at.wsId}.${at.namespace}.${what}`;

/** The one row, when this reader may not see it. */
export function unreadRow(reader: ContentReader | undefined, at: RowsAt, rowId: string): Promise<UnreadItem[]> {
  return unreadBy(reader, [{ holder: null, name: nameOf(at, rowId), target: rowTarget(at.organismId, at.wsId, at.namespace, rowId) }]);
}

/** One item for all rows stored before `cutoff`, when this reader may not see some of them. */
export async function unreadRowsBefore(storage: Storage, reader: ContentReader | undefined, at: RowsAt, cutoff: string): Promise<UnreadItem[]> {
  if (!reader || reader.kind !== 'ai') return [];
  const space = rowSpaceTarget(at.organismId, at.wsId, at.namespace);
  const all: UnreadItem = { holder: null, name: nameOf(at, '*'), target: space };
  if ((await unreadBy(reader, [all])).length) return [all];
  try {
    const labelled = await storage.getContentLabelsUnder('row', space.scope, [`${space.key}/`]);
    const hidden = await unreadBy(reader, labelled.map(l => ({ holder: null, name: l.key, target: { kind: l.kind, scope: l.scope, key: l.key } })));
    const ids = hidden.map(row => parseRowKey(row.target.key)?.rowId).filter((id): id is string => !!id);
    for (let i = 0; i < ids.length; i += ROW_CHUNK) {
      const stored = await storage.getWorkspaceRowsByIds(at.organismId, at.wsId, at.namespace, ids.slice(i, i + ROW_CHUNK));
      if (stored.some(r => r.createdAt < cutoff)) return [all];
    }
  } catch (err) {
    logger.warn('unread rows: could not tell which rows the agent may read, so the owner is not told', { agent: reader.principal, error: String(err) });
  }
  return [];
}
