/**
 * @file src/services/classification/policy-admin.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reading and changing a classification policy at one of its three levels (TARGET-082
 *   V2). REST and MCP call these functions, so who may change what, and what waits for a person, is
 *   decided once.
 *
 *   WHO: the node's policy by an operator (or the operator's own AI); an owner's by that owner (or
 *   their AI); an organism's by its creator or an admin (or their AI, when the organism admits it).
 *   Anyone signed in here reads the node's policy, because labelling needs the list of labels.
 *
 *   WHAT WAITS (decided 2026-09-29): a person's change applies at once. An AI's change applies at
 *   once when it only tightens. When it gives anything away (levels.ts loosenings), it is kept as a
 *   proposal for a person to accept or reject; the person's words the AI relayed are kept on it as its
 *   reason. An agent holding classification:decide changes and reviews as the person does
 *   (label-core.ts decidesAlone); at the node's level it needs operator:admin as well (mayWrite). Every
 *   change is kept in the level's history (the last 50), with the agent's name when it is the agent's.
 *   Such a change, or a person's, supersedes a waiting proposal. An agent whose owner limited what it
 *   reads loosens no policy (decides-on.ts limitedByClearance): the limit is read from the policy.
 *
 *   AN APP (decided 2026-09-30). An app credential reads as the person's screen, so its change and its
 *   accept apply as a person's. When either gives something away, it is recorded in the exceptions
 *   list (exceptions.ts) with the app and what it gave away as the reason.
 * @structure PolicyView · readPolicy() · writePolicy() · auditSubjectFor() · reviewPolicy() ·
 *   readAuditLog()
 * @usage
 *   const out = await writePolicy(deps, actor, 'owner', null, { enabled: true });
 * @version-history
 *   v1.11.0 — 2026-12-26 — A stored level says since when its switch has been on (policy.ts levelOnSince;
 *     security review portion 72, F-03084b4f5b).
 *   v1.10.0 — 2026-12-24 — An agent holding classification:decide loosens a policy and accepts or rejects a
 *     proposal alone; one without it is answered with the permission ask, SCOPE_DENIED (security review,
 *     item 50.5d; Jouni, 2026-12-24).
 *   v1.9.1 — 2026-12-23 — The node level's view carries `labelDescriptions`, the Finnish and Spanish
 *     descriptions of the shipped labels, which the Security page shows (label-descriptions.ts).
 *   v1.9.0 — 2026-12-14 — A stored rule says which agent or app added it (addedBy, set here and never
 *     taken from the input), so such a rule runs on a time budget of its own; a rule a person adds or
 *     approves in their own session carries no mark (secaudit 2026-12, F-eddbbc17b6).
 *   v1.8.0 — 2026-12-14 — A level is written on the version it was read at (setMemoryIfVersion, or
 *     createMemoryIfAbsent for the first write); when another write landed in between, the change is
 *     decided again on what is stored now. An AI's proposal written from an older read no longer
 *     puts back the policy a person had just changed (secaudit 2026-12, F-1bcbdaf136).
 *   v1.7.0 — 2026-11-10 — The owner's audit log reads every holder (the owner, their agents and apps)
 *     in one query (filter.ownerGaiis), not one per holder; the same rows.
 *   v1.6.0 — 2026-10-22 — The owner's audit log follows memory:read-as-owner: for a caller that does
 *     not read every record of its owner, a row on a record of the owner or a sibling it may not read
 *     with owner_scope is left out and the answer carries `note` (owner-scope-labels.ts; secaudit
 *     2026-10, v77).
 *   v1.5.0 — 2026-09-30 — The node level asks askOperator() about the PRINCIPAL: an operator's agent,
 *     app or ecosystem app passes only with "operator:admin". It asked whether the account behind the
 *     credential was an operator, so any of them read every owner's audit and exceptions and could
 *     rewrite the node policy (TARGET-082 second review, finding S1).
 *   v1.4.0 — 2026-09-30 — An app's loosening change or accept is recorded as an automatic exception;
 *     auditSubjectFor(), the audit log's authorization, which the exceptions list shares.
 *   v1.3.0 — 2026-09-29 — TARGET-082 review. The view carries `dropped`, what reading the stored
 *     layer against the current node took away, and `stored` is that normalised layer (finding 4). A
 *     person's change drops the AI's waiting proposal and says so in the history (`supersede`), and
 *     an accept measures what it gives away against the level as it stands (finding 5). The owner's
 *     audit log covers the owner's agents and ecosystem apps (finding 1).
 *   v1.2.0 — 2026-09-29 — V5: every stored change (a set, a proposal, an accept, a reject) emits the
 *     change domain `classification`, so REST, MCP, the connector and extensions announce it from here.
 *   v1.1.0 — 2026-09-29 — V4: readAuditLog, the audit log per level.
 *   v1.0.0 — 2026-09-29 — TARGET-082 V2. Initial.
 */
