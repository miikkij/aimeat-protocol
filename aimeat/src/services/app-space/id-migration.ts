/**
 * @file src/services/app-space/id-migration.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The boot step that gives every existing app its stable id, and revokes the grants
 *   people gave to apps that no longer exist.
 *
 *   THE IDS. A new app gets its id when its first version is stored (storage createApp, AppIdentity).
 *   An app published before that gets it here, once: one id per (ownerGaii, filename) the App table
 *   holds, stamped with the time of the app's first version, so ids sort by when the apps were made.
 *   Positive evidence only: an app that already has an id keeps it (ensureAppIdentity never replaces
 *   one), and nothing is guessed for a name the table does not hold. Measured on aimeat.io on
 *   2026-12-08: 420 apps, no owner spelling or case variant, no gap in a version line.
 *
 *   THE GRANTS (ruled by Jouni on 2026-12-08, app space spec §21.1). A live grant whose app
 *   `<owner>/<filename>` has neither a published version nor a draft is revoked, and each is logged
 *   with the app it named; the person never meets a grant to an app that is gone, and a later app of
 *   the same name does not inherit it. A grant whose app names no file at all (an empty filename) is
 *   not touched: those are named on the Security page for the operator, because nothing says what
 *   they were for. A grant whose target is not an app (`portfolio:<account>`, any target with a
 *   colon) is left alone: it never named an app row.
 *
 *   ONCE, AND AGAIN WHEN IT FAILED. The step claims its record under system@<node> first; a step that
 *   throws leaves no finished record, so the next start runs it again, and every write in it is
 *   idempotent.
 * @structure APP_ID_MIGRATION_KEY · assignAppIds(storage, nodeId) · orphanGrants(storage, nodeId) ·
 *   assignAppIdsOnce(storage, config)
 * @usage await assignAppIdsOnce(storage, config);   // server-bootstrap/once-only-keep-steps.ts
 * @version-history
 *   2026-12-26 — The step does not finish when its incident could not be written (security review portion 59).
 *   2026-12-22 — A revoked grant takes the app's push devices (app-access/grant-end.ts) (security review portion 32).
 *   v1.0.0 — 2026-12-08 — Initial (wish-sovelluksen-oma-tila-muisti-tiedostot-ja-rivit-ilman-laajenn).
 */
import type { AimeatConfig } from '../../config.js';
import type { AppGrantRecord, Storage } from '../../storage/interface.js';
import { endAppGrant } from '../app-access/grant-end.js';
import { logger } from '../../utils/logger.js';
import { newAppId } from '../../utils/app-id.js';
import { claimOnceOnlyStep } from '../once-only-step.js';
import { recordRequiredIncident } from '../security-incident.js';

/** The record under `system@<nodeId>` that says this node has run the step. */
export const APP_ID_MIGRATION_KEY = 'migrations.2026-12-08.app-identity';

/** The incident type of the grants that name no file. */
export const EMPTY_APP_GRANTS_INCIDENT_TYPE = 'app_grants_without_app';

const PAGE = 500;

type IdReads = Pick<Storage, 'listApps' | 'listAppVersionSizes' | 'ensureAppIdentity' | 'getAppIdentityByApp'>;

/** Give every app the App table holds its id, stamped with its first version. How many were new. */
export async function assignAppIds(storage: IdReads): Promise<{ apps: number; given: number }> {
  let apps = 0;
  let given = 0;
  for (let offset = 0; ; offset += PAGE) {
    // adminView: parked and operator-hidden apps are apps too.
    const page = await storage.listApps({ adminView: true, limit: PAGE, offset });
    for (const a of page.apps) {
      apps++;
      if (await storage.getAppIdentityByApp(a.ownerGaii, a.filename)) continue;
      const versions = await storage.listAppVersionSizes(a.ownerGaii, a.filename);
      const first = versions.reduce<number>((min, v) => {
        const t = Date.parse(v.createdAt);
        return Number.isFinite(t) && t < min ? t : min;
      }, Date.parse(a.createdAt) || Date.now());
      await storage.ensureAppIdentity({
        ownerGhii: a.ownerGaii, ownerName: a.ownerName, filename: a.filename,
        appId: newAppId(first), createdAt: new Date(first).toISOString(),
      });
      given++;
    }
    if (page.apps.length === 0 || offset + PAGE >= page.total) break;
  }
  return { apps, given };
}

