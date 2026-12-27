/**
 * @file src/services/classification/labels.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one place a classification label is set, reviewed and read (TARGET-082). Every
 *   surface calls these functions (REST, MCP and extensions from V5), so the rules below hold on
 *   every surface because they are written once.
 *
 *   THE RULES (decided 2026-09-29, spec §8; TARGET-081 brought them to the node):
 *   - A person's label is LOCKED. An AI or a detection rule never changes it; what they have to say
 *     becomes a suggestion the person accepts or rejects.
 *   - An AI never lowers a label, and a rule never lowers a label.
 *   - Lowering from a label marked lowerNeedsJustification needs a written reason.
 *   - An AI relaying a person's own words passes them in `humanSaid`, verbatim. A raise (a label at
 *     least as strict on every field) then counts as the person's (source human-via-ai, locked) and
 *     the words stay on the record, whatever the AI mode, also over a label a person set. A lowering
 *     waits as a suggestion with why PERSON_APPROVES and the words on it (decided 2026-09-30).
 *   - An agent holding classification:decide decides as the person does (label-core.ts decidesAlone):
 *     its set applies also when it lowers or changes a locked label, and it accepts and rejects a
 *     suggestion alone. The label then carries source `ai` and the agent's name. It decides only on
 *     content it may read (decides-on.ts); on anything else it labels as an agent without the right.
 *   - Who is an AI is decided from the credential (reader-kind.ts), never from what the caller says.
 *   - The policy's AI mode decides the rest: off refuses an AI's label, suggest keeps it waiting for
 *     a person, auto applies a raise at or above the confidence threshold.
 *
 *   ONE LABEL PER DOCUMENT (decided 2026-09-30). A workspace document or an organism record is
 *   stored under several keys (bare, `.draft`, `.latest`, `.version.N`); memoryTarget gives them all
 *   the document's address (documentKeyOf), so a label on any copy is the document's. A label a copy
 *   carried under its own key before this reads into the document's label, the strictest one wins,
 *   and the next write folds those rows into the document's row (currentRow).
 *
 *   WHO MAY LABEL WHAT: personal content only by its owner or the owner's own agents and apps, and
 *   the owner names an agent's or app's namespace to label what it holds (targetOf `owner`).
 *   Organism content by whoever the organism namespace rule lets read it (to read the label) or
 *   write it (to set or review one): a workspace's content needs the workspace read decision, the
 *   organism's meta namespace its creator or an admin, an ecosystem app its data-area grant. And
 *   nobody outside the reader audience of the label content carries now reads or moves it.
 *   AN APP DOES WHAT IT IS BUILT FOR (decided 2026-09-30). An app credential lowers a label without a
 *   justification being demanded, and accepts a suggestion that lowers one; each such lowering is
 *   recorded in the exceptions list (exceptions.ts) with the app and the act as its reason. An AI
 *   credential keeps every refusal it had.
 *
 *   CONTAINERS (plan doc-mvdipuyqraas, L1). An organism, a workspace, a board and an app carry a
 *   label with the same row, history, source, lock and rules as content; containers.ts says where it
 *   is stored and who may read or set it, and the label read reports the content's EFFECTIVE label
 *   beside its own (effective.ts): the highest of its own and its containers'.
 *
 *   The shared shapes (ClassificationError, LabelActor, …) live in label-core.ts and the label
 *   address and batch read (memoryTarget, labelsFor, …) in label-rows.ts; this file re-exports them.
 * @structure labelActorOf() · fileTarget() · fileAddressOf() · setLabel() · reviewLabel() ·
 *   targetOf() · namedTargetOf() · readContentLabel() · labelForException(); re-exported: ClassificationError ·
 *   ClassificationDeps · LabelActor · isOwnerPerson() · isAppActor() · appNameOf() · documentKeyOf() ·
 *   memoryTarget() · labelAddressOf() · documentContentKeys() · labelsFor() · targetId() · rowTarget() · rowSpaceTarget()
 * @usage
 *   const actor = labelActorOf(req.auth!, config.nodeId);
 *   await setLabel({ storage, config }, actor, memoryTarget(owner, key), { label: 'luottamuksellinen' });
 * @version-history
 *   v1.16.0 — 2026-12-24 — An agent holding classification:decide lowers a label and reviews a suggestion
 *     alone; one without it is answered with the permission ask, SCOPE_DENIED, in place of PERSON_REQUIRED
 *     (security review, item 50.5d; Jouni, 2026-12-24).
 *   v1.15.0 — 2026-12-22 — A row is labelled at its space's namespace, looked up in the workspace
 *     (row-address.ts, row-target.ts), so its label holds whatever the space is called and an unknown
 *     space is refused. With no `row_id` the target is the row space itself, set by the organism's
 *     creator or an admin. A row with no label of its own has its space's when a change is compared,
 *     so an AI does not lower it and a person gives the reason the space's label asks for.
 *   v1.14.0 — 2026-12-14 — A label row is written on the row the decision read
 *     (storage putContentLabel with `unchangedSince`); when another write landed in between, set and review decide
 *     again on the fresh row, so a rule's or an AI's write decided on the older row no longer
 *     overwrites a person's newer locked label. After ten such conflicts in a row the write answers 409
 *     LABEL_CHANGED (secaudit 2026-12, F-4c6e9c46a1).
 *   v1.13.0 — 2026-12-14 — The label read, set, review and an exception ask the reader audience of the
 *     content's effective label too, not only of its own: a member whom a workspace's, organism's or
 *     app's label keeps away from the content no longer reads or moves its label (secaudit 2026-12,
 *     F-b4b65367ba).
 *   v1.12.1 — 2026-11-28 — labelActorOf refuses the minted anonymous token too (isAnonymousPrincipal), which the reader kind reads as an AI (secaudit2026nov26).
 *   v1.12.0 — 2026-11-20 — namedTargetOf: a hosted app named without `.html` is resolved before the
 *     target is made, unless an ecosystem app has that exact name (services/app-record/app-ref.ts).
 *   v1.11.1 — 2026-10-27 — setLabel and reviewLabel follow memory:read-as-owner as readContentLabel
 *     does: on a record the caller may not read with owner_scope, a label write applies nothing and
 *     waits as a suggestion for the person (PERSON_REVIEWS), answering the policy default and
 *     READ_AS_OWNER_NOTE, never the record's label, source or lock. A review an AI relays with the
 *     person's words works there as before, and its answer is masked the same way (secaudit2026oct26).
 *   v1.11.0 — 2026-10-22 — readContentLabel follows memory:read-as-owner (owner-scope-labels.ts): a
 *     record of the owner or a sibling that the caller may not read with owner_scope answers as one
 *     with no stored label, and the view carries READ_AS_OWNER_NOTE (secaudit 2026-10, v77).
 *   v1.10.0 — 2026-10-18 — The audience cap (plan doc-mvdipuyqraas, L3): setLabel tells the label-raise
 *     listener (label-core.ts labelRaised) of every applied raise, so content over the new label's cap
 *     is lowered; labelForException({ audience }) takes a container and records the effective label.
 *   v1.9.0 — 2026-10-18 — Container labels (plan doc-mvdipuyqraas, L1.1-L1.3): targetOf takes kind
 *     organism, workspace, board and app; assertMayLabel hands a container to containers.ts; the
 *     label read carries `effective` ({ label, from }); an exception is refused for a container. The
 *     shared shapes moved to label-core.ts and the address and batch read to label-rows.ts
 *     unchanged (the 800-line limit), re-exported here.
 *   v1.8.2 — 2026-10-13 — The organism namespace rule is asked with the actor's scopes, which the
 *     fenced-space rule reads (services/place/fenced-space.ts; a session that covers organism:direct
 *     writes a record space that names extensions directly, ruled 2026-10-13).
 *   v1.8.1 — 2026-10-05 — The account holder in person is asked with isOwnerInPerson (utils/gaii.ts;
 *     secaudit 2026-10, C4).
 *   v1.8.0 — 2026-10-05 — A file shared into an organism workspace takes the organism's
 *     classification: fileTarget(owner, key, workspaceRef) answers the organism's address, and
 *     fileAddressOf moves a label request that names only the holder and key there too (Jouni,
 *     2026-10-05; secaudit 2026-10, DATA-4).
 *   v1.7.0 — 2026-09-30 — TARGET-082 second review. An AI does not reject a suggestion that would
 *     protect the content more, even with relayed words (S6); the accept refusal names the Data
 *     Wallet; LabelActor carries the credential's scopes for the node level (S1).
 *   v1.6.0 — 2026-09-30 — Decided by Jouni 2026-09-30. An app's lowering (set or an accepted
 *     suggestion) is not refused for a missing justification and is recorded as an automatic
 *     exception; LabelActor carries the app id; labelForException() for a person's exception.
 *   v1.5.0 — 2026-09-30 — Decided by Jouni 2026-09-30. humanSaid from an AI raises at once and
 *     otherwise waits for the person (PERSON_APPROVES), which an AI cannot accept even with the
 *     person's words. One label per document: every copy's key maps to the document's address, a
 *     copy's own older label reads into it (strictest wins) and is folded away on the next write.
 *   v1.4.0 — 2026-09-29 — TARGET-082 review. A row, its audit row and its change event name the
 *     owner GHII even for content an agent or an app holds, and targetOf takes `owner` for such a
 *     namespace (finding 1). "Lower" compares what the labels do, field by field, not the rank alone
 *     (finding 3). A row keeps its last 50 changes, and the same waiting suggestion is not written
 *     again (finding 7). Organism content follows the workspace read and write rules and the
 *     current label's reader audience (finding 8).
 *   v1.3.0 — 2026-09-29 — V5: every label write emits the change domain `classification` (the
 *     owner's own for personal content, every stream for an organism's), so REST, MCP, the connector
 *     and extensions announce it from this one place.
 *   v1.2.0 — 2026-09-29 — V4: a label change goes to the audit log, and nobody sets a label whose
 *     reader audience leaves them out (AUDIENCE_LOCKOUT).
 *   v1.1.0 — 2026-09-29 — V2: targetOf and readContentLabel, shared by the REST route and the MCP tool.
 *   v1.0.0 — 2026-09-29 — TARGET-082 V1. Initial.
 */
