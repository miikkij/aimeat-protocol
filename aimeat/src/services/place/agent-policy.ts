/**
 * @file src/services/place/agent-policy.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The agent policy of an organism and a workspace: which acts of an agent wait for a
 *   person first ("ask before you act"), and the written rules the agents working there are given.
 *
 *   THREE LAYERS, THE STRICTEST WINS.
 *     - The node (config agentPolicyLevel, agentPolicyAlwaysAsk, agentSystemPrinciples): binds every
 *       organism and workspace on it, and nothing below can loosen it.
 *     - The organism (its manifest's `policy`: agentAutonomy, alwaysGate, agentRules): the general rule.
 *     - The workspace (its manifest's `policy`, the same fields): the specific rule. It overrides the
 *       organism's only in the stricter direction: its level counts when it is stricter, its
 *       always-ask list is added to the organism's, and its rules are added after the organism's.
 *   An act waits when any layer says it waits. With no policy on the organism, the workspace and the
 *   node, nothing here holds anything, as before this file existed.
 *
 *   WHAT IT OVERRIDES. A permission word lets an agent attempt an act; this decides whether the act
 *   runs now or waits for a person, whatever the agent's scopes or the owner's "Allow always"
 *   (services/ai-standing/) say. Ruled by the developer on 2026-12-03
 *   (wish-organismin-ja-ty-tilan-agenttis-nn-t-ja-kysy-ennen-kuin-toim): every write by the level,
 *   draft write = low risk, publish and structure = medium, delete, send, pay = high.
 *
 *   WHO IS HELD. An AI agent (a GAII) that is not the person in person. A person's own act, an app
 *   grant, an ecosystem app and a call an app's extension action makes (caller.extension; the app's
 *   own rules decide those, services/place/fenced-space.ts) are not held here.
 *
 *   HOW IT WAITS. services/place/held-approval.ts: the first ask files a pending approval in the
 *   organism (action `agent-policy:<act>`) and is refused with AGENT_APPROVAL_REQUIRED and where it is
 *   decided; the agent's own person or an organism creator or admin approves it, and the same call
 *   then runs once. An agent's change that loosens a policy (a higher level, a class off the list)
 *   always waits, on every level: an AI that widens its own room is the autonomy escalation.
 *
 *   A CHANGE OF STRUCTURE WAITS ONLY WHERE A PERSON SAID SO: level L1 or L2, or `structure` (or
 *   `data-model-change`) in an always-ask list. The default list does not hold it (Jouni, 2026-12-24).
 * @structure AgentAct · AGENT_ACTS · AGENT_POLICY_ACTION_PREFIX · isAgentPolicyAction · actOfKey ·
 *   nodeAgentPolicy · mergeOrganismWorkspacePolicy · readAgentPolicy · decideAgentAct · agentActHold ·
 *   mayDecideAgentAct · AgentPolicyView · HeldTarget
 * @usage
 *   const held = await agentActHold(deps, caller, { orgId, wsId, act: 'write', parts: key, summary });
 *   if (held) → answer held.status with held.code, held.message and held.details
 * @version-history
 *   v1.5.1 — 2026-12-28 — agentActHold: a delete of the manifest that holds the place's policy is an
 *     escalation where a delete alone does not wait.
 *   v1.5.0 — 2026-12-24 — A change of structure is off the default always-ask list (gate-policy.ts).
 *   v1.4.0 — 2026-12-12 — agentActHold stores what a structure change does (`change`), for the approver
 *     (services/place/manifest-change.ts; wish-hyv-ksynt-pyynt-n-ytt-muutoksen-ja-kelpaa-vain-siihen).
 *   v1.3.0 — 2026-12-07 — HeldTarget names a delete's items or its whole workspace too
 *     (wish-poistopyynt-kertoo-mit-poistetaan).
 *   v1.2.0 — 2026-12-07 — agentActHold stores what a workspace act is about (`target`) and the
 *     requester's note on the approval, for the approver (services/organism/operations/approval-context.ts;
 *     wish-hyv-ksynt-pyynt-kertoo-mit-hyv-ksyt).
 *   v1.1.0 — 2026-12-03 — organismPolicySettings names the always-ask acts the settings page ticks
 *     (always_ask_effective, ask_acts), so L5 with every box off lets an agent act unasked.
 *   v1.0.0 — 2026-12-03 — Initial (wish-organismin-ja-ty-tilan-agenttis-nn-t-ja-kysy-ennen-kuin-toim).
 */
