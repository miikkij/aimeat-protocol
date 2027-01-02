/**
 * @file src/services/classification/reader.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description THE ONE CHECK COMPONENT of classification (TARGET-082, spec §13.2, decided by Jouni
 *   2026-09-29: "Tee yksi komponentti mitä käytetään useammassa kohtaa tarkistus mukaan lukien ettei
 *   synny duplikaatti patheja"). Every loader that hands stored content to a caller takes a reader
 *   made here instead of an identity string, so a loader cannot run without the check, and the
 *   check is written once.
 *
 *   A reader is the caller (who they are, whose data space they act in, whether they are a person or
 *   an AI) plus three operations, and no others:
 *     show(items)            a list, a search or a single read: what this reader may see;
 *     useForAi(targets)      content going to a model: refuses what a model may not read;
 *     leave(items, where)    an export, a share link or federation: what may leave the organism.
 *
 *   THE DECISIONS (V4, decided 2026-09-29). With the switch off, or off for the content's owner or
 *   organism, every operation passes and reads nothing. Where it is on:
 *   - show: a reader outside a label's audience does not see the item, person or AI. An AI does not
 *     see an item whose label hides it from AI; an item with a warning label is shown with
 *     `classificationWarning` on it and in `warnings`. The node's own work (system) sees everything.
 *     An anonymous reader is read as an AI (decided 2026-09-30): what a label hides from AI reads
 *     as absent to it, and the audience rule applies as to everyone. A person's 'ai-send' exception
 *     in force for an item shows it to an AI reader ("the AI cannot send what it cannot see",
 *     decided 2026-09-30), and each such showing is audited as the exception's use; the audience
 *     rule still applies, and an anonymous reader gets nothing from it.
 *   AN AGENT'S CLEARANCE (plan doc-mvdipuyqraas, L2.2): an agent of this node reads nothing whose
 *     effective label ranks above the clearance its owner set on it (clearance.ts). show() hides
 *     and audits such an item as refused (purpose `clearance`), useForAi() refuses the call, and
 *     leave() keeps it behind; no exception and no app rule opens it. No clearance is no limit.
 *   THE LABEL DECIDED ON IS THE EFFECTIVE ONE (plan doc-mvdipuyqraas, L1.3): the item's own label
 *     or the default, raised to the label of its workspace, its organism, its board or its app when
 *     that is higher (effective.ts). A refusal's audit row and a left-behind reason say "from its
 *     workspace" (or organism, board, app) when the container's label decided.
 *   - useForAi: refuses the whole call (CLASSIFIED, naming the labels and the first keys) when any
 *     item is hidden from AI or outside its audience, whoever asked, because what reaches a model
 *     is decided by the content's label.
 *   - leave: an organism's item whose label may not leave the organism stays behind, wherever it
 *     was going (an export, a share link, another node, an outside service); a person's own content
 *     is theirs to send. What stayed behind is returned with the reason, which says the person can
 *     make an exception. Decided 2026-09-30: when an AI sends content out, what a label hides from AI
 *     stays behind too, the person's own included; a person's exception in force for the item lets
 *     it through ('leave' for anyone, 'ai-send' for an AI) and the use is audited; an app's credential
 *     keeps nothing behind, and what went out against a label is recorded as its exception.
 *   A refusal is always written to the audit log, and showing or using an item whose label keeps an
 *   audit trail is written too (audit.ts buffers it off the request path). One show() that reveals
 *   more than AUDIT_SHOWN_ITEMS items of one audited label writes ONE row for them, key `*:<label>`
 *   with their count, so a long list cannot fill the buffer; `used` stays one row per item.
 *
 *   COST (review of 2026-09-29). activePolicies() reads the node's policy once per call and each
 *   scope's own level once, and merges them itself (the switch and the policy used to be read twice
 *   per scope); the labels of each scope are read concurrently. The system reader's show() reads
 *   nothing, because it shows everything.
 *
 *   WARNINGS. warningsNote(reader) is what an AI-call answer spreads into itself, so the caller is
 *   told which warning-classified items it was given.
 * @structure ReaderAuth · EgressDestination · ContentReader · activePolicies() · decideAll() · exceptionsFor() ·
 *   readerFor() · readerForCaller() · readerForAgent() · systemReader() · warningsNote() ·
 *   CLASSIFIED_WARNING · EXCEPTION_HINT
 * @usage
 *   const reader = readerFor({ storage, config }, req.auth);
 *   const shown = await reader.show(records, r => memoryTarget(r.ownerGaii, r.key));
 *   res.json(success(nodeId, { answer, ...warningsNote(reader) }));
 * @version-history
 *   v2.17.0 — 2027-01-02 — A person's exception for a document or a row also opens the comments that take its label.
 *   v2.16.0 — 2026-12-30 — What useForAi() answers says which items go only protected, and protects the names
 *     of a record in a text taken out of it (security review portion 98).
 *   v2.15.0 — 2026-12-29 — show() takes `opts.asking`: which items this reader may see, with no audit row, exception
 *     use or warning, for a delete that tells the owner what an agent removed unread (unread-delete.ts).
 *   v2.14.0 — 2026-12-28 — useForAi() takes `models`, the models that may answer the call (ai-record/models-of-call.ts):
 *     a rule that depends on the model is asked about those, and the call is held to the ones it lets. The node's
 *     own unattended run is judged by its model only: what useForAi() accepted, its show() gives. keptFromRun()
 *     says why an accepted item was still left out (security review portion 89).
 *   2026-12-27 — show() leaves out a memory record a moderator decided against (decided.ts), for every
 *     reader but its owner and the operator, whether classification is on or off (consumer accounts phase 5).
 *   v2.13.0 — 2026-12-24 — What the one whose material it is allowed AI to do (permission-gate.ts)
 *     is asked after the label and before the regulated domain: show() and leave() for an AI or anonymous
 *     reader, useForAi() for every call to a model (wish-asiakkaan-lupa-ohjaa-teko-ly).
 *   v2.12.0 — 2026-12-14 — show() takes `opts.whole` from a caller that serves the content as it is
 *     after asking, and the regulated domain's check then holds protect and drop content back rather
 *     than protect a copy the caller does not serve (coherence review 2026-12, C4).
 *   v2.11.0 — 2026-12-13 — show() to a member account's forwarded call (ReaderAuth.relay) keeps an item
 *     that may not leave its organism here, as leave() would for the home node it goes to; a person's
 *     'leave' exception opens it (federation phase 3).
 *   v2.10.0 — 2026-12-05 — leave() takes `atLeast`: a label the content going out reads as at least,
 *     found by the detection rules in the text itself, for the call to an attached MCP server
 *     (mcp-egress.ts). The decisions are the same; only the label they are made on can be higher.
 *   v2.9.0 — 2026-11-21 — A regulated data domain's mode for an outside model (regulated-gate.ts, plan
 *     doc-mwnnp9xz9814, feature audit item 1.3): show() holds back or protects what the label let
 *     through, useForAi() refuses it or answers protect() for a caller that applies it (`redacts`),
 *     and leave() keeps it behind from an AI reader. Independent of the classification switch.
 *   v2.8.1 -- 2026-10-25 -- A useForAi() refusal by an agent's clearance names the clearance in words and
 *     the agent's page where the owner raises it (secaudit2026oct22, lead 494).
 *   v2.8.0 — 2026-10-23 — A label that refuses an outside model (externalAi, plan doc-mvlftkh9zmc9
 *     C3.4): show() hides it from an AI reader that did not report a local model, useForAi() refuses
 *     it for any model that is not `local:`, and leave() keeps it behind from such an AI reader. No
 *     exception and no app rule opens it (external-ai.ts).
 *   v2.7.0 — 2026-10-18 — An agent's clearance is part of the one decision: show() hides what ranks
 *     above it, useForAi() refuses it and leave() keeps it behind (clearance.ts, plan
 *     doc-mvdipuyqraas L2.2).
 *   v2.6.0 — 2026-10-18 — decideAll decides on the effective label (effective.ts effectiveLabels,
 *     container labels in one batch per kind and scope); a refusal and a left-behind item name the
 *     container whose label decided, and leave() returns `from` (plan doc-mvdipuyqraas, L1.3).
 *   v2.5.1 — 2026-10-10 — useForAi() records an app's automatic 'ai-send' exception only after the
 *     refusal check passes, so a refused mixed call records none (secaudit 2026-10-10 I10).
 *   v2.5.0 — 2026-09-30 — An exception covers its item only while the item's label is no stricter
 *     than the label it was made for (stillCovers): a later raise lapses it (TARGET-082 second
 *     review, finding S2). useForAi(): an app's AI call takes content hidden from AI and records the
 *     act as an automatic 'ai-send' exception, as leave() does, instead of refusing it (the ruling
 *     of 2026-09-30 on apps).
 *   v2.4.0 — 2026-09-30 — show(): a person's 'ai-send' exception in force shows an item hidden from
 *     AI to an AI reader, and the use is audited ("tekoälyn täytyy nähdä kaikki" with the exception
 *     Jouni approved: the AI cannot send what it cannot see). exceptionsFor() is shared with leave().
 *   v2.3.0 — 2026-09-30 — Decided by Jouni 2026-09-30. leave(): an AI (or anonymous) reader leaves
 *     behind what a label hides from AI; a person's exception in force lets an item through and is
 *     audited as used; an app keeps everything and each act is an automatic exception; the reason
 *     names the Data Wallet exception (EXCEPTION_HINT).
 *   v2.2.0 — 2026-09-30 — An anonymous reader is the strictest kind: show() treats it as an AI, so
 *     content whose label hides it from AI does not reach it (decided by Jouni 2026-09-30). useForAi
 *     already refused hidden content and content outside its audience for every reader.
 *   v2.1.0 — 2026-09-29 — Review fixes: the node policy once per call, the system reader's show()
 *     reads nothing, labels per scope concurrently, a long shown list is one audit row per label,
 *     warningsNote(), and activePolicies() for the classifier and the write hook.
 *   v2.0.0 — 2026-09-29 — TARGET-082 V4: the decisions, the audience, the warnings and the audit.
 *   v1.0.0 — 2026-09-29 — TARGET-082 V1. Initial: the component and its pass-through.
 */