import { randomUUID } from 'node:crypto';
import type { Storage, ContentLabelRow, ContentLabelTarget } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { isSameOwner, isForeignPrincipal, callerPrincipal, localAccountOf, isGEAI, ownerGhiiOf } from '../../utils/gaii.js';
import { agentBarred } from '../place/agent-access.js';
import { decideWorkspaceRead, isOrgManager } from '../place/access.js';
import { checkOrganismNamespaceAccess } from '../place/namespace-access.js';
import { ecoMayReadKey, ecoMayWriteKey } from '../ecosystem-record/access.js';
import { labelById, type ClassificationLabel, type ClassificationPolicy } from './defaults.js';
import { weakerFields } from './levels.js';
import { ownerOfScope, policyFor, scopeOrganism, scopeOwner } from './policy.js';
import { readerKindOf } from './reader-kind.js';
import { isAnonymousPrincipal } from '../../auth/anonymous-principal.js';
import { audienceCheck } from './audience.js';
import { recordClassificationAudit } from './audit.js';
import { emitChange } from '../event-bus.js';
import { recordAutoException } from './exceptions.js';
import {
  ClassificationError, isAppActor, isOwnerPerson, appNameOf, rolesOf, labelRaised, decidesAlone, decideRefusal, noteDecision,
  type ClassificationDeps, type LabelActor,
} from './label-core.js';
import { carriedLabel, currentRow, labelAddressOf, memoryTarget, targetId } from './label-rows.js';
import { assertDecidesOn, decidesOn } from './internal/decides-on.js';
import { isRowSpaceTarget, parseRowKey } from './row-address.js';
import { namedRowTarget, NOT_A_READER, type NamedRow } from './row-target.js';
import {
  assertMayLabelContainer, containerTargetOf, isContainerKind, resolveContainer, CONTAINER_KINDS,
} from './containers.js';
import { decidingLabels, effectiveLabels, type EffectiveLabel } from './effective.js';
import { ownerScopeLabelView, READ_AS_OWNER_NOTE } from './owner-scope-labels.js';
import { resolveAppFilename } from '../app-record/app-ref.js';

export { ClassificationError, isAppActor, isOwnerPerson, appNameOf, type ClassificationDeps, type LabelActor } from './label-core.js';
export { documentKeyOf, memoryTarget, labelAddressOf, documentContentKeys, labelsFor, targetId } from './label-rows.js';
export { rowTarget, rowSpaceTarget } from './row-address.js';

/** How many changes a label row keeps; the oldest go first (TARGET-082 review finding 7). */
const HISTORY_MAX = 50;

/** The actor behind a request. A visitor from another node labels nothing here. */
export function labelActorOf(
  auth: { sub: string; owner: string; roles: string[]; scopes?: string[]; federated?: boolean; anonymous?: boolean; app_grant?: string; app?: string },
  nodeId: string,
): LabelActor {
  if (isForeignPrincipal(auth)) throw new ClassificationError('FOREIGN_VISITOR', 403, 'A visitor from another node labels nothing here.');
  const kind = readerKindOf(auth);
  // The minted anonymous token reads as kind 'ai' here (its role is agent), so it is asked by
  // identity as well (auth/anonymous-principal.ts; secaudit2026nov26).
  if (kind === 'anonymous' || isAnonymousPrincipal(auth)) throw new ClassificationError('AUTH_REQUIRED', 401, 'Sign in to label content.');
  const ownerGhii = auth.owner.includes('@') ? auth.owner : `${auth.owner}@${nodeId}`;
  return {
    principal: callerPrincipal(auth, nodeId), ownerGhii, ownerName: localAccountOf(ownerGhii), kind, roles: [...auth.roles],
    scopes: [...(auth.scopes ?? [])],
    ...(auth.roles.includes('app') && auth.app ? { app: auth.app } : {}),
  };
}