import type { Storage, PendingApprovalRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import {
    shouldGate, gatePolicyFromManifest, declaresPolicy, stricterAutonomy, agentRulesFromManifest, DEFAULT_ALWAYS_GATE,
    type GatePolicy, type Autonomy, type Risk,
} from './gate-policy.js';
import { readOrganismMetaValue } from './record-helpers.js';
import { readWorkspaceMetaRecord } from './meta-read.js';
import { isOwnerInPerson, parseGAII, localAccountOf } from '../../utils/gaii.js';
import { holdForApproval, type HeldRefusal } from './held-approval.js';
import type { ManifestChange } from './manifest-change.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** An act of an agent the policy decides on. */
export type AgentAct = 'write' | 'publish' | 'structure' | 'delete' | 'send' | 'pay' | 'escalate';

/**
 * Each act's risk (what the autonomy level compares) and the names an always-ask list may hold it
 * by: its own name and the always-gate classes it falls in (services/place/gate-policy.ts
 * DEFAULT_ALWAYS_GATE), so an organism's list `destructive` holds a delete as `delete` does.
 */
export const AGENT_ACTS: Record<AgentAct, { risk: Risk; names: readonly string[] }> = {
    write: { risk: 'low', names: ['write'] },
    publish: { risk: 'medium', names: ['publish'] },
    structure: { risk: 'medium', names: ['structure', 'data-model-change'] },
    delete: { risk: 'high', names: ['delete', 'destructive'] },
    send: { risk: 'high', names: ['send', 'egress', 'data-egress'] },
    pay: { risk: 'high', names: ['pay', 'spend', 'money'] },
    escalate: { risk: 'high', names: ['autonomy-escalation'] },
};

/** The action an approval this policy filed carries: `agent-policy:write` and so on. */
export const AGENT_POLICY_ACTION_PREFIX = 'agent-policy:';
export function isAgentPolicyAction(action: string): boolean { return action.startsWith(AGENT_POLICY_ACTION_PREFIX); }

/**
 * The act a write of `key` is: a workspace's or the organism's meta is its structure, a `.draft` is
 * a write, any other key is a publish (what members read as current). Null for a key outside the
 * organism namespace and for the caller's own member namespace, which is the member's own.
 */
export function actOfKey(key: string, callerOwner: string): AgentAct | null {
    const m = /^organism\.([^.]+)\.(.+)$/.exec(key);
    if (!m) return null;
    const rest = m[2];
    if (rest.startsWith(`member.${callerOwner}.`)) return null;
    const inWs = /^w\.[^.]+\.(.+)$/.exec(rest);
    const tail = inWs ? inWs[1] : rest;
    if (tail.startsWith('meta.')) return 'structure';
    if (key.endsWith('.draft')) return 'write';
    return 'publish';
}

/** The node's layer: its floor level and its always-ask list. */
export function nodeAgentPolicy(config: AimeatConfig): GatePolicy & { declared: boolean } {
    const level = /^L[1-5]$/.test(config.agentPolicyLevel ?? '') ? config.agentPolicyLevel as Autonomy : undefined;
    const list = (config.agentPolicyAlwaysAsk ?? []).filter(s => typeof s === 'string' && s.trim()).map(s => s.trim());
    return { ...(level ? { autonomy: level } : {}), ...(list.length ? { alwaysGate: list } : {}), declared: !!level || list.length > 0 };
}

/**
 * The organism's and the workspace's layers as one: the stricter level, and the workspace's list
 * added to the organism's (or to the default list when the organism names none). A workspace that
 * names no list keeps the organism's as it is. A workspace never loosens the organism.
 */
export function mergeOrganismWorkspacePolicy(org: GatePolicy, ws: GatePolicy): GatePolicy {
    const autonomy = stricterAutonomy(ws.autonomy, org.autonomy);
    const alwaysGate = ws.alwaysGate === undefined
        ? org.alwaysGate
        : [...new Set([...(org.alwaysGate ?? DEFAULT_ALWAYS_GATE), ...ws.alwaysGate])];
    return { ...(autonomy ? { autonomy } : {}), ...(alwaysGate ? { alwaysGate } : {}) };
}

/** The policy of a place as an agent reads it: what holds and which written rules it is given. */
export interface AgentPolicyView {
    /** True when the node, the organism or the workspace set a policy; false means nothing waits. */
    declared: boolean;
    /** The organism's and the workspace's layers merged (the node's is `node`). */
    place: GatePolicy;
    node: GatePolicy;
    /** The strictest level of all layers, and every act that always waits. For an agent to read. */
    level?: Autonomy;
    alwaysAsk: string[];
    /** The written rules, node first, then the organism's, then the workspace's. */
    rules: Array<{ source: 'node' | 'organism' | 'workspace'; text: string }>;
    placeDeclared: boolean;
}

/** Read the policy of organism `orgId`, and of its workspace `wsId` when one is named. */
export async function readAgentPolicy(deps: Deps, orgId: string, wsId?: string | null): Promise<AgentPolicyView> {
    const { storage, config } = deps;
    const orgManifest = await readOrganismMetaValue(storage, orgId, 'meta.manifest');
    const wsManifest = wsId ? (await readWorkspaceMetaRecord(storage, orgId, wsId, 'meta.manifest', config.nodeId))?.value : undefined;
    const orgPolicy = gatePolicyFromManifest(orgManifest);
    const wsPolicy = gatePolicyFromManifest(wsManifest);
    const node = nodeAgentPolicy(config);
    const placeDeclared = declaresPolicy(orgPolicy) || declaresPolicy(wsPolicy);
    const place = mergeOrganismWorkspacePolicy(orgPolicy, wsPolicy);
    const level = stricterAutonomy(node.autonomy, placeDeclared ? (place.autonomy ?? 'L3') : undefined);
    const alwaysAsk = [...new Set([...(placeDeclared ? (place.alwaysGate ?? DEFAULT_ALWAYS_GATE) : []), ...(node.alwaysGate ?? [])])];
    const rules = [
        ...(config.agentSystemPrinciples ?? []).filter(s => typeof s === 'string' && s.trim()).map(text => ({ source: 'node' as const, text: text.trim() })),
        ...agentRulesFromManifest(orgManifest).map(text => ({ source: 'organism' as const, text })),
        ...agentRulesFromManifest(wsManifest).map(text => ({ source: 'workspace' as const, text })),
    ];
    return {
        declared: placeDeclared || node.declared, place, node: { ...(node.autonomy ? { autonomy: node.autonomy } : {}), ...(node.alwaysGate ? { alwaysGate: node.alwaysGate } : {}) },
        ...(level ? { level } : {}), alwaysAsk, rules, placeDeclared,
    };
}

/** Whether `act` waits under one layer. A layer with no level reads as `fallback`. */
function layerHolds(act: AgentAct, policy: GatePolicy, fallback: Autonomy): string | null {
    const { risk, names } = AGENT_ACTS[act];
    const list = policy.alwaysGate ?? [];
    const named = names.find(n => list.includes(n));
    if (named) return `always_ask_${named}`;
    const d = shouldGate({ action: names[0], risk, policy: { autonomy: policy.autonomy ?? fallback, alwaysGate: [] } });
    return d.gate ? d.reason : null;
}

/**
 * Whether `act` waits for a person in this place, and why. An escalation always waits. Otherwise the
 * node's layer (no level reads as L5: only its list holds) and, when the organism or the workspace set
 * a policy, their merged layer (no level reads as the default L3, no list as the default always-gate
 * list), and the act waits when either says so.
 */
export function decideAgentAct(view: AgentPolicyView, act: AgentAct): { hold: boolean; reason: string } {
    if (act === 'escalate') return { hold: true, reason: 'autonomy_escalation' };
    const nodeReason = view.node.autonomy || view.node.alwaysGate ? layerHolds(act, view.node, 'L5') : null;
    if (nodeReason) return { hold: true, reason: `node_${nodeReason}` };
    if (view.placeDeclared) {
        const place = { ...view.place, alwaysGate: view.place.alwaysGate ?? DEFAULT_ALWAYS_GATE };
        const placeReason = layerHolds(act, place, 'L3');
        if (placeReason) return { hold: true, reason: placeReason };
    }
    return { hold: false, reason: 'allowed' };
}

/**
 * What a held act is about in its workspace, stored as `arguments.target`: one item's key without its
 * role suffix, a space's namespace with item ids, several items' keys with how many there are, or the
 * whole workspace (a delete of it).
 */
export type HeldTarget =
    | { key: string }
    | { namespace: string; ids: string[] }
    | { keys: string[]; count: number }
    | { workspace: true };

export interface AgentActCaller {
    principal: string;
    /**
     * The session's roles. Absent where a code path holds the agent's identity and no session (a
     * send or a payment the team gate checks): an agent's GAII is never the person in person.
     */
    roles?: readonly string[];
    /** Set only when an app's extension action makes the call: the app's own rules decide it. */
    extension?: string;
}

/**
 * Whether a delete of `keys` takes away the policy of the place itself: its manifest is one of them and
 * sets one. The place's rules go with the manifest, so this delete is an escalation where the delete
 * alone would not wait. A delete of the whole workspace or organism (`…*`) is not: no act is left there.
 */
async function deletesOwnPolicy(deps: Deps, orgId: string, wsId: string | null, keys: unknown): Promise<boolean> {
    const manifestKey = `organism.${orgId}.${wsId ? `w.${wsId}.` : ''}meta.manifest`;
    if (!Array.isArray(keys) || !keys.includes(manifestKey)) return false;
    const manifest = wsId
        ? (await readWorkspaceMetaRecord(deps.storage, orgId, wsId, 'meta.manifest', deps.config.nodeId))?.value
        : await readOrganismMetaValue(deps.storage, orgId, 'meta.manifest');
    return declaresPolicy(gatePolicyFromManifest(manifest));
}

/**
 * Null when this act may run now, else the refusal to answer (AGENT_APPROVAL_REQUIRED, or
 * AGENT_APPROVAL_DECLINED for a day after a person declined the same ask). Asked after the caller's
 * access was allowed and before anything is written. A delete's `parts` are the keys it deletes.
 */
export async function agentActHold(
    deps: Deps, caller: AgentActCaller,
    where: {
        orgId: string; wsId?: string | null; act: AgentAct; parts: unknown; summary: string;
        /**
         * What the act is about in the workspace, stored as `arguments.target` so the approval inbox
         * describes it to the approver (services/organism/operations/approval-context.ts): the item's key without
         * its role suffix, or a space's namespace with the item ids.
         */
        target?: HeldTarget;
        /** The requester's note to the approver, already checked (cleanApprovalNote). */
        note?: string;
        /**
         * What a structure change does to the manifest, by name (services/place/manifest-change.ts),
         * stored as `arguments.change`; the inbox shows it only to a reader who may read the place.
         */
        change?: ManifestChange;
    },
): Promise<HeldRefusal | null> {
    if (caller.roles && isOwnerInPerson({ roles: [...caller.roles] })) return null;
    if (caller.extension) return null;
    if (!parseGAII(caller.principal)) return null;
    const organism = await deps.storage.getOrganism(where.orgId);
    if (!organism || organism.archived) return null;
    const view = await readAgentPolicy(deps, where.orgId, where.wsId);
    if (!view.declared && where.act !== 'escalate') return null;
    const ws = where.wsId ?? null;
    let act = where.act;
    let decision = decideAgentAct(view, act);
    if (!decision.hold && act === 'delete' && await deletesOwnPolicy(deps, where.orgId, ws, where.parts)) {
        act = 'escalate';
        decision = decideAgentAct(view, act);
    }
    if (!decision.hold) return null;
    const place = ws ? 'workspace' : 'organism';
    const decideUrl = `/v1/profile?tab=organisms&org=${encodeURIComponent(where.orgId)}${ws ? `&ws=${encodeURIComponent(ws)}` : ''}`;
    const summary = where.summary.slice(0, 200);
    return holdForApproval(deps.storage, {
        orgId: where.orgId, principal: caller.principal, action: `${AGENT_POLICY_ACTION_PREFIX}${act}`,
        kind: act, parts: where.parts, summary: where.summary,
        // Stored as `admin` (an organism creator or admin); the agent's own person decides it as well
        // (mayDecideAgentAct, asked by the resolving route).
        approverRole: 'admin', decideUrl,
        extraArguments: {
            act, reason: decision.reason, ...(ws ? { ws } : {}), ...(ws && where.target ? { target: where.target } : {}),
            ...(where.change ? { change: where.change } : {}),
        },
        ...(where.note ? { note: where.note } : {}),
        extraDetails: { act, reason: decision.reason, ...(ws ? { ws } : {}), ...(view.level ? { level: view.level } : {}) },
        codes: { required: 'AGENT_APPROVAL_REQUIRED', declined: 'AGENT_APPROVAL_DECLINED' },
        words: {
            required: id => `This ${place} of "${organism.name}" asks a person to approve this before an AI does it: ${summary}. Approval ${id} waits at ${decideUrl}; your own person or an admin of the organism decides it. Tell the person; after the approval, make the same call again with the same input.`,
            declined: (id, note) => `A person declined this in "${organism.name}"${note ? `: ${note}` : ''} (approval ${id}). Tell the person; do not try it again today.`,
        },
    });
}

/** What an agent's read of an organism or a workspace tells it in the same answer. */
export const AGENT_POLICY_RULE = 'These are the AI rules of this place. Follow `rules` in everything you do here. The acts in `asks_first` wait for a person: the node holds them, files an approval and answers AGENT_APPROVAL_REQUIRED with where it is decided; tell your person, and after the approval make the same call again. `level` L1 holds every act, L2 publishing and structure changes and up, L3 deleting, sending and paying, L4 and L5 only the always-ask acts.';

/**
 * The `agent_policy` field of an organism's or a workspace's read, for an agent: present when the
 * node, the organism or the workspace set a policy or wrote a rule for this place, absent otherwise.
 * `asks_first` names the acts that wait here for this reader's agents.
 */
export async function agentPolicyFields(deps: Deps, orgId: string, wsId?: string | null): Promise<{ agent_policy?: Record<string, unknown> }> {
    const view = await readAgentPolicy(deps, orgId, wsId);
    const placeRules = view.rules.filter(r => r.source !== 'node');
    if (!view.declared && placeRules.length === 0) return {};
    const asksFirst = view.declared
        ? (Object.keys(AGENT_ACTS) as AgentAct[]).filter(a => a !== 'escalate' && decideAgentAct(view, a).hold)
        : [];
    return {
        agent_policy: {
            ...(view.level ? { level: view.level } : {}),
            asks_first: asksFirst,
            always_ask: view.alwaysAsk,
            rules: view.rules,
            rule: AGENT_POLICY_RULE,
        },
    };
}

/**
 * The organism's own layer as its settings page edits it: the level, the always-ask list and the rules
 * set on the organism (not merged with a workspace or the node), and the node's floor beside it so the
 * page can say what the node holds. For an active member's read of the organism.
 */
/** The acts the settings page offers as "always ask" boxes: the ones the default list holds. */
const ASK_ACTS: AgentAct[] = ['structure', 'delete', 'send', 'pay'];

export async function organismPolicySettings(deps: Deps, orgId: string): Promise<{ agent_policy_settings: Record<string, unknown> }> {
    const manifest = await readOrganismMetaValue(deps.storage, orgId, 'meta.manifest');
    const own = gatePolicyFromManifest(manifest);
    const node = nodeAgentPolicy(deps.config);
    const effective = own.alwaysGate ?? DEFAULT_ALWAYS_GATE;
    return {
        agent_policy_settings: {
            level: own.autonomy ?? null,
            always_ask: own.alwaysGate ?? null,
            always_ask_effective: effective,
            /** The names each act the page lets a person tick is listed under; an act is on when one of its names is in the list. */
            ask_acts: Object.fromEntries(ASK_ACTS.map(a => [a, { names: AGENT_ACTS[a].names, on: AGENT_ACTS[a].names.some(n => effective.includes(n)) }])),
            rules: agentRulesFromManifest(manifest),
            node_floor: { level: node.autonomy ?? null, always_ask: node.alwaysGate ?? [] },
        },
    };
}

/**
 * May this person decide an approval the agent policy filed? The agent's own person (the account
 * behind the approval's actor) and an organism creator or admin; never anyone else, and never an
 * agent (the resolving route takes a person in person only).
 */
export function mayDecideAgentAct(approval: Pick<PendingApprovalRecord, 'actor'>, deciderOwner: string, membershipRole: string | null): boolean {
    if (membershipRole === 'creator' || membershipRole === 'admin') return true;
    const actorAccount = localAccountOf(approval.actor);
    return !!membershipRole && !!actorAccount && actorAccount === deciderOwner;
}
