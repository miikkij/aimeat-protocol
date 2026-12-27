/**
 * @file src/services/app/design-spec-ops.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The app's design spec as operations: read it, write it, remove it. Each one holds
 *   the who-may test (inside the build: the owner, the owner's agents, any development-right rung,
 *   the same test the draft endpoints make; removal is the owner's alone), the refusals, the
 *   manifest stamp, the audit row and the change event its REST route held (GET, PUT and DELETE
 *   /v1/apps/:owner/:filename/design-spec in routes/apps/design-spec.ts), and answers an
 *   AppOpOutcome. The route and the aimeat_app_manage MCP tool (spec, spec_set, spec_clear) both
 *   call these.
 *
 *   The document store itself is services/app/design-spec.ts.
 * @structure readDesignSpecFor · writeDesignSpecFor · readDesignSpecHistoryFor · writeCriteriaFor · clearDesignSpecFor
 * @usage const out = await writeDesignSpecFor(storage, config, caller, { owner, filename }, req.body);
 * @version-history
 *   2026-12-20 — writeDesignSpecFor refuses with 409 REVISION_REQUIRED a text that would replace a
 *     spec without expected_revision, answers `removed_lines` (what the replaced revision held that the
 *     text does not), and readDesignSpecHistoryFor reads the kept earlier revisions
 *     (wish-spec-set-kirjoitus-olemassa-olevan-specin-p-lle-vaatii-expec).
 *   2026-12-17 — writeCriteriaFor refuses a builder of another account a list that removes a line in
 *     any status, an evidenced or waived one too, with the 403 FORBIDDEN of the other owner-only acts
 *     here; the owner and the owner's agents remove lines as before (decision e of security review
 *     portion 23).
 *   2026-12-16 — writeCriteriaFor refuses a builder of another account a list that drops an open line
 *     or changes its words, as it refuses the waiver (security review portion 23, F-8e54090036). The
 *     target asks dev-grant.ts buildTargetFor (remark 2).
 *   2026-12-07 — The not-found answer names the app as sent (appNotFoundMessage); `/v1/apps/me/<name>`
 *     reaches here resolved (middleware/app-ref-path.ts; wish-app-name-without-html-close-it-for-good-every-input-a-covera).
 *   v1.6.1 — 2026-12-03 — `confirm: true` beside an empty markdown ("") confirms too; it was refused
 *     as a document with no text.
 *   v1.6.0 — 2026-11-28 — The spec read and the criteria write answer `acceptance_state`: accepted or not
 *     at the live version. An open line no longer refuses an update.
 *   v1.5.0 — 2026-11-28 — writeScenariosFor is gone with the node's playtest (Jouni, 2026-11-28).
 *   v1.4.0 — 2026-11-28 — writeCriteriaFor takes `still_hold` in place of the list: the ids of
 *     evidenced criteria the caller checked again, stamped at the app's version now.
 *   v1.3.1 — 2026-11-27 — The scenarios answer names the pictures a run gives.
 *   v1.3.0 — 2026-11-27 — writeDesignSpecFor takes `confirm: true` in place of the text: the spec
 *     there is marked current for the app's version without the document being sent back.
 *   v1.2.0 — 2026-11-26 — writeScenariosFor: the playtest scenarios inside the spec (scenarios.ts).
 *   v1.1.0 — 2026-11-26 — writeCriteriaFor: the acceptance criteria inside the spec (acceptance-criteria.ts);
 *     a builder of another account may not newly waive a line.
 *   v1.0.0 — 2026-10-05 — Moved out of the handlers of routes/apps/design-spec.ts by extraction;
 *     aimeat_app_manage calls the service in place of the route over loopback HTTP (secaudit 2026-10, M6).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, AppRecord } from '../../storage/interface.js';
import { resolveIdentity } from '../../utils/gaii.js';
import { accountOf } from '../app-members/members.js';
import { emitChange } from '../event-bus.js';
import { recordAppAudit } from '../app-audit/audit.js';
import { buildTargetFor } from '../app-rights/dev-grant.js';
import {
  APP_DESIGN_SPEC_TEMPLATE, SPEC_HISTORY_KEEP, checkDesignSpecMarkdown, deleteAppDesignSpec, designSpecMeaning, designSpecStamp,
  isDesignSpecStale, readAppDesignSpec, readAppDesignSpecHistory, removedSpecLines, writeAppSpecParts, writeAppDesignSpec,
} from './design-spec.js';
import { acceptanceOf, checkCriteria, confirmCriteria, criteriaCounts, openCriteriaIds } from './acceptance-criteria.js';
import { done, refuse, type AppOpCaller, type AppOpOutcome, type AppOpRefusal } from '../app-record/op-outcome.js';
import { appNotFoundMessage } from '../app-record/app-ref.js';


/** The app an operation addresses: the `:owner` (`me` or empty for the caller's own) and `:filename`. */
interface SpecRef { owner: string; filename: string }

