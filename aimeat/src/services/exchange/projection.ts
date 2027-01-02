/**
 * @file src/services/exchange/projection.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description TARGET-050 — the EXCHANGE listing as a PROJECTION of its source, not a hand-authored
 *   snapshot. Before this, listing a capability was a second authoring step: the provider priced a tool
 *   in the app-catalog and then had to call the listing endpoint again, so the market showed stale prices,
 *   duplicate cards (one per relist) and outdated titles. Now the SOURCE owns the listing:
 *
 *     app-tool   → `apps.{appId}.tools` manifest entry with `exchange: true`
 *     ext-action → extension action `commercial.exchange === true`
 *     agent-work → `agents.{agent}.offers` entry with `exchange: true` (and visibility 'public')
 *
 *   Reconcile projects those sources onto offerings: creates what is flagged, updates what changed,
 *   delists what is no longer flagged (or no longer priced). Identity of a listing is the DEDUPE KEY
 *   (kind, ext, action, unit, currency) — a price change therefore UPDATES the existing listing instead
 *   of minting a rival one.
 *
 *   TWO VALUES: a source has an optional money price and a pacing amount in morsels per use, and a
 *   morsel is never a price. A source with money projects ONE money listing per currency carrying its
 *   pacing as the toll (a morsel listing beside it made two purchasable products out of one). A source
 *   with only pacing is free and still lists, on the morsel rail, whose per-call amount is charged as
 *   pacing. The rules are listingTerms in exchange-source-terms.ts.
 *
 *   HARD INVARIANT: a projection never touches a CONTRACT. Entitlements keep the interface version and
 *   the price they were signed at (`app-tool-interfaces.ts` deliberately does not freeze price — it is
 *   authoritative at accept time and captured into the entitlement). Reconcile only writes offering
 *   records, and adopts a legacy listing by keeping its `offeringId` so `contractRef: offering:{id}`
 *   on existing entitlements keeps resolving.
 *
 *   LIST ONCE: a flagged app-tool that calls a flagged extension action as it is lists alone, and the
 *   action is skipped as its duplicate (listOnce below). Types live in exchange-projection-types.ts and
 *   the source-reading helpers in exchange-source-terms.ts.
 * @structure reconcileOwnerOfferings · migrateLegacyOfferings · desiredFromAppTools · desiredFromExtActions ·
 *   desiredFromAgentOffers · listOnce · warnAlsoListed · warnOdpsOverruns · exchangeOutcome
 *   (re-exports ReconcileChange · ReconcileReport)
 * @usage
 *   const report = await reconcileOwnerOfferings(storage, ownerGhii, { dryRun: true });
 *   await reconcileOwnerOfferings(storage, ownerGhii, { appId: 'prh.html' });
 *   res.json({ ..., exchange: exchangeOutcome(await reconcileAfterSourceWrite(storage, gaii, key), ask) });
 * @version-history
 *   2027-01-02 — The owner's agents are read by owner, not picked out of every agent of the node.
 *   2026-12-27 — The tools of an app that was removed with its package are skipped with APP_REMOVED and their
 *     listings are taken down; so is a listing made by hand whose app and tool list are both gone.
 *   2026-12-26 — The tools of an app only its owner opens are skipped with APP_OWNER_ONLY and their
 *     listings are taken down, one made by hand included.
 *   2026-12-24 — A datapackage listing keeps no freshness, so the hourly check no longer reconciles it.
 *   2026-12-23 — onLatestWritten comes from datapackage-record/latest-hooks.ts, so this file loads in any order.
 *   2026-12-22 — offeringKey is exported: a listing by hand is found by the key the projection keeps
 *     (security review portion 36, coherence C11).
 *   2026-12-17 — The extension actions flagged for sale are read from the owner's own extensions, lean
 *     (schemas and terms, no action scripts) (security review portion 27, C5).
 *   v1.11.0 — 2026-12-13 — The fifth source: a sold AI function (projection-ai-function.ts), scoped by
 *     `functionName` and reconciled after each write of the function (reconcileAfterFunctionWrite).
 *   v1.10.0 — 2026-11-01 — A datapackage listing carries its freshness, and the hourly freshness check
 *     reconciles a listing whose freshness state changed (onFreshnessSwept) (plan D6).
 *   v1.9.0 — 2026-11-01 — A fourth source, data packages (services/exchange-projection-datapackage.ts),
 *     scoped by `packageName` and reconciled after each new pointer of a package on sale. Every listing
 *     carries `deliversData` (the source's own statement, else proposeDeliversData), and the data
 *     intermediation gate reads it. migrateLegacyOfferings moved unchanged to
 *     services/exchange-projection-migrate.ts (plan doc-mvwxcas3dom3, D5.1, D5.5).
 *   v1.8.0 — 2026-11-01 — A new listing that delivers data is skipped with DATA_INTERMEDIATION_NOT_OFFERED under the node's data intermediation setting; an existing one is updated as before (plan D7.1).
 *   v1.7.2 — 2026-10-25 — A tool bound to the owner's own namespaced extension by its short name counts
 *     as selling that action (ownBindingExt; owner namespaces wish, secaudit2026oct22).
 *   v1.7.1 — 2026-10-19 — migrateLegacyOfferings sets the exchange flag on the source record's version
 *     (updateRecord) (wish-ei-atomisen-kirjoituksen-107-avointa-kohtaa-korjataan-raha-j).
 *   v1.7.0 — 2026-10-11 — A morsel is pacing, never a price (decision-morseli-on-tahdistus-ei-hinta-
 *     tarjouksen-kaksi-arvoa). A free agent offer with a pacing amount lists again (its old price is
 *     folded into tollMorsels by the offers route, and it was being skipped as NOT_PRICED), and with a
 *     money price the toll is the declared toll plus a legacy morsel figure (listingTerms).
 *   v1.6.1 — 2026-09-26 — The owner's account name comes from localAccountName (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local namesake (secaudit 2026-09, F-1). ownerGhiiOf hands over to the one in utils/gaii.ts rather than keep a copy.
 *   v1.6.0 — 2026-09-13 — List once, as the developer decided: when a flagged app-tool binds a flagged
 *     extension action without lockedInput, only the tool is listed and the action is skipped with
 *     DUPLICATE_OF {app}/{tool} (a listing it had is delisted; its contracts keep their price). Tools of
 *     every app count on a scoped pass, and an app pass settles the actions its tools released or took.
 *     ALSO_LISTED_AS remains for a narrowing tool and a hand-made listing. Types and source helpers
 *     moved to two sibling files (pure extraction) to stay under the line limit.
 *   v1.5.0 — 2026-09-13 — The report reaches the writer and says more. reconcileAfterSourceWrite returns
 *     it (it was dropped, so a skipped tool read exactly like a listed one), exchangeOutcome() is the
 *     shape a door answers with, and two warning rows join it: ALSO_LISTED_AS when a bound app-tool and
 *     the extension action it calls are both flagged (both stay listed for now), and
 *     ODPS_FIELD_TOO_LONG when a listing's ODPS document breaks a schema length cap.
 *   v1.4.0 — 2026-07-27 — Combined price: money + morsels declared together project ONE money listing
 *     whose pacing toll is the morsel figure, instead of two rival listings a buyer could choose between.
 *   v1.3.0 — 2026-07-25 — Pacing projects too: the source's `tollMorsels` reaches the listing (and is
 *     overwritten when cleared, unlike an attestation — a stale brake keeps charging consumers).
 *   v1.2.0 — 2026-07-25 — App-level ODPS defaults: the tool manifest's root `odps`/`provenance` are
 *     inherited by every tool of that app (tool overrides field by field) and folded into the sourceHash.
 *   v1.1.0 — 2026-07-25 — Sources carry their own descriptor data: `provenance` + `odps` (the ODPS v4.0
 *     authoring block) project from the manifest/action/offer onto the listing and into its sourceHash.
 *   v1.0.0 — 2026-07-25 — Initial projection + reconcile + legacy adoption (TARGET-050 slices 1 & 3).
 */
