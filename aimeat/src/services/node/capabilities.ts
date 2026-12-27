/**
 * @file src/services/node/capabilities.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node's own capabilities as DATA: what `discover` finds and `invoke` runs.
 *
 *   WHAT PROBLEM THIS IS. 297 tools do not fit in a model's context, and the two answers the
 *   industry settled on — tool search and programmatic calling — both assume a small set of
 *   primitives plus a catalogue you can look things up in. This is the catalogue. It adds a door
 *   beside the 297 and removes none of them: every existing tool answers exactly as before, and a
 *   client that wants all of them still gets all of them.
 *
 *   IT IS A PROJECTION, NOT A SECOND LIST. The entries are derived from
 *   `CLI_FALLBACK_TOOL_DEFINITIONS`, the transport-neutral catalog the three MCP surfaces already
 *   share. Writing a second list of capabilities by hand is the mistake this codebase has already
 *   paid for three times with three MCP doors, so there is exactly one source and this reads it.
 *
 *   WHY THE cliFallback SET AND NOT ALL 297. A capability belongs in the catalogue only if `invoke`
 *   can actually run it, and what makes a tool runnable by name is having a REST mapping in the
 *   shared dispatch table. Listing a capability that cannot be invoked would be a catalogue that
 *   lies. The boundary is therefore mechanical rather than curated, and it moves on its own as tools
 *   gain dispatch entries.
 *
 * @structure
 *   ROUTES TOO (2026-11-14). Beside the tools, every REST route of openapi.yaml that a caller with a
 *   session can run is a capability of kind `route` (services/invoke/route-capabilities.ts), id
 *   `route:<METHOD> <path>`. `listNodeCapabilities()` stays the tool half, which the tool tables
 *   (scopes, annotations) describe; `listAllCapabilities()`, `findNodeCapability()` and
 *   `searchNodeCapabilities()` cover both. A route's gate is the route itself, so it needs no entry in
 *   the tool tables.
 *
 * @structure
 *   - NodeCapability — one catalogue entry
 *   - listNodeCapabilities() (tools) / listAllCapabilities() (tools and routes)
 *   - findNodeCapability() / searchNodeCapabilities() — over both
 *   - NON_INVOKABLE — the ids `invoke` refuses, and why
 * @usage
 *   import { searchNodeCapabilities } from './capabilities.js';
 * @version-history
 *   v1.2.0 — 2026-12-23 — The search is text-match/purpose-match.ts, the match every other source uses;
 *     the newest answer is kept, because one search over every scope asks for it three times.
 *   v1.1.0 — 2026-11-14 — Route capabilities: the catalogue lists the REST routes beside the tools,
 *     and a tool outranks a route at the same search score.
 *   v1.0.0 — 2026-09-01 — Initial (Agent v2, V2: discover + invoke).
 */
import { CLI_FALLBACK_TOOL_DEFINITIONS } from '../../tool-catalog/definitions.js';
import { CONNECT_CLI_TOOLS } from '../../tool-dispatch/index.js';
import type { ToolInputField } from '../../tool-catalog/definitions/types.js';
import { pickByPurpose, prepareText, type PreparedText, type PurposeText } from '../text-match/purpose-match.js';
import { listRouteCapabilities, findRouteCapability, type RouteCapability } from '../invoke/route-capabilities.js';

/** One capability, as a caller sees it: enough to decide, and enough to call. */
export interface NodeCapability {
  /** The name `invoke` takes. The same string the tool has, so one name means one thing. */
  id: string;
  /** A tool of the shared catalog, or a REST route of the contract. */
  kind: 'tool' | 'route';
  title: string;
  description: string;
  /** Coarse family, derived from the id (`aimeat_memory_write` → `memory`). What `discover` facets on. */
  segment: string;
  /** The input contract, verbatim from the shared catalog; for a route, its `path`, `query` and `body`. */
  input: Record<string, Pick<ToolInputField, 'type' | 'required' | 'description'>>;
  /** Which inputs must be present. Pulled out so a caller does not have to read the whole schema. */
  required: string[];
  /** Who the catalog says calls this: agent, owner, operator or public. */
  caller: string;
}

/**
 * Capabilities `invoke` refuses to run, by id.
 *
 * `aimeat_invoke` itself, because a dispatcher that can dispatch to itself is a loop with a network
 * hop in it, and nothing is gained by allowing it. The two provenance-carrying pseudo-parameters are
 * handled by the dispatch table's own wrapper, not by a capability.
 */
