/**
 * @file src/services/workspace/operations/public-collectors.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The published content a workspace share hands out, and the member read of a
 *   workspace's records: which pages and records the share meta opens, and the collectors that load
 *   them. Moved out of shared.ts (max-file-lines) when the collectors took the classification reader
 *   (TARGET-082): a share hands content out of the organism, so it passes the component's show and
 *   leave; the member read passes show.
 * @structure SharePending · createPublicCollectors(storage, config) → { isDocPublic, readWsManifestValue,
 *   collectPublicDocs, collectWsRecords, collectPublicRecords, docsToMarkdown }
 * @usage
 *   const found = await collectPublicDocs(id, ws, share);   // 404 when found.count is 0
 *   // … the share gate …
 *   const docs = await found.release(readerFor({ storage, config }, req.auth));
 * @version-history
 *   2026-12-29 — One read lists each namespace once, and past 50 of them the workspace once; it listed once
 *     for each object type of the manifest, which a member writes (security review portion 92, M-1).
 *   2026-12-27 — A share hands out no page or record a moderator decided against, and one open beyond the
 *     organism none of a closed account (consumer accounts phase 5).
 *   2026-12-23 — The member read gives an AI reader each record's risk marks, and a held record with no
 *     value, as the workspace read does (security review portion 41).
 *   v1.7.0 — 2026-12-23 — The public collectors take the record keys to read (`keys`), so a lookup of one
 *     page's provenance does not read every published page of its workspace (security review portion 38).
 *   v1.6.1 — 2026-12-13 — The page asked for by id is served only when its key is a page of the space
 *     it is asked from, as the listing reads it: an id with a dot reached a page of an unshared space
 *     whose namespace is nested under the shared one (F-be8672829d).
 *   v1.6.0 — 2026-11-26 — A space is read by its published rows only (publishedRows, the keys ending
 *     in `.latest`). The whole space was listed, drafts and version rows with their values, and cut
 *     at 5 000 rows before the published ones were picked, so a space with a long history stopped
 *     handing out its later pages.
 *   2026-11-01 — A page's or a record's id is read from the end of its key (spaceRowAt), so one whose
 *     id holds a dot is in the public share and the member read under its whole id; it was skipped
 *     (secaudit2026oct31w2 round 10b, dotted record ids).
 *   v1.5.0 — 2026-10-16 — Moved from routes/organisms/shared-public.ts unchanged, so the share's
 *     decision can be asked from a service and an MCP tool too (services/share-provenance.ts, the
 *     compliance counts); a service may not import a route.
 *   v1.4.0 — 2026-10-16 — docsToMarkdown takes each document's provenance note, written under its
 *     heading: the whole-workspace Markdown carried none.
 *   v1.3.0 — 2026-10-16 — A share's end dates count (isDocPublicAt). An HTML page is handed out with
 *     `kind`, `namespace` and `html`, from which the route makes its frame address. One page asked
 *     for by id is read by its key instead of listing its whole space.
 *   v1.2.0 — 2026-10-08 — Every collected doc and record keeps its row's aiProvenanceId, which the
 *     share routes serve as the item's `ai_provenance` block; it was dropped here (aiprov E1).
 *   v1.1.0 — 2026-09-29 — TARGET-082 review: the public collectors return a SharePending, whose
 *     `release(reader)` runs the classification reader only after the route's share gate, so a
 *     refused visitor writes no audit row. What leave() keeps back is logged by key.
 *   v1.0.0 — 2026-09-29 — Moved from routes/organisms/shared.ts, with the classification reader.
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, MemoryRecord } from '../../../storage/interface.js';
import { readWorkspaceMetaRecord } from '../../place/meta-read.js';
import { memoryTarget } from '../../classification/labels.js';
import type { ContentReader } from '../../classification/reader.js';
import { recordsForReader, riskReaderOfContent } from '../../content/risk-read.js';
import { leftOutOf } from '../../classification-answer/exits.js';
import { logger } from '../../../utils/logger.js';
import { isDocPublicAt } from '../share.js';
import { findWorkspaceRecord } from '../../place/find-record.js';
import { isHtmlPageValue } from '../../page/html-page.js';
import { ownerWithheld } from '../../../storage/withheld.js';
import { decidedRecordOwner } from '../../classification/decided.js';
import { spacePrefixesOf, spaceRowAt } from '../../place/record-key.js';
import type { ResolvedShare, PublicDoc, PublicRecord } from '../../../routes/organisms/share-types.js';

/** What a public read found, held until the share's access gate has admitted the caller. */
export interface SharePending<O> {
  /** How many items the share opens, before classification: the 404 no-disclosure check. */
  count: number;
  /** The items this reader may see and that may leave the organism. Call after the gate. */
  release(reader: ContentReader): Promise<O[]>;
}