import type { Storage } from '../../storage/interface.js';
import { AppToolsDocSchema, appToolsKey, toolsOfRemovedApp } from '../../models/app-tool-schemas.js';
import { OffersDocSchema, normalizeOfferPacing, type Offer } from '../../models/offer-schemas.js';
import { ensureInterfaceVersion, getLatestInterface } from '../app-record/tool-interfaces.js';
import { ownerOnlyAppsAmong } from '../app-access/access.js';
import { loadOwnerAgents } from '../owner-scope/owner-identity.js';
import {
  appToolCoordinate, agentWorkCoordinate, listAllOfferings, newOfferingId, putOffering,
  type Offering, type OfferingPlan,
} from './market.js';
import { mergeOdpsExtras, mergeProvenance, inheritAiProvenance, offeringOdpsOverruns } from './odps.js';
import { hasSchema, usageTermsOf, provenanceOf, moneyPricesOf, contentHash, listingTerms } from './internal/source-terms.js';
import type { ReconcileChange, ReconcileReport, DesiredListing } from './internal/projection-types.js';
import { logger } from '../../utils/logger.js';
import { findExtension } from '../component-address/address.js';
import { dataListingRefusal } from '../data-intermediation-rule/gate.js';
import { desiredFromDataPackages } from './internal/projection-datapackage.js';
import { desiredFromAiFunctions } from './internal/projection-ai-function.js';
import { proposeDeliversData } from './datapackage.js';
import { onLatestWritten } from '../datapackage-record/latest-hooks.js';

/** The app a manifest key `apps.<filename>.tools` names. */
const appIdOf = (key: string): string => key.replace(/^apps\./, '').replace(/\.tools$/, '');

/** Those of these apps whose tools nobody can call any more: the list waits for a removed app, or the list and the app are both gone. */
async function appsWithoutTools(storage: Storage, ownerGhii: string, ownerName: string, appIds: readonly string[]): Promise<Set<string>> {
  const gone = new Set<string>();
  for (const appId of new Set(appIds)) {
    const rec = await storage.getMemory(ownerGhii, appToolsKey(appId));
    if (rec ? toolsOfRemovedApp(rec) : !(await storage.getAppByOwnerName(ownerName, appId))) gone.add(appId);
  }
  return gone;
}

/** A tool binding's extension as stored: an owner's bare name for their own namespaced extension is that one. */
async function ownBindingExt(storage: Storage, name: string, ownerName: string): Promise<string> {
  if (name.includes('/')) return name;
  return (await findExtension(storage, name, ownerName, 'manage'))?.name ?? name;
}
import { ownerGhiiOf as ownerGhiiOfPrincipal, localAccountName } from '../../utils/gaii.js';

export type { ReconcileChange, ReconcileReport } from './internal/projection-types.js';

/** The dedupe identity of a listing: one per (kind, coordinate, unit, currency) — never one per relist. */
const listingKey = (kind: string, ext: string, action: string, unit: string, currency: string | null): string =>
  `${kind}|${ext}|${action}|${unit}|${currency ?? ''}`;

/** The key of a stored listing; ./hand-listing.ts finds the listing a second one by hand changes with it. */
export const offeringKey = (o: Pick<Offering, 'kind' | 'ext' | 'action' | 'unit' | 'currency'>): string => listingKey(o.kind, o.ext, o.action, o.unit, o.currency);

/**
 * The OWNER GHII behind any principal: `agent#owner@node` and `owner@node` both resolve to
 * `owner@node`. Listings and their sources belong to the owner, never to the agent that happened
 * to trigger the reconcile.
 */
export function ownerGhiiOf(principal: string): string {
  return ownerGhiiOfPrincipal(principal);
}

// ── SOURCE → DESIRED LISTINGS ────────────────────────────────────────────────

/**
 * App-tool manifests (`apps.{appId}.tools`) the owner has flagged for EXCHANGE.
 *
 * A manifest tool sells in one of two shapes, and the EXCHANGE now lists both:
 *   - BOUND (`action_id`)  → an `app-tool` listing, metered per synchronous capability call.
 *   - UNBOUND (`agent`)    → an `agent-work` listing, settled on delivery of a fulfillment task.
 * The checkout path has fulfilled unbound tools as tasks since phase B; the projection used to skip
 * them, so the market could not list what the shop could already sell. An unbound tool needs a named
 * agent of this owner: `aimeat_exchange_work` builds the assignee GAII from the surface, so a listing
 * with no real assignee would take an order nobody can deliver.
 *
 * Exported for the manifest-safety test. The manifest is ALL-OR-NOTHING — one field a validator
 * rejects silently delists every offering an app has — so "does this manifest still yield the same
 * listings?" is a question worth being able to ask directly, against a real manifest, rather than
 * only through a full reconcile.
 */
