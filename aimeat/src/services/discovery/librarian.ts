/**
 * @file librarian.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Tier-1 "librarian" retrieval: a single ranked full-text search fanned across ALL of
 *   a viewer's own memory (their GHII + every agent + every ecosystem app), so one query reaches
 *   every organism they have contributed to plus their personal notebook content. Built on the
 *   generic `storage.searchText()` primitive (SQLite FTS5; MongoDB is a per-token substring scan over
 *   a precomputed `searchBlob`, NOT a `$text` index); this service adds the fan-across identity set,
 *   key→organism/workspace annotation, title extraction and snippeting. Auth is implicit: only the
 *   viewer's OWN data is searched, so there is no cross-member read to gate. (Cross-member organism
 *   content readable via consent is a deliberate follow-up — see the design doc §5.)
 * @structure
 *   - librarianSearch() — resolve identity set → searchText → annotate → LibrarianHit[]
 *   - annotate()/titleOf()/snippetOf() — presentation helpers
 * @usage
 *   const { hits } = await librarianSearch(storage, config, { ownerName, fanOutOwner, viewerGaii, query });
 * @version-history
 *   2026-12-28 — The public scope gives nothing of a skill, a package or an organism a moderator decided
 *     against (security review portion 85, C-1, C-6).
 *   2026-12-26 — The public scope reads every level the node serves as public, so a node that shows its content
 *     to signed-in accounts only finds what was published there at 'members' (security review U5, decision 8).
 *   2026-12-27 — The public scope has no hit from a closed account the node withholds (consumer accounts phase 5).
 *   2026-12-26 — The public scope leaves out what the node keeps in public about an agent it hides.
 *   2026-12-26 — The public scope has no hit from the records of an app that is closed to the searcher
 *     (services/app-rights/tools-manifest-reach.ts); `session` says who searches.
 *   2026-12-26 — A document's first heading is read by utils/markdown-heading.ts, in time in proportion
 *     to the line; the answers are the same (security review portion 63, F-8e0cbc9f81).
 *   2026-12-24 — The hits given to an operator service's agent are one line on the person's feed
 *     (services/operator-services/read-log.ts; security review, item 49.5).
 *   2026-12-23 — A record held from the reader for its content risk marks is no hit, unless the query is in
 *     its key: then it is named by its key, `held`, with no snippet. `riskReader` for a caller whose
 *     hits go to a model (security review portion 41).
 *   2026-12-22 — A notice that quotes a direct message is a hit only for a reader who may read the owner's
 *     messages (presentHits; security review portion 32, F-70a23f8c4b).
 *   v1.0.0 — 2026-06-19 — Initial: fan-across-organisms full-text librarian over searchText().
 *   v1.1.0 — 2026-07-05 — `isOwnerSession` → `fanOutOwner`: the fan-across set is now chosen by the
 *     route from (owner session OR memory:read grant), so app/agent grants with memory:read reach the
 *     owner's full read surface. Corrected the stale "MongoDB $text" note (it is a substring scan).
 *   v1.2.0 — 2026-09-16 — A credential record is titled and snippeted from its redacted value.
 *   v1.3.0 — 2026-09-26 — No hit is a Design Book part: a part is found and read through the Design
 *     Book, the one door that reads it (utils/own-door-keys.ts).
 *   v1.4.0 — 2026-09-29 — The caller passes a classification reader, and every hit is presented
 *     through presentMemories (TARGET-082): what the reader may not see is not a hit.
 *   v1.5.0 — 2026-09-30 — The public scope leaves out an organism's public record whose label keeps it
 *     inside the organism, for a viewer who is not a member (TARGET-082 review, item 1).
 *   v1.6.0 — 2026-10-16 — A hit with no title field is named by its record's id or first short text
 *     field, and the key's draft / latest / version ending is never the name (it showed "draft" and
 *     bare UUIDs in the Search everything dialog). titleOf is exported for its test. The snippet is a
 *     window of about 420 characters (was 200), so a record's note survives a long address before it.
 *   v1.7.0 — 2026-10-20 — An own-scope search passes its hits through ownerScopeView: a caller that
 *     does not read as the owner (`readsAll`) gets its own records plus the owner-, members- and
 *     public-visibility ones, never a private record of the owner or of a sibling agent. The count
 *     left out is returned so the route can say which permission would show them (secaudit 2026-10).
 *   v1.8.0 — 2026-10-20 — An own-scope search with an `organismCaller` passes its hits through the
 *     organism read rule (organismReadableRecords), before ownerScopeView: an agent that a 'listed'
 *     organism does not admit, or that holds no consent where GET /v1/memory/:key asks for one, got
 *     that organism's records as snippets here while the key route answered 403 (secaudit 2026-10,
 *     the v57 shape). The records it drops are not counted in `omitted`, because memory:read-as-owner
 *     would not show them.
 *   2026-10-31 — A flagged record is left out on an actioned flag or on the auto-hide threshold
 *     (withoutFlagHiddenMemory), not on one unreviewed flag (`maxFlags: 0`), and a dismissed flag
 *     stops counting (secaudit2026oct31w2 round 10, W2-9).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { presentHits } from '../classification/present-memory.js';
import type { ContentReader } from '../classification/reader.js';
import { ownDoorRefusal } from '../../utils/own-door-keys.js';
import { withoutHiddenAgents } from '../known/agent-records.js';
import { withoutWithheldRecords } from '../known/withheld.js';
import { firstHeading } from '../../utils/markdown-heading.js';
import { organismKeysCarried } from '../classification/group-shares-classification.js';
import { ownerScopeView } from '../owner-scope/scope-read.js';
import { noteServiceRead } from '../operator-services/read-log.js';
import { organismReadableRecords, type OrganismListCaller } from '../place/namespace-access.js';
import { withoutFlagHiddenMemory } from '../moderation/flags.js';
import { riskReaderOfContent, type RiskReader } from '../content/risk-read.js';
import { heldRecords, keyHasQuery } from '../content/risk-titles.js';
import { withoutHiddenToolManifests, type ManifestReader } from '../app-rights/tools-manifest-reach.js';
import { publicLevelsServed } from '../closed-node-level.js';

export interface LibrarianHit {
  key: string;
  ownerGaii: string;
  title: string;
  snippet: string;
  score: number;
  visibility: string;
  tags: string[];
  organismId?: string;
  workspaceId?: string;
  space?: string;
  updatedAt: string;
  /** Original producer (= ownerGaii); meaningful in the public scope where it is someone else. */
  producer: string;
  /** What the hit is, for the badge + the right "open" target. */
  kind: 'knowledge' | 'document' | 'memory';
  /** Knowledge-package id (kind==='knowledge'), parsed from the `packages/{id}/…` key. */
  packageId?: string;
  /** Knowledge content type (kind==='knowledge'), if present on the manifest. */
  contentType?: string;
  /** Held from this AI reader for its content risk marks: the title is the key's name, the snippet is empty. */
  held?: true;
}

