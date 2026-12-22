/**
 * @file src/services/app/transfer/steps.ts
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
 *   scope allowance, products, roster and build levels), the people registered to it, its compliance
 *   documents (marked for the new owner to review), its label and origin, and the AI settings of other
 *   people that name it.
 *
 *   WHAT STOPS. Every grant people gave the app is revoked and each person is told the new owner
 *   (ruling 2); push devices subscribed to it are removed; open roster invitations are cancelled; the
 *   former owner's market listing of its tools is delisted, and the paid contracts and grants made on
 *   its tools with the former owner end, each consumer told.
 *
 *   WHAT STAYS WITH THE FORMER OWNER. Receipts and sales records (a buyer's access follows the app
 *   through its former names, services/app/transfer/former-names.ts), the usage ledger, the former
 *   owner's own AI settings, agents and skills (a skill bound to the app is the former owner's
 *   published work), fork lineage and the site change log.
 *
 *   A RECORD IS WRITTEN AFRESH. A re-keyed platform record gets a new creation time: the design spec
 *   and the roadmap are read only when they are younger than their owner's account
 *   (services/app/record-keys.ts readAuthorAppRecord), so a record moved with its old time to an
 *   older account would be dropped on its first read.
 *
 *   STEP BY STEP. Each step runs in its own savepoint and reports what it did; a failed step is
 *   logged, named in the answer, and the next one runs, as the delete sweep does.
 * @structure MoveCtx · TRANSFER_STEPS · runTransferSteps(ctx)
 * @usage const r = await runTransferSteps({ storage, config, from, to, filename, stableId, choices, by });
 * @version-history
 *   2026-12-20 — The app's error record (services/app/error-reports.ts) moves with the app.
 *   2026-12-17 — The platform records are the list in services/app/platform-records.ts, which the delete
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
import type { AimeatConfig } from '../../../config.js';
import type { Storage, MemoryRecord } from '../../../storage/interface.js';
import { logger } from '../../../utils/logger.js';
import { inSavepoint } from '../../tolerant-step.js';
import { appKeySegment, equalAppId } from '../record-keys.js';
import { APP_PLATFORM_RECORDS, legacyRowsOf } from '../platform-records.js';
import { appConfigKey } from '../config.js';
import { appWorkspacesKey } from '../workspaces.js';
import { appIconKey } from '../seo.js';
import { agentFaceKey } from '../../agent/face.js';
import { appToolsKey } from '../../../models/app-tool-schemas.js';
import { behaviourAppKey } from '../../../models/behaviour-schemas.js';
import { appErrorsKey } from '../error-reports.js';
import { appDataMapKey } from '../../data-map/data-map-types.js';
import { mosaicKey } from '../../app-ui/service.js';
import { streamKey, monthKeyPrefix } from '../../../models/signal-schemas.js';
import { pageStreamId } from '../../signals/page-views.js';
import { OWNER_NOTES_PREFIX } from '../../design-book/reasons.js';
import { appDataMapId } from '../app-ref.js';
import { openingKey, openingOwner } from '../../internet-opening/opening-types.js';
import { refreshOpenings } from '../../internet-opening/opening-registry.js';
import { removeDomainsOfApp } from '../../app-domains/remove-all.js';
import { appTarget } from '../../classification/containers.js';
import { ROLES_KEY } from '../../ai/roles.js';
import { updateMemoryRecord, UNCHANGED } from '../../record-cas.js';
import { reconcileOwnerOfferings } from '../../exchange/projection.js';
import { cancelAppInviteLinks } from '../invite-link.js';
import { putDevGrant, APP_DEV_LEVELS } from '../dev-grant.js';
import { notify } from '../../notify.js';
import { moveAppLabels } from '../../held-app-labels.js';
import type { AppTransferChoices } from './offers.js';
import { listEntitlementsByProvider, listGrantsByProvider, revokeEntitlement, revokeGrant } from '../../metered/entitlements.js';
import { ownerGhiiOf } from '../../../utils/gaii.js';

const INVITE_NS = 'app-member-invite';
const INVITE_PREFIX = 'appmeminv.';
/** The App Catalog's checkpoint slug (public/views/appcat/workcopy.js slugFor), as delete-sweep.ts writes it. */
const catalogSlug = (owner: string, filename: string): string =>
  `${owner}-${filename}`.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase().slice(0, 80);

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
}

type Ref = { ownerGaii: string; key: string };