/**
 * A file's label address. A file shared into an organism workspace (`workspaceRef`, "org/ws", the
 * first binding when there are several) belongs to that organism's classification: its labels, its
 * "may not leave" and its audience apply, keyed under the workspace by holder and storage key so two
 * members' files never share a label (Jouni, 2026-10-05; secaudit 2026-10, DATA-4).
 * Any other file is its holder's.
 */
export function fileTarget(ownerGaii: string, storageKey: string, workspaceRef?: string | null): ContentLabelTarget {
  const first = (workspaceRef ?? '').split(/\s+/).find(Boolean) ?? '';
  const slash = first.indexOf('/');
  if (slash > 0 && slash < first.length - 1) {
    const org = first.slice(0, slash);
    const ws = first.slice(slash + 1);
    return { kind: 'file', scope: `organism:${org}`, key: `organism.${org}.w.${ws}.files.${ownerGaii}/${storageKey}` };
  }
  return { kind: 'file', scope: ownerGaii, key: storageKey };
}

/**
 * The address of a file target named by its holder and key (a label request, which does not carry
 * the file): the stored file's workspace binding moves it to the organism's address (fileTarget).
 * Anything else comes back as it was.
 */
export async function fileAddressOf(storage: Pick<Storage, 'getStorageFile'>, t: ContentLabelTarget): Promise<ContentLabelTarget> {
  if (t.kind !== 'file' || scopeOrganism(t.scope)) return t;
  const file = await storage.getStorageFile(t.scope, t.key);
  return file?.workspaceRef ? fileTarget(t.scope, t.key, file.workspaceRef) : t;
}

/**
 * The label address of what a caller named: a board gets its owner's scope (containers.ts), a file
 * shared into a workspace the organism's address (fileAddressOf), and a document's copy the
 * document's (labelAddressOf). An address already resolved comes back as it was.
 */
async function addressOf(storage: Storage, named: ContentLabelTarget): Promise<ContentLabelTarget> {
  return labelAddressOf(await fileAddressOf(storage, await resolveContainer(storage, named)));
}

/**
 * The memory key the organism namespace rule reads for a target, and its workspace. A row lives in
 * its workspace's row space (row-address.ts), so its key is the one a memory record in the space's
 * namespace has. A key that is no row address names no content.
 */
function organismKeyOf(target: ContentLabelTarget, orgId: string): { key: string; ws: string | null } {
  if (target.kind === 'row') {
    const at = parseRowKey(target.key);
    if (!at) throw new ClassificationError('NOT_FOUND', 404, NOT_A_READER);
    return { key: [`organism.${orgId}.w.${at.ws}`, at.namespace, ...(at.rowId === null ? [] : [at.rowId])].join('.'), ws: at.ws };
  }
  const m = /^organism\.[^.]+\.w\.([^.]+)\./.exec(target.key);
  return { key: target.key, ws: m ? m[1] : null };
}

const NOT_YOURS = 'No such content, or it is not yours to label.';
const NOT_A_SPACE_MANAGER = "Only the organism's creator or an admin sets the classification of a whole row space, in person or through their agent or app. A member who writes the space classifies one row by its row_id.";

/**
 * May this actor read (`read`) or set and review (`write`) the label of this content?
 *
 * Personal content: its owner and the owner's own agents and apps. Organism content (TARGET-082
 * review finding 8): the organism namespace rule decides, as it does for the content itself. A
 * workspace's content needs the workspace READ decision (decideWorkspaceRead) to read its label, and
 * that plus the namespace rule's WRITE answer to change it; content outside a workspace needs the
 * rule's read or write answer (the organism's meta namespace is written by its creator and admins).
 * An ecosystem app also needs its owner-granted data area for the key (ecoMayReadKey, ecoMayWriteKey).
 * Every refusal is the same 404, so it does not say whether the content exists. A container's label
 * follows the container rules instead (containers.ts assertMayLabelContainer).
 */
async function assertMayLabel(deps: ClassificationDeps, actor: LabelActor, target: ContentLabelTarget, mode: 'read' | 'write'): Promise<void> {
  if (actor.kind === 'rule' || actor.nodeOwn) return;
  if (isContainerKind(target.kind)) return assertMayLabelContainer(deps, actor, target, mode);
  const owner = scopeOwner(target.scope);
  if (owner) {
    if (isSameOwner(owner, actor.ownerGhii)) return;
    throw new ClassificationError('NOT_FOUND', 404, NOT_YOURS);
  }
  const orgId = scopeOrganism(target.scope) as string;
  const organism = await deps.storage.getOrganism(orgId);
  if (!organism || !actor.ownerName || agentBarred(organism, actor.principal)) throw new ClassificationError('NOT_FOUND', 404, NOT_A_READER);
  const roles = rolesOf(actor);
  // The identity the content is stored and decided under: a hosted app's grant acts in its owner's
  // namespace (resolveIdentity), whatever principal it is recorded as.
  const accessId = roles.includes('app') ? actor.ownerGhii : actor.principal;
  // The access functions read `consentEnabled` from the full node config the routes pass; a caller
  // holding less reads it as off, which refuses rather than admits.
  const config = deps.config as AimeatConfig;
  const { key, ws } = organismKeyOf(target, orgId);
  if (ws) {
    // An organism's creator or admin manages every workspace in it, one without a manifest too
    // (where the read decision says no to everyone); an ecosystem app still needs its grant below.
    const read = await decideWorkspaceRead(deps.storage, config, organism, accessId, actor.ownerName, accessId, ws);
    if (!read.canRead && !read.manager) throw new ClassificationError('NOT_FOUND', 404, NOT_A_READER);
  }
  // By the role, or by the principal whatever roles the caller built the actor with (the MCP tool
  // names every caller an agent). A hosted app's grant is recorded as a GEAI too, but it is not an
  // AI (reader-kind.ts) and holds no data-area grant.
  const ecosystem = roles.includes('ecosystem') || (actor.kind === 'ai' && isGEAI(actor.principal));
  // A row space's own label is the label of every row in it that has none, so it is set as a
  // workspace's is (containers.ts assertOrganismContainer): by the organism's creator or an admin,
  // never by an ecosystem app.
  if (mode === 'write' && isRowSpaceTarget(target)) {
    if (ecosystem) throw new ClassificationError('NOT_FOUND', 404, NOT_A_READER);
    if (!(await isOrgManager(deps.storage, orgId, actor.ownerName))) throw new ClassificationError('NOT_ALLOWED', 403, NOT_A_SPACE_MANAGER);
    return;
  }
  // The credential's words ride along: the fenced-space rule reads them for a write-mode check on a
  // record of a space that names extensions (services/place/fenced-space.ts).
  const caller = { principal: accessId, owner: actor.ownerName, roles, scopes: actor.scopes };
  if ((!ws || mode === 'write') && await checkOrganismNamespaceAccess({ storage: deps.storage, config }, caller, key, mode)) {
    throw new ClassificationError('NOT_FOUND', 404, NOT_A_READER);
  }
  if (ecosystem && !(await (mode === 'write' ? ecoMayWriteKey : ecoMayReadKey)(deps.storage, actor.principal, key))) {
    throw new ClassificationError('NOT_FOUND', 404, NOT_A_READER);
  }
}

