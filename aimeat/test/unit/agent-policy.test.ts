/**
 * @file test/unit/agent-policy.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The agent policy's pure rules (services/place/agent-policy.ts, services/place/gate-policy.ts):
 *   the strictest layer wins, a workspace only tightens its organism, the node's floor holds under
 *   both, each act waits at the level its risk names, and a change that lets AIs do more is a loosening.
 * @version-history
 *   v1.1.0 — 2026-12-24 — A change of structure waits only where somebody asked for it.
 *   v1.0.0 — 2026-12-03 — Initial (wish-organismin-ja-ty-tilan-agenttis-nn-t-ja-kysy-ennen-kuin-toim).
 */
import { describe, it, expect } from 'vitest';
import { mergeOrganismWorkspacePolicy, decideAgentAct, actOfKey, type AgentPolicyView, type AgentAct } from '../../src/services/place/agent-policy.js';
import { mergeWorkspaceGatePolicy } from '../../src/services/organism/operations/approvals.js';
import { loosensPolicy, stricterAutonomy, agentRulesFromManifest, DEFAULT_ALWAYS_GATE } from '../../src/services/place/gate-policy.js';
import { parseAgentPolicyInput, applyAgentPolicyInput } from '../../src/services/place/agent-policy-set.js';

const view = (over: Partial<AgentPolicyView>): AgentPolicyView => ({
    declared: true, place: {}, node: {}, alwaysAsk: [], rules: [], placeDeclared: true, ...over,
});
const holds = (v: AgentPolicyView) => (['write', 'publish', 'structure', 'delete', 'send', 'pay'] as AgentAct[]).filter(a => decideAgentAct(v, a).hold);

describe('a workspace only tightens its organism', () => {
    it('a stricter workspace level counts', () => {
        expect(mergeOrganismWorkspacePolicy({ autonomy: 'L4' }, { autonomy: 'L1' }).autonomy).toBe('L1');
    });
    it('a looser workspace level does not loosen the organism', () => {
        expect(mergeOrganismWorkspacePolicy({ autonomy: 'L1' }, { autonomy: 'L5' }).autonomy).toBe('L1');
        // The approval request's merge is the same rule: until 2026-12-03 it took the workspace's L5.
        expect(mergeWorkspaceGatePolicy({ autonomy: 'L1' }, { autonomy: 'L5' }).autonomy).toBe('L1');
    });
    it("a workspace's always-ask list is added to the organism's, an empty one removes nothing", () => {
        expect(mergeOrganismWorkspacePolicy({ alwaysGate: ['spend'] }, { alwaysGate: ['publish'] }).alwaysGate?.sort()).toEqual(['publish', 'spend']);
        expect(mergeOrganismWorkspacePolicy({ alwaysGate: ['spend'] }, { alwaysGate: [] }).alwaysGate).toEqual(['spend']);
        expect(mergeOrganismWorkspacePolicy({}, { alwaysGate: [] }).alwaysGate?.sort()).toEqual([...DEFAULT_ALWAYS_GATE].sort());
    });
    it('stricterAutonomy reads an absent side as no opinion', () => {
        expect(stricterAutonomy(undefined, 'L2')).toBe('L2');
        expect(stricterAutonomy('L3', 'L2')).toBe('L2');
    });
});

describe('each act waits at the level its risk names', () => {
    it('L1 holds every act, a draft too', () => {
        expect(holds(view({ place: { autonomy: 'L1', alwaysGate: [] } }))).toEqual(['write', 'publish', 'structure', 'delete', 'send', 'pay']);
    });
    it('L2 lets a draft through and holds publishing and up', () => {
        expect(holds(view({ place: { autonomy: 'L2', alwaysGate: [] } }))).toEqual(['publish', 'structure', 'delete', 'send', 'pay']);
    });
    it('L3 holds deleting, sending and paying', () => {
        expect(holds(view({ place: { autonomy: 'L3', alwaysGate: [] } }))).toEqual(['delete', 'send', 'pay']);
    });
    it('L5 with the default list still holds deleting, sending and paying, and never a change of structure', () => {
        expect(holds(view({ place: { autonomy: 'L5' } }))).toEqual(['delete', 'send', 'pay']);
        expect(holds(view({ place: { autonomy: 'L3' } }))).toEqual(['delete', 'send', 'pay']);
    });
    it('a change of structure waits where somebody put it on the list, by either name', () => {
        expect(holds(view({ place: { autonomy: 'L5', alwaysGate: ['structure'] } }))).toEqual(['structure']);
        expect(holds(view({ place: { autonomy: 'L5', alwaysGate: ['data-model-change'] } }))).toEqual(['structure']);
    });
    it('L5 with an emptied list holds nothing', () => {
        expect(holds(view({ place: { autonomy: 'L5', alwaysGate: [] } }))).toEqual([]);
    });
    it('a list may name an act by its own name', () => {
        expect(holds(view({ place: { autonomy: 'L5', alwaysGate: ['publish'] } }))).toEqual(['publish']);
    });
    it('an escalation always waits', () => {
        expect(decideAgentAct(view({ declared: false, placeDeclared: false }), 'escalate').hold).toBe(true);
    });
});

