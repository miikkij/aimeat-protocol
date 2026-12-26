/**
 * @file src/services/compliance/internal/domain-floor.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A register's data domains raise the classification of the containers it names (plan
 *   doc-mvlftkh9zmc9, C2, decision 10.7): a register marked "health" keeps each of its workspaces,
 *   organisms and apps at least Highly confidential. Only a raise; the enforcement is the label's, so
 *   the reader, the audience cap, federation and the agent's clearance all follow without new code.
 *
 *   IT RAISES AS A DETECTION RULE DOES (labels.ts setLabel with a `rule` actor): a label nobody set
 *   rises at once, and a label a person set and locked lower is left alone with a suggestion the
 *   person accepts or rejects, which tells them. A label already at or above the floor is not
 *   touched, so a write never asks to lower anything.
 *
 *   WHERE IT DOES NOTHING, IT SAYS SO. With classification off for a container, or the floor's label
 *   missing from the policy, there is nothing to raise; floorStatus() answers why, and the report
 *   lists it as a gap.
 *
 *   WHICH CONTAINERS. The ones a register names in `containers`. A register of an app scope with
 *   none names the app itself. A register of the node or an organism with a domain and no container
 *   raises nothing, and the report says the register names no container.
 *
 *   WHO NAMES A CONTAINER. An organism or workspace outside the register's own scope counts when a
 *   person who creates or administers that organism named it. The node keeps that person, the data and
 *   the mode on the container (`confirmed`), and they hold until such a person writes the register
 *   again, whoever changes the entry meanwhile. The gap list names a container whose confirmation no
 *   longer matches the register or its confirmer's rights.
 * @structure FloorOutcome · FLOOR_CONTAINERS_MAX · Manages · managerLookup() · keeperOfRegister() · confirmContainers() ·
 *   ContainerInForce · containersInForce() · domainFloorOf() · containersOfRegister() · applyDomainFloors()
 * @usage const outcomes = await applyDomainFloors({ storage, config }, scope, registers);
 * @version-history
 *   v1.3.0 — 2026-12-24 — Security review portion 52: confirmContainers() and containersInForce(), one
 *     answer for the label raise, the regulated index and the gap list (F-212261fd73, coherence C3); one
 *     read of a person's memberships (F-617bb1944d); each container read once, with an upper number for a
 *     read (F-cde7e75b53). containerInScope() went into containersInForce().
 *   v1.0.0 — 2026-10-23 — Initial (plan doc-mvlftkh9zmc9, C2, decision 10.7).
 *   v1.0.1 — 2026-10-24 — The label rule writes as system@<node>, as the other label rules do;
 *     compliance@ was an owner name nobody had reserved (unit synthetic-owner-names).
 *   v1.1.0 — 2026-10-27 — An organism or workspace container moves only when it is the register's own
 *     organism or one the register's keeper creates or administers; any other is reported
 *     'not-in-scope', with nothing read or written (secaudit2026oct26,
 *     compliance-docs:register-containers-not-bound-to-scope).
 *   v1.2.0 — 2026-11-21 — containerInScope() is exported: the regulated-domain index (regulated-ai.ts)
 *     names only the containers a register may move (feature audit item 1.3).
 *   v1.1.1 — 2026-11-05 — Moved unchanged from src/services/compliance-domain-floor.ts to src/services/compliance/internal/domain-floor.ts (codebase analysis 2026-11-03, item D-h).
 */
import type { ContentLabelTarget } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import { ownerGhiiOf, localAccountName, localAccountOf } from '../../../utils/gaii.js';
import { logger } from '../../../utils/logger.js';
import { complianceDomainById } from '../../../data/compliance-domains.js';
import { labelById, type ClassificationPolicy } from '../../classification/defaults.js';
import { classificationActiveFor, ownerOfScope, policyFor } from '../../classification/policy.js';
import { appTarget, organismTarget, workspaceTarget } from '../../classification/containers.js';
import { readContentLabel, setLabel, type LabelActor, type ClassificationDeps } from '../../classification/labels.js';
import type { ComplianceScope } from '../docs.js';
import type { ComplianceRegister } from '../docs-schemas.js';
import { managesByMembership } from '../../place/access.js';
import { targetId } from '../../classification/label-rows.js';