/** The most published rows of one space a share or a member read hands out. */
const PUBLISHED_ROWS = 5000;
/** The most rows of all the spaces of one read together. */
const SHARE_ROWS_MAX = 10 * PUBLISHED_ROWS;
/** Up to this many spaces are listed one by one; more are read as one listing of the workspace. */
const SPACES_READ_EACH = 50;

/** One declared space a read asks for. */
interface Space { name: string; namespace: string }

/** The spaces of `mode` that the manifest declares, in its order; only the ones named `named`, when given. */
const spacesOf = (objectTypes: ReadonlyArray<Record<string, unknown>>, mode: 'document' | 'records', named?: string): Space[] =>
  objectTypes.flatMap(ot => (typeof ot.name === 'string' && ot.name && typeof ot.namespace === 'string' && ot.namespace
    && ot.mode === mode && (named === undefined || ot.name === named) ? [{ name: ot.name, namespace: ot.namespace }] : []));

/** The longest of `declared` that `rel`, a key after the workspace root, lies under; null when none does. */
function longestNamespace(rel: string, declared: ReadonlySet<string>): string | null {
  for (let at = rel.lastIndexOf('.'); at > 0; at = rel.lastIndexOf('.', at - 1)) if (declared.has(rel.slice(0, at))) return rel.slice(0, at);
  return null;
}

