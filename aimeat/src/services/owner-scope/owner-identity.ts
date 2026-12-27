/**
 * @file src/services/owner-scope/owner-identity.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The ONE place an owner's agent list, ecosystem-app list, and owner-scope identity set are
 *   resolved — the fix for `getAgentsByOwner` being re-read independently by ~60 call sites (and the
 *   owner-scope identity array being re-derived in services/db/index.ts, usage-summary.ts and several
 *   handlers). Each loader is IdentityMap-aware: inside an active {@link ../../storage/read-scope/read-scope.js
 *   ReadScope} (a read scope / whole operation) it reads through the map so the list is fetched ONCE and
 *   reused by every domain service composed in that operation; outside any scope it falls back to a direct
 *   storage read, so the same code path works for a lone caller and a composite alike.
 *
 * @structure
 *   - loadOwnerAgents(storage, owner) — the owner's agents, read-once per operation
 *   - loadOwnerEcoApps(storage, owner) — the owner's ecosystem apps, read-once per operation
 *   - loadOwnerOnboardings(storage, owner, agents) — their onboarding records, one query, read-once
 *   - resolveOwnerIdentities(storage, nodeId, owner) — GHII first, then agent GAIIs, then eco GEAIs
 *     (the priority order the owner-scope GHII-first dedup relies on)
 *   - identitiesActingFor(storage, owner, self) — the same order after the identity the session
 *     resolved; the person's own work endpoints read it
 *   - accountPrincipals(storage, owner) — every principal one account holds, its bare name included
 * @usage const agents = await loadOwnerAgents(storage, owner);   // 0 extra reads inside a read scope
 * @version-history
 *   2026-11-13 — The history names services/cortex/activation.ts, where the cortex activation moved
 *     (structure programme 2026-11, unit 4).
 *   v1.3.0 — 2026-11-09 — loadOwnerOnboardings: every agent's onboarding record in one query, shared by
 *     the home state and the journey (they read one per agent: 80 + up to 79 reads at 79 agents).
 *   v1.2.0 — 2026-09-26 — identitiesActingFor: the person's own identity, then their agents' GAIIs and
 *     their ecosystem apps' GEAIs. resolveOwnerIdentities is it with the GHII first. The work inbox,
 *     the sent list and the Work tab read it, so work on an action an ecosystem app of the person
 *     published reaches the person as their agents' work does (secaudit 2026-09, R4 3).
 *   v1.1.0 — 2026-09-26 — accountPrincipals: the bare account name, the GHII, the agents' GAIIs and the
 *     ecosystem apps' GEAIs of one account. A cortex teardown deletes what an activation wrote under
 *     each of them (services/cortex/activation.ts).
 *   v1.0.0 — 2026-07-15 — Phase 3: canonical IdentityMap-aware owner-identity loaders (dedup).
 */
import type { Storage, AgentOnboardingRecord } from '../../storage/interface.js';
import { getCurrentReadScope } from '../../storage/read-scope/read-scope.js';
import { logger } from '../../utils/logger.js';

type Agents = Awaited<ReturnType<Storage['getAgentsByOwner']>>;
type EcoApps = Awaited<ReturnType<Storage['getEcosystemAppsByOwner']>>;

/** The owner's agents. Memoised in the active read scope's IdentityMap (`owner-agents/<owner>`) so a composite
 *  operation reads them once; a direct storage read when no scope is bound. */
export function loadOwnerAgents(storage: Storage, owner: string): Promise<Agents> {
  const scope = getCurrentReadScope();
  return scope
    ? scope.identity.getOrLoad('owner-agents', owner, () => storage.getAgentsByOwner(owner))
    : storage.getAgentsByOwner(owner);
}

/** The owner's ecosystem apps. Memoised in the active read scope's IdentityMap (`owner-eco/<owner>`). */
export function loadOwnerEcoApps(storage: Storage, owner: string): Promise<EcoApps> {
  const scope = getCurrentReadScope();
  return scope
    ? scope.identity.getOrLoad('owner-eco', owner, () => storage.getEcosystemAppsByOwner(owner))
    : storage.getEcosystemAppsByOwner(owner);
}

/**
 * The onboarding record of each of the owner's agents, keyed by GAII (null for an agent without one),
 * read in ONE query and memoised in the active read scope (`owner-onboardings/<owner>`), so the home
 * state and the journey's worker count share it. A failed read is logged and counts as no records,
 * which every caller already reads as "cannot judge onboarding" (the verdict degrades to 'new').
 */
export function loadOwnerOnboardings(
  storage: Storage, owner: string, agents: Agents,
): Promise<Record<string, AgentOnboardingRecord | null>> {
  const load = async () => {
    const out: Record<string, AgentOnboardingRecord | null> = {};
    for (const a of agents) out[a.gaii] = null;
    try {
      for (const r of await storage.getOnboardingMany(agents.map(a => a.gaii))) out[r.agentGaii] = r;
    } catch (err) {
      logger.warn('owner-identity: continuing after a suppressed onboarding read', { owner, error: String(err) });
    }
    return out;
  };
  const scope = getCurrentReadScope();
  return scope ? scope.identity.getOrLoad('owner-onboardings', owner, load) : load();
}

/**
 * The owner-scope identity list: the human's GHII first, then each agent's GAII, then each ecosystem
 * app's GEAI. Usage/memory is keyed by the writer, so the owner's true footprint is this union, and the
 * GHII-first order is what the owner-scope dedup (GHII wins a key collision) relies on. Both underlying
 * lists resolve through the IdentityMap, so composing this alongside other agent-scoped work is free.
 */
export async function resolveOwnerIdentities(storage: Storage, nodeId: string, owner: string): Promise<string[]> {
  return identitiesActingFor(storage, owner, `${owner}@${nodeId}`);
}

/**
 * The identities a person's own endpoints read, `self` first: `self` is the person's own identity as the
 * session resolved it (resolveIdentity, their GHII), then each agent's GAII, then each ecosystem app's
 * GEAI. Every one of them acts in the person's name, on permissions the person granted and can pull,
 * so what they hold is the person's to see. The work inbox, the sent list and the Work tab read it.
 */
export async function identitiesActingFor(storage: Storage, owner: string, self: string): Promise<string[]> {
  const [agents, ecoApps] = await Promise.all([loadOwnerAgents(storage, owner), loadOwnerEcoApps(storage, owner)]);
  return [self, ...agents.map(a => a.gaii), ...ecoApps.map(e => e.geai)];
}

/**
 * Every principal one account holds on this node, as storage names them: the bare account name, which
 * a person's cortex activation writes its prompt, ontology and seed records under, then the GHII,
 * each agent's GAII and each ecosystem app's GEAI.
 *
 * `owner` is an account name as a record keeps it (a cortex's `installedBy`). A name that is not a
 * local account's, such as a visitor's home identity or the node's own `system@<node>`, carries an
 * `@`, and it is its own only principal.
 */
export async function accountPrincipals(storage: Storage, owner: string): Promise<string[]> {
  if (owner.includes('@')) return [owner];
  const [ghii, agents, ecoApps] = await Promise.all([
    storage.getGHIIByOwner(owner), loadOwnerAgents(storage, owner), loadOwnerEcoApps(storage, owner),
  ]);
  return [owner, ...(ghii ? [ghii.ghii] : []), ...agents.map(a => a.gaii), ...ecoApps.map(e => e.geai)];
}