/** `<owner>/<filename>` taken apart, or null for a target that is not an app (it holds a colon). */
function appOf(target: string): { owner: string; filename: string } | null {
  if (!target || target.includes(':')) return null;
  const slash = target.indexOf('/');
  if (slash <= 0) return { owner: target, filename: '' };
  return { owner: target.slice(0, slash), filename: target.slice(slash + 1) };
}

type GrantReads = Pick<Storage, 'listAppGrants' | 'getAppByOwnerName' | 'getAppDraft'>;

/** The live grants to apps that are gone, split into the ones to revoke and the ones naming no file. */
export async function orphanGrants(storage: GrantReads, nodeId: string): Promise<{ gone: AppGrantRecord[]; noFile: AppGrantRecord[] }> {
  const gone: AppGrantRecord[] = [];
  const noFile: AppGrantRecord[] = [];
  for (const g of await storage.listAppGrants()) {
    if (g.revoked) continue;
    const app = appOf(g.app);
    if (!app) continue;
    if (!app.filename) { noFile.push(g); continue; }
    if (await storage.getAppByOwnerName(app.owner, app.filename)) continue;
    if (await storage.getAppDraft(`${app.owner}@${nodeId}`, app.filename)) continue;
    gone.push(g);
  }
  return { gone, noFile };
}

/**
 * Run the step once on this node: the ids, then the grants. Throws when a write fails, and then
 * leaves no finished record, so the next start tries again.
 * @returns what it did, or null on a node that ran the step before
 */
export async function assignAppIdsOnce(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>,
): Promise<{ apps: number; given: number; revoked: string[]; noFile: number } | null> {
  const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, APP_ID_MIGRATION_KEY);
  if (!claim) return null;
  try {
    return await runStep(storage, config, claim);
  } catch (err) {
    await claim.release();
    throw err;
  }
}

async function runStep(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, claim: { finish(value: Record<string, unknown>): Promise<void> },
): Promise<{ apps: number; given: number; revoked: string[]; noFile: number }> {
  const ids = await assignAppIds(storage);
  const { gone, noFile } = await orphanGrants(storage, config.nodeId);
  const revoked: string[] = [];
  for (const g of gone) {
    await endAppGrant(storage, g);
    revoked.push(g.app);
    logger.info('Revoked a grant to an app that no longer exists', { grantId: g.grantId, app: g.app, owner: g.owner });
  }
  if (noFile.length) {
    await recordRequiredIncident(storage, config, {
      type: EMPTY_APP_GRANTS_INCIDENT_TYPE,
      code: 'APP_GRANT_NAMES_NO_APP',
      actorGhii: `system@${config.nodeId}`,
      actorName: 'node',
      source: 'boot',
      detail: `${noFile.length} live app grant(s) name no app file, so nothing says which app they were given to. `
        + 'They were left as they are. Revoke them from the account\'s Access page, or keep them if you know what they are for: '
        + noFile.map(g => `${g.grantId} (target "${g.app}", granted by ${g.owner})`).join('; '),
    });
  }
  await claim.finish({ state: 'done', at: new Date().toISOString(), apps: ids.apps, given: ids.given, revoked: revoked.length, noFile: noFile.length });
  logger.info('App ids given and orphan grants revoked', { apps: ids.apps, given: ids.given, revoked: revoked.length, noFile: noFile.length });
  return { ...ids, revoked, noFile: noFile.length };
}