export async function desiredFromAppTools(
  storage: Storage, ownerGhii: string, ownerName: string, only: string | undefined,
  skips: ReconcileChange[], dryRun: boolean,
): Promise<DesiredListing[]> {
  const out: DesiredListing[] = [];
  /** The owner's agent names, read once and only when an unbound tool actually needs them. */
  let assignees: Set<string> | null = null;
  const canAssign = async (name: string): Promise<boolean> => {
    if (!assignees) {
      assignees = new Set((await loadOwnerAgents(storage, ownerName)).map(a => a.name));
    }
    return assignees.has(name);
  };
  const records = only
    ? [await storage.getMemory(ownerGhii, appToolsKey(only))].filter(Boolean)
    : (await storage.listMemory(ownerGhii, { prefix: 'apps.' })).filter(r => /^apps\..+\.tools$/.test(r.key));
  // An app only its owner opens sells nothing to others (services/app-access/purchase-gate.ts), so its tools are
  // not listed, and a listing they had is taken down until the app opens for more people again.
  const ownerOnly = await ownerOnlyAppsAmong(storage, ownerName, records.flatMap(r => (r ? [appIdOf(r.key)] : [])));
  for (const rec of records) {
    if (!rec) continue;
    const appId = appIdOf(rec.key);
    const parsed = AppToolsDocSchema.safeParse(rec.value);
    if (!parsed.success) {
      skips.push({ action: 'skipped', offeringId: null, kind: 'app-tool', label: appId, unit: null, currency: null, reason: 'INVALID_TOOL_MANIFEST' });
      continue;
    }
    for (const tool of parsed.data.tools) {
      if (tool.exchange !== true) continue;
      const label = `${appId}/${tool.name}`;
      const skip = (reason: string) => skips.push({ action: 'skipped', offeringId: null, kind: 'app-tool', label, unit: null, currency: null, reason });
      // The app went with its package; its list waits for it with the prices (services/app/removed-app-tools.ts).
      if (toolsOfRemovedApp(rec)) { skip('APP_REMOVED'); continue; }
      if (ownerOnly.has(appId)) { skip('APP_OWNER_ONLY'); continue; }
      if (!hasSchema(tool.inputSchema) || !hasSchema(tool.outputSchema)) { skip('SCHEMA_REQUIRED'); continue; }
      // A money price and a pacing amount; a 3.x `price.morsels` is pacing (exchange-source-terms.ts).
      const sold = listingTerms(tool.tollMorsels, tool.price?.morsels ?? 0, moneyPricesOf(tool.priceMoney, tool.pricesMoney));
      if (!sold) { skip('NOT_PRICED'); continue; }

      // ── UNBOUND: the task shape. Listed as agent-work, settled when the assignee delivers. ──
      if (!tool.action_id) {
        if (!tool.agent) { skip('NO_ASSIGNEE'); continue; }
        if (!(await canAssign(tool.agent))) { skip('ASSIGNEE_NOT_FOUND'); continue; }
        const taskCoord = agentWorkCoordinate(ownerName, tool.agent, tool.name);
        const taskBase = {
          kind: 'agent-work' as const, ext: taskCoord.ext, action: taskCoord.action,
          // appId is what makes this listing findable by a reconcile scoped to its own app — the
          // agentwork coordinate carries no trace of where the tool was declared.
          surface: { kind: 'agent-work' as const, ownerName, agentName: tool.agent, taskType: tool.name, appId },
          title: `${appId} · ${tool.name}`, description: tool.description ?? '',
          plans: (tool.plans ?? []) as OfferingPlan[], usageTerms: usageTermsOf(tool.usageTerms), tags: [] as string[],
          provenance: provenanceOf(mergeProvenance(parsed.data.provenance, tool.provenance) ?? undefined),
          odps: mergeOdpsExtras(parsed.data.odps, tool.odps),
          aiProvenance: inheritAiProvenance(parsed.data.aiProvenance, tool.aiProvenance),
          tollMorsels: sold.tollMorsels,
          taskSpec: { inputSchema: tool.inputSchema ?? {}, outputSchema: tool.outputSchema ?? {} },
          deliversData: tool.deliversData ?? proposeDeliversData('agent-work'),
        };
        for (const p of sold.rows) {
          out.push({
            ...taskBase, ...p,
            key: listingKey('agent-work', taskCoord.ext, taskCoord.action, p.unit, p.currency),
            // appId rides in the hash because it rides in the SURFACE and not in the key: without it
            // an existing listing whose surface predates this field reads as `unchanged`, the update
            // is skipped, and it keeps a surface no scoped reconcile can match.
            sourceHash: contentHash([taskBase.title, taskBase.description, taskBase.taskSpec, taskBase.plans,
              taskBase.usageTerms, taskBase.provenance, taskBase.odps, taskBase.aiProvenance,
              taskBase.tollMorsels, appId, p]),
          });
        }
        continue;
      }
      // Pin (or read, when dry) the interface version — the integration contract, unchanged by this work.
      const def = { inputSchema: tool.inputSchema ?? {}, outputSchema: tool.outputSchema ?? {}, binding: tool.action_id };
      const iface = dryRun
        ? await getLatestInterface(storage, ownerGhii, appId, tool.name)
        : await ensureInterfaceVersion(storage, ownerGhii, appId, tool.name, def);
      const ifaceVersion = iface?.ifaceVersion ?? 1;
      const coord = appToolCoordinate(ownerName, appId, tool.name);
      const base = {
        kind: 'app-tool' as const, ext: coord.ext, action: coord.action,
        surface: { kind: 'app-tool' as const, ownerName, appId, tool: tool.name, ifaceVersion },
        title: `${appId} · ${tool.name}`, description: tool.description ?? '',
        plans: (tool.plans ?? []) as OfferingPlan[], usageTerms: usageTermsOf(tool.usageTerms), tags: [] as string[],
        // App-level defaults (manifest root) are inherited by every tool; the tool overrides field by field.
        provenance: provenanceOf(mergeProvenance(parsed.data.provenance, tool.provenance) ?? undefined),
        odps: mergeOdpsExtras(parsed.data.odps, tool.odps),
        // A tool's own AI-provenance statement replaces the app-level default wholesale rather than
        // merging with it: it is a self-describing document, and half of one laid over half of
        // another is a document that claims to be something it is not.
        aiProvenance: inheritAiProvenance(parsed.data.aiProvenance, tool.aiProvenance),
        tollMorsels: sold.tollMorsels,
        binding: tool.action_id, lockedInput: hasSchema(tool.lockedInput),
        deliversData: tool.deliversData ?? proposeDeliversData('app-tool', tool.outputSchema),
      };
      for (const p of sold.rows) {
        out.push({
          ...base, ...p,
          key: listingKey('app-tool', coord.ext, coord.action, p.unit, p.currency),
          // aiProvenance rides in the hash for the same reason appId does above: without it, an app
          // that ADDS a statement about its output reads as `unchanged`, the update is skipped, and
          // the buyer never sees the thing the provider just declared.
          sourceHash: contentHash([base.title, base.description, base.plans, base.usageTerms, base.provenance, base.odps, base.aiProvenance, base.tollMorsels, ifaceVersion, p]),
        });
      }
    }
  }
  return out;
}