/**
 * The actor must be inside the reader audience of the label content carries NOW to read or change
 * that label (finding 8): someone the label hides the content from does not learn or move its label.
 * That is its own label (`ownId`, or the default) and its EFFECTIVE label, which a workspace, an
 * organism or an app raises and which the reader hides the content by (effective.ts decidingLabels;
 * secaudit 2026-12, F-b4b65367ba). `effectiveId` saves the read when the caller already holds it.
 * The owner of personal content is always inside (audience.ts). A rule and the node's own classifier
 * have no reader to check.
 */
async function assertInsideCurrent(
  deps: ClassificationDeps, actor: LabelActor, target: ContentLabelTarget, policy: ClassificationPolicy,
  ownId: string | null | undefined, effectiveId?: string | null,
): Promise<void> {
  if (actor.kind === 'rule' || actor.nodeOwn) return;
  const eff = effectiveId !== undefined ? effectiveId
    : (await effectiveLabels(deps.storage, policy, [target])).get(targetId(target))?.label;
  const inside = audienceCheck(deps.storage, { owner: actor.ownerGhii, ownerName: actor.ownerName });
  for (const l of decidingLabels(policy, ownId, eff)) {
    if (l.audience && !(await inside(l.audience, target.scope))) throw new ClassificationError('NOT_FOUND', 404, NOT_A_READER);
  }
}

/** Add one change to a row's history, keeping the last HISTORY_MAX. */
function pushHistory(row: ContentLabelRow, event: ContentLabelRow['history'][number]): void {
  row.history.push(event);
  if (row.history.length > HISTORY_MAX) row.history = row.history.slice(-HISTORY_MAX);
}

function activeLabel(policy: ClassificationPolicy, id: string): ClassificationLabel {
  const l = labelById(policy, id);
  if (!l || l.status !== 'active') {
    const names = policy.labels.filter(x => x.status === 'active').map(x => x.id).join(', ');
    throw new ClassificationError('LABEL_UNKNOWN', 400, `"${id}" is not an active label. Active labels: ${names}.`);
  }
  return l;
}

function trimmed(v: unknown, field: string, max: number): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string') throw new ClassificationError('INVALID_INPUT', 400, `${field} is text.`);
  const s = v.trim();
  if (!s) return null;
  if (s.length > max) throw new ClassificationError('INVALID_INPUT', 400, `${field} is longer than ${max} characters.`);
  return s;
}

export interface SetLabelInput {
  label: string;
  justification?: string | null;
  /** A person's own words, verbatim, when an AI relays their instruction. */
  humanSaid?: string | null;
  /** An AI's or a rule's confidence, 0..1. */
  confidence?: number;
  /** Why an AI or a rule chose the label. */
  reason?: string | null;
}

export interface SetLabelResult {
  applied: boolean;
  label: string;
  from: string;
  source: ContentLabelRow['source'];
  locked: boolean;
  /** Set when the change waits for a person: HUMAN_LABEL, CANNOT_LOWER, AI_SUGGESTS, BELOW_THRESHOLD,
   *  PERSON_APPROVES (an AI relayed a person's words that lower the label or change a person's),
   *  PERSON_REVIEWS (the writer may not read the record; suggestForHiddenRecord). */
  pending?: string;
  /** With PERSON_REVIEWS: READ_AS_OWNER_NOTE, what the writer would need to see the record. */
  note?: string;
}

function blankRow(target: ContentLabelTarget, policy: ClassificationPolicy, at: string, by: string): ContentLabelRow {
  return {
    ...target, id: randomUUID(), ownerGaii: ownerOfScope(target.scope), label: policy.defaultLabel, source: 'default',
    locked: false, suggestion: null, justification: null, humanSaid: null, history: [], setBy: by, updatedAt: at,
  };
}

/**
 * Store a label row and say so on the change bus: the Data Wallet and the admin view listen on
 * `classification`. Personal content tells only its owner's streams; an organism's tells every
 * stream, as the organism views are told.
 */
async function putLabel(storage: Storage, row: ContentLabelRow, stale: readonly ContentLabelTarget[], read: ContentLabelRow | null): Promise<void> {
  // Written on the row the decision read (secaudit 2026-12, F-4c6e9c46a1): a write that landed in
  // between makes the caller decide again (onFreshRow), so a person's newer locked label is never
  // overwritten by a rule's or an AI's write decided on the older row.
  if (!(await storage.putContentLabel(row, { unchangedSince: read }))) throw new LabelRowChanged();
  // The rows a document's copies carried under their own keys are folded into the document's row
  // (currentRow), so they go once it is stored: the document keeps one row, and its label.
  for (const t of stale) await storage.deleteContentLabel(t);
  emitChange('classification', ownerOfScope(row.scope) ?? undefined);
}

/** putLabel found the row changed since it was read. */
class LabelRowChanged extends Error {}

/** How many times a label decision is made again on a fresh row before the write gives up. */
const LABEL_ATTEMPTS = 10;

/** Run one label decision and its write until the write lands on the row the decision read. */
async function onFreshRow<R>(decide: () => Promise<R>): Promise<R> {
  for (let i = 0; ; i++) {
    try {
      return await decide();
    } catch (err) {
      if (!(err instanceof LabelRowChanged) || i + 1 >= LABEL_ATTEMPTS) {
        if (err instanceof LabelRowChanged) {
          throw new ClassificationError('LABEL_CHANGED', 409, 'The classification changed while this change was being saved, every time it was tried. Read it again and send the change once more.');
        }
        throw err;
      }
    }
  }
}

/** Whose decision a label or a review is: the person's, theirs relayed by an AI, or the agent's own. */
const sourceOf = (actor: LabelActor, humanSaid: string | null): 'human' | 'human-via-ai' | 'ai' =>
  (actor.kind === 'human' ? 'human' : humanSaid ? 'human-via-ai' : 'ai');

/** Why a suggestion waits when its writer may not read the record (suggestForHiddenRecord). */
const PERSON_REVIEWS = 'PERSON_REVIEWS';

/**
 * A label write on a record this caller may not read with owner_scope (owner-scope-labels.ts hidden:
 * a private record of the owner or a sibling agent, and the caller without memory:read-as-owner)
 * applies nothing and refuses nothing: it waits as a suggestion for the person, whichever way it goes,
 * and the answer is the one the label read gives for such a record, the policy's default with nothing
 * stored, plus that the suggestion waits (secaudit2026oct26,
 * classification-labels:label-write-ignores-read-as-owner). The record's own label, its source and
 * its lock are never in the answer. A caller holding the word, the owner in person and an app grant
 * never reach this; every agent labels its own records and the owner's records marked owner,
 * members or public as before.
 */
