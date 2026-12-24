/**
 * @file src/services/organism/agent-policy-set.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Setting the agent policy of an organism or a workspace: the AI autonomy level, the acts
 *   that always wait for a person, and the written rules (services/organism/agent-policy.ts reads them).
 *   One input shape for both, `agent_policy: { level, always_ask, rules }`, taken by PUT
 *   /v1/organisms/:id, PUT /v1/organisms/:id/workspace, aimeat_organism_update and
 *   aimeat_workspace_update. A field left out keeps its value; null removes it.
 *
 *   WHO MAY. The organism's creator or an admin for the organism (the update routes ask that), the
 *   workspace's creator or an organism admin for a workspace. A person in person changes it freely. An
 *   agent's change is itself held by the policy as a change of structure, and a change that loosens it
 *   (a higher level, an act taken off the list) always waits for a person: an AI does not widen its own
 *   room (services/gate-policy.ts loosensPolicy).
 * @structure AgentPolicyInput · parseAgentPolicyInput · applyAgentPolicyInput · agentPolicyChangeHold ·
 *   setOrganismAgentPolicy
 * @usage
 *   const parsed = parseAgentPolicyInput(body.agent_policy);
 *   const out = await setOrganismAgentPolicy(deps, orgId, caller, parsed.input);
 * @version-history
 *   v1.2.0 — 2026-12-24 — agentPolicyChangeHold takes the record schemas a call locks: with the rule on,
 *     a change of `schemas` alone was written without the approval. agentSchemaLockHold asks the same
 *     for a lock set or removed on a space's keys over the memory schema routes: a pattern that names no
 *     single workspace asks the rule of every workspace it reaches, and the approval holds the mode too.
 *   v1.1.0 — 2026-12-12 — agentPolicyChangeHold fingerprints the whole manifest after the change, not
 *     its policy alone, and stores and summarises what the change does (services/organism/manifest-change.ts;
 *     wish-hyv-ksynt-pyynt-n-ytt-muutoksen-ja-kelpaa-vain-siihen).
 *   v1.0.0 — 2026-12-03 — Initial (wish-organismin-ja-ty-tilan-agenttis-nn-t-ja-kysy-ennen-kuin-toim).
 */
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { gatePolicyFromManifest, loosensPolicy, AGENT_RULE_MAX_CHARS, AGENT_RULES_MAX } from '../gate-policy.js';
import { readOrganismMetaValue } from './record-helpers.js';
import { agentActHold, actOfKey, decideAgentAct, readAgentPolicy, AGENT_ACTS, type AgentActCaller } from './agent-policy.js';
import { lockReachesUnder } from '../schema-lock/reach.js';
import { listWorkspaces } from '../structure/workspace-list.js';
import { readWorkspaceMetaRecord } from '../workspace/meta-read.js';
import type { HeldRefusal } from './held-approval.js';
import { describeManifestChange, manifestChangeSummary, valueDigest } from './manifest-change.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** What a caller sends. Absent = keep, null = remove. */
export interface AgentPolicyInput {
    level?: 'L1' | 'L2' | 'L3' | 'L4' | 'L5' | null;
    always_ask?: string[] | null;
    rules?: string[] | null;
}

const ALWAYS_ASK_MAX = 30;
const NAME_RE = /^[a-z][a-z0-9:_-]{0,59}$/;

/** The names an always-ask list may hold: every act and every class an act falls in. */
export function knownAlwaysAskNames(): string[] {
    return [...new Set(Object.values(AGENT_ACTS).flatMap(a => [...a.names]))].sort();
}

