/**
 * @file src/services/classification/default-caps.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The default audience caps of decision 10.1 (plan doc-mvdipuyqraas, L5.1): a new node
 *   takes them from its first start; a node that ran before is offered them on the operator's Security
 *   page and takes each one only when the operator approves it.
 *
 *   NEW OR RUNNING, ON EVIDENCE. settleDefaultCapsAtStart() runs once per node, at start, before any
 *   request is served, and records what it found (default-caps-state.ts):
 *     - no stored node policy and no account at all: the node is new. Its default labels carry the
 *       caps from now on (policy.ts readNodePolicy).
 *     - a stored node policy, or any account: the node ran before. Its classifications keep what they
 *       have. Each default label still without a cap is offered on ONE Security page incident
 *       (`classification_default_caps`), with a decision per label on REST, MCP and the page.
 *   The start never stops on this: a failure is logged and the next start tries again.
 *
 *   THE OFFER WAITS UNTIL CLASSIFICATION IS IN USE (the lead's decision, 2026-10-18). A node that ran
 *   before with the switch off records the offer as pending and opens nothing, because a cap changes
 *   nothing while classification is off. The incident opens when the switch moves from off to owner
 *   or all (offerDefaultCapsWhenSwitchedOn, from both endpoints that move it), or at a later start
 *   with the switch on. Once made, the record says so, and a restart opens no second one. A new node
 *   takes the caps whatever the switch says: nothing on it predates them.
 *
 *   THE DECISION. decideDefaultCap(): "apply" writes the cap onto the label in the node's stored
 *   policy (a node with no stored policy stores its default labels with that one cap) and adds a line
 *   to the policy's history; "keep" leaves the label as it is. A label that has a cap of its own by
 *   then keeps it, and a label the operator removed is not put back. The incident closes with the
 *   last decision.
 *
 *   NOTHING ELSE CHANGES (decision 10.3, L5.2). Approving a cap writes the policy only. Content
 *   already shown wider than the cap keeps its level: the lowering of L3.4 runs when a LABEL of
 *   content rises (audience-settle.ts, onLabelRaised), never on a policy change, and the exposure
 *   report lists what is over a cap. A later change that widens such content is refused as usual.
 * @structure DEFAULT_CAPS_INCIDENT_TYPE · settleDefaultCapsAtStart() · offerDefaultCapsWhenSwitchedOn() ·
 *   decideDefaultCap() · DecideCapResult
 * @usage
 *   await settleDefaultCapsAtStart(config, storage);        // server-bootstrap/config-init.ts
 *   await decideDefaultCap(config, storage, { incidentId, name: 'sisainen', resolution: 'apply', by });
 * @version-history
 *   2026-12-23 — A decision marks its offer first and is written on the incident as it is then, so two
 *     decisions at once are both kept (services/incident/cases.ts; security review portion 45, F-e19c5d2fbd).
 *   v1.2.1 — 2026-12-13 — The incident text names the page by its new name, "Visible to others".
 *   v1.2.0 — 2026-10-18 — An approved cap is written on the node policy's version (system-record.ts
 *     updateSystem), so two caps approved at the same moment are both kept (atomic-write round).
 *   v1.1.0 — 2026-10-18 — The offer of a node that ran before waits while classification is off
 *     (recorded as pending) and opens when the switch is turned on, or at a start with it on.
 *   v1.0.0 — 2026-10-18 — Initial (plan doc-mvdipuyqraas, L5.1, L5.2).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { emitChange } from '../event-bus.js';
import {
  findSecurityIncident, listSecurityIncidents, recordSecurityIncident, type IncidentCapOffer, type SecurityIncidentValue,
} from '../security-incident.js';
import { claimCase, finishCase, releaseCase } from '../incident/cases.js';
import { DEFAULT_LABEL_CAPS, DEFAULT_LABELS, defaultPolicy } from './defaults.js';
import { DEFAULT_CAPS_KEY, readDefaultCapsState, type DefaultCapsState } from './default-caps-state.js';
import { AUDIENCE_LEVEL_WORDS, isAudienceLevel } from './audience-levels.js';
import { validateNodePolicy } from './levels.js';
import { NODE_POLICY_KEY, type PolicyChange } from './policy.js';
import { updateSystem, UNCHANGED } from './system-record.js';

export const DEFAULT_CAPS_INCIDENT_TYPE = 'classification_default_caps';

const HISTORY = 50;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The stored node policy as it is stored, or null when the node has none. */
async function storedNodePolicy(storage: Storage, system: string): Promise<Record<string, unknown> | null> {
  const v = (await storage.getMemory(system, NODE_POLICY_KEY))?.value;
  return isObj(v) && isObj(v.policy) ? v.policy : null;
}

