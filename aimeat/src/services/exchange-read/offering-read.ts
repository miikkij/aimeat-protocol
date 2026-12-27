/**
 * @file src/services/exchange-read/offering-read.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two reads of the EXCHANGE supply side, written once for every surface: browsing the
 *   listed offerings and the full detail of one offering. GET /v1/exchange/offerings and
 *   aimeat_exchange_offerings call browseOfferings; GET /v1/exchange/offerings/:id and
 *   aimeat_exchange_offering_get call offeringDetail; the ODPS projection reads offeringContext. Each was
 *   written twice before, and REST changes did not reach the MCP copy: a browse by `ext` alone listed
 *   the whole market there, and an agent-work or data-package offering answered the extension call
 *   recipe and no `money_mode` (security review portion 17, coherence C1 and C2).
 * @structure offeringContext · offeringDetail · takenDownOffering · offeringFor · browseOfferings · OfferingContext · OfferingBrowse
 * @usage
 *   const page = await browseOfferings({ storage, config }, { reconcileFor: gaii, ext, action, q, stats });
 *   const detail = await offeringDetail({ storage, config }, offering);
 * @version-history
 *   v1.3.0 — 2026-12-27 — The browse and the detail leave out what the public does not see: a closed seller, a
 *     hidden app, an agent decided against (./shown.ts). The seller and a contract holder read it (consumer accounts phase 5).
 *   v1.2.0 — 2026-12-24 — The browse and the detail read a data package's freshness when they are asked
 *     (./listing-freshness.ts); the listing keeps no copy.
 *   v1.1.0 — 2026-12-22 — offeringFor: a listing that was taken down is read by its seller and its buyers only,
 *     and others read that it is no longer for sale (takenDownOffering, F-a7382e6fd6). The browse answers a
 *     page, the caller's own listings with `mine`, and the statistics from one read of the contracts
 *     (F-53a5663534, F-9f5e00e0ad).
 *   v1.0.0 — 2026-12-16 — Moved out of routes/exchange-market.ts (offeringContext, the detail body, the
 *     browse), so aimeat_exchange_offerings and aimeat_exchange_offering_get answer what their REST
 *     twins answer (security review portion 17, coherence C1, C2).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { sellerMoneyMode } from '../../commerce/seller-money-mode.js';
import { localAccountName, ownerGhiiOf } from '../../utils/gaii.js';
import { readContractForCall, readGrantForCall } from '../metered/entitlements.js';
import { madeByEarlierHolder } from '../metered/holder.js';
import {
  type Offering, extActionDeclaredToll, getOfferingWithMeta, listOfferings, filterOfferings, presentOffering,
  offeringTollMorsels,
} from '../exchange/market.js';
import { pageOf, type Page } from '../exchange/market-limits.js';
import { offeringStats, offeringStatsOf } from '../exchange/offering-stats.js';
import { offeringShown, shownOfferings } from '../exchange/shown.js';
import { ODPS_VERSION } from '../exchange/odps.js';
import { reconcileOwnerOfferingsThrottled } from '../exchange/projection.js';
import { packageIfaceApp, DATAPACKAGE_ACTION } from '../datapackage-record/contract-hashes.js';
import { offeringExtAction } from './internal/offering-action.js';
import { withListingFreshness } from './listing-freshness.js';
import { getInterfaceVersion } from '../app-record/tool-interfaces.js';
import { addressSegment } from '../component-address/address.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** The decision and integration context of one offering, shared by the detail and the ODPS projection. */
export interface OfferingContext {
  capability: Record<string, unknown> | null;
  iface: { inputSchema?: Record<string, unknown>; outputSchema?: Record<string, unknown> } | null;
  callRecipe: Record<string, unknown> & { method: string; url: string; mcp?: string; note?: string };
  stats: Awaited<ReturnType<typeof offeringStats>>;
  /** The provider's declared pacing burn, read live from the source (null = the node's default). */
  tollMorsels: number | null;
}

