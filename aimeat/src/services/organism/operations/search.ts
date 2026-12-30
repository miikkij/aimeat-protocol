/**
 * @file src/services/organism/operations/search.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Content search across an organism's workspaces. Backed by the INDEXED full-text
 *   primitive (storage.searchText — SQLite FTS5 / Mongo text), key-prefix-scoped to
 *   `organism.{id}.` (or one workspace), so it stays fast as workspaces grow instead of scanning
 *   every key. Candidates are then access-gated per workspace (the same manifest read gate as the
 *   workspace read), resolved to their {workspace, space, instance} via the manifest's declared
 *   namespaces, de-duplicated (latest over bare), ranked by relevance, and returned with a snippet.
 *   Shared by the REST route (GET /v1/organisms/:id/search) and the MCP tool (aimeat_organism_search).
 * @structure searchOrganismContent(storage, config, organism, callerGaii, q, onlyWs?) -> { results, truncated, warning }
 * @version-history
 *   v1.0.0 -- 2026-06-09 -- Initial: extracted from the search route so the MCP tool can reuse it.
 *   v1.1.0 -- 2026-06-22 -- Indexed FTS backing (searchText + keyPrefix) instead of an O(n) per-workspace
 *     scan; hits now carry `namespace` (for deep-linking to the record) and `score` (relevance order).
 *   v1.2.0 -- 2026-06-26 -- Organism archive: optional `archived` filter (exclude default / only / include)
 *     threaded to searchText, backing archive search (the live FTS index excludes archived rows).
 *   v1.3.0 -- 2026-09-24 -- Each workspace's read gate and spaces come from the copy of its manifest
 *     that counts (services/workspace-meta.ts), not the first copy the store returned.
 *   v1.4.0 -- 2026-09-29 -- The caller passes a classification reader, which the candidates pass, and
 *     each workspace's read is decided by decideWorkspaceRead, the one decision (TARGET-082).
 *   2026-10-31 -- A flagged document is left out on an actioned flag or on the organism's auto-hide
 *     threshold (withoutFlagHiddenMemory), not on one unreviewed flag (`maxFlags: 0`), and a dismissed
 *     flag stops counting (secaudit2026oct31w2 round 10, W2-9).
 *   2026-11-01 -- A hit's record id is read from the end of its key (recordRowAt), so a hit in a record
 *     whose id holds a dot names its whole id (secaudit2026oct31w2 round 10b, dotted record ids).
 *   2026-11-08 -- An access request or a skill file under the workspace root is no hit, whatever space a
 *     manifest declares over it (secaudit2026nov08 round 14).
 *   2026-12-11 -- Workspace names come from the registry copy that counts (workspaceRegistrations), not
 *     the first copy the store returned (F-52703ee65b).
 *   2026-12-23 -- A hit carries content_risk to an AI reader, and a hit held from that reader gives its id
 *     and no title or snippet, as GET /v1/memory/search answers (security review portion 41, C2).
 *   2026-12-24 -- A hit held from the reader is given only when the query is in its id: the match alone tells
 *     what the held words are, as the librarian and discovery decide (content/risk-titles.ts keyHasQuery).
 *   2026-12-30 -- A title is a text or a number (place/record-title.ts) and a space is read by its types, so one
 *     record of another form no longer ends the search (security review portion 98, V1-8).
 */
import type { ArchiveFilter, Storage, MemoryRecord, OrganismRecord } from '../../../storage/interface.js';
import { withoutFlagHiddenMemory } from '../../moderation/flags.js';
import type { AimeatConfig } from '../../../config.js';
import { localAccountOf } from '../../../utils/gaii.js';
import { workspaceMetaReader } from '../../place/meta-read.js';
import { workspaceRegistrations } from '../../place/meta-read.js';
import { manifestSpaces } from '../../place/manifest-copies.js';
import { recordTitle } from '../../place/record-title.js';
import { decideWorkspaceRead } from '../../place/access.js';
import { memoryTarget } from '../../classification/labels.js';
import type { ContentReader } from '../../classification/reader.js';
import { recordRowAt, isNodeReservedPart } from '../../place/record-key.js';
import { recordsForReader, riskReaderOfContent } from '../../content/risk-read.js';
import { heldRecords, keyHasQuery } from '../../content/risk-titles.js';
import type { ContentRisk } from '../../content-risk/risk-types.js';