import type { Storage, ContentLabelTarget } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { resolveIdentity, callerPrincipal, localAccountName, localAccountOf, isForeignPrincipal } from '../../utils/gaii.js';
import { readerKindOf, type ReaderKind } from './reader-kind.js';
import { labelById, type ClassificationLabel, type ClassificationPolicy } from './defaults.js';
import { ownerOfScope, readLevel, readNodePolicy, scopeOrganism } from './policy.js';
import { mergePolicy, weakerFields, type PolicyLayer } from './levels.js';
import { ClassificationError, targetId } from './labels.js';
import { effectiveLabels, type EffectiveFrom } from './effective.js';
import { audienceCheck } from './audience.js';
import { clearanceFor } from './clearance.js';
import { externalAiFor, isLocalModelRef, modelRefuses } from './external-ai.js';
import { refusesExternalAi } from './levels.js';
import type { ModelsOfCall } from '../ai-record/models-of-call.js';
import { recordClassificationAudit, type ClassificationAuditEvent } from './audit.js';
import { activeExceptionsFor, recordAutoException, recordExceptionUse, type ClassificationException } from './exceptions.js';
import { HELD, regulatedGate, regulatedRefusalMessage, type Covers, type ShowPath } from './regulated-gate.js';
import { noteAiContentRank } from './ai-use-rank.js';
import { permissionGate } from './permission-gate.js';
import { withoutDecidedRecords } from './decided.js';

