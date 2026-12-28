/**
 * @file gate-policy.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The CONFIG half of the gate primitive (the gate ENGINE is the routes + storage).
 *   Decides whether a requested action must pause for human approval (a PendingApproval) or may
 *   auto-run with an audit row — driven entirely by data (the manifest's `policy`), never code.
 *   Default posture follows research #3: gate only consequential actions; everything else
 *   auto-runs. So "I don't want gates" = raise autonomy / set rule:'auto'; the only firm floor is
 *   `alwaysGate` (irreversible/expensive classes).
 * @structure
 *   - DEFAULT_ALWAYS_GATE — the safety floor when a manifest declares none
 *   - gatePolicyFromManifest() — pull { autonomy, alwaysGate } out of a manifest's policy
 *   - shouldGate() — pure decision: { gate, reason }
 *   - approverRoleFor() — who may resolve a requested approval, held to the default for a caller
 *     not in person unless a manifest flow gate it names says otherwise
 * @usage
 *   import { shouldGate, gatePolicyFromManifest } from './gate-policy.js';
 *   const d = shouldGate({ action, risk, rule, policy: gatePolicyFromManifest(manifest) });
 *   if (d.gate) { ...create PendingApproval... } else { ...auto-approve + audit... }
 * @version-history
 *   v1.4.1 -- 2026-12-28 -- loosensPolicy: a policy removed whole is a loosening, whatever its level was,
 *     because a place with none holds nothing (declaresPolicy, shared with agent-policy.ts).
 *   v1.4.0 -- 2026-12-24 -- DEFAULT_ALWAYS_GATE no longer holds data-model-change: an agent's change of
 *     structure waits only where a person turned that rule on.
 *   v1.3.0 -- 2026-12-03 -- stricterAutonomy, loosensPolicy and agentRulesFromManifest for the agent
 *     policy of an organism and a workspace (services/place/agent-policy.ts): a workspace and the
 *     node only tighten, and an agent's change that loosens a policy waits for a person.
 *   v1.2.0 -- 2026-11-13 -- approverRoleFor: an approval's approverRole from a caller that is not the
 *     person in person is held to the default, as its risk is, unless a manifest flow gate it names
 *     sets the role (structure programme 2026-11, unit 7).
 *   v1.1.0 -- 2026-09-06 -- rule:'approve' is honoured. It was in the declared union and read
 *     nowhere, so a caller asking to be gated was auto-run instead.
 *   v1.0.0 -- 2026-06-07 -- Phase 4: gate decision (alwaysGate floor + autonomy L1–L5 × risk).
 */

export type Autonomy = 'L1' | 'L2' | 'L3' | 'L4' | 'L5';
export type Risk = 'low' | 'medium' | 'high';

/**
 * Action classes that ALWAYS gate regardless of autonomy (research #3 "always-gate") when a policy is
 * set and names no list of its own: data egress / external release, money/spend, irreversible/
 * destructive, and autonomy escalation. A manifest can override the list via `policy.alwaysGate`
 * (including emptying it to opt out).
 *
 * A change of structure (`data-model-change`) is not in it: it waits only where a person asked for it,
 * by naming it in the list or by setting level L1 or L2 (Jouni, 2026-12-24).
 */
export const DEFAULT_ALWAYS_GATE = [
  'external-release',
  'data-egress',
  'egress',
  'spend',
  'money',
  'destructive',
  'autonomy-escalation',
];

/**
 * Per-autonomy risk threshold: gate an action whose risk is AT OR ABOVE this level. `null` = never
 * gate on autonomy grounds (the floor still applies). Default level is L3 (the dashboard default
 * "Consultant"). L1 = gate everything; L5 = gate nothing but the floor.
 */
const GATE_AT_OR_ABOVE: Record<Autonomy, Risk | null> = {
  L1: 'low',     // gate ≥ low  → everything
  L2: 'medium',  // gate ≥ medium
  L3: 'high',    // gate ≥ high
  L4: null,      // auto all (except floor)
  L5: null,      // auto all (except floor)
};

function riskRank(r: Risk): number {
  return r === 'low' ? 1 : r === 'medium' ? 2 : 3;
}

/**
 * The lowest risk a caller may claim ABOUT ITS OWN ACTION. It is the value an absent `risk` has
 * always carried, so a caller that says nothing and a caller that says `low` are now treated alike,
 * and neither is treated worse than the old default.
 */
const SELF_DECLARED_FLOOR: Risk = 'medium';

export interface GatePolicy {
  autonomy?: Autonomy;     // manifest.policy.agentAutonomy
  alwaysGate?: string[];   // manifest.policy.alwaysGate (replaces the default floor when present)
}

const AUTONOMY_RANK: Record<Autonomy, number> = { L1: 1, L2: 2, L3: 3, L4: 4, L5: 5 };

/** The stricter of two autonomy levels (L1 is the strictest); undefined when neither is set. */
export function stricterAutonomy(a?: Autonomy, b?: Autonomy): Autonomy | undefined {
  if (!a) return b;
  if (!b) return a;
  return AUTONOMY_RANK[a] <= AUTONOMY_RANK[b] ? a : b;
}

