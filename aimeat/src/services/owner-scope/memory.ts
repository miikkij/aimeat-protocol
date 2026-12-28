/**
 * @file src/services/owner-scope/memory.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Owner-scope memory aggregation: the union of an owner's GHII keyspace and every one
 *   of the owner's agents' keyspaces, deduped by key (GHII wins). This is the SAME view
 *   `GET /v1/memory?owner_scope=true` returns — memory is keyed by the WRITER's identity, so a
 *   coordinator/owner that needs to see what its agents produced must read across all of them. This
 *   is the single shared read path (same-owner-access invariant): the memory route AND the workflow
 *   signal evaluator both go through here so they can't diverge.
 * @structure
 *   - listOwnerScopeMemory(storage, nodeId, ownerName, opts) — aggregated list (deduped, GHII-first)
 *   - getOwnerScopeMemory(storage, nodeId, ownerName, key, opts?) — one key across owner+agents
 *       (GHII-first); `skipAgent` leaves chosen agents' copies out
 *   - getOwnerScopePublicMemory(storage, nodeId, ownerName, key, access) — first PUBLIC record for a key
 *       across owner+agents (GHII-first); a non-public record never shadows a public one (anonymous serve
 *       paths); on a closed node the signed-in level counts as public
 * @usage import { listOwnerScopeMemory, getOwnerScopeMemory } from './memory.js';
 * @version-history
 *   2026-12-28 — getOwnerScopeMemory and getOwnerScopePublicMemory read the exact key; they loaded the
 *     value of every key it starts (security review portion 86).
 *   v1.7.0 — 2026-12-07 — getOwnerScopePublicMemory takes the node's content access and, on a closed
 *     node, serves the 'members' copy a public write was stored as: the agent face check at publish
 *     could otherwise never be met there.
 *   v1.6.0 — 2026-11-09 — getOwnerScopeMemory reads the agents and ecosystem apps through the request's
 *     read scope (loadOwnerAgents, loadOwnerEcoApps): the home state asked for three keys and read the
 *     agent list for each.
 *   v1.5.0 — 2026-11-01 — getOwnerScopeMemory takes `skipAgent`, so the connect-your-AI proof key can
 *     leave out a copy the node's own chat or basic agents wrote (mcp-agent-admission.ts).
 *   v1.0.0 — 2026-06-13 — Extracted from routes/memory.ts owner-scope branch; reused by the workflow
 *     signal evaluator (fix: signals must read owner-scope, not the owner GHII keyspace alone).
 *   v1.1.0 — 2026-06-14 — Fold the owner's ecosystem apps (GEAIs) into the owner-scope union
 *     (ecosystem-apps foundation, chunk 1).
 *   v1.2.0 — 2026-07-14 — Add listOwnerScopeMemoryMeta (value-free owner-scope listing) for ?include=meta.
 *   v1.4.0 — 2026-07-26 — Collisions are visible: a shadowed same-key copy under another same-owner
 *     identity is reported as `alsoUnder` on the survivor instead of vanishing from the result (that
 *     silent drop is why an agent's newer write looked like it had never happened). The local
 *     GHII-first loop was also a SECOND copy of MemoryRepository.dedupByKey — now delegated, so the
 *     ranking rule exists once.
 *   v1.3.0 — 2026-07-21 — Add getOwnerScopePublicMemory so anonymous public-serve paths (agent face) can
 *     resolve a record an owner's AGENT published under its own GAII — a non-public record never shadows
 *     a public one on the same key.
 */
import type { Storage, MemoryRecord, AgentRecord } from '../../storage/interface.js';
import type { MemoryMetaRow } from '../../storage/repositories/memory.repository.js';
import { MemoryRepository } from '../../storage/repositories-impl/memory-repository.js';
import { loadOwnerAgents, loadOwnerEcoApps } from './owner-identity.js';
import { publicLevelsServed } from '../closed-node-level.js';
import type { ContentAccess } from '../../config/visibility.js';

/**
 * A record from an owner-scope listing. `alsoUnder` names every OTHER same-owner identity holding
 * the same key: those copies lost the GHII-first dedup and are absent from the result, so this is
 * the only signal that a collision exists at all.
 */
export type OwnerScopeRecord = MemoryRecord & { alsoUnder?: string[] };

export interface OwnerScopeListOpts {
  prefix?: string;
  visibility?: string;
  tags?: string[];
  maxFlags?: number;
  archived?: import('../../storage/interface.js').ArchiveFilter;
}

/**
 * List memory across the owner's GHII + all the owner's agents, deduped by key (GHII first, then
 * agents in storage order). Ecosystem identities join this REST/workflow union. The MCP listing
 * deliberately keeps its owner-plus-agents set and does not deduplicate same-key copies.
 */
export async function listOwnerScopeMemory(
  storage: Storage, nodeId: string, ownerName: string, opts?: OwnerScopeListOpts,
): Promise<OwnerScopeRecord[]> {
  const ownerGhii = `${ownerName}@${nodeId}`;
  const agents = await storage.getAgentsByOwner(ownerName);
  const ecoApps = await storage.getEcosystemAppsByOwner(ownerName);
  // The owner owns their GEAIs' data the same way they own their agents' — via aggregation. A GEAI
  // writes into its own eco: namespace (resolveIdentity returns its sub verbatim), so its writes are
  // only visible to the owner through this union.
  const identities = [ownerGhii, ...agents.map(a => a.gaii), ...ecoApps.map(e => e.geai)];
  // ONE query across all identities (was one listMemory per identity), then dedup by key GHII-first.
  const rows = await storage.listMemoryForOwners(identities, opts);
  return dedupGhiiFirst(rows, identities);
}