const ORG_KEY = /^organism\.([^.]+)(?:\.w\.([^.]+)\.([^.]+))?/;
const PKG_KEY = /^packages\/([^/]+)\//;

/** Tokens used for snippet windowing (mirrors the FTS tokenizer: unicode words/numbers). */
function queryTokens(query: string): string[] {
  return (query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
}

/** A short string a person would call the record by: not an address, a timestamp or an identity. */
function nameLike(s: unknown): s is string {
  if (typeof s !== 'string') return false;
  const t = s.trim();
  return t.length > 0 && t.length <= 120 && !/^https?:\/\//i.test(t) && !/^\d{4}-\d{2}-\d{2}T/.test(t) && !/@[\w.-]+$/.test(t);
}

/**
 * Best-effort human title for a record value (schema-agnostic): a named field, the document's first
 * heading, then the record's own id or first short text field, and only then the key. The key's
 * last segment was the title before 2026-10-16, which is how a workspace draft showed as "draft" and
 * a meta record as a bare UUID in the search (Jouni: show the name).
 */
export function titleOf(value: unknown, fallbackKey: string): string {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const v = value as Record<string, unknown>;
    for (const k of ['title', 'name', 'label', 'summary', 'heading', 'subject', 'company', 'text']) {
      const s = v[k];
      if (typeof s === 'string' && s.trim()) return clip(s.trim(), 80);
    }
    if (typeof v.markdown === 'string') {
      const h = firstHeading(v.markdown);
      if (h) return clip(h, 80);
    }
    for (const k of ['id', 'slug', 'key']) if (nameLike(v[k])) return clip(String(v[k]).trim(), 80);
    const first = Object.values(v).find(nameLike);
    if (first) return clip(first.trim(), 80);
  } else if (typeof value === 'string' && value.trim()) {
    return clip(firstHeading(value) || value.trim(), 80);
  }
  // The key's own name, without the draft / latest / version ending a workspace record carries.
  const bare = fallbackKey.replace(/\.(draft|latest|version\.\d+)$/, '');
  return bare.split('.').pop() || fallbackKey;
}

function clip(s: string, max: number): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > max ? one.slice(0, max - 1) + '…' : one;
}

/** Plain searchable text of a value (string leaves joined) for snippeting. */
function flatten(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map(flatten).join(' ');
  if (typeof value === 'object') {
    const v = value as Record<string, unknown>;
    if (typeof v.markdown === 'string') return v.markdown;
    return Object.values(v).map(flatten).join(' ');
  }
  return '';
}