export const NON_INVOKABLE: ReadonlySet<string> = new Set(['aimeat_invoke']);

/** `aimeat_memory_write` → `memory`. The family a person or a model would group it under. */
function segmentOf(id: string): string {
  const rest = id.startsWith('aimeat_') ? id.slice('aimeat_'.length) : id;
  const head = rest.split('_')[0];
  return head || 'other';
}

let cache: NodeCapability[] | null = null;

/**
 * Every capability this node can run by name.
 *
 * Built once. The two sources are module constants assembled at import, so a second walk would
 * produce an identical array and this is called on every discover.
 */
export function listNodeCapabilities(): NodeCapability[] {
  if (cache) return cache;
  const dispatchable = new Set(CONNECT_CLI_TOOLS.map(t => t.name));
  cache = CLI_FALLBACK_TOOL_DEFINITIONS
    .filter(def => dispatchable.has(def.name) && !NON_INVOKABLE.has(def.name))
    .map((def): NodeCapability => ({
      id: def.name,
      kind: 'tool',
      // The catalog has no separate title. The id without its prefix, in words, is a better label
      // than repeating the first sentence of the description.
      title: def.name.replace(/^aimeat_/, '').replace(/_/g, ' '),
      description: def.description,
      segment: segmentOf(def.name),
      input: def.input ?? {},
      required: Object.entries(def.input ?? {}).filter(([, f]) => f.required).map(([k]) => k),
      caller: def.caller,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
  return cache;
}

// process-local: the tool catalog and openapi.yaml read once per process; every process builds the same list.
let allCache: { caps: NodeCapability[]; text: Map<NodeCapability, PreparedText> } | null = null;
// process-local: the newest search over that static list; every process works out the same answer.
let lastSearch: { asked: string; found: NodeCapability[] } | null = null;

/**
 * What a capability is matched on. The id alone is the name. The first sentence says what it does;
 * the rest of a long description mentions everything near it, so it weighs less.
 */
export function nodeCapabilityText(c: Pick<NodeCapability, 'id' | 'description'>): PurposeText {
  const end = c.description.search(/[.!?](\s|$)/);
  const lead = end > 0 ? c.description.slice(0, end + 1) : c.description;
  return { name: c.id, lead, body: c.description.slice(lead.length) };
}

/** The tools, then the routes, with the words a search reads, built once. */
function allIndexed(): NonNullable<typeof allCache> {
  if (allCache) return allCache;
  const caps: NodeCapability[] = [...listNodeCapabilities(), ...listRouteCapabilities()];
  allCache = { caps, text: new Map(caps.map(c => [c, prepareText(nodeCapabilityText(c))])) };
  return allCache;
}

/** Every capability `invoke` runs: the tools, then the routes. */
export function listAllCapabilities(): NodeCapability[] {
  return allIndexed().caps;
}

/** A tool by its id, or a route by `route:<METHOD> <path>` (services/invoke/route-capabilities.ts). */
export function findNodeCapability(id: string): NodeCapability | undefined {
  if (id.startsWith('route:')) return findRouteCapability(id);
  return listNodeCapabilities().find(c => c.id === id);
}

/** The route capability behind a node capability, when it is one. */
export function asRouteCapability(cap: NodeCapability): RouteCapability | undefined {
  return cap.kind === 'route' ? cap as RouteCapability : undefined;
}

/**
 * The capabilities matching a free-text query, best first.
 *
 * The match is the directory's own (text-match/purpose-match.ts), over words built once. An id match
 * outranks a description match, because somebody typing `memory write` means the tool and not every
 * sentence mentioning it. At the same score a tool comes before a route: the tool was written for an
 * agent, the route for whoever calls it.
 *
 * The answer depends on nothing but the arguments, and one search over every scope asks it once per
 * scope, so the newest answer is kept.
 */
export function searchNodeCapabilities(q: string | undefined, segment?: string, limit = 20): NodeCapability[] {
  const asked = JSON.stringify([q ?? null, segment ?? null, limit]);
  if (lastSearch?.asked !== asked) {
    const { caps, text } = allIndexed();
    // `caps` holds the tools first, each half by id, and the ranking keeps that order at equal scores.
    const inSegment = segment ? caps.filter(c => c.segment === segment) : caps;
    lastSearch = { asked, found: pickByPurpose(inSegment, q, c => text.get(c)!, limit).map(p => p.item) };
  }
  return [...lastSearch.found];
}