/**
 * The app this call names, in the bucket the caller may build in, or the refusal: a filename that
 * is not one, a right the caller does not hold (403, or 404 for an owner that does not exist), or an
 * app that is not there.
 */
async function specTarget(
  storage: Storage, config: AimeatConfig, caller: AppOpCaller, ref: SpecRef,
): Promise<{ ok: true; app: AppRecord; appId: string; delegated: boolean } | AppOpRefusal> {
  const t = await buildTargetFor(storage, config, caller, ref);
  if (!t.ok) return refuse(t.status, t.code, t.message);
  const app = await storage.getAppByOwnerName(t.ownerName, ref.filename);
  if (!app) return refuse(404, 'NOT_FOUND', appNotFoundMessage(ref.filename));
  return { ok: true, app, appId: `${app.ownerName}/${app.filename}`, delegated: !!t.delegated };
}

/** GET .../design-spec: the document, and whether the app has moved past it. */
export async function readDesignSpecFor(storage: Storage, config: AimeatConfig, caller: AppOpCaller, ref: SpecRef): Promise<AppOpOutcome> {
  const found = await specTarget(storage, config, caller, ref);
  if (!found.ok) return found;
  const spec = await readAppDesignSpec(storage, found.appId);
  return done({
    app: found.appId,
    app_version: found.app.versionNumber,
    design_spec: spec,
    stale: isDesignSpecStale(spec, found.app.versionNumber),
    // Accepted or not at the live version (acceptance-criteria.ts): said here, never a refusal.
    acceptance_state: acceptanceOf(spec?.criteria, found.app.versionNumber),
    ...(spec ? {} : { template: APP_DESIGN_SPEC_TEMPLATE }),
    meaning: designSpecMeaning(spec, found.app.versionNumber),
  });
}

/**
 * PUT .../design-spec: write the whole document. A write that names `expected_revision` is
 * refused with 409 and the document that is there when another write came first.
 */
