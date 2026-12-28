/**
 * @file src/services/app/rollback-ops.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Put an earlier version of an app back in one call: POST
 *   /v1/apps/:owner/:filename/rollback and aimeat_app_manage { action: "rollback" } both call
 *   rollbackAppFor(). The old version's bytes are published again as a new version, so the history
 *   only grows and a rollback can itself be rolled back.
 *
 *   WHY. A release that broke an app was undone in two calls (seed a draft from the old version,
 *   publish the draft), and the second call passed today's owed-documents gate, so an app whose
 *   design spec went missing could not be rolled back until somebody wrote one. The paper this was
 *   asked from (Google, "The New SDLC With Vibe Coding", May 2026) expects a release that goes wrong
 *   to be rolled back by the pipeline; DORA counts how often that happens as the change-failure rate.
 *
 *   WHAT STILL HOLDS. The publish right (a builder of another account needs the publish rung), the
 *   package lock, and the byte checks: a version that would not publish today because of what is in
 *   its bytes (a key in the page, a script that does not parse) is refused, because publishing it
 *   again is a publish. What does NOT hold is the owed-documents gate (services/app/internal/owed-gate.ts):
 *   those documents sit beside the app and do not change with its bytes, so the answer lists what the
 *   app owes and the rollback goes through. The catalogue name and description stay as they are; the
 *   display version is the restored version's own.
 *
 *   THE RECORD. Each rollback writes `version.rollback` to the app's audit log with the version it
 *   replaced, the version it put back, the new version number and the reason, which the caller must
 *   give. The audit answer counts them over 90 days beside the changes they undid (changeRecord in
 *   services/app-audit/audit.ts).
 *
 *   WHO THE NEW VERSION NAMES. The caller that rolls back, as on any publish: a rollback through a
 *   role-'app' token names that app (`manifest.publishedByApp`, services/app/published-by-app.ts),
 *   so the owner is told when the app is another author's and the words the restored bytes add are
 *   asked at the owner's next sign-in (services/app/own-app-consent.ts). The stamp is never copied from
 *   the restored version: the owner's own rollback, also one back to a version an app once
 *   published, is the owner's, exactly as the owner publishing those bytes again would be. The audit
 *   row names the app too (`detail.app`).
 * @structure rollbackAppFor(storage, config, caller, ref, body, publishingApp?)
 * @usage const out = await rollbackAppFor(storage, config, req.auth!, { owner, filename }, req.body, publishingAppOf(req.auth));
 * @version-history
 *   2026-12-28 — The refusal of a rollback says which gap the version's data model has (modelGap's own answer).
 *   2026-12-16 — The filename rule is app-ref.ts APP_FILENAME_RE, not a copy (security review portion 23, remark 2).
 *   2026-12-07 — The not-found answer names the app as sent (appNotFoundMessage); `/v1/apps/me/<name>`
 *     reaches here resolved (middleware/app-ref-path.ts; wish-app-name-without-html-close-it-for-good-every-input-a-covera).
 *   v1.1.0 — 2026-11-28 — `publishingApp`: a rollback through an app's grant stamps that app on the
 *     new version and in the audit detail, as a publish through it does (secaudit2026nov26).
 *   v1.0.1 — 2026-11-26 — `owes` names the open acceptance criteria too (acceptance-criteria.ts).
 *   v1.0.0 — 2026-11-26 — Initial (wish-app-rollback-in-one-call-and-a-count-of-failed-changes-per-a).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { localAccountName, resolveIdentity } from '../../utils/gaii.js';
import { emitChange } from '../event-bus.js';
import { recordAppAudit } from '../app-audit/audit.js';
import { resolveAppTarget } from '../app-rights/dev-grant.js';
import { modelGap } from './internal/data-model-owed.js';
import { owedMissing } from './internal/owed-gate.js';
import { readAppDesignSpec } from './design-spec.js';
import { publishApp } from './publish.js';
import { done, refuse, type AppOpCaller, type AppOpOutcome } from '../app-record/op-outcome.js';
import { APP_FILENAME_RE as FILENAME_RE, appNotFoundMessage } from '../app-record/app-ref.js';

/** The longest reason a rollback records. */
const REASON_MAX = 400;

interface RollbackRef { owner: string; filename: string }

/**
 * POST .../rollback { version, note }: publish version `version` again as the newest version.
 * `publishingApp` is the app (`<author>/<filename>`) whose grant the caller's token is, read by the
 * route or MCP tool from the verified token (publishingAppOf, publishingAppOfVerifiedToken).
 */