/** Extension actions the owner has flagged (`commercial.exchange === true`). */
async function desiredFromExtActions(
  storage: Storage, ownerName: string, only: string | undefined, skips: ReconcileChange[],
): Promise<DesiredListing[]> {
  const out: DesiredListing[] = [];
  // The owner's own, lean: the listing reads schemas and terms, never a script (security review portion 27, C5).
  const all = await storage.listExtensions({ installedBy: ownerName, lean: true });
  for (const ext of all) {
    if (ext.installedBy !== ownerName) continue;
    if (only && ext.name !== only) continue;
    for (const act of ext.actions) {
      const comm = act.commercial;
      if (!comm || comm.exchange !== true) continue;
      const label = `${ext.name}/${act.id}`;
      const skip = (reason: string) => skips.push({ action: 'skipped', offeringId: null, kind: 'ext-action', label, unit: null, currency: null, reason });
      if (!hasSchema(act.inputSchema) || !hasSchema(act.outputSchema)) { skip('SCHEMA_REQUIRED'); continue; }
      // A 3.x `commercial.payMorsels` is pacing (exchange-source-terms.ts listingTerms).
      const sold = listingTerms(act.tollMorsels, comm.payMorsels, moneyPricesOf(comm.payMoney, comm.pricesMoney));
      if (!sold) { skip('NOT_PRICED'); continue; }
      const base = {
        kind: 'ext-action' as const, ext: ext.name, action: act.id, surface: null,
        title: `${ext.name} · ${act.id}`, description: ext.description ?? '',
        plans: (comm.plans ?? []) as OfferingPlan[], usageTerms: usageTermsOf(comm.usageTerms), tags: [] as string[],
        provenance: provenanceOf(comm.provenance), odps: comm.odps ?? null,
        tollMorsels: sold.tollMorsels,
        deliversData: comm.deliversData ?? proposeDeliversData('ext-action', act.outputSchema),
      };
      for (const p of sold.rows) {
        out.push({
          ...base, ...p,
          key: listingKey('ext-action', ext.name, act.id, p.unit, p.currency),
          sourceHash: contentHash([base.title, base.description, base.plans, base.usageTerms, base.provenance, base.odps, base.tollMorsels, p]),
        });
      }
    }
  }
  return out;
}

/** Agent offers flagged for sale as agent work (`exchange: true` + public + priced + I/O declared). */
async function desiredFromAgentOffers(
  storage: Storage, ownerName: string, only: string | undefined, skips: ReconcileChange[],
): Promise<DesiredListing[]> {
  const out: DesiredListing[] = [];
  const agents = (await loadOwnerAgents(storage, ownerName)).filter(a => !only || a.name === only);
  for (const agent of agents) {
    const rec = await storage.getMemory(agent.gaii, `agents.${agent.name}.offers`);
    if (!rec) continue;
    const parsed = OffersDocSchema.safeParse(rec.value);
    if (!parsed.success) {
      skips.push({ action: 'skipped', offeringId: null, kind: 'agent-work', label: agent.name, unit: null, currency: null, reason: 'INVALID_OFFERS_DOC' });
      continue;
    }
    for (const offer of parsed.data.offers as Offer[]) {
      if (offer.exchange !== true) continue;
      const label = `${agent.name}:${offer.id}`;
      const skip = (reason: string) => skips.push({ action: 'skipped', offeringId: null, kind: 'agent-work', label, unit: null, currency: null, reason });
      // Selling implies being discoverable: `exchange` is the sale switch, `visibility` the shop window.
      if (offer.visibility !== 'public') { skip('NOT_PUBLIC'); continue; }
      if (!hasSchema(offer.inputSchema) || !hasSchema(offer.outputSchema)) { skip('SCHEMA_REQUIRED'); continue; }
      // A free offer with a pacing amount lists too: the offers route folds a 3.x `price.morsels`
      // into `tollMorsels` (normalizeOfferPacing), and that offer used to be skipped as unpriced.
      const paced = normalizeOfferPacing(offer);
      const sold = listingTerms(paced.tollMorsels, 0, moneyPricesOf(offer.priceMoney, offer.pricesMoney));
      if (!sold) { skip('NOT_PRICED'); continue; }
      const coord = agentWorkCoordinate(ownerName, agent.name, offer.id);
      const base = {
        kind: 'agent-work' as const, ext: coord.ext, action: coord.action,
        surface: { kind: 'agent-work' as const, ownerName, agentName: agent.name, taskType: offer.id },
        title: offer.title || `${agent.name}: ${offer.id}`, description: offer.ask ?? '',
        plans: [] as OfferingPlan[], usageTerms: usageTermsOf(offer.usageTerms), tags: (offer.tags ?? []) as string[],
        provenance: provenanceOf(offer.provenance), odps: offer.odps ?? null,
        tollMorsels: sold.tollMorsels,
        taskSpec: { inputSchema: offer.inputSchema ?? {}, outputSchema: offer.outputSchema ?? {} },
        deliversData: offer.deliversData ?? proposeDeliversData('agent-work'),
        // Who may buy it over A2A with no account here (services/a2a/offering.ts reads both).
        buyersWithoutAccount: offer.buyersWithoutAccount !== false,
        perBuyerDailyLimit: offer.perBuyerDailyLimit ?? null,
      };
      for (const p of sold.rows) {
        out.push({
          ...base, ...p,
          key: listingKey('agent-work', coord.ext, coord.action, p.unit, p.currency),
          sourceHash: contentHash([base.title, base.description, base.taskSpec, base.usageTerms, base.provenance, base.odps, base.tollMorsels, base.tags, base.buyersWithoutAccount, base.perBuyerDailyLimit, p]),
        });
      }
    }
  }
  return out;
}

// ── RECONCILE ────────────────────────────────────────────────────────────────

/**
 * Project every flagged source of one owner onto their EXCHANGE listings. Idempotent: running it twice
 * changes nothing the second time. `dryRun` reports what WOULD change and writes nothing (not even an
 * interface snapshot). Scope it with appId/extName/agentName to reconcile a single source after a write.
 */
