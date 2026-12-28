/**
 * @file src/services/owner-export/approvals-export-ops.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The approvals export operations every surface calls: start, status and cancel, for
 *   one of three reaches. REST: routes/owners/approvals-export.ts; MCP: aimeat_trail_list (reach own and
 *   organism) and aimeat_compliance_report (reach node). It is one export that shows where
 *   a person approved or declined an agent's act: who, when and on what ground (rows.ts, sources.ts).
 *
 *   IT IS A JOB OF THE DATA EXPORT'S QUEUE (services/owner-export/): the same queue, runner, folder,
 *   keep days and signed download links. The job is kept in the asker's account, in the slot of its
 *   reach, so an account holds one export per reach at a time: a new one replaces a finished one,
 *   and a ready one is removed after `storage.export_keep_days`.
 *
 *   WHO, PER REACH. Refused for every reach: a visitor from another node, an app grant, an ecosystem
 *   app, an anonymous caller. The account holder in person needs no word; an agent needs the read
 *   word to read the state and the write word to start or cancel.
 *   - own: the caller's own account, and no other. Words memory:read and memory:write.
 *   - organism: the caller's account owns the organism or is one of its admins (organismForManager);
 *     a plain member is refused. Words organism:read and organism:write.
 *   - node: the operator, by the compliance rule (services/compliance/access.ts): an operator
 *     account in person, or its agent holding compliance:read to read and compliance:write to
 *     start or cancel, which no wildcard carries. A start is sent to the organisation's monitoring
 *     as an operator event.
 *
 *   THE DOWNLOAD LINK GOES TO A PERSON ONLY, as the data export's does: an agent starts an export,
 *   reads its state, its row counts, its checksum and the id of its signed record, and never gets
 *   the link. The link is made on every read of the state, after the reach's rule was asked again,
 *   so a person whose right to the reach ended gets none.
 *
 *   THE ROW LIMIT. An export holds at most `quota.approvals_export_max_rows` rows (or a smaller
 *   `max_rows` the caller named). When more exist it keeps the newest, and its state says so in
 *   `limit_reached`, with the `to` that asks for the rest.
 *
 *   ONE READ FOR A PAGE. approvalsExportOverview answers the current export (or none), the slot's
 *   earlier exports with the id of each one's signed checksum, and the limits; for an organism how
 *   its decision log is kept, for the whole node the organisms an export can be narrowed to
 *   (`organism_id` on the start, the operator's reach only).
 * @structure ApprovalsTarget · ApprovalsExportDeps · approvalsExportOverview · startApprovalsExport · approvalsExportStatus · cancelApprovalsExport
 * @usage const out = await startApprovalsExport(deps, caller, { reach: 'own', owner: caller.owner }, {});
 * @version-history
 *   2026-12-28 — The export of a private organism answers a caller with no relation to it as that of a missing
 *     one (security review portion 87).
 *   2026-12-23 — A removal looks in every export folder that was in use (security review portion 50,
 *     F-34e806e9c1).
 *   2026-12-23 — The state answers workflow_answers_from with a note (coherence review of portion 39, C6).
 *   2026-12-13 — place_in_queue counts the order the runner takes the queue, round-robin by account.
 *   v1.1.0 — 2026-12-05 — approvalsExportOverview for the pages; the whole node's export can be
 *     narrowed to one organism (organism_id).
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 19: the approvals export).
 */
import { randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import { toLocale } from '../../i18n.js';
import { COMPLIANCE_READ_SCOPE, COMPLIANCE_WRITE_SCOPE } from '../../utils/scope-coverage.js';
import { complianceRefusal } from '../compliance/access.js';
import { organismForManager } from '../organism-read/manager.js';
import { knownOrganism } from '../place/known-to.js';
import { archivePrefix } from'../workspace/operations/decision-archive.js';
import { generateDownloadToken } from '../stored-files/download-token.js';
import { emitChange } from '../event-bus.js';
import { UNCHANGED } from '../record-cas.js';
import { siemEmit } from '../siem/siem-export.js';
import {
  JOB_ID_PREFIX, changeExportJob, claimExportJob, dequeue, enqueue, placeInTurn, readExportJob, readQueue,
  type ApprovalsExportAsk, type ExportJob, type ExportSlot,
} from '../export-files/job-store.js';
import { accountFolderName, freeDiskBytes, removeExportFolder } from '../export-files/folders.js';
import { exportRoots } from '../export-files/export-roots.js';
import { cancelRunning, kickExports, EXPORT_DOMAIN } from './runner.js';

export interface ApprovalsExportDeps { storage: Storage; config: AimeatConfig }

/** Whose approvals: one account's own, one organism's, or the whole node's. */
export type ApprovalsTarget =
  | { reach: 'own'; owner: string }
  | { reach: 'organism'; organism: string }
  | { reach: 'node' };

type Refusal = { ok: false; status: number; code: string; message: string };
type Outcome = { ok: true; status?: number; data: Record<string, unknown> } | Refusal;

const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });
/** Kept free on the disk; an export is small, and a full disk still stops it. */
const DISK_RESERVE = 1024 * 1024 * 1024;
/** How long a download link works. */
const LINK_SECONDS = 3600;
const SLOT: Record<ApprovalsTarget['reach'], ExportSlot> = { own: 'approvals', organism: 'approvals-organism', node: 'approvals-node' };
/** The REST address of each reach's export, for the `next` line of an answer. */
const pathOf = (t: ApprovalsTarget): string => (t.reach === 'own' ? `/v1/owners/${t.owner}/approvals-export`
  : t.reach === 'organism' ? `/v1/organisms/${t.organism}/approvals-export` : '/v1/admin/compliance/approvals-export');

/** May this caller read (or start and cancel) the export of this target? The rule of the reach. */
async function refusalFor(deps: ApprovalsExportDeps, c: CallerContext, t: ApprovalsTarget, act: 'read' | 'write'): Promise<Refusal | null> {
  if (c.visitor || c.kind === 'app' || c.kind === 'ecosystem' || c.anonymous) {
    return refuse(403, 'ACCESS_DENIED', 'An approvals export belongs to an account: its holder, their agents or the operator asks for it.');
  }
  if (t.reach === 'node') {
    const denied = await complianceRefusal(deps.storage, { gaii: c.principal, scopes: [...c.scopes] }, act === 'read' ? COMPLIANCE_READ_SCOPE : COMPLIANCE_WRITE_SCOPE);
    return denied ? refuse(403, 'ACCESS_DENIED', denied) : null;
  }
  const word = `${t.reach === 'own' ? 'memory' : 'organism'}:${act}`;
  if (!c.has(word)) return refuse(403, 'SCOPE_DENIED', `This needs the permission ${word}.`);
  if (t.reach === 'own') {
    return c.owner === t.owner ? null : refuse(403, 'ACCESS_DENIED', 'You can only get the approvals export of your own account.');
  }
  const gate = await organismForManager(deps.storage, t.organism, { owner: c.owner });
  if (gate.ok) return null;
  // aimeat_trail_list answers an organism by this rule and not by the MCP organism gate, so a private organism
  // the caller has no relation to is a missing one here.
  return gate.code === 'NOT_FOUND' || !(await knownOrganism(deps.storage, t.organism, { principal: c.principal, owner: c.owner }))
    ? refuse(404, 'NOT_FOUND', 'Organism not found')
    : refuse(403, 'ACCESS_DENIED', 'Only an owner or an admin of the organism gets its approvals export.');
}

/** undefined: not given. null: given and no time. */
const isoOf = (v: unknown): string | undefined | null => {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string' || Number.isNaN(Date.parse(v))) return null;
  return new Date(v).toISOString();
};