export function createPublicCollectors(storage: Storage, config: AimeatConfig) {
  // The page's own setting, then its space's, then the workspace's, each with its end date
  // (services/workspace/share.ts, the rule the page frame asks too).
  const isDocPublic = (share: ResolvedShare, typeName: string, docId: string): boolean => isDocPublicAt(share, typeName, docId);

  /** One published page as a share hands it out; an HTML page carries what its frame address is made from. */
  const toPublicDoc = (name: string, namespace: string, docId: string, r: MemoryRecord): PublicDoc => {
    const v = r.value as Record<string, unknown> | null;
    return {
      type: name, id: docId,
      title: (v && typeof v.title === 'string') ? v.title : docId,
      markdown: (v && typeof v.markdown === 'string') ? v.markdown : '',
      aiProvenanceId: r.aiProvenanceId ?? null,
      ...(isHtmlPageValue(v) ? { kind: 'html' as const, namespace, html: v.html } : {}),
    };
  };

  /**
   * The published rows of the spaces in `wanted`: the keys that end in `.latest`, at most PUBLISHED_ROWS
   * of a space. The space was listed whole, with every draft and every version row and their values, and
   * the published rows were picked out of the first 5 000 in key order. A page's version rows sort
   * before the next page's published row, so a space with enough history stopped handing out its
   * later pages, and a share of a workspace read many times what it served (measured 2026-11-26:
   * 17.7 MB read for 5.3 MB of published rows in the open shares of one node).
   *
   * EACH NAMESPACE IS READ ONCE, however many object types name it, and past SPACES_READ_EACH of them the
   * workspace is listed once. A member writes the manifest, and an open share is read by anyone, so the
   * manifest does not decide how many listings one read makes (security review, item M-1). A row is in
   * the longest declared namespace that holds it, as spaceRowAt reads it. Every entry handed out counts
   * against SHARE_ROWS_MAX, and a read that stops there says so in the log.
   */
  const publishedOf = async (
    root: string, objectTypes: ReadonlyArray<Record<string, unknown>>, wanted: ReadonlyArray<Space>, keys?: readonly string[],
  ): Promise<Array<{ space: Space; id: string; rec: MemoryRecord }>> => {
    const declared = new Set(objectTypes.flatMap(ot => (typeof ot?.namespace === 'string' && ot.namespace ? [ot.namespace] : [])));
    const rows = new Map<string, Array<{ id: string; rec: MemoryRecord }>>(wanted.map(s => [s.namespace, []]));
    const sort = (found: readonly MemoryRecord[], only?: string): void => {
      for (const rec of found) {
        const namespace = longestNamespace(rec.key.slice(root.length + 1), declared);
        if (namespace === null || (only !== undefined && namespace !== only)) continue;
        // The id is read from the end of the key, so a page whose id holds a dot is served under its
        // whole id (secaudit2026oct31w2 round 10b).
        const row = spaceRowAt(rec.key, `${root}.${namespace}.`, []);
        if (row?.copy === 'latest') rows.get(namespace)?.push({ id: row.id, rec });
      }
    };
    if (keys) {
      // Named keys only: a question about one page does not read the space it is in.
      for (const key of new Set(keys)) {
        if (!key.startsWith(`${root}.`) || !key.endsWith('.latest')) continue;
        const namespace = longestNamespace(key.slice(root.length + 1), declared);
        if (namespace !== null && rows.has(namespace)) sort((await storage.listAllMemory({ prefix: key, limit: 20 })).items.filter(r => r.key === key));
      }
    } else if (rows.size > SPACES_READ_EACH) {
      sort(await storage.listAllMemoryByKeyShape(`${root}.`, '.latest', { limit: SHARE_ROWS_MAX }));
    } else {
      for (const namespace of rows.keys()) {
        sort(await storage.listAllMemoryByKeyShape(`${root}.${namespace}.`, '.latest', { limit: PUBLISHED_ROWS }), namespace);
      }
    }
    const out: Array<{ space: Space; id: string; rec: MemoryRecord }> = [];
    for (const space of wanted) {
      for (const row of rows.get(space.namespace)!) {
        if (out.length >= SHARE_ROWS_MAX) {
          logger.warn('workspace share: the read stopped at the most rows one read hands out', { root, rows: out.length });
          return out;
        }
        out.push({ space, ...row });
      }
    }
    return out;
  };

  /** Read a workspace's manifest value, the copy that counts whoever holds it (public path — no auth). */
  const readWsManifestValue = async (id: string, ws: string): Promise<Record<string, unknown> | null> =>
    ((await readWorkspaceMetaRecord(storage, id, ws, 'meta.manifest', config.nodeId))?.value as Record<string, unknown> | undefined) ?? null;

  /** A share hands content out of the organism: what the reader may see, then what may leave
   *  (the classification component's show and leave, TARGET-082). What stays behind is logged by
   *  key for the organism's operators; the share's visitor is an outsider and is told nothing of it. */
  const shareOut = async <T extends { rec: MemoryRecord }>(reader: ContentReader, found: T[], id: string, ws: string): Promise<T[]> => {
    const shown = await reader.show(found, f => memoryTarget(f.rec.ownerGaii, f.rec.key));
    const { kept, left } = await reader.leave(shown, f => memoryTarget(f.rec.ownerGaii, f.rec.key), { kind: 'share', organismId: id, ws });
    if (left.length) {
      logger.info('share link: classified content stayed in the organism', {
        organism: id, ws, count: left.length, left: leftOutOf(left, f => f.rec.key).slice(0, 20),
      });
    }
    return kept;
  };

  /** Hold what a public read found until the caller has passed the share's access gate: the
   *  classification reader runs in `release`, so a visitor the gate refuses writes no audit row into
   *  the organism's log (TARGET-082 review). `count` is what the 404 no-disclosure check reads. */
  const pending = <T extends { rec: MemoryRecord }, O>(all: T[], id: string, ws: string, share: ResolvedShare, pick: (f: T) => O): SharePending<O> => {
    // A closed account's pages stay in a share the organism's own members read; a decided one leaves both.
    const found = all.filter(f => !(share.access !== 'organism' && ownerWithheld(f.rec.ownerGaii))
      && decidedRecordOwner(memoryTarget(f.rec.ownerGaii, f.rec.key)) === null);
    return {
      count: found.length,
      release: async (reader) => (await shareOut(reader, found, id, ws)).map(pick),
    };
  };

  /** Collect the PUBLISHED (.latest) document-space pages that the share meta marks public. An optional
   *  filter narrows to one space, or to one {type,id}; `keys` reads those record keys instead of
   *  listing the spaces. Drafts/versions are never included. */
  const collectPublicDocs = async (
    id: string, ws: string, share: ResolvedShare, filter?: { type: string; id?: string }, keys?: readonly string[],
  ): Promise<SharePending<PublicDoc>> => {
    const manifest = await readWsManifestValue(id, ws);
    if (!manifest) return pending([], id, ws, share, (f: { doc: PublicDoc; rec: MemoryRecord }) => f.doc);
    const objectTypes = (manifest.objectTypes as Array<Record<string, unknown>> | undefined) ?? [];
    const root = `organism.${id}.w.${ws}`;
    const found: Array<{ doc: PublicDoc; rec: MemoryRecord }> = [];
    const wanted = spacesOf(objectTypes, 'document', filter?.type);
    // One page: its published key, read directly. A space of a thousand pages, each with its
    // version history, was listed in full to find it, and the image and frame reads of a shared
    // page ask for exactly one.
    const page = filter?.id;
    if (page !== undefined) {
      const prefixes = spacePrefixesOf(root, objectTypes);
      const asked = new Map(wanted.map(s => [s.namespace, s]));
      for (const { name, namespace } of [...asked.values()].slice(0, SPACES_READ_EACH)) {
        if (!isDocPublic(share, name, page)) continue;
        // The key built from the id is a page of THIS space only when the listing would read it as
        // one (spaceRowAt): an id such as `old.p1` under `notes` names the page p1 of a space declared
        // at `notes.old`, which this share never opened (F-be8672829d).
        const pageKey = `${root}.${namespace}.${page}.latest`;
        const row = spaceRowAt(pageKey, `${root}.${namespace}.`, prefixes);
        if (row?.copy !== 'latest' || row.id !== page) continue;
        const r = await findWorkspaceRecord(storage, pageKey);
        if (r) found.push({ rec: r, doc: toPublicDoc(name, namespace, page, r) });
      }
      return pending(found, id, ws, share, f => f.doc);
    }
    for (const { space, id: docId, rec } of await publishedOf(root, objectTypes, wanted, keys)) {
      if (isDocPublic(share, space.name, docId)) found.push({ rec, doc: toPublicDoc(space.name, space.namespace, docId, rec) });
    }
    return pending(found, id, ws, share, f => f.doc);
  };

  /** EVERY published (.latest) record of the workspace's record spaces, with the record it came from —
   *  NO share gating. The member read below gates on canReadWs in its route; the public read filters
   *  through the share meta (docs[type/id] > spaces[type] > public), so a workspace opts a records
   *  space into anonymous read the same way it opts a document space in. */
  const collectWsRecordsWithSource = async (
    id: string, ws: string, filter?: { space?: string }, keys?: readonly string[],
  ): Promise<Array<{ out: PublicRecord; rec: MemoryRecord }>> => {
    const manifest = await readWsManifestValue(id, ws);
    if (!manifest) return [];
    const objectTypes = (manifest.objectTypes as Array<Record<string, unknown>> | undefined) ?? [];
    const rows = await publishedOf(`organism.${id}.w.${ws}`, objectTypes, spacesOf(objectTypes, 'records', filter?.space || undefined), keys);
    return rows.map(({ space, id: recordId, rec }) => ({
      rec, out: { type: space.name, id: recordId, value: rec.value ?? null, aiProvenanceId: rec.aiProvenanceId ?? null },
    }));
  };

  /**
   * The member read: every published record this reader may see (the caller gates on canReadWs). An AI
   * reader gets the marks of a record as `content_risk`, and no value of one that is held from it.
   */
  const collectWsRecords = async (
    id: string, ws: string, reader: ContentReader, filter?: { space?: string },
  ): Promise<PublicRecord[]> => {
    const shown = await reader.show(await collectWsRecordsWithSource(id, ws, filter), f => memoryTarget(f.rec.ownerGaii, f.rec.key));
    const { records } = await recordsForReader({ storage, config }, riskReaderOfContent(reader), shown.map(f => f.rec));
    return shown.map((f, i) => {
      const { risk } = records[i]!;
      return risk ? { ...f.out, ...(risk.held ? { value: null } : {}), content_risk: risk } : f.out;
    });
  };

  /** The public read: what the share opens; `release` then passes what the reader may see and what may leave. */
  const collectPublicRecords = async (
    id: string, ws: string, share: ResolvedShare, filter?: { space?: string }, keys?: readonly string[],
  ): Promise<SharePending<PublicRecord>> =>
    pending((await collectWsRecordsWithSource(id, ws, filter, keys)).filter(f => isDocPublic(share, f.out.type, f.out.id)), id, ws, share, f => f.out);

  /**
   * Render a list of public docs as a single markdown document (for ?format=md). `noteOf` gives a
   * document's provenance note (services/ai/provenance-marks.ts provenanceMarkdownNote), written
   * under its heading so an AI handed the text is told how each page was made.
   */
  const docsToMarkdown = (wsName: string | undefined, docs: PublicDoc[], noteOf?: (d: PublicDoc) => string): string => {
    const parts: string[] = [];
    if (wsName) parts.push(`# ${wsName}\n`);
    for (const d of docs) {
      parts.push(`## ${d.title}\n`);
      const note = noteOf?.(d);
      if (note) parts.push(`${note}\n`);
      parts.push(d.markdown.trim());
      parts.push('\n---\n');
    }
    return parts.join('\n');
  };

  return { isDocPublic, readWsManifestValue, collectPublicDocs, collectWsRecords, collectPublicRecords, docsToMarkdown };
}