export interface FloorOutcome {
  register: string;
  container: { kind: string; organism_id?: string; ws?: string; app?: string };
  floor: string;
  /** raised: the label rose; held: already at or above; suggested: a person's lower label waits for them;
   *  off: classification is off for it; no-label: the floor's label is not in the policy; failed: could not be read;
   *  not-in-scope: an organism or workspace the register's keeper does not manage, so it is left alone;
   *  not-checked: a read stopped at FLOOR_CONTAINERS_MAX, and `count` containers were not looked at. */
  outcome: 'raised' | 'held' | 'suggested' | 'off' | 'no-label' | 'failed' | 'not-in-scope' | 'not-checked';
  /** For not-checked: how many different containers were left out. This entry names the first of them. */
  count?: number;
}

/**
 * How many different containers one read of a register list looks up the labels of. Each is a few
 * storage reads, and the operator's gap list reads the registers of every scope. A write raises the
 * labels of all of its containers, whatever their number (security review portion 52, F-cde7e75b53).
 */
export const FLOOR_CONTAINERS_MAX = 500;

/** Does this account create or administer the organism? */
export type Manages = (organismId: string, accountName: string | undefined) => Promise<boolean>;

/** The rule of isOrgManager, with all memberships of one account read once for as long as the answer is used. */
export function managerLookup(storage: Pick<ClassificationDeps['storage'], 'listMembershipsByGhii'>): Manages {
  const byName = new Map<string, Promise<Set<string>>>();
  return async (organismId, name) => {
    if (!name) return false;
    let mine = byName.get(name);
    if (!mine) byName.set(name, mine = storage.listMembershipsByGhii(name).then(ms => new Set(ms.filter(managesByMembership).map(m => m.organismId))));
    return (await mine).has(organismId);
  };
}

/** The account whose organisms a stored register may name: the app's owner, or whoever last changed the entry. */
export function keeperOfRegister(reg: Pick<ComplianceRegister, 'updatedBy'>, scope: ComplianceScope): string | undefined {
  if (scope.kind === 'app') return scope.ownerName;
  return reg.updatedBy ? localAccountName(reg.updatedBy) ?? undefined : undefined;
}

type RegisterContainer = NonNullable<ComplianceRegister['containers']>[number];

/** Is it an organism or workspace outside the register's own scope, so that it takes a person who manages it to name it? */
function isForeign(scope: ComplianceScope, c: Pick<RegisterContainer, 'kind' | 'organism_id'>): boolean {
  if (c.kind === 'app' || scope.kind === 'node') return false;
  return !(scope.kind === 'organism' && c.organism_id === scope.organismId);
}

/**
 * The registers as a write stores them, with `confirmed` on each container as the node decides it. A
 * writer who manages the container's organism confirms what the register says now. From anyone else the
 * confirmation stays as it was: a change by them neither ends nor widens what a person with the right
 * laid down for the organism. An entry stored before 2026-12-24 has none, and takes the one its stored
 * keeper gives it (security review portion 52, F-212261fd73).
 */
export async function confirmContainers(
  storage: ClassificationDeps['storage'], scope: ComplianceScope, stored: readonly ComplianceRegister[],
  asked: readonly ComplianceRegister[], by: string,
): Promise<ComplianceRegister[]> {
  const manages = managerLookup(storage);
  const writer = localAccountName(by) ?? undefined;
  const now = new Date().toISOString();
  const same = (a: NonNullable<RegisterContainer['confirmed']>, r: ComplianceRegister): boolean =>
    a.aiMode === r.aiMode && [...a.domains].sort().join() === [...(r.domains ?? [])].sort().join();
  const facts = (r: ComplianceRegister) => ({ domains: [...(r.domains ?? [])], ...(r.aiMode ? { aiMode: r.aiMode } : {}) });
  const before = new Map(stored.map(r => [r.id, r]));
  return Promise.all(asked.map(async (reg) => {
    if (!reg.containers?.length) return reg;
    const was = before.get(reg.id);
    const containers = await Promise.all(reg.containers.map(async ({ confirmed: _sent, ...c }): Promise<RegisterContainer> => {
      if (!isForeign(scope, c) || !c.organism_id) return c;
      const old = was?.containers?.find(o => o.kind === c.kind && o.organism_id === c.organism_id && o.ws === c.ws);
      const keeper = was ? keeperOfRegister(was, scope) : undefined;
      const prior = old?.confirmed ?? (old && was?.domains?.length && await manages(c.organism_id, keeper)
        ? { by: was.updatedBy ?? keeper!, at: was.updatedAt ?? now, ...facts(was) } : undefined);
      if (!(await manages(c.organism_id, writer))) return prior ? { ...c, confirmed: prior } : c;
      if (prior && same(prior, reg) && await manages(c.organism_id, localAccountName(prior.by) ?? undefined)) return { ...c, confirmed: prior };
      return reg.domains?.length ? { ...c, confirmed: { by, at: now, ...facts(reg) } } : c;
    }));
    return { ...reg, containers };
  }));
}

