/**
 * @file src/services/app/delete-sweep.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Everything a whole-app delete removes besides the app's own rows: one list of steps,
 *   so the owner's delete (services/app/lifecycle.ts deleteOwnedApp, REST and MCP), the operator's
 *   delete (DELETE /v1/admin/apps/:owner/:filename) and the erasure of the account that owns the app
 *   (services/owner/erasure.ts, which calls deleteOwnedApp per app) remove the same things.
 *
 *   WHY IT EXISTS. Deleting an app removed its rows, screenshot, dependencies, compliance documents,
 *   plan and registered people, and left the rest: the settings values, the App Catalog checkpoints
 *   (up to eight bodies of about 750 kB each), the roster and its visit records, the icon, the draft
 *   slot, the bound skills, the internet opening and the grants people gave the app. The owner's
 *   records kept counting against the owner's key budget, and a later app of the same name
 *   inherited the grants, the opening and the roster.
 *
 *   FOR GOOD, NOT TO THE BIN. The app's own rows are deleted outright, so a record that only served
 *   the app is too: storage.bulkDeleteMemory, and the record's stored versions with it. A record in
 *   the bin would still count and could be restored without the app it belongs to. The compliance
 *   documents and the signup setting of the registered people go the way their own modules remove
 *   them, to the bin, which the sweeper empties after its grace period.
 *
 *   WHAT STAYS, AND WHY (each one carries the app's id on purpose):
 *   - The design spec and the roadmap: the owner's own delete and republish of an app keeps both
 *     (secaudit2026oct26; test/e2e-app-design-spec.ts holds it). They are the author's documents, in
 *     the platform's namespaces, so they do not count against the owner's keys; an erased account's
 *     go with the account (services/app-record/record-keys.ts appRecordsOfAuthor).
 *   - The app's audit log, `audit.apps.<filename>` and its yearly archives: the developer's ruling of
 *     2026-10-01 keeps audit information unless the owner sets a limit (services/app-audit/audit-archive.ts),
 *     and an app that sold something or handled personal data still answers for what it did.
 *   - Purchases (app_purchases), paid contracts (metered entitlements), the tool interface versions
 *     those contracts pin (services/app-record/tool-interfaces.ts), a delisted market offering, and a
 *     beneficiary's share agreement: receipts and bookkeeping for sales already made.
 *   - Usage calls and their roll-ups: the metering ledger. Visits fold after thirteen months by the
 *     retention job (core:usage-visit-retention).
 *   - The owner's monthly visit counts, `signals.visibility.month.<month>`: one record per month with
 *     the totals of every app and page of the owner, and no visitor in it; and
 *     `signals.visibility.sources.<month>`, the same visits by app, source and campaign. They name the app
 *     until the month is thirteen months old, and go with the account (services/visibility/visibility-counter.ts).
 *   - The revoked grants: a grant is revoked, never removed (storage/repositories/app-grant.repository.ts),
 *     and the row is the proof of the consent the person gave, and when.
 *   - Sent app invitations (the invitations table): the record of a mail the node sent in the
 *     inviter's name, counted by the inviter's sending limit. A pending one is cancelled here.
 *   - The held address (subdomain_sites): it holds the app's label against reuse by another account.
 *   - Fork lineage (app_forks): the attribution of a fork to its source author.
 *   - Moderation flags and appeals, the site change log line of the delete, people's own account
 *     events, AI decisions (they age out on their own), AI provenance records (copies of the bytes can
 *     still circulate), organism join requests made through the app, agents deployed from it and
 *     template proposals made from it: each belongs to another party or is a record of an act.
 *
 *   BEST EFFORT, STEP BY STEP. A failed step is logged and the next step runs: the app is already
 *   gone when this runs, and one store that cannot be reached must not keep the others.
 *
 *   A NAME SHARED WITH ANOTHER APP. Three keys are derived from the filename by a lossy rule (the
 *   data map drops `.html`, the App Catalog checkpoints and the content label flatten punctuation).
 *   Those are removed only when no remaining app of the owner derives the same key.
 * @structure
 *   - AppSweepTarget, AppSweepResult
 *   - APP_SWEEP_STEPS — the ordered list of what goes, one entry per store
 *   - removeAppLeftovers(storage, config, target) — run every step
 *   - removeAppRights(storage, target) — the steps that end a right on the app
 *   - sweepAfterLastVersion(storage, config, target, bucket) — one version was deleted: when none is left, sweep
 *   - forgetDeletedBucket(storage, target, bucket) — the dependency record and the screenshot
 *   - removeAppDataMap(storage, ownerGhii, filename) — the data map alone, for a removed package's app
 * @usage
 *   await removeAppLeftovers(storage, config, { ownerName, ownerGhii, filename, buckets: [app.ownerGaii] });
 * @version-history
 *   2027-01-02 — Step 'permissions': what other people let the app do and name it for (a shared channel, adding
 *     members to an organism, a remote MCP server, a company's page) ends with the app; a later app of the same
 *     name had it (services/app-rename/ended-permissions.ts).
 *   2026-12-30 — sweepAfterLastVersion: the last version deleted by its number leaves nothing either.
 *     removeAppRights: the rights end when the last draft of an app with no version is discarded, and for
 *     the apps of older deletes (gone-app-rights-once.ts). Security review portion 98.
 *   2026-12-27 — Step 'market listing' also ends a listing made by hand and makes the records of the sale
 *     readable by the owner's side only (Jouni, 2026-12-27).
 *   2026-12-27 — removeAppDataMap: a removed package's app loses its data map by the same rule (Jouni, 2026-12-27).
 *   2026-12-25 — INVITE_PREFIX comes from member-invites.ts, which no longer closes an import cycle.
 *   2026-12-24 — The teams that use the app: their records go with it (services/team-record/tools-store.ts).
 *   2026-12-23 — Step 'AI settings' reads the one list the transfer reads too (ai-settings-names.ts), and
 *     removes the app's own model list and its exceptions from the generation rules, which stayed for the
 *     next app of the same address (security review portion 38, coherence C2).
 *   2026-12-23 — Comment only: WHAT STAYS names the owner's monthly visit counts.
 *   2026-12-20 — Step 'msc roles': the app's roles in Central services go with the app (services/app/msc-roles/).
 *   2026-12-20 — Step 'owner records' also deletes the app's error record (services/app/error-reports.ts).
 *   2026-12-17 — Step 'platform records' reaches the legacy segment of every namespace the shared list
 *     (platform-records.ts) says the delete removes: the roster's members, requests, visits and plan as
 *     well as the scope allowance and the plan, which were the only two (security review portion 25,
 *     remark 8). The transfer reads the same list.
 *   2026-12-16 — Step 'AI settings' reads only the role bindings and OpenRouter settings that name the
 *     app's filename (listAllMemoryByKeyShape valueContains), not every account's (security review
 *     portion 23, F-824f202dd5).
 *   2026-12-22 — Step 'held address' tells the operators of their redirects that led to the app
 *     (services/subdomain/internal/app-redirects.ts; Jouni, 2026-12-22).
 *   v1.8.1 — 2026-12-16 — Step 'held address' also holds a forward a move left to this app
 *     (held-app-labels.ts holdForwardsTo), so a released label never receives an old address's visitors.
 *   v1.8.0 — 2026-12-16 — Step 'ai act register': the app's entry in the node's EU AI Act use-case
 *     register goes with the app (services/compliance/usecase-app-removal.ts).
 *   v1.7.1 — 2026-12-14 — Step 'plan' also removes the plan started under the app's name without
 *     `.html`, which the started-apps list showed as an app being built after the app was deleted.
 *   v1.7.0 — 2026-12-12 — Step 'feedback': the feedback people gave on the app goes with the app
 *     (services/app/feedback.ts). The threads it travelled in stay with the people in them.
 *   v1.6.0 — 2026-12-08 — Step 'app space': the app's own space, both sides, goes with the app, before its
 *     id. The id is read once before the steps, because the 'draft' step's discard deletes it in storage.
 *   v1.5.0 — 2026-12-08 — The app's stable id (AppIdentity) is removed last.
 *   v1.4.0 — 2026-12-01 — The app's own addresses (services/app-domains/): rows removed, certificates
 *     handed to the server task's removal list.
 *   v1.3.0 — 2026-12-01 — Two stores join: the products an app sells once and the purchases made of
 *     them (services/app-record/products.ts, commerce/product-sale.ts).
 *   v1.2.1 — 2026-11-28 — The picture step removes by the key prefix itself: the playtest that wrote
 *     the pictures is gone (Jouni, 2026-11-28), and the files it left are still the app's to lose.
 *   v1.2.0 — 2026-11-27 — A step for the pictures a scenario run keeps in the owner's files
 *     (services/app/scenario-pictures.ts).
 *   v1.1.4 — 2026-11-22 — Comment only: the checkpoint slug's source is appcat's workcopy.js; the old
 *     catalogue's copy is removed. The record key app-catalog.wc.<slug> is unchanged.
 *   v1.1.3 — 2026-11-20 — The data-map id comes from services/app-record/app-ref.ts (appDataMapId) instead
 *     of a regex of this file's own; no change in behaviour.
 *   v1.1.2 — 2026-11-19 — The grants and push devices steps remove by app id in storage
 *     (revokeAppGrantsForApp, deletePushSubscriptionsForApp) instead of reading every row on the node.
 *   v1.1.1 — 2026-11-19 — The AI settings step keeps the owner's own role bindings of the app: the roles
 *     view shows them under the app marked gone, for the owner to remove (test/e2e-ai-roles.ts 13).
 *   v1.1.0 — 2026-11-19 — Each step runs in its own savepoint, so the account erasure, which runs this
 *     inside its transaction for every app the account owns, keeps going past a refused statement.
 *   v1.0.0 — 2026-11-19 — Initial: the delete completeness fix (feature audit 2026-11-19, 4.3). The
 *     first five steps moved here from deleteOwnedApp; the plan now goes for good instead of to the bin.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { inSavepoint } from '../record/tolerant-step.js';
import { appSlug } from '../../utils/gaii.js';
import { removeComplianceDocs } from '../compliance-record/docs.js';
import { removeAppFromUseCases } from '../compliance/usecase-app-removal.js';
import { holdAppLabels, holdForwardsTo } from '../subdomain/held-app-labels.js';
import { removeAppPartiesOfApp } from '../app-parties/app-removal.js';
import { DesignBookReasons, OWNER_NOTES_PREFIX } from '../design-book-record/reasons.js';
import { appPlanKey } from './plan.js';
import { appProductsKey } from '../app-record/products.js';
import { deleteProductPurchasesOfApp } from '../../commerce/product-sale.js';
import { appKeySegment, equalAppId } from '../app-record/record-keys.js';
import { forgetDependencies, appRef as depAppRef } from '../dependency-map.js';
import { APP_PLATFORM_RECORDS, APP_RIGHT_RECORDS, legacyRowsOf } from './internal/platform-records.js';
import { appConfigKey } from './config.js';
import { appWorkspacesKey } from './workspaces.js';
import { appIconKey } from './seo.js';
import { appScopeAllowanceKey } from '../app-record/scope-allowance-store.js';
import { INVITE_PREFIX } from './member-invites.js';
import { cancelAppInviteLinks } from './invite-link.js';
import { agentFaceKey } from './agent-face.js';
import { appToolsKey } from '../../models/app-tool-schemas.js';
import { behaviourAppKey } from '../../models/behaviour-schemas.js';
import { appErrorsKey } from './error-reports.js';
import { appDataMapKey } from '../data-map-record/data-map-types.js';
import { mosaicKey } from '../app-ui/keys.js';
import { streamKey, monthKeyPrefix } from '../../models/signal-schemas.js';
import { getStream, deleteStream } from '../signals/signal-service.js';
import { pageStreamId } from '../signals/page-views.js';
import { openingKey, openingOwner } from '../internet-opening/opening-types.js';
import { refreshOpenings } from '../internet-opening/opening-registry.js';
import { removeDomainsOfApp } from '../app-domains/remove-all.js';
import { appTarget } from '../classification/containers.js';
import { forgetAppInAiSettings } from './internal/ai-settings-names.js';
import { settleOwnerOnlyRecords } from './owner-only-records.js';
import { listSkillsByBinding, deleteSkill } from '../skills.js';
import { appDataMapId, appDisplayName } from '../app-record/app-ref.js';
import { removeAppSpace } from '../app-space-record/remove.js';
import { deleteAppFeedback } from './feedback.js';
import { removeMscRoles } from '../app-record/msc-roles-records.js';
import { forgetAppUse } from '../team-record/tools-store.js';
import { endAppPermissions } from '../app-rename/ended-permissions.js';
import { trimOf } from '../../utils/trim-end.js';

/** The app a whole-app delete removed. */
export interface AppSweepTarget {
  /** The owner's bare account name. */
  ownerName: string;
  /** The owner's GHII: the namespace of the owner's records. */
  ownerGhii: string;
  filename: string;
  /** Every ownerGaii bucket the delete found the app in (old publish paths wrote shadow buckets). */
  buckets?: string[];
}