async function suggestForHiddenRecord(
  deps: ClassificationDeps, actor: LabelActor, target: ContentLabelTarget, label: SetLabelInput['label'],
  input: { justification: string | null; humanSaid: string | null; reason: string | null; confidence?: number },
): Promise<SetLabelResult> {
  const policy = await policyFor(deps.storage, deps.config, target.scope);
  const next = activeLabel(policy, label);
  const { row: prev, stale, read } = await currentRow(deps.storage, policy, target);
  const answer: SetLabelResult = {
    applied: false, label: policy.defaultLabel, from: policy.defaultLabel, source: 'default', locked: false,
    pending: PERSON_REVIEWS, note: READ_AS_OWNER_NOTE,
  };
  const source: 'ai' | 'rule' = actor.kind === 'rule' ? 'rule' : 'ai';
  // The same suggestion from the same kind of source already waits: nothing new to write.
  if (prev?.suggestion && prev.suggestion.label === next.id && prev.suggestion.source === source) return answer;
  if (!prev && next.id === policy.defaultLabel) return answer;
  const at = (deps.now ?? (() => new Date().toISOString()))();
  const row: ContentLabelRow = prev ? { ...prev, history: [...prev.history] } : blankRow(target, policy, at, actor.principal);
  row.suggestion = {
    label: next.id, by: actor.principal, at, source, why: PERSON_REVIEWS,
    ...(input.confidence !== undefined ? { confidence: input.confidence } : {}),
    ...(input.reason || input.humanSaid ? { reason: input.humanSaid ?? input.reason ?? undefined } : {}),
    ...(input.humanSaid ? { humanSaid: input.humanSaid } : {}),
    ...(input.justification ? { justification: input.justification } : {}),
  };
  row.updatedAt = at;
  pushHistory(row, {
    at, by: actor.principal, source: input.humanSaid ? 'human-via-ai' : source, action: 'suggest', from: row.label, to: next.id,
    justification: input.justification, humanSaid: input.humanSaid, confidence: input.confidence, reason: input.reason ?? undefined,
  });
  await putLabel(deps.storage, row, stale, read);
  return answer;
}

/**
 * Set a label, or leave a suggestion when the rules say an AI or a rule may not set it. `opts.via`
 * says the call is reviewLabel accepting a suggestion, which an app's exception names as a review.
 * Decided again on a fresh row when another write landed in between (onFreshRow).
 */
export async function setLabel(
  deps: ClassificationDeps, actor: LabelActor, named: ContentLabelTarget, input: SetLabelInput,
  opts: { via?: 'review' } = {},
): Promise<SetLabelResult> {
  return onFreshRow(() => setLabelOnce(deps, actor, named, input, opts));
}