/** A context window around the first matching token, else the head of the text. */
function snippetOf(text: string, tokens: string[]): string {
  const lower = text.toLowerCase();
  let at = -1;
  for (const t of tokens) {
    const i = lower.indexOf(t);
    if (i >= 0 && (at < 0 || i < at)) at = i;
  }
  // A window of about 420 characters around the first found word: enough for a record's whole note,
  // which a 180-character window lost behind a long address (Jouni: the information in it is what matters).
  if (at < 0) return clip(text.slice(0, 420), 420);
  const start = Math.max(0, at - 80);
  const end = Math.min(text.length, at + 340);
  return (start > 0 ? '…' : '') + clip(text.slice(start, end), 420) + (end < text.length ? '…' : '');
}

/**
 * Run a single ranked full-text query.
 *   - scope 'own' (default): fanned across every identity the viewer owns (GHII + agents + ecosystem
 *     apps; an agent session is scoped to itself).
 *   - scope 'public': across the WHOLE node, restricted to public-visibility content — knowledge
 *     packages, public workspace documents and public memory — so you can find what others (and
 *     their agents) have published, with the producer kept on each hit.
 */
export async function librarianSearch(
  storage: Storage,
  config: AimeatConfig,
  opts: {
    ownerName: string; fanOutOwner: boolean; readsAll: boolean; viewerGaii: string; query: string; limit?: number; keyPrefix?: string; scope?: 'own' | 'public'; reader: ContentReader;
    /** The session asking, for the organism read rule on the own scope. A route passes callerOf(req). */
    organismCaller?: OrganismListCaller;
    /** The session asking, for the records of closed apps on the public scope. Left out it is nobody. */
    session?: ManifestReader;
    /** Who reads the hits, for the content risk hold, when it is not `reader` (a job that hands them to a model). */
    riskReader?: RiskReader;
  },
): Promise<{ hits: LibrarianHit[]; ownersSearched: number; omitted: number }> {
  const tokens = queryTokens(opts.query);
  if (tokens.length === 0) return { hits: [], ownersSearched: 0, omitted: 0 };
  const limit = opts.limit ?? 50;

  let raw;
  let ownersSearched: number;
  if (opts.scope === 'public') {
    // The levels this node serves as the public copy: on a node that shows its content to signed-in
    // accounts only, a public write is stored at 'members' (services/closed-node-level.ts), as discovery
    // reads it (discovery/internal/sources/memory-source.ts).
    raw = (await Promise.all(publicLevelsServed(config).map(visibility =>
      storage.searchText(opts.query, { visibility, keyPrefix: opts.keyPrefix, limit, leaveOutWithheld: true }))))
      .flat().sort((a, b) => b.score - a.score).slice(0, limit);
    ownersSearched = -1;   // public: the whole node, not a counted owner set
  } else {
    let ownerGaiis: string[];
    if (opts.fanOutOwner) {
      // The caller acts for the owner (owner session, or a grant with memory:read): search the owner's
      // full read surface — their GHII + every agent + every ecosystem app they own.
      const ghii = `${opts.ownerName}@${config.nodeId}`;
      const agents = await storage.getAgentsByOwner(opts.ownerName);
      const ecoApps = await storage.getEcosystemAppsByOwner(opts.ownerName);
      ownerGaiis = [ghii, ...agents.map(a => a.gaii), ...ecoApps.map(a => a.geai)];
    } else {
      ownerGaiis = [opts.viewerGaii];
    }
    raw = await storage.searchText(opts.query, { ownerGaiis, keyPrefix: opts.keyPrefix, limit });
    ownersSearched = ownerGaiis.length;
  }
  // A flag hides a record on review or on the threshold, not on its own (moderation/flags.ts, W2-9).
  const shownByFlags = new Set(await withoutFlagHiddenMemory({ storage, config }, raw.map(h => h.record)));
  raw = raw.filter(h => shownByFlags.has(h.record));

  // ONE CAPABILITY, ONE DOOR: a Design Book part is public, and it is found and read through the
  // Design Book (its search, and GET /v1/designbook/:id), so no hit here is one.
  let candidates = raw.filter(({ record }) => !ownDoorRefusal(record.ownerGaii, record.key, config.nodeId));
  // The public scope is other accounts' public records: an organism's record among them reaches a
  // viewer outside that organism only when its label lets it leave (TARGET-082 review, item 1).
  if (opts.scope === 'public') {
    // The search leaves out closed accounts and the records decided against by themselves; this leaves out
    // the parts of a skill, a package or an organism decided against (services/known/withheld.ts).
    const standing = new Set(withoutWithheldRecords(candidates.map(h => h.record)));
    candidates = candidates.filter(h => standing.has(h.record));
    const carried = new Set((await organismKeysCarried({ storage, config }, candidates.map(h => h.record), opts.viewerGaii)).kept);
    candidates = candidates.filter(h => carried.has(h.record));
    const asker = opts.reader.identity ? { principal: opts.viewerGaii, auth: opts.reader.auth } : null;
    const known = new Set(await withoutHiddenAgents(storage, config, candidates.map(h => h.record), asker));
    candidates = candidates.filter(h => known.has(h.record));
    const open = new Set(await withoutHiddenToolManifests(storage, candidates.map(h => h.record), opts.session ?? null));
    candidates = candidates.filter(h => open.has(h.record));
  }
  // THE OWN SCOPE IS THE OWNER'S WHOLE IDENTITY SET, AND NOT EVERY CALLER READS ALL OF IT. The owner
  // in person, an app grant and an agent holding memory:read-as-owner read every record; any other
  // same-owner caller reads its own plus the owner-, members- and public-visibility ones
  // (services/owner-scope/scope-read.ts, 2026-10-15). Until 2026-10-20 the fan-out was chosen on
  // memory:read alone and nothing filtered the hits, so a default-approved agent read the owner's
  // and every sibling agent's private records as snippets (secaudit 2026-10).
  // THE ORGANISM RULE, AS GET /v1/memory/:key ASKS IT. An organism record in the own scope is read
  // only when checkOrganismNamespaceAccess admits this caller in read mode: an agent a 'listed'
  // organism does not admit, or one without the consent the key route asks for, gets no snippet
  // (secaudit 2026-10, the v57 shape). Asked before ownerScopeView so `omitted` counts only what
  // memory:read-as-owner would show. The owner in person and an app grant are exempt in the helper.
  if (opts.scope !== 'public' && opts.organismCaller) {
    const admitted = new Set(await organismReadableRecords({ storage, config }, opts.organismCaller, candidates.map(h => h.record)));
    candidates = candidates.filter(h => admitted.has(h.record));
  }
  let omitted = 0;
  if (opts.scope !== 'public' && opts.fanOutOwner) {
    const shown = new Set(ownerScopeView(candidates.map(h => h.record), opts.viewerGaii, opts.readsAll, 'caller'));
    omitted = candidates.length - shown.size;
    candidates = candidates.filter(h => shown.has(h.record));
  }
  // The one presentation of memory values (classification reader + credential mask, TARGET-082).
  const idOf = (r: { ownerGaii: string; key: string }): string => `${r.ownerGaii}\u0000${r.key}`;
  const scoreOf = new Map(candidates.map(h => [idOf(h.record), h.score]));
  // Asked on the stored values: a presented one may be masked, and the marks are of the stored words.
  const heldIds = new Set([...await heldRecords({ storage, config }, opts.riskReader ?? riskReaderOfContent(opts.reader), candidates.map(h => h.record))].map(idOf));
  const presented = (await presentHits(opts.reader, candidates.map(h => h.record)))
    .filter(r => !heldIds.has(idOf(r)) || keyHasQuery(opts.query, r.key));
  // One line on the person's feed when the searcher is an operator service's agent (security review, item 49.5).
  if (opts.scope !== 'public' && opts.fanOutOwner && opts.readsAll) noteServiceRead(opts.viewerGaii, presented);
  const hits: LibrarianHit[] = presented.map(record => ({ record, score: scoreOf.get(idOf(record)) ?? 0 })).map(({ record, score }) => {
    const m = ORG_KEY.exec(record.key);
    const pkg = PKG_KEY.exec(record.key);
    const held = heldIds.has(idOf(record));
    const v = (!held && record.value && typeof record.value === 'object') ? record.value as Record<string, unknown> : null;
    const isManifest = record.key.endsWith('/manifest') && !!pkg;
    const kind: LibrarianHit['kind'] = pkg ? 'knowledge' : m ? 'document' : 'memory';
    // A presented record: a credential's value is already its redacted form.
    const shown = held ? null : record.value;
    const text = flatten(shown);
    return {
      key: record.key,
      ownerGaii: record.ownerGaii,
      title: isManifest && typeof v?.name === 'string' ? v.name : titleOf(shown, record.key),
      snippet: snippetOf(text, tokens),
      score,
      visibility: record.visibility,
      tags: record.tags,
      organismId: m?.[1],
      workspaceId: m?.[2],
      space: m?.[3],
      updatedAt: record.updatedAt,
      producer: record.ownerGaii,
      kind,
      packageId: pkg?.[1],
      contentType: isManifest && typeof v?.content_type === 'string' ? v.content_type : undefined,
      ...(held ? { held: true as const } : {}),
    };
  });

  return { hits, ownersSearched, omitted };
}
