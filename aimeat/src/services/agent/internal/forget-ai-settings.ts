/**
 * @file src/services/agent/internal/forget-ai-settings.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Everything the owner's AI settings hold about one agent, removed with the agent
 *   (services/agents/remove-agent.ts).
 *
 *   The owner's AI settings name an agent by its bare name in several records of the owner's own
 *   namespace, which an agent's removal does not reach. Until 2026-12-22 they stayed, so a new agent
 *   of the same name paid with the removed one's keys and used its model, its cap and its gate
 *   (security review portion 31, F-a5a5de40fe, coherence Q3).
 *
 *   THE LIST IS HERE AND NOWHERE ELSE. A new setting per agent adds its line here:
 *     - its keys: `openrouter.apikey.agent.<n>`, `decide.apikey.agent.<n>`, `ai.apikey.agent.<n>.*`
 *     - its providers and its text model: `ai.routing.agent.<n>`
 *     - the model the owner chose for its crew: `crews.llm.<n>` (services/crews/menu.ts)
 *     - its daily cap: `openrouter.settings`.agent_quotas
 *     - its own model list: `ai.policy.models`.agents
 *     - its decision provider: `decide.provider-choice`.agents
 *     - its gate: `decide.agents`.agents
 *     - its exemptions from the generation rules: `ai.policy.gen-rules`.exceptions
 *
 *   What an agent spent stays in the usage records: it is history, not a setting. What the owner set for
 *   it outside the AI settings goes in forget-owner-records.ts.
 * @structure forgetAgentAiSettings(storage, ownerGhii, agent)
 * @usage await forgetAgentAiSettings(storage, ownerGhiiOf(agent.gaii), agent.name);
 * @version-history
 *   v1.4.0 — 2026-12-22 — The steps have the names of clearing.ts REMOVAL_STEPS (security review portion 31, round 11).
 *   v1.3.0 — 2026-12-22 — Takes how far the clearing reaches (clearing.ts; security review portion 31, round 10).
 *   v1.2.0 — 2026-12-22 — Answers the keys it could not clear, so the next start tries again.
 *   v1.1.0 — 2026-12-22 — The model of its crew goes too (change prover, 2026-12-22).
 *   v1.0.1 — 2026-12-22 — The policy gets a new `updatedAt` when an agent's list leaves it, so a page that
 *     read it before does not save the list back (security review portion 31).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, F-a5a5de40fe).
 */
import type { Storage } from '../../../storage/interface.js';
import { isValidAgentName } from '../../../utils/gaii.js';
import { GEN_RULES_KEY } from '../../ai-provenance/arrival-rules.js';
import { AGENT_KEY_PREFIX } from '../../ai/key-binding.js';
import { POLICY_KEY } from '../../ai/policy-store.js';
import { agentRoutingKey } from '../../ai/routing.js';
import { LLM_DEFAULT_KEY, llmKeyFor } from '../../crews/menu.js';
import { DECIDE_AGENTS_RECORD } from '../../decide/gate.js';
import { PROVIDER_CHOICE_RECORD } from '../../decide/providers.js';
import { emitChange } from '../../event-bus.js';
import { updatePrivateRecord } from '../../record/private-record.js';
import { deleteFrom, UNCHANGED } from '../../record-cas.js';
import { agentKeyRecord } from '../../ai/agent-keys.js';
import { clearStep, type ClearingScope, type RemovalStep } from '../../agent-record/clearing.js';

/** The records that hold every agent's setting in one map, and the field the map is in. */
const SHARED: ReadonlyArray<readonly [what: RemovalStep, key: string, field: string]> = [
  ['ai quota', 'openrouter.settings', 'agent_quotas'],
  ['model policy', POLICY_KEY, 'agents'],
  ['decision provider', PROVIDER_CHOICE_RECORD, 'agents'],
  ['decision gate', DECIDE_AGENTS_RECORD, 'agents'],
];

/**
 * Remove the agent's AI keys and settings from its owner's records, as far as `scope` reaches
 * (clearing.ts). One record that could not be written does not keep the others: answers the steps left open.
 */
export async function forgetAgentAiSettings(storage: Storage, ownerGhii: string, agent: string, scope: ClearingScope = {}): Promise<RemovalStep[]> {
  if (!isValidAgentName(agent)) return [];
  const left: RemovalStep[] = [];
  const step = (what: RemovalStep, run: () => Promise<unknown>) => clearStep(scope, left, what, run, { agent, owner: ownerGhii });
  const own: [RemovalStep, string][] = [
    ['openrouter key', agentKeyRecord('openrouter', agent)], ['decide key', agentKeyRecord('decide', agent)], ['ai routing', agentRoutingKey(agent)],
  ];
  // The keys a listing finds are one step under the prefix, so a retry of it lists them again.
  await step('ai keys', async () => {
    const found = await storage.listMemoryMeta(ownerGhii, { prefix: `${AGENT_KEY_PREFIX}${agent}.` });
    const done = await Promise.allSettled(found.map(m => deleteFrom(storage, ownerGhii, m.key, scope.before)));
    const failed = done.find(d => d.status === 'rejected');
    if (failed) throw failed.reason;
  });
  for (const [what, key] of own) await step(what, () => deleteFrom(storage, ownerGhii, key, scope.before));
  await step('crew model', async () => {
    // An agent named `default` has the key of the owner's choice for every agent, which stays.
    if (llmKeyFor(agent) !== LLM_DEFAULT_KEY) await deleteFrom(storage, ownerGhii, llmKeyFor(agent), scope.before);
  });
  for (const [what, key, field] of SHARED) {
    await step(what, () => updatePrivateRecord(storage, ownerGhii, key, cur => {
      const map = cur?.[field];
      if (!cur || !map || typeof map !== 'object' || Array.isArray(map) || !Object.hasOwn(map, agent)) return UNCHANGED;
      const { [agent]: _gone, ...rest } = map as Record<string, unknown>;
      void _gone;
      // A changed policy has a new time: a page that read the old one must not put the list back
      // (policy-store.ts ifUpdatedAt).
      return { ...cur, [field]: rest, ...(typeof cur.updatedAt === 'string' ? { updatedAt: new Date().toISOString() } : {}) };
    }, stored => stored?.tags ?? ['ai', 'settings']));
  }
  await step('generation rules', () => updatePrivateRecord(storage, ownerGhii, GEN_RULES_KEY, cur => {
    if (!cur || !Array.isArray(cur.exceptions)) return UNCHANGED;
    const kept = cur.exceptions.filter(e => (e as { agent?: unknown } | null)?.agent !== agent);
    return kept.length === cur.exceptions.length ? UNCHANGED : { ...cur, exceptions: kept };
  }, stored => stored?.tags ?? ['ai', 'policy', 'gen-rules']));
  emitChange('ai-providers', ownerGhii);
  return left;
}