import type { Storage, ClassificationAuditRow, MemoryRecord } from '../../storage/interface.js';
import { CAS_ATTEMPTS } from '../record-cas.js';
import { emitChange } from '../event-bus.js';
import { listClassificationAuditMerged } from './audit.js';
import { agentBarred } from '../place/agent-access.js';
import { isOrgManager } from '../place/access.js';
import { askOperator } from '../operator/principal.js';
import type { ClassificationPolicy } from './defaults.js';
import { appNameOf, ClassificationError, isAppActor, type ClassificationDeps, type LabelActor } from './labels.js';
import { decidesAlone, decideRefusal, noteDecision } from './label-core.js';
import { clearanceRefusal, limitedByClearance } from './internal/decides-on.js';
import { shippedDescriptions, type LabelDescriptions } from './internal/label-descriptions.js';
import { ownerScopeLabelView, READ_AS_OWNER_NOTE } from './owner-scope-labels.js';
import { levelScope, recordAutoException } from './exceptions.js';
import { ruleAuthorOf, withRuleAuthors } from './rule-authors.js';
import { loosenings, mergePolicy, PolicyError, validateLayer, validateNodePolicy, type PolicyLayer } from './levels.js';
import {
  levelOnSince, policyHome, readLevel, readNodePolicy, switchedOn, type PolicyChange, type PolicyLevel, type StoredLevel,
} from './policy.js';

const HISTORY = 50;

export interface PolicyView {
  level: PolicyLevel;
  subject: string;
  /** The node's switch: off, owner or all. */
  mode: string;
  /** Whether classification is on for this level's content now. */
  active: boolean;
  /** What this level stores itself. For the node, the whole policy. */
  stored: PolicyLayer | ClassificationPolicy | null;
  /** What applies to this level's content: the node's policy merged with the layer. */
  effective: ClassificationPolicy;
  proposal: StoredLevel<unknown>['proposal'];
  history: PolicyChange[];
  /**
   * What reading the stored layer against the current node dropped or raised, one sentence each
   * (levels.ts normaliseLayer). Empty when the stored layer still fits the node. `stored` is already
   * the normalised layer, so sending it back with a change saves.
   */
  dropped: string[];
  /** At the node level: the translations of the labels whose description is still the shipped one. */
  labelDescriptions?: LabelDescriptions;
}

function subjectOf(level: PolicyLevel, actor: LabelActor, organismId: string | null | undefined, nodeId: string): string {
  if (level === 'node') return nodeId;
  if (level === 'owner') return actor.ownerGhii;
  if (!organismId) throw new ClassificationError('INVALID_INPUT', 400, 'organism_id names the organism whose policy this is.');
  return organismId;
}

async function mayRead(deps: ClassificationDeps, actor: LabelActor, level: PolicyLevel, subject: string): Promise<void> {
  if (level !== 'organism') return;
  const organism = await deps.storage.getOrganism(subject);
  const m = organism && actor.ownerName && !agentBarred(organism, actor.principal)
    ? await deps.storage.getMembership(subject, actor.ownerName) : null;
  if (!m || m.status !== 'active') throw new ClassificationError('NOT_FOUND', 404, 'No such organism, or you are not a member of it.');
}

