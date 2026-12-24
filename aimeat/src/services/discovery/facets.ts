/**
 * @file facets.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Pure entry-level operations used by both modes of `/v1/discover` (design §4.3/§4.4):
 *   `applyFilters` narrows a normalized entry set (type / segment / tag ALL-match / owner), and
 *   `computeFacets` rolls the (already access-gated) set up into the map-mode catalog-of-catalogs.
 *   These run AFTER gating, so counts never leak content the caller cannot read. No I/O.
 * @structure
 *   - applyFilters() — entry[] + filters → entry[]
 *   - computeFacets() — entry[] → { types, segments, tags } counts
 * @usage
 *   const visible = applyFilters(entries, ctx.filters);
 *   const facets = computeFacets(visible);
 * @version-history
 *   v0.3.0 — 2026-12-24 — +`uses`: only entries whose terms give every named use.
 *   v0.2.0 — 2026-08-30 — +`organism` filter and the `places` facet (workspace records per organism and
 *     workspace, by name), for the Discover page's places and its place browse.
 *   v0.1.0 — 2026-06-23 — Phase 0: pure filter + facet roll-up (design doc 2026-06-23).
 */
import { usesNotGiven } from '../datapackage/reuse-terms.js';
import type { DiscoveryEntry, DiscoveryFacets, DiscoveryFilters, DiscoveryPlace, DiscoveryType, FacetCount } from './types.js';

/** Narrow entries by the query filters. `q` is handled upstream by FTS, not here. */
export function applyFilters(entries: DiscoveryEntry[], filters: DiscoveryFilters): DiscoveryEntry[] {
  const types = filters.types?.length ? new Set(filters.types) : null;
  const segments = filters.segments?.length ? new Set(filters.segments) : null;
  const wantTags = filters.tags?.length ? filters.tags.map(t => t.toLowerCase()) : null;
  const owner = filters.owner || null;
  const organism = filters.organism || null;

  return entries.filter(e => {
    if (types && !types.has(e.type)) return false;
    if (organism && e.place?.organismId !== organism) return false;
    if (segments && (e.segment === null || !segments.has(e.segment))) return false;
    if (owner && e.owner !== owner) return false;
    // Terms are known of datasets only: another kind of entry gives no stated permission.
    if (filters.uses?.length && usesNotGiven(e.dataset?.terms, filters.uses).length) return false;
    if (wantTags) {
      const have = new Set(e.tags.map(t => t.toLowerCase()));
      for (const t of wantTags) if (!have.has(t)) return false; // ALL-match
    }
    return true;
  });
}

function sortCounts(map: Map<string, number>): FacetCount[] {
  return [...map.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

/** Roll a gated, filtered entry set up into facet counts for map mode. */
export function computeFacets(entries: DiscoveryEntry[]): DiscoveryFacets {
  const typeCounts = new Map<string, number>();
  const segmentCounts = new Map<string, { type: DiscoveryType; segment: string; count: number }>();
  const tagCounts = new Map<string, number>();
  const placeCounts = new Map<string, DiscoveryPlace & { count: number }>();

  for (const e of entries) {
    typeCounts.set(e.type, (typeCounts.get(e.type) ?? 0) + 1);

    if (e.place) {
      const key = `${e.place.organismId}|${e.place.workspaceId}`;
      const cur = placeCounts.get(key);
      if (cur) cur.count++;
      else placeCounts.set(key, { ...e.place, count: 1 });
    }

    if (e.segment) {
      const key = `${e.type}\0${e.segment}`;
      const cur = segmentCounts.get(key);
      if (cur) cur.count++;
      else segmentCounts.set(key, { type: e.type, segment: e.segment, count: 1 });
    }

    for (const t of e.tags) {
      const k = t.toLowerCase();
      tagCounts.set(k, (tagCounts.get(k) ?? 0) + 1);
    }
  }

  return {
    types: sortCounts(typeCounts),
    segments: [...segmentCounts.values()].sort(
      (a, b) => b.count - a.count || a.type.localeCompare(b.type) || a.segment.localeCompare(b.segment),
    ),
    tags: sortCounts(tagCounts),
    places: [...placeCounts.values()].sort((a, b) => b.count - a.count || a.organism.localeCompare(b.organism) || a.workspace.localeCompare(b.workspace)),
  };
}