describe("the node's floor holds under the organism and the workspace", () => {
    it('a node level holds where the place set none', () => {
        expect(holds(view({ placeDeclared: false, node: { autonomy: 'L2' } }))).toEqual(['publish', 'structure', 'delete', 'send', 'pay']);
    });
    it('a node list alone holds only what it names', () => {
        expect(holds(view({ placeDeclared: false, node: { alwaysGate: ['send'] } }))).toEqual(['send']);
    });
    it('a looser place does not undo the node', () => {
        expect(holds(view({ place: { autonomy: 'L5', alwaysGate: [] }, node: { autonomy: 'L1' } }))).toEqual(['write', 'publish', 'structure', 'delete', 'send', 'pay']);
    });
});

describe('a change that lets AIs do more is a loosening', () => {
    it('a higher level loosens, a lower one does not', () => {
        expect(loosensPolicy({ autonomy: 'L2' }, { autonomy: 'L4' })).toBe(true);
        expect(loosensPolicy({ autonomy: 'L4' }, { autonomy: 'L2' })).toBe(false);
    });
    it('an act taken off the list loosens; one added does not', () => {
        expect(loosensPolicy({ alwaysGate: ['spend', 'send'] }, { alwaysGate: ['spend'] })).toBe(true);
        expect(loosensPolicy({ alwaysGate: ['spend'] }, { alwaysGate: ['spend', 'send'] })).toBe(false);
    });
    it('no policy reads as the defaults on both sides', () => {
        expect(loosensPolicy({}, { autonomy: 'L3' })).toBe(false);
        expect(loosensPolicy({}, { autonomy: 'L5' })).toBe(true);
        expect(loosensPolicy({}, { alwaysGate: [] })).toBe(true);
    });
});

describe('the act of a written key', () => {
    it('reads meta as structure, a draft as a write, any other key as a publish', () => {
        expect(actOfKey('organism.o1.w.ws1.meta.manifest', 'alice')).toBe('structure');
        expect(actOfKey('organism.o1.w.ws1.notes.n1.draft', 'alice')).toBe('write');
        expect(actOfKey('organism.o1.w.ws1.notes.n1.latest', 'alice')).toBe('publish');
        expect(actOfKey('organism.o1.shared.list', 'alice')).toBe('publish');
        expect(actOfKey('organism.o1.member.alice.notes', 'alice')).toBeNull();
        expect(actOfKey('notes.private', 'alice')).toBeNull();
    });
});

describe('the agent_policy input', () => {
    it('takes level, always_ask and rules, null removes, absent keeps', () => {
        const parsed = parseAgentPolicyInput({ level: 'L2', rules: [' Be brief. ', ''] });
        expect(parsed.ok).toBe(true);
        const next = applyAgentPolicyInput({ name: 'x', policy: { alwaysGate: ['spend'], agentAutonomy: 'L4' } }, (parsed as { ok: true; input: never }).input);
        expect(next).toEqual({ name: 'x', policy: { alwaysGate: ['spend'], agentAutonomy: 'L2', agentRules: ['Be brief.'] } });
        const removed = applyAgentPolicyInput(next, { level: null });
        expect((removed.policy as Record<string, unknown>).agentAutonomy).toBeUndefined();
    });
    it('refuses an unknown field, a wrong level and a bad list', () => {
        expect(parseAgentPolicyInput({ autonomy: 'L1' }).ok).toBe(false);
        expect(parseAgentPolicyInput({ level: 'L9' }).ok).toBe(false);
        expect(parseAgentPolicyInput({ always_ask: ['Spend money!'] }).ok).toBe(false);
        expect(parseAgentPolicyInput('L1').ok).toBe(false);
    });
    it('the stored rules are trimmed and bounded', () => {
        expect(agentRulesFromManifest({ policy: { agentRules: ['  a ', '', 7, 'b'] } })).toEqual(['a', 'b']);
    });
});
