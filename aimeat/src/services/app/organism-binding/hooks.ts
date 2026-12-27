/**
 * @file src/services/app/organism-binding/hooks.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an organism's apps go through when the people or the organism change (spec §19,
 *   rules 1 and 6; decision `decision-app-space-phase-3b-either-side-asks-to-bind-oldest-organism-`):
 *   - THE RESPONSIBLE PERSON LEAVES or is removed (services/organism/lifecycle.ts leaveOrganism,
 *     member-remove.ts): each of their bound apps goes into custody 'organism' and the organism's owners
 *     and admins are told to name a new responsible person. The app stays where it is until then.
 *   - THE RESPONSIBLE PERSON ERASES THE ACCOUNT (services/app/transfer/erasure-apps.ts): the app is
 *     never deleted with the account and never left to the operator; it moves to the organism's oldest
 *     owner, in custody 'organism' (decision item 2). With no other owner, the first admin, then the
 *     first member, takes it, as the erasure hands the organism itself on; with nobody, it is a
 *     personal app again and the erasure's own choices apply.
 *   - THE ORGANISM IS DELETED OR ARCHIVED: every bound app is unbound and stays with its responsible
 *     person as a personal app, its grants revoked with notice; an app in custody 'organism' whose
 *     holder is not an owner of the organism passes to its oldest owner first.
 * @structure interimHolderOf · onResponsibleDeparted · handBoundAppOnErasure · releaseAppsOfOrganism
 * @usage await onResponsibleDeparted({ storage, config }, organism, 'bob');
 * @version-history
 *   2026-12-25 — A holder who stores an app of the name while the move runs is passed over for the next one
 *     (moveToInterimHolder; security review portion 60, F-f324b0eba6).
 *   v1.0.1 — 2026-12-23 — The owners and admins read both custody notices in their own language (notices.ts).
 *   2026-12-22 — The move of an erased person's app says so (`formerErased`).
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 3b).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, OrganismRecord } from '../../../storage/interface.js';
import type { AppIdentityRow } from '../../../storage/types/app-identity.js';
import { logger } from '../../../utils/logger.js';
import { recordAppAudit } from '../../app-audit/audit.js';
import { organismOwners } from '../../place/owners.js';
import { moveApp, moveOvertaken } from '../transfer/service.js';
import { BINDING_NOTICES, type ReleaseReason } from './internal/notices.js';
import { releaseApp, tellManagers } from './service.js';

type Deps = { storage: Storage; config: AimeatConfig };
const PAGE = 200;
/** An organism's app that changes holder keeps its domains and its opening: the organism chose them. */
const KEEP_IN_PLACE = { domains: 'move', opening: 'keep', formerOwner: 'none' } as const;

async function eachAppOf(storage: Storage, organismId: string, fn: (app: AppIdentityRow) => Promise<void>): Promise<void> {
  for (let after: string | undefined; ;) {
    const rows = await storage.listAppsOfOrganism(organismId, { limit: PAGE, ...(after ? { after } : {}) });
    for (const r of rows) await fn(r);
    if (rows.length < PAGE) return;
    after = rows[rows.length - 1]!.appId;
  }
}

/**
 * Who holds an organism's app while the organism names a new responsible person: the oldest owner
 * other than `departing` who has no app of that file name, then the admins, then the members, in the
 * organism's own order. Null when nobody can.
 */
export async function interimHolderOf(
  deps: Deps, organism: OrganismRecord, filename: string, departing: string,
): Promise<{ ownerGhii: string; ownerName: string } | null> {
  const gone = departing.toLowerCase();
  const candidates = [...organismOwners(organism), ...(organism.admins ?? []), ...(organism.members ?? [])]
    .filter((n, i, all) => n && n.toLowerCase() !== gone && all.indexOf(n) === i);
  for (const name of candidates) {
    const owner = await deps.storage.getOwner(name);
    if (!owner) continue;
    const ownerGhii = `${owner.name}@${deps.config.nodeId}`;
    if (await deps.storage.getAppIdentityByApp(ownerGhii, filename)) continue;
    return { ownerGhii, ownerName: owner.name };
  }
  return null;
}