/** Which steps did not finish. Empty when every store was reached. */
export interface AppSweepResult { failed: string[] }

interface SweepCtx {
  storage: Storage;
  config: AimeatConfig;
  t: AppSweepTarget;
  /** `owner/filename`. */
  appId: string;
  nodeId: string;
  /** The filenames of the owner's apps that are still there, for the shared-name guard; null when unknown. */
  remaining: string[] | null;
  /**
   * The app's stable id, read before any step: the 'draft' step discards the draft, and the storage
   * then deletes the id of an app with no version left, so a later step could no longer find it.
   */
  stableId: string | null;
}

type Ref = { ownerGaii: string; key: string };

/** Delete rows for good, and the stored versions of each. */
async function dropRefs(storage: Storage, refs: Ref[]): Promise<number> {
  if (!refs.length) return 0;
  const n = await storage.bulkDeleteMemory(refs);
  for (const r of refs) await storage.pruneMemoryHistory(r.ownerGaii, r.key, 0);
  return n;
}

/** The rows of `key` (and, with `children`, of `key.*`) in one namespace, or in any when `owner` is null. */
async function refsOf(storage: Storage, owner: string | null, key: string, children = false): Promise<Ref[]> {
  const rows = await storage.listMemoryKeysByPrefix(key);
  return rows.filter(r => (owner === null || r.ownerGaii === owner) && (r.key === key || (children && r.key.startsWith(`${key}.`))));
}

