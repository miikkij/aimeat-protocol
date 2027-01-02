/**
 * @file src/services/workspace-rows/row-service.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one implementation behind every door into a workspace row space: REST, MCP and
 *   the CLI dispatch all call these functions, so the access check, the quota gate and the retention
 *   sweep happen where they were written once.
 *
 *   THE ORDER OF THE GATES IS THE DESIGN, and it is the invariant "refuse before you write":
 *     1. the space is resolved from the manifest, and is really a row space
 *     2. the caller may touch this organism namespace at all (membership, role, consent) — the SAME
 *        rule the memory door runs, reached with the space's own address
 *     2b. on a READ, the caller may read this workspace — decideWorkspaceRead, the SAME decision the
 *        records loader makes, because membership alone is discovery-only
 *     3. the space's writeRole
 *     4. every row is well-formed and inside the per-row size ceiling
 *     4b. every row's body matches the space's JSON Schema, when one is set (row-schema.ts)
 *     5. the workspace's row count and the organism's byte quota, measured against what this call
 *        would ADD
 *     6. only then the insert, and only then the retention sweep; 5 and 6 are one storage step
 *        (row-quota.ts writeWithinQuota), so parallel batches cannot pass the quotas together
 *   Nothing is written before every one of those has answered. Three defects in this repo's history
 *   were one shape: bytes written before the name was claimed, a paywall standing down before
 *   comparing the coordinate, a response sent before the work it announced.
 *
 *   THE QUOTA IS THE WORKSPACE'S AND THE ORGANISM'S, NEVER THE WRITER'S. That asymmetry is the
 *   reason this backing exists: an `organism.*` memory key counts against the member who wrote it,
 *   so a shared workspace's rows eat one person's personal budget. Here the row belongs to the
 *   group, `createdBy` records who wrote it, and nobody is charged for their colleagues' work.
 * @structure
 *   - RowCaller / RowServiceDeps
 *   - appendRows / readRows / readRow / deleteRow / spaceStats / workspaceRowIndex
 *   - listRowRevisions / restoreRowRevision
 *   - rowSpaceSchema
 * @usage const res = await appendRows(deps, caller, { organismId, wsId, space, rows });
 * @version-history
 *   2027-01-02 — A row an app writes under its grant names the app (writtenByApp), shown to the account it wrote for.
 *   2026-12-29 — deleteRow and deleteRowsBefore take the caller's reader: the owner is told when an agent deletes
 *     rows it may not read (internal/unread-rows.ts, classification/unread-delete.ts).
 *   2026-12-26 — openSpace: an extension the space names keeps the reason of a refusal, also when its installer
 *     is no member; it was answered as a missing workspace.
 *   2026-12-26 — openSpace: a person outside the organism meets every refusal of a row space as a missing
 *     workspace (place/workspace-known.ts); the refusal named the workspace and could list its row spaces.
 *   2026-12-25 — A row read in a private organism the caller has no relation to answers as in a missing one
 *     (place/known-to.ts; consumer accounts phase 1, row 7).
 *   2026-12-25 — appendRows takes `expectedUpdatedAt` on a row: the write goes in only when the row still holds
 *     that version (null: is not there), compared in the storage step. It answers the updatedAt each row got.
 *     The retention sweep moved to row-retention.ts (max-file-lines).
 *   2026-12-25 — appendRows and restoreRowRevision plan what they replace from the rows read in the step
 *     of the write, after its lock: of two writers of one row at the same moment, the content of the first
 *     was replaced with no revision and the row could name the wrong first author (F-63d646ffbc, F-9b6bed5acf).
 *   2026-12-23 — A row that a member, an app or an extension writes, and a revision put back, is checked
 *     for content risks as a shared document and a comment are: only receivers, bookings and the refinery
 *     asked for it, so a workspace that holds marked writes held no row of a member (security review portion 41).
 *   2026-12-22 — A row's label is looked up at the space's namespace, so a rename of the space or a slash
 *     in its name no longer takes the label off its rows (classification/row-address.ts).
 *   2026-12-13 — Cleanup (review portion 7 remarks 18 and 19): the rowSpaceSchema comment no longer names
 *     the receivers as its callers, and the unused re-exports of retentionOf and ROW_SCHEMA_REFUSAL are gone.
 *   2026-12-13 — RowCaller.passesPlaceStop replaces companyBooking and names why a booking write passes a
 *     place stop ('visitor', 'in-person', 'retention'); an agent's decision on a booking meets it. authorize()
 *     carries the namespace rule's details on its refusal, so an agent's row write during a stop names
 *     organism_id, stopped_at and until (round 2 of F-2bbf6fb531, decided 2026-12-13).
 *   2026-12-13 — authorizeReceiver refuses a write while the agents' work in the organism is stopped, with
 *     the place stop's own answer (placeStopRefusal, 409 PLACE_AGENTS_STOPPED): it decided as the owner in
 *     person and so passed the stop (F-2bbf6fb531). A company booking (RowCaller.companyBooking) is a
 *     visitor's own act and is not held; reads are not held. gate()'s comment states the decision on a
 *     named app's read: the admin naming the app is the grant (Jouni, 2026-12-13; F-b3f07b038b).
 *   2026-12-13 — appendRows and restoreRowRevision ask the agent policy after every refusal (the row
 *     checks, the schema, the revision lookup, the quota), so a write that cannot happen files no approval,
 *     as publish, reopen and the deletes do (coherence review C1). readRow gives an AI reader the content
 *     risk field and no body of a held row, from one step with readRows (rowsAsRead), and the owner in
 *     person on REST reads as the person there, not as an AI (coherence review C2).
 *   2026-12-13 — appendRows and restoreRowRevision count the row quotas in the same storage step as the
 *     write of the rows and their revisions (row-quota.ts writeWithinQuota): parallel batches each passed
 *     the count read before any of them wrote (F-167076e0a1). enforceQuota moved to row-quota.ts, re-exported.
 *   2026-12-06 — A row delete answers a missing row, and a delete by age an empty space, before the team
 *     approval gate, so no lead is asked about a delete that removes nothing (wish-a-publish-with-no-draft-is-refused-before-the-node-files-an-).
 *     RowRevisionView and publicRevision moved to row-revisions.ts (max-file-lines), re-exported.
 *   2026-12-05 — The workflow engine's copy of a run has a path of its own into the run row space (RowCaller.runMirror): a run held by a workflow's named owner who is no manager wrote no row, because the space's writeRole asked the holder's standing.
 *   2026-12-05 — A comment only: a company's booking is the second caller that sets RowCaller.receiver
 *     (services/company-public/booking.ts); the receiver path's rule is unchanged.
 *   2026-12-03 — Appending rows and restoring a revision meet the workspace's agent policy
 *     (services/place/agent-policy.ts): an agent's write the policy holds waits for a person.
 *   2026-11-21 — The space's writeRole is the shared rule (services/place/write-role.ts): `owner` is
 *     the workspace's creator or an organism admin, no longer the organism's creator alone, as on a
 *     memory space (ruling 2026-11-21). The refusal names the space and its writeRole.
 *   2026-11-21 — readRows gives the content risk read each row's last writer, so a row the reader's own
 *     person wrote is not checked (wish-riskimerkinn-t-oma-sis-lt-ei-merkitse-ja-ihminen-voi-hyv-ksy).
 *   2026-11-21 — appendRows answers the space's namespace; a deleted, cut or swept row's content risk
 *     marks go with it (content-risk/risk-keys.ts); readRows carries each row's content_risk to an AI reader
 *     and leaves a held row's body out.
 *   2026-11-20 — Appended rows are counted in the data counts by their size (services/value/data-buffer.ts).
 *   2026-11-15 — deleteRow and deleteRowsBefore ask the team approval gate (services/team-record/action-gate.ts, T7).
 *   2026-11-07 — A row space's JSON Schema binds every writer: appendRows checks every body of a
 *     batch against it after the shape and size checks and before the quota and any write, and a
 *     restore checks the revision it puts back; a refusal is SCHEMA_VALIDATION_FAILED (422) naming
 *     each row index and field path (row-schema.ts). The schema is the lock the workspace update
 *     sets in `schemas`, as on a records space; changing it rewrites no stored row. rowSpaceSchema
 *     reads it for a caller that checks before it appends (developer ruling 2026-11-07).
 *   2026-11-07 — authorizeReceiver + gate(): a receiver caller (RowCaller.receiver) decides as its
 *     owner signed in as themselves (membership, the namespace rule, the workspace read decision and
 *     the writeRole, all for the owner), is refused a fenced space as every non-person caller is, and
 *     never takes the app or extension path; its own principal is what is stored
 *     (wish-vastaanottimet-receivers-ulkopuolinen-ohjelma-kirjoittaa-yht).
 *   2026-10-27 — The page read, the revisions list and the restore check a row's classification label
 *     at the caller-visible rowId, where every row label is set and the single read looks; they looked
 *     at the surrogate id, where no label is ever written (secaudit2026oct26,
 *     row-service.ts:revision-label-address-surrogate-id).
 *   2026-10-25 — An extension's marker comes from extensionMarker, so a name that carries its installer
 *     (`<owner>/<name>`) is compared as it is (owner namespaces wish, secaudit2026oct22).
 *   2026-10-22 — A replacement across writer families keeps the old content as a revision and the
 *     row's first author in createdBy, and names the new writer in updatedBy (row-revisions.ts);
 *     appendRows answers which rows it kept. listRowRevisions and restoreRowRevision give the delete
 *     authority the way back; deleteRow takes a row's revisions with it. No new refusal: an agent
 *     without memory:purge re-appended under another member's rowId and removed that content for
 *     good (secaudit 2026-10, v80; developer ruling 2026-10-22).
 *   2026-10-20 — A read on the member path and the app path meets decideWorkspaceRead, the decision
 *     the records loader makes (services/workspace-access.ts). A plain member with no workspace
 *     grant read every row of a workspace whose records path gave them nothing, because
 *     checkOrganismNamespaceAccess in read mode is membership alone for a person signed in as
 *     themselves (secaudit 2026-10, row-read-skips-decideWorkspaceRead). Writes keep the namespace
 *     rule they had.
 *   2026-10-15 — enforceQuota is exported: a workspace import checks the quotas for the rows it
 *     restores before it writes anything (services/workspace-transfer-rows.ts; feature-list audit #68).
 *   v1.7.0 — 2026-10-13 — RowCaller carries the session's scopes and the member path hands them to
 *     the organism namespace rule, where the fenced-space rule reads them (a session that covers
 *     organism:direct writes under a record space that names extensions; ruled 2026-10-13).
 *   v1.6.0 — 2026-10-13 — appendRows emits one `rowsAppended` event per call (event-bus.ts), which
 *     a workflow's `workspace.rows` trigger starts from.
 *   v1.5.0 — 2026-10-08 — authorizeExtension + gate(): an extension caller (ctx.workspace.appendRows,
 *     readRows) reaches one row space by the two-hand rule (the space names the extension, the
 *     manifest declares workspace.rows, the installer holds an active membership), also when it
 *     runs on a schedule or a workflow step.
 *   v1.4.0 — 2026-09-29 — readRows and readRow take a classification reader, which every row read
 *     passes (TARGET-082).
 *   v1.3.0 — 2026-09-24 — A write on the app path meets the space's writeRole too, with the person's
 *     membership (secaudit 2026-09, A6-8). gate() returned after authorizeApp, so a plain member's
 *     app wrote a space kept to admins; the comment on authorizeApp that said the naming replaced the
 *     writeRole ladder now says the naming opens the space and the person's role still decides.
 *   v1.2.0 — 2026-09-24 — loadSpace reads the workspace creator's copy of the manifest, whatever the
 *     store's order (readWorkspaceManifest takes the node id; secaudit 2026-09, A6-9).
 *   v1.1.0 — 2026-08-29 — authorizeApp + gate(): a role-'app' caller reaches one row space by the
 *     two-hand rule (the space names the app, the person holds organism:rows and an active
 *     membership); every entry point goes through gate().
 *   v1.0.0 — 2026-08-26 — Initial.
 */
