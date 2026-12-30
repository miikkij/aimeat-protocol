/**
 * @file src/services/workspace/internal/transfer-rows.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The row spaces of a workspace (`backing: 'rows'`, services/workspace-rows/) in a
 *   workspace export and a workspace import. A row space lives in its own table, not in memory keys,
 *   so the memory scan of the export never met it: until 2026-10-15 a backup carried the space in
 *   the manifest and none of its rows, and the import then made the space empty without a word
 *   (feature-list audit #68).
 *
 *   THE EXPORT reads every row of every row space the manifest declares, oldest first, through the
 *   same classification reader the records pass (show, then leave with the destination `export`),
 *   and names what it kept back. It stops at the most a workspace may hold
 *   (config.wsRowsMaxPerWorkspace) and says so in `truncated`.
 *
 *   THE IMPORT builds every row before anything is written, so the workspace and organism quotas
 *   (enforceQuota, the check every row write makes) refuse a bundle that does not fit before the
 *   first key of the new workspace exists. A row keeps its id, its body and when it happened; it is
 *   written now, by the importer. A row of a space the bundle's manifest does not declare as a row
 *   space is not written and is named.
 * @structure ExportRow · ExportTruncation · leaveHeld() · collectRowSpaces() · prepareRowRestore() · writeRestoredRows()
 * @usage
 *   const { rows, leftOut, truncated } = await collectRowSpaces(deps, { orgId, ws, manifest, reader });
 *   const plan = await prepareRowRestore(deps, { orgId, ws: newWs, manifest, rows, importerIdentity });
 * @version-history
 *   2026-12-30 — A manifest entry without a text name or namespace is no row space, and no longer ends the
 *     export (security review portion 98).
 *   2026-12-23 — leaveHeld takes each item with its words: an item whose check has not run yet, and the
 *     `.version.N` copy of a held document, stay behind too (security review portion 41).
 *   2026-12-22 — A row's label is looked up at the space's namespace (classification/row-address.ts).
 *   2026-12-13 — leaveHeld: an export leaves out a row (and, through export.ts, a record) held from its AI
 *     exporter for its content risk marks and names it in leftOut; the bundle has no field to carry the
 *     hold, and the organism export gave a plain member's agent the held body (portion 7).
 *   2026-12-13 — writeRestoredRows writes the rows in one step with the quota count (row-quota.ts
 *     writeWithinQuota) and takes { storage, config }; the import calls it before its first other write
 *     (F-167076e0a1).
 *   2026-12-13 — The import refuses a row larger than the limit for one row (wsRowsMaxRowKb) with
 *     413 ROW_TOO_LARGE before anything is written, as every append does (security audit 2026-12-13,
 *     F-9cd5b98e1e).
 *   2026-10-27 — A row's classification label is read at its rowId, where it is set; the surrogate id
 *     found none, so a row label never kept a row out of the export (secaudit2026oct26).
 *   2026-10-15 — Initial (feature-list audit #68).
 */
import { randomUUID } from 'node:crypto';
import type { Storage, WorkspaceRowRecord } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import type { ContentReader } from '../../classification/reader.js';
import { rowTarget } from '../../classification/labels.js';
import { leftOutOf, type LeftOut } from '../../classification-answer/exits.js';
import { isRowBackedSpace } from '../../place/meta-read.js';
import { manifestSpaces } from '../../place/manifest-copies.js';
import { resolveRowSpace, columnsForBody, WorkspaceRowError, type RowObjectType } from '../../place/row-space.js';
import { enforceQuota } from '../../workspace-rows/row-service.js';
import { writeWithinQuota } from '../../workspace-rows/row-quota.js';
import { lastWriterOf } from '../../workspace-rows/row-revisions.js';
import { heldFromReaderMany, riskReaderOfContent, type ReadItem } from '../../content/risk-read.js';
import { contentRiskTextOf } from '../../content/risk-intake.js';

/** One row as a workspace export carries it. */
export interface ExportRow {
  namespace: string; rowId: string; occurredAt: string; createdAt: string; updatedAt: string; createdBy: string;
  body: Record<string, unknown>;
}