/** The credential fields a reader is made from. `req.auth` fits. */
export interface ReaderAuth {
  sub: string;
  owner: string;
  roles: string[];
  scopes?: string[];
  federated?: boolean;
  homeNode?: string;
  anonymous?: boolean;
  app_grant?: string;
  app?: string;
  /** The home node a member account's forwarded call came through (auth/jwt.ts `relay`): what this
   *  reader is shown goes to that node in the answer, so it reads as content leaving for it. */
  relay?: string;
}

/** Where content goes when it leaves: an export file, a share link, another node. */
export type EgressDestination =
  | { kind: 'export'; organismId: string | null }
  | { kind: 'share'; organismId: string; ws: string }
  | { kind: 'federation'; peer: string }
  /** An outside service or person: a connected provider, an e-mail, an ecosystem app, a message. */
  | { kind: 'external'; to: string };

export interface ContentReader {
  /** human, ai or anonymous from the credential; system for the node's own work with no caller. */
  readonly kind: ReaderKind | 'system';
  /** The identity storage is keyed by (resolveIdentity). Empty for anonymous. */
  readonly identity: string;
  /** Who is making the request (callerPrincipal): an app is named apart from its owner. */
  readonly principal: string;
  /** The credential, for the existing access checks a loader still makes. Null for anonymous and system. */
  readonly auth: ReaderAuth | null;
  /** Items shown with a warning classification, collected for an answer that wants to say so. */
  readonly warnings: Array<{ key: string; label: string; name: string }>;
  /**
   * `opts.whole`: the caller serves the content as it is after asking (a yes/no gate before the
   * original rows or bytes), so content of a regulated domain that show() would protect is held back
   * instead (regulated-gate.ts ShowPath). `opts.asking`: the caller only asks what this reader may see
   * and serves nothing, so nothing is written.
   */
  show<T>(items: readonly T[], targetOf: (item: T) => ContentLabelTarget | null, opts?: ShowPath): Promise<T[]>;
  /**
   * Refuses (ClassificationError) what may not go to the model. A caller that sends the content
   * through the answer's protect() says so with `redacts: true`; content of a regulated data domain
   * in protect mode is refused for any other caller (regulated-gate.ts). The answer may be absent.
   *
   * `models`: the models that may answer the call (ai/call-models.ts, decide/call-models.ts). A rule that
   * depends on the model is asked about those, and the call, made with the same object, is held to the
   * ones the rule lets. Without it, and without `model`, such a rule refuses: the model is not known.
   */
  useForAi(targets: readonly ContentLabelTarget[], use: AiUseOf): Promise<AiUse | void>;
  /**
   * Why the last show() left out an item, when the rule that did so is about which AI reads: the
   * permission to use AI, or a rule that keeps content on this server. Null for every other reason, which
   * reads as absence. For an unattended call that named the item: it stops with this, rather than go on
   * without it (ai-inputs/inputs.ts).
   */
  keptFromRun?(target: ContentLabelTarget): string | null;
  /**
   * `from` on what stayed behind: the item's own label, or the container whose label kept it.
   * `opts.atLeast` names, per item, a label the content going out reads as at least: what the
   * detection rules found in the text itself (mcp-egress.ts). A rule never lowers a label, so the
   * item is decided on the higher of that and its effective label.
   */
  leave<T>(items: readonly T[], targetOf: (item: T) => ContentLabelTarget | null, where: EgressDestination, opts?: LeaveOptions<T>):
    Promise<{ kept: T[]; left: Array<{ item: T; label: string; reason: string; from: EffectiveFrom }> }>;
}

/** What an AI call says of itself when it asks for its content. */
export interface AiUseOf {
  capability: string;
  /** The one model that answers, when the caller knows it. */
  model?: string;
  /** The models that may answer, when the node makes the call. */
  models?: ModelsOfCall;
  /** The caller sends the content through the answer's protect(). */
  redacts?: boolean;
}

/** What leave() takes beside the items and where they go. */
export interface LeaveOptions<T> {
  /** The id of a label the item reads as at least, or nothing. A label the policy does not have is ignored. */
  atLeast?: (item: T) => string | null | undefined;
}

/** What an accepted AI call may do with each item's value before it goes to the model. */
export interface AiUse {
  /**
   * The value as it may go: identifying details replaced under a regulated domain's protect mode, else unchanged.
   * `takenFrom`: the record a text was taken out of, whose names are protected in the text too.
   */
  protect<V>(target: ContentLabelTarget, value: V, takenFrom?: unknown): V;
  /** Whether this item goes only with its identifying details replaced or removed. */
  protects(target: ContentLabelTarget): boolean;
}

interface ReaderDeps {
  storage: Storage;
  /** `regulatedAiModes` is the operator's mode per regulated domain; absent, every domain is notify. */
  config: Pick<AimeatConfig, 'classificationMode' | 'nodeId'> & { regulatedAiModes?: readonly string[] }
    & Partial<Pick<AimeatConfig, 'approvedClients' | 'approvedClientList'>>;
}

/** What the reader decided about one target: nothing (classification off there), or its label. */
interface Decided {
  target: ContentLabelTarget;
  label: ClassificationLabel;
  /** The merged policy the label came from, for comparing it with an exception's label. */
  policy: ClassificationPolicy;
  /** Whether the label is the item's own or one of its containers' (effective.ts). */
  from: EffectiveFrom;
  /** For a comment that takes the label of what it is on: that document or row (effective.ts). */
  on?: ContentLabelTarget;
}

/**
 * The policy of each scope where classification is on; a scope where it is off is absent. The same
 * decision as policy.ts classificationActiveFor + policyFor, with each level read once: the node's
 * policy once for all scopes, and each scope's own level (the organism's, or the owner's for any
 * personal scope) once, as the switch in owner mode and as the layer of the merge. Off reads nothing.
 */