/**
 * The full decision + integration context for one offering: the capability's I/O SCHEMA, the CALL RECIPE
 * (the contract IS the access — you call as yourself, no API key) and the usage STATS. Shared by the JSON
 * detail and the ODPS projection, so the two can never describe the same offering differently.
 */
export async function offeringContext(storage: Storage, o: Offering): Promise<OfferingContext> {
  const stats = await offeringStats(storage, o);
  // The listing is the source for app-tool and agent-work (the provider authored it there); a raw ext
  // action is read live from the extension below, the same way its price is.
  const tollMorsels = o.tollMorsels ?? null;

  // app-tool: the capability schema is the PINNED interface snapshot; the call goes to the WebMCP invoke
  // endpoint (the accepted contract meters it). This is the freeze made visible — the version is explicit.
  if (o.kind === 'app-tool' && o.surface && o.surface.kind === 'app-tool') {
    const s = o.surface;
    const iface = await getInterfaceVersion(storage, o.providerGhii, s.appId, s.tool, s.ifaceVersion);
    return {
      capability: iface ? {
        kind: 'app-tool', app: `${s.ownerName}/${s.appId}`, tool: s.tool, iface_version: s.ifaceVersion,
        input_schema: iface.inputSchema, output_schema: iface.outputSchema,
      } : null,
      iface: iface ? { inputSchema: iface.inputSchema, outputSchema: iface.outputSchema } : null,
      callRecipe: {
        method: 'POST',
        url: `/v1/apps/${encodeURIComponent(s.ownerName)}/${encodeURIComponent(s.appId)}/webmcp/tools/${encodeURIComponent(s.tool)}`,
        auth: 'Your own AIMEAT token — the accepted contract (metered entitlement) authorises the call; no separate API key is issued.',
        note: `Each call is metered + charged to your budget at the provider price. The contract is pinned to interface v${s.ifaceVersion}; the provider may ship newer app versions without breaking your integration.`,
        body: '{ "input": { … } }',
      },
      stats, tollMorsels,
    };
  }

  // agent-work: the "capability" is the task interface; the call recipe is "start work → agent delivers".
  if (o.kind === 'agent-work' && o.surface && o.surface.kind === 'agent-work') {
    const s = o.surface;
    return {
      capability: o.taskSpec ? { kind: 'agent-work', agent: `${s.ownerName}/${s.agentName}`, task_type: s.taskType,
        input_schema: o.taskSpec.inputSchema, output_schema: o.taskSpec.outputSchema } : null,
      iface: o.taskSpec ? { inputSchema: o.taskSpec.inputSchema, outputSchema: o.taskSpec.outputSchema } : null,
      callRecipe: {
        method: 'POST', url: '/v1/exchange/work',
        body: `{ "offering_id": "${o.offeringId}", "input": { … } }`,
        auth: 'Your own AIMEAT token — the accepted contract authorises starting work; no separate API key.',
        note: `Async: you START a task, the provider agent (${s.agentName}) DELIVERS, and you are charged the per-task price ON DELIVERY (metered + platform fee against your budget).`,
      },
      stats, tollMorsels,
    };
  }

  // datapackage: the interface is the pinned Table Schemas; the reads are the OData feed, the rows and the
  // CSV, admitted by the contract (an account) or by the named share a purchase made (an outside party).
  if (o.kind === 'datapackage' && o.surface?.kind === 'datapackage') {
    const s = o.surface;
    const iface = await getInterfaceVersion(storage, o.providerGhii, packageIfaceApp(s.packageName), DATAPACKAGE_ACTION, s.ifaceVersion);
    const path = `${encodeURIComponent(s.ownerName)}/${encodeURIComponent(s.packageName)}`;
    return {
      capability: { kind: 'datapackage', package: `pkg:${s.ownerName}/${s.packageName}`, iface_version: s.ifaceVersion, model: s.model,
        ...(iface ? { schemas: iface.outputSchema } : {}), odps_url: `/v1/datapackages/${path}/odps` },
      iface: iface ? { inputSchema: {}, outputSchema: iface.outputSchema } : null,
      callRecipe: {
        method: 'GET', url: `/v1/odata/${path}`,
        rows: `/v1/datapackages/${path}/rows/{resource}`, csv: `/v1/datapackages/${path}/rows/{resource}?format=csv`,
        auth: 'An account reads with its own AIMEAT token and its contract; an outside party with the key of the connection file its purchase gave (HTTP Basic or POST /v1/parties/token).',
        note: `One metered read is one OData entity set, row window or CSV request. The descriptor, the versions and the metadata are not charged. The contract reads the versions with the schemas of interface v${s.ifaceVersion}.`,
        buy: `POST /v1/exchange/offerings/${o.offeringId}/buy`,
      },
      stats, tollMorsels,
    };
  }

  // ext-action: schema comes live from the provider's extension action.
  const act = await offeringExtAction(storage, o);
  return {
    capability: act ? {
      input_schema: act.inputSchema ?? {},
      output_schema: act.outputSchema ?? {},
      toll_morsels: act.tollMorsels ?? 0,
    } : null,
    iface: act ? { inputSchema: (act.inputSchema ?? {}) as Record<string, unknown>, outputSchema: (act.outputSchema ?? {}) as Record<string, unknown> } : null,
    callRecipe: {
      method: 'POST',
      url: `/v1/ext/${addressSegment(o.ext)}/${o.action}`,
      auth: 'Your own AIMEAT token — the accepted contract (metered entitlement) authorises the call; no separate API key is issued.',
      note: 'Each call is metered + charged to your budget at the provider price; the provider’s own upstream keys stay server-side.',
      mcp: `aimeat_extension_invoke { "extension_name": "${o.ext}", "action": "${o.action}", "input": { … } }`,
    },
    stats, tollMorsels: act ? extActionDeclaredToll(act) : null,
  };
}