/** Validate `agent_policy` as a caller sent it. */
export function parseAgentPolicyInput(raw: unknown): { ok: true; input: AgentPolicyInput } | { ok: false; message: string } {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { ok: false, message: 'agent_policy is an object: { level, always_ask, rules }, each optional.' };
    }
    const r = raw as Record<string, unknown>;
    const unknownField = Object.keys(r).find(k => !['level', 'always_ask', 'rules'].includes(k));
    if (unknownField) return { ok: false, message: `agent_policy takes level, always_ask and rules, not ${unknownField}.` };
    const input: AgentPolicyInput = {};
    if (r.level !== undefined) {
        if (r.level !== null && !(typeof r.level === 'string' && /^L[1-5]$/.test(r.level))) {
            return { ok: false, message: 'agent_policy.level is L1 (every act of an agent waits for a person) to L5 (only the always-ask acts wait), or null to remove it.' };
        }
        input.level = r.level as AgentPolicyInput['level'];
    }
    if (r.always_ask !== undefined) {
        if (r.always_ask !== null) {
            if (!Array.isArray(r.always_ask) || r.always_ask.length > ALWAYS_ASK_MAX || !r.always_ask.every(x => typeof x === 'string' && NAME_RE.test(x))) {
                return { ok: false, message: `agent_policy.always_ask is a list of at most ${ALWAYS_ASK_MAX} acts that always wait for a person, such as ${knownAlwaysAskNames().join(', ')}; or null to use the default list.` };
            }
        }
        input.always_ask = r.always_ask === null ? null : [...new Set(r.always_ask as string[])];
    }
    if (r.rules !== undefined) {
        if (r.rules !== null) {
            if (!Array.isArray(r.rules) || r.rules.length > AGENT_RULES_MAX || !r.rules.every(x => typeof x === 'string' && x.length <= AGENT_RULE_MAX_CHARS)) {
                return { ok: false, message: `agent_policy.rules is a list of at most ${AGENT_RULES_MAX} sentences of at most ${AGENT_RULE_MAX_CHARS} characters, or null to remove them.` };
            }
        }
        input.rules = r.rules === null ? null : (r.rules as string[]).map(s => s.trim()).filter(Boolean);
    }
    return { ok: true, input };
}

/** The manifest value with its `policy` changed as the input says; the rest of the manifest is kept. */
export function applyAgentPolicyInput(manifest: unknown, input: AgentPolicyInput): Record<string, unknown> {
    const base = manifest && typeof manifest === 'object' && !Array.isArray(manifest) ? { ...(manifest as Record<string, unknown>) } : {};
    const policy = base.policy && typeof base.policy === 'object' && !Array.isArray(base.policy) ? { ...(base.policy as Record<string, unknown>) } : {};
    const set = (field: string, v: unknown) => { if (v === null) delete policy[field]; else if (v !== undefined) policy[field] = v; };
    set('agentAutonomy', input.level);
    set('alwaysGate', input.always_ask);
    set('agentRules', input.rules);
    base.policy = policy;
    return base;
}

/**
 * The hold on an agent's change of a policy, asked before anything is written: a change that loosens
 * the policy is an escalation and always waits; any other change of an agent is a change of structure
 * and waits where the policy says so. Null for a person in person.
 *
 * `schemas` are the record schemas the same call locks, by namespace: a space's fields are its
 * structure, so the approval names those spaces and is bound to the schemas too.
 */
export async function agentPolicyChangeHold(
    deps: Deps, caller: AgentActCaller, where: { orgId: string; wsId: string | null }, before: unknown, after: unknown, key: string,
    schemas?: Record<string, unknown>,
): Promise<HeldRefusal | null> {
    const loosens = loosensPolicy(gatePolicyFromManifest(before), gatePolicyFromManifest(after));
    const change = describeManifestChange(before, after, schemas ? Object.keys(schemas) : []);
    const place = where.wsId ? 'workspace' : 'organism';
    return agentActHold(deps, caller, {
        orgId: where.orgId, wsId: where.wsId, act: loosens ? 'escalate' : 'structure',
        // The whole manifest after the change, so the approval passes this change and no other: the
        // policy alone was fingerprinted until 2026-12-12, and an approval then passed any manifest the
        // same agent sent with the same AI rules. The manifest stored now is in it too: the description
        // compares with it, so a change made to the manifest after the approval asks again.
        parts: { key, before: valueDigest(before), after: valueDigest(after), ...(schemas ? { schemas: valueDigest(schemas) } : {}) },
        change,
        summary: loosens
            ? `let AIs do more without asking in this ${place}; ${manifestChangeSummary(change, place)}`
            : manifestChangeSummary(change, place),
    });
}

/**
 * The hold on an agent's lock on an organism's or a workspace's keys (PUT and DELETE
 * /v1/memory/:key/schema): the fields a space's records must have are its structure. `lock` is null
 * for a removal. A pattern may reach several workspaces (`organism.<id>.w.*.meta.goals.*`): the
 * organism's rule is asked first, then that of each workspace it reaches, and the first that asks
 * files the one approval, whose summary says that the lock reaches further. Null for a key outside the organism namespace and for the caller's own member
 * namespace (actOfKey), and for a person in person.
 */