/** The English name of a label, from the stored labels or the defaults. */
function labelName(id: string, labels: unknown[] | null): string {
  const raw = labels?.find(l => isObj(l) && l.id === id) as Record<string, unknown> | undefined;
  const n = isObj(raw?.name) ? raw!.name as Record<string, unknown> : null;
  return typeof n?.en === 'string' ? n.en : DEFAULT_LABELS.find(l => l.id === id)?.name.en ?? id;
}

/** The operator's words on the incident: what is offered, what changes, how to decide. */
function offerDetail(offers: IncidentCapOffer[]): string {
  const list = offers.map(o => `${o.name} (${o.label}): at most ${AUDIENCE_LEVEL_WORDS[o.max_audience as keyof typeof AUDIENCE_LEVEL_WORDS] ?? o.max_audience}`).join('; ');
  return 'This server ran before a classification could limit who may see its content. '
    + `The default classifications now come with these limits: ${list}. `
    + 'Nothing changes until you decide. For each classification, "apply" puts its limit on and "keep" leaves it without one. '
    + 'Content already shown more widely than a limit keeps its level; the "Visible to others" report lists it. '
    + 'Decide each one with POST /v1/admin/security/incidents/<id>/resolve and { "name": "<classification id>", "resolution": "apply" | "keep" }, '
    + 'or aimeat_admin_incident_resolve. The limits matter only while classification is on (AIMEAT_CLASSIFICATION).';
}

/** The caps to offer a node that ran before: each default label's cap its stored policy does not have. */
async function capsToOffer(storage: Storage, system: string): Promise<IncidentCapOffer[]> {
  const policy = await storedNodePolicy(storage, system);
  const labels = policy && Array.isArray(policy.labels) ? policy.labels as unknown[] : null;
  const offers: IncidentCapOffer[] = [];
  for (const [id, cap] of Object.entries(DEFAULT_LABEL_CAPS)) {
    if (!cap) continue;
    if (labels) {
      const raw = labels.find(l => isObj(l) && l.id === id) as Record<string, unknown> | undefined;
      // Gone from the operator's policy, or capped by the operator already: nothing to offer.
      if (!raw || isAudienceLevel(raw.maxAudience)) continue;
    }
    offers.push({ label: id, name: labelName(id, labels), max_audience: cap, status: 'open' });
  }
  return offers;
}

/** Write the start step's record. */
async function writeState(storage: Storage, system: string, state: DefaultCapsState): Promise<void> {
  const existing = await storage.getMemory(system, DEFAULT_CAPS_KEY);
  const now = new Date().toISOString();
  await storage.setMemory({
    key: DEFAULT_CAPS_KEY, ownerGaii: system, value: state, visibility: 'private', tags: ['classification-policy'],
    ttlHours: null, version: existing ? existing.version + 1 : 1, createdAt: existing?.createdAt ?? now, updatedAt: now,
  });
}

/**
 * Make the offer of a node that ran before: one Security page incident with each cap its policy does
 * not have, or none when nothing is left to offer. The record then says the offer was made, so it is
 * made once. An open offer already there (a start that stopped before the record was written) is reused.
 */
async function openOffer(config: Pick<AimeatConfig, 'nodeId'>, storage: Storage, state: DefaultCapsState, source: string): Promise<void> {
  const system = `system@${config.nodeId}`;
  const offers = await capsToOffer(storage, system);
  let incident: string | null = null;
  if (offers.length) {
    const open = (await listSecurityIncidents(storage, config as AimeatConfig)).items
      .find(i => i.type === DEFAULT_CAPS_INCIDENT_TYPE && i.status === 'open');
    incident = open?.id ?? (await recordSecurityIncident(storage, config, {
      type: DEFAULT_CAPS_INCIDENT_TYPE, code: 'DEFAULT_CAPS_OFFERED', actorGhii: system, actorName: 'classification',
      detail: offerDetail(offers), source, caps: offers,
    })).id;
    emitChange('security');
    logger.info(`[classification] This node ran before default audience caps existed; ${offers.length} cap(s) wait for the operator on the Security page.`);
  }
  await writeState(storage, system, { ...state, pending: false, offered: offers.map(o => o.label), incident });
}