/**
 * The app's plan, and the plan started under its name without `.html` before the first publish
 * (plan.ts adoptBarePlan), unless an app of that bare name is still there and the plan is its own.
 */
async function planRefs(c: SweepCtx): Promise<Ref[]> {
  const refs = await refsOf(c.storage, null, appPlanKey(c.appId));
  const bare = appDisplayName(c.t.filename);
  if (bare !== c.t.filename && !(await c.storage.getAppByOwnerName(c.t.ownerName, bare))) {
    refs.push(...await refsOf(c.storage, null, appPlanKey(`${c.t.ownerName}/${bare}`)));
  }
  return refs;
}

/** The app's data map, or nothing while an app of `apps` derives the same id from its filename (the id drops `.html`). */
async function dataMapRefs(storage: Storage, ownerGhii: string, filename: string, apps: readonly string[]): Promise<Ref[]> {
  const id = appDataMapId(filename);
  return apps.some(f => appDataMapId(f) === id) ? [] : refsOf(storage, ownerGhii, appDataMapKey(id));
}

/** The filenames of the owner's apps. */
const appFilenames = async (storage: Storage, ownerGhii: string): Promise<string[]> =>
  (await storage.listApps({ ownerGaii: ownerGhii, viewerGhii: ownerGhii, limit: 1000 })).apps.map(a => a.filename);