/** One decision and write of setLabel; reviewLabel's accept calls this inside its own onFreshRow. */
async function setLabelOnce(
  deps: ClassificationDeps, actor: LabelActor, named: ContentLabelTarget, input: SetLabelInput,
  opts: { via?: 'review' } = {},
): Promise<SetLabelResult> {
  const target = await addressOf(deps.storage, named);
  const justification = trimmed(input.justification, 'justification', 2000);
  const humanSaid = trimmed(input.humanSaid, 'humanSaid', 2000);
  const reason = trimmed(input.reason, 'reason', 1000);
  const confidence = typeof input.confidence === 'number' && isFinite(input.confidence)
    ? Math.min(Math.max(input.confidence, 0), 1) : undefined;
  if (actor.kind === 'rule' && humanSaid) throw new ClassificationError('INVALID_INPUT', 400, 'A detection rule has no person to quote.');

  await assertMayLabel(deps, actor, target, 'write');
  // reviewLabel decides a review on a hidden record itself, and masks its answer.
  if (opts.via !== 'review' && await ownerScopeLabelView(deps.storage, actor).hidden(target)) {
    return suggestForHiddenRecord(deps, actor, target, input.label, { justification, humanSaid, reason, confidence });
  }
  const policy = await policyFor(deps.storage, deps.config, target.scope);
  const next = activeLabel(policy, input.label);
  const { row: prev, stale, read } = await currentRow(deps.storage, policy, target);
  // What the content has now: for a row with no label of its own that is its row space's, so a label
  // weaker than the space's is a lowering here (label-rows.ts carriedLabel).
  const fromId = await carriedLabel(deps.storage, policy, target, prev);
  const from = labelById(policy, fromId);
  await assertInsideCurrent(deps, actor, target, policy, fromId);
  // Lower is what content GETS, not the rank alone (TARGET-082 review finding 3): a label of a
  // higher rank that protects the content less on any field is a lowering too, so an AI or a rule
  // only suggests it, and a person moving from a label that asks for a reason gives one.
  const lowering = !!from && (next.rank < from.rank || weakerFields(next, from).length > 0);
  const at = (deps.now ?? (() => new Date().toISOString()))();
  const row: ContentLabelRow = prev ? { ...prev, history: [...prev.history] } : blankRow(target, policy, at, actor.principal);
  // Whoever sets a label with a reader audience must be inside it (spec §4.1): nobody locks
  // themselves out of their own content. A rule is the policy's own and has no self to lock out.
  // The node's own classifier (nodeOwn) has no self either: its label waits as a suggestion.
  if (actor.kind !== 'rule' && !actor.nodeOwn && next.audience
    && !(await audienceCheck(deps.storage, { owner: actor.ownerGhii, ownerName: actor.ownerName })(next.audience, target.scope))) {
    throw new ClassificationError('AUDIENCE_LOCKOUT', 400,
      `"${next.name.en}" limits who may read the content, and you are not among them, so this would lock you out. Add yourself to the label's audience first, or pick another label.`);
  }
  const changed = (source: ContentLabelRow['source']) => recordClassificationAudit({
    scope: target.scope, ownerGaii: ownerOfScope(target.scope), kind: target.kind, key: target.key, label: next.id,
    reader: actor.principal, readerKind: actor.kind === 'rule' ? 'system' : actor.kind, action: 'changed', purpose: `${fromId} → ${next.id} (${source})`,
  });

  // An AI relaying a person's words (decided 2026-09-30, "humanSaid saa nostaa luokitusta"): a raise
  // applies as theirs, also over a label a person set, since tightening gives nothing away; a
  // lowering waits for the person (PERSON_APPROVES), unless the agent may decide on it (decides-on.ts).
  const decides = await decidesOn(deps, actor, target, policy, fromId);
  if (actor.kind === 'ai' && !decides && humanSaid && lowering) {
    if (next.id === fromId) {
      return { applied: false, label: fromId, from: fromId, source: prev?.source ?? 'default', locked: !!prev?.locked };
    }
    const pending = 'PERSON_APPROVES';
    const s = prev?.suggestion;
    if (s && s.why === pending && s.label === next.id && s.humanSaid === humanSaid && (s.justification ?? null) === justification) {
      return { applied: false, label: fromId, from: fromId, source: prev!.source, locked: prev!.locked, pending };
    }
    row.suggestion = {
      label: next.id, by: actor.principal, at, source: 'ai', reason: humanSaid, why: pending, humanSaid,
      ...(justification ? { justification } : {}),
    };
    row.updatedAt = at;
    pushHistory(row, { at, by: actor.principal, source: 'human-via-ai', action: 'suggest', from: fromId, to: next.id, justification, humanSaid });
    await putLabel(deps.storage, row, stale, read);
    return { applied: false, label: fromId, from: fromId, source: row.source, locked: row.locked, pending };
  }

  // An agent that may decide sets its own judgement as a person does, unless the policy lets no AI label.
  const ownDecision = decides && !humanSaid && (opts.via === 'review' || (policy.aiMode !== 'off' && next.id !== fromId));
  const asPerson = actor.kind === 'human' || (actor.kind === 'ai' && (!!humanSaid || ownDecision));
  // An app lowers without being refused, and the lowering is recorded as an exception (decided
  // 2026-09-30: "jos se tekee jotain classificationin 'vastaisesti' niin siitä vain merkataan exception").
  const app = isAppActor(actor);
  if (asPerson) {
    if (lowering && from?.lowerNeedsJustification && !justification && !app) {
      throw new ClassificationError('JUSTIFICATION_REQUIRED', 400,
        `Lowering from "${from.name.en}" to "${next.name.en}" needs a justification: why this content is less sensitive than its label says.`);
    }
    const source = sourceOf(actor, humanSaid);
    row.label = next.id; row.source = source; row.locked = true; row.suggestion = null;
    row.justification = justification; row.humanSaid = humanSaid; row.setBy = actor.principal; row.updatedAt = at;
    pushHistory(row, {
      at, by: actor.principal, source, action: 'set', from: fromId, to: next.id, justification, humanSaid,
      ...(source === 'ai' ? { confidence, reason: reason ?? undefined } : {}),
    });
    await putLabel(deps.storage, row, stale, read);
    if (next.id !== fromId) changed(source);
    if (ownDecision || lowering) noteDecision(actor);
    // A raise lowers content now over its label's audience cap (L3.4, audience-settle.ts).
    if (next.id !== fromId && !lowering) await labelRaised({ target, from: fromId, to: next.id, by: actor.principal });
    if (app && lowering && next.id !== fromId) {
      const act = opts.via === 'review' ? `accepted the suggestion lowering ${fromId} → ${next.id}` : `lowered ${fromId} → ${next.id}`;
      await recordAutoException(deps, {
        by: actor.principal, app: actor.app ?? null, scope: target.scope, target: { kind: target.kind, key: target.key }, label: next.id,
        action: opts.via === 'review' ? 'review' : 'lower', reason: `app ${appNameOf(actor)} ${act}${justification ? `: ${justification}` : ''}`,
      });
    }
    return { applied: true, label: next.id, from: fromId, source, locked: true };
  }

  if (actor.kind === 'ai' && policy.aiMode === 'off') {
    throw new ClassificationError('AI_LABELLING_OFF', 403, 'The classification policy does not let an AI label content. A person sets the label, or relays their own words in humanSaid.');
  }
  // Already the label: nothing to set and nothing to suggest. A waiting suggestion stays for the person.
  if (next.id === fromId) {
    return { applied: false, label: fromId, from: fromId, source: prev?.source ?? 'default', locked: !!prev?.locked };
  }
  // asPerson is false here, so the actor is an AI without a person's words, or a rule.
  const source: 'ai' | 'rule' = actor.kind === 'rule' ? 'rule' : 'ai';
  let pending: string | undefined;
  if (prev?.locked) pending = 'HUMAN_LABEL';
  else if (lowering) pending = 'CANNOT_LOWER';
  else if (source === 'ai' && policy.aiMode === 'suggest') pending = 'AI_SUGGESTS';
  else if (source === 'ai' && (confidence ?? 0) < policy.aiThreshold) pending = 'BELOW_THRESHOLD';

  if (!pending) {
    row.label = next.id; row.source = source; row.locked = false; row.suggestion = null;
    row.justification = null; row.humanSaid = null; row.setBy = actor.principal; row.updatedAt = at;
    pushHistory(row, { at, by: actor.principal, source, action: 'set', from: fromId, to: next.id, confidence, reason: reason ?? undefined });
    await putLabel(deps.storage, row, stale, read);
    changed(source);
    // An AI or a rule only ever raises here (a lowering waits as CANNOT_LOWER).
    await labelRaised({ target, from: fromId, to: next.id, by: actor.principal });
    return { applied: true, label: next.id, from: fromId, source, locked: false };
  }
  // The same suggestion from the same kind of source already waits: nothing new to say, so nothing
  // is written. A rule matching a locked label on every write used to add a row write and a
  // history entry each time (finding 7).
  if (prev?.suggestion && prev.suggestion.label === next.id && prev.suggestion.source === source) {
    return { applied: false, label: fromId, from: fromId, source: prev.source, locked: prev.locked, pending };
  }
  row.suggestion = { label: next.id, by: actor.principal, at, source, confidence, reason: reason ?? undefined, why: pending };
  row.updatedAt = at;
  pushHistory(row, { at, by: actor.principal, source, action: 'suggest', from: fromId, to: next.id, confidence, reason: reason ?? undefined });
  await putLabel(deps.storage, row, stale, read);
  return { applied: false, label: fromId, from: fromId, source: row.source, locked: row.locked, pending };
}

/**
 * A person, or an agent that may decide (decidesAlone), accepts or rejects the waiting suggestion;
 * another AI relays the person's words. Accepting is setting the label. The
 * whole review is decided again on a fresh row when another write landed in between (onFreshRow), so
 * an accept never sets a suggestion that has since changed.
 */
export async function reviewLabel(
  deps: ClassificationDeps, actor: LabelActor, named: ContentLabelTarget,
  input: { decision: 'accept' | 'reject'; justification?: string | null; humanSaid?: string | null },
): Promise<SetLabelResult> {
  return onFreshRow(() => reviewLabelOnce(deps, actor, named, input));
}

