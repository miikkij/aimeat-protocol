/**
 * @file src/services/app/transfer/internal/steps.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Everything an accepted move of an app to another owner changes besides its offer: one
 *   list of steps, one per store, as the whole-app delete keeps one (services/app/delete-sweep.ts).
 *   A store added later is one more line here, and test/e2e-app-transfer.ts names it in its own list.
 *   The plan is Development doc-mxf06bhe66q5 §3; the rulings are decisions
 *   `decision-app-space-phase-3-custody-on-an-operator-account-grants-revo` and
 *   `decision-app-space-phase-3-plan-approved-custody-account-14-day-offer` (2026-12-08).
 *
 *   WHAT MOVES. The versions, the draft, the stable id (the app's own space keys on it, so it moves by
 *   itself), the owner's records of the app (settings, tools, workspaces, agent face, layout,
 *   behaviour, build notes, data map, audit log and its archives, visitor counts, App Catalog
 *   checkpoints), its icon and screenshots, the platform's records of it (design spec, roadmap, plan,
 *   scope allowance, products, roster and build levels), its dependency rows, the people registered to it, its compliance
 *   documents (marked for the new owner to review), its label and origin, and the AI settings that name
 *   it (of the former owner's, the model list and the exceptions from the generation rules only).
 *
 *   WHAT STOPS. Every grant people gave the app is revoked and each person is told the new owner
 *   (ruling 2); push devices subscribed to it are removed; open roster invitations are cancelled; the
 *   former owner's market listing of its tools is delisted, and the paid contracts and grants made on
 *   its tools with the former owner end, each consumer told.
 *
 *   AN ORGANISM'S APP THAT STAYS IN THE ORGANISM (`keepGrants`) keeps the grants instead, and with them the
 *   other records that say what it may do for a person (services/app-rename/kept-permissions.ts).
 *
 *   WHAT STAYS WITH THE FORMER OWNER. Receipts and sales records (a buyer's access follows the app
 *   through its former names, services/app-rights/former-names.ts), the usage ledger, the former
 *   owner's other AI settings, agents and skills (a skill bound to the app is the former owner's
 *   published work), fork lineage and the site change log.
 *
 *   A RECORD IS WRITTEN AFRESH. A re-keyed platform record gets a new creation time: the design spec
 *   and the roadmap are read only when they are younger than their owner's account
 *   (services/app-record/record-keys.ts readAuthorAppRecord), so a record moved with its old time to an
 *   older account would be dropped on its first read.
 *
 *   STEP BY STEP. The first step moves the app itself, and its failure ends the move: nothing after it
 *   runs, and the caller's transaction undoes what began, so an app's settings never go to somebody who
 *   did not get the app. Every later step runs in its own savepoint and reports what it did; a failed one
 *   is logged, named in the answer, and the next one runs, as the delete sweep does.
 * @structure MoveCtx · AppGoneError · TRANSFER_STEPS · runTransferSteps(ctx)
 * @usage const r = await runTransferSteps({ storage, config, from, to, filename, stableId, choices, by });
 * @version-history
 *   2026-12-28 — Step 'reports and decisions': the reports about the app and its pictures, and what a moderator
 *     decided on them, follow it to its new name (security review portion 85, D-3).
 *   2026-12-27 — An app closed while it moves has a private data map and page layout under its new owner
 *     (security review U4, decision 8).
 *   2026-12-26 — The records that follow a moved app are renamed by services/app-rename/, moved out of this folder.
 *   2026-12-26 — A kept internet opening takes the app's new reference as its id (security review portion 72,
 *     F-8820449fa7).
 *   2026-12-26 — agentFaceKey comes from agent/face-key.ts, which ends an import cycle.
 *   2026-12-26 — Step 'held libraries': an app that waits for its owner's answer about a library's new
 *     holder still waits after the move, for its new owner's (security review portion 76).
 *   2026-12-26 — With `keepGrants`, the MCP grants, publish requests, channel bindings and notification
 *     choices that name the app follow it (app-rename/kept-permissions.ts; security review portion 76).
 *   2026-12-26 — A re-keyed record moves as it is when it goes: one written meanwhile is read again, and one
 *     removed meanwhile is not written under the new owner (security review portion 77).
 *   2026-12-25 — Step 'dependency map': what the app loads and calls is recorded under its new reference.
 *     The rows stayed under the former owner's, and the moved app had none until the next start.
 *   2026-12-26 — An app with neither a version nor a draft left, because it is being deleted, is gone: the move
 *     ends (security review portion 60).
 *   2026-12-25 — A failure of 'versions and identity' ends the move; it was named and the owner's records
 *     moved without the app (security review portion 60, F-f324b0eba6).
 *   2026-12-24 — The compliance documents that move are the app's own, not every one under its slug
 *     (compliance-record/docs.ts moveAppDocs; security review portion 52, F-2a071410e1).
 *   2026-12-23 — Step 'AI settings' reads the one list the delete reads too (services/app/internal/ai-settings-names.ts):
 *     another person's model list for the app and exception from the generation rules name its new
 *     address as well (security review portion 38, coherence C2).
 *   2026-12-23 — The notifications are written in the recipient's language (notices.ts).
 *   2026-12-22 — A buyer with a paid part left in a contract the move ends is told, and the former owner gets a
 *     record that it is owed (services/exchange/product-ended.ts; Jouni, 2026-12-22).
 *   2026-12-20 — The app's error record (services/app/error-reports.ts) moves with the app.
 *   2026-12-17 — The platform records are the list in services/app/internal/platform-records.ts, which the delete
 *     reads too, and a record still under the legacy segment moves with the app; it stayed under the
 *     former name, where the former owner's next app of that name took it over (security review
 *     portion 25, u007 open item, remark 8).
 *   2026-12-17 — The grants step reads the app's own live grants (listAppGrantsForApp), not every
 *     grant of the node (security review portion 24, F-09ff51d90a).
 *   v1.2.0 — 2026-12-12 — The app's feedback record moves with it (namespace app-feedback).
 *   v1.1.0 — 2026-12-08 — `keepGrants`: an organism's app given to another member keeps its grants
 *     (app space phase 3b).
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 3).
 */
