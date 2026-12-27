/**
 * @file memory-source.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The FTS/memory `DiscoverySource` adapter — the Phase 1 workhorse that surfaces every
 *   memory-backed domain (knowledge, documents, decisions, workflows, companies, offerings, research,
 *   material, plain memory) in one place. Query path uses the `storage.searchText()` FTS primitive;
 *   no-query path (map/browse mode) lists memory. Identity resolution implements the ratified agent
 *   scope rule (§11.3): an agent sees the FULL owner identity set, but only if it holds `memory:read`
 *   — otherwise it is restricted to its own GAII. Each row is classified + normalized into a
 *   `DiscoveryEntry` via the shared pure helpers.
 * @structure
 *   - createMemorySource(storage, config) → DiscoverySource
 *   - resolveOwnerSet() — identity set per scope + agent read-scope (§11.3)
 *   - enumerate() — searchText (q) or listing (no-q) → MemHit[]
 *   - toEntry() — classify + normalize → DiscoveryEntry
 * @usage registry.register(createMemorySource(storage, config));
 * @version-history
 *   2026-12-27 — The public scope leaves out a closed account the node withholds (consumer accounts phase 5).
 *   2026-12-26 — The public scope leaves out what the node keeps in public about an agent it hides.
 *   2026-12-26 — The rule on an app's records is asked with the reader's session.
 *   2026-12-26 — A description's links are read in one pass (utils/markdown-link.ts), in time in
 *     proportion to the record's size (security review portion 65).
 *   2026-12-26 — The public scope reads every level the node serves as public (publicLevelsServed): 'members'
 *     too on a node that shows its content to signed-in accounts only (security review portion 70, coherence C3).
 *   2026-12-23 — A record held from the caller for its content risk marks is listed by its id, `held`,
 *     with no title and no description, and a query finds it only by its key (security review portion 41).
 *   v0.12.0 — 2026-12-23 — With a query the skill manifests of the caller's scope are read beside the
 *     full-text hits and matched by purpose, before the same read filters: a skill's description
 *     competed with every note that shares a word with it. textOf gives the whole shown value. The
 *     node's log of what was published is left out: an event named the app beside the app itself. A
 *     skill is one entry: its files and version snapshots were entries named "md" and "0".
 *   2026-12-22 — A notice that quotes a direct message is an entry only for a caller who may read the
 *     owner's messages (security review portion 32, F-70a23f8c4b).
 *   2026-12-16 — The public scope leaves out the workspace links of another account's app behind an
 *     access code (services/app-rights/tools-manifest-reach.ts; decision 2026-12-17): their ids reached anyone
 *     as an entry's description.
 *   v0.11.0 — 2026-11-01 — A data package's catalogue manifest and resource entries are left to the
 *     `datasets` source, which lists the package once as type `dataset`; they arrived here as two or
 *     more `knowledge` records (plan doc-mvwxcas3dom3, D1.1).
 *   2026-10-31 — A flagged record leaves discovery on an actioned flag or on the auto-hide threshold
 *     (withoutFlagHiddenMemory), not on one unreviewed flag, and a dismissed flag stops counting; it
 *     read `maxFlags: 0` (secaudit2026oct31w2 round 10, W2-9).
 *   v0.10.0 — 2026-10-20 — The own scope asks the organism read rule (organismReadableRecords with
 *     ctx.organismCaller) after ownerScopeView: an agent that a 'listed' organism does not admit got
 *     that organism's records as entries, while GET /v1/memory/:key answered it 403 (secaudit
 *     2026-10, the v57 shape).
 *   v0.9.0 — 2026-10-20 — Three refusals on the own scope (secaudit 2026-10). An app grant without
 *     memory:read gets an EMPTY owner set, because its own identity is the owner's GHII and
 *     narrowing it to "its own records" narrowed nothing; an ecosystem app searches only its own
 *     identity, because its data-area allowlist is its fence; and the hits pass ownerScopeView, so
 *     an agent that does not read as the owner no longer sees the owner's or a sibling agent's
 *     private records (services/owner-scope-read.ts, the 2026-10-15 rule).
 *   v0.8.0 — 2026-10-09 — An entry is built from the value the generic memory doors show
 *     (shownMemoryValue): the description was built from the raw record, so the whole ciphertext of
 *     the owner's AI keys reached the owner and every agent or app with memory:read (secrets audit
 *     2026-10-09, finding 1.1).
 *   v0.7.0 — 2026-09-30 — The public scope leaves out an organism's public record whose label keeps it
 *     inside the organism, for a caller who is not a member (TARGET-082 review, item 1).
 *   v0.6.0 — 2026-09-29 — Every hit passes the caller's classification reader (ctx.reader, TARGET-082).
 *   v0.5.1 — 2026-09-24 — A workspace's name is read from its creator's copy of the manifest
 *     (readWorkspaceManifest takes the node id; secaudit 2026-09, A6-9).
 *   v0.5.0 — 2026-08-31 — apps.{appId}.tools is left to the `app-tools` source. It used to arrive
 *     here as a plain `memory` record: one row for a manifest holding many tools, described by its
 *     own JSON. The other apps.* records (ui, legal, cost) have no other home and still surface here,
 *     which is why the exclusion is a pattern rather than a prefix.
 *   v0.4.0 — 2026-08-30 — Three things the Discover page needed and the API had wrong. (1) A workspace
 *     document listed once: its `.version.N` and `.history.` keys and the `meta` space are skipped in
 *     every scope, so 9 105 "documents" on aimeat.io stop being 4 500 documents twice. (2) A record
 *     whose value is a JSON string is parsed before its title and description are read, so a
 *     document is no longer called "latest" or "1" with its JSON as the description; the description
 *     is plain text with the markdown marks stripped. (3) A workspace record carries its place, the
 *     organism and workspace by name, resolved once per workspace per call.
 *   v0.3.1 — 2026-08-08 — The owner-set test honours wildcards (utils/scope-coverage.ts). It read
 *     `scopes.includes('memory:read')` exactly, so a FULL-ACCESS agent got the narrow own-content
 *     set while a narrowly-scoped one got the wide set: more access from less permission, which no
 *     caller would think to report.
 *   v0.3.0 — 2026-07-19 — AppDev KB Phase 6: the `templates` source referenced below now actually
 *     exists (sources/templates-source.ts) — until now the exclusion had no owning source or writer.
 *   v0.2.0 — 2026-06-24 — Secretary P5 (S-D): exclude template.catalog.* (owned by the `templates`
 *     source) so a published template surfaces once, as type 'template', not also as generic 'memory'.
 *   v0.1.0 — 2026-06-23 — Phase 1: memory/FTS source over searchText + listing (design doc 2026-06-23).
 */
