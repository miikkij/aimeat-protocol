/**
 * @file src/services/workflow/internal/fresh-clear.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description `fresh`: at the start of a run, delete what the workflow produced in the run before, so a
 *   step that skips existing work makes it again. Moved out of engine-steps.ts, which held it until
 *   2026-12-23, when it got the rules below (security review portion 39, F-540bfd58ab, F-51baf01685).
 *
 *   WHOSE DELETE IT IS. Every record goes through the shared delete (services/memory-bin/bin.ts): the bin with
 *   its grace window, the keys no delete by key removes, the organism's rules and the owner's open pages.
 *   Until then the engine called the storage, for any key an output check named, whoever had saved the
 *   workflow. Now:
 *     - The owner in person, and a principal that holds memory:delete (and memory:write-as-owner, for an
 *       agent), clears every copy in the account, as before. The start asked it (step-authority.ts).
 *     - Without them, a key a step of the workflow writes is cleared where the step writes it, as the writer
 *       (step-write.ts), and what a step's agent declares as its output is cleared in the agent's own
 *       records, and the one deliverable in the owner's when the agent may write as the owner.
 *   A key the node reads and trusts (utils/reserved-keys.ts) stays for anyone but the owner in person who
 *   does not hold memory:write-reserved, as on the delete route.
 *
 *   A refused delete is logged and the run goes on, as a delete that failed always did.
 * @structure clearRunOutputs(deps, ownerGhii, run)
 * @usage if (run.defSnapshot.fresh) await clearRunOutputs(deps, ownerGhii, run);   // engine.ts startRun, once
 * @version-history
 *   v1.0.1 -- 2026-12-23 -- An AI function's run deletes as stepWriter answers, with no rule of its own here;
 *     runActor is renamed clearingActor (coherence review, portion 39, C2 and remark 4).
 *   v1.0.0 -- 2026-12-23 -- Moved from engine-steps.ts clearRunOutputs, with the permission of each delete.
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, MemoryRecord } from '../../../storage/interface.js';
import type { WorkflowRun } from '../../../models/workflow-schemas.js';
import { buildGAII, localAccountName } from '../../../utils/gaii.js';
import { isReservedServerKey } from '../../../utils/reserved-keys.js';
import { scopeIsCovered, WRITE_AS_OWNER_SCOPE, WRITE_RESERVED_SCOPE } from '../../../utils/scope-coverage.js';
import { logger } from '../../../utils/logger.js';
import { agentSessionCaller } from '../../caller-context.js';
import { deleteMemoryRecord } from '../../memory-bin/bin.js';
import { listOwnerScopeMemory, getOwnerScopeMemory } from '../../owner-scope/memory.js';
import { collectSignalKeys } from '../../workflow-authority/signal-keys.js';
import { stepOutputKey, keyTarget, type KeyTarget } from '../../workflow-authority/fresh-keys.js';
import { missingFreshScopes } from '../../workflow-authority/step-authority.js';
import { stepWriter } from '../step-write.js';

interface Deps { storage: Storage; config: AimeatConfig }
/** Who a delete is made as. */
interface Actor { principal: string; roles: string[]; scopes: string[] }

/** Who the run deletes as: the writer of its steps' answers (step-write.ts); `person` is the owner in person. */
async function clearingActor(storage: Storage, ownerGhii: string, run: WorkflowRun): Promise<Actor & { person: boolean }> {
  const p = run.principal;
  const w = await stepWriter(storage, ownerGhii, run);
  return { principal: w.principal, roles: w.roles, scopes: w.scopes, person: !p || (p.kind === 'owner' && !p.scopes) };
}

/** Each key the workflow produces, with the agents whose offer declares it (none for a key the author or a step names). */
function producedKeys(run: WorkflowRun): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const r of run.resolved ?? []) {
    const outs = new Set(collectSignalKeys(r.success_signal));
    // A record a step reads as its input is no output of that step.
    for (const inKey of collectSignalKeys(r.required_to_function)) outs.delete(inKey);
    if (r.deliverableKey) outs.add(r.deliverableKey);
    const authored = new Set(collectSignalKeys(run.defSnapshot.steps.find(s => s.id === r.stepId)?.success_signal));
    for (const k of outs) {
      const agents = out.get(k) ?? new Set<string>();
      if (k === r.deliverableKey || !authored.has(k)) for (const a of r.agents ?? []) agents.add(a);
      out.set(k, agents);
    }
  }
  return out;
}