import type { AimeatConfig } from '../../../../config.js';
import type { Storage, MemoryRecord } from '../../../../storage/interface.js';
import { logger } from '../../../../utils/logger.js';
import { inSavepoint } from '../../../record/tolerant-step.js';
import { appKeySegment, equalAppId } from '../../../app-record/record-keys.js';
import { APP_PLATFORM_RECORDS, legacyRowsOf } from '../../internal/platform-records.js';
import { appConfigKey } from '../../config.js';
import { appWorkspacesKey } from '../../workspaces.js';
import { appIconKey } from '../../seo.js';
import { agentFaceKey } from '../../../agent/face-key.js';
import { appToolsKey } from '../../../../models/app-tool-schemas.js';
import { behaviourAppKey } from '../../../../models/behaviour-schemas.js';
import { appErrorsKey } from '../../error-reports.js';
import { appDataMapKey } from '../../../data-map-record/data-map-types.js';
import { closeMapWithApp } from '../../../data-map/data-map-store.js';
import { closeLayoutWithApp } from '../../../app-ui/closed-record.js';
import { mosaicKey } from '../../../app-ui/keys.js';
import { streamKey, monthKeyPrefix } from '../../../../models/signal-schemas.js';
import { pageStreamId } from '../../../signals/page-views.js';
import { OWNER_NOTES_PREFIX } from '../../../design-book-record/reasons.js';
import { appDataMapId } from '../../../app-record/app-ref.js';
import { openingKey, openingOwner } from '../../../internet-opening/opening-types.js';
import { refreshOpenings } from '../../../internet-opening/opening-registry.js';
import { removeDomainsOfApp } from '../../../app-domains/remove-all.js';
import { appTarget } from '../../../classification/containers.js';
import { moveAppDocs } from '../../../compliance-record/docs.js';
import { renameAppInAiSettings } from '../../internal/ai-settings-names.js';
import { CAS_ATTEMPTS, updateMemoryRecord, UNCHANGED } from '../../../record-cas.js';
import { reconcileOwnerOfferings } from '../../../exchange/projection.js';
import { cancelAppInviteLinks } from '../../invite-link.js';
import { putDevGrant, APP_DEV_LEVELS } from '../../../app-rights/dev-grant.js';
import { sendTransferNotice } from './notices.js';
import { renameAppInItsHolds, renameAppInItsPermissions } from '../../../app-rename/kept-permissions.js';
import { forgetDependencies, refreshAppDependencies } from '../../../dependency-map.js';
import { moveAppLabels } from '../../../subdomain/held-app-labels.js';
import type { AppTransferChoices } from './offers.js';
import { listEntitlementsByProvider, listGrantsByProvider, revokeEntitlement, revokeGrant } from '../../../metered/entitlements.js';
import { ownerGhiiOf } from '../../../../utils/gaii.js';
import { tellPaidProductEnded } from '../../../exchange/product-ended.js';
import { trimOf } from '../../../../utils/trim-end.js';