import type { AimeatConfig } from '../../../../config.js';
import type { Storage, MemoryRecord, OrganismRecord } from '../../../../storage/interface.js';
import { canReadWorkspace } from '../../../place/access.js';
import { memoryTarget } from '../../../classification/labels.js';
import { organismKeysCarried } from '../../../classification/group-shares-classification.js';
import type { DiscoveryContext, DiscoveryEntry, DiscoverySource, RawHit } from '../../types.js';
import { classifyMemoryKey } from '../../classify.js';
import { bestTitle, bestDescription, normalizeTags, normalizeVisibility, toFullOwner } from '../../normalize.js';
import { scopeIsCovered } from '../../../../utils/scope-coverage.js';
import { replaceLinks } from '../../../../utils/markdown-link.js';
import { publicLevelsServed, servedAsPublic } from '../../../closed-node-level.js';
import { ownerScopeView, readsAsOwner } from '../../../owner-scope/scope-read.js';
import { organismReadableRecords } from '../../../place/namespace-access.js';
import { readWorkspaceManifest } from '../../../place/meta-read.js';
import { shownMemoryValue } from '../../../secret/records.js';
import { withheldFrom } from '../../../notifications/withheld.js';
import { appIdFromToolsKey } from '../../../../models/app-tool-schemas.js';
import type { DiscoveryPlace } from '../../types.js';
import { withoutFlagHiddenMemory } from '../../../moderation/flags.js';
import { isPublicActivityRecord } from '../../../activity/public-activity.js';
import { withoutHiddenAgents } from '../../../known/agent-records.js';
import { withoutHiddenToolManifests } from '../../../app-rights/tools-manifest-reach.js';
import { withoutWithheldRecords } from '../../../known/withheld.js';
import { MANIFEST_KEY_RE, WS_MANIFEST_KEY_RE, manifestKeyOfPart } from '../../../skill/refs.js';
import { manifestsAcrossOwners } from '../../../skill/records.js';
import { pickByPurpose } from '../../../text-match/purpose-match.js';
import { riskReaderOfContent } from '../../../content/risk-read.js';
import { heldRecords, keyHasQuery, nameOfHeld } from '../../../content/risk-titles.js';