export interface ContainerInForce {
  target: ContentLabelTarget;
  named: FloorOutcome['container'];
  /** The data domains and the mode that hold for this container: the confirmed ones, else the register's own. */
  domains: string[];
  aiMode?: ComplianceRegister['aiMode'];
  /** False for an organism or workspace that nobody who manages it named: the register does nothing to it. */
  inScope: boolean;
  /** Set when the register says something else than was confirmed, or its confirmer no longer manages the organism. */
  unconfirmed?: { confirmedBy: string; confirmedAt: string; confirmedDomains: string[]; confirmedAiMode?: string };
}

/**
 * What a register does to each container it names, the same for the label raise, the index of regulated
 * content (regulated-ai.ts) and the gap list. `keeperName` is the writer in a write.
 */
export async function containersInForce(
  scope: ComplianceScope, reg: ComplianceRegister, nodeId: string, manages: Manages, keeperName?: string,
): Promise<ContainerInForce[]> {
  const keeper = keeperName ?? keeperOfRegister(reg, scope);
  const own = { domains: reg.domains ?? [], ...(reg.aiMode ? { aiMode: reg.aiMode } : {}) };
  return Promise.all(containersOfRegister(scope, reg, nodeId).map(async ({ target, named: { confirmed, ...named } }) => {
    if (!isForeign(scope, named)) return { target, named, ...own, inScope: true };
    const org = named.organism_id!;
    if (!confirmed) return { target, named, ...own, inScope: await manages(org, keeper) };
    const holds = confirmed.aiMode === reg.aiMode && [...confirmed.domains].sort().join() === [...own.domains].sort().join()
      && await manages(org, localAccountName(confirmed.by) ?? undefined);
    return {
      target, named, domains: confirmed.domains, ...(confirmed.aiMode ? { aiMode: confirmed.aiMode } : {}), inScope: true,
      ...(holds ? {} : { unconfirmed: {
        confirmedBy: confirmed.by, confirmedAt: confirmed.at, confirmedDomains: confirmed.domains, ...(confirmed.aiMode ? { confirmedAiMode: confirmed.aiMode } : {}),
      } }),
    };
  }));
}

/** The highest minLabel among a register's known domains that the policy has, or null. */
export function domainFloorOf(domains: readonly string[] | undefined, policy: ClassificationPolicy): string | null {
  let best: { id: string; rank: number } | null = null;
  for (const id of domains ?? []) {
    const d = complianceDomainById(id);
    const l = d ? labelById(policy, d.minLabel) : undefined;
    if (l && (!best || l.rank > best.rank)) best = { id: l.id, rank: l.rank };
  }
  return best?.id ?? null;
}

/** The label addresses of the containers a register names, and the app itself for an app's register. */
export function containersOfRegister(scope: ComplianceScope, reg: ComplianceRegister, nodeId: string): Array<{ target: ContentLabelTarget; named: RegisterContainer }> {
  const out: Array<{ target: ContentLabelTarget; named: RegisterContainer }> = [];
  const listed = reg.containers ?? [];
  if (scope.kind === 'app' && !listed.length) {
    out.push({ target: appTarget(`${scope.ownerName}@${nodeId}`, scope.app), named: { kind: 'app', app: scope.app } });
  }
  for (const c of listed) {
    if (c.kind === 'organism' && c.organism_id) out.push({ target: organismTarget(c.organism_id), named: c });
    else if (c.kind === 'workspace' && c.organism_id && c.ws) out.push({ target: workspaceTarget(c.organism_id, c.ws), named: c });
    else if (c.kind === 'app' && c.app && scope.kind === 'app') out.push({ target: appTarget(`${scope.ownerName}@${nodeId}`, c.app), named: c });
  }
  return out;
}