/**
 * Move an organism's app to its interim holder. A holder who stored an app of that name after being
 * picked is passed over for the next one, which interimHolderOf finds because it reads the names again.
 * Null, with nothing moved, when nobody can hold it or the app is no longer where it was read.
 */
async function moveToInterimHolder(
  deps: Deps, organism: OrganismRecord, app: AppIdentityRow, departing: string, by: string, opts: { keepGrants: true; formerErased?: true },
): Promise<{ holder: { ownerGhii: string; ownerName: string }; failed: string[] } | null> {
  for (let tries = 0; tries < 5; tries++) {
    const holder = await interimHolderOf(deps, organism, app.filename, departing);
    if (!holder) return null;
    try {
      return { holder, failed: (await moveApp(deps, app, holder, KEEP_IN_PLACE, by, opts)).failed };
    } catch (err) {
      if (!moveOvertaken(err)) throw err;
    }
  }
  return null;
}

/** The responsible person left the organism or was removed from it: their bound apps go into custody 'organism'. */
export async function onResponsibleDeparted(deps: Deps, organism: OrganismRecord, departing: string): Promise<number> {
  const gone = departing.toLowerCase();
  const held: string[] = [];
  await eachAppOf(deps.storage, organism.id, async app => {
    if (app.ownerName.toLowerCase() !== gone || app.custody) return;
    await deps.storage.setAppCustody(app.appId, 'organism');
    await recordAppAudit(deps.storage, { ownerGhii: app.ownerGhii, filename: app.filename, by: `system@${deps.config.nodeId}`, action: 'app.custody', detail: { app_id: app.appId, organism: organism.id, departed: departing } });
    held.push(app.filename);
  });
  if (held.length) {
    await tellManagers(deps, organism, 'app_custody', held.length === 1 ? BINDING_NOTICES.left_one : BINDING_NOTICES.left_many,
      { who: departing, place: organism.name || organism.id, n: held.length, apps: held.join(', ') });
  }
  return held.length;
}

/**
 * The responsible person erases the account: the bound app moves to the interim holder in custody
 * 'organism'. False when the app is personal or nobody can hold it; the erasure's own choices apply then.
 */
export async function handBoundAppOnErasure(deps: Deps, app: AppIdentityRow, erasedName: string, by: string): Promise<boolean> {
  if (!app.organismId) return false;
  const organism = await deps.storage.getOrganism(app.organismId);
  if (!organism) return false;
  const moved = await moveToInterimHolder(deps, organism, app, erasedName, by, { keepGrants: true, formerErased: true });
  if (!moved) return false;
  await deps.storage.setAppCustody(app.appId, 'organism');
  if (moved.failed.length) logger.warn('organism app: a store did not move to the interim holder', { appId: app.appId, failed: moved.failed });
  await tellManagers(deps, organism, 'app_custody', BINDING_NOTICES.account_deleted,
    { app: app.filename, place: organism.name || organism.id, holder: moved.holder.ownerName });
  return true;
}

/** The organism is deleted or archived: every bound app is unbound and stays with a person. The count. */
export async function releaseAppsOfOrganism(deps: Deps, organism: OrganismRecord, by: string, why: ReleaseReason): Promise<number> {
  const ownerNames = organismOwners(organism).map(o => o.toLowerCase());
  const apps: AppIdentityRow[] = [];
  await eachAppOf(deps.storage, organism.id, async app => { apps.push(app); });
  for (const app of apps) {
    let current = app;
    if (app.custody === 'organism') {
      // A departed person's app passes to the organism's oldest owner first: it must not go back to
      // someone who left the company.
      if (!ownerNames.includes(app.ownerName.toLowerCase())) {
        const moved = await moveToInterimHolder(deps, { ...organism, admins: [], members: [] }, app, app.ownerName, by, { keepGrants: true });
        if (moved) current = (await deps.storage.getAppIdentity(app.appId)) ?? app;
      }
      await deps.storage.setAppCustody(app.appId, null);
    }
    await releaseApp(deps, current, organism, by, why);
  }
  return apps.length;
}