export const MEMORY_SOURCE_ID = 'memory-fts';
const MAX_LIMIT = 100;
/** A query reads at least this many full-text hits: the read filters and the ranking come after it. */
const MIN_HITS = 50;

/** Memory-backed domains that have their OWN DiscoverySource own their records — exclude them here so a
 *  record is surfaced once, with its canonical type, not also as a generic 'memory' hit. (Secretary P5 / S-D:
 *  published use-case templates live at template.catalog.* and are owned by the `templates` source.) */
const OWNED_BY_OTHER_SOURCE = ['template.catalog.', 'atelier.book.'];
/** An app's tool manifest is owned by the `app-tools` source, which lists one entry per TOOL rather
 *  than one per manifest. A prefix cannot express this: `apps.` also covers the ui, legal and cost
 *  records, which have no other home and must keep surfacing here — so the key is tested with the
 *  shared grammar instead. */
const isOwnedElsewhere = (key: string, tags: readonly string[] = []) =>
  OWNED_BY_OTHER_SOURCE.some(p => key.startsWith(p)) || appIdFromToolsKey(key) !== null || isDataPackageCatalogue(key, tags);

/** A data package's catalogue manifest or one of its resource entries: the `datasets` source lists the
 *  package once, as type `dataset`, with its addresses (sources/dataset-source.ts). */
function isDataPackageCatalogue(key: string, tags: readonly string[]): boolean {
  if (!key.startsWith('packages/')) return false;
  return tags.includes('data-package') || (tags.includes('dataset') && tags.includes('knowledge-entry'));
}

/** The uniform internal row both paths (searchText / listing) produce before normalization. */
interface MemHit {
  key: string;
  ownerGaii: string;
  value: unknown;
  visibility: string;
  tags: string[];
  updatedAt: string;
  score: number;
  flagCount: number;
  contentType?: string;
  place?: DiscoveryPlace;
  aiProvenanceId?: string;
  /** Held from the caller: the entry gives no word of the value. */
  held?: true;
}

const WS_ANY = /^organism\.([^.]+)\.w\.([^.]+)\.([^.]+)/;
/** A record that is a copy of another (a version, the history), a part of a skill, or a workspace's own meta. */
function isCopyOrMeta(key: string): boolean {
  if (manifestKeyOfPart(key) !== null) return true;
  const m = WS_ANY.exec(key);
  if (!m) return false;
  return m[3] === 'meta' || key.includes('.version.') || key.includes('.history.');
}

/** A value stored as a JSON string is read as the object it is; anything else is left alone. */
function parsed(value: unknown): unknown {
  if (typeof value === 'string') {
    const s = value.trim();
    if ((s.startsWith('{') && s.endsWith('}')) || (s.startsWith('[') && s.endsWith(']'))) {
      try { return JSON.parse(s); } catch { return value; }
    }
  }
  return value;
}