async function reviewLabelOnce(
  deps: ClassificationDeps, actor: LabelActor, named: ContentLabelTarget,
  input: { decision: 'accept' | 'reject'; justification?: string | null; humanSaid?: string | null },
): Promise<SetLabelResult> {
  const target = await addressOf(deps.storage, named);
  const humanSaid = trimmed(input.humanSaid, 'humanSaid', 2000);
  if (actor.kind === 'rule') throw new ClassificationError('PERSON_REQUIRED', 403, 'A detection rule reviews no suggestion.');
  const holds = decidesAlone(actor);
  if (!holds && !humanSaid) throw decideRefusal(actor, "Reviewing a suggestion without the person's own words in humanSaid");
  await assertMayLabel(deps, actor, target, 'write');
  // An AI relaying the person's decision reviews as before, also on a record it may not read with
  // owner_scope; its answer then names none of the record's label, source or lock, as the label read
  // and the label write answer such a record (secaudit2026oct26).
  const hidden = await ownerScopeLabelView(deps.storage, actor).hidden(target);
  const policy = await policyFor(deps.storage, deps.config, target.scope);
  const masked = (out: SetLabelResult): SetLabelResult => (hidden ? {
    applied: out.applied, label: policy.defaultLabel, from: policy.defaultLabel, source: 'default', locked: false,
    ...(out.pending ? { pending: out.pending } : {}), note: READ_AS_OWNER_NOTE,
  } : out);
  const { row: prev, stale, read } = await currentRow(deps.storage, policy, target);
  const nowId = await carriedLabel(deps.storage, policy, target, prev);
  // Holding the right is not enough: the agent decides on what it may read (decides-on.ts). With the
  // person's words it relays their decision as an agent without the right does.
  if (holds && !humanSaid) await assertDecidesOn(deps, actor, target, policy, nowId);
  const decides = holds && await decidesOn(deps, actor, target, policy, nowId);
  if (prev) await assertInsideCurrent(deps, actor, target, policy, prev.label);
  if (!prev?.suggestion) throw new ClassificationError('NO_SUGGESTION', 404, 'Nothing is waiting for a review on this content.');
  if (input.decision === 'accept') {
    // A lowering that an AI relayed waits for a decision: an AI without the right accepting it, even
    // with the person's words, is the same relay again.
    if (prev.suggestion.why === 'PERSON_APPROVES' && !decides) {
      if (holds) await assertDecidesOn(deps, actor, target, policy, nowId);
      throw decideRefusal(actor, 'Accepting a change that lowers the classification');
    }
    return masked(await setLabelOnce(deps, actor, target, {
      label: prev.suggestion.label, justification: input.justification ?? prev.suggestion.justification ?? null, humanSaid,
    }, { via: 'review' }));
  }
  // Rejecting a suggestion that would protect the content more gives that protection away, so an AI
  // without the right does not do it with relayed words (TARGET-082 second review, S6). A suggestion
  // to lower may be rejected through an AI: that gives nothing away.
  const now = labelById(policy, nowId);
  const suggested = labelById(policy, prev.suggestion.label);
  const raises = !!now && !!suggested && (suggested.rank > now.rank || weakerFields(now, suggested).length > 0);
  if (raises && !decides) {
    if (holds) await assertDecidesOn(deps, actor, target, policy, nowId);
    throw decideRefusal(actor, 'Rejecting a suggestion that would protect the content more');
  }
  const at = (deps.now ?? (() => new Date().toISOString()))();
  const source = sourceOf(actor, humanSaid);
  const row: ContentLabelRow = { ...prev, suggestion: null, updatedAt: at, history: [...prev.history] };
  pushHistory(row, { at, by: actor.principal, source, action: 'reject', from: prev.label, to: prev.suggestion.label, humanSaid });
  await putLabel(deps.storage, row, stale, read);
  if (raises || !humanSaid) noteDecision(actor);
  return masked({ applied: false, label: prev.label, from: prev.label, source: prev.source, locked: prev.locked });
}

/**
 * What a caller names: a memory key, a stored file, a row of a row space, or a container (an
 * organism by organism_id, a workspace by organism_id and ws, a board by board_id, an app by `app`).
 */
export interface TargetInput {
  kind?: unknown;
  key?: unknown;
  organism_id?: unknown;
  ws?: unknown;
  space?: unknown;
  row_id?: unknown;
  board_id?: unknown;
  /** kind app: the filename of the caller's hosted app, or the name of their ecosystem app. */
  app?: unknown;
  /**
   * For memory and files: whose namespace holds it, when that is not the owner's own. The owner
   * names one of their agents (`claude#alice@node`) or ecosystem apps (`eco:drum#alice@node`) to
   * label what it holds; an agent or an app names only itself.
   */
  owner?: unknown;
}

/**
 * The namespace a memory key or a file is held in: the owner's own, or one the input names that
 * belongs to the same owner (finding 1). Anything else is refused as absent content.
 */
function holderOf(actor: LabelActor, owner: unknown): string {
  if (owner === undefined || owner === null || owner === '') return actor.ownerGhii;
  const named = typeof owner === 'string' ? owner.trim() : '';
  const sameOwner = !!named && named.length <= 512 && !/\s/.test(named) && !named.startsWith('organism:')
    && isSameOwner(named, actor.ownerGhii) && ownerGhiiOf(named) === actor.ownerGhii;
  // The account holder reaches every namespace of theirs; an agent or an app reaches its own and
  // the owner's, never a sibling's (the owner sees what their agents hold, not the other way round).
  if (sameOwner && (isOwnerPerson(actor) || named === actor.principal || named === actor.ownerGhii)) return named;
  throw new ClassificationError('NOT_FOUND', 404, NOT_YOURS);
}

/** A required name a caller gives: trimmed text of at most 512 characters. */
function text512(v: unknown, field: string): string {
  if (typeof v !== 'string' || !v.trim() || v.length > 512) throw new ClassificationError('INVALID_INPUT', 400, `${field} is required.`);
  return v.trim();
}

/** The label address of what the caller named. Personal content is the caller's owner's, or one of theirs. */
export function targetOf(actor: LabelActor, input: TargetInput): ContentLabelTarget {
  const kind = input.kind ?? 'memory';
  if (kind === 'memory') return memoryTarget(holderOf(actor, input.owner), text512(input.key, 'key'));
  if (kind === 'file') return fileTarget(holderOf(actor, input.owner), text512(input.key, 'key'));
  // A row's address needs the workspace manifest, which this function does not read (namedTargetOf).
  if (kind === 'row') throw new ClassificationError('INVALID_INPUT', 400, 'A row is named through namedTargetOf.');
  if (isContainerKind(kind)) return containerTargetOf(actor, kind, input);
  throw new ClassificationError('INVALID_INPUT', 400, `kind is memory, file, row, ${CONTAINER_KINDS.join(', ')}.`);
}

/**
 * A row or a row space as the caller named it: by `ws`, `space` (its name or its namespace) and
 * `row_id`, where no `row_id` is the space itself, or by the `key` of an explorer or exception item.
 */
function namedRow(input: TargetInput): NamedRow {
  const organismId = text512(input.organism_id, 'organism_id');
  const parts = [input.ws, input.space, input.row_id].some(v => v !== undefined && v !== null);
  if (!parts && input.key !== undefined && input.key !== null) {
    // Not trimmed: a stored key is taken as the list gave it. It holds three such texts.
    if (typeof input.key !== 'string' || !input.key || input.key.length > 1600) throw new ClassificationError('INVALID_INPUT', 400, 'key is the key of a listed row.');
    return { organismId, key: input.key };
  }
  return {
    organismId, ws: text512(input.ws, 'ws'), space: text512(input.space, 'space'),
    rowId: input.row_id === undefined || input.row_id === null ? null : text512(input.row_id, 'row_id'),
  };
}