export async function writeDesignSpecFor(
  storage: Storage, config: AimeatConfig, caller: AppOpCaller, ref: SpecRef, rawBody: unknown,
): Promise<AppOpOutcome> {
  const found = await specTarget(storage, config, caller, ref);
  if (!found.ok) return found;
  const body = (rawBody ?? {}) as Record<string, unknown>;
  // `confirm: true` in place of the text: the document that is there still describes the app. The
  // write below then gets the stored text, which marks the spec current without a new revision.
  // Confirming used to mean sending the whole document back, a few thousand tokens to say "yes".
  let text = body.markdown;
  if (body.confirm === true && (text === undefined || text === null || text === '')) {
    const stored = await readAppDesignSpec(storage, found.appId);
    if (!stored) return refuse(400, 'INVALID_INPUT', 'There is no design spec to confirm: write it with markdown first.');
    text = stored.markdown;
  }
  const checked = checkDesignSpecMarkdown(text);
  if (!checked.ok) return refuse(400, 'INVALID_INPUT', checked.message);
  const expected = body.expected_revision;
  if (expected !== undefined && expected !== null && (!Number.isInteger(expected) || (expected as number) < 0)) {
    return refuse(400, 'INVALID_INPUT', 'expected_revision is the revision you read, a whole number.');
  }
  // A write over a spec that is there names the revision it replaces. Without it, an old copy sent by
  // one builder removed what another builder had written since, and nobody saw it. The same text
  // again (a confirmation) and a first spec need no revision.
  if (typeof expected !== 'number') {
    const stored = await readAppDesignSpec(storage, found.appId);
    if (stored && stored.markdown !== checked.markdown) {
      return refuse(409, 'REVISION_REQUIRED',
        `This app already has a design spec, at revision ${stored.revision} (written by ${stored.updatedBy} on ${stored.updatedAt.slice(0, 10)}). ` +
        `A write without expected_revision would replace it unseen. Read it (it is in design_spec here), keep every line that is still true, ` +
        `and write with expected_revision ${stored.revision}.`,
        { design_spec: stored });
    }
  }
  const principal = resolveIdentity(caller, config.nodeId);
  const out = await writeAppDesignSpec(storage, {
    appId: found.appId, markdown: checked.markdown, by: accountOf(principal), principal,
    appVersion: found.app.versionNumber,
    ...(typeof expected === 'number' ? { expectedRevision: expected } : {}),
  });
  if ('conflict' in out) {
    return refuse(409, 'REVISION_MISMATCH',
      `The design spec is at revision ${out.conflict.revision}, not ${expected}. Read it again and write from that.`,
      { design_spec: out.conflict });
  }
  // The manifest's stamp follows every write, so a listing says when the spec was last written
  // without waiting for the next publish to copy it.
  await storage.updateAppMeta(found.app.ownerGaii, found.app.filename, { designSpec: designSpecStamp(out.spec) });
  // The lines of the replaced revision this text no longer holds, so the writer sees what it removed.
  const removed = out.unchanged ? { count: 0, lines: [] } : removedSpecLines(out.replacedMarkdown, out.spec.markdown);
  await recordAppAudit(storage, {
    ownerGhii: found.app.ownerGaii, filename: found.app.filename, by: principal, action: 'design_spec.set',
    detail: { revision: out.spec.revision, version: out.spec.version, bytes: Buffer.byteLength(out.spec.markdown, 'utf8'), unchanged: out.unchanged, removed_lines: removed.count },
  });
  emitChange('apps');
  return done({
    app: found.appId,
    app_version: found.app.versionNumber,
    design_spec: out.spec,
    stale: false,
    replaced_revision: out.replacedRevision,
    unchanged: out.unchanged,
    ...(removed.count ? { removed_lines: removed } : {}),
    meaning: out.unchanged
      ? `The text is the one that was there; the spec is now marked current for version ${out.spec.version}.`
      : removed.count
      ? `${designSpecMeaning(out.spec, found.app.versionNumber)} This write removed ${removed.count} line(s) that revision ${out.replacedRevision} held (removed_lines). ` +
        `If another builder wrote them, put them back: spec_history with revision ${out.replacedRevision} gives that text.`
      : designSpecMeaning(out.spec, found.app.versionNumber),
  }, out.replacedRevision === null ? 201 : 200);
}

/**
 * GET .../design-spec/history: the earlier revisions of the spec, newest first, without their text;
 * `?revision=N` gives that one with its text. Everybody inside the build reads it, as they read the spec.
 */