export async function activePolicies(deps: ReaderDeps, scopes: Iterable<string>): Promise<Map<string, ClassificationPolicy>> {
  const out = new Map<string, ClassificationPolicy>();
  const mode = deps.config.classificationMode;
  if (mode !== 'all' && mode !== 'owner') return out;
  const unique = [...new Set(scopes)];
  if (!unique.length) return out;
  const node = await readNodePolicy(deps.storage, deps.config.nodeId);
  await Promise.all(unique.map(async s => {
    const org = scopeOrganism(s);
    const layer = (await readLevel<PolicyLayer>(deps.storage, deps.config.nodeId, org ? 'organism' : 'owner', org ?? ownerOfScope(s) ?? s, node)).policy;
    if (mode === 'all' || layer?.enabled === true) out.set(s, mergePolicy(node, layer));
  }));
  return out;
}

/**
 * The EFFECTIVE label of each target where classification is on, in one pass: the policies once
 * (see activePolicies), then per scope the content's own labels and every distinct container's in
 * one batch per kind and scope (effective.ts effectiveLabels), the scopes concurrently. A row with
 * no label of its own takes its row space's (decided 2026-09-29). Off reads nothing. `atLeast[i]` is
 * a label target i reads as at least (leave()'s LeaveOptions): the higher of the two decides.
 */
async function decideAll(
  deps: ReaderDeps, targets: ReadonlyArray<ContentLabelTarget | null>, atLeast?: ReadonlyArray<string | null | undefined>,
): Promise<Array<Decided | null>> {
  if (deps.config.classificationMode === 'off') return targets.map(() => null);
  const policies = await activePolicies(deps, targets.filter((t): t is ContentLabelTarget => !!t).map(t => t.scope));
  const out: Array<Decided | null> = targets.map(() => null);
  await Promise.all([...policies].map(async ([scope, policy]) => {
    const idx = targets.map((t, i) => (t && t.scope === scope ? i : -1)).filter(i => i >= 0);
    const eff = await effectiveLabels(deps.storage, policy, idx.map(i => targets[i]!));
    for (const i of idx) {
      const t = targets[i]!;
      const e = eff.get(targetId(t));
      const stored = labelById(policy, e?.label) ?? labelById(policy, policy.defaultLabel);
      const floor = labelById(policy, atLeast?.[i]);
      const raised = !!floor && floor.status === 'active' && (!stored || floor.rank > stored.rank);
      const label = raised ? floor : stored;
      if (label) out[i] = { target: t, label, policy, from: raised ? 'own' : e?.from ?? 'own', ...(!raised && e?.on ? { on: e.on } : {}) };
    }
  }));
  return out;
}

/** What an audit row or a refusal adds when the label came from a container, not the item itself. */
const viaContainer = (d: Decided): string => (d.from === 'own' ? '' : ` (from its ${d.from})`);

/** An item's address in the map exceptionsFor() answers: scope, kind and key. */
const exceptionKey = (t: ContentLabelTarget) => `${t.scope}\u0000${t.kind}\u0000${t.key}`;

/**
 * An exception covers its item only while the item's label is no stricter than the label it was
 * made for: a later raise, by rank or by any field (weakerFields), lapses it, and so does a label
 * the policy no longer has. A person who raises an item's label is not overridden by an older
 * exception made for the weaker one (TARGET-082 second review, finding S2).
 */
function stillCovers(e: ClassificationException, d: Decided): boolean {
  if (!e.label || e.label === d.label.id) return true;
  const was = labelById(d.policy, e.label);
  if (!was) return false;
  return d.label.rank <= was.rank && weakerFields(was, d.label).length === 0;
}

/**
 * What the regulated-domain check (regulated-gate.ts) asks of an exception for the item at its index
 * `k`, where `at[k]` is that item's index in `decided`: stillCovers when a label was decided, and in
 * force otherwise (classification off for the item, where no label can have been raised past it).
 */
function covers(decided: ReadonlyArray<Decided | null>, at: readonly number[]): Covers {
  return (e, k) => {
    const d = decided[at[k]!];
    return d ? stillCovers(e, d) : true;
  };
}

/**
 * The person's exceptions in force for these decided items, by exceptionKey(), one list read per
 * scope, each kept only while it still covers the item's current label (stillCovers). A comment that
 * takes the label of what it is on is opened by an exception for that document or row too: the person
 * who let an AI read the document let it read the thread on it. No items reads nothing.
 */
async function exceptionsFor(deps: ReaderDeps, decided: readonly Decided[]): Promise<Map<string, ClassificationException[]>> {
  const out = new Map<string, ClassificationException[]>();
  if (!decided.length) return out;
  const byScope = new Map<string, Decided[]>();
  for (const d of decided) byScope.set(d.target.scope, [...(byScope.get(d.target.scope) ?? []), d]);
  await Promise.all([...byScope].map(async ([scope, items]) => {
    const found = await activeExceptionsFor(deps, scope, items.flatMap(d => (d.on ? [d.target, d.on] : [d.target])));
    for (const d of items) {
      const list = [d.target, ...(d.on ? [d.on] : [])].flatMap(t => found.get(`${t.kind}\u0000${t.key}`) ?? []);
      const live = list.filter(e => stillCovers(e, d));
      if (live.length) out.set(exceptionKey(d.target), live);
    }
  }));
  return out;
}

/** One show() that reveals more items than this of one audited label writes one row for them. */
const AUDIT_SHOWN_ITEMS = 3;

/** The owner an audit row belongs to: the person behind a personal scope, null for an organism. */
const auditOwnerOf = (scope: string): string | null => ownerOfScope(scope);