export async function reconcileOwnerOfferings(
  storage: Storage, principal: string,
  opts?: { dryRun?: boolean; appId?: string; extName?: string; agentName?: string; packageName?: string; functionName?: string },
): Promise<ReconcileReport> {
  const dryRun = opts?.dryRun === true;
  /* Normalise HERE, not at the call sites. Sources live in the OWNER's namespace, so a GAII reaching
     this far reads an agent's empty `apps.*` and every projected listing of that owner looks
     unwanted — one agent browsing the market would delist the lot. The write path already
     normalised; the browse path did not, and one asymmetry was enough. */
  const ownerGhii = ownerGhiiOf(principal);
  const ownerName = localAccountName(ownerGhii);
  const scoped = !!(opts?.appId || opts?.extName || opts?.agentName || opts?.packageName || opts?.functionName);
  const changes: ReconcileChange[] = [];

  const sourced: DesiredListing[] = [
    ...(!scoped || opts?.appId ? await desiredFromAppTools(storage, ownerGhii, ownerName, opts?.appId, changes, dryRun) : []),
    ...(!scoped || opts?.extName ? await desiredFromExtActions(storage, ownerName, opts?.extName, changes) : []),
    ...(!scoped || opts?.agentName ? await desiredFromAgentOffers(storage, ownerName, opts?.agentName, changes) : []),
    ...(!scoped || opts?.packageName ? await desiredFromDataPackages(storage, ownerGhii, ownerName, opts?.packageName, changes, dryRun) : []),
    ...(!scoped || opts?.functionName ? await desiredFromAiFunctions(storage, ownerGhii, ownerName, opts?.functionName, changes) : []),
  ];

  /* Two sources can now want the SAME listing: an unbound app-tool projects onto (agent, toolName),
     and that agent may publish an offer under the same id. The create branch below reads only the
     pre-existing offerings, so a duplicate key would mint two rival cards — the exact defect this
     projection exists to prevent. First source wins, and the loser is REPORTED rather than dropped
     quietly: a capability that silently failed to list is worse than one that says why. */
  const unique: DesiredListing[] = [];
  const claimed = new Map<string, DesiredListing>();
  for (const d of sourced) {
    const held = claimed.get(d.key);
    if (held) {
      skipped(changes, d, `DUPLICATE_OF ${labelOf(held)}`);
      continue;
    }
    claimed.set(d.key, d);
    unique.push(d);
  }

  const mine = (await listAllOfferings(storage)).filter(o => o.providerOwner === ownerName);
  const byKey = new Map<string, Offering>();
  for (const o of mine) {
    const k = offeringKey(o);
    const prev = byKey.get(k);
    // Prefer an already-projected listing, then a listed one, then whatever is oldest — so adoption is stable.
    if (!prev || (o.auto && !prev.auto) || (o.state === 'listed' && prev.state !== 'listed')) byKey.set(k, o);
  }
  const { desired, settles, narrowing } = await listOnce(storage, ownerGhii, ownerName, opts, unique, mine, changes);
  /** In this pass's hands: its own source, plus the extension actions list-once handed it. */
  const inPass = (o: Offering): boolean => !scoped || inScope(o, opts) || (o.kind === 'ext-action' && settles.has(`${o.ext}|${o.action}`));

  const now = new Date().toISOString();
  const wanted = new Set<string>();
  /** Each desired listing and the offering it is after this pass, for the warnings at the end. */
  const resolved: Resolved[] = [];
  for (const d of desired) {
    wanted.add(d.key);
    const existing = byKey.get(d.key);
    if (!existing) {
      // A NEW listing that delivers data waits for the node's data intermediation setting (plan D7.1);
      // a listing that exists is updated below as before and reported by the compliance page instead.
      const refused = await dataListingRefusal({ storage }, { providerOwner: ownerName, kind: d.kind, deliversData: d.deliversData });
      if (refused) { skipped(changes, d, `${refused.code} ${refused.message}`); continue; }
      const offering: Offering = {
        offeringId: newOfferingId(), providerGhii: ownerGhii, providerOwner: ownerName,
        kind: d.kind, ext: d.ext, action: d.action, surface: d.surface, deliversData: d.deliversData,
        title: d.title, description: d.description,
        unit: d.unit, basePrice: d.basePrice, currency: d.currency, plans: d.plans,
        ...(d.taskSpec ? { taskSpec: d.taskSpec } : {}),
        provenance: d.provenance, odps: d.odps, aiProvenance: d.aiProvenance ?? null,
        tollMorsels: d.tollMorsels, usageTerms: d.usageTerms, tags: d.tags,
        ...(d.buyersWithoutAccount !== undefined ? { buyersWithoutAccount: d.buyersWithoutAccount, perBuyerDailyLimit: d.perBuyerDailyLimit ?? null } : {}),
        state: 'listed', auto: true, sourceHash: d.sourceHash, createdAt: now, updatedAt: now,
      };
      if (!dryRun) await putOffering(storage, offering);
      changes.push({ action: 'created', offeringId: offering.offeringId, kind: d.kind, label: labelOf(d), unit: d.unit, currency: d.currency });
      resolved.push({ d, offering });
      continue;
    }
    const adopting = !existing.auto;
    const unchanged = !adopting && existing.state === 'listed' && existing.sourceHash === d.sourceHash
      && existing.basePrice === d.basePrice && existing.deliversData === d.deliversData;
    if (unchanged) {
      changes.push({ action: 'unchanged', offeringId: existing.offeringId, kind: d.kind, label: labelOf(d), unit: d.unit, currency: d.currency });
      resolved.push({ d, offering: existing });
      continue;
    }
    // Keep offeringId: existing entitlements carry `contractRef: offering:{id}`.
    const updated: Offering = {
      ...existing,
      kind: d.kind, ext: d.ext, action: d.action, surface: d.surface, deliversData: d.deliversData,
      title: d.title, description: d.description,
      unit: d.unit, basePrice: d.basePrice, currency: d.currency, plans: d.plans,
      ...(d.taskSpec ? { taskSpec: d.taskSpec } : {}),
      usageTerms: d.usageTerms, tags: d.tags,
      // The descriptor is only overwritten when the SOURCE actually states one. Adopting a
      // hand-authored listing whose source carries no provenance must not erase the attestation
      // the provider already made — an emptied legal basis is worse than a stale one.
      ...(d.provenance ? { provenance: d.provenance } : {}),
      ...(d.odps ? { odps: d.odps } : {}),
      ...(d.aiProvenance ? { aiProvenance: d.aiProvenance } : {}),
      // Pacing IS overwritten from the source even when cleared: unlike an attestation, a stale brake
      // the provider has since removed keeps charging consumers for a limit nobody asked for.
      tollMorsels: d.tollMorsels,
      ...(d.buyersWithoutAccount !== undefined ? { buyersWithoutAccount: d.buyersWithoutAccount, perBuyerDailyLimit: d.perBuyerDailyLimit ?? null } : {}),
      state: 'listed', auto: true, sourceHash: d.sourceHash, updatedAt: now,
    };
    // A copy a listing kept until 2026-12-24: the browse and the detail read the package instead.
    delete (updated as { freshness?: unknown }).freshness;
    if (!dryRun) await putOffering(storage, updated);
    changes.push({
      action: adopting ? 'adopted' : 'updated', offeringId: existing.offeringId,
      kind: d.kind, label: labelOf(d), unit: d.unit, currency: d.currency,
    });
    resolved.push({ d, offering: updated });
  }

  // Anything this owner PROJECTED that the sources no longer ask for → delist. Hand-authored listings are
  // never delisted here: the provider made them by hand, only they (or the migration) may retire them.
  // One exception: a tool nobody else can call, because only the owner opens its app or the app is gone.
  // Listing it by hand again revives the same offering (./hand-listing.ts).
  const byHand = mine.flatMap(o => (!o.auto && o.state === 'listed' && o.surface?.kind === 'app-tool' && inPass(o) ? [o.surface.appId] : []));
  const uncallable = new Set([...await ownerOnlyAppsAmong(storage, ownerName, byHand), ...await appsWithoutTools(storage, ownerGhii, ownerName, byHand)]);
  for (const o of mine) {
    if (o.state !== 'listed') continue;
    if (!o.auto && !(o.surface?.kind === 'app-tool' && uncallable.has(o.surface.appId))) continue;
    if (wanted.has(offeringKey(o))) continue;
    if (!inPass(o)) continue;
    if (!dryRun) await putOffering(storage, { ...o, state: 'delisted', updatedAt: now });
    changes.push({ action: 'delisted', offeringId: o.offeringId, kind: o.kind, label: `${o.ext}/${o.action}`, unit: o.unit, currency: o.currency });
  }

  await warnAlsoListed(storage, ownerGhii, changes, resolved, narrowing, mine.filter(o =>
    o.state === 'listed' && !wanted.has(offeringKey(o)) && !(o.auto && inPass(o))));
  warnOdpsOverruns(changes, resolved);
  return summarise(ownerName, dryRun, changes);
}