async function mayWrite(deps: ClassificationDeps, actor: LabelActor, level: PolicyLevel, subject: string): Promise<void> {
  if (actor.kind === 'rule') throw new ClassificationError('PERSON_REQUIRED', 403, 'A detection rule changes no policy.');
  if (level === 'owner') return;
  if (level === 'node') {
    // The principal, not the account behind it: an operator's agent, app or ecosystem app passes
    // only with "operator:admin", the same question the switch asks (switch.ts).
    const answer = await askOperator(deps.storage, {
      sub: actor.principal, owner: actor.ownerName ?? undefined, roles: actor.roles, scopes: actor.scopes ?? [],
    });
    if (answer.ok) return;
    throw new ClassificationError('OPERATOR_REQUIRED', 403, answer.why === 'needs-word'
      ? "Only an operator of this server sets the node's classification policy, reads its log and its exceptions. An operator's agent or app needs the \"operator:admin\" permission, which the operator ticks for it; \"Full access\" does not include it."
      : "Only an operator of this server sets the node's classification policy, reads its log and its exceptions.");
  }
  const organism = await deps.storage.getOrganism(subject);
  if (organism && !agentBarred(organism, actor.principal) && await isOrgManager(deps.storage, subject, actor.ownerName ?? undefined)) return;
  throw new ClassificationError('NOT_FOUND', 404, "No such organism, or you are not its creator or an admin, who set the organism's policy.");
}

/**
 * Store a level ON THE VERSION IT WAS READ AT (`base`, the stored record read before the decision, or
 * null when there was none) and say so on the change bus, `classification`: an owner's policy tells
 * only that owner's streams, the node's and an organism's tell every stream (the admin view and the
 * Data Wallet listen on it). Answers false, writing nothing, when another write landed since `base`
 * was read: the caller decides again on a fresh read (secaudit 2026-12, F-1bcbdaf136).
 */
async function store(
  storage: Storage, level: PolicyLevel, owner: string, key: string, value: StoredLevel<unknown>, at: string, base: MemoryRecord | null,
): Promise<boolean> {
  // Every write of a level passes here, so the time its switch has been on since is kept here too.
  const kept: StoredLevel<unknown> = switchedOn(value.policy) ? { ...value, onSince: levelOnSince(base) ?? at } : value;
  const record: MemoryRecord = {
    key, ownerGaii: owner, value: kept, visibility: 'private', tags: ['classification-policy'], ttlHours: null,
    version: base ? base.version + 1 : 1, createdAt: base?.createdAt ?? at, updatedAt: at,
  };
  const written = base ? await storage.setMemoryIfVersion(record, base.version) : await storage.createMemoryIfAbsent(record);
  if (written) emitChange('classification', level === 'owner' ? owner : undefined);
  return !!written;
}

/**
 * Run one read-decide-write of a level until it is written on the version it read: `attempt` gets the
 * stored record as read now and answers its result, or null when store() found a newer write.
 */
async function onVersion<R>(storage: Storage, owner: string, key: string, attempt: (base: MemoryRecord | null) => Promise<R | null>): Promise<R> {
  for (let i = 0; i < CAS_ATTEMPTS; i++) {
    const out = await attempt((await storage.getMemory(owner, key)) ?? null);
    if (out !== null) return out;
  }
  throw new ClassificationError('POLICY_CHANGED', 409, 'The policy changed while this change was being saved, every time it was tried. Read it again and send the change once more.');
}

async function view(deps: ClassificationDeps, level: PolicyLevel, subject: string): Promise<PolicyView> {
  const { storage, config } = deps;
  const node = await readNodePolicy(storage, config.nodeId);
  const rec = await readLevel<PolicyLayer | ClassificationPolicy>(storage, config.nodeId, level, subject, node);
  const layer = level === 'node' ? null : rec.policy as PolicyLayer | null;
  const mode = config.classificationMode;
  const active = mode === 'all' || (mode === 'owner' && level !== 'node' && layer?.enabled === true);
  const effective = mergePolicy(node, layer);
  return {
    level, subject, mode, active, stored: rec.policy, effective,
    proposal: rec.proposal, history: rec.history.slice(-10), dropped: rec.dropped,
    ...(level === 'node' ? { labelDescriptions: shippedDescriptions(effective.labels) } : {}),
  };
}