import { recordDataWrite } from '../value/data-buffer.js';
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import { appOfWrite } from '../app-record/app-space-identity.js';
import { isSameOwner } from '../../utils/gaii.js';
import type {
  Storage, WorkspaceRowRecord, WorkspaceRowStats,
} from '../../storage/interface.js';
import { checkOrganismNamespaceAccess, placeStopRefusal } from '../place/namespace-access.js';
import { decideWorkspaceRead } from '../place/access.js';
import { isRowBackedSpace, readWorkspaceManifest } from '../place/meta-read.js';
import { emitChange, emitRowsAppended } from '../event-bus.js';
import { rowTarget } from '../classification/labels.js';
import { extensionMarker, fencedSpaceRefusal } from '../place/fenced-space.js';
import { standingMeets, writeRoleMessage, writeStandingOf, type SpaceWriteRole } from '../place/write-role.js';
import type { ContentReader } from '../classification/reader.js';
import {
  WorkspaceRowError, resolveRowSpace, columnsForBody, columnsForWhere,
  type RowSpace, type RowObjectType,
} from '../place/row-space.js';
import {
  planReplacements, planRestore, lastWriterOf, publicRevision, type RowRevisionView,
} from './row-revisions.js';
import { writeWithinQuota, enforceQuota, rowsChanged } from './row-quota.js';
import { sweepRows, sweepRevisions, dropGoneRowRisk } from './internal/row-retention.js';
export type { RowRevisionView } from './row-revisions.js';
import { lockedRowSchema, checkRowBodies } from './row-schema.js';
import { teamDeleteGate } from '../team-record/action-gate.js';
import { agentActHold } from '../place/agent-policy.js';
import { dropWorkspaceRiskEntry } from '../content-risk/risk-keys.js';
import { withRisk } from '../content/risk-read.js';
import { markWrittenRows, riskOfRows } from './internal/row-risk.js';
import { unreadRow, unreadRowsBefore } from './internal/unread-rows.js';
import { tellOwnerOfUnreadDelete } from '../classification/unread-delete.js';
import { knownWorkspace, workspaceMissingText } from '../place/workspace-known.js';
import type { ContentRisk } from '../content-risk/risk-types.js';