/**
 * The data map alone, for the removal of an installed package's app (services/packages/install/package-remove.ts):
 * the app's other records stay there, because the person may have priced its tools. Asked after the app is
 * removed: an app that is still there keeps its map.
 */
export async function removeAppDataMap(storage: Storage, ownerGhii: string, filename: string): Promise<void> {
  await dropRefs(storage, await dataMapRefs(storage, ownerGhii, filename, await appFilenames(storage, ownerGhii)));
}

/** The App Catalog's checkpoint slug (public/views/appcat/workcopy.js slugFor), written in one place there. */
function catalogSlug(owner: string, filename: string): string {
  return trimOf(`${owner}-${filename}`.replace(/[^a-zA-Z0-9]+/g, '-'), '-').toLowerCase().slice(0, 80);
}

/** What a step that ends a right on the app reads: the app, and whether its other records stay. */
type RightsCtx = Pick<SweepCtx, 'storage' | 't' | 'appId' | 'nodeId'> & { rightsOnly?: boolean };
type RightsStep = { name: string; run: (c: RightsCtx) => Promise<unknown> };

// The people who registered to it: their rows and addresses, what they kept, their roster rows and
// the signup setting. Their e-mail addresses are the owner's personal data about them.
const registeredPeople: RightsStep = {
  name: 'registered people', run: c => removeAppPartiesOfApp(c.storage, c.nodeId, c.t.ownerName, c.t.ownerGhii, c.t.filename),
};