/**
 * Decide, once, whether this node is new or ran before, and record it. A node that ran before is
 * offered the caps on the Security page when classification is in use (its switch is not off); while
 * the switch is off the offer waits, recorded as pending, and is made at the first start with the
 * switch on or when the switch is turned on (offerDefaultCapsWhenSwitchedOn). Never throws.
 */
export async function settleDefaultCapsAtStart(config: Pick<AimeatConfig, 'nodeId' | 'classificationMode'>, storage: Storage): Promise<void> {
  const system = `system@${config.nodeId}`;
  try {
    const recorded = await readDefaultCapsState(storage, config.nodeId);
    if (recorded) {
      if (recorded.node === 'running' && recorded.pending && config.classificationMode !== 'off') await openOffer(config, storage, recorded, 'start');
      return;
    }
    const policy = await storedNodePolicy(storage, system);
    const accounts = (await storage.listOwners()).length;
    const at = new Date().toISOString();
    if (!policy && accounts === 0) {
      await writeState(storage, system, { node: 'new', at, evidence: 'no stored node policy and no account', offered: [], incident: null });
      return;
    }
    const state: DefaultCapsState = {
      node: 'running', at, pending: true, offered: [], incident: null,
      evidence: policy ? 'a stored node policy' : `${accounts} account${accounts === 1 ? '' : 's'} and no stored node policy`,
    };
    if (config.classificationMode === 'off') await writeState(storage, system, state);
    else await openOffer(config, storage, state, 'start');
  } catch (err) {
    logger.warn('classification: the default audience caps could not be settled at start; the next start tries again', { error: String(err) });
  }
}

/**
 * The classification switch moved from off to owner or all: a node that ran before whose offer waits
 * gets it now. Both endpoints that move the switch call it (switch.ts, routes/admin/config.ts).
 * Never throws.
 */
export async function offerDefaultCapsWhenSwitchedOn(config: Pick<AimeatConfig, 'nodeId'>, storage: Storage, from: string, to: string): Promise<void> {
  if (from !== 'off' || to === 'off') return;
  try {
    const recorded = await readDefaultCapsState(storage, config.nodeId);
    if (recorded?.node === 'running' && recorded.pending) await openOffer(config, storage, recorded, 'switch');
  } catch (err) {
    logger.warn('classification: the default audience caps could not be offered when classification was switched on; the next start tries again', { error: String(err) });
  }
}

export type DecideCapResult =
  | {
    ok: true; name: string; resolution: 'apply' | 'keep'; label_name: string; max_audience: string;
    /** What the decision did: applied, kept, own-cap (the label had a cap of its own) or no-label. */
    outcome: NonNullable<IncidentCapOffer['done']>; incident_status: 'open' | 'resolved';
  }
  | { ok: false; code: 'NOT_FOUND' | 'INVALID_INPUT' | 'CONFLICT'; message: string };

/**
 * Put `cap` on label `id` in the node's stored policy, with a line in its history. Answers what it
 * did: the cap put on, the label had a cap of its own, or the label is not in the policy.
 */