/** The account's job of this target, or null: the organism slot holds one organism's export at a time. */
async function jobOf(deps: ApprovalsExportDeps, c: CallerContext, t: ApprovalsTarget): Promise<ExportJob | null> {
  const job = await readExportJob(deps.storage, c.ownerGhii, SLOT[t.reach]);
  if (!job?.approvals) return null;
  if (t.reach === 'organism' && job.approvals.organism !== t.organism) return null;
  return job;
}

/** The job as every surface shows it; the links only to a caller that may hold them. */
async function jobView(deps: ApprovalsExportDeps, job: ExportJob, links: boolean): Promise<Record<string, unknown>> {
  const { config } = deps;
  const ask = job.approvals!;
  const res = job.state === 'ready' ? job.approvals_result : undefined;
  // The place in the order the runner takes the queue: round-robin by account (export-files/job-store.ts).
  const place = job.state === 'queued' ? placeInTurn(await readQueue(deps.storage, config.nodeId), job.id) : undefined;
  const files = job.state === 'ready' ? await Promise.all((job.volumes ?? []).map(async v => ({
    n: v.n, file: v.file, bytes: v.bytes, sha256: v.sha256,
    ...(links ? { url: `${config.baseUrl}/v1/exports/download/${await generateDownloadToken({
      sub: job.ghii, key: `export:${job.id}:${v.n}`, mimeType: 'application/zip', size: v.bytes, version: v.sha256, filename: v.file,
    }, LINK_SECONDS)}` } : {}),
  }))) : undefined;
  return {
    id: job.id, state: job.state, reach: ask.reach,
    ...(ask.organism ? { organism_id: ask.organism } : {}),
    ...(ask.from ? { from: ask.from } : {}), ...(ask.to ? { to: ask.to } : {}),
    max_rows: ask.maxRows, requested_at: job.requested_at,
    ...(place ? { place_in_queue: place } : {}),
    ...(job.started_at ? { started_at: job.started_at } : {}),
    ...(job.finished_at ? { finished_at: job.finished_at } : {}),
    ...(job.expires_at && job.state === 'ready' ? { expires_at: job.expires_at } : {}),
    ...(res ? {
      rows: res.rows, by_source: res.by_source,
      ...(res.oldest ? { oldest: res.oldest, newest: res.newest } : {}),
      checksum: {
        sha256: res.checksums_sha256, attestation: res.attestation,
        verify_url: `${config.baseUrl}/v1/attestations/${res.attestation}`, contents: res.files,
      },
      ...(res.cut ? {
        limit_reached: `The export holds the newest ${res.rows} rows${res.oldest ? `, back to ${res.oldest}` : ''}. Older rows were left out, because one export holds at most ${ask.maxRows} rows. Ask for the next export with to = ${res.next_to}.`,
        next: { to: res.next_to, ...(ask.from ? { from: ask.from } : {}) },
      } : {}),
      ...(res.read_stopped?.length ? {
        read_stopped: res.read_stopped,
        read_stopped_note: 'The sources named here were read back to the time given and no further. Ask for an export with that time as `to` to read past it.',
      } : {}),
      ...(res.workflow_answers_from ? {
        workflow_answers_from: res.workflow_answers_from,
        workflow_answers_note: 'The workflow answers are complete from the time in workflow_answers_from. Older ones may be missing: a workflow keeps its newest runs, and an answer goes with its run. To keep them longer, set log_retention_days on the workflow (up to 3650 days).',
      } : {}),
    } : {}),
    ...(files ? {
      files,
      ...(links ? { links_valid_seconds: LINK_SECONDS } : { links: 'The download link goes to a person only: the account holder, signed in. Tell them the export is ready.' }),
    } : {}),
    ...(job.error ? { error: job.error } : {}),
  };
}

/** The organisms the operator's page offers to narrow a whole-node export to: at most this many, by name. */
const ORGANISMS_OFFERED = 200;