export { WorkspaceRowError } from '../place/row-space.js';

/** How many rows one call may append. Past this the caller batches, the way every bulk door here does. */
export const MAX_APPEND_BATCH = 500;

/**
 * The session asking.
 *
 * TWO PRINCIPAL FIELDS, AND THEY ARE NOT INTERCHANGEABLE. `principal` is the raw session subject,
 * because that is exactly what the memory door hands the shared access rule, and a gate fed a
 * different value than the gate it is supposed to match is a gate that has quietly diverged.
 * `identity` is the resolved one (`resolveIdentity`), because that is what gets STORED: an owner
 * session's `sub` is a bare name, and a bare name in `createdBy` is a row nobody can attribute
 * later.
 */
export interface RowCaller {
  principal: string;
  identity: string;
  owner: string;
  roles: string[];
  /** For a role-'app' session: the app's own id, `owner/filename`, from the grant's `app` claim. */
  app?: string;
  /**
   * For an extension writing through `ctx.workspace.appendRows`: its installed name. Set only by
   * services/extension/internal/workspace.ts, never from a request, and `owner` is then the installer.
   */
  extension?: string;
  /**
   * The session's scope words, for the member path's access rule: the fenced-space rule
   * (services/place/fenced-space.ts) reads them when a row space lies under the namespace of a record
   * space that names extensions. Absent for an extension's row call, which holds no session.
   */
  scopes?: readonly string[];
  /**
   * True for a RECEIVER: an outside program that writes through an address and a key of an owner
   * (services/receivers/). `principal` and `identity` are then its own principal,
   * `receiver:<owner>/<name>@<node>`, which is what gets stored, and `owner` is the owner it acts
   * for. Set only by the receivers code path and by a company's booking (services/company-public/
   * booking.ts bookingCaller), never from a request. Read the rule in authorizeReceiver below.
   */
  receiver?: boolean;
  /**
   * Why a write on the receiver path passes a place stop, set only by a company booking's code path
   * (services/company-public/booking.ts bookingCaller), never from a request: `visitor`, the visitor's
   * own confirmation through the booking link; `in-person`, the company's owner deciding a booking
   * signed in themselves, whom no stop holds; `retention`, the node's own removal of a booker's name.
   * Absent, a write meets the stop, as an agent's decision on a booking does (decided 2026-12-13). Not
   * read from the principal's name: an owner may name an incoming webhook `company-booking` too.
   */
  passesPlaceStop?: 'visitor' | 'in-person' | 'retention';
  /** True for the workflow engine's write of a run's row (services/workflow/internal/team-run.ts), set only there, never
   *  from a request. The node writes its own record of the run in the holder's name: the rule is at the top of gate(). */
  runMirror?: boolean;
}

export interface RowServiceDeps {
  storage: Storage;
  config: AimeatConfig;
}

export interface AppendRowsResult {
  written: number;
  rowIds: string[];
  /** The space's namespace the rows were written to (a caller may have named the space by its name). */
  namespace: string;
  /** What the retention sweep removed on the way out. Zero is the ordinary answer. */
  pruned: number;
  /**
   * The rowIds whose earlier content this call replaced across writer families, and which the node
   * kept as a revision (row-revisions.ts). Empty is the ordinary answer.
   */
  revisionsKept: string[];
  /** The updatedAt each row got, by rowId: the version its writer names in the next `expectedUpdatedAt`. */
  updatedAt: Record<string, string>;
}

export interface ReadRowsResult {
  /** One line for an AI reader when a row on the page carries risk marks and its setting warns. */
  content_risk_warning?: string;
  space: string;
  namespace: string;
  /** Each row, with `content_risk` beside it for an AI reader (services/content/risk-read.ts). */
  rows: Array<Omit<WorkspaceRowRecord, 'id' | 'k1' | 'k2' | 'k3' | 'organismId' | 'wsId'> & { content_risk?: ContentRisk }>;
  cursor: string | null;
  /** The fields this space can be filtered by, so a caller learns it from the answer. */
  indexed: string[];
}

/**
 * The address the access rule decides on.
 *
 * A row is not a memory key, but WHO MAY TOUCH IT is exactly the same question, and answering it
 * twice is how one door ends up more permissive than the other. So the space's own address is
 * assembled in the memory key's shape and handed to the same rule. The trailing segment is there
 * because that rule's workspace regex requires one.
 */
function gateKey(organismId: string, wsId: string, namespace: string): string {
  return `organism.${organismId}.w.${wsId}.${namespace}.rows`;
}

/** Membership, role and consent, decided by the shared rule rather than by a second copy of it. */
async function authorize(
  deps: RowServiceDeps, caller: RowCaller,
  organismId: string, wsId: string, namespace: string, mode: 'read' | 'write',
): Promise<void> {
  const refusal = await checkOrganismNamespaceAccess(
    deps,
    { principal: caller.principal, owner: caller.owner, roles: caller.roles, scopes: caller.scopes },
    gateKey(organismId, wsId, namespace), mode,
  );
  if (refusal) throw new WorkspaceRowError(refusal.code, refusal.status, refusal.message, refusal.details); // with the rule's details (a stop's time)
}

/**
 * The APP path: two hands, or neither.
 *
 * An app running in a person's browser holds an app grant (role 'app'), not a membership, and the
 * organism's data is not the person's to open with a click. So a role-'app' caller reaches a row
 * space only when (1) the ORGANISM named the app in the space's `apps` list, (2) the PERSON the app
 * acts for is an active member, and (3) the grant carries `organism:rows`, which the route checked
 * before the call arrived. Not the consent machinery written for agents: the organism's naming is
 * what opens the space to the app, and it names one app for one space. The app appends and reads
 * THAT space; every other space, and every other write surface of the workspace, is closed to it as
 * before. Decided 2026-08-29 so an app can keep an append-only audit trail on the organism it
 * belongs to (the legal-pages demo).
 *
 * THE NAMING OPENS THE SPACE, IT RAISES NOBODY'S ROLE. An app acts for its person, so a write still
 * meets the space's writeRole with that person's membership (gate() below): a plain member's app is
 * refused a space kept to admins, exactly as the member is. This path used to stop here, and the
 * writeRole an organism set was no ceiling for an app (secaudit 2026-09, A6-8).
 */
