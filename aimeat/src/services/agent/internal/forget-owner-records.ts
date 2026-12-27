/**
 * @file src/services/agent/internal/forget-owner-records.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the owner's own records say about one agent outside the AI settings, removed with the
 *   agent (services/agents/remove-agent.ts). The AI settings are forget-ai-settings.ts.
 *
 *   These records are in the owner's namespace and name the agent by its name or its GAII, which is
 *   rebuilt from the name. An agent's removal does not reach them, so until 2026-12-22 a new agent of
 *   the same name had what the owner gave the removed one:
 *     - the skills linked to it: `agents.<n>.skills`
 *     - the workspace its finished work is shared to: `agent-workplace.<n>`
 *     - how much money it may spend in a day: `commerce.agent-limits`. What the agent bought is
 *       still held to it at a renewal (commerce/agent-purchase-limit.ts endPurchaseLimit)
 *     - which permissions it was seen using, which the offer to narrow `*` is made from: `scope-use.agents`
 *     - the content risk marks of the messages it was sent, which are deleted with it: `contentclass.risk`
 *     - the decision runs it started: `decide.runs.*`. They stay the owner's, marked as of a removed agent
 *   What it spent today (`commerce.agent-spend`) stays: it is what the money was used for, and the record
 *   starts over at the next day.
 * @structure forgetAgentOwnerRecords(storage, ownerGhii, agent)
 * @usage await forgetAgentOwnerRecords(storage, ownerGhiiOf(agent.gaii), agent);
 * @version-history
 *   v1.6.0 — 2026-12-24 — The purchase limit ends (endPurchaseLimit) and is no longer taken out: what the
 *     agent bought stopped renewing (security review portion 34, F-8d8224d48c).
 *   v1.5.0 — 2026-12-23 — The decision runs it started (security review portion 42, F-b9de6a9a78).
 *   v1.4.0 — 2026-12-23 — The marks of its messages: they stayed in the owner's list of marked content with
 *     no message behind them (security review portion 41).
 *   v1.3.0 — 2026-12-22 — The steps have the names of clearing.ts REMOVAL_STEPS (security review portion 31, round 11).
 *   v1.2.0 — 2026-12-22 — Takes how far the clearing reaches (clearing.ts; security review portion 31, round 10).
 *   v1.1.0 — 2026-12-22 — Answers the keys it could not clear, so the next start tries again.
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, the search after F-a5a5de40fe).
 */
import type { AgentRecord, Storage } from '../../../storage/interface.js';
import { endPurchaseLimit } from '../../../commerce/agent-purchase-limit.js';
import { isValidAgentName } from '../../../utils/gaii.js';
import { isObj } from '../../ai/provider-common.js';
import { dropPersonRiskPrefix } from '../../content-risk/risk-keys.js';
import { forgetToolLimitNotice } from '../../crews/tool-limit-notice.js';
import { forgetRunsOf } from '../../decide/run-store.js';
import { deleteFrom, updateRecord, UNCHANGED } from '../../record-cas.js';
import { flushScopeUse, SCOPE_USE_KEY } from '../../scope/use.js';
import { agentSkillsKey } from '../../skill/agent-link-records.js';
import { clearStep, type ClearingScope, type RemovalStep } from '../../agent-record/clearing.js';
import { workplaceKey } from '../ties.js';

/** Remove them, as far as `scope` reaches (clearing.ts). One that fails does not keep the others: answers the steps left open. */
export async function forgetAgentOwnerRecords(
  storage: Storage, ownerGhii: string, agent: Pick<AgentRecord, 'name' | 'gaii'>, scope: ClearingScope = {},
): Promise<RemovalStep[]> {
  if (!isValidAgentName(agent.name)) return [];
  const left: RemovalStep[] = [];
  const step = (what: RemovalStep, run: () => Promise<unknown>) => clearStep(scope, left, what, run, { agent: agent.gaii });
  await step('skill links', () => deleteFrom(storage, ownerGhii, agentSkillsKey(agent.name), scope.before));
  await step('workplace', () => deleteFrom(storage, ownerGhii, workplaceKey(agent.name), scope.before));

  /** Take `entry` out of the map `field` of a record that holds every agent's. */
  const takeOut = (key: string, field: string, entry: string) => updateRecord<Record<string, unknown> | null>(
    storage, ownerGhii, key, v => (isObj(v) ? v : null), cur => {
      const map = cur?.[field];
      if (!isObj(map) || !Object.hasOwn(map, entry)) return UNCHANGED;
      const { [entry]: _gone, ...rest } = map;
      void _gone;
      return { ...cur, [field]: rest };
    }, { tag: 'agent-removed', visibility: stored => stored?.visibility ?? 'private', tags: stored => stored?.tags ?? [] });
  await step('purchase limit', () => endPurchaseLimit(storage, ownerGhii, agent.gaii));
  await step('scope use', async () => {
    // The words noted before the removal are written first, so no later flush writes them after this.
    await flushScopeUse(storage);
    await takeOut(SCOPE_USE_KEY, 'agents', agent.name);
  });
  await step('tool limit notice', () => forgetToolLimitNotice(storage, ownerGhii, agent.name));
  await step('message marks', () => dropPersonRiskPrefix(storage, ownerGhii, `agent-message:${agent.gaii}:`, scope.before));
  await step('decision runs', () => forgetRunsOf(storage, ownerGhii, agent.gaii, scope.before));
  return left;
}