export async function readPolicy(
  deps: ClassificationDeps, actor: LabelActor, level: PolicyLevel, organismId?: string | null,
): Promise<PolicyView> {
  const subject = subjectOf(level, actor, organismId, deps.config.nodeId);
  await mayRead(deps, actor, level, subject);
  return view(deps, level, subject);
}

function trimmedSaid(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string' || v.length > 2000) throw new ClassificationError('INVALID_INPUT', 400, 'humanSaid is text of at most 2000 characters.');
  return v.trim() || null;
}

function asClassificationError(err: unknown): never {
  if (err instanceof PolicyError) throw new ClassificationError(err.code, 400, err.message);
  throw err;
}

/** What `input` would make of the level, validated, and what it gives away against what is stored. */
async function prepare(deps: ClassificationDeps, level: PolicyLevel, subject: string, input: unknown) {
  const { storage, config } = deps;
  const node = await readNodePolicy(storage, config.nodeId);
  // The stored level as it applies NOW (normalised and validated), so `loosens` is measured against
  // the current state, whatever changed since a proposal was made.
  const rec = await readLevel<PolicyLayer | ClassificationPolicy>(storage, config.nodeId, level, subject, node);
  try {
    if (level === 'node') {
      const next = validateNodePolicy(input);
      return { rec, next, loosens: loosenings(node, next) };
    }
    const next = validateLayer(node, input);
    const before = rec.policy as PolicyLayer | null;
    const loosens = loosenings(mergePolicy(node, before), mergePolicy(node, next),
      { before: before?.enabled === true, after: next.enabled === true });
    return { rec, next, loosens };
  } catch (err) { return asClassificationError(err); }
}

export interface PolicyWriteResult {
  applied: boolean;
  /** PERSON_APPROVES when an AI's change gives something away and waits for a person. */
  pending?: 'PERSON_APPROVES';
  loosens: string[];
  view: PolicyView;
}

/** Replace a level's stored policy. The whole level is sent: read it first and send it back changed. */
export async function writePolicy(
  deps: ClassificationDeps, actor: LabelActor, level: PolicyLevel, organismId: string | null | undefined,
  input: unknown, opts: { humanSaid?: unknown } = {},
): Promise<PolicyWriteResult> {
  const subject = subjectOf(level, actor, organismId, deps.config.nodeId);
  await mayWrite(deps, actor, level, subject);
  const humanSaid = trimmedSaid(opts.humanSaid);
  const home = policyHome(deps.config.nodeId, level, subject);
  const source: PolicyChange['source'] = actor.kind === 'human' ? 'human' : humanSaid ? 'human-via-ai' : 'ai';
  const decides = decidesAlone(actor) && !(await limitedByClearance(deps, actor));
  // Decided and written on one version of the level: a write landing in between makes it decide
  // again on what is stored now, so neither a person's change nor an AI's proposal is lost.
  const done = await onVersion(deps.storage, home.owner, home.key, async (base): Promise<{ proposed: boolean; loosens: string[] } | null> => {
    const prepared = await prepare(deps, level, subject, input);
    const { rec, loosens } = prepared;
    // Each rule says whether an agent or app added it, set here and never taken from the input.
    const next = withRuleAuthors(level, rec.policy, prepared.next, ruleAuthorOf(actor));
    const at = (deps.now ?? (() => new Date().toISOString()))();
    if (!decides && loosens.length) {
      const history = [...rec.history, { at, by: actor.principal, source, action: 'propose' as const, humanSaid, loosens }].slice(-HISTORY);
      const ok = await store(deps.storage, level, home.owner, home.key, { policy: rec.policy, history, proposal: { policy: next, by: actor.principal, at, humanSaid, loosens } }, at, base);
      return ok ? { proposed: true, loosens } : null;
    }
    // Whoever may decide supersedes a waiting proposal by changing the level: it was a whole level
    // written against what stood before, and accepting it later would overwrite the newer change
    // (TARGET-082 review finding 5). The history says it went, and why.
    const superseded = decides && rec.proposal
      ? [{ at, by: actor.principal, source, action: 'supersede' as const, loosens: rec.proposal.loosens }] : [];
    const history = [...rec.history, ...superseded, { at, by: actor.principal, source, action: 'set' as const, humanSaid, loosens: loosens.length ? loosens : undefined }].slice(-HISTORY);
    const ok = await store(deps.storage, level, home.owner, home.key, { policy: next, history, proposal: superseded.length ? null : rec.proposal }, at, base);
    return ok ? { proposed: false, loosens } : null;
  });
  const { loosens } = done;
  if (done.proposed) return { applied: false, pending: 'PERSON_APPROVES', loosens, view: await view(deps, level, subject) };
  if (loosens.length) noteDecision(actor);
  // An app's change that gives something away applies (an app does what it is built for) and is
  // recorded as an exception (decided 2026-09-30).
  if (isAppActor(actor) && loosens.length) {
    await recordPolicyException(deps, actor, level, subject, 'policy', `app ${appNameOf(actor)} changed the ${level} policy, which gives away: ${loosens.join(' ')}`);
  }
  return { applied: true, loosens, view: await view(deps, level, subject) };
}