const INVITE_NS = 'app-member-invite';
const INVITE_PREFIX = 'appmeminv.';
/** The App Catalog's checkpoint slug (public/views/appcat/workcopy.js slugFor), as delete-sweep.ts writes it. */
const catalogSlug = (owner: string, filename: string): string =>
  trimOf(`${owner}-${filename}`.replace(/[^a-zA-Z0-9]+/g, '-'), '-').toLowerCase().slice(0, 80);

export interface MoveCtx {
  storage: Storage;
  config: AimeatConfig;
  from: { ownerGhii: string; ownerName: string };
  to: { ownerGhii: string; ownerName: string };
  filename: string;
  /** The stable id, `app_<uuidv7>`. */
  stableId: string;
  choices: AppTransferChoices;
  /** The exact principal that accepted the move. */
  by: string;
  nodeId: string;
  /** `owner/filename` before and after. */
  fromRef: string;
  toRef: string;
  /** The filenames of the former owner's other apps, for a key derived by a lossy rule. */
  remaining: string[];
  /**
   * True when an organism's app moves to another of the organism's members: the grants people gave
   * the app move with it instead of being revoked (spec §19, rule 5).
   */
  keepGrants?: boolean;
  /** The former owner's account is being deleted: the erasure tells their buyers what was left (services/owner/erasure.ts). */
  formerErased?: boolean;
}

type Ref = { ownerGaii: string; key: string };

async function dropRefs(storage: Storage, refs: Ref[]): Promise<void> {
  if (!refs.length) return;
  await storage.bulkDeleteMemory(refs);
  for (const r of refs) await storage.pruneMemoryHistory(r.ownerGaii, r.key, 0);
}

/**
 * One record written afresh under another holder and key, its value fixed by `fix`, the old one gone. The old
 * one goes first, on the version that was read, and the move's transaction holds it from then on: a record
 * written since the list is read again, and one removed since does not move.
 */
async function rekey(storage: Storage, listed: MemoryRecord, toOwner: string, toKey: string, fix?: (v: unknown) => unknown): Promise<void> {
  let rec = listed;
  for (let tries = 1; !await storage.deleteMemoryIfVersion(rec.ownerGaii, rec.key, rec.version); tries++) {
    const again = await storage.getMemory(listed.ownerGaii, listed.key);
    if (!again) return;
    if (tries === CAS_ATTEMPTS) throw new Error(`${listed.key} changed at every try; try again`);
    rec = again;
  }
  const now = new Date().toISOString();
  await storage.setMemory({
    key: toKey, ownerGaii: toOwner, value: fix ? fix(rec.value) : rec.value, visibility: rec.visibility,
    tags: rec.tags ?? [], ttlHours: rec.ttlHours ?? null, version: 1, createdAt: now, updatedAt: now,
  });
  await dropRefs(storage, [{ ownerGaii: rec.ownerGaii, key: rec.key }]);
}

/** A value naming the app by `owner/filename` in its `appId` names it by the new reference. */
function fixAppId(fromRef: string, toRef: string) {
  return (v: unknown): unknown => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return v;
    const o = v as { appId?: unknown };
    return typeof o.appId === 'string' && equalAppId(o.appId, fromRef) ? { ...o, appId: toRef } : v;
  };
}

/** The rows of `key` (and `key.*` with `children`) in one namespace. */
async function rowsOf(storage: Storage, owner: string, key: string, children = false): Promise<MemoryRecord[]> {
  const refs = (await storage.listMemoryKeysByPrefix(key)).filter(r => r.ownerGaii === owner && (r.key === key || (children && r.key.startsWith(`${key}.`))));
  const out: MemoryRecord[] = [];
  for (const r of refs) {
    const rec = await storage.getMemory(r.ownerGaii, r.key);
    if (rec) out.push(rec);
  }
  return out;
}