/** `unattended`: the node's own run with nobody present, whose one AI is the model it calls. */
function makeReader(deps: ReaderDeps, who: Pick<ContentReader, 'kind' | 'identity' | 'principal' | 'auth'>, unattended = false): ContentReader {
  // The owner this reader acts for: an AI reads for its owner, a visitor from another node is its
  // home identity and no local account.
  const foreign = !!who.auth && isForeignPrincipal(who.auth);
  const ownerName = foreign ? null
    : who.auth ? (who.auth.owner.includes('@') ? localAccountOf(who.auth.owner) : who.auth.owner)
    : localAccountOf(who.identity);
  const owner = who.kind === 'anonymous' ? null
    : foreign ? who.auth!.owner
    : ownerName ? `${ownerName}@${deps.config.nodeId}` : null;
  const inside = audienceCheck(deps.storage, { owner, ownerName });
  // An agent's clearance (plan doc-mvdipuyqraas, L2.2): one agent read per reader, only when asked.
  const clearance = clearanceFor(deps, who);
  // A label that refuses an outside model (plan doc-mvlftkh9zmc9, C3.4): one agent read, only when asked.
  const external = externalAiFor(deps, who);
  // A regulated data domain's mode for an outside model (feature audit item 1.3): asked after the
  // label's own decisions, for what they let through.
  const regulated = regulatedGate(deps, who, external);
  // The permission of the one whose material it is, for the organism or the workspace it sits in. No
  // exception and no app opens it: only a new permission does (permission-gate.ts).
  const permission = permissionGate(deps, { kind: who.kind, principal: who.principal, account: ownerName }, external);
  const warnings: ContentReader['warnings'] = [];
  const audit = (d: Decided, action: ClassificationAuditEvent['action'], purpose?: string) => recordClassificationAudit({
    scope: d.target.scope, ownerGaii: auditOwnerOf(d.target.scope), kind: d.target.kind, key: d.target.key,
    label: d.label.id, reader: who.principal || 'anonymous', readerKind: who.kind, action, purpose: purpose ?? null,
  });
  /** The audited items one show() revealed: a few one row each, more one row per scope and label. */
  const auditShown = (shown: Decided[]) => {
    const groups = new Map<string, Decided[]>();
    for (const d of shown) {
      const g = `${d.target.scope}\u0000${d.target.kind}\u0000${d.label.id}`;
      groups.set(g, [...(groups.get(g) ?? []), d]);
    }
    for (const list of groups.values()) {
      if (list.length <= AUDIT_SHOWN_ITEMS) { for (const d of list) audit(d, 'shown'); continue; }
      const d = list[0]!;
      recordClassificationAudit({
        scope: d.target.scope, ownerGaii: auditOwnerOf(d.target.scope), kind: d.target.kind, key: `*:${d.label.id}`,
        label: d.label.id, reader: who.principal || 'anonymous', readerKind: who.kind, action: 'shown', purpose: null,
        count: list.length,
      });
    }
  };
  const warn = (d: Decided) => {
    if (!warnings.some(w => w.key === d.target.key)) warnings.push({ key: d.target.key, label: d.label.id, name: d.label.name.en });
  };
  // What an unattended run asked a model for and got, with whether that model is on this server. The run
  // states no program, so the model it calls is the AI the rules are about, and useForAi() has judged it.
  const accepted = new Map<string, { local: boolean }>();
  /** Why show() left an item out because of which AI reads (ContentReader.keptFromRun). */
  const keptBack = new Map<string, string>();

  /**
   * The model the checks of useForAi() judge. A rule here that depends on the model holds `use.models` to
   * the models it lets, and the strictest of those is judged: one outside this server, when there is one.
   * Unchanged when no such rule is in force, so nothing is planned then.
   */
  const judgedModel = async (targets: readonly ContentLabelTarget[], use: AiUseOf, decided: ReadonlyArray<Decided | null>): Promise<string | undefined> => {
    if (!use.models) return use.model;
    const label = decided.some(d => !!d && refusesExternalAi(d.label));
    const allowed = await permission.modelRule(targets);
    const domain = await regulated.modelRule(targets, use, covers(decided, targets.map((_, i) => i)));
    if (!label && !allowed && !domain) return use.model;
    const localOnly = label || !!domain?.localOnly;
    const { left, first } = await use.models.narrow(ref => (!localOnly || isLocalModelRef(ref)) && (!allowed || allowed(ref)));
    // Content judged for a model on this server goes as it is, so no fallback takes it elsewhere.
    if (left.length && left.every(isLocalModelRef)) use.models.hold(isLocalModelRef);
    return left.find(ref => !isLocalModelRef(ref)) ?? left[0] ?? first;
  };

  return {
    ...who,
    warnings,

    async show(given, targetOf, opts) {
      // The node's own work (a background run with no caller) is not a reader of content here, so
      // it reads nothing; what it sends to a model still passes useForAi.
      if (who.kind === 'system') return [...given];
      // A question whether this reader may see the items (ShowPath.asking) serves nothing, so it leaves no
      // audit row, no exception use and no warning, and it is about the labels alone.
      const asking = !!opts?.asking;
      const refused = (d: Decided, purpose: string) => { if (!asking) audit(d, 'refused', purpose); };
      const used = (e: ClassificationException, purpose: string) => { if (!asking) recordExceptionUse(e, who.principal, who.kind, purpose); };
      // A record a moderator decided against is gone for every reader but its owner and the operator.
      const items = asking ? [...given] : await withoutDecidedRecords(deps.storage, given, targetOf, { principal: who.identity, auth: who.auth });
      const targets = items.map(targetOf);
      const decided = await decideAll(deps, targets);
      // "The AI cannot send what it cannot see" (decided 2026-09-30): a person's 'ai-send' exception
      // in force for an item hidden from AI shows it to an AI reader. Read only when such an item is here.
      // A forwarded call of a member account (auth/jwt.ts `relay`) answers to the person's home node,
      // so for it an item that may not leave its organism stays here, as leave() keeps it behind
      // (federation phase 3; plan doc-mxm3wlczgwvg §5). A person's 'leave' exception opens it.
      const relay = !!who.auth?.relay;
      const keptInOrganism = (d: Decided) => relay && !d.label.mayLeaveOrganism && !!scopeOrganism(d.target.scope);
      const excepted = who.kind === 'ai' || relay
        ? await exceptionsFor(deps, decided.filter((d): d is Decided => !!d && ((who.kind === 'ai' && d.label.aiVisibility === 'hidden') || keptInOrganism(d))))
        : new Map<string, ClassificationException[]>();
      // What the label lets through, with the index it came from, for the regulated domain's check.
      const passed: Array<{ i: number; item: typeof items[number] }> = [];
      const shown: Decided[] = [];
      for (let i = 0; i < items.length; i++) {
        const pass = (item: typeof items[number]) => passed.push({ i, item });
        const d = decided[i];
        if (!d) { pass(items[i]); continue; }
        if (!(await inside(d.label.audience, d.target.scope))) { refused(d, `audience${viaContainer(d)}`); continue; }
        // Above the agent's clearance: hidden and counted, whatever exception the person made for
        // AI reading, because the clearance is the owner's limit on this one agent.
        if (await clearance.refuses(d.label, d.policy)) { refused(d, `clearance${viaContainer(d)}`); continue; }
        // Only a model on this machine reads it, and no exception opens that (external-ai.ts).
        if (!accepted.has(exceptionKey(d.target)) && await external.refuses(d.label)) {
          refused(d, `outside model${viaContainer(d)}`);
          keptBack.set(exceptionKey(d.target), `Its classification, ${d.label.name.en}${viaContainer(d)}, lets only an AI model on this server read it.`);
          continue;
        }
        if (keptInOrganism(d)) {
          const leave = (excepted.get(exceptionKey(d.target)) ?? []).find(e => e.action === 'leave');
          if (!leave) { refused(d, `federation: organism${viaContainer(d)}`); continue; }
          used(leave, `federation:${who.auth!.relay}`);
        }
        // An anonymous reader is read the strictest way, as an AI (decided 2026-09-30): nothing
        // tells who is behind it, so what the label hides from an AI does not reach it either.
        if (who.kind === 'ai' || who.kind === 'anonymous') {
          if (d.label.aiVisibility === 'hidden') {
            const aiSend = (excepted.get(exceptionKey(d.target)) ?? []).find(e => e.action === 'ai-send');
            if (!aiSend) { refused(d, `hidden from AI${viaContainer(d)}`); continue; }
            used(aiSend, 'shown');
            pass(items[i]);
            continue;
          }
          if (d.label.audit && !asking) shown.push(d);
          if (d.label.aiVisibility === 'warning' && !asking) {
            warn(d);
            const item = items[i];
            pass(item && typeof item === 'object' && !Array.isArray(item)
              ? { ...item, classificationWarning: { label: d.label.id, name: d.label.name.en, says: CLASSIFIED_WARNING } } as typeof item
              : item);
            continue;
          }
        }
        pass(items[i]);
      }
      if (shown.length) auditShown(shown);
      const accept = (i: number) => { const t = targets[i]; return t ? accepted.get(exceptionKey(t)) : undefined; };
      const keep = (i: number, why: string) => { const t = targets[i]; if (t) keptBack.set(exceptionKey(t), why); };
      const judged = passed.filter(p => !accept(p.i));
      const barred = new Map((await permission.barred(judged.map(p => targets[p.i]), { asking })).map((why, k) => [judged[k]!.i, why]));
      for (const [i, why] of barred) if (why) keep(i, why);
      const allowed = passed.filter(p => !barred.get(p.i));
      // What a model on this server was accepted for goes whole: a domain's mode is about a model elsewhere.
      const elsewhere = allowed.filter(p => !accept(p.i)?.local);
      const gated = await regulated.show(elsewhere.map(p => p.item), elsewhere.map(p => targets[p.i]), covers(decided, elsewhere.map(p => p.i)), opts);
      const shownAt = new Map(elsewhere.map((p, k) => [p.i, gated[k]!]));
      for (const [i, x] of shownAt) if (x === HELD) keep(i, 'It is in a regulated data domain that this AI may not read here.');
      return allowed.map(p => (shownAt.has(p.i) ? shownAt.get(p.i)! : p.item)).filter((x): x is typeof items[number] => x !== HELD);
    },

    keptFromRun: target => keptBack.get(exceptionKey(target)) ?? null,

    async useForAi(targets, asked) {
      const decided = await decideAll(deps, targets);
      const use = { ...asked, model: await judgedModel(targets, asked, decided) };
      const refused: Decided[] = [];
      // An app does what it is built for (decided 2026-09-30): content hidden from AI goes into the
      // app's AI call, and the act is recorded as an automatic exception, one per scope and label.
      const app = who.kind === 'human' && !!who.auth?.roles.includes('app');
      const appActs = new Map<string, { d: Decided; n: number }>();
      let toOutsideModel = false;
      // The items refused only because they rank above the agent's clearance, so the refusal can
      // name the clearance and where the owner changes it (secaudit2026oct22, lead 494).
      const aboveClearance: Decided[] = [];
      for (const d of decided) {
        if (!d) continue;
        const outside = who.kind !== 'system' && !(await inside(d.label.audience, d.target.scope));
        if (outside) { refused.push(d); continue; }
        if (await clearance.refuses(d.label, d.policy)) { refused.push(d); aboveClearance.push(d); continue; }
        // Where the model runs decides, whoever asked, and an app does not open it (external-ai.ts).
        if (modelRefuses(d.label, use.model)) { refused.push(d); toOutsideModel = true; continue; }
        if (d.label.aiVisibility === 'hidden') {
          if (!app) { refused.push(d); continue; }
          const g = `${d.target.scope}\u0000${d.label.id}`;
          appActs.set(g, { d: appActs.get(g)?.d ?? d, n: (appActs.get(g)?.n ?? 0) + 1 });
          continue;
        }
        if (d.label.aiVisibility === 'warning') warn(d);
      }
      const purpose = [use.capability, use.model].filter(Boolean).join(' ');
      if (refused.length) {
        for (const d of refused) audit(d, 'refused', purpose);
        const names = [...new Set(refused.map(d => d.label.name.en))].join(', ');
        const limit = aboveClearance.length ? await clearance.limitName(aboveClearance[0].policy) : null;
        const agentName = who.principal.includes('#') ? who.principal.slice(0, who.principal.indexOf('#')) : who.principal;
        const keys = `${refused.slice(0, 5).map(d => d.target.key).join(', ')}${refused.length > 5 ? ', …' : ''}`;
        const raise = `the owner can raise that limit on the agent's page at /profile?tab=agents&agent=${encodeURIComponent(agentName)}`;
        // Refused by the clearance alone: say so, and what the clearance is, in plain words.
        const head = limit && aboveClearance.length === refused.length
          ? `${refused.length} of the items for this AI call are classified ${names}, which is more than the agent ${agentName} may read: ${keys}. `
            + `The agent may read content classified at most ${limit}, the limit its owner set for it. Leave these items out, or ${raise}.`
          : `${refused.length} of the items for this AI call are classified ${names}, which no AI may read here: ${keys}. Leave them out, or ask the person who owns them.`
            + (limit ? ` The agent ${agentName} may read content classified at most ${limit}, the limit its owner set for it; ${raise}.` : '');
        throw new ClassificationError('CLASSIFIED', 403,
          head + (toOutsideModel ? ' Content whose label refuses an outside model reaches only a model on this machine (a local: model).' : ''));
      }
      const perm = await permission.use(targets, use);
      if (perm.refusal) throw new ClassificationError('CLASSIFIED', 403, perm.refusal);
      // A regulated data domain's mode decides next, for what the label let through; an app does not
      // open it either (regulated-gate.ts).
      const reg = await regulated.use(targets, use, covers(decided, targets.map((_, i) => i)));
      if (reg.refused.length) throw new ClassificationError('CLASSIFIED', 403, regulatedRefusalMessage(reg.refused));
      // Recorded only once the call is accepted: a refused call sends nothing to the AI, so it has
      // no automatic exception to record (secaudit 2026-10-10 I10).
      reg.accept();
      perm.accept();
      for (const { d, n } of appActs.values()) {
        const appId = who.auth?.app ?? who.principal;
        await recordAutoException(deps, {
          by: who.principal, app: who.auth?.app ?? null, scope: d.target.scope, target: { kind: d.target.kind, key: d.target.key },
          label: d.label.id, action: 'ai-send', destination: `ai:${purpose || 'call'}`, count: n,
          reason: `app ${appId} gave ${n === 1 ? 'an item' : `${n} items`} classified ${d.label.name.en}, which no AI may read, to an AI (${purpose || 'call'})`,
        });
      }
      for (const d of decided) if (d && d.label.audit) audit(d, 'used', purpose);
      // The call is accepted: the usage event records the highest rank it carries (ai-use-rank.ts).
      for (const d of decided) if (d) noteAiContentRank(d.label.rank);
      if (unattended) for (const t of targets) accepted.set(exceptionKey(t), { local: isLocalModelRef(use.model) });
      // Nothing to protect answers nothing, as useForAi always did.
      return reg.protects ? { protect: reg.protect, protects: reg.protectsItem } : undefined;
    },

    async leave(items, targetOf, where, opts) {
      const targets = items.map(targetOf);
      const decided = await decideAll(deps, targets, opts?.atLeast ? items.map(opts.atLeast) : undefined);
      const destination = destinationOf(where);
      // What stays behind, per item: the organism rule, or (for an AI) a label that hides it from AI.
      // Above an agent's clearance it stays behind too: an agent does not send out what it may not read.
      const aboveClearance = await Promise.all(decided.map(d => (d ? clearance.refuses(d.label, d.policy) : false)));
      // An AI that is a model elsewhere does not carry out what only a local model may read.
      const outsideModel = await Promise.all(decided.map(d => (d ? external.refuses(d.label) : false)));
      const why: Array<'organism' | 'ai' | 'clearance' | 'external' | null> = decided.map((d, i) => {
        if (!d) return null;
        if (aboveClearance[i]) return 'clearance';
        if (outsideModel[i]) return 'external';
        // The rule is about leaving an ORGANISM, wherever the copy goes. A person's own content is
        // theirs to send: the default label (internal) may not leave an organism, and binding
        // personal content to it would stop every person's own public records at the border.
        if (!d.label.mayLeaveOrganism && scopeOrganism(d.target.scope)) return 'organism';
        // An AI sending content out (decided 2026-09-30): "jos ... tekoäly tekee päätöksen lähettää
        // tietoa jonnekin ulospäin muualle kuin itselleen niin sitten tämä sääntö on validi". What a
        // label hides from AI stays behind, the person's own content included. Anonymous as an AI.
        if ((who.kind === 'ai' || who.kind === 'anonymous') && d.label.aiVisibility === 'hidden') return 'ai';
        return null;
      });
      // An app does what it is built for: nothing stays behind, and the act is an exception.
      const app = who.kind === 'human' && !!who.auth?.roles.includes('app');
      // A person's exception in force lets an item through: 'leave' for any reader and destination,
      // 'ai-send' when the reader is an AI. Read only when something would stay behind.
      const active = app ? new Map<string, ClassificationException[]>()
        : await exceptionsFor(deps, decided.filter((d, i): d is Decided => !!d && !!why[i] && why[i] !== 'clearance' && why[i] !== 'external'));
      // What the label keeps goes on to the regulated domain's check, by index (regulated-gate.ts).
      const keptAt: number[] = [];
      const left: Array<{ item: typeof items[number]; label: string; reason: string; from: EffectiveFrom }> = [];
      const appActs = new Map<string, { d: Decided; n: number }>();
      for (let i = 0; i < items.length; i++) {
        const d = decided[i];
        const rule = why[i];
        if (!d || !rule) { keptAt.push(i); continue; }
        // No exception and no app rule opens what the agent's clearance closes.
        if (rule === 'clearance') {
          audit(d, 'refused', `${where.kind}: clearance${viaContainer(d)}`);
          left.push({ item: items[i], label: d.label.id, from: d.from,
            reason: `classified ${d.label.name.en}${viaContainer(d)}, above what this agent may read. Its owner sets what it may read on the agent's page.` });
          continue;
        }
        if (rule === 'external') {
          audit(d, 'refused', `${where.kind}: outside model${viaContainer(d)}`);
          left.push({ item: items[i], label: d.label.id, from: d.from,
            reason: `classified ${d.label.name.en}${viaContainer(d)}, which only a model on this machine may read.` });
          continue;
        }
        if (app) {
          const g = `${d.target.scope}\u0000${d.label.id}`;
          appActs.set(g, { d: appActs.get(g)?.d ?? d, n: (appActs.get(g)?.n ?? 0) + 1 });
          keptAt.push(i);
          continue;
        }
        const matching = (active.get(exceptionKey(d.target)) ?? [])
          .find(e => e.action === 'leave' || (e.action === 'ai-send' && who.kind === 'ai'));
        if (matching) {
          recordExceptionUse(matching, who.principal || 'anonymous', who.kind, destination);
          keptAt.push(i);
          continue;
        }
        audit(d, 'refused', `${where.kind}${viaContainer(d)}`);
        left.push({
          item: items[i], label: d.label.id, from: d.from,
          reason: rule === 'organism'
            ? `classified ${d.label.name.en}${viaContainer(d)}, which may not leave its organism. ${EXCEPTION_HINT}`
            : `classified ${d.label.name.en}${viaContainer(d)}, which no AI may send out. ${EXCEPTION_HINT}`,
        });
      }
      for (const { d, n } of appActs.values()) {
        const appId = who.auth?.app ?? who.principal;
        await recordAutoException(deps, {
          by: who.principal, app: who.auth?.app ?? null, scope: d.target.scope, target: { kind: d.target.kind, key: d.target.key },
          label: d.label.id, action: 'leave', destination, count: n,
          reason: `app ${appId} sent ${n === 1 ? 'an item' : `${n} items`} classified ${d.label.name.en} out (${destination})`,
        });
      }
      // A regulated data domain whose mode an AI reader may not read keeps the item behind too.
      const held = await regulated.leave(keptAt.map(i => targets[i]), covers(decided, keptAt));
      const barred = await permission.barred(keptAt.map(i => targets[i]));
      const out: typeof items[number][] = [];
      keptAt.forEach((i, k) => {
        const reason = barred[k] ?? held[k];
        if (!reason) { out.push(items[i]); return; }
        const d = decided[i];
        left.push({ item: items[i], label: d?.label.id ?? '', from: d?.from ?? 'own', reason });
      });
      return { kept: out, left };
    },
  };
}

