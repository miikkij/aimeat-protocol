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
 *   2026-12-31 — A source that failed is the answer when nothing stored was found; the node's own
 *     capabilities had answered alone while the storage was down (security review portion 98).
 *   2026-12-30 — A row that cannot be read is left out and a source that fails gives no rows, both logged;
 *     one such record had ended the answer for every caller (security review portion 98).
 *   v0.2.0 — 2026-12-23 — With a query the joined set is ordered by purpose-match.ts, things a person
 *     can use ahead of plain records; scope `all`.
 *   v0.1.0 — 2026-06-23 — Phase 1: fan-out + filter + rank (design doc 2026-06-23). Phase-3 gating TODO.
 */
import type { DiscoveryContext, DiscoveryEntry, DiscoveryType } from './types.js';
import type { DiscoveryRegistry } from './registry.js';
import { applyFilters } from './facets.js';
import { purposeQuery, rankByPurpose, type PurposeText } from '../text-match/purpose-match.js';
import { logger } from '../../utils/logger.js';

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

interface Found { entry: DiscoveryEntry; text: PurposeText; builtIn?: true }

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

/** The entry with its texts as text: the filters, the counts and the answer read them without a check. */
function asTexts(entry: DiscoveryEntry): DiscoveryEntry {
  if (typeof entry.id !== 'string' || typeof entry.owner !== 'string') throw new TypeError('the entry has no id or no owner');
  const isText = (v: unknown): boolean => typeof v === 'string';
  if (Array.isArray(entry.tags) && entry.tags.every(isText) && isText(entry.title) && isText(entry.description) && isText(entry.updatedAt)
    && (entry.segment === null || isText(entry.segment))) return entry;
  return {
    ...entry,
    segment: isText(entry.segment) ? entry.segment : null,
    title: isText(entry.title) ? entry.title : entry.id,
    description: isText(entry.description) ? entry.description : '',
    tags: Array.isArray(entry.tags) ? entry.tags.filter(isText) : [],
    updatedAt: isText(entry.updatedAt) ? entry.updatedAt : '',
  };
}

/**
 * What every source answers for one scope. Each source reads a record through its own reader; this is
 * the second check: a row that cannot be read is left out, and a source that fails gives no rows, so
 * the others answer. Both are logged, and a source's failure is put in `failures` for runDiscovery.
 */
async function gather(registry: DiscoveryRegistry, ctx: DiscoveryContext, failures: unknown[]): Promise<Found[]> {
  const perSource = await Promise.all(
    registry.all().map(async (src): Promise<Found[]> => {
      const found: Found[] = [];
      let left = 0;
      let first: unknown;
      try {
        for (const raw of await src.enumerate(ctx)) {
          try {
            const entry = asTexts(src.toEntry(raw, ctx));
            found.push({ entry, text: src.textOf?.(raw, ctx) ?? { name: `${entry.title} ${entry.id}`, tags: entry.tags, lead: entry.description }, builtIn: src.builtIn });
          } catch (err) {
            // Counted here and logged once per source below, so a list of such rows writes one line.
            left++;
            first ??= err;
          }
        }
      } catch (err) {
        failures.push(err);
        logger.error('discovery: a source failed and gives no rows', { source: src.id, scope: ctx.scope, error: String(err) });
        return [];
      }
      if (left) logger.warn('discovery: rows that cannot be read are left out', { source: src.id, scope: ctx.scope, rows: left, error: String(first) });
      return found;
    }),
  );
  return perSource.flat();
}

/**
 * Fan across all registered sources and return the gated, filtered, ranked entry set.
 * Gating is satisfied at the source (own = caller-owned; public = visibility-filtered; shared = the
 * workspace read rule per hit), so a joined answer holds nothing one of its scopes would refuse.
 * When a source failed and nothing stored is found, the first failure is the answer: an empty list, or
 * the node's own capabilities alone, would say that there is nothing.
 */
export async function runDiscovery(
  registry: DiscoveryRegistry,
  request: DiscoveryRequest,
): Promise<DiscoveryEntry[]> {
  const { scope, withShared, ...rest } = request;
  const scopes: DiscoveryContext['scope'][] = scope === 'all' ? ['own', ...(withShared ? ['shared' as const] : []), 'public'] : [scope];
  const failures: unknown[] = [];
  const perScope = await Promise.all(scopes.map(s => gather(registry, { ...rest, scope: s }, failures)));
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
  if (failures.length > 0 && !once.some(f => !f.builtIn && kept.has(f.entry))) throw failures[0];
  return rankEntries(once.filter(f => kept.has(f.entry)), request.filters.q);
}