/** An app's act on a whole policy, in the exceptions list: no item, no label. */
async function recordPolicyException(
  deps: ClassificationDeps, actor: LabelActor, level: PolicyLevel, subject: string, action: 'policy' | 'review', reason: string,
): Promise<void> {
  await recordAutoException(deps, {
    by: actor.principal, app: actor.app ?? null, scope: levelScope(level, subject), target: null, label: null, action, reason,
  });
}

/**
 * Who may read a level's audit log and exceptions list, and whose it is: an owner's own (anyone
 * acting for them but a rule), an organism's (its creator or an admin), the node's (an operator).
 * Answers the level's subject.
 */
export async function auditSubjectFor(
  deps: ClassificationDeps, actor: LabelActor, level: PolicyLevel, organismId: string | null | undefined,
): Promise<string> {
  const subject = subjectOf(level, actor, organismId, deps.config.nodeId);
  if (level === 'owner') {
    if (actor.kind === 'rule') throw new ClassificationError('PERSON_REQUIRED', 403, 'A detection rule reads no log.');
  } else {
    await mayWrite(deps, actor, level, subject);
  }
  return subject;
}

/**
 * The audit log of one level: an owner's own content, an organism's content (its creator or an
 * admin), or the whole node (an operator). Newest first, waiting rows included.
 */
export async function readAuditLog(
  deps: ClassificationDeps, actor: LabelActor, level: PolicyLevel, organismId: string | null | undefined,
  filter: { since?: string; action?: string; limit?: number } = {},
): Promise<{ level: PolicyLevel; subject: string; rows: ClassificationAuditRow[]; note?: string }> {
  const subject = await auditSubjectFor(deps, actor, level, organismId);
  const limit = Math.min(Math.max(Number(filter.limit) || 200, 1), 1000);
  const common = { since: filter.since, action: filter.action, limit };
  if (level !== 'owner') {
    const rows = await listClassificationAuditMerged(deps.storage, { ...(level === 'organism' ? { scope: `organism:${subject}` } : {}), ...common });
    return { level, subject, rows };
  }
  // The owner's log covers what their agents and ecosystem apps hold too (finding 1). A row names
  // the owner GHII (policy.ts ownerOfScope); one recorded before that names the agent or the app,
  // so those identities are asked as well, and the answers are merged newest first.
  const holders = [subject];
  if (actor.ownerName) {
    const [agents, apps] = await Promise.all([
      deps.storage.getAgentsByOwner(actor.ownerName), deps.storage.getEcosystemAppsByOwner(actor.ownerName),
    ]);
    holders.push(...agents.map(a => a.gaii), ...apps.map(a => a.geai));
  }
  // Every holder in one read, newest first and cut at the limit (one read per holder was 81
  // statements at 80 agents; e2e-query-budget). The same rows as the per-holder reads merged.
  const merged = await listClassificationAuditMerged(deps.storage, { ownerGaiis: [...new Set(holders)], ...common });
  // memory:read-as-owner (owner-scope-labels.ts): a row on a record of the owner or a sibling that
  // this caller may not read with owner_scope is left out, and the answer names the permission.
  const ownerView = ownerScopeLabelView(deps.storage, actor);
  if (ownerView.readsAll) return { level, subject, rows: merged };
  const rows: ClassificationAuditRow[] = [];
  for (const row of merged) if (!(await ownerView.hidden(row))) rows.push(row);
  return { level, subject, rows, ...(rows.length < merged.length ? { note: READ_AS_OWNER_NOTE } : {}) };
}