export async function agentSchemaLockHold(
    deps: Deps, caller: AgentActCaller & { owner: string }, keyPattern: string, applyTo: string, lock: { schema: unknown; mode: string } | null,
): Promise<HeldRefusal | null> {
    const m = /^organism\.([^.*]+)(?:\.w\.([^.*]+))?(?:\.(.+))?$/.exec(keyPattern);
    if (!m || (m[3] && !actOfKey(keyPattern, caller.owner))) return null;
    const [, orgId, named = null, rest] = m;
    const parts = { key: keyPattern, applyTo, ...(lock ? { schema: valueDigest(lock.schema), mode: lock.mode } : { schema: 'removed' }) };
    const effect = !lock ? 'removes the fixed fields' : lock.mode === 'strict' ? 'refuses a record with other fields' : 'allows other fields too';
    const ask = async (wsId: string | null, reach = ''): Promise<HeldRefusal | null> => {
        const manifest = wsId
            ? (await readWorkspaceMetaRecord(deps.storage, orgId!, wsId, 'meta.manifest', deps.config.nodeId))?.value
            : await readOrganismMetaValue(deps.storage, orgId!, 'meta.manifest');
        const change = describeManifestChange(manifest, manifest, [rest ?? keyPattern]);
        return agentActHold(deps, caller, {
            orgId: orgId!, wsId, act: 'structure', change, parts,
            summary: `${manifestChangeSummary(change, wsId ? 'workspace' : 'organism')}, ${effect}${reach}`,
        });
    };
    if (named) return ask(named);
    // Where the organism's own rule asks, its approval covers the workspaces too: an admin of the
    // organism decides for all of them.
    if (decideAgentAct(await readAgentPolicy(deps, orgId!), 'structure').hold) return ask(null);
    for (const ws of await listWorkspaces(deps.storage, orgId!)) {
        if (ws.archived || !lockReachesUnder(keyPattern, applyTo, `organism.${orgId}.w.${ws.id}`)) continue;
        if (decideAgentAct(await readAgentPolicy(deps, orgId!, ws.id), 'structure').hold) return ask(ws.id, ', and the same in every workspace the lock reaches');
    }
    return null;
}

export type SetPolicyResult =
    | { ok: true; policy: Record<string, unknown> }
    | { ok: false; status: number; code: string; message: string; details?: Record<string, unknown> };

/**
 * Set the organism's agent policy. `caller.owner` is the bare name of the person behind the caller,
 * a creator or admin of the organism (the update route asked): the manifest copy is written under
 * that person's identity, the copy readOrganismMetaValue takes when it is the newest of a manager's.
 */
export async function setOrganismAgentPolicy(
    deps: Deps, orgId: string, caller: AgentActCaller & { owner: string }, input: AgentPolicyInput,
): Promise<SetPolicyResult> {
    const { storage, config } = deps;
    const key = `organism.${orgId}.meta.manifest`;
    const current = await readOrganismMetaValue(storage, orgId, 'meta.manifest');
    const next = applyAgentPolicyInput(current, input);
    const held = await agentPolicyChangeHold(deps, caller, { orgId, wsId: null }, current, next, key);
    if (held) return { ok: false, status: held.status, code: held.code, message: held.message, details: held.details };
    const ownerGhii = `${caller.owner}@${config.nodeId}`;
    const own = await storage.getMemory(ownerGhii, key);
    const now = new Date().toISOString();
    const record: MemoryRecord = {
        key, ownerGaii: ownerGhii, value: next,
        visibility: own?.visibility ?? 'private', tags: own?.tags ?? [], ttlHours: own?.ttlHours ?? null,
        version: (own?.version ?? 0) + 1, createdAt: own?.createdAt ?? now, updatedAt: now,
    } as MemoryRecord;
    // Written on the version read, so a change made in between is not overwritten.
    if (!own) await storage.setMemory(record);
    else if (!(await storage.setMemoryIfVersion(record, own.version))) {
        return { ok: false, status: 409, code: 'VERSION_CONFLICT', message: 'The organism\'s settings changed while this was saved. Read them again and send the change again.' };
    }
    return { ok: true, policy: next.policy as Record<string, unknown> };
}