/** Markdown marks out, one line, so a description reads as a sentence. Exported for its test. */
export function plain(s: string): string {
  return replaceLinks(s.replace(/```[\s\S]*?```/g, ' ').replace(/^[#>\-*\s]+/gm, '').replace(/[*_`]+/g, ''), { open: '[' }, text => text);
}

/**
 * The organism and workspace each workspace record lives in, by name. One organism read and one
 * manifest read per distinct pair per call; a record outside a workspace has no place.
 */
async function attachPlaces(storage: Storage, nodeId: string, hits: MemHit[]): Promise<void> {
  const orgNames = new Map<string, Promise<string>>();
  const wsNames = new Map<string, Promise<string>>();
  const orgName = (id: string) => {
    let p = orgNames.get(id);
    if (!p) { p = storage.getOrganism(id).then(o => o?.name || id).catch(() => id); orgNames.set(id, p); }
    return p;
  };
  const wsName = (org: string, ws: string) => {
    const k = `${org}|${ws}`;
    let p = wsNames.get(k);
    if (!p) { p = readWorkspaceManifest(storage, org, ws, nodeId).then(m => (typeof m?.name === 'string' && m.name) || ws).catch(() => ws); wsNames.set(k, p); }
    return p;
  };
  await Promise.all(hits.map(async h => {
    const m = WS_ANY.exec(h.key);
    if (!m) return;
    const [organism, workspace] = await Promise.all([orgName(m[1]), wsName(m[1], m[2])]);
    h.place = { organismId: m[1], organism, workspaceId: m[2], workspace };
  }));
}

/** What a skill manifest is matched on: its name and the whole of its description. */
function skillText(rec: MemoryRecord): { name: string; lead: string } {
  const v = (parsed(rec.value) ?? {}) as { name?: unknown; description?: unknown };
  return { name: typeof v.name === 'string' ? v.name : rec.key, lead: typeof v.description === 'string' ? v.description : '' };
}

/**
 * The full-text hits, then the best skill manifests among `skills` that are not among them. A hit on
 * a skill's file or version snapshot becomes a hit on its manifest, so a skill is listed once and by
 * its name. The caller's read filters run on the joined list, so a manifest gets no reach a hit does
 * not have.
 */
function withSkills(raw: Array<{ record: MemoryRecord; score: number }>, skills: MemoryRecord[], q: string, limit: number): Array<{ record: MemoryRecord; score: number }> {
  const idOf = (ownerGaii: string, key: string) => `${ownerGaii}|${key}`;
  const manifests = new Map(skills.map(s => [idOf(s.ownerGaii, s.key), s]));
  const out = new Map<string, { record: MemoryRecord; score: number }>();
  const add = (record: MemoryRecord, score: number) => {
    const id = idOf(record.ownerGaii, record.key);
    if (!out.has(id)) out.set(id, { record, score });
  };
  for (const { record, score } of raw) {
    const manifest = manifestKeyOfPart(record.key);
    const shown = manifest === null ? record : manifests.get(idOf(record.ownerGaii, manifest));
    if (shown) add(shown, score);
  }
  for (const p of pickByPurpose(skills, q, skillText, limit)) add(p.item, 0);
  return [...out.values()];
}

/** Plain searchable text of a value (string leaves joined) — for a fallback description. */
function flattenText(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map(flattenText).join(' ');
  if (typeof value === 'object') {
    const v = value as Record<string, unknown>;
    if (typeof v.markdown === 'string') return v.markdown;
    return Object.values(v).map(flattenText).join(' ');
  }
  return '';
}

function clip(s: string, max: number): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > max ? one.slice(0, max - 1) + '…' : one;
}

function contentTypeOf(key: string, value: unknown): string | undefined {
  if (!key.endsWith('/manifest')) return undefined;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const ct = (value as Record<string, unknown>).content_type;
    if (typeof ct === 'string') return ct;
  }
  return undefined;
}

function toMemHit(rec: {
  key: string;
  ownerGaii: string;
  value: unknown;
  visibility: string;
  tags: string[];
  updatedAt: string;
  flagCount?: number;
  aiProvenanceId?: string | null;
}, score: number): MemHit {
  return {
    key: rec.key,
    ownerGaii: rec.ownerGaii,
    value: rec.value,
    visibility: rec.visibility,
    tags: rec.tags ?? [],
    updatedAt: rec.updatedAt,
    score,
    flagCount: rec.flagCount ?? 0,
    contentType: contentTypeOf(rec.key, rec.value),
    aiProvenanceId: rec.aiProvenanceId ?? undefined,
  };
}

/**
 * The hits as this caller may read them (content/risk-titles.ts): a held one is marked, and it is no
 * hit when the caller's query is not in its key, because the match alone says what the held words are.
 */
async function markHeld(storage: Storage, config: AimeatConfig, ctx: DiscoveryContext, hits: MemHit[]): Promise<MemHit[]> {
  const held = await heldRecords({ storage, config }, riskReaderOfContent(ctx.reader), hits);
  for (const h of held) h.held = true;
  const q = ctx.filters.q?.trim();
  return q ? hits.filter(h => !h.held || keyHasQuery(q, h.key)) : hits;
}

/**
 * Does this caller read the owner's identity set as the owner does, private records of the other
 * identities included? The owner in person, an app grant, or an agent holding memory:read-as-owner
 * (services/owner-scope/scope-read.ts readsAsOwner, which this asks rather than repeating its rule).
 */
function readsAllOf(ctx: DiscoveryContext): boolean {
  if (ctx.caller.isOwnerSession) return true;
  return readsAsOwner({
    kind: ctx.caller.isApp ? 'app' : 'agent',
    has: (word: string) => scopeIsCovered(ctx.caller.scopes, word),
  });
}

/**
 * Resolve which owner identities to search for the `own` scope, honoring the agent read-scope rule.
 * Returns null for the public scope (caller wants whole-node public content, not an owner set), and
 * an EMPTY ARRAY for a caller that may read no owner record at all — which the caller must treat as
 * "no records", never as a fall-through to the public branch.
 */
async function resolveOwnerSet(
  storage: Storage,
  config: AimeatConfig,
  ctx: DiscoveryContext,
): Promise<string[] | null> {
  if (ctx.scope === 'public') return null;
  const ghii = `${ctx.caller.ownerName}@${config.nodeId}`;
  // An ecosystem app is fenced to the data areas its owner granted (services/ecosystem-record/access.ts),
  // and the owner-wide set walks around that fence: it searches its own GEAI namespace only. The
  // generic memory routes have refused it the broadening since it existed (routes/memory/crud.ts).
  if (ctx.caller.isEcosystem) return [ctx.caller.gaii];
  // Via scopeIsCovered, not includes(): the exact-string test meant a FULL-ACCESS agent ('*') got
  // the narrow own-content-only set while a narrowly-scoped one got the wide set — more access
  // from less permission, which no caller would ever think to report.
  const fullSet = ctx.caller.isOwnerSession || scopeIsCovered(ctx.caller.scopes, 'memory:read');
  if (!fullSet) {
    // AN APP GRANT'S OWN IDENTITY IS THE OWNER'S GHII, so "its own content only" was the owner's
    // entire personal memory, private records and all, for a token the same node refuses at GET
    // /v1/memory/:key, GET /v1/memory/search and the librarian (F05b-01). It reads the owner's
    // memory on memory:read or not at all: no owner identity is searched.
    if (ctx.caller.isApp) return [];
    return [ctx.caller.gaii]; // agent without memory:read → its own content only (§11.3)
  }
  const [agents, ecoApps] = await Promise.all([
    storage.getAgentsByOwner(ctx.caller.ownerName),
    storage.getEcosystemAppsByOwner(ctx.caller.ownerName),
  ]);
  return [ghii, ...agents.map(a => a.gaii), ...ecoApps.map(a => a.geai)];
}

const WS_KEY = /^organism\.([^.]+)\.w\.([^.]+)\.([^.]+)/; // organism.{id}.w.{ws}.{space}…

/**
 * Shared scope (design §6, the security-critical path): surface content in organisms the caller is an
 * ACTIVE member of, but only the workspaces they are actually allowed to read. Every candidate hit is
 * gated by `canReadWorkspace()` — the SAME gate as the REST workspace read — so nothing leaks. The
 * decision is memoized per `(organism, workspace)` so a workspace with N hits costs ONE gate check.
 */
async function enumerateShared(storage: Storage, config: AimeatConfig, ctx: DiscoveryContext): Promise<MemHit[]> {
  if (!ctx.caller.ownerName) return [];
  const q = ctx.filters.q?.trim();
  const limit = Math.min(Math.max(ctx.filters.limit ?? MIN_HITS, q ? MIN_HITS : 1), MAX_LIMIT);
  const memberships = (await storage.listMembershipsByGhii(ctx.caller.ownerName)).filter(m => m.status === 'active');
  if (memberships.length === 0) return [];

  const orgCache = new Map<string, OrganismRecord | null>();
  const gateCache = new Map<string, boolean>();
  const out: MemHit[] = [];

  for (const mem of memberships) {
    const orgId = mem.organismId;
    const prefix = `organism.${orgId}.w.`;
    let pairs: Array<{ rec: MemoryRecord; score: number }>;
    if (q) {
      const raw = await storage.searchText(q, { keyPrefix: prefix, limit });
      const skills = await manifestsAcrossOwners(storage, prefix, WS_MANIFEST_KEY_RE, { infix: '.skills.' });
      pairs = withSkills(raw, skills, q, limit).map(r => ({ rec: r.record, score: r.score }));
    } else {
      const { items } = await storage.listAllMemory({ prefix, limit });
      pairs = items.map(rec => ({ rec, score: 0 }));
    }
    // A flag hides a record on review or on the threshold, not on its own (moderation/flags.ts, W2-9).
    const shownRecs = new Set(await withoutFlagHiddenMemory({ storage, config }, pairs.map(p => p.rec)));
    pairs = pairs.filter(p => shownRecs.has(p.rec));

    for (const { rec, score } of pairs) {
      const m = WS_KEY.exec(rec.key);
      if (!m) continue;
      const ws = m[2];
      if (isCopyOrMeta(rec.key)) continue;     // one row per document and per skill; no workspace meta

      const gk = `${orgId}|${ws}`;
      let allowed = gateCache.get(gk);
      if (allowed === undefined) {
        let org = orgCache.get(orgId);
        if (org === undefined) { org = await storage.getOrganism(orgId); orgCache.set(orgId, org); }
        allowed = org
          ? await canReadWorkspace(storage, config, org, ctx.caller.sub, ctx.caller.ownerName, ctx.caller.gaii, ws)
          : false;
        gateCache.set(gk, allowed);
      }
      if (allowed) out.push(toMemHit(rec, score));
    }
  }
  await attachPlaces(storage, config.nodeId, out);
  return out;
}

export function createMemorySource(storage: Storage, config: AimeatConfig): DiscoverySource {
  return {
    id: MEMORY_SOURCE_ID,
    gating: 'visibility',

    async enumerate(ctx: DiscoveryContext): Promise<RawHit[]> {
      // Every hit passes the caller's classification reader (TARGET-082), in both branches.
      if (ctx.scope === 'shared') {
        const shared = await markHeld(storage, config, ctx, await ctx.reader.show(await enumerateShared(storage, config, ctx), h => memoryTarget(h.ownerGaii, h.key)));
        return shared.map(h => ({ sourceId: MEMORY_SOURCE_ID, record: h, score: h.score }));
      }

      const q = ctx.filters.q?.trim();
      const limit = Math.min(Math.max(ctx.filters.limit ?? MIN_HITS, q ? MIN_HITS : 1), MAX_LIMIT);
      const ownerGaiis = await resolveOwnerSet(storage, config, ctx);
      // An EMPTY owner set means this caller may read no owner record. It is not the public branch,
      // and it is not "no filter": handing [] to searchText or to a listing would answer with the
      // whole node, which is the opposite of what the empty set says.
      if (ownerGaiis && ownerGaiis.length === 0) return [];
      let hits: MemHit[];

      // The levels this node serves as the public copy: 'public', and 'members' too on a node that shows
      // its content to signed-in accounts only, where a public write is stored at 'members'
      // (services/closed-node-level.ts). The public scope asked 'public' alone, so such a node's
      // discovery found nothing published there (security review portion 70, coherence C3).
      const levels = publicLevelsServed(config);
      if (q) {
        // Query path: ranked FTS. Public scope restricts to the public levels node-wide, one search each.
        const raw = ownerGaiis
          ? await storage.searchText(q, { ownerGaiis, limit })
          : (await Promise.all(levels.map(visibility => storage.searchText(q, { visibility, limit, leaveOutWithheld: true }))))
            .flat().sort((a, b) => b.score - a.score).slice(0, limit);
        const owners = ownerGaiis ? new Set(ownerGaiis) : null;
        const skills = (await manifestsAcrossOwners(storage, 'skills.', MANIFEST_KEY_RE))
          .filter(r => (owners ? owners.has(r.ownerGaii) : servedAsPublic(config, r.visibility)));
        hits = withSkills(raw, skills, q, limit).map(({ record, score }) => toMemHit(record, score));
      } else if (ownerGaiis) {
        // No-query own scope: list each identity's memory, merge, slice.
        const lists = await Promise.all(
          ownerGaiis.map(gaii => storage.listMemory(gaii)),
        );
        hits = lists.flat().map(rec => toMemHit(rec, 0));
      } else {
        // No-query public scope: list the public levels' memory node-wide.
        const pages = await Promise.all(levels.map(visibility => storage.listAllMemory({ visibility, limit, leaveOutWithheld: true })));
        hits = pages.flatMap(p => p.items).map(rec => toMemHit(rec, 0));
      }
      // A flag hides a record on review or on the threshold, not on its own, and a dismissed flag
      // stops counting (moderation/flags.ts withoutFlagHiddenMemory, W2-9). Every scope reads it.
      hits = await withoutFlagHiddenMemory({ storage, config }, hits);

      let candidates = hits.filter(h => !isOwnedElsewhere(h.key, h.tags) && !isCopyOrMeta(h.key) && !isPublicActivityRecord(h, config.nodeId));
      // The owner's identity set holds more than this caller may read. The owner in person, an app
      // grant and an agent holding memory:read-as-owner see every record; any other same-owner
      // caller sees its own plus the owner-, members- and public-visibility ones
      // (services/owner-scope/scope-read.ts). Until 2026-10-20 nothing filtered these hits, so a
      // memory:read agent read the owner's and its siblings' private records as descriptions.
      if (ownerGaiis) candidates = ownerScopeView(candidates, ctx.caller.gaii, readsAllOf(ctx));
      // The organism rule GET /v1/memory/:key asks, on the own scope: an organism record reaches this
      // caller only when checkOrganismNamespaceAccess admits it in read mode, so an agent that a
      // 'listed' organism does not admit gets no description of its records (secaudit 2026-10, the
      // v57 shape). A context with no caller for the rule keeps organism records only for the owner
      // in person and an app grant, the two the rule exempts.
      if (ownerGaiis) {
        candidates = ctx.organismCaller
          ? await organismReadableRecords({ storage, config }, ctx.organismCaller, candidates)
          : (ctx.caller.isOwnerSession || ctx.caller.isApp ? candidates : candidates.filter(h => !h.key.startsWith('organism.')));
      }
      // The public scope is other accounts' public records: an organism's record among them reaches a
      // caller outside that organism only when its label lets it leave (TARGET-082 review, item 1).
      // A closed account's skill manifests come beside the search above, so they are left out here.
      if (!ownerGaiis) candidates = withoutWithheldRecords(candidates);
      if (!ownerGaiis) candidates = (await organismKeysCarried({ storage, config }, candidates, ctx.caller.gaii)).kept;
      // And what the node keeps in public about an agent it hides (services/known/agent-records.ts).
      if (!ownerGaiis) candidates = await withoutHiddenAgents(storage, config, candidates, ctx.reader.identity ? { principal: ctx.caller.gaii, auth: ctx.reader.auth } : null);
      // The workspace links of an app behind an access code are another account's only to its owner
      // and an operator, as GET /v1/memory/:gaii/:key answers them (services/app-rights/tools-manifest-reach.ts).
      if (!ownerGaiis) candidates = await withoutHiddenToolManifests(storage, candidates, { owner: ctx.caller.ownerName || null, auth: ctx.readerAuth });
      // A notice that quotes a message this caller may not read is not a hit (services/notifications/withheld.ts).
      candidates = candidates.filter(h => !withheldFrom(ctx.reader, { key: h.key, value: parsed(h.value) }));
      const kept = await markHeld(storage, config, ctx, await ctx.reader.show(candidates, h => memoryTarget(h.ownerGaii, h.key)));
      await attachPlaces(storage, config.nodeId, kept);
      return kept.map(h => ({ sourceId: MEMORY_SOURCE_ID, record: h, score: h.score }));
    },

    // From the shown value, never the stored one: a score that answered for a masked field would say
    // whether a guess at it is right (storage/search-text.ts searchableValue).
    textOf(raw: RawHit) {
      const h = raw.record as MemHit;
      const value = shownMemoryValue(h.key, parsed(h.value));
      const lead = bestDescription(value) ?? '';
      return { name: `${bestTitle(value, '')} ${h.key}`, tags: h.tags, lead, body: flattenText(value) };
    },

    toEntry(raw: RawHit, _ctx: DiscoveryContext): DiscoveryEntry {
      const h = raw.record as MemHit;
      const { type, segment } = classifyMemoryKey(h.key, { tags: h.tags, contentType: h.contentType });
      // The title and the description quote the value, so they are built from what the generic
      // memory routes show of it: a credential record reads as { configured: true }.
      const value = h.held ? null : shownMemoryValue(h.key, parsed(h.value));
      const description = clip(plain(bestDescription(value) || flattenText(value)), 240);
      return {
        type,
        segment,
        id: h.key,
        title: h.held ? nameOfHeld(h.key) : bestTitle(value, h.key.split('.').pop() || h.key),
        description,
        tags: normalizeTags({ tags: h.tags }),
        visibility: normalizeVisibility(h.visibility),
        owner: toFullOwner(h.ownerGaii, config.nodeId),
        node: config.nodeId,
        score: h.score,
        updatedAt: h.updatedAt,
        href: `/v1/memory/${encodeURIComponent(h.key)}`,
        ...(h.place ? { place: h.place } : {}),
        ...(h.held ? { held: true as const } : {}),
      };
    },
  };
}
