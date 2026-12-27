/**
 * @file run.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The discovery orchestrator — the domain-agnostic core of `/v1/discover`. It iterates a
 *   `DiscoveryRegistry`, fans `enumerate()` across every registered source, maps rows to
 *   `DiscoveryEntry` via each source's `toEntry()`, applies the gating pass (§6 — Phase 1 covers
 *   scope=own/public; cross-member `workspace`/`consent` gating arrives in Phase 3), then filters,
 *   ranks and returns the unified set. Contains NO domain-specific logic — that all lives in adapters.
 *
 *   ONE SCALE FOR EVERY SOURCE. With a query, every entry is scored here by how well it answers it
 *   (purpose-match.ts). The sources' own numbers do not compare: a full-text rank, a position in a
 *   list and a constant 0 were sorted against each other, so an app always came last.
 *
 *   SCOPE `all` runs the three scopes the caller may use and joins them, each thing once. Every scope
 *   keeps its own gates in its sources; joining adds no reach. `shared` takes part only when the
 *   caller holds organism:read, which the surface decides (withShared) as it does for scope=shared.
 * @structure
 *   - DiscoveryRequest — a context whose scope may also be `all`
 *   - runDiscovery() — registry + request → ranked DiscoveryEntry[]
 *   - rankEntries() — by purpose when there is a query, else the source's score then recency
 * @usage const entries = await runDiscovery(registry, ctx);
 * @version-history
 *   v0.2.0 — 2026-12-23 — With a query the joined set is ordered by purpose-match.ts, things a person
 *     can use ahead of plain records; scope `all`.
 *   v0.1.0 — 2026-06-23 — Phase 1: fan-out + filter + rank (design doc 2026-06-23). Phase-3 gating TODO.
 */
import type { DiscoveryContext, DiscoveryEntry, DiscoveryType } from './types.js';
import type { DiscoveryRegistry } from './registry.js';
import { applyFilters } from './facets.js';
import { purposeQuery, rankByPurpose, type PurposeText } from '../text-match/purpose-match.js';

/** One discovery call as a surface asks it: a context, or one over every scope the caller has. */
export type DiscoveryRequest = Omit<DiscoveryContext, 'scope'> & {
  scope: DiscoveryContext['scope'] | 'all';
  /** With scope `all`: the caller holds organism:read, so the shared scope takes part. */
  withShared?: boolean;
};

/** What a scope=all answer did not look at, and the permission that opens it; {} when it looked everywhere. */
export function leftOutOf(request: DiscoveryRequest): { left_out?: Array<{ scope: 'shared'; needs: 'organism:read' }> } {
  return request.scope === 'all' && !request.withShared ? { left_out: [{ scope: 'shared', needs: 'organism:read' }] } : {};
}

interface Found { entry: DiscoveryEntry; text: PurposeText }

/** Things somebody uses to get a job done. A note that shares words with the job comes after them. */
const USABLE: ReadonlySet<DiscoveryType> = new Set<DiscoveryType>([
  'app', 'skill', 'tool', 'capability', 'agent', 'workflow', 'offering', 'template',
]);

function kindWeight(entry: DiscoveryEntry): number {
  // A REST route does what a tool does, for a caller that has no tool for it.
  if (entry.type === 'capability' && entry.tags.includes('route')) return 0.5;
  if (USABLE.has(entry.type)) return 1;
  if (entry.type === 'memory') return entry.segment === 'bookkeeping' ? 0.2 : 0.5;
  return 0.8;
}

/** By purpose when there is a query; otherwise the source's score, then recency (updatedAt desc). */
function rankEntries(found: Found[], q: string | undefined): DiscoveryEntry[] {
  const byRecency = (a: DiscoveryEntry, b: DiscoveryEntry) =>
    b.score - a.score || (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0);
  const query = purposeQuery(q);
  if (!query) return found.map(f => f.entry).sort(byRecency);
  // A hit whose match lies outside the read text (deep in a long record) keeps score 0 and its place
  // among its equals by the source's own rank, which is what the sort is stable on.
  const inSourceOrder = [...found].sort((a, b) => byRecency(a.entry, b.entry));
  return rankByPurpose(inSourceOrder, query, f => f.text)
    .map(({ item, score }) => ({ ...item.entry, score: Math.round(score * kindWeight(item.entry) * 1000) / 1000 }))
    .sort((a, b) => b.score - a.score);
}

async function gather(registry: DiscoveryRegistry, ctx: DiscoveryContext): Promise<Found[]> {
  const perSource = await Promise.all(
    registry.all().map(async src => {
      const raws = await src.enumerate(ctx);
      return raws.map((raw): Found => {
        const entry = src.toEntry(raw, ctx);
        return { entry, text: src.textOf?.(raw, ctx) ?? { name: `${entry.title} ${entry.id}`, tags: entry.tags, lead: entry.description } };
      });
    }),
  );
  return perSource.flat();
}

/**
 * Fan across all registered sources and return the gated, filtered, ranked entry set.
 * Gating is satisfied at the source (own = caller-owned; public = visibility-filtered; shared = the
 * workspace read rule per hit), so a joined answer holds nothing one of its scopes would refuse.
 */
export async function runDiscovery(
  registry: DiscoveryRegistry,
  request: DiscoveryRequest,
): Promise<DiscoveryEntry[]> {
  const { scope, withShared, ...rest } = request;
  const scopes: DiscoveryContext['scope'][] = scope === 'all' ? ['own', ...(withShared ? ['shared' as const] : []), 'public'] : [scope];
  const perScope = await Promise.all(scopes.map(s => gather(registry, { ...rest, scope: s })));
  // Only what an EARLIER scope gave is left out of a later one: within one scope two entries with the
  // same words are two records (the same key held by the person and by an agent of theirs).
  const seen = new Set<string>();
  const once: Found[] = [];
  const keyOf = (e: DiscoveryEntry) => `${e.type}|${e.owner}|${e.id}`;
  for (const found of perScope) {
    const fresh = found.filter(f => !seen.has(keyOf(f.entry)));
    for (const f of fresh) seen.add(keyOf(f.entry));
    once.push(...fresh);
  }
  const kept = new Set(applyFilters(once.map(f => f.entry), request.filters));
  return rankEntries(once.filter(f => kept.has(f.entry)), request.filters.q);
}