/**
 * Offering DETAIL — everything a human or agent needs to decide + integrate: the I/O SCHEMA of the
 * underlying capability, the CALL RECIPE, usage terms, provenance, usage STATS, whether money paid now is
 * real, and the pacing each call carries. One call, so the app or agent need not stitch it.
 */
export async function offeringDetail({ storage, config }: Deps, o: Offering): Promise<Record<string, unknown>> {
  const ctx = await offeringContext(storage, o);
  // The payment settings are the account's, also for a listing its agent made (F-be69762e83).
  const psp = (await storage.getMemory(ownerGhiiOf(o.providerGhii), 'commerce.psp'))?.value ?? undefined;
  const [offering] = await withListingFreshness({ storage, config }, [presentOffering(config, o, { declaredToll: ctx.tollMorsels })]);
  return {
    offering,
    capability: ctx.capability, call_recipe: ctx.callRecipe, stats: ctx.stats,
    // Whether money paid to this seller now is real, said before the buyer pays: `test` is a Stripe
    // test key (or the node's test money rail), so a card paid now moves no money; `none` is a seller
    // who cannot take money yet. The listing said "Real money" on a test key until 2026-12-03.
    money_mode: sellerMoneyMode(config, psp),
    // Stated before the contract is signed, because every call is charged it. `source` says who set
    // it: the seller (a toll or a morsel-rail amount they declared), or the node's default.
    pacing: {
      toll_morsels: offeringTollMorsels(config, o, ctx.tollMorsels),
      source: o.unit === 'morsels' || (typeof ctx.tollMorsels === 'number' && ctx.tollMorsels >= 0) ? 'capability' : 'node',
      burn_rate: config.burnRate,
      note: 'Morsels of pacing per call, which bound how fast this can be used. A share burns, the operator '
        + 'keeps its share, and the rest goes to the provider. Pacing is not a price, and calling your own '
        + 'capability is free.',
    },
    odps: { version: ODPS_VERSION, url: `/v1/exchange/offerings/${o.offeringId}/odps.yaml` },
  };
}