/**
 * The platform's records of the app: the scope allowance, the roster (members, their build rights,
 * requests, visits, the carry plan) and the roster invitations. The design spec and the roadmap stay (see
 * the header, WHAT STAYS), and the plan stays when only the rights end: it is the owner's document. The
 * pending mail links of those invitations are cancelled first, while the invitations still name the addresses.
 */
const platformRecords: RightsStep = {
  name: 'platform records', run: async c => {
    const { storage, appId } = c;
    const seg = appKeySegment(appId);
    const invites = await refsOf(storage, null, `${INVITE_PREFIX}${seg}`, true);
    for (const r of invites) {
      const hash = r.key.slice(`${INVITE_PREFIX}${seg}.`.length);
      if (hash) await cancelAppInviteLinks(storage, appId, hash);
    }
    const refs: Ref[] = [...invites];
    for (const k of [appScopeAllowanceKey(appId), `appmemplan.${seg}`]) refs.push(...await refsOf(storage, null, k));
    for (const p of ['appmember.', 'appmemreq.', 'appmemseen.']) refs.push(...await refsOf(storage, null, `${p}${seg}`, true));
    // Records written before the v2 segment, which a read would migrate on sight: every namespace of
    // the shared list the delete removes, the roster's included (platform-records.ts).
    for (const { ns, prefix } of c.rightsOnly ? APP_RIGHT_RECORDS : APP_PLATFORM_RECORDS.filter(r => r.deletedWithApp)) {
      refs.push(...(await legacyRowsOf(storage, ns, prefix, appId)).rows.map(r => ({ ownerGaii: r.ownerGaii, key: r.key })));
    }
    await dropRefs(storage, refs);
  },
};

// The operator opened this app to the internet: the opening goes with the app, so a later app of
// the same name is never open without the operator's own look.
const internetOpening: RightsStep = {
  name: 'internet opening', run: async c => {
    await dropRefs(c.storage, await refsOf(c.storage, openingOwner(c.nodeId), openingKey(c.t.ownerName, c.t.filename)));
    await refreshOpenings({ storage: c.storage, config: { nodeId: c.nodeId } });
  },
};

// Every live grant people gave the app is revoked; a later app of the same name asks again.
// One statement in storage, which reads no other app's grants.
const grants: RightsStep = { name: 'grants', run: async c => { await c.storage.revokeAppGrantsForApp(c.appId); } };

// Devices that subscribed to notifications from the app's own origin.
const pushDevices: RightsStep = { name: 'push devices', run: async c => { await c.storage.deletePushSubscriptionsForApp(c.appId); } };

// What other people let the app do, in records that name it (services/app-rename/ended-permissions.ts holds the list).
const permissions: RightsStep = {
  name: 'permissions', run: async c => {
    const others = (await appFilenames(c.storage, c.t.ownerGhii)).filter(f => f !== c.t.filename);
    await endAppPermissions(c.storage, c.nodeId, c.appId, others);
  },
};

/**
 * Every store a whole-app delete reaches, in order. One entry per store: a later store is one more
 * line here, and test/e2e-app-delete-sweep.ts names it in its own list.
 */