export interface OrganismSearchHit {
  ws: string;
  wsName?: string;
  space: string;
  namespace: string;
  id: string;
  title: string;
  snippet: string;
  score: number;
  /** The risk marks of the document, for an AI reader. Held: the title is the id and the snippet is empty. */
  content_risk?: ContentRisk;
}

const MAX_RESULTS = 100;
const CANDIDATES = 400;   // FTS candidates to gate/resolve before capping at MAX_RESULTS

/** Parse `organism.{id}.w.{ws}.{rest}` → { ws, rest } (rest is the namespace.instance[.role] tail). */
function parseWsKey(key: string, orgId: string): { ws: string; rest: string } | null {
  const root = `organism.${orgId}.w.`;
  if (!key.startsWith(root)) return null;
  const after = key.slice(root.length);
  const dot = after.indexOf('.');
  if (dot < 0) return null;
  return { ws: after.slice(0, dot), rest: after.slice(dot + 1) };
}

export async function searchOrganismContent(
  storage: Storage,
  config: AimeatConfig,
  organism: OrganismRecord,
  callerGaii: string,
  q: string,
  onlyWs: string | undefined,
  opts: { archived?: ArchiveFilter; reader: ContentReader },
): Promise<{ results: OrganismSearchHit[]; truncated: boolean; warning: string | null }> {
  const id = organism.id;
  const needle = q.toLowerCase();

  // Workspace names from the registry copy that counts (workspaceRegistrations): the first copy in
  // store order could be a demoted admin's, whose old name then stood in the hits (F-52703ee65b).
  const wsName = new Map<string, string>();
  for (const [wsId, { entry }] of await workspaceRegistrations(storage, id, { nodeId: config.nodeId })) {
    if (entry.name) wsName.set(wsId, entry.name);
  }

  // Indexed full-text candidates, scoped to the organism (or one workspace).
  const keyPrefix = onlyWs ? `organism.${id}.w.${onlyWs}.` : `organism.${id}.w.`;
  // The classification reader (TARGET-082): a hit this reader may not see is not a candidate. A flag
  // hides a document on review or on the threshold, not on its own (moderation/flags.ts, W2-9).
  const found = await storage.searchText(q, { keyPrefix, limit: CANDIDATES, archived: opts.archived });
  const shownByFlags = new Set(await withoutFlagHiddenMemory({ storage, config }, found.map(h => h.record)));
  const hits = await opts.reader.show(
    found.filter(h => shownByFlags.has(h.record)),
    h => memoryTarget(h.record.ownerGaii, h.record.key));

  // Per-workspace manifest + read-permission cache (resolved once per workspace). The manifest is the
  // copy that counts (services/workspace/meta.ts), not the first one the store returns, and the read
  // is decided where every workspace read is decided (decideWorkspaceRead).
  const wsMeta = new Map<string, { canRead: boolean; types: Array<{ name: string; ns: string }> } | null>();
  const metaReader = workspaceMetaReader(storage, id, config.nodeId);
  const resolveWs = async (ws: string) => {
    if (wsMeta.has(ws)) return wsMeta.get(ws);
    const manRec = await metaReader.read(ws, 'meta.manifest');
    if (!manRec) { wsMeta.set(ws, null); return null; }
    const { canRead } = await decideWorkspaceRead(storage, config, organism, callerGaii,
      localAccountOf(callerGaii) ?? undefined, callerGaii, ws, { manRec });
    const types = manifestSpaces(manRec.value)
      .flatMap(({ name, namespace }) => (typeof name === 'string' && name && typeof namespace === 'string' && namespace ? [{ name, ns: namespace }] : []))
      .sort((a, b) => b.ns.length - a.ns.length);
    const meta = { canRead, types };
    wsMeta.set(ws, meta);
    return meta;
  };

  const snippetOf = (text: string): string => {
    const i = text.toLowerCase().indexOf(needle);
    if (i < 0) {
      // Multi-token query: fall back to the first individual token's position, else the head.
      const tok = needle.split(/\s+/).find(t => t && text.toLowerCase().includes(t));
      const j = tok ? text.toLowerCase().indexOf(tok) : -1;
      if (j < 0) return text.slice(0, 160).trim() + (text.length > 160 ? '…' : '');
      const s = Math.max(0, j - 60), e = j + (tok as string).length + 100;
      return (s > 0 ? '…' : '') + text.slice(s, e).trim() + (e < text.length ? '…' : '');
    }
    const start = Math.max(0, i - 60), end = i + needle.length + 100;
    return (start > 0 ? '…' : '') + text.slice(start, end).trim() + (end < text.length ? '…' : '');
  };

  // Collapse to one hit per (space, instance): prefer the published .latest over a bare write; skip
  // drafts + version history + meta. Keep the best score seen for the instance.
  const copies: Array<{ ws: string; space: string; namespace: string; id: string; rec: MemoryRecord; role: string; score: number }> = [];
  for (const hit of hits) {
    const parsed = parseWsKey(hit.record.key, id);
    if (!parsed) continue;
    // The node's own records under the workspace (access requests, skills) are no space's hits either.
    if (parsed.rest.startsWith('meta.') || isNodeReservedPart(parsed.rest)) continue;
    const meta = await resolveWs(parsed.ws);
    if (!meta || !meta.canRead) continue;
    const ot = meta.types.find(t => parsed.rest.startsWith(t.ns + '.'));
    if (!ot) continue;
    // The id is read from the end of the key (recordRowAt), so a hit in a record whose id holds a dot
    // names its whole id; split on the first dot it named a record that does not exist
    // (secaudit2026oct31w2 round 10b).
    const row = recordRowAt(parsed.rest.slice(ot.ns.length + 1));
    if (!row || row.copy === 'draft' || row.copy === 'version') continue;
    const instanceId = row.id;
    const role = row.copy === 'latest' ? 'latest' : '';
    copies.push({ ws: parsed.ws, space: ot.name, namespace: ot.ns, id: instanceId, rec: hit.record, role, score: hit.score });
  }

  // The hold is asked of every copy before one stands for the document: two members can each have a copy
  // at one key, and a held one must not hide one that is not. And before the page is cut, so `truncated`
  // counts no hit that is left out.
  const held = await heldRecords({ storage, config }, riskReaderOfContent(opts.reader), copies.map(h => h.rec));
  const byInstance = new Map<string, typeof copies[number]>();
  for (const h of copies) {
    if (held.has(h.rec) && !keyHasQuery(q, h.id)) continue;
    const k = `${h.ws}/${h.space}/${h.id}`;
    const prev = byInstance.get(k);
    // Prefer latest over bare, then a copy that is not held; otherwise keep the higher-scoring hit.
    const rank = (x: typeof h): number => (x.role === 'latest' ? 2 : 0) + (held.has(x.rec) ? 0 : 1);
    if (!prev || rank(h) > rank(prev) || (rank(h) === rank(prev) && h.score > prev.score)) byInstance.set(k, h);
  }
  const shown = [...byInstance.values()];
  const top = shown.sort((a, b) => b.score - a.score).slice(0, MAX_RESULTS);
  const asked = await recordsForReader({ storage, config }, riskReaderOfContent(opts.reader), top.map(h => h.rec));
  const results = top.map((h, i): OrganismSearchHit => {
    const place = { ws: h.ws, wsName: wsName.get(h.ws), space: h.space, namespace: h.namespace, id: h.id };
    const risk = asked.records[i]!.risk;
    const marks = risk ? { content_risk: risk } : {};
    if (risk?.held) return { ...place, title: h.id, snippet: '', score: h.score, ...marks };
    const v = h.rec.value as Record<string, unknown> | string | undefined;
    const obj = (v && typeof v === 'object') ? v as Record<string, unknown> : { value: v };
    const title = recordTitle(obj, h.id);
    const snippet = snippetOf(typeof obj.markdown === 'string' ? obj.markdown : JSON.stringify(obj));
    return { ...place, title, snippet, score: h.score, ...marks };
  });

  return { results, truncated: shown.length > MAX_RESULTS, warning: asked.warning };
}