/** What a refusal to let content leave says the person can do about it. */
export const EXCEPTION_HINT = 'The person can make an exception with a written reason in their Data Wallet.';

/** A destination as the exceptions list and the audit name it. */
function destinationOf(where: EgressDestination): string {
  switch (where.kind) {
    case 'export': return where.organismId ? `export:${where.organismId}` : 'export';
    case 'share': return `share:${where.organismId}/${where.ws}`;
    case 'federation': return `federation:${where.peer}`;
    case 'external': return `external:${where.to}`;
  }
}

/** What the answer says about a warning-classified item an AI was shown. */
export const CLASSIFIED_WARNING = 'This content is classified. Use it only for the task you were given, and do not copy it anywhere else.';

/**
 * What an AI-call answer spreads into itself: the warning-classified items this reader was given,
 * with what that asks of the model, or nothing when there were none.
 *   res.json(success(nodeId, { ...answer, ...warningsNote(reader) }));
 */
export function warningsNote(reader: Pick<ContentReader, 'warnings'>): { classification_warnings?: Array<{ key: string; label: string; name: string; says: string }> } {
  if (!reader.warnings.length) return {};
  return { classification_warnings: reader.warnings.map(w => ({ ...w, says: CLASSIFIED_WARNING })) };
}

/** The reader behind a request. No credential is an anonymous reader. */
export function readerFor(deps: ReaderDeps, auth: ReaderAuth | null | undefined): ContentReader {
  const kind = readerKindOf(auth);
  if (!auth || kind === 'anonymous') return makeReader(deps, { kind: 'anonymous', identity: '', principal: '', auth: null });
  return makeReader(deps, {
    kind,
    identity: resolveIdentity(auth, deps.config.nodeId),
    principal: callerPrincipal(auth, deps.config.nodeId),
    auth,
  });
}