async function dropRefs(storage: Storage, refs: Ref[]): Promise<void> {
  if (!refs.length) return;
  await storage.bulkDeleteMemory(refs);
  for (const r of refs) await storage.pruneMemoryHistory(r.ownerGaii, r.key, 0);
}

/** One record written afresh under another holder and key, its value fixed by `fix`, the old one gone. */
async function rekey(storage: Storage, rec: MemoryRecord, toOwner: string, toKey: string, fix?: (v: unknown) => unknown): Promise<void> {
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

export const TRANSFER_STEPS: ReadonlyArray<{ name: string; run: (c: MoveCtx) => Promise<unknown> }> = [
  // The versions, the draft slot, the download count and the stable id's owner columns, in one
  // transaction. The app's own space keys on the stable id, so it moves with it.
  { name: 'versions and identity', run: c => c.storage.moveAppOwnership({ ownerGhii: c.from.ownerGhii, filename: c.filename }, c.to) },
  // The name it had, so a purchase made under it still opens the app (former-names.ts).
  {
    name: 'former name', run: c => c.storage.addAppFormerName({
      appId: c.stableId, ownerGhii: c.from.ownerGhii, ownerName: c.from.ownerName, filename: c.filename, movedAt: new Date().toISOString(),
    }),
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
      if (await c.storage.reassignStorageFile(c.from.ownerGhii, appIconKey(c.filename), c.to.ownerGhii, appIconKey(c.filename))) n++;
      const shots = `apps/screenshots/${c.filename}`;
      for (const f of await c.storage.listStorageFilesPage(c.from.ownerGhii, { prefix: shots, limit: 500 })) {
        if (await c.storage.reassignStorageFile(c.from.ownerGhii, f.key, c.to.ownerGhii, f.key)) n++;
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
    // Other people's AI settings that name the app: a role bound to one of its roles, a daily budget for
    // it, its place on an allow list. The former owner's own entries stay theirs.
    name: 'AI settings', run: async c => {
      const { storage, fromRef, toRef } = c;
      const rename = (k: string) => (equalAppId(k, fromRef) ? toRef : k);
      for (const r of (await storage.listMemoryKeysByPrefix(ROLES_KEY)).filter(x => x.key === ROLES_KEY && x.ownerGaii !== c.from.ownerGhii)) {
        await updateMemoryRecord(storage, r.ownerGaii, r.key, rec => {
          const v = rec?.value as { bindings?: Record<string, unknown> } | null;
          const keys = Object.keys(v?.bindings ?? {});
          if (!v || !keys.some(k => equalAppId(k.slice(0, k.lastIndexOf('#')), fromRef))) return UNCHANGED;
          const bindings: Record<string, unknown> = {};
          for (const k of keys) bindings[`${rename(k.slice(0, k.lastIndexOf('#')))}${k.slice(k.lastIndexOf('#'))}`] = v.bindings![k];
          return { value: { ...v, bindings } };
        });
      }
      for (const r of (await storage.listMemoryKeysByPrefix('openrouter.settings')).filter(x => x.key === 'openrouter.settings' && x.ownerGaii !== c.from.ownerGhii)) {
        await updateMemoryRecord(storage, r.ownerGaii, r.key, rec => {
          const v = rec?.value as { app_quotas?: Record<string, unknown>; app_allowlist?: unknown } | null;
          if (!v) return UNCHANGED;
          const quotas = Object.keys(v.app_quotas ?? {});
          const list = Array.isArray(v.app_allowlist) ? v.app_allowlist as unknown[] : null;
          const touched = quotas.some(k => equalAppId(k, fromRef)) || !!list?.some(e => typeof e === 'string' && equalAppId(e, fromRef));
          if (!touched) return UNCHANGED;
          const app_quotas: Record<string, unknown> = {};
          for (const k of quotas) app_quotas[rename(k)] = v.app_quotas![k];
          return { value: { ...v, app_quotas, ...(list ? { app_allowlist: list.map(e => (typeof e === 'string' ? rename(e) : e)) } : {}) } };
        });
      }
    },
  },
  {
    // Every live grant is revoked, and each person who gave one is told who owns the app now; the next
    // open asks again (ruling 2). The revoked row stays as the record of the consent they gave. An
    // organism's app that stays in the organism keeps them, re-keyed to its new name (spec §19, rule 5).
    name: 'grants', run: async c => {
      if (c.keepGrants) return c.storage.moveAppGrantsForApp(c.fromRef, c.toRef);
      // The one app's live grants, compared as the revoke compares; the whole grant table was read
      // once per transfer before (security review portion 24, F-09ff51d90a).
      const live = await c.storage.listAppGrantsForApp(c.fromRef);
      await c.storage.revokeAppGrantsForApp(c.fromRef);
      const people = [...new Set(live.map(g => g.gaii).filter(p => p && p !== c.to.ownerGhii))];
      for (const p of people) {
        await notify(c.storage, p, {
          type: 'app_transferred', title: `${c.filename} has a new owner: ${c.to.ownerName}`,
          body: `${c.from.ownerName} gave the app ${c.filename} to ${c.to.ownerName}. The access you gave it has ended, and the app asks you again the next time you open it.`,
        }).catch((err: unknown) => logger.warn('app transfer: a grantee was not told', { app: c.toRef, error: String(err) }));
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
      const told = new Set<string>();
      for (const e of [...contracts, ...grants]) {
        const person = ownerGhiiOf(e.consumerGaii);
        if (!person.includes('@') || told.has(person)) continue;
        told.add(person);
        await notify(c.storage, person, {
          type: 'app_transferred', title: `Your contract with ${c.filename} has ended`,
          body: `${c.from.ownerName} gave the app ${c.filename} to ${c.to.ownerName}, so the contract you had with ${c.from.ownerName} for its tools has ended. Nothing more is charged under it. A new contract is made with ${c.to.ownerName} when they offer the tools again.`,
        }).catch((err: unknown) => logger.warn('app transfer: a contract holder was not told', { app: c.toRef, error: String(err) }));
      }
      return contracts.length + grants.length;
    },
  },
  {
    // The app's own domains: the offer's choice (plan §5). Moved, the DNS records stay the former
    // owner's to keep; removed, the new owner adds their own. The move changes the rows' columns, which
    // say whose address it is (app-domains/store.ts recordOf); moveApp reads the served addresses again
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
        await rekey(c.storage, rec, owner, openingKey(c.to.ownerName, c.filename), v => (v && typeof v === 'object' ? { ...(v as object), owner: c.to.ownerName } : v));
      } else {
        await dropRefs(c.storage, [{ ownerGaii: owner, key: rec.key }]);
      }
      await refreshOpenings({ storage: c.storage, config: c.config });
      return 1;
    },
  },
  {
    // Its compliance documents (privacy notice, terms) move and are marked: they name the former owner
    // until the new owner reviews them (spec §9).
    name: 'compliance documents', run: async c => {
      const system = `system@${c.nodeId}`;
      let n = 0;
      for (const r of await c.storage.listMemoryKeysByPrefix('compliance.')) {
        const m = /^compliance\.([^.]+)\.app\.([^.]+)\.(.+)$/.exec(r.key);
        if (r.ownerGaii !== system || !m || m[2] !== c.from.ownerName) continue;
        const target = appTarget(c.from.ownerName, c.filename).key;
        if (m[3] !== target) continue;
        const rec = await c.storage.getMemory(system, r.key);
        if (!rec) continue;
        await rekey(c.storage, rec, system, `compliance.${m[1]}.app.${c.to.ownerName}.${m[3]}`,
          v => (v && typeof v === 'object' ? { ...(v as object), ownerChanged: { from: c.from.ownerName, at: new Date().toISOString() } } : v));
        n++;
      }
      return n;
    },
  },
  {
    // The former owner afterwards: no access by default, or a collaborator at the level the offer named.
    name: 'former owner', run: async c => {
      if (c.choices.formerOwner === 'none') return 0;
      await putDevGrant(c.storage, { appId: c.toRef, account: c.from.ownerName, level: APP_DEV_LEVELS[c.choices.formerOwner], grantedBy: c.by, note: 'kept when the app moved' });
      return 1;
    },
  },
];

/** Run every step; a failed one is named and the next one runs. */
export async function runTransferSteps(c: MoveCtx): Promise<{ done: Record<string, unknown>; failed: string[] }> {
  const done: Record<string, unknown> = {};
  const failed: string[] = [];
  for (const step of TRANSFER_STEPS) {
    try {
      done[step.name] = await inSavepoint(c.storage, () => step.run(c)) ?? null;
    } catch (err) {
      failed.push(step.name);
      logger.warn('app transfer: a store was not moved; the next one runs', { step: step.name, app: c.toRef, error: String(err) });
    }
  }
  return { done, failed };
}