export async function rollbackAppFor(
  storage: Storage, config: AimeatConfig, caller: AppOpCaller, ref: RollbackRef, body: unknown,
  publishingApp?: string,
): Promise<AppOpOutcome> {
  if (!FILENAME_RE.test(ref.filename)) return refuse(400, 'INVALID_INPUT', 'Invalid filename.');
  const b = (body && typeof body === 'object' ? body : {}) as { version?: unknown; note?: unknown };
  const version = typeof b.version === 'number' ? b.version : Number.NaN;
  const reason = typeof b.note === 'string' ? b.note.trim() : '';
  if (!Number.isInteger(version) || version < 1) {
    return refuse(400, 'INVALID_INPUT', 'version is the published version number to put back (a whole number, from the versions list).');
  }
  if (!reason) return refuse(400, 'INVALID_INPUT', 'note says why the version is rolled back, in one line: it goes into the app\'s audit log.');
  if (reason.length > REASON_MAX) return refuse(400, 'INVALID_INPUT', `note is at most ${REASON_MAX} characters.`);

  const t = await resolveAppTarget(storage, config, {
    callerOwner: localAccountName(caller.owner),
    requestedOwner: ref.owner === 'me' ? '' : ref.owner,
    filename: ref.filename,
    act: 'publish',
  });
  if (!t.ok) return refuse(t.status, t.code, t.message);

  const latest = await storage.getLatestVersionNumber(t.ownerGhii, ref.filename);
  if (!latest) return refuse(404, 'NOT_FOUND', appNotFoundMessage(ref.filename));
  if (version >= latest) {
    return refuse(400, 'INVALID_INPUT', `version ${version} is not earlier than the live version ${latest}: name an earlier one from the versions list.`);
  }
  const old = await storage.getApp(t.ownerGhii, ref.filename, version);
  if (!old) return refuse(404, 'VERSION_NOT_FOUND', `Version ${version} of ${ref.filename} is not kept any more; the versions list names the ones that are.`);
  const live = await storage.getApp(t.ownerGhii, ref.filename);
  if (live && Buffer.isBuffer(live.data) && live.data.equals(old.data)) {
    return refuse(409, 'ALREADY_LIVE', `The live version ${latest} already has the bytes of version ${version}; nothing was published.`);
  }

  const principal = resolveIdentity(caller, config.nodeId);
  const out = await publishApp(storage, config, {
    ownerName: t.ownerName,
    ownerGhii: t.ownerGhii,
    callerGaii: principal,
    ...(publishingApp ? { publishingApp } : {}),
    filename: ref.filename,
    data: old.data,
    mimeType: old.mimeType,
    requested: { version: old.manifest.version || undefined },
    accessCode: { mode: 'carry' },
    source: 'rollback',
    publishGate: null,
    roadmap: `Rolled back to version ${version}: ${reason}`,
  });
  if ('refusal' in out) return refuse(out.refusal.status, out.refusal.code, out.refusal.message, out.refusal.details);

  await recordAppAudit(storage, {
    ownerGhii: t.ownerGhii, filename: ref.filename, by: principal, action: 'version.rollback',
    detail: { from: latest, to: version, new_version: out.versionNumber, reason, ...(publishingApp ? { app: publishingApp } : {}) },
  });
  emitChange('apps');

  // What the app owes beside its bytes: named, never refused (see the file header).
  const html = /html/i.test(old.mimeType) ? old.data.toString('utf8') : '';
  const spec = html ? await readAppDesignSpec(storage, `${t.ownerName}/${ref.filename}`) : null;
  const lacksDataModel = !!live?.manifest.dataModelOwed && !!html && (await modelGap(storage, html) ?? false);
  const owes = html
    ? await owedMissing(storage, config, {
      ownerName: t.ownerName, ownerGhii: t.ownerGhii, filename: ref.filename, html,
      // The map this publish made from a data model is stored by now, so it is read and not presumed.
      hasDataModel: false, lacksDataModel, hasDesignSpec: !!spec, roadmapLine: 'rollback',
    })
    : [];

  return done({
    filename: ref.filename,
    rolled_back_to: version,
    replaced_version: latest,
    version_number: out.versionNumber,
    version: out.manifest.version,
    reason,
    url: out.downloadUrl,
    owes: owes.map(o => ({ item: o.item, how: o.how })),
    app_hints: out.artifactWarnings,
    meaning: `Version ${version} is live again as version ${out.versionNumber}; version ${latest} stays in the history and can be put back the same way.`
      + (owes.length ? ` The app still owes ${owes.map(o => o.item.replace('_', ' ')).join(', ')}: the next ordinary publish is refused until it has them.` : ''),
  }, 201);
}