export async function readDesignSpecHistoryFor(
  storage: Storage, config: AimeatConfig, caller: AppOpCaller, ref: SpecRef, query: { revision?: unknown },
): Promise<AppOpOutcome> {
  const found = await specTarget(storage, config, caller, ref);
  if (!found.ok) return found;
  let revision: number | undefined;
  if (query.revision !== undefined && query.revision !== null && query.revision !== '') {
    revision = Number(query.revision);
    if (!Number.isInteger(revision) || revision < 1) return refuse(400, 'INVALID_INPUT', 'revision is a whole number from 1, as the history lists it.');
  }
  const history = await readAppDesignSpecHistory(storage, found.appId, revision === undefined ? {} : { revision });
  if (!history) return refuse(404, 'NO_DESIGN_SPEC', 'This app has no design spec, so it has no earlier revisions.');
  if (revision !== undefined && !history.revisions.length) {
    return refuse(404, 'NOT_FOUND', revision === history.current
      ? `Revision ${revision} is the spec that is there now: read it with spec.`
      : `Revision ${revision} is not kept. The kept ones: read the history without revision.`);
  }
  return done({
    app: found.appId,
    current_revision: history.current,
    kept: history.kept,
    keep_at_most: SPEC_HISTORY_KEEP,
    revisions: history.revisions,
    meaning: revision !== undefined
      ? `The text of revision ${revision}. To bring lines of it back, add them to the spec that is there now and write it with expected_revision ${history.current}.`
      : history.kept
      ? `${history.kept} earlier revision(s) are kept, newest first. Read one with its revision number to get its text.`
      : 'No earlier revision is kept: the spec has not been replaced since revisions began to be kept.',
  });
}

/**
 * PUT .../design-spec/criteria: write the whole list of acceptance criteria. Everybody inside the
 * build writes it; a line newly waived from another account is refused, because shipping without a
 * criterion is the owner's call. The spec must exist first: the criteria live inside it.
 */