export const APP_SWEEP_STEPS: ReadonlyArray<{ name: string; run: (c: SweepCtx) => Promise<unknown> }> = [
  // The first five moved here from deleteOwnedApp unchanged.
  { name: 'compliance documents', run: c => removeComplianceDocs(c.storage, c.nodeId, { kind: 'app', ownerName: c.t.ownerName, app: c.t.filename }) },
  // Its entry in the node's EU AI Act register (services/compliance/usecase-app-removal.ts): the app's own
  // entry goes, and an entry naming other apps too drops this one. Until 2026-12-16 the entry stayed
  // and the report listed a use that no longer runs as unanswered.
  { name: 'ai act register', run: c => removeAppFromUseCases(c.storage, c.nodeId, c.appId) },
  // Its own address stays as a held name for this owner, and the hold's clock starts now
  // (services/subdomain/held-app-labels.ts; secaudit2026oct22). The daily sweep starts it if this fails.
  // A forward another of the owner's apps left to this one (services/app/move-ops.ts) is held with it,
  // so a later owner of the released label never receives that old address's visitors. An operator's
  // redirect to this app stays, the operators are told, and this label is kept while it leads here.
  { name: 'held address', run: async c => {
    await holdForwardsTo(c.storage, c.t.ownerName, c.t.filename, c.config);
    return holdAppLabels(c.storage, c.t.ownerName, c.t.filename);
  } },
  // The plan, or the structure page would list a deleted app as one being built.
  // For good rather than through deleteAppPlan, which puts the record in the bin.
  { name: 'plan', run: async c => dropRefs(c.storage, await planRefs(c)) },
  // The teams that use it (services/team-record/tools-store.ts), before what it sold once (services/app-record/products.ts) and the purchases made of it (commerce/product-sale.ts):
  // a purchase names no person, and with the app gone it opens nothing.
  { name: 'team use', run: async c => { if (c.stableId) await forgetAppUse(c.storage, c.stableId); } },
  { name: 'products', run: async c => dropRefs(c.storage, await refsOf(c.storage, null, appProductsKey(c.appId))) },
  { name: 'product purchases', run: c => deleteProductPurchasesOfApp(c.storage, c.appId) },
  registeredPeople,
  // The Design Book's reasons: a part must not look favoured by apps that no longer exist. Before the
  // build notes go, because the notes say which part records the app wrote into.
  { name: 'Design Book reasons', run: c => new DesignBookReasons(c.storage, { nodeId: c.nodeId }).forget(c.t.ownerGhii, c.t.ownerName, c.t.filename) },

  { name: 'draft', run: c => c.storage.deleteAppDraft(c.t.ownerGhii, c.t.filename) },
  {
    name: 'icon', run: async c => {
      // An app with no icon has none to delete; a storage error fails the step and is logged there.
      for (const b of new Set([c.t.ownerGhii, ...(c.t.buckets ?? [])])) await c.storage.deleteStorageFile(b, appIconKey(c.t.filename));
    },
  },
  {
    // The pictures the node's playtest kept in the owner's files under playtest/<filename>/ while it
    // existed (2026-11-27 to 2026-11-28). Nothing writes them any more; an app that has some still
    // loses them here.
    name: 'scenario pictures', run: async c => {
      const prefix = `playtest/${c.t.filename}/`;
      for (const b of new Set([c.t.ownerGhii, ...(c.t.buckets ?? [])])) {
        for (const f of await c.storage.listStorageFiles(b)) {
          if (f.key.startsWith(prefix)) await c.storage.deleteStorageFile(b, f.key);
        }
      }
    },
  },
  {
    // The owner's records that exist only for this app: its settings values, its tool manifest, the
    // workspaces an installed copy uses, its agent face, its Atelier layout, its behaviour record and
    // the owner's build notes.
    name: 'owner records', run: async c => {
      const { storage, t } = c;
      const keys = [
        appConfigKey(t.filename), appToolsKey(t.filename), appWorkspacesKey(t.filename), agentFaceKey(t.filename),
        mosaicKey(t.filename), behaviourAppKey(t.filename), `${OWNER_NOTES_PREFIX}${t.filename}`,
        appErrorsKey(t.filename),
      ];
      const refs: Ref[] = [];
      for (const k of keys) refs.push(...await refsOf(storage, t.ownerGhii, k));
      await dropRefs(storage, refs);
    },
  },
  {
    // The tool manifest went, so its market listings are delisted, one made by hand included. The records
    // of the sale stay, because a contract made under them points to them, readable by the owner's side only.
    name: 'market listing', run: c => settleOwnerOnlyRecords(c.storage, c.t.ownerGhii, { ownerName: c.t.ownerName, filename: c.t.filename }, true),
  },
  {
    // Keys derived by a lossy rule: removed only when no remaining app derives the same one.
    name: 'shared-name records', run: async c => {
      const { storage, t } = c;
      if (c.remaining === null) throw new Error('the owner\'s other apps are unknown, so a shared name cannot be ruled out');
      const remaining = c.remaining;
      const refs: Ref[] = await dataMapRefs(storage, t.ownerGhii, t.filename, remaining);
      const slug = catalogSlug(t.ownerName, t.filename);
      if (!remaining.some(f => catalogSlug(t.ownerName, f) === slug)) refs.push(...await refsOf(storage, t.ownerGhii, `app-catalog.wc.${slug}`, true));
      await dropRefs(storage, refs);
      // appTarget's scope is the owner's GHII; the bare account name the target is built from here
      // would not carry the node, so the target is written with the GHII this sweep already has.
      if (!remaining.some(f => appSlug(f) === appSlug(t.filename))) await storage.deleteContentLabel({ ...appTarget(t.ownerName, t.filename), scope: t.ownerGhii });
    },
  },
  platformRecords,
  {
    // The feedback people gave on the app (services/app/feedback.ts). Unlike the roadmap it does not
    // wait for a republish: it was about the app that is gone. The Messages threads stay with the
    // people in them, the giver's own words included.
    name: 'feedback', run: c => deleteAppFeedback(c.storage, c.appId),
  },
  internetOpening,
  // Its own addresses (services/app-domains/): the rows go, and the server's certificate task removes
  // their certificates. A later app of the same name gets no address it did not ask for.
  { name: 'own addresses', run: c => removeDomainsOfApp({ storage: c.storage, config: c.config }, c.t.ownerName, c.t.filename) },
  {
    // The visitor counts of the app's page, when the stream was made for this app.
    name: 'visitor counts', run: async c => {
      const { storage, t } = c;
      const id = pageStreamId(t.filename);
      const stream = await getStream(storage, t.ownerGhii, id);
      if (!stream || !equalAppId((stream.group ?? '').replace(/^app:/, ''), c.appId)) return;
      // The addresses first: deleteStream puts the rows in the bin, and a key listing skips the bin.
      const months = (await storage.listMemoryKeysByPrefix(monthKeyPrefix(id))).filter(r => r.ownerGaii === t.ownerGhii);
      const refs = [...await refsOf(storage, t.ownerGhii, streamKey(id)), ...months];
      await deleteStream(storage, t.ownerGhii, id);
      await dropRefs(storage, refs);
    },
  },
  {
    // The owner's skills bound to the app describe an app that is gone. A node skill stays: the
    // operator publishes those.
    name: 'bound skills', run: async c => {
      const bound = await listSkillsByBinding(c.storage, c.config, `app:${c.t.ownerName}/${c.t.filename}`, { ownerName: c.t.ownerName });
      for (const s of bound) {
        if (s.scope !== 'user' || s.owner !== c.t.ownerName) continue;
        // deleteSkill puts its records in the bin; their addresses are read first, and they go for good.
        const refs = await refsOf(c.storage, c.t.ownerGhii, `skills.${s.name}`, true);
        await deleteSkill(c.storage, c.config, 'user', s.name, { owner: c.t.ownerName });
        await dropRefs(c.storage, refs);
      }
    },
  },
  grants,
  permissions,
  pushDevices,
  {
    // People's AI settings that name the app (services/app/internal/ai-settings-names.ts holds the list).
    name: 'AI settings', run: async c => forgetAppInAiSettings(c.storage, { ownerGhii: c.t.ownerGhii, filename: c.t.filename, appId: c.appId }),
  },
  {
    // The app's own space, both sides, keys and files (services/app-space-record/remove.ts): deleted with the
    // app. Before the stable id, which names the space.
    name: 'app space', run: async c => {
      if (c.stableId) await removeAppSpace(c.storage, c.stableId);
    },
  },
  {
    // The roles the app's people hold in the Central services it calls (services/app/msc-roles/):
    // keyed by the stable id, so removed before it.
    name: 'msc roles', run: async c => {
      if (c.stableId) await removeMscRoles(c.storage, c.stableId);
    },
  },
  {
    // The app's stable id goes last, after every step that may still look the app up by it, so a
    // later app of the same name gets an id of its own and nothing of this one's (utils/app-id.ts).
    name: 'stable id', run: async c => {
      if (c.stableId) await c.storage.deleteAppIdentity(c.stableId);
    },
  },
];