/** The app with this stable id is no longer under the name it was read under (moved, renamed or deleted). */
export class AppGoneError extends Error {
  constructor(readonly stableId: string) {
    super(`the app ${stableId} is no longer where the move read it`);
    this.name = 'AppGoneError';
  }
}

/**
 * The reports about something that moved, and what was decided on them, under its new name and its new owner.
 * A decision is found by that name: under the former one it would hold nothing any more.
 */
async function moveReports(c: MoveCtx, type: 'app' | 'file', from: string, to: string): Promise<number> {
  const flags = await c.storage.getFlagsByTarget(type, from);
  for (const f of flags) await c.storage.updateFlag(f.id, { targetId: to, contentOwner: c.to.ownerGhii });
  return flags.length;
}

export const REPORTS_STEP = 'reports and decisions';

/** `endsMove`: a failure of this step ends the whole move instead of being named in the answer. */
export const TRANSFER_STEPS: ReadonlyArray<{ name: string; endsMove?: true; run: (c: MoveCtx) => Promise<unknown> }> = [
  // The versions, the draft slot, the download count and the stable id's owner columns, in one
  // transaction. The app's own space keys on the stable id, so it moves with it.
  {
    name: 'versions and identity', endsMove: true, run: async c => {
      const moved = await c.storage.moveAppOwnership({ ownerGhii: c.from.ownerGhii, filename: c.filename }, c.to);
      // An app being deleted has lost its versions and its draft while its stable id is still there: nothing is left to move.
      if (!moved.versions && !moved.drafts) throw new AppGoneError(c.stableId);
      // What moved is the app that was offered, not a later one of the same name.
      if ((await c.storage.getAppIdentity(c.stableId))?.ownerGhii !== c.to.ownerGhii) throw new AppGoneError(c.stableId);
      return moved;
    },
  },
  // The name it had, so a purchase made under it still opens the app (former-names.ts).
  {
    name: 'former name', run: c => c.storage.addAppFormerName({
      appId: c.stableId, ownerGhii: c.from.ownerGhii, ownerName: c.from.ownerName, filename: c.filename, movedAt: new Date().toISOString(),
    }),
  },
  {
    // What the page loads and calls, under its new reference. After the former name, which says whose a
    // plain extension or cortex name in it is (services/component-address/app-name-context.ts).
    name: 'dependency map', run: async c => {
      const app = await c.storage.getAppByOwnerName(c.to.ownerName, c.filename);
      if (app) await refreshAppDependencies(c.storage, app);
      await forgetDependencies(c.storage, 'app', c.fromRef);
    },
  },
  {
    // Held from a library's new holder until its owner allows it: a hold, so it follows every move, with
    // or without the grants, and the new owner is asked.
    name: 'held libraries', run: c => renameAppInItsHolds(c.storage, c.config, c.fromRef, c.toRef),
  },
  {
    // The owner's records that exist only for this app, keyed by its file name: the holder changes and
    // the key stays. The data map's key drops `.html`, so it moves only when no other app of the former
    // owner derives the same key; otherwise the new owner gets a copy.
    name: 'owner records', run: async c => {
      const { storage, filename } = c;
      const keys = [
        appConfigKey(filename), appToolsKey(filename), appWorkspacesKey(filename), agentFaceKey(filename),
        mosaicKey(filename), behaviourAppKey(filename), `${OWNER_NOTES_PREFIX}${filename}`, streamKey(pageStreamId(filename)),
        appErrorsKey(filename),
      ];
      for (const r of await storage.listMemoryKeysByPrefix(`audit.apps.${filename}`)) {
        if (r.ownerGaii === c.from.ownerGhii && (r.key === `audit.apps.${filename}` || r.key.startsWith(`audit.apps.${filename}.archive.`))) keys.push(r.key);
      }
      for (const r of await storage.listMemoryKeysByPrefix(monthKeyPrefix(pageStreamId(filename)))) {
        if (r.ownerGaii === c.from.ownerGhii) keys.push(r.key);
      }
      const mapKey = appDataMapKey(appDataMapId(filename));
      const shared = c.remaining.some(f => appDataMapId(f) === appDataMapId(filename));
      if (shared) {
        const map = await storage.getMemory(c.from.ownerGhii, mapKey);
        const now = new Date().toISOString();
        if (map) {
          await storage.setMemory({
            key: mapKey, ownerGaii: c.to.ownerGhii, value: map.value, visibility: map.visibility, tags: map.tags ?? [],
            ttlHours: map.ttlHours ?? null, version: 1, createdAt: now, updatedAt: now,
          });
        }
      } else {
        keys.push(mapKey);
      }
      const moved = await storage.reassignMemoryOwner(c.from.ownerGhii, c.to.ownerGhii, keys);
      // An app closed while it moves: the act that closed it looks for these two records under the former owner.
      const app = await storage.getApp(c.to.ownerGhii, filename);
      if (app) {
        await closeMapWithApp(storage, app, appDataMapId(filename));
        await closeLayoutWithApp(storage, app);
      }
      // The visitor stream names its app in its group.
      await updateMemoryRecord(storage, c.to.ownerGhii, streamKey(pageStreamId(filename)), rec => {
        const v = rec?.value as { group?: string } | null;
        return v && typeof v.group === 'string' && equalAppId(v.group.replace(/^app:/, ''), c.fromRef) ? { value: { ...v, group: `app:${c.toRef}` } } : UNCHANGED;
      });
      return moved.length;
    },
  },
  {
    // The App Catalog's checkpoints carry the owner's name in their slug, so they are written afresh.
    name: 'App Catalog checkpoints', run: async c => {
      const from = `app-catalog.wc.${catalogSlug(c.from.ownerName, c.filename)}`;
      const to = `app-catalog.wc.${catalogSlug(c.to.ownerName, c.filename)}`;
      if (c.remaining.some(f => catalogSlug(c.from.ownerName, f) === catalogSlug(c.from.ownerName, c.filename))) return 0;
      const rows = await rowsOf(c.storage, c.from.ownerGhii, from, true);
      for (const rec of rows) await rekey(c.storage, rec, c.to.ownerGhii, `${to}${rec.key.slice(from.length)}`);
      return rows.length;
    },
  },
  {
    // The icon and the screenshots, in the owner's files.
    name: 'owner files', run: async c => {
      let n = 0;
      const shots = `apps/screenshots/${c.filename}`;
      for (const key of [appIconKey(c.filename), ...(await c.storage.listStorageFilesPage(c.from.ownerGhii, { prefix: shots, limit: 500 })).map(f => f.key)]) {
        if (!await c.storage.reassignStorageFile(c.from.ownerGhii, key, c.to.ownerGhii, key)) continue;
        await moveReports(c, 'file', `${c.from.ownerGhii}::${key}`, `${c.to.ownerGhii}::${key}`);
        n++;
      }
      return n;
    },
  },
  {
    // The platform's records of the app, keyed by its key segment: design spec, roadmap, plan, scope
    // allowance, products, roster (members with their build levels, requests, visits, carry plan).
    name: 'platform records', run: async c => {
      const fromSeg = appKeySegment(c.fromRef);
      const toSeg = appKeySegment(c.toRef);
      let n = 0;
      for (const { ns, prefix } of APP_PLATFORM_RECORDS) {
        const head = `${prefix}${fromSeg}`;
        for (const rec of await rowsOf(c.storage, ns, head, true)) {
          await rekey(c.storage, rec, ns, `${prefix}${toSeg}${rec.key.slice(head.length)}`, fixAppId(c.fromRef, c.toRef));
          n++;
        }
        // A record still under the legacy segment moves too, to the v2 key, unless the v2 record moved
        // above already holds that key; left, the former owner's next app of this name would take it
        // over on its first read (platform-records.ts).
        const legacy = await legacyRowsOf(c.storage, ns, prefix, c.fromRef);
        for (const rec of legacy.rows) {
          const toKey = `${prefix}${toSeg}${rec.key.slice(legacy.head.length)}`;
          if (await c.storage.getMemory(ns, toKey)) await dropRefs(c.storage, [{ ownerGaii: rec.ownerGaii, key: rec.key }]);
          else await rekey(c.storage, rec, ns, toKey, fixAppId(c.fromRef, c.toRef));
          n++;
        }
      }
      return n;
    },
  },
  {
    // Open roster invitations name the app as it was in their mail links: cancelled, and the new owner
    // invites again.
    name: 'roster invitations', run: async c => {
      const head = `${INVITE_PREFIX}${appKeySegment(c.fromRef)}`;
      const rows = await rowsOf(c.storage, INVITE_NS, head, true);
      for (const rec of rows) {
        const hash = rec.key.slice(`${head}.`.length);
        if (hash) await cancelAppInviteLinks(c.storage, c.fromRef, hash);
      }
      await dropRefs(c.storage, rows.map(r => ({ ownerGaii: r.ownerGaii, key: r.key })));
      return rows.length;
    },
  },
  { name: 'registered people', run: c => c.storage.moveAppParties(c.fromRef, c.toRef, c.to.ownerGhii) },
  // The label keeps serving the app: the origin stays the same, so visitors keep their browser data.
  { name: 'address', run: c => moveAppLabels(c.storage, c.fromRef, c.toRef) },
  {
    name: 'content label', run: async c => {
      const from = { ...appTarget(c.from.ownerName, c.filename), scope: c.from.ownerGhii };
      const label = await c.storage.getContentLabel(from);
      if (!label) return 0;
      await c.storage.putContentLabel({ ...label, scope: c.to.ownerGhii });
      await c.storage.deleteContentLabel(from);
      return 1;
    },
  },
  {
    // The AI settings that name the app (services/app/internal/ai-settings-names.ts holds the list, and which of
    // the former owner's follow the app).
    name: 'AI settings',
    run: async c => renameAppInAiSettings(c.storage, { formerOwnerGhii: c.from.ownerGhii, filename: c.filename, fromRef: c.fromRef, toRef: c.toRef }),
  },
  {
    // Every live grant is revoked, and each person who gave one is told who owns the app now; the next
    // open asks again (ruling 2). The revoked row stays as the record of the consent they gave. An
    // organism's app that stays in the organism keeps them, re-keyed to its new name (spec §19, rule 5),
    // with every other record that says what the app may do; in one step, so both follow it or neither.
    name: 'grants', run: async c => {
      if (c.keepGrants) {
        await renameAppInItsPermissions(c.storage, c);
        return c.storage.moveAppGrantsForApp(c.fromRef, c.toRef);
      }
      // The one app's live grants, compared as the revoke compares; the whole grant table was read
      // once per transfer before (security review portion 24, F-09ff51d90a).
      const live = await c.storage.listAppGrantsForApp(c.fromRef);
      await c.storage.revokeAppGrantsForApp(c.fromRef);
      const people = [...new Set(live.map(g => g.gaii).filter(p => p && p !== c.to.ownerGhii))];
      for (const p of people) {
        await sendTransferNotice(c.storage, p, 'new_owner', { app: c.filename, from: c.from.ownerName, to: c.to.ownerName });
      }
      return live.length;
    },
  },
  // Devices that subscribed to its notifications agreed to the former owner's app.
  { name: 'push devices', run: c => c.storage.deletePushSubscriptionsForApp(c.fromRef) },
  {
    // The former owner's market listing of the app's tools is delisted; the new owner's, when the tools
    // manifest moved with the app, is projected from it.
    name: 'market listing', run: async c => {
      await reconcileOwnerOfferings(c.storage, c.from.ownerGhii, { appId: c.filename });
      await reconcileOwnerOfferings(c.storage, c.to.ownerGhii, { appId: c.filename });
    },
  },
  {
    // Paid contracts and grants on the app's tools were made with the former owner, who stops being
    // the provider: each ends, and each consumer is told (plan §4). New contracts are made with the
    // new owner once their own listing is up.
    name: 'paid tool contracts', run: async c => {
      const exts = new Set([`apptool:${c.from.ownerName}/${c.filename}`, `apptool:${c.from.ownerName}/${appDataMapId(c.filename)}`]);
      const contracts = (await listEntitlementsByProvider(c.storage, c.from.ownerGhii)).filter(e => exts.has(e.ext) && e.state !== 'revoked');
      const grants = (await listGrantsByProvider(c.storage, c.from.ownerGhii)).filter(e => exts.has(e.ext) && e.state !== 'revoked');
      for (const e of contracts) await revokeEntitlement(c.storage, e.consumerGaii, e.ext, e.action);
      for (const e of grants) await revokeGrant(c.storage, e.consumerGaii, e.ext, e.action);
      if (!c.formerErased) await tellPaidProductEnded(c.storage, { sellerGhii: c.from.ownerGhii, why: 'app_transferred', at: new Date().toISOString(), contracts });
      const told = new Set<string>();
      for (const e of [...contracts, ...grants]) {
        const person = ownerGhiiOf(e.consumerGaii);
        if (!person.includes('@') || told.has(person)) continue;
        told.add(person);
        await sendTransferNotice(c.storage, person, 'contract_ended', { app: c.filename, from: c.from.ownerName, to: c.to.ownerName });
      }
      return contracts.length + grants.length;
    },
  },
  {
    // The app's own domains: the offer's choice (plan §5). Moved, the DNS records stay the former
    // owner's to keep; removed, the new owner adds their own. The move changes the rows' columns, which
    // say whose address it is (app-domains-record/store.ts recordOf); moveApp reads the served addresses again
    // after the transaction, when the label and the domains both name the new owner.
    name: 'own domains', run: async c => {
      if (c.choices.domains === 'move') return c.storage.moveAppDomains(c.fromRef, c.toRef, c.to.ownerGhii);
      return removeDomainsOfApp({ storage: c.storage, config: c.config }, c.from.ownerName, c.filename);
    },
  },
  {
    // The operator's opening of the app on a closed node: the offer's choice (plan §5).
    name: 'internet opening', run: async c => {
      const owner = openingOwner(c.nodeId);
      const rec = await c.storage.getMemory(owner, openingKey(c.from.ownerName, c.filename));
      if (!rec) return 0;
      if (c.choices.opening === 'keep') {
        await rekey(c.storage, rec, owner, openingKey(c.to.ownerName, c.filename), v => (v && typeof v === 'object' ? { ...(v as object), id: c.toRef, owner: c.to.ownerName } : v));
      } else {
        await dropRefs(c.storage, [{ ownerGaii: owner, key: rec.key }]);
      }
      await refreshOpenings({ storage: c.storage, config: c.config });
      return 1;
    },
  },
  {
    // Its compliance documents (privacy notice, terms) move and are marked: they name the former owner
    // until the new owner reviews them (spec §9). Which records are this app's is compliance-record/docs.ts's to
    // say: another app of either owner may have the same slug.
    name: 'compliance documents', run: c => moveAppDocs(c.storage, c.nodeId, { kind: 'app', ownerName: c.from.ownerName, app: c.filename }, c.to.ownerName,
      v => (v && typeof v === 'object' ? { ...(v as object), ownerChanged: { from: c.from.ownerName, at: new Date().toISOString() } } : v)),
  },
  {
    // The former owner afterwards: no access by default, or a collaborator at the level the offer named.
    name: 'former owner', run: async c => {
      if (c.choices.formerOwner === 'none') return 0;
      await putDevGrant(c.storage, { appId: c.toRef, account: c.from.ownerName, level: APP_DEV_LEVELS[c.choices.formerOwner], grantedBy: c.by, note: 'kept when the app moved' });
      return 1;
    },
  },
  // Last, so a decision made while the other steps ran moves too. An app that moved without its decision
  // would be open again, so a failure here ends the move.
  { name: REPORTS_STEP, endsMove: true, run: c => moveReports(c, 'app', c.fromRef, c.toRef) },
];

/** Run every step; a failed one is named and the next one runs, except the one that ends the move, whose error goes to the caller. */
export async function runTransferSteps(c: MoveCtx): Promise<{ done: Record<string, unknown>; failed: string[] }> {
  const done: Record<string, unknown> = {};
  const failed: string[] = [];
  for (const step of TRANSFER_STEPS) {
    try {
      done[step.name] = await inSavepoint(c.storage, () => step.run(c)) ?? null;
    } catch (err) {
      if (step.endsMove) throw err;
      failed.push(step.name);
      logger.warn('app transfer: a store was not moved; the next one runs', { step: step.name, app: c.toRef, error: String(err) });
    }
  }
  return { done, failed };
}