/**
 * Raise the containers of every register with a domain to the domain's floor. `dryRun` reads and
 * answers what it would do, writing nothing: the report uses it to list what is below its floor. A
 * container that several registers name is read once per call, and a dry run looks at no more than
 * FLOOR_CONTAINERS_MAX different ones and answers one `not-checked` for the rest.
 */
export async function applyDomainFloors(
  deps: { storage: ClassificationDeps['storage']; config: AimeatConfig }, scope: ComplianceScope,
  registers: readonly ComplianceRegister[], opts: { dryRun?: boolean; keeperName?: string } = {},
): Promise<FloorOutcome[]> {
  const out: FloorOutcome[] = [];
  const manages = managerLookup(deps.storage);
  type State = { policy: ClassificationPolicy; actor: LabelActor; rank: number; locked: boolean };
  const policies = new Map<string, Promise<ClassificationPolicy | null>>();
  // Null while classification is off for the scope.
  const policyOf = (at: string): Promise<ClassificationPolicy | null> => {
    let p = policies.get(at);
    if (!p) policies.set(at, p = classificationActiveFor(deps.storage, deps.config, at).then(on => (on ? policyFor(deps.storage, deps.config, at) : null)));
    return p;
  };
  const read = async (target: ContentLabelTarget, policy: ClassificationPolicy): Promise<State> => {
    const owner = ownerOfScope(target.scope);
    const actor: LabelActor = {
      principal: `system@${deps.config.nodeId}`, kind: 'rule',
      ownerGhii: owner ?? ownerGhiiOf(`system@${deps.config.nodeId}`), ownerName: owner ? localAccountOf(owner) : null,
    };
    const view = await readContentLabel(deps, actor, target);
    return { policy, actor, rank: labelById(policy, view.label)?.rank ?? -1, locked: view.locked };
  };
  const states = new Map<string, State | 'failed'>();
  const left = new Map<string, FloorOutcome>();
  for (const reg of registers) {
    if (!reg.containers?.length && !reg.domains?.length) continue;
    for (const { target, named, domains, inScope } of await containersInForce(scope, reg, deps.config.nodeId, manages, opts.keeperName)) {
      if (!domains.length) continue;
      const push = (floor: string, outcome: FloorOutcome['outcome']) => out.push({ register: reg.id, container: named, floor, outcome });
      const id = targetId(target);
      try {
        // Read nothing of a container the register may not move: its label state is not the writer's to see.
        if (!inScope) { push(domains.join(','), 'not-in-scope'); continue; }
        const policy = await policyOf(target.scope);
        if (!policy) { push(domains.join(','), 'off'); continue; }
        const floor = domainFloorOf(domains, policy);
        if (!floor) { push(domains.join(','), 'no-label'); continue; }
        if (opts.dryRun && !states.has(id) && states.size >= FLOOR_CONTAINERS_MAX) {
          left.set(id, { register: reg.id, container: named, floor, outcome: 'not-checked' });
          continue;
        }
        let state = states.get(id);
        if (!state) {
          // A container that cannot be read is not read again for the next register of the list.
          states.set(id, 'failed');
          states.set(id, state = await read(target, policy));
        }
        if (state === 'failed') { push(domains.join(','), 'failed'); continue; }
        const want = labelById(policy, floor)!;
        if (state.rank >= want.rank) { push(floor, 'held'); continue; }
        if (opts.dryRun) { push(floor, state.locked ? 'suggested' : 'raised'); continue; }
        const r = await setLabel(deps, state.actor, target, { label: floor, reason: `register ${reg.id}: data domain ${domains.join(', ')}` });
        if (r.applied) state.rank = want.rank;
        push(floor, r.applied ? 'raised' : 'suggested');
      } catch (err) {
        logger.warn('compliance: a register\'s data domain could not raise a container\'s label', { register: reg.id, container: named, error: String(err) });
        push(domains.join(','), 'failed');
      }
    }
  }
  const [first] = left.values();
  if (first) out.push({ ...first, count: left.size });
  return out;
}