async function authorizeApp(
  deps: RowServiceDeps, caller: RowCaller, organismId: string, space: RowSpace,
): Promise<void> {
  const app = (caller.app ?? '').trim().toLowerCase();
  if (!app || !space.apps.includes(app)) {
    throw new WorkspaceRowError('ACCESS_DENIED', 403,
      `This space is not open to ${app ? `the app ${app}` : 'apps'}. An organism admin names the apps a row space accepts in the manifest (objectTypes[].apps).`);
  }
  const membership = await deps.storage.getMembership(organismId, caller.owner);
  if (!membership || membership.status !== 'active') {
    throw new WorkspaceRowError('ACCESS_DENIED', 403, 'The person this app acts for is not an active member of this organism.');
  }
}

/** Did the organism name this extension, with its installer, in the space's `extensions` list? */
function namesExtension(space: RowSpace, caller: RowCaller): boolean {
  const ext = (caller.extension ?? '').trim().toLowerCase();
  // extensionMarker: a name that already carries its installer (`<owner>/<name>`) is its own marker.
  return !!ext && space.extensions.includes(extensionMarker(caller.owner, ext));
}

/**
 * The EXTENSION path: the same two hands as the app path, for a script that may run with nobody
 * present.
 *
 * A schedule or a workflow step runs an extension with no session, and the attended road's rule
 * (the extension acts as its caller) has no caller to act as. Lending it the installer's own
 * membership would put the owner's whole authority on a clock, which the scope guard on the
 * attended road exists to refuse. So an extension reaches a row space only when (1) the ORGANISM
 * named the extension in the space's `extensions` list as `installer/name`, (2) its manifest declared `workspace.rows`,
 * which services/extension/internal/workspace.ts checked before the call arrived and the install approval
 * showed, and (3) its INSTALLER is an active member. It appends to and reads that space; every other
 * space, and every record and document surface, stays closed to it. Decided 2026-10-08 so an alert
 * ingest on a schedule can fill a SOC queue (aimeat-soc).
 */
async function authorizeExtension(
  deps: RowServiceDeps, caller: RowCaller, organismId: string, space: RowSpace,
): Promise<void> {
  // The installer is half of the name: an extension name is free again after an uninstall, and the
  // next member to take it must not inherit a space the organism opened to somebody else's code.
  const ext = (caller.extension ?? '').trim().toLowerCase();
  const named = extensionMarker(caller.owner, ext);
  if (!namesExtension(space, caller)) {
    throw new WorkspaceRowError('ACCESS_DENIED', 403,
      `This space is not open to the extension ${ext ? named : '(unnamed)'}. An organism admin names the extensions a row space accepts in the manifest, as installer/name (objectTypes[].extensions).`);
  }
  const membership = await deps.storage.getMembership(organismId, caller.owner);
  if (!membership || membership.status !== 'active') {
    throw new WorkspaceRowError('ACCESS_DENIED', 403, 'The person who installed this extension is not an active member of this organism.');
  }
}

/**
 * The RECEIVER path: the owner's own membership, never more.
 *
 * A receiver holds no session and no membership of its own. Its owner made it and gave it a key, so
 * it decides as its owner signed in as themselves would: the owner is an active member, the member
 * path's namespace rule and, on a read, the workspace read decision are asked for the owner's GHII,
 * and gate() then asks the space's writeRole for the owner. On top of that a receiver is not a
 * person: a write under the namespace of a record space that names extensions (services/place/fenced-space.ts)
 * is refused to it, as to every caller that is not the account holder in person and holds no
 * `organism:direct`, which a receiver never does. The app and extension paths are never taken, and
 * a caller that claims to be a receiver and one of those as well is refused. What is stored is the
 * receiver's own principal, so its rows are its own writer family (row-revisions.ts writerFamily).
 *
 * A receiver is not a person signed in either, so a write while the lead has stopped the agents' work
 * in the organism is refused with the place stop's own answer (placeStopRefusal, the one the namespace
 * rule gives; F-2bbf6fb531, decided 2026-12-13). A company booking's visitor, its owner in person and
 * the node's retention of it are not held (RowCaller.passesPlaceStop); an agent's decision on a
 * booking is. Reads are not held.
 */
async function authorizeReceiver(
  deps: RowServiceDeps, caller: RowCaller, organismId: string, wsId: string, space: RowSpace, mode: 'read' | 'write',
): Promise<void> {
  const owner = (caller.owner ?? '').trim();
  const prefix = `receiver:${owner}/`;
  if (!owner || caller.app !== undefined || caller.extension !== undefined || caller.roles.includes('app')
    || !caller.principal.startsWith(prefix) || !caller.principal.endsWith(`@${deps.config.nodeId}`)
    || caller.identity !== caller.principal) {
    throw new WorkspaceRowError('ACCESS_DENIED', 403, 'This receiver call does not name its owner consistently, so it is refused.');
  }
  if (mode === 'write' && caller.passesPlaceStop === undefined) {
    const stopped = await placeStopRefusal(deps.storage, organismId);
    if (stopped) throw new WorkspaceRowError(stopped.code, stopped.status, stopped.message, stopped.details);
  }
  const ownerGhii = `${owner}@${deps.config.nodeId}`;
  const asOwner: RowCaller = { principal: ownerGhii, identity: ownerGhii, owner, roles: ['owner'], scopes: [] };
  await authorize(deps, asOwner, organismId, wsId, space.namespace, mode);
  if (mode === 'read') {
    await requireWorkspaceRead(deps, asOwner, organismId, wsId);
    return;
  }
  const fenced = await fencedSpaceRefusal(deps,
    { principal: caller.principal, roles: caller.roles, scopes: [] },
    organismId, wsId, { key: gateKey(organismId, wsId, space.namespace) });
  if (fenced) throw new WorkspaceRowError(fenced.code, fenced.status, fenced.message);
}

/**
 * A READ meets the workspace read decision, the same one the records loader makes.
 *
 * Membership opens the organism, not the workspace: the records path (services/place/access.ts
 * decideWorkspaceRead) asks on top of it whether the caller may read THIS workspace's manifest, as
 * its creator, as the same owner, as an organism manager, or on a viewer or contributor grant. Rows
 * asked only the namespace rule, which for a person signed in as themselves is active membership
 * alone, so a plain member read every row of a workspace whose records answered them with nothing
 * (secaudit 2026-10). One read, one decision, taken here.
 */
async function requireWorkspaceRead(
  deps: RowServiceDeps, caller: RowCaller, organismId: string, wsId: string,
): Promise<void> {
  const organism = await deps.storage.getOrganism(organismId);
  if (!organism) {
    throw new WorkspaceRowError('NOT_FOUND', 404, `No organism "${organismId}".`);
  }
  const decision = await decideWorkspaceRead(
    deps.storage, deps.config, organism, caller.principal, caller.owner, caller.identity, wsId,
  );
  if (!decision.canRead) {
    throw new WorkspaceRowError('ACCESS_DENIED', 403,
      'You may not read this workspace. Its creator, or an admin of this organism, gives you a viewer or contributor grant.');
  }
}