/**
 * Delete every key the workflow PRODUCES, once, before any step is dispatched: the union over steps of the
 * output check's keys (minus the step's own inputs) and the deliverable. Once up front and not per step:
 * parallel steps that share an output namespace would otherwise delete each other's new output. A record that
 * is only read, and produced by no step, is kept.
 */
export async function clearRunOutputs(deps: Deps, ownerGhii: string, run: WorkflowRun): Promise<void> {
  const produced = producedKeys(run);
  if (produced.size === 0) return;
  const { storage, config } = deps;
  const ownerName = localAccountName(ownerGhii);
  const actor = await clearingActor(storage, ownerGhii, run);
  // The start asked these words already; a run that lost one since clears only what its steps produce.
  const whole = actor.person || missingFreshScopes(actor).length === 0;
  const written = new Set(run.defSnapshot.steps.map(stepOutputKey).filter((k): k is string => !!k));
  let cleared = 0;

  const remove = async (as: Actor, person: boolean, rec: Pick<MemoryRecord, 'key' | 'ownerGaii'>): Promise<void> => {
    if (!person && isReservedServerKey(rec.key) && !as.scopes.includes(WRITE_RESERVED_SCOPE)) {
      logger.warn('workflow fresh: a key this node reads and trusts is not cleared for this principal', { workflowId: run.workflowId, key: rec.key, principal: as.principal });
      return;
    }
    const out = await deleteMemoryRecord({ storage, config }, {
      caller: as.principal, ownerName, key: rec.key, holder: rec.ownerGaii, roles: as.roles, scopes: as.scopes,
    });
    if (out.ok) cleared++;
    else logger.warn('workflow fresh: a record was not cleared', { workflowId: run.workflowId, key: rec.key, holder: rec.ownerGaii, code: out.code, error: out.message });
  };
  const inAccount = async (t: KeyTarget): Promise<MemoryRecord[]> => {
    if (t.exact === undefined) return (await listOwnerScopeMemory(storage, config.nodeId, ownerName, { prefix: t.head })).filter(r => t.test(r.key));
    const rec = await getOwnerScopeMemory(storage, config.nodeId, ownerName, t.exact);
    return rec ? [rec] : [];
  };
  const inHolder = async (holder: string, t: KeyTarget): Promise<MemoryRecord[]> => {
    if (t.exact === undefined) return (await storage.listMemory(holder, { prefix: t.head })).filter(r => t.test(r.key));
    const rec = await storage.getMemory(holder, t.exact);
    return rec ? [rec] : [];
  };
  /** What a step's agent produced: its own records, and the one deliverable it writes as the owner. */
  const clearAgentOutput = async (name: string, t: KeyTarget): Promise<void> => {
    const gaii = buildGAII(name, ownerName, config.nodeId);
    const agent = await storage.getAgent(gaii);
    if (!agent) return;
    const as: Actor = agentSessionCaller(gaii, ownerName, agent.defaultScopes ?? [], config.nodeId, storage).principalView;
    for (const rec of await inHolder(gaii, t)) await remove(as, false, rec);
    if (t.exact === undefined || !scopeIsCovered(as.scopes, WRITE_AS_OWNER_SCOPE)) return;
    for (const rec of await inHolder(ownerGhii, t)) await remove(as, false, rec);
  };

  for (const [tmpl, agents] of produced) {
    const target = keyTarget(tmpl, run.vars, run.keyPrefix ?? '');
    try {
      if (whole) {
        for (const rec of await inAccount(target)) await remove(actor, actor.person, rec);
      } else if (written.has(tmpl) && target.exact !== undefined) {
        // Where the step writes it, as the step writes it: an organism's key as the run's principal, any other as the owner.
        const as = target.exact.startsWith('organism.') ? actor : { principal: ownerGhii, roles: ['owner'], scopes: [] };
        for (const rec of await inHolder(ownerGhii, target)) await remove(as, false, rec);
      } else if (agents.size > 0) {
        for (const name of agents) await clearAgentOutput(name, target);
      } else {
        logger.warn('workflow fresh: the run no longer holds the permission to clear this key', { workflowId: run.workflowId, key: tmpl, principal: actor.principal });
      }
    } catch (err) {
      logger.warn('fresh clearRunOutputs failed', { workflowId: run.workflowId, key: tmpl, error: String(err) });
    }
  }
  if (cleared) logger.info(`workflow ${run.workflowId} run ${run.runId}: fresh cleared ${cleared} prior-run output key(s)`);
}