async function applyCap(storage: Storage, nodeId: string, id: string, cap: string, by: { principal: string; kind: 'human' | 'ai' }): Promise<'applied' | 'own-cap' | 'no-label'> {
  // On the policy's version (system-record.ts updateSystem): two caps approved at the same moment are
  // both written, each onto the policy the other stored.
  let outcome = 'applied' as 'applied' | 'own-cap' | 'no-label';
  await updateSystem(storage, nodeId, NODE_POLICY_KEY, (v) => (isObj(v) ? v : {}), (rec) => {
    const stored = isObj(rec.policy) ? rec.policy : null;
    // A node with no stored policy stores its default labels: the rest of the policy keeps following
    // the code's defaults (policy.ts reads a stored policy over them).
    const labels = (stored && Array.isArray(stored.labels) ? stored.labels : defaultPolicy().labels) as Array<Record<string, unknown>>;
    const at = labels.findIndex(l => isObj(l) && l.id === id);
    if (at < 0) { outcome = 'no-label'; return UNCHANGED; }
    if (isAudienceLevel(labels[at]!.maxAudience)) { outcome = 'own-cap'; return UNCHANGED; }
    outcome = 'applied';
    const nextLabels = labels.map((l, i) => (i === at ? { ...l, maxAudience: cap } : l));
    const policy = { ...(stored ?? {}), labels: nextLabels };
    // The whole policy as it will be read must still pass; a cap only narrows, so it does.
    validateNodePolicy({ ...defaultPolicy(), ...policy });
    const now = new Date().toISOString();
    const change: PolicyChange = { at: now, by: by.principal, source: by.kind, action: 'set', humanSaid: `default audience cap of ${id} approved on the Security page` };
    const history = [...(Array.isArray(rec.history) ? rec.history as PolicyChange[] : []), change].slice(-HISTORY);
    return { policy, history, proposal: rec.proposal ?? null };
  }, null, 'classification-policy');
  if (outcome !== 'applied') return outcome;
  emitChange('classification');
  return 'applied';
}

/**
 * The operator's decision on one offered cap: "apply" or "keep". Deciding a cap the way it was decided
 * already answers what that decision did; deciding it the other way is a CONFLICT. The incident closes
 * with the last decision. Changes the node's policy only; no content's level (decision 10.3).
 */
export async function decideDefaultCap(
  config: Pick<AimeatConfig, 'nodeId'>, storage: Storage,
  input: { incidentId: string; name: string; resolution: string; by: { principal: string; kind: 'human' | 'ai' } },
): Promise<DecideCapResult> {
  if (input.resolution !== 'apply' && input.resolution !== 'keep') {
    return { ok: false, code: 'INVALID_INPUT', message: 'resolution is "apply" (the classification gets the offered limit) or "keep" (it stays without one).' };
  }
  const resolution = input.resolution;
  const rec = await findSecurityIncident(storage, config as AimeatConfig, input.incidentId);
  if (!rec) return { ok: false, code: 'NOT_FOUND', message: 'Incident not found' };
  const value = rec.value as SecurityIncidentValue;
  const entry = value.caps?.find(c => c.label === input.name);
  if (!entry) return { ok: false, code: 'NOT_FOUND', message: `This incident offers no limit for a classification "${input.name}".` };
  const answer = (done: NonNullable<IncidentCapOffer['done']>, status: 'open' | 'resolved'): DecideCapResult => ({
    ok: true, name: entry.label, resolution, label_name: entry.name, max_audience: entry.max_audience, outcome: done, incident_status: status,
  });
  if (entry.status !== 'open') {
    if (entry.status === resolution && entry.done) return answer(entry.done, value.status === 'open' ? 'open' : 'resolved');
    return { ok: false, code: 'CONFLICT', message: `"${entry.label}" was decided as "${entry.status}" on ${entry.decidedAt ?? 'an earlier day'}.` };
  }
  // The offer is marked before the policy is written, so "apply" and "keep" at the same moment do not
  // leave a cap on the policy beside a decision that says it was kept (services/incident/cases.ts).
  const claim = await claimCase(storage, rec, 'caps', entry.label, input.by.principal);
  if (claim.state === 'busy') return { ok: false, code: 'CONFLICT', message: claim.message };
  if (claim.state === 'changed') return decideDefaultCap(config, storage, input);
  let done: NonNullable<IncidentCapOffer['done']>;
  try {
    done = resolution === 'apply' ? await applyCap(storage, config.nodeId, entry.label, entry.max_audience, input.by) : 'kept';
  } catch (err) {
    await releaseCase(storage, rec, 'caps', claim.token);
    throw err;
  }
  const status = await finishCase(storage, rec, 'caps', claim.token, {
    status: resolution, decidedAt: new Date().toISOString(), decidedBy: input.by.principal, done,
  });
  return answer(done, status === 'open' ? 'open' : 'resolved');
}