/**
 * Every entry point goes through here: the app path or the extension path when the caller is one,
 * else the member path. A read then meets the workspace read decision, and a write meets the space's
 * writeRole, with the membership of the person the caller is or acts for: an app or an extension is
 * never more than its person.
 *
 * The extension path and the app path do not meet the read decision, and that is deliberate. Each
 * reaches ONE space the organism's manifest names it in, which is a grant an organism admin wrote
 * on purpose, and an extension holds no session at all. The October 2026 audit reproduced the read
 * past the workspace gate on the MEMBER path only (a person signed in as themselves), so only that
 * path is closed here. A named app reads every row of its space for any active member, also one who
 * holds no grant to the workspace: the admin who names the app on the space gives that grant, and
 * the member needs none of their own (Jouni, 2026-12-13; F-b3f07b038b). The contract is
 * test/e2e-app-rows.ts, case A6-8.
 */
async function gate(
  deps: RowServiceDeps, caller: RowCaller, organismId: string, wsId: string, space: RowSpace, mode: 'read' | 'write',
): Promise<void> {
  // The workflow engine's copy of a run (RowCaller.runMirror): only the run row space, and only while
  // the run's holder is a member who reads the workspace. The space's writeRole is not asked.
  if (caller.runMirror === true) {
    if (mode !== 'write' || space.namespace !== 'shared.workflow-runs') throw new WorkspaceRowError('ACCESS_DENIED', 403, 'The workflow engine writes the rows of workflow runs and nothing else.');
    await authorize(deps, caller, organismId, wsId, space.namespace, 'read');
    return requireWorkspaceRead(deps, caller, organismId, wsId);
  }
  // A receiver first, and only its own path: it never reaches the extension or the app branch.
  if (caller.receiver === true) {
    await authorizeReceiver(deps, caller, organismId, wsId, space, mode);
  } else if (caller.extension !== undefined) {
    await authorizeExtension(deps, caller, organismId, space);
  } else if (caller.roles.includes('app')) {
    await authorizeApp(deps, caller, organismId, space);
  } else {
    await authorize(deps, caller, organismId, wsId, space.namespace, mode);
    if (mode === 'read') await requireWorkspaceRead(deps, caller, organismId, wsId);
  }
  if (mode === 'write') await requireWriteRole(deps, caller, organismId, wsId, space);
}

/**
 * The space's own writeRole, on top of membership. Read is every member's. The one rule the memory
 * spaces use too (services/place/write-role.ts): `owner` is the workspace's creator or an organism
 * admin, `admin` is an organism admin, for the person the caller is or acts for. Until 2026-11-21
 * `owner` here was the organism's creator alone.
 */
async function requireWriteRole(
  deps: RowServiceDeps, caller: RowCaller, organismId: string, wsId: string, space: RowSpace,
): Promise<void> {
  if (space.writeRole === 'member') return;
  // A value the manifest schema does not know was the strictest rule here before, and stays the
  // strictest of the three.
  const role: SpaceWriteRole = space.writeRole === 'admin' ? 'admin' : 'owner';
  const standing = await writeStandingOf(deps.storage, organismId, wsId, caller.owner || null, { needCreator: role === 'owner' });
  if (!standingMeets(role, standing)) {
    throw new WorkspaceRowError('ACCESS_DENIED', 403, writeRoleMessage(space.name, role));
  }
}

/** Resolve the space, or say why not, from the manifest every surface reads the same way. */
async function loadSpace(
  deps: RowServiceDeps, organismId: string, wsId: string, space: string,
): Promise<RowSpace> {
  const manifest = await readWorkspaceManifest(deps.storage, organismId, wsId, deps.config.nodeId);
  if (!manifest) {
    throw new WorkspaceRowError('WS_NOT_FOUND', 404, workspaceMissingText(wsId));
  }
  return resolveRowSpace(manifest.objectTypes as RowObjectType[] | undefined, space);
}

/**
 * The space, for a caller every gate lets through. Every refusal on the way, the one that lists the
 * workspace's row spaces included, is that of a missing workspace for a person who may not know of it.
 * An extension that the space names keeps the reason, also when its installer is no member: an admin of the
 * organism named that installer, so the workspace is no secret to them, and the reason says what is missing.
 */
async function openSpace(
  deps: RowServiceDeps, caller: RowCaller, organismId: string, wsId: string, name: string, mode: 'read' | 'write',
): Promise<RowSpace> {
  let space: RowSpace | undefined;
  try {
    space = await loadSpace(deps, organismId, wsId, name);
    await gate(deps, caller, organismId, wsId, space, mode);
    return space;
  } catch (err) {
    if (!(err instanceof WorkspaceRowError) || (space && namesExtension(space, caller)) || await knownWorkspace(deps.storage, deps.config, organismId, wsId, caller)) throw err;
    throw new WorkspaceRowError('WS_NOT_FOUND', 404, workspaceMissingText(wsId));
  }
}

/** What leaves the service. The surrogate id and the column positions are ours, not the caller's. */
function publicRow(r: WorkspaceRowRecord, reader: string): ReadRowsResult['rows'][number] {
  return {
    namespace: r.namespace,
    rowId: r.rowId,
    occurredAt: r.occurredAt,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    createdBy: r.createdBy,
    updatedBy: lastWriterOf(r),
    // Which app a person used is for that person's own account, not for every member.
    ...(r.writtenByApp && isSameOwner(reader, lastWriterOf(r)) ? { writtenByApp: r.writtenByApp } : {}),
    body: r.body,
    bytes: r.bytes,
  };
}

/** ISO 8601, or a refusal naming the field. A silently-corrected date is a wrong answer later. */
function isoOr(value: unknown, field: string, fallback: string): string {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value !== 'string') {
    throw new WorkspaceRowError('INVALID_ROW', 400, `${field} must be an ISO 8601 timestamp string.`);
  }
  const t = Date.parse(value);
  if (Number.isNaN(t)) {
    throw new WorkspaceRowError('INVALID_ROW', 400, `${field} is not a date this node can read: "${value}". Use ISO 8601, e.g. 2026-08-26T09:15:00Z.`);
  }
  return new Date(t).toISOString();
}

export interface AppendRowsInput {
  organismId: string;
  wsId: string;
  space: string;
  rows: Array<{ rowId?: unknown; occurredAt?: unknown; body?: unknown; expectedUpdatedAt?: unknown }>;
  /** The rows hold content from outside the node, and the caller marks them at the intake point itself. */
  marksAsIntake?: true;
}