/**
 * True when a policy is set at all: a level or a list. Without either, a place holds no act of an agent
 * (services/place/agent-policy.ts), so the default L3 and the default list apply only to a set policy.
 */
export function declaresPolicy(p: GatePolicy): boolean {
  return p.autonomy !== undefined || p.alwaysGate !== undefined;
}

/**
 * True when `after` lets an agent do more than `before`: a set policy removed whole, a higher autonomy
 * level, or a class taken off the always-gate list. Between two set policies an absent level reads as
 * the default L3 and an absent list as the default floor, the values shouldGate takes for them.
 * Changing this is the autonomy escalation the floor names, so an agent's change of a policy in this
 * direction always waits for a person (services/place/agent-policy.ts).
 */
export function loosensPolicy(before: GatePolicy, after: GatePolicy): boolean {
  if (declaresPolicy(before) && !declaresPolicy(after)) return true;
  if (AUTONOMY_RANK[after.autonomy ?? 'L3'] > AUTONOMY_RANK[before.autonomy ?? 'L3']) return true;
  const kept = new Set(after.alwaysGate ?? DEFAULT_ALWAYS_GATE);
  return (before.alwaysGate ?? DEFAULT_ALWAYS_GATE).some(c => !kept.has(c));
}

/** The longest written agent rule kept, and how many one manifest keeps. */
export const AGENT_RULE_MAX_CHARS = 1000;
export const AGENT_RULES_MAX = 50;

/**
 * The written rules a manifest gives the agents that work under it (`policy.agentRules`): plain
 * sentences, trimmed, empty ones dropped, each cut to AGENT_RULE_MAX_CHARS and at most AGENT_RULES_MAX.
 */
export function agentRulesFromManifest(manifest: unknown): string[] {
  const policy = (manifest as { policy?: Record<string, unknown> } | null | undefined)?.policy;
  const raw = policy && typeof policy === 'object' ? policy.agentRules : undefined;
  if (!Array.isArray(raw)) return [];
  return raw.filter((x): x is string => typeof x === 'string')
    .map(s => s.trim()).filter(Boolean)
    .map(s => s.slice(0, AGENT_RULE_MAX_CHARS)).slice(0, AGENT_RULES_MAX);
}

/** Extract the gate policy from a manifest value (safe on partial/absent manifests). */
export function gatePolicyFromManifest(manifest: unknown): GatePolicy {
  const policy = (manifest as { policy?: Record<string, unknown> } | null | undefined)?.policy;
  if (!policy || typeof policy !== 'object') return {};
  const autonomy = typeof policy.agentAutonomy === 'string' && /^L[1-5]$/.test(policy.agentAutonomy)
    ? policy.agentAutonomy as Autonomy : undefined;
  const alwaysGate = Array.isArray(policy.alwaysGate)
    ? (policy.alwaysGate as unknown[]).filter((x): x is string => typeof x === 'string') : undefined;
  return { ...(autonomy ? { autonomy } : {}), ...(alwaysGate ? { alwaysGate } : {}) };
}

/**
 * Decide whether an action must be gated. Precedence:
 *   1. action ∈ alwaysGate  → gate (the safety floor; wins over everything).
 *   2. rule === 'approve'   → gate (the caller asking for review; cannot be undone by autonomy).
 *   3. autonomy × risk      → gate if risk ≥ the level's threshold. THE OWNER'S SETTING, and it
 *                             outranks the caller's `rule`.
 *   4. rule === 'auto'      → auto, where step 3 already allowed it. Recorded in the reason so an
 *                             audit can see the caller asked; it no longer decides anything.
 *
 * WHOSE VALUE IS WHOSE, which is the whole of it. `policy` comes from the organism's manifest and
 * belongs to the OWNER. `rule` arrives on `req.body` (routes/organisms/gates.ts) and belongs to the
 * CALLER — the agent. Until 2026-09-07 step 4 was evaluated third, before autonomy was read at all,
 * so an organism set to L1 — whose own table says `gate ≥ low → everything` — passed any action
 * outside the eight-name floor the moment a caller sent `rule: 'auto'`, and recorded it as
 * `decidedBy: 'system'`. A policy the party it constrains can opt out of is not a policy; it is the
 * shape invariant 15 names, a permission word that is not enforced on every door.
 *
 * The previous note here argued that step 1 makes this safe. It is right about the floor and silent
 * about the case: the floor is eight named actions, and L1 promises all of them and everything else.
 * Either L1 means what it says or the word is decoration. Ruled 2026-09-07: L1 means it.
 *
 * WHAT THIS COSTS. `rule: 'auto'` no longer changes an outcome anywhere — where autonomy gates it
 * is overruled, and where autonomy does not it was already going to pass. It stays in the union and
 * in the reason because the caller's intent is worth recording, but it is now a label rather than a
 * control. `rule: 'approve'` is unaffected and still binds: asking for MORE review than the policy
 * requires is not a thing an owner's setting needs protecting from.
 */