/**
 * GET …/approvals-export: what a page needs in one read. The current export of the target (or
 * null), the earlier exports of the slot with their signed checksums, and the limits in force.
 * For an organism also how its decision log is kept; for the whole node also the organisms an
 * export can be narrowed to.
 */
export async function approvalsExportOverview(deps: ApprovalsExportDeps, c: CallerContext, t: ApprovalsTarget): Promise<Outcome> {
  const { storage, config } = deps;
  const denied = await refusalFor(deps, c, t, 'read');
  if (denied) return denied;
  const stored = await readExportJob(storage, c.ownerGhii, SLOT[t.reach]);
  const job = await jobOf(deps, c, t);
  const earlier = (stored?.earlier ?? [])
    .filter(p => t.reach !== 'organism' || p.organism === t.organism)
    .map(p => ({ ...p, verify_url: `${config.baseUrl}/v1/attestations/${p.attestation}` }));
  const data: Record<string, unknown> = {
    current: job ? await jobView(deps, job, c.isPerson) : null,
    earlier,
    limits: { max_rows: config.approvalsExportMaxRows, keep_days: config.exportKeepDays, link_seconds: LINK_SECONDS },
  };
  if (t.reach === 'organism') {
    const live = await storage.listMemoryKeysByPrefix(`organism.${t.organism}.meta.decisions.`);
    const archived = await storage.listMemoryKeysByPrefix(archivePrefix(t.organism));
    data.decision_log = {
      cap: config.organismDecisionLogCap, archive_months: config.organismDecisionArchiveMonths,
      rows: live.length, archive_records: archived.length,
    };
  }
  if (t.reach === 'node') {
    const list = await storage.listOrganisms({ page: 1, perPage: ORGANISMS_OFFERED });
    data.organisms = list.map(o => ({ id: o.id, name: o.name })).sort((a, b) => a.name.localeCompare(b.name));
    data.organisms_more = list.length === ORGANISMS_OFFERED;
  }
  return { ok: true, data };
}