/**
 * Remove what a deleted app leaves behind. Call it after the app's rows are gone, for a whole-app
 * delete only (one version gone is still an app).
 */
export async function removeAppLeftovers(storage: Storage, config: AimeatConfig, t: AppSweepTarget): Promise<AppSweepResult> {
  const nodeId = t.ownerGhii.slice(t.ownerGhii.indexOf('@') + 1);
  // Unknown when the list cannot be read: the shared-name step then removes nothing, because it
  // cannot tell whether another app still derives the same key.
  let remaining: string[] | null = null;
  try {
    remaining = (await appFilenames(storage, t.ownerGhii)).filter(f => f !== t.filename);
  } catch (err) {
    logger.warn('removeAppLeftovers: the owner\'s other apps could not be listed; records a shared name derives stay', { filename: t.filename, error: String(err) });
  }
  const stableId = (await storage.getAppIdentityByApp(t.ownerGhii, t.filename))?.appId ?? null;
  const c: SweepCtx = { storage, config, t, appId: `${t.ownerName}/${t.filename}`, nodeId, remaining, stableId };
  return runSteps(storage, APP_SWEEP_STEPS, c, 'removeAppLeftovers');
}

/** Run every step, each on its own: one that fails is logged and named, and the next one runs. */
async function runSteps<C extends { t: AppSweepTarget }>(
  storage: Storage, steps: ReadonlyArray<{ name: string; run: (c: C) => Promise<unknown> }>, c: C, by: string,
): Promise<AppSweepResult> {
  const failed: string[] = [];
  for (const step of steps) {
    try {
      // Its own savepoint inside an open transaction (the account erasure runs this in one): on
      // PostgreSQL a statement the database refuses would otherwise fail every step after it. Outside
      // a transaction (the owner's and the operator's delete) the savepoint is no savepoint.
      await inSavepoint(storage, () => step.run(c));
    } catch (err) {
      failed.push(step.name);
      logger.warn(`${by}: a store was not cleared; the next one runs`, { step: step.name, filename: c.t.filename, error: String(err) });
    }
  }
  return { failed };
}