/** Append rows, then apply the space's retention. Every gate above runs first, in order. */
export async function appendRows(
  deps: RowServiceDeps, caller: RowCaller, input: AppendRowsInput,
): Promise<AppendRowsResult> {
  const { storage, config } = deps;
  const { organismId, wsId } = input;

  if (!Array.isArray(input.rows) || input.rows.length === 0) {
    throw new WorkspaceRowError('NO_ROWS', 400, 'Pass at least one row to append.');
  }
  if (input.rows.length > MAX_APPEND_BATCH) {
    throw new WorkspaceRowError('BATCH_TOO_LARGE', 400,
      `${input.rows.length} rows in one call; the cap is ${MAX_APPEND_BATCH}. Send them in batches of ${MAX_APPEND_BATCH}.`);
  }

  const space = await openSpace(deps, caller, organismId, wsId, input.space, 'write');

  const now = new Date().toISOString();
  const maxRowBytes = config.wsRowsMaxRowKb * 1024;
  const writtenByApp = await appOfWrite(storage, config.nodeId);
  /** The version each named row must hold, for the rows whose caller said one. */
  const expected = new Map<string, string | null>();

  const records: WorkspaceRowRecord[] = input.rows.map((raw, i) => {
    const body = raw.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new WorkspaceRowError('INVALID_ROW', 400, `rows[${i}] needs a \`body\` object.`);
    }
    const bodyObj = body as Record<string, unknown>;
    const bytes = Buffer.byteLength(JSON.stringify(bodyObj), 'utf8');
    if (bytes > maxRowBytes) {
      throw new WorkspaceRowError('ROW_TOO_LARGE', 413,
        `rows[${i}] is ${bytes} bytes and the limit for one row is ${maxRowBytes}. A row is a row: something this size is a document, and it belongs in a memory record or the file store with the row pointing at it.`);
    }
    const rowId = typeof raw.rowId === 'string' && raw.rowId.trim()
      ? raw.rowId.trim()
      : randomUUID();
    if (rowId.length > 200) {
      throw new WorkspaceRowError('INVALID_ROW', 400, `rows[${i}].rowId is longer than 200 characters.`);
    }
    const occurredAt = isoOr(raw.occurredAt, `rows[${i}].occurredAt`, now);
    if (raw.expectedUpdatedAt !== undefined) {
      if (typeof raw.rowId !== 'string' || !raw.rowId.trim()) {
        throw new WorkspaceRowError('INVALID_ROW', 400, `rows[${i}] names expected_updated_at, which needs the row_id it is about.`);
      }
      expected.set(rowId, raw.expectedUpdatedAt === null ? null : isoOr(raw.expectedUpdatedAt, `rows[${i}].expected_updated_at`, ''));
    }
    return {
      id: randomUUID(),
      organismId, wsId, namespace: space.namespace, rowId,
      ...columnsForBody(space, bodyObj),
      occurredAt, createdAt: now, updatedAt: now,
      createdBy: caller.identity,
      ...(writtenByApp ? { writtenByApp } : {}),
      body: bodyObj,
      bytes,
    };
  });

  // 4b. The space's schema, when one is set, against EVERY row of the batch, before the quota and
  // before any write: one bad row writes nothing (row-schema.ts; developer ruling 2026-11-07).
  const schema = await lockedRowSchema(storage, organismId, wsId, space.namespace);
  if (schema) checkRowBodies(schema, space.name, records.map(r => r.body));

  // A repeated rowId inside ONE call would make the added-count a guess, and on Postgres a single
  // statement cannot update the same row twice. Last one wins, which matches what the store does
  // across calls.
  const deduped = [...new Map(records.map(r => [r.rowId, r])).values()];

  // Every refusal first, then the agent policy: a write the checks above or the quota refuse asks no
  // person to approve it (coherence review C1, as for publish, reopen and the deletes). The quota is
  // counted again in the write itself, which is what holds under parallel batches.
  await enforceQuota(deps, organismId, wsId, deduped);
  if (expected.size) {
    const held = new Map((await storage.getWorkspaceRowsByIds(organismId, wsId, space.namespace, [...expected.keys()])).map(r => [r.rowId, r.updatedAt]));
    const stale = [...expected].filter(([id, at]) => (held.get(id) ?? null) !== at).map(([id]) => id);
    if (stale.length) throw rowsChanged(stale);
  }
  await rowWriteHold(deps, caller, organismId, wsId, { space: space.namespace, rows: input.rows },
    `append ${input.rows.length} row${input.rows.length === 1 ? '' : 's'} to ${space.name}`);

  // A row this call replaces keeps its content as a revision when its last writer is of another
  // family, and keeps its first author (row-revisions.ts, ruled 2026-10-22). 5 and 6: the quotas are
  // counted in the same step as the write of the rows and those revisions, so parallel batches
  // cannot pass them together, and a refusal writes nothing (row-quota.ts, F-167076e0a1). The rows
  // that are replaced are read in that step too, so a write that landed just before this one is kept,
  // and replacedAt is taken there: `now` may be from before that write, which the list orders by.
  const replaced = new Set<string>();
  const { revisions, updatedAt } = await writeWithinQuota(deps, deduped,
    existing => planReplacements(existing, caller.identity, deduped, new Date().toISOString(), replaced), expected);
  const revisionsKept = revisions.map(v => v.rowId);
  // The data counts: rows of these sizes were shared into the organism (services/value/data-buffer.ts).
  for (const r of deduped) recordDataWrite({ ownerGaii: caller.identity, principal: caller.identity, kind: 'row', bytes: r.bytes });
  if (!input.marksAsIntake) markWrittenRows(deps, caller, { organismId, wsId, namespace: space.namespace }, deduped);

  const pruned = await sweepRows(deps, organismId, wsId, space);
  await sweepRevisions(deps, organismId, wsId, space);

  emitChange('organisms', undefined);
  // One event for the whole call, after the insert: a workflow that starts on new rows starts once
  // for a batch of five hundred, and never for rows a gate above refused.
  emitRowsAppended({
    nodeId: config.nodeId, organismId, wsId, space: space.name, namespace: space.namespace,
    rowIds: deduped.map(r => r.rowId), replacedRowIds: [...replaced], createdBy: caller.identity,
  });
  return {
    written: deduped.length, rowIds: deduped.map(r => r.rowId), namespace: space.namespace, pruned, revisionsKept,
    updatedAt: Object.fromEntries(updatedAt),
  };
}

/** The quotas (row-quota.ts, moved there on 2026-12-13); a workspace import asks enforceQuota from here. */
export { enforceQuota } from './row-quota.js';

export interface ReadRowsInput {
  organismId: string;
  wsId: string;
  space: string;
  where?: Record<string, unknown>;
  since?: string;
  until?: string;
  changedSince?: string;
  limit?: number;
  cursor?: string;
  order?: 'asc' | 'desc';
  /** The classification reader (TARGET-082): the loader takes one, so no read skips the check. */
  reader: ContentReader;
}