type Resolved = { d: DesiredListing; offering: Offering };

/**
 * LIST ONCE, decided by the developer on 2026-09-13. A flagged app-tool whose `action_id` binds an
 * extension action, and which does not fix part of its input, sells the very call the action sells. The
 * tool is listed and the action is skipped with `DUPLICATE_OF {app}/{tool}`: the tool is the product a
 * buyer contracts, and the action's own listing is a second card for the same call. A tool with
 * `lockedInput` is a different product and changes nothing here. Only the LISTING goes: the raw route
 * onto the action still honours its own `commercial` terms (services/extension-access/paywall.ts), untouched.
 *
 * Delisting takes nothing from a buyer. A contract is an entitlement keyed on (consumer, ext, action)
 * with its price captured at accept, and no metered call reads the offering, so a contract signed
 * against the action's listing keeps resolving at its agreed price; an extension action has no pinned
 * interface to lose. Re-listing revives the same offering id. A listing made by hand is never delisted.
 *
 * Tools of EVERY app count, whatever the pass is scoped to (a scoped pass reads the other manifests
 * without pinning anything). An app pass also takes on the owner's extension actions whose state its
 * tools may have changed: one still listed that a tool now sells, and one flagged but not listed that no
 * tool sells any more (the tool was switched off, rebound or removed). `settles` names them for the delist
 * loop; `narrowing` names the tools that fix part of their input, for ALSO_LISTED_AS.
 */
async function listOnce(
  storage: Storage, ownerGhii: string, ownerName: string, opts: { appId?: string; extName?: string; agentName?: string } | undefined,
  unique: DesiredListing[], mine: Offering[], changes: ReconcileChange[],
): Promise<{ desired: DesiredListing[]; settles: Set<string>; narrowing: Set<string> }> {
  const settles = new Set<string>(), narrowing = new Set<string>();
  if (opts?.agentName) return { desired: unique, settles, narrowing };
  const tools = opts?.appId || opts?.extName
    ? [...unique, ...(await desiredFromAppTools(storage, ownerGhii, ownerName, undefined, [], true)).filter(d => d.surface?.kind === 'app-tool' && d.surface.appId !== opts.appId)]
    : unique;
  const sellers = new Map<string, string[]>();
  for (const t of tools) {
    const m = t.kind === 'app-tool' && t.binding ? /^ext:([^:]+):(.+)$/.exec(t.binding) : null;
    if (!m) continue;
    if (t.lockedInput) { narrowing.add(labelOf(t)); continue; }
    const k = `${await ownBindingExt(storage, m[1]!, ownerName)}|${m[2]}`, list = sellers.get(k) ?? [];
    if (!list.includes(labelOf(t))) sellers.set(k, [...list, labelOf(t)].sort());
  }
  let actions = unique.filter(d => d.kind === 'ext-action');
  if (opts?.appId) {
    const listed = new Set(mine.filter(o => o.kind === 'ext-action' && o.state === 'listed').map(o => `${o.ext}|${o.action}`));
    actions = (await desiredFromExtActions(storage, ownerName, undefined, [])).filter(d => {
      const k = `${d.ext}|${d.action}`, sold = sellers.get(k);
      const mineSells = !!sold?.some(l => l.startsWith(`${opts.appId}/`));
      return (sold && (listed.has(k) || mineSells)) || (!sold && !listed.has(k));
    });
    for (const d of actions) settles.add(`${d.ext}|${d.action}`);
  }
  const said = new Set<string>();
  const keep = actions.filter(d => {
    const sold = sellers.get(`${d.ext}|${d.action}`);
    if (!sold) return true;
    if (!said.has(labelOf(d))) {
      said.add(labelOf(d));
      changes.push({
        action: 'skipped', offeringId: null, kind: d.kind, label: labelOf(d), unit: null, currency: null, reason: `DUPLICATE_OF ${sold[0]}`,
        message: `${labelOf(d)} is not listed on its own: the app-tool ${sold.join(', ')} sells this same call, so EXCHANGE lists the tool`
          + ' and not a second card for it. Contracts already signed on the action keep working at their agreed price.'
          + ' To list both, make the tool a different product with lockedInput, or turn exchange off on the tool.',
      });
    }
    return false;
  });
  const kept = new Set(keep);   // an app pass brought its actions in from outside `unique`; the others keep their place
  return { desired: [...unique.filter(d => d.kind !== 'ext-action' || kept.has(d)), ...(opts?.appId ? keep : [])], settles, narrowing };
}

/**
 * ALSO_LISTED_AS. A bound app-tool and the extension action it calls sit on different coordinates, so the
 * key-based DUPLICATE_OF never sees them. After list-once, a pair is still listed twice in two cases: the
 * tool fixes part of its input (a different product, so both stay), or one of the two was made by hand
 * and the projection does not retire it. The report names the pair on each side this pass is about.
 * `others` are the owner's listings this pass leaves listed without touching, so a scoped pass still sees
 * the half that lives in another source; `narrowing` says which of those tools fix part of their input.
 */
