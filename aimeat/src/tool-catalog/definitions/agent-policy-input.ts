/**
 * @file src/tool-catalog/definitions/agent-policy-input.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The `agent_policy` input field of aimeat_organism_update and aimeat_workspace_update:
 *   the AI rules of an organism or a workspace (services/organism/agent-policy-set.ts validates it).
 * @structure AGENT_POLICY_ZOD · AGENT_POLICY_FIELD_DESCRIPTION
 * @usage agent_policy: { type: 'object', description: AGENT_POLICY_FIELD_DESCRIPTION('workspace'), zod: AGENT_POLICY_ZOD }
 * @version-history
 *   v1.2.0 — 2026-12-24 — The default list no longer holds a structure change.
 *   v1.1.0 — 2026-12-03 — Says what the default list holds and how an organism frees every act.
 *   v1.0.0 — 2026-12-03 — Initial (wish-organismin-ja-ty-tilan-agenttis-nn-t-ja-kysy-ennen-kuin-toim).
 */
import { z } from 'zod';

export const AGENT_POLICY_ZOD = z.object({
    level: z.enum(['L1', 'L2', 'L3', 'L4', 'L5']).nullable().optional(),
    always_ask: z.array(z.string().max(60)).max(30).nullable().optional(),
    rules: z.array(z.string().max(1000)).max(50).nullable().optional(),
}).strict();

export const AGENT_POLICY_FIELD_DESCRIPTION = (place: 'organism' | 'workspace'): string =>
    `The AI rules of this ${place}: { level, always_ask, rules }, each optional; a field left out keeps its value and null removes it. `
    + "level L1 to L5: which acts of an agent wait for a person first. L1 = every act; L2 = publishing, structure changes and higher; L3 (the default) = deleting, sending and paying; L4 and L5 = only the always_ask acts. "
    + 'always_ask: acts that always wait whatever the level: write, publish, structure, delete, send, pay, or the classes destructive, egress, data-egress, spend, money, data-model-change, external-release; null = the default list, which holds delete, send and pay. A structure change (spaces, fields, objectives) is not on it: add structure only when the person asks to approve those. '
    + (place === 'organism'
        ? 'Every act free: { level: "L5", always_ask: [] }; nothing then waits for a person. '
        : "A workspace's list is added to the organism's, so an empty list here frees nothing; set the organism's. ")
    + 'rules: written instructions every agent working here gets, one sentence each. '
    + (place === 'workspace'
        ? "A workspace's rules only tighten its organism's: its level counts when it is stricter, its always_ask list and its rules are added to the organism's. "
        : "The organism's rules hold in every workspace of it; a workspace may add to them and never loosen them. ")
    + 'The node may set a floor of its own that nothing loosens. A change that loosens the rules, sent by an agent, always waits for a person (AGENT_APPROVAL_REQUIRED, with where it is decided).';