/** A person, or an agent that may decide (decidesAlone), accepts or rejects the waiting proposal. */
export async function reviewPolicy(
  deps: ClassificationDeps, actor: LabelActor, level: PolicyLevel, organismId: string | null | undefined,
  decision: 'accept' | 'reject',
): Promise<PolicyWriteResult> {
  const subject = subjectOf(level, actor, organismId, deps.config.nodeId);
  await mayWrite(deps, actor, level, subject);
  if (!decidesAlone(actor)) throw decideRefusal(actor, 'Accepting or rejecting a proposal to loosen the policy');
  if (await limitedByClearance(deps, actor)) throw clearanceRefusal('Your owner limited what you may read, and the limit follows this policy, so you do not accept or reject a proposal to loosen it.');
  const source: PolicyChange['source'] = actor.kind === 'human' ? 'human' : 'ai';
  const home = policyHome(deps.config.nodeId, level, subject);
  // Decided and written on one version of the level (store(), F-1bcbdaf136).
  const done = await onVersion(deps.storage, home.owner, home.key, async (base): Promise<{ loosens: string[]; by: string } | null> => {
    const rec = await readLevel<PolicyLayer | ClassificationPolicy>(deps.storage, deps.config.nodeId, level, subject);
    if (!rec.proposal) throw new ClassificationError('NO_PROPOSAL', 404, 'Nothing is waiting for a review on this policy.');
    const at = (deps.now ?? (() => new Date().toISOString()))();
    if (decision === 'reject') {
      const history = [...rec.history, { at, by: actor.principal, source, action: 'reject' as const, loosens: rec.proposal.loosens }].slice(-HISTORY);
      return await store(deps.storage, level, home.owner, home.key, { policy: rec.policy, history, proposal: null }, at, base)
        ? { loosens: [], by: rec.proposal.by } : null;
    }
    // Validated again, and what it gives away measured against the level as it stands now: the
    // node's policy may have changed since the AI proposed this. A person's own change in between
    // has already removed the proposal (writePolicy).
    const prepared = await prepare(deps, level, subject, rec.proposal.policy);
    const { loosens } = prepared;
    // A rule the proposal adds or rewrites is the person's once they accept it in their own session;
    // an app's or an agent's accept marks it as theirs (rule-authors.ts).
    const next = withRuleAuthors(level, rec.policy, prepared.next, ruleAuthorOf(actor));
    const history = [...rec.history, { at, by: actor.principal, source, action: 'accept' as const, humanSaid: rec.proposal.humanSaid, loosens }].slice(-HISTORY);
    return await store(deps.storage, level, home.owner, home.key, { policy: next, history, proposal: null }, at, base)
      ? { loosens, by: rec.proposal.by } : null;
  });
  noteDecision(actor);
  if (decision === 'reject') return { applied: false, loosens: [], view: await view(deps, level, subject) };
  const { loosens } = done;
  // An app credential reads as the person's screen (reader-kind.ts), so it passes the check above;
  // accepting a loosening from it is recorded as an exception (decided 2026-09-30).
  if (isAppActor(actor) && loosens.length) {
    await recordPolicyException(deps, actor, level, subject, 'review', `app ${appNameOf(actor)} accepted ${done.by}'s proposal for the ${level} policy, which gives away: ${loosens.join(' ')}`);
  }
  return { applied: true, loosens, view: await view(deps, level, subject) };
}