async function warnAlsoListed(
  storage: Storage, ownerGhii: string, changes: ReconcileChange[], resolved: Resolved[], narrowing: Set<string>, others: Offering[],
): Promise<void> {
  type Live = { o: Offering; label: string; binding: string | null; lockedInput: boolean; inPass: boolean };
  const live: Live[] = [
    ...resolved.map(({ d, offering }) => ({ o: offering, label: labelOf(d), binding: d.binding ?? null, lockedInput: d.lockedInput === true, inPass: true })),
    ...others.map(o => ({ o, label: labelOf(o), binding: o.capabilityBinding ?? null, lockedInput: narrowing.has(labelOf(o)), inPass: false })),
  ];
  const actions = live.filter(l => l.o.kind === 'ext-action');
  if (!actions.length) return;
  const said = new Set<string>();
  const warn = (self: Live, other: Live): void => {
    const pair = `${self.label}|${other.label}`;
    if (!self.inPass || said.has(pair)) return;
    said.add(pair);
    const [tool, act] = self.o.kind === 'app-tool' ? [self, other] : [other, self];
    const byHand = [tool, act].find(l => !l.o.auto);
    changes.push({
      action: 'warning', offeringId: self.o.offeringId, kind: self.o.kind, label: self.label, unit: null, currency: null,
      reason: `ALSO_LISTED_AS ${other.label}`,
      otherListing: { kind: other.o.kind, label: other.label, offeringId: other.o.offeringId },
      message: `${self.label} is also listed as ${other.label}: the app-tool ${tool.label} calls the extension action ${act.label}. `
        + (tool.lockedInput ? 'The tool fixes part of its input (lockedInput), so the two are different products and both stay listed.'
          : byHand ? `Buyers see two listings for one call, and the listing of ${byHand.label} was made by hand, which the projection never retires: delist it with DELETE /v1/exchange/offerings/${byHand.o.offeringId}.`
            : 'Buyers see two listings for one call; turn exchange off on the one you do not mean to sell.'),
    });
  };
  for (const tool of live.filter(l => l.o.kind === 'app-tool')) {
    // Only a hand-authored listing carries `capabilityBinding`; a projected one outside this pass is asked through its pinned interface.
    const s = tool.o.surface;
    const binding = tool.binding ?? (s?.kind === 'app-tool' ? (await getLatestInterface(storage, ownerGhii, s.appId, s.tool))?.binding ?? null : null);
    const m = binding ? /^ext:([^:]+):(.+)$/.exec(binding) : null;
    if (!m) continue;
    const boundExt = await ownBindingExt(storage, m[1]!, localAccountName(ownerGhii));
    for (const act of actions.filter(a => a.o.ext === boundExt && a.o.action === m[2])) { warn(tool, act); warn(act, tool); }
  }
}

/**
 * ODPS_FIELD_TOO_LONG on a listing: a warning, never a truncation. The developer decided on 2026-09-13
 * that a write CHANGING such text is refused before it is stored (services/exchange/odps-write.ts), so
 * what reaches this row is text a stored source already carried, which keeps publishing. One row per field of a label.
 */
function warnOdpsOverruns(changes: ReconcileChange[], resolved: Resolved[]): void {
  const said = new Set<string>();
  for (const { d, offering } of resolved) {
    for (const f of offeringOdpsOverruns(offering)) {
      const label = labelOf(d), once = `${label}|${f.path}|${f.length}`;   // every currency row projects the same text
      if (said.has(once)) continue;
      said.add(once);
      changes.push({
        action: 'warning', offeringId: offering.offeringId, kind: d.kind, label, unit: null, currency: null,
        reason: `ODPS_FIELD_TOO_LONG ${f.path}`, message: f.message, odpsField: { path: f.path, length: f.length, maxLength: f.maxLength },
      });
    }
  }
}

/** Record a desired listing that will NOT be created, with the reason on its own coordinate. */
const skipped = (changes: ReconcileChange[], d: DesiredListing, reason: string): void => {
  changes.push({ action: 'skipped', offeringId: null, kind: d.kind, label: labelOf(d), unit: d.unit, currency: d.currency, reason });
};

const labelOf = (d: Pick<DesiredListing, 'surface' | 'ext' | 'action'>): string =>
  d.surface?.kind === 'app-tool' ? `${d.surface.appId}/${d.surface.tool}`
    : d.surface?.kind === 'agent-work' ? `${d.surface.agentName}:${d.surface.taskType}`
      : d.surface?.kind === 'datapackage' ? `datapkg/${d.surface.packageName}`
        : d.surface?.kind === 'ai-function' ? `aifn/${d.surface.name}`
          : `${d.ext}/${d.action}`;

/** Does a projected offering belong to the source this scoped reconcile is about? */
function inScope(o: Offering, opts?: { appId?: string; extName?: string; agentName?: string; packageName?: string; functionName?: string }): boolean {
  // An app manifest sources BOTH kinds: a bound tool lists as app-tool, an unbound one as agent-work.
  // Matching only the first left a task-shape listing that its own manifest could never retire.
  if (opts?.appId) {
    if (o.surface?.kind === 'app-tool') return o.surface.appId === opts.appId;
    if (o.surface?.kind === 'agent-work') return o.surface.appId === opts.appId;
    return false;
  }
  if (opts?.extName) return o.kind === 'ext-action' && o.ext === opts.extName;
  if (opts?.agentName) return o.kind === 'agent-work' && o.surface?.kind === 'agent-work' && o.surface.agentName === opts.agentName;
  if (opts?.packageName) return o.kind === 'datapackage' && o.surface?.kind === 'datapackage' && o.surface.packageName === opts.packageName;
  if (opts?.functionName) return o.kind === 'ai-function' && o.surface?.kind === 'ai-function' && o.surface.name === opts.functionName;
  return true;
}

function summarise(owner: string, dryRun: boolean, changes: ReconcileChange[]): ReconcileReport {
  const count = (a: ReconcileChange['action']) => changes.filter(c => c.action === a).length;
  return {
    owner, dryRun, changes,
    created: count('created'), updated: count('updated'), adopted: count('adopted'),
    delisted: count('delisted'), unchanged: count('unchanged'), skipped: count('skipped'), warnings: count('warning'),
  };
}

type OutcomeRow = Pick<ReconcileChange, 'label' | 'kind' | 'offeringId'>;
/** What a door answers about the listings a source write produced: the report, sorted the way an owner reads it. */
export type ExchangeOutcome =
  | { known: true; listed: Array<OutcomeRow & Pick<ReconcileChange, 'unit' | 'currency'> & { change: ReconcileChange['action'] }>;
      delisted: OutcomeRow[]; skipped: Array<Pick<ReconcileChange, 'label' | 'kind' | 'message'> & { reason: string }>;
      warnings: Array<OutcomeRow & Pick<ReconcileChange, 'reason' | 'message' | 'otherListing' | 'odpsField'>> }
  | { known: false; note: string };