/**
 * The reader behind an extension's caller (`ctx.caller`), which already carries its identity.
 * `unattended`: the node's own run for the person, with nobody and no other program asking
 * (ai-jobs/starter.ts unattendedReader). Its show() gives what its useForAi() accepted for the model.
 */
export function readerForCaller(
  deps: ReaderDeps, caller: { gaii: string; owner: string; roles: string[]; scopes?: string[] }, how: { unattended?: boolean } = {},
): ContentReader {
  const kind = readerKindOf(caller);
  return makeReader(deps, {
    kind: kind === 'anonymous' ? 'ai' : kind,
    identity: caller.gaii,
    principal: caller.gaii,
    auth: { sub: caller.gaii, owner: caller.owner, roles: caller.roles, scopes: caller.scopes },
  }, how.unattended);
}

/**
 * The reader behind a node MCP session. Every such session is an agent (mcp/index.ts refuses any
 * other credential), so its tools hold the agent's identity and the request's scopes, not a token.
 */
export function readerForAgent(deps: ReaderDeps, agentGaii: string, scopes: readonly string[] = []): ContentReader {
  const owner = localAccountName(agentGaii);
  return makeReader(deps, {
    kind: 'ai',
    identity: agentGaii,
    principal: agentGaii,
    auth: { sub: agentGaii, owner, roles: ['agent'], scopes: [...scopes] },
  });
}

/**
 * The node's own work with no caller: a scheduled job, a background run. It acts in `identity`'s
 * data space. Content it sends to a model still passes useForAi, because what reaches a model is
 * decided by the content's label, not by who asked.
 */
export function systemReader(deps: ReaderDeps, identity: string): ContentReader {
  return makeReader(deps, { kind: 'system', identity, principal: identity, auth: null });
}