export async function readRows(
  deps: RowServiceDeps, caller: RowCaller, input: ReadRowsInput,
): Promise<ReadRowsResult> {
  const space = await openSpace(deps, caller, input.organismId, input.wsId, input.space, 'read');

  const cols = columnsForWhere(space, input.where);
  const page = await deps.storage.listWorkspaceRows({
    organismId: input.organismId,
    wsId: input.wsId,
    namespace: space.namespace,
    ...cols,
    ...(input.since ? { since: isoOr(input.since, 'since', input.since) } : {}),
    ...(input.until ? { until: isoOr(input.until, 'until', input.until) } : {}),
    ...(input.changedSince ? { changedSince: isoOr(input.changedSince, 'changed_since', input.changedSince) } : {}),
    ...(input.limit ? { limit: input.limit } : {}),
    ...(input.cursor ? { cursor: input.cursor } : {}),
    ...(input.order ? { order: input.order } : {}),
  });

  // A row this reader may not see is not on the page. The cursor still names where the page ended.
  const shown = await input.reader.show(page.rows, r => rowTarget(input.organismId, input.wsId, space.namespace, r.rowId));
  const risked = await rowsAsRead(deps, caller, input.organismId, input.wsId, space, shown);
  return {
    ...(risked.warning ? { content_risk_warning: risked.warning } : {}),
    space: space.name,
    namespace: space.namespace,
    rows: risked.rows,
    cursor: page.cursor,
    indexed: space.indexOn,
  };
}

/**
 * The rows as this caller receives them: the content risk marks travel with each row to an AI reader,
 * and a held row's body is left out (services/content/risk-read.ts). One rule for the page read and
 * the one-row read, which gave a held row's whole body to an agent or an extension (coherence review C2).
 */
async function rowsAsRead(
  deps: RowServiceDeps, caller: RowCaller, organismId: string, wsId: string, space: RowSpace, rows: WorkspaceRowRecord[],
): Promise<{ warning: string | null; rows: ReadRowsResult['rows'] }> {
  const rr = await riskOfRows(deps, caller, { organismId, wsId, namespace: space.namespace }, rows);
  return {
    warning: rr.warning,
    rows: rows.map((r, i) => withRisk(publicRow(r, caller.identity) as unknown as Record<string, unknown>, rr.items[i] ?? null, ['body']) as unknown as ReadRowsResult['rows'][number]),
  };
}

export async function readRow(
  deps: RowServiceDeps, caller: RowCaller,
  organismId: string, wsId: string, spaceName: string, rowId: string, reader: ContentReader,
): Promise<ReadRowsResult['rows'][number]> {
  const space = await openSpace(deps, caller, organismId, wsId, spaceName, 'read');
  const stored = await deps.storage.getWorkspaceRow(organismId, wsId, space.namespace, rowId);
  // A row this reader may not see answers as an absent one.
  const [row] = stored ? await reader.show([stored], () => rowTarget(organismId, wsId, space.namespace, rowId)) : [];
  if (!row) {
    throw new WorkspaceRowError('NOT_FOUND', 404, `No row "${rowId}" in ${space.name}.`);
  }
  return (await rowsAsRead(deps, caller, organismId, wsId, space, [row])).rows[0]!;
}

/**
 * An AI's row delete in a team's workspaces waits for a lead (services/team-record/action-gate.ts, T7). The
 * ask is named as the rows' address in the workspace, `organism.<id>.w.<ws>.<namespace>.<what>`. Its
 * callers answer a missing row or an empty space first, so no lead is asked about removing nothing.
 */
async function teamRowGate(deps: RowServiceDeps, caller: RowCaller, organismId: string, wsId: string, namespace: string, what: string): Promise<void> {
  const held = await teamDeleteGate(deps, caller,
    [`organism.${organismId}.w.${wsId}.${namespace}.${what.replace(/\s+/g, '-')}`], `delete ${what} in ${namespace}`);
  if (held) throw new WorkspaceRowError(held.code, held.status, held.message, held.details);
}

/**
 * The workspace's agent policy for a row write (services/place/agent-policy.ts): appending rows and
 * restoring a revision are writes, low risk, and wait for a person where the level says so. `parts` is
 * what exactly is asked, so only the same ask passes on the approval.
 */
async function rowWriteHold(deps: RowServiceDeps, caller: RowCaller, organismId: string, wsId: string, parts: unknown, summary: string): Promise<void> {
  const held = await agentActHold(deps, { principal: caller.principal, roles: caller.roles, extension: caller.extension },
    { orgId: organismId, wsId, act: 'write', parts, summary });
  if (held) throw new WorkspaceRowError(held.code, held.status, held.message, held.details);
}

export async function deleteRow(
  deps: RowServiceDeps, caller: RowCaller,
  organismId: string, wsId: string, spaceName: string, rowId: string, reader?: ContentReader,
): Promise<void> {
  const space = await openSpace(deps, caller, organismId, wsId, spaceName, 'write');
  if (!(await deps.storage.getWorkspaceRow(organismId, wsId, space.namespace, rowId))) throw new WorkspaceRowError('NOT_FOUND', 404, `No row "${rowId}" in ${space.name}.`);
  await teamRowGate(deps, caller, organismId, wsId, space.namespace, `row ${rowId}`);
  const unread = await unreadRow(reader, { organismId, wsId, namespace: space.namespace }, rowId);
  const removed = await deps.storage.deleteWorkspaceRow(organismId, wsId, space.namespace, rowId);
  if (!removed) {
    throw new WorkspaceRowError('NOT_FOUND', 404, `No row "${rowId}" in ${space.name}.`);
  }
  await tellOwnerOfUnreadDelete(deps, reader, unread, { final: true });
  // The row's kept revisions go with it: the delete authority removed the row, and a removed row has
  // no history to come back from.
  await deps.storage.deleteWorkspaceRowRevisions(organismId, wsId, space.namespace, rowId);
  // So do its content risk marks (content-risk/risk-keys.ts).
  await dropWorkspaceRiskEntry(deps.storage, deps.config.nodeId, organismId, wsId, `row:${space.namespace}:${rowId}`);
  emitChange('organisms', undefined);
}

export async function deleteRowsBefore(
  deps: RowServiceDeps, caller: RowCaller,
  organismId: string, wsId: string, spaceName: string, before: string, reader?: ContentReader,
): Promise<number> {
  const space = await openSpace(deps, caller, organismId, wsId, spaceName, 'write');
  const cutoff = isoOr(before, 'before', '');
  if (!cutoff) {
    throw new WorkspaceRowError('INVALID_ROW', 400, 'Name the cutoff as an ISO 8601 timestamp in `before`.');
  }
  if (!((await deps.storage.workspaceRowStats(organismId, wsId, space.namespace))[0]?.rows)) return 0;
  await teamRowGate(deps, caller, organismId, wsId, space.namespace, `rows before ${cutoff}`);
  const unread = await unreadRowsBefore(deps.storage, reader, { organismId, wsId, namespace: space.namespace }, cutoff);
  const removed = await deps.storage.deleteWorkspaceRowsBefore(organismId, wsId, space.namespace, cutoff);
  if (removed) await tellOwnerOfUnreadDelete(deps, reader, unread, { final: true });
  // The revisions of the rows removed here go with them (sweepRevisions drops a gone row's), and so do
  // their content risk marks.
  if (removed) await sweepRevisions(deps, organismId, wsId, space);
  if (removed) await dropGoneRowRisk(deps, organismId, wsId, space.namespace);
  if (removed) emitChange('organisms', undefined);
  return removed;
}