/**
 * The `exchange` block of a publish answer. `ask` is the request that reproduces the report, named when
 * the report did not come back (the projection failed, which it logs), so an owner is told where to look
 * instead of reading silence as success.
 */
export function exchangeOutcome(report: ReconcileReport | null, ask: string): ExchangeOutcome {
  if (!report) return { known: false, note: `This write did not report what it did to your EXCHANGE listings. Ask for it: ${ask}` };
  const rows = report.changes;
  const base = (c: ReconcileChange): OutcomeRow => ({ label: c.label, kind: c.kind, offeringId: c.offeringId });
  return {
    known: true,
    listed: rows.filter(c => ['created', 'updated', 'adopted', 'unchanged'].includes(c.action))
      .map(c => ({ ...base(c), unit: c.unit, currency: c.currency, change: c.action })),
    delisted: rows.filter(c => c.action === 'delisted').map(base),
    skipped: rows.filter(c => c.action === 'skipped').map(c => ({ label: c.label, kind: c.kind, reason: c.reason ?? '', ...(c.message ? { message: c.message } : {}) })),
    warnings: rows.filter(c => c.action === 'warning').map(c => ({
      ...base(c), reason: c.reason, message: c.message,
      ...(c.otherListing ? { otherListing: c.otherListing } : {}), ...(c.odpsField ? { odpsField: c.odpsField } : {}),
    })),
  };
}

/**
 * Browsing the market refreshes the CALLER's own projections, but a browse must not pay for a full source
 * scan every time: writes already reconcile eagerly, so this is only a safety net. One pass per owner per
 * window is plenty. In-process (like the node's other read caches) — a restart just re-arms it.
 */
const RECONCILE_WINDOW_MS = 30_000;
const lastReconcile = new Map<string, number>();
export async function reconcileOwnerOfferingsThrottled(storage: Storage, principal: string): Promise<void> {
  // Key the throttle on the OWNER too, so five of one owner's agents browsing do not buy five passes.
  const ownerGhii = ownerGhiiOf(principal);
  const now = Date.now();
  const prev = lastReconcile.get(ownerGhii) ?? 0;
  if (now - prev < RECONCILE_WINDOW_MS) return;
  // Memory audit 2026-08-17: one throttle entry per owner forever otherwise.
  if (lastReconcile.size >= 50_000) lastReconcile.clear();
  lastReconcile.set(ownerGhii, now);
  await reconcileOwnerOfferings(storage, ownerGhii);
}

/**
 * Reconcile after a SOURCE record was written, so pricing a tool in the app-catalog (or via MCP) is on the
 * market when the save returns — no second step, and no race for the caller to lose. Recognises the two
 * memory-backed sources (`apps.{appId}.tools`, `agents.{agent}.offers`); anything else returns immediately,
 * so an ordinary memory write pays nothing. AWAITED on purpose: "I saved the price, is it live?" must have a
 * definite answer, and these keys are written rarely. Never rejects into the caller's response path — a
 * failed projection must not fail the write that triggered it.
 *
 * Returns the scoped report, so the door that wrote the source can say what listed, what was skipped and
 * why. It returned nothing until 2026-09-13, and a tool flagged and priced but skipped for a missing
 * schema then looked exactly like one that listed. Null when the key is not a source, or when the
 * projection failed (logged here).
 */
export async function reconcileAfterSourceWrite(storage: Storage, ownerGaii: string, key: string): Promise<ReconcileReport | null> {
  const app = /^apps\.(.+)\.tools$/.exec(key);
  const offers = /^agents\.(.+)\.offers$/.exec(key);
  if (!app && !offers) return null;
  // An offers doc lives under the AGENT's GAII (`agent#owner@node`); listings belong to the owner GHII.
  const ownerGhii = ownerGhiiOf(ownerGaii);
  const opts = app ? { appId: app[1] } : { agentName: offers![1] };
  // A source write is the authoritative signal — clear the browse throttle so a later read cannot serve a
  // view older than this write.
  lastReconcile.delete(ownerGhii);
  try { return await reconcileOwnerOfferings(storage, ownerGhii, opts); }
  catch (err) {
    logger.warn('reconcileAfterSourceWrite: projection is best-effort: never fail the write that triggered it', { error: String(err) });
    return null;
  }
}

/** Same, for an extension whose actions may carry `commercial.exchange`. Returns the scoped report, or null on failure. */
export async function reconcileAfterExtensionWrite(storage: Storage, ownerName: string, nodeId: string, extName: string): Promise<ReconcileReport | null> {
  const ownerGhii = `${ownerName}@${nodeId}`;
  lastReconcile.delete(ownerGhii);
  try { return await reconcileOwnerOfferings(storage, ownerGhii, { extName }); }
  catch (err) { logger.warn('reconcileAfterExtensionWrite: projection is best-effort', { error: String(err) }); return null; }
}

/**
 * Same, for a data package whose pointer carries sale terms (plan D5.1): its listing follows the
 * terms, and a new version with changed schemas mints the next interface version. Null on failure.
 */
export async function reconcileAfterPackageWrite(storage: Storage, ownerGhii: string, packageName: string): Promise<ReconcileReport | null> {
  lastReconcile.delete(ownerGhii);
  try { return await reconcileOwnerOfferings(storage, ownerGhii, { packageName }); }
  catch (err) { logger.warn('reconcileAfterPackageWrite: projection is best-effort', { error: String(err) }); return null; }
}

/**
 * Same, for an AI function after it is made, changed, shown, hidden or removed: a sold function's
 * listing follows its price and its row, and a function no longer sold is delisted. Null on failure.
 */
export async function reconcileAfterFunctionWrite(storage: Storage, ownerGhii: string, functionName: string): Promise<ReconcileReport | null> {
  lastReconcile.delete(ownerGhii);
  try { return await reconcileOwnerOfferings(storage, ownerGhii, { functionName }); }
  catch (err) { logger.warn('reconcileAfterFunctionWrite: projection is best-effort', { error: String(err) }); return null; }
}

// Every new pointer of a package on sale (a new version, a changed audience) reconciles its listing.
onLatestWritten(async (storage, ownerGhii, name, pointer) => {
  if (pointer.exchange) await reconcileAfterPackageWrite(storage, ownerGhii, name);
});

// The migration of hand-authored listings (TARGET-050 slice 3) is services/exchange/projection-migrate.ts.