/**
 * targetOf, with a row's space looked up in its workspace (row-target.ts), and an app named without
 * `.html` resolved first: `notes` labels the hosted app
 * `notes.html` (services/app-record/app-ref.ts). An ecosystem app of exactly that name keeps it, because
 * `app` names either kind and an ecosystem app's name is never a filename. The REST route, the MCP
 * tool and the exception admin all ask this one.
 */
export async function namedTargetOf(deps: ClassificationDeps, actor: LabelActor, input: TargetInput): Promise<ContentLabelTarget> {
  if (input.kind === 'row') {
    const target = await namedRowTarget(deps, namedRow(input));
    // The lookup answers 404 for a space the workspace does not have, so somebody outside gets that
    // same 404 here, before any other refusal could tell a space that exists from one that does not.
    await assertMayLabel(deps, actor, target, 'read');
    return target;
  }
  const app = (input as { app?: unknown }).app;
  if (input.kind === 'app' && typeof app === 'string' && app.trim() && actor.ownerName) {
    const name = app.trim();
    if (!(await deps.storage.getEcosystemAppByOwnerAndApp(actor.ownerName, name))) {
      const filename = await resolveAppFilename(deps.storage, { ownerName: actor.ownerName }, name);
      return targetOf(actor, { ...input, app: filename } as TargetInput);
    }
  }
  return targetOf(actor, input);
}

export interface LabelView {
  target: ContentLabelTarget;
  /** The label set on this content itself, or the policy's default. */
  label: string;
  /** The label's own fields, from the policy that applies to this content. */
  labelDetail: ClassificationLabel | null;
  /**
   * What the content effectively carries: the highest of its own label and its containers'
   * (effective.ts), and where that came from. The reader, the federation exit and the exposure
   * report decide on this one.
   */
  effective: EffectiveLabel & { labelDetail: ClassificationLabel | null };
  source: ContentLabelRow['source'];
  locked: boolean;
  suggestion: ContentLabelRow['suggestion'];
  history: ContentLabelRow['history'];
  /**
   * READ_AS_OWNER_NOTE: the caller does not read every record of its owner, the content is held by
   * another identity of that owner, and no stored label is shown (none exists, or the record is
   * private to that identity). Absent otherwise.
   */
  note?: string;
}

/** The label a piece of content carries, with its effective label, its waiting suggestion and its last changes. */
export async function readContentLabel(deps: ClassificationDeps, actor: LabelActor, named: ContentLabelTarget): Promise<LabelView> {
  const target = await addressOf(deps.storage, named);
  await assertMayLabel(deps, actor, target, 'read');
  const policy = await policyFor(deps.storage, deps.config, target.scope);
  const current = await currentRow(deps.storage, policy, target);
  // The memory:read-as-owner rule (owner-scope-labels.ts, secaudit 2026-10 v77): a record of the
  // owner or a sibling that this caller may not read with owner_scope answers as one with no stored
  // label, so the answer tells a hidden record from an absent one no more than the memory read does.
  const view = ownerScopeLabelView(deps.storage, actor);
  const hidden = await view.hidden(target);
  const row = hidden ? undefined : current.row;
  const note = !view.readsAll && !row && (target.kind === 'memory' || target.kind === 'file')
    && !scopeOrganism(target.scope) && target.scope !== actor.principal ? READ_AS_OWNER_NOTE : undefined;
  const label = row?.label ?? policy.defaultLabel;
  // The effective label reads the content's own row as well, so a hidden record does not ask it. A
  // hidden record is personal content of the caller's own owner, inside every audience (audience.ts).
  const eff = hidden ? undefined : (await effectiveLabels(deps.storage, policy, [target])).get(targetId(target));
  await assertInsideCurrent(deps, actor, target, policy, label, eff?.label ?? null);
  // currentRow folds a document's older copy rows in; the effective label takes the stricter of the two.
  // A row's own part there is its row space's label when it has none itself, so a row takes it as it is.
  const effective: EffectiveLabel = eff && target.kind === 'row' ? { label: eff.label, from: eff.from } : !eff || (labelById(policy, label)?.rank ?? -1) >= (labelById(policy, eff.label)?.rank ?? -1)
    ? { label, from: 'own' } : { label: eff.label, from: eff.from };
  return {
    target, label, labelDetail: labelById(policy, label) ?? null,
    effective: { ...effective, labelDetail: labelById(policy, effective.label) ?? null },
    source: row?.source ?? 'default',
    locked: !!row?.locked, suggestion: row?.suggestion ?? null, history: (row?.history ?? []).slice(-10),
    ...(note ? { note } : {}),
  };
}

/**
 * The label address and current label of content an exception is made for. Whoever makes one must be
 * allowed to change the label (the same test as setLabel) and inside the reader audience of the label
 * the content carries now: an exception moves content past its label, as a lowering would. An agent
 * makes one only for content it may read (decides-on.ts).
 */
export async function labelForException(
  deps: ClassificationDeps, actor: LabelActor, named: ContentLabelTarget, opts: { audience?: boolean } = {},
): Promise<{ target: ContentLabelTarget; label: string; labelDetail: ClassificationLabel | null }> {
  // An exception lets one item through; a container is no item. Its label is changed with set. An
  // audience exception is the one a container takes too: the container's own level has a cap (L3.5).
  if (isContainerKind(named.kind) && !opts.audience) {
    throw new ClassificationError('INVALID_INPUT', 400, `An exception is made for one item of content. The classification of a ${named.kind} is changed with set, by its owner or, for an organism, its creator or an admin.`);
  }
  if (isRowSpaceTarget(named)) {
    throw new ClassificationError('INVALID_INPUT', 400, "An exception is made for one row, named by its row_id. A row space's classification is changed with set, by the organism's creator or an admin.");
  }
  const target = await addressOf(deps.storage, named);
  await assertMayLabel(deps, actor, target, 'write');
  const policy = await policyFor(deps.storage, deps.config, target.scope);
  const { row } = await currentRow(deps.storage, policy, target);
  const own = await carriedLabel(deps.storage, policy, target, row);
  let label = own;
  const eff = (await effectiveLabels(deps.storage, policy, [target])).get(targetId(target));
  // The cap is the EFFECTIVE label's, so an audience exception is made for that label: a later rise
  // above it lapses the exception (audience-cap.ts). A leave or ai-send exception names the own label.
  if (opts.audience && eff && (labelById(policy, eff.label)?.rank ?? -1) > (labelById(policy, label)?.rank ?? -1)) label = eff.label;
  const labelDetail = labelById(policy, label) ?? null;
  await assertInsideCurrent(deps, actor, target, policy, own, eff?.label ?? null);
  await assertDecidesOn(deps, actor, target, policy, own);
  return { target, label, labelDetail };
}