/** Something the export did not carry in full: what it was, how many it carried, how many there are. */
export interface ExportTruncation { what: 'records' | 'rows'; namespace?: string; exported: number; total: number }

interface Deps { storage: Storage; config: AimeatConfig }

const PAGE = 500;

/** The row spaces a manifest declares by a text name or namespace; another entry of the list is no space. */
const rowSpacesOf = (manifest: unknown): RowObjectType[] =>
  manifestSpaces<RowObjectType & { name?: unknown; namespace?: unknown }>(manifest).flatMap((t) => {
    if (!isRowBackedSpace(t)) return [];
    const name = typeof t.name === 'string' && t.name.trim() ? t.name : undefined;
    const namespace = typeof t.namespace === 'string' && t.namespace.trim() ? t.namespace : undefined;
    return name || namespace ? [{ ...t, name, namespace }] : [];
  });

/**
 * The items an export may hand this exporter, and the ones held from it for their content risk marks
 * (services/content/risk-read.ts heldFromReaderMany). A bundle carries no field beside an item, so a
 * held item stays behind as a file download does, and is named in `leftOut`. The person in person, the
 * home's owner, the writer and an approver (the workspace's creator, an organism admin) are not held.
 */
export async function leaveHeld<T>(
  deps: Deps, reader: ContentReader, items: readonly T[], itemOf: (item: T) => ReadItem, keyOf: (item: T) => string,
): Promise<{ kept: T[]; leftOut: LeftOut[] }> {
  const held = await heldFromReaderMany(deps, riskReaderOfContent(reader), items.map(itemOf));
  return {
    kept: items.filter((_, i) => !held[i]),
    leftOut: items.filter((_, i) => held[i]).map((it) => ({
      key: keyOf(it), label: 'content-risk-held', from: 'own' as const,
      reason: 'held for its content risk marks until the workspace creator or an organism admin releases it',
    })),
  };
}

/** Every row of every row space the manifest declares, as the exporter may take them out. */
export async function collectRowSpaces(
  deps: Deps, opts: { orgId: string; ws: string; manifest: unknown; reader: ContentReader },
): Promise<{ rows: ExportRow[]; leftOut: LeftOut[]; truncated: ExportTruncation[] }> {
  const { storage, config } = deps;
  const { orgId, ws, reader } = opts;
  const limit = Math.max(1, config.wsRowsMaxPerWorkspace);
  const rows: ExportRow[] = [];
  const leftOut: LeftOut[] = [];
  const truncated: ExportTruncation[] = [];
  for (const ot of rowSpacesOf(opts.manifest)) {
    const space = resolveRowSpace([ot], (ot.name ?? ot.namespace) as string);
    if (rows.length >= limit) {
      const total = (await storage.workspaceRowStats(orgId, ws, space.namespace))[0]?.rows ?? 0;
      if (total > 0) truncated.push({ what: 'rows', namespace: space.namespace, exported: 0, total });
      continue;
    }
    let cursor: string | null = null;
    let taken = 0;
    do {
      const page = await storage.listWorkspaceRows({
        organismId: orgId, wsId: ws, namespace: space.namespace, order: 'asc',
        limit: Math.min(PAGE, limit - rows.length), ...(cursor ? { cursor } : {}),
      });
      // A row label is set at the space's namespace and the caller-visible rowId (classification/row-address.ts).
      const target = (r: WorkspaceRowRecord) => rowTarget(orgId, ws, space.namespace, r.rowId);
      const shown = await reader.show(page.rows, target);
      const { kept: leaving, left } = await reader.leave(shown, target, { kind: 'export', organismId: orgId });
      leftOut.push(...leftOutOf(left, (r) => `${space.namespace}/${r.rowId}`));
      const { kept, leftOut: held } = await leaveHeld(deps, reader, leaving,
        (r) => ({ subject: { kind: 'row', org: orgId, ws, space: space.namespace, id: r.rowId }, text: contentRiskTextOf(r.body), from: lastWriterOf(r) }),
        (r) => `${space.namespace}/${r.rowId}`);
      leftOut.push(...held);
      for (const r of kept) {
        rows.push({ namespace: space.namespace, rowId: r.rowId, occurredAt: r.occurredAt, createdAt: r.createdAt, updatedAt: r.updatedAt, createdBy: r.createdBy, body: r.body });
      }
      taken += page.rows.length;
      cursor = page.cursor;
    } while (cursor && rows.length < limit);
    if (cursor) {
      // A cursor can follow a full last page, so the count decides whether anything was left.
      const total = (await storage.workspaceRowStats(orgId, ws, space.namespace))[0]?.rows ?? taken;
      if (total > taken) truncated.push({ what: 'rows', namespace: space.namespace, exported: taken, total });
    }
  }
  return { rows, leftOut, truncated };
}