/**
 * End the rights on an app that is gone, and nothing else: what people and the operator gave it or got on
 * it. The owner's own records of it stay (settings, plan, build notes). For an app whose last draft was
 * discarded, and for what deletes before the sweep left (gone-app-rights-once.ts). The caller has asked
 * that the app is gone.
 */
export async function removeAppRights(storage: Storage, t: AppSweepTarget): Promise<AppSweepResult> {
  const nodeId = t.ownerGhii.slice(t.ownerGhii.indexOf('@') + 1);
  return runSteps(storage, [registeredPeople, platformRecords, internetOpening, grants, permissions, pushDevices],
    { storage, t, appId: `${t.ownerName}/${t.filename}`, nodeId, rightsOnly: true }, 'removeAppRights');
}

/**
 * After one version was deleted by its number from `bucket`: when no version and no draft is left, the app
 * is gone, and what a whole-app delete removes goes too.
 */
export async function sweepAfterLastVersion(
  storage: Storage, config: AimeatConfig, t: Omit<AppSweepTarget, 'buckets'>, bucket: string,
): Promise<void> {
  if ((await storage.appFilenamesAmong({ ownerName: t.ownerName }, [t.filename])).length) return;
  await forgetDeletedBucket(storage, t, bucket);
  await removeAppLeftovers(storage, config, { ...t, buckets: [bucket] });
}

/** The dependency record and the screenshot of an app deleted from one bucket. A failure is logged. */
export async function forgetDeletedBucket(storage: Storage, t: Pick<AppSweepTarget, 'ownerName' | 'filename'>, bucket: string): Promise<void> {
  const { ownerName, filename } = t;
  await forgetDependencies(storage, 'app', depAppRef(ownerName, filename))
    .catch(err => logger.warn('deleteOwnedApp: dependency map not cleared', { filename, error: String(err) }));
  await storage.deleteStorageFile(bucket, `apps/screenshots/${filename}`)
    .catch(err => { logger.warn('deleteOwnedApp: continuing after a suppressed failure', { error: String(err) }); });
}