/**
 * GHII-first key dedup. Delegates to {@link MemoryRepository.dedupByKey} — this module used to
 * carry a second, independent copy of the same loop even though the repository's version says it
 * was moved there "so every owner-scope read shares one implementation". Two copies of a ranking
 * rule is exactly where behaviour drifts, so there is now one.
 */
function dedupGhiiFirst<T extends { key: string; ownerGaii: string }>(
  rows: T[], identities: string[],
): (T & { alsoUnder?: string[] })[] {
  return MemoryRepository.dedupByKey(rows, identities);
}

/**
 * Owner-scope META listing — the same union + key-dedup as {@link listOwnerScopeMemory}, but each
 * identity is read with `listMemoryMeta` so NO value is ever loaded (backs `?include=meta`). Returns
 * lightweight rows carrying the stored `byteSize`, so the caller can total quota usage without
 * serialising anything.
 */
export async function listOwnerScopeMemoryMeta(
  storage: Storage, nodeId: string, ownerName: string, opts?: OwnerScopeListOpts,
): Promise<MemoryMetaRow[]> {
  const ownerGhii = `${ownerName}@${nodeId}`;
  const agents = await storage.getAgentsByOwner(ownerName);
  const ecoApps = await storage.getEcosystemAppsByOwner(ownerName);
  const identities = [ownerGhii, ...agents.map(a => a.gaii), ...ecoApps.map(e => e.geai)];
  // ONE value-free query across all identities, then dedup by key GHII-first.
  const rows = await storage.listMemoryMetaForOwners(identities, opts);
  return dedupGhiiFirst(rows, identities);
}

/** Read ONE key across the owner's GHII + all the owner's agents (GHII first). null if found nowhere. */
export async function getOwnerScopeMemory(
  storage: Storage, nodeId: string, ownerName: string, key: string,
  opts?: { skipAgent?: (agent: AgentRecord) => boolean },
): Promise<MemoryRecord | null> {
  const ownerGhii = `${ownerName}@${nodeId}`;
  const ghii = await storage.getMemory(ownerGhii, key);
  if (ghii) return ghii;
  // Not under the owner's GHII — look across every agent + ecosystem app in ONE query. Previously this
  // was one getMemory PER identity (an owner with ~60 agents = ~60 serial round-trips just to read one
  // key that isn't there). It asks for the exact key, so no value of a longer key is loaded; GHII was
  // already checked, so agents/eco keep their listing-order precedence. An archived copy is left out, as
  // a listing leaves it out.
  // Both lists through the request's read scope, so a composite (the home state, the journey) that
  // asks for several keys reads them once.
  const [allAgents, ecoApps] = await Promise.all([loadOwnerAgents(storage, ownerName), loadOwnerEcoApps(storage, ownerName)]);
  const agents = allAgents.filter(a => !opts?.skipAgent?.(a));
  const others = [...agents.map(a => a.gaii), ...ecoApps.map(e => e.geai)];
  if (!others.length) return null;
  const rows = (await storage.getMemoryForOwners(others, key)).filter(r => !r.archived);
  if (!rows.length) return null;
  const priority = new Map(others.map((id, i) => [id, i]));
  rows.sort((a, b) => (priority.get(a.ownerGaii) ?? others.length) - (priority.get(b.ownerGaii) ?? others.length));
  return rows[0];
}

/**
 * Read the first PUBLIC record for an exact key across the owner's GHII + all the owner's agents + eco
 * apps, GHII-first. Unlike {@link getOwnerScopeMemory}, a NON-public record on the same key never
 * shadows a public one — so this must NOT short-circuit on the GHII copy (a private GHII record must not
 * hide a public agent record). One query across the whole union, then filter to `visibility === 'public'`
 * and pick the highest-priority (GHII-first) survivor. null if no public copy exists anywhere.
 *
 * Used by anonymous public-serve paths (the Agent Face) where only `visibility:'public'` is servable and
 * an owner's agent may have written the record under its own GAII (memory is keyed by the writer).
 *
 * `access` is the node's content access. On a closed node a public write is stored at 'members'
 * (services/closed-node-level.ts) and only accounts reach the readers, so that level is served too;
 * a 'public' copy still wins over a 'members' copy under the same identity.
 */
export async function getOwnerScopePublicMemory(
  storage: Storage, nodeId: string, ownerName: string, key: string, access: { contentAccess?: ContentAccess },
): Promise<MemoryRecord | null> {
  const ownerGhii = `${ownerName}@${nodeId}`;
  const agents = await storage.getAgentsByOwner(ownerName);
  const ecoApps = await storage.getEcosystemAppsByOwner(ownerName);
  const identities = [ownerGhii, ...agents.map(a => a.gaii), ...ecoApps.map(e => e.geai)];
  const levels = publicLevelsServed(access);
  const rows = (await storage.getMemoryForOwners(identities, key)).filter(r => !r.archived && levels.includes(r.visibility));
  if (!rows.length) return null;
  const priority = new Map(identities.map((id, i) => [id, i]));
  const rank = (r: MemoryRecord): number => (priority.get(r.ownerGaii) ?? identities.length) * levels.length + levels.indexOf(r.visibility);
  rows.sort((a, b) => rank(a) - rank(b));
  return rows[0];
}