/**
 * The rows a bundle carries, built as they will be stored in the new workspace, with the quotas
 * checked. Nothing is written here; a quota refusal (WorkspaceRowError QUOTA_EXCEEDED) throws
 * before the caller writes anything.
 */
export async function prepareRowRestore(
  deps: Deps,
  opts: { orgId: string; ws: string; manifest: unknown; rows: unknown; importerIdentity: string },
): Promise<{ records: WorkspaceRowRecord[]; skipped: Array<{ namespace: string; id: string; role: string }> }> {
  const list = Array.isArray(opts.rows) ? opts.rows as Array<Partial<ExportRow>> : [];
  const spaces = rowSpacesOf(opts.manifest);
  const byNamespace = new Map(spaces.map((ot) => {
    const s = resolveRowSpace([ot], (ot.name ?? ot.namespace) as string);
    return [s.namespace, s] as const;
  }));
  const now = new Date().toISOString();
  const maxRowBytes = deps.config.wsRowsMaxRowKb * 1024;
  const records: WorkspaceRowRecord[] = [];
  const skipped: Array<{ namespace: string; id: string; role: string }> = [];
  for (const r of list) {
    const namespace = typeof r?.namespace === 'string' ? r.namespace : '';
    const rowId = typeof r?.rowId === 'string' && r.rowId ? r.rowId.slice(0, 200) : randomUUID();
    const space = byNamespace.get(namespace);
    const body = r?.body && typeof r.body === 'object' && !Array.isArray(r.body) ? r.body : null;
    if (!space || !body) { skipped.push({ namespace, id: rowId, role: 'row' }); continue; }
    const bytes = Buffer.byteLength(JSON.stringify(body), 'utf8');
    // The limit for one row that every append answers to (row-service.ts appendRows), with its code,
    // before anything is written (security audit 2026-12-13, F-9cd5b98e1e).
    if (bytes > maxRowBytes) {
      throw new WorkspaceRowError('ROW_TOO_LARGE', 413,
        `The row ${rowId} of ${namespace} in this archive is ${bytes} bytes and the limit for one row is ${maxRowBytes}. A row is a row: something this size is a document, and it belongs in a memory record or the file store with the row pointing at it. Nothing was restored.`);
    }
    const occurred = typeof r.occurredAt === 'string' && !Number.isNaN(Date.parse(r.occurredAt)) ? new Date(r.occurredAt).toISOString() : now;
    records.push({
      id: randomUUID(), organismId: opts.orgId, wsId: opts.ws, namespace, rowId,
      ...columnsForBody(space, body), occurredAt: occurred, createdAt: now, updatedAt: now,
      createdBy: opts.importerIdentity, body, bytes,
    });
  }
  // One row id once per space: the last copy wins, as an append does.
  const deduped = [...new Map(records.map((x) => [`${x.namespace}\u0000${x.rowId}`, x])).values()];
  if (deduped.length) await enforceQuota(deps, opts.orgId, opts.ws, deduped);
  return { records: deduped, skipped };
}

/**
 * Write prepared rows in one step with the quota count (row-quota.ts writeWithinQuota), so an append
 * in the same organism meanwhile cannot take both past the quota that prepareRowRestore checked
 * (F-167076e0a1). A refusal throws QUOTA_EXCEEDED having written none of them; the import calls this
 * before its first other write, so nothing is half restored. Answers how many were written.
 */
export async function writeRestoredRows(deps: Deps, records: WorkspaceRowRecord[]): Promise<number> {
  if (records.length) await writeWithinQuota(deps, records, []);
  return records.length;
}