export async function writeCriteriaFor(
  storage: Storage, config: AimeatConfig, caller: AppOpCaller, ref: SpecRef, rawBody: unknown,
): Promise<AppOpOutcome> {
  const found = await specTarget(storage, config, caller, ref);
  if (!found.ok) return found;
  const body = (rawBody ?? {}) as Record<string, unknown>;
  const expected = body.expected_revision;
  if (expected !== undefined && expected !== null && (!Number.isInteger(expected) || (expected as number) < 0)) {
    return refuse(400, 'INVALID_INPUT', 'expected_revision is the revision you read, a whole number; omit it to replace whatever is there.');
  }
  const live = await readAppDesignSpec(storage, found.appId);
  if (!live) {
    return refuse(409, 'NO_DESIGN_SPEC', 'The criteria live in the design spec, and this app has none yet: write it first with spec_set (PUT .../design-spec).');
  }
  const principal = resolveIdentity(caller, config.nodeId);
  const stamp = { by: principal, appVersion: found.app.versionNumber };
  // `still_hold` in place of the list: evidenced lines the caller checked again at this version.
  const confirming = body.still_hold !== undefined && body.still_hold !== null;
  if (confirming && body.criteria !== undefined && body.criteria !== null) {
    return refuse(400, 'INVALID_INPUT', 'Send criteria (the whole list) or still_hold (the ids of evidenced criteria that still hold at this version), not both.');
  }
  const confirmed = confirming ? confirmCriteria(body.still_hold, live.criteria ?? [], stamp) : null;
  if (confirmed && !confirmed.ok) return refuse(400, 'INVALID_INPUT', confirmed.message);
  const checked = confirmed?.ok
    ? { ok: true as const, criteria: confirmed.criteria, newlyWaived: [] as string[], removed: [] as string[], openTouched: [] as string[] }
    : checkCriteria(body.criteria, live.criteria ?? [], stamp);
  if (!checked.ok) return refuse(400, 'INVALID_INPUT', checked.message);
  if (found.delegated && checked.newlyWaived.length) {
    return refuse(403, 'FORBIDDEN', `Only the app owner waives a criterion (${checked.newlyWaived.join(', ')}): shipping without it is their call. Leave it open, or evidence it.`);
  }
  // Removing a line, in any status, is the owner's act (decision e of portion 23, 2026-12-17).
  if (found.delegated && checked.removed.length) {
    return refuse(403, 'FORBIDDEN', `Only the app owner removes a criterion (${checked.removed.join(', ')}): send the whole list with every line in it. You may evidence a line, and reword one that is evidenced; ask the owner to remove one.`);
  }
  // Changing the words of an open line ends what it asked, as a waiver does (F-8e54090036).
  if (found.delegated && checked.openTouched.length) {
    return refuse(403, 'FORBIDDEN', `Only the app owner changes the words of an open criterion (${checked.openTouched.join(', ')}): that is the same call as a waiver. Keep the line as it reads, and evidence it or leave it open; ask the owner to change it.`);
  }
  const out = await writeAppSpecParts(storage, {
    appId: found.appId, parts: { criteria: checked.criteria }, by: accountOf(principal), principal,
    ...(typeof expected === 'number' ? { expectedRevision: expected } : {}),
  });
  if (!out) return refuse(409, 'NO_DESIGN_SPEC', 'The design spec was removed while this write ran. Write it again first.');
  if ('conflict' in out) {
    return refuse(409, 'REVISION_MISMATCH',
      `The design spec is at revision ${out.conflict.revision}, not ${expected}. Read it again and write from that.`,
      { design_spec: out.conflict });
  }
  await storage.updateAppMeta(found.app.ownerGaii, found.app.filename, { designSpec: designSpecStamp(out.spec) });
  const counts = criteriaCounts(out.spec.criteria);
  await recordAppAudit(storage, {
    ownerGhii: found.app.ownerGaii, filename: found.app.filename, by: principal, action: 'design_spec.criteria',
    detail: {
      revision: out.spec.revision, open: counts.open, evidenced: counts.evidenced, waived: counts.waived, newly_waived: checked.newlyWaived.join(', ') || null,
      ...(confirmed?.ok ? { still_hold: confirmed.confirmed.join(', '), at_version: found.app.versionNumber } : {}),
    },
  });
  emitChange('apps');
  return done({
    app: found.appId,
    app_version: found.app.versionNumber,
    criteria: out.spec.criteria,
    counts,
    revision: out.spec.revision,
    ...(confirmed?.ok ? { confirmed: confirmed.confirmed } : {}),
    meaning: confirmed?.ok
      ? `${confirmed.confirmed.length} criteria are marked as checked again at version ${found.app.versionNumber} (${confirmed.confirmed.join(', ')}); their evidence is kept.`
      : counts.open
      ? `${counts.open} of ${counts.total} criteria are open (${openCriteriaIds(out.spec).join(', ')}). The app reads as not accepted until each is evidenced at the live version or the owner waives it; an open line holds no publish back.`
      : `All ${counts.total} criteria are evidenced or waived.`,
    acceptance_state: acceptanceOf(out.spec.criteria, found.app.versionNumber),
  });
}

/** DELETE .../design-spec: the owner takes the document away. A builder with a right is refused. */
export async function clearDesignSpecFor(storage: Storage, config: AimeatConfig, caller: AppOpCaller, ref: SpecRef): Promise<AppOpOutcome> {
  const found = await specTarget(storage, config, caller, ref);
  if (!found.ok) return found;
  if (found.delegated) {
    return refuse(403, 'FORBIDDEN', 'Only the app owner removes the design spec. Update it instead: write the document as it should read.');
  }
  const removed = await deleteAppDesignSpec(storage, found.appId);
  if (removed) {
    await storage.updateAppMeta(found.app.ownerGaii, found.app.filename, { designSpec: null });
    await recordAppAudit(storage, {
      ownerGhii: found.app.ownerGaii, filename: found.app.filename,
      by: resolveIdentity(caller, config.nodeId), action: 'design_spec.cleared',
    });
    emitChange('apps');
  }
  return done({ removed });
}