/** POST …/approvals-export { from?, to?, max_rows?, lang?, organism_id? }: queue an export of the target. */
export async function startApprovalsExport(deps: ApprovalsExportDeps, c: CallerContext, t: ApprovalsTarget, body: unknown): Promise<Outcome> {
  const { storage, config } = deps;
  // Refuse before anything is read or written: the reach's own rule.
  const denied = await refusalFor(deps, c, t, 'write');
  if (denied) return denied;
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const from = isoOf(b.from);
  const to = isoOf(b.to);
  if (from === null || to === null) return refuse(400, 'INVALID_INPUT', 'from and to are ISO times, like 2026-11-01T00:00:00Z.');
  if (from && to && from >= to) return refuse(400, 'INVALID_INPUT', 'from is earlier than to.');
  const limit = config.approvalsExportMaxRows;
  const asked = b.max_rows;
  if (asked !== undefined && (typeof asked !== 'number' || !Number.isInteger(asked) || asked < 1 || asked > limit)) {
    return refuse(400, 'INVALID_INPUT', `max_rows is a whole number from 1 to ${limit}, the most rows one export holds on this node.`);
  }
  // The operator may narrow the whole node's export to one organism; no other reach takes one here.
  let narrowed: string | undefined;
  if (b.organism_id !== undefined && b.organism_id !== null && b.organism_id !== '') {
    if (t.reach !== 'node') return refuse(400, 'INVALID_INPUT', 'organism_id narrows the whole server\'s export only. An organism\'s own export has its own address.');
    if (typeof b.organism_id !== 'string' || !await storage.getOrganism(b.organism_id)) return refuse(404, 'NOT_FOUND', 'Organism not found');
    narrowed = b.organism_id;
  }

  const ghii = c.ownerGhii;
  const slot = SLOT[t.reach];
  const prior = await readExportJob(storage, ghii, slot);
  const running = (): Refusal => refuse(409, 'EXPORT_RUNNING', 'An approvals export of this reach is already waiting or being written for this account. Wait for it, or cancel it first.');
  if (prior && (prior.state === 'queued' || prior.state === 'running')) return running();
  if (await freeDiskBytes(config) < DISK_RESERVE) {
    return refuse(507, 'EXPORT_TOO_LARGE', 'The node\'s disk is almost full, so no export is written now. Ask the operator.');
  }

  const ask: ApprovalsExportAsk = {
    reach: t.reach, ...(t.reach === 'organism' ? { organism: t.organism } : narrowed ? { organism: narrowed } : {}),
    ...(from ? { from } : {}), ...(to ? { to } : {}),
    maxRows: typeof asked === 'number' ? asked : limit, lang: toLocale(b.lang),
  };
  const id = `${JOB_ID_PREFIX[slot]}${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
  const job: ExportJob = {
    id, kind: 'approvals', approvals: ask, owner: c.owner, ghii, parts: [], state: 'queued', requested_by: c.principal,
    requested_at: new Date().toISOString(), estimate: {}, estimate_bytes: 0, folder: `${accountFolderName(c.owner)}/${id}`, attempts: 0,
  };
  if (!await claimExportJob(storage, job)) return running();
  // A finished export is replaced: its file goes now, not with the sweep.
  if (prior?.state === 'ready') await removeExportFolder(config, prior.folder, await exportRoots(storage, config));
  await enqueue(storage, config.nodeId, { ghii, id, at: job.requested_at });
  if (t.reach === 'node') siemEmit('operator', { operator: ghii, actor: c.principal, act: 'approvals.export', ...(from ? { from } : {}), ...(to ? { to } : {}), ...(narrowed ? { organism: narrowed } : {}) });
  emitChange(EXPORT_DOMAIN, ghii);
  kickExports(deps);
  return {
    ok: true, status: 202,
    data: { export: await jobView(deps, job, false), next: `Read the state with GET ${pathOf(t)}/current; the account holder is told when it is ready.` },
  };
}

/** GET …/approvals-export/current: the export of the target, with the download link for a person. */
export async function approvalsExportStatus(deps: ApprovalsExportDeps, c: CallerContext, t: ApprovalsTarget): Promise<Outcome> {
  const denied = await refusalFor(deps, c, t, 'read');
  if (denied) return denied;
  const job = await jobOf(deps, c, t);
  if (!job) return refuse(404, 'NO_EXPORT', `This account has no approvals export of this reach. Start one with POST ${pathOf(t)}.`);
  return { ok: true, data: { export: await jobView(deps, job, c.isPerson) } };
}

/** DELETE …/approvals-export/current: stop a waiting or running export, or remove a finished one's file. */
export async function cancelApprovalsExport(deps: ApprovalsExportDeps, c: CallerContext, t: ApprovalsTarget): Promise<Outcome> {
  const { storage, config } = deps;
  const denied = await refusalFor(deps, c, t, 'write');
  if (denied) return denied;
  const ghii = c.ownerGhii;
  const none = (): Refusal => refuse(404, 'NO_EXPORT', 'This account has no approvals export of this reach waiting, running or ready.');
  const job = await jobOf(deps, c, t);
  if (!job || !['queued', 'running', 'ready'].includes(job.state)) return none();
  const was = job.state;
  const done = await changeExportJob(storage, ghii, job.id, j => (['queued', 'running', 'ready'].includes(j.state)
    ? { ...j, state: 'cancelled', finished_at: new Date().toISOString(), progress: undefined, volumes: [], approvals_result: undefined } : UNCHANGED));
  if (!done) return none();
  await dequeue(storage, config.nodeId, job.id);
  cancelRunning(config, job.id);
  if (was !== 'running') await removeExportFolder(config, job.folder, await exportRoots(storage, config));
  emitChange(EXPORT_DOMAIN, ghii);
  return { ok: true, data: { export: { id: job.id, state: 'cancelled', was } } };
}