/**
 * One row's kept earlier contents, newest replacement first (row-revisions.ts).
 *
 * WHO MAY LIST AND RESTORE is the delete authority: this service asks the write gate of the space,
 * and the REST routes and the MCP tools add memory:purge beside organism:write, the words the row
 * delete asks. The owner in person passes both. A revision passes the caller's classification reader
 * at the row's own address, as a row read does.
 */
export async function listRowRevisions(
  deps: RowServiceDeps, caller: RowCaller,
  organismId: string, wsId: string, spaceName: string, rowId: string, reader: ContentReader,
): Promise<{ space: string; rowId: string; revisions: RowRevisionView[] }> {
  const space = await openSpace(deps, caller, organismId, wsId, spaceName, 'write');
  const kept = await deps.storage.listWorkspaceRowRevisions(organismId, wsId, space.namespace, rowId);
  const shown = await reader.show(kept, v => rowTarget(organismId, wsId, space.namespace, v.rowId));
  return { space: space.name, rowId, revisions: shown.map(publicRevision) };
}

/**
 * Put a kept revision back as the row's content. The content the restore replaces is kept as a
 * revision in turn, whoever wrote it, so a restore can itself be undone. The row keeps its first
 * author in createdBy and names the restorer in updatedBy.
 */
export async function restoreRowRevision(
  deps: RowServiceDeps, caller: RowCaller,
  organismId: string, wsId: string, spaceName: string, rowId: string, revisionId: string, reader: ContentReader,
): Promise<{ rowId: string; restored: string; revisionKept: boolean }> {
  const { storage, config } = deps;
  const space = await openSpace(deps, caller, organismId, wsId, spaceName, 'write');
  const stored = await storage.getWorkspaceRowRevision(organismId, wsId, space.namespace, revisionId);
  const [rev] = stored && stored.rowId === rowId
    ? await reader.show([stored], v => rowTarget(organismId, wsId, space.namespace, v.rowId)) : [];
  if (!rev) {
    throw new WorkspaceRowError('NOT_FOUND', 404, `No kept revision "${revisionId}" of row "${rowId}" in ${space.name}.`);
  }
  // A restore is a write, so the space's schema in force now binds it too: a revision kept before
  // the schema changed is refused rather than put back past it (row-schema.ts).
  const schema = await lockedRowSchema(storage, organismId, wsId, space.namespace);
  if (schema) checkRowBodies(schema, space.name, [rev.body]);
  const now = new Date().toISOString();
  const writtenByApp = await appOfWrite(storage, config.nodeId);
  // As the row is when none is stored; the write settles it against the stored one below.
  const record: WorkspaceRowRecord = {
    id: rev.id, organismId, wsId, namespace: space.namespace, rowId,
    ...columnsForBody(space, rev.body),
    occurredAt: rev.occurredAt, createdAt: now, updatedAt: now,
    createdBy: rev.createdBy, updatedBy: caller.identity, ...(writtenByApp ? { writtenByApp } : {}),
    body: rev.body, bytes: rev.bytes,
  };
  // Every refusal first (the revision, the schema, the quota), then the agent policy, so a restore
  // that cannot happen asks no person (coherence review C1). The quotas are counted again in the
  // same step as the write (row-quota.ts, F-167076e0a1).
  await enforceQuota(deps, organismId, wsId, [record]);
  await rowWriteHold(deps, caller, organismId, wsId, { space: space.namespace, rowId, revisionId }, `restore row ${rowId} in ${space.name} to an earlier revision`);
  // The content the restore replaces is the one stored at the write, read in that same step.
  const { revisions } = await writeWithinQuota(deps, [record], ([current]) => planRestore(current, caller.identity, record, new Date().toISOString()));
  const revisionKept = revisions.length > 0;
  markWrittenRows(deps, caller, { organismId, wsId, namespace: space.namespace }, [record]);
  await sweepRevisions(deps, organismId, wsId, space);
  emitChange('organisms', undefined);
  emitRowsAppended({
    nodeId: config.nodeId, organismId, wsId, space: space.name, namespace: space.namespace,
    rowIds: [rowId], replacedRowIds: revisionKept ? [rowId] : [], createdBy: caller.identity,
  });
  return { rowId, restored: revisionId, revisionKept };
}

export async function spaceStats(
  deps: RowServiceDeps, caller: RowCaller,
  organismId: string, wsId: string, spaceName: string,
): Promise<WorkspaceRowStats> {
  const space = await openSpace(deps, caller, organismId, wsId, spaceName, 'read');
  const [stats] = await deps.storage.workspaceRowStats(organismId, wsId, space.namespace);
  return stats ?? {
    namespace: space.namespace, rows: 0, bytes: 0, oldest: null, newest: null, lastWriteAt: null,
  };
}

/**
 * What a workspace INDEX shows for its row spaces: a count and a last-write, never the rows.
 *
 * This is the property the whole backing exists for. The memory-backed index materialises every
 * value to derive a title and truncates at 5000 with no signal; a row space answers the same
 * question with one aggregate, and stays honest at any size.
 */
export async function workspaceRowIndex(
  deps: RowServiceDeps, organismId: string, wsId: string,
  objectTypes: RowObjectType[] | undefined,
): Promise<Record<string, WorkspaceRowStats>> {
  const spaces = (objectTypes ?? []).filter(isRowBackedSpace);
  if (!spaces.length) return {};
  const stats = await deps.storage.workspaceRowStats(organismId, wsId);
  const byNamespace = new Map(stats.map(s => [s.namespace, s]));
  const out: Record<string, WorkspaceRowStats> = {};
  for (const ot of spaces) {
    const ns = (ot.namespace ?? ot.name) as string | undefined;
    if (!ns) continue;
    const name = (ot.name ?? ns) as string;
    out[name] = byNamespace.get(ns) ?? {
      namespace: ns, rows: 0, bytes: 0, oldest: null, newest: null, lastWriteAt: null,
    };
  }
  return out;
}

/**
 * The compiled JSON Schema of a row space, or null when the space has none, for a code path that
 * wants to check or show the shape before it calls appendRows. No source file calls it today;
 * test/unit/workspace-rows-receiver-schema.test.ts holds its contract. `space` is the
 * objectType name or its namespace, as on every row call. It throws WorkspaceRowError when the
 * workspace has no manifest or `space` is not a row space there. It reads no row and asks no
 * access rule: appendRows still decides who may write, and still checks every body itself.
 */
export async function rowSpaceSchema(
  deps: RowServiceDeps, organismId: string, wsId: string, space: string,
): Promise<object | null> {
  const resolved = await loadSpace(deps, organismId, wsId, space);
  return lockedRowSchema(deps.storage, organismId, wsId, resolved.namespace);
}