export function shouldGate(input: {
  action: string;
  risk?: Risk;
  rule?: 'approve' | 'auto';
  policy?: GatePolicy;
  /**
   * True when `risk` is the CALLER's own word about its OWN action — an agent, an app grant, an
   * ecosystem token. A human member describing what they are about to do is not this: they are the
   * party the policy protects, not the party it constrains.
   */
  selfDeclaredRisk?: boolean;
}): { gate: boolean; reason: string } {
  const declared = input.risk ?? 'medium';
  // THE SAME SHAPE AS `rule`, ONE FIELD OVER. `rule: 'auto'` stopped deciding anything on
  // 2026-09-07 because it arrives on req.body and belongs to the caller; `risk` arrives on the same
  // body, from the same caller, and still decided everything. So an agent on an L2 organism — whose
  // table row reads `gate ≥ medium` — sent `risk: 'low'` about its own action and was auto-approved,
  // recorded as `decidedBy: 'system'`. Found by the AI triage of 2026-09-13.
  //
  // A self-declared risk may RAISE the caution and never lower it below the value an absent one
  // already carries. A HUMAN member's word is untouched, which is why this takes a flag rather than
  // a flat floor: flooring everyone would collapse L2 into L1 and make the word `low` decoration.
  //
  // WHAT IT DOES NOT CLOSE, said out loud: `action` comes off the same body. An agent that names a
  // destructive act something else escapes the eight-name floor whatever this does with the risk
  // word. Closing that needs the node to know what an action IS, which it does not.
  const floored = input.selfDeclaredRisk === true && riskRank(declared) < riskRank(SELF_DECLARED_FLOOR);
  const risk: Risk = floored ? SELF_DECLARED_FLOOR : declared;
  const alwaysGate = input.policy?.alwaysGate ?? DEFAULT_ALWAYS_GATE;

  if (alwaysGate.includes(input.action)) return { gate: true, reason: 'always_gate' };
  // `approve` was in the declared union and honoured nowhere, so a caller ASKING to be gated was
  // auto-run instead — the union's safer half was decorative. It sits below the floor and above
  // everything else, which is the only order that leaves both halves meaning what they say.
  if (input.rule === 'approve') return { gate: true, reason: 'rule_approve' };

  const autonomy = input.policy?.autonomy ?? 'L3';
  const threshold = GATE_AT_OR_ABOVE[autonomy];
  if (threshold !== null && riskRank(risk) >= riskRank(threshold)) {
    // The suffix is for whoever reads the audit: the caller said something lower, and this is the
    // value that decided. Without it the record would show a risk nobody typed.
    return { gate: true, reason: `autonomy_${autonomy}_risk_${risk}${floored ? '_self_declared_floored' : ''}` };
  }
  // Past the owner's threshold. The caller's pass-through is honoured here and only here, so the
  // reason still says which of the two let it through.
  if (input.rule === 'auto') return { gate: false, reason: 'rule_auto' };
  return { gate: false, reason: threshold === null ? `autonomy_${autonomy}` : `autonomy_${autonomy}_risk_${risk}` };
}

export type ApproverRole = 'owner' | 'admin' | 'member';
const APPROVER_ROLES: readonly ApproverRole[] = ['owner', 'admin', 'member'];
/** The role an approval needs when nobody whose word counts named one: the organism's owner. */
export const DEFAULT_APPROVER_ROLE: ApproverRole = 'owner';
const isApproverRole = (v: unknown): v is ApproverRole => typeof v === 'string' && (APPROVER_ROLES as readonly string[]).includes(v);

/**
 * Who may resolve a requested approval (POST /v1/organisms/:id/approvals). The same rule as `risk`
 * in shouldGate, one field over: `approverRole` arrives on the request body, and a caller that is not
 * the person in person (an agent, an app grant, an ecosystem token) is the party the gate constrains,
 * so its word cannot choose a laxer approver than the default. A human member's word stands.
 *
 * An agent that names a flow gate (`flowGateId`) of a manifest the caller may read gets that gate's
 * role, which is the owner's word (manifest `flow.gates[].approverRole`): following a flow whose gate
 * any member may approve keeps working, and naming a gate never lowers what it asks.
 * `manifests` are tried in order; the first that holds the named gate decides.
 */
export function approverRoleFor(input: {
  declared: unknown;
  selfDeclared: boolean;
  flowGateId?: unknown;
  manifests?: unknown[];
}): ApproverRole {
  if (!input.selfDeclared) return isApproverRole(input.declared) ? input.declared : DEFAULT_APPROVER_ROLE;
  if (typeof input.flowGateId === 'string' && input.flowGateId) {
    for (const manifest of input.manifests ?? []) {
      const gates = (manifest as { flow?: { gates?: unknown } } | null | undefined)?.flow?.gates;
      if (!Array.isArray(gates)) continue;
      const gate = gates.find((g): g is { approverRole?: unknown } =>
        !!g && typeof g === 'object' && (g as { id?: unknown }).id === input.flowGateId);
      if (gate) return isApproverRole(gate.approverRole) ? gate.approverRole : DEFAULT_APPROVER_ROLE;
    }
  }
  return DEFAULT_APPROVER_ROLE;
}