/**
 * What everyone else reads of a listing that was taken down: its id and that it is no longer for sale, with no
 * interface, price or use. Null when no offering has the id, and for one the public does not see (./shown.ts):
 * its id says nothing. The detail and aimeat_exchange_offering_get answer it.
 */
export async function takenDownOffering(storage: Storage, id: string): Promise<{ offering: { offeringId: string; state: string } } | null> {
  const found = await getOfferingWithMeta(storage, id);
  if (!found || found.offering.state === 'listed' || !(await offeringShown(storage, found.offering))) return null;
  return { offering: { offeringId: found.offering.offeringId, state: found.offering.state } };
}

/**
 * One offering by its id for `reader` (the resolved identity, null without a session), or null. What is listed
 * and shown (./shown.ts) is everyone's to read. A listing that was taken down or is not shown is read by its
 * seller and by who holds a contract or a grant on the product, because they need its call recipe; it went on
 * showing the interface, the price and the use to everyone who had the id (security review portion 36,
 * F-a7382e6fd6). The detail, the ODPS document and aimeat_exchange_offering_get ask here.
 */
export async function offeringFor(storage: Storage, id: string, reader: string | null): Promise<{ offering: Offering; aiProvenanceId?: string } | null> {
  const found = await getOfferingWithMeta(storage, id);
  if (!found || (found.offering.state === 'listed' && await offeringShown(storage, found.offering))) return found;
  if (!reader) return null;
  const o = found.offering;
  if (localAccountName(reader) === o.providerOwner) return found;
  for (const right of [await readContractForCall(storage, reader, o.ext, o.action), await readGrantForCall(storage, reader, o.ext, o.action)]) {
    if (right && right.state !== 'revoked' && !(await madeByEarlierHolder(storage, right))) return found;
  }
  return null;
}

/** A browse of the listed offerings, as every surface answers it: `count` rows of `total`, and where the next page starts. */
export interface OfferingBrowse { offerings: Array<Record<string, unknown>>; count: number; total: number; next_offset: number | null }

/**
 * Browse the listed offerings, matching a capability or free text, a page at a time. `reconcileFor` is the
 * signed-in caller, whose own projections are brought up to date first; null for an anonymous browse. `mine`
 * keeps the caller's own listings only.
 */
export async function browseOfferings({ storage, config }: Deps, q: {
  reconcileFor: string | null; ext?: string | null; action?: string | null; q?: string | null; stats?: boolean; mine?: boolean; page?: Page;
}): Promise<OfferingBrowse> {
  // Safety net for the source-of-truth model: bring the CALLER's own projections up to date before
  // they read the market (bounded to one owner — a browse never reconciles the whole node).
  if (q.reconcileFor) {
    await reconcileOwnerOfferingsThrottled(storage, q.reconcileFor)
      .catch(err => { logger.warn('offering browse: a stale projection must never break browsing', { error: String(err) }); });
  }
  const ext = q.ext || '', action = q.action || '', text = q.q || '';
  // ANY supplied filter routes to the matcher. Requiring ext AND action together meant `ext` alone
  // fell through to "list everything", which reads as "this provider sells the whole market". A
  // filter the server accepts and drops is worse than one it rejects.
  const found = await shownOfferings(storage, ext || action || text
    ? await filterOfferings(storage, { ext: ext || null, action: action || null, text: text || null })
    : await listOfferings(storage), q.reconcileFor);
  const account = q.mine ? (q.reconcileFor ? localAccountName(q.reconcileFor) : '') : null;
  const { rows, total, nextOffset } = pageOf(account === null ? found : found.filter(o => o.providerOwner === account), q.page);
  // The contracts of the node are read once for the page, not once for each listing (F-9f5e00e0ad).
  const stats = q.stats ? await offeringStatsOf(storage, rows) : null;
  const shown = await withListingFreshness({ storage, config }, rows.map(o => presentOffering(config, o)));
  return {
    offerings: shown.map(o => ({ ...o, ...(stats ? { stats: stats.get(o.offeringId) } : {}) })),
    count: rows.length, total, next_offset: nextOffset,
  };
}
