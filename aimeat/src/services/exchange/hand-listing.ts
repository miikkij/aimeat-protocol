/**
 * @file src/services/exchange/hand-listing.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A listing on EXCHANGE that a seller writes by hand (POST /v1/exchange/offerings): an extension
 *   action, a tool of an app, or work one of the account's agents performs. Each kind reads its own source,
 *   and they are stored in one place, `keep`, which asks what the three kinds had asked separately
 *   or not at all:
 *
 *   - THE DATA INTERMEDIATION SETTING, for every kind. A tool that returns data was listed by hand on a server
 *     that does not offer it, because only the extension action asked (security review portion 36, C7).
 *   - ONE LISTING FOR ONE PRODUCT. Listing the same product again changes the listing and keeps its id; it
 *     made a second listing, and buyers accepted the cheaper of the two (C11). The key is the projection's
 *     (./projection.ts offeringKey): the kind, the product, the unit and the currency.
 *   - THE SELLER IS THE ACCOUNT. A listing an agent makes is its owner's, so the money it earns is in the
 *     books the owner reads (F-be69762e83).
 *   - SIZE AND NUMBER (./market-limits.ts, F-53a5663534).
 * @structure HandListingBody · listByHand(deps, caller, body) → HandListing · keep · the three sources: appToolDraft,
 *   agentWorkDraft, extActionDraft · writtenPacing · usageTermsIn · provenanceIn · odpsIn
 * @usage
 *   const out = await listByHand({ storage, config }, { owner, principal }, body);
 *   if (!out.ok) → out.status, out.code, out.message, out.details
 * @version-history
 *   2026-12-27 — A tool of an app that was removed with its package is not listed (409 APP_REMOVED).
 *   2026-12-27 — With moderation.hide_closed_content a tool of an app the operator hid is not listed (409 APP_HIDDEN;
 *     consumer accounts phase 5).
 *   2026-12-26 — A tool of an app only its owner opens is not listed (409 APP_OWNER_ONLY).
 *   2026-12-26 — A new ODPS address that is not http or https is refused (INVALID_ODPS); one the listing has stays.
 *   2026-12-25 — writtenPacing refuses price_morsels without asking the node's version.
 *   2026-12-24 — Usage terms may also say publish, commercial and ai_training (content reuse).
 *   v1.0.0 — 2026-12-22 — Moved out of routes/exchange-market.ts, with the four rules above (security review
 *     portion 36: C7, C11, F-be69762e83, F-53a5663534, F-48e59af98a).
 */
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { MORSEL_PRICE_FIELDS_REMOVED_IN } from '../../config/pacing.js';
import { AppToolsDocSchema, appToolsKey, toolMoneyPrices, toolsOfRemovedApp } from '../../models/app-tool-schemas.js';
import { ProvenanceSchema, OdpsExtrasSchema, odpsAddressesNotWeb, odpsAddressWords, type Provenance, type OdpsExtras } from '../../models/odps-schemas.js';
import { TOLL_MORSELS_MAX } from '../../models/offer-schemas.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { ensureInterfaceVersion } from '../app-record/tool-interfaces.js';
import { ownerOnlyAppsAmong, appClosureOf } from '../app-access/access.js';
import { resolveToolManifestId } from '../app-tools-record/manifest-read.js';
import { findExtension } from '../component-address/address.js';
import { offeringDeliversData } from '../data-intermediation-rule/contract.js';
import { dataListingRefusal } from '../data-intermediation-rule/gate.js';
import { closedContentHidden } from '../../storage/withheld-state.js';
import {
  type Offering, type ActionCommercial, type OfferingPlan, type UsageTerms,
  agentWorkCoordinate, appToolCoordinate, listAllOfferings, moveOffering, newOfferingId, putOffering,
  resolveActionPricing, resolveExtActionPricing,
} from './market.js';
import { MARKET_LIMITS, listingMoney, listingPlans, overLimit } from './market-limits.js';
import { proposeDeliversData } from './datapackage.js';
import { ODPS_VERSION } from './odps.js';
import { offeringKey } from './projection.js';
import { hasSchema, listingTerms, statedUses } from './internal/source-terms.js';

type Deps = { storage: Storage; config: AimeatConfig };
type Body = Record<string, unknown>;

/** A name in a listing request: text, and no longer than a coordinate can be. What it must name is asked below. */
const listedName = z.string().max(2_000).nullish();
/**
 * The request of a hand listing as the route reads it: an object whose names are text. Every other field is
 * validated by the one that reads it (the plans, the price, the provenance, the ODPS block, the sizes), with
 * the code that says which.
 */
export const HandListingBody = z.looseObject({
  kind: listedName, ext: listedName, action: listedName, app_id: listedName, tool: listedName,
  agent_name: listedName, task_type: listedName,
});
export interface HandListingRefusal { ok: false; status: number; code: string; message: string; details?: Record<string, unknown> }
/** `changed` is true when the product was on the market already and that listing was changed. */
export type HandListing = { ok: true; offering: Offering; changed: boolean } | HandListingRefusal;

const refuse = (status: number, code: string, message: string, details?: Record<string, unknown>): HandListingRefusal =>
  ({ ok: false, status, code, message, ...(details ? { details } : {}) });
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

const USAGE_TERMS_TEXT = 'Say how buyers may use what they get before listing this: whether they can build on it, resell it, and whether they must credit you.';

/** The provider's usage licence (every field optional; what is absent is allowed, with credit). */
function usageTermsIn(v: unknown): UsageTerms | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Body;
  return {
    derivatives: o.derivatives !== false,
    resale: o.resale === true,
    attribution: o.attribution !== false,
    ...statedUses(o),
    note: typeof o.note === 'string' ? o.note : undefined,
  };
}

type Parsed<T> = { ok: true; value: T | null } | { ok: false; message: string };
const issuesText = (issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>, name: string): string =>
  issues.map(i => `${i.path.join('.') || name}: ${i.message}`).join('; ');

/**
 * The provider's provenance attestation. Validated, because it lands in a PUBLIC record and is republished as
 * ODPS. The node stamps `odpsVersion`, so the descriptor always says which ODPS version it follows.
 */
function provenanceIn(v: unknown): Parsed<Provenance> {
  if (v === undefined || v === null) return { ok: true, value: null };
  const parsed = ProvenanceSchema.safeParse(v);
  if (!parsed.success) return { ok: false, message: issuesText(parsed.error.issues, 'provenance') };
  if (!Object.keys(parsed.data).length) return { ok: true, value: null };
  return { ok: true, value: { ...parsed.data, odpsVersion: parsed.data.odpsVersion ?? ODPS_VERSION } };
}

/** The provider's ODPS authoring block: the standard fields the node cannot derive. Its addresses are asked in `keep`, against the listing it changes. */
function odpsIn(v: unknown): Parsed<OdpsExtras> {
  if (v === undefined || v === null) return { ok: true, value: null };
  const parsed = OdpsExtrasSchema.safeParse(v);
  if (!parsed.success) return { ok: false, message: issuesText(parsed.error.issues, 'odps') };
  return { ok: true, value: Object.keys(parsed.data).length ? parsed.data : null };
}

/**
 * The pacing amount a listing write states (ruling decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-
 * arvoa): `toll_morsels`, capped at TOLL_MORSELS_MAX; the node's per-use ceiling still applies when it
 * is charged. A 3.x `price_morsels` above 0 is refused with MORSEL_PRICE_REMOVED. `amount` is null when
 * the write states no pacing amount.
 */
function writtenPacing(b: Body): { ok: true; amount: number | null } | { ok: false; code: string; message: string } {
  if (typeof b.price_morsels === 'number' && Math.floor(b.price_morsels) > 0) {
    return { ok: false, code: 'MORSEL_PRICE_REMOVED',
      message: `price_morsels was removed in ${MORSEL_PRICE_FIELDS_REMOVED_IN}: a morsel is pacing, not a price. Send toll_morsels (the pacing amount per use) and price_money.` };
  }
  const raw = b.toll_morsels;
  if (raw !== undefined && raw !== null && !(typeof raw === 'number' && Number.isInteger(raw) && raw >= 0)) {
    return { ok: false, code: 'INVALID_TOLL', message: 'toll_morsels must be a whole number of morsels, 0 or more' };
  }
  return { ok: true, amount: typeof raw === 'number' ? Math.min(raw, TOLL_MORSELS_MAX) : null };
}

/** What a source gives for its listing: the product, its terms and its own texts. */
type Draft = Omit<Offering, 'offeringId' | 'providerGhii' | 'providerOwner' | 'provenance' | 'odps' | 'tags' | 'state' | 'createdAt' | 'updatedAt'> & {
  /** The surface, when it is pinned only after every rule has passed. */
  pin?: () => Promise<Offering['surface']>;
};
type Drafted = { ok: true; draft: Draft } | HandListingRefusal;

/** A provider app sells one of its tools (cross-app selling, Gap 1). */
async function appToolDraft({ storage }: Deps, owner: string, sellerGhii: string, b: Body): Promise<Drafted> {
  const namedApp = str(b.app_id), toolName = str(b.tool);
  if (!namedApp || !toolName) return refuse(400, 'BAD_REQUEST', 'app_id and tool are required for an app-tool offering');
  // `shop` names the manifest of `shop.html`, as the tool reads do (services/app-tools-record/manifest-read.ts). The
  // manifest is the owner's, whoever asks: a call reads it there, and an agent's own copy sells nothing.
  const appId = await resolveToolManifestId(storage, owner, sellerGhii, namedApp);
  if ((await ownerOnlyAppsAmong(storage, owner, [appId])).has(appId)) {
    return refuse(409, 'APP_OWNER_ONLY', `Only you open the app "${appId}", so nobody else could call its tools. Let more people open the app first (open_to), then list the tool`);
  }
  if (closedContentHidden() && (await appClosureOf(storage, { ownerName: owner, filename: appId }))?.operatorHidden) {
    return refuse(409, 'APP_HIDDEN', `The operator of this server hid the app "${appId}", so its tools cannot be listed. Ask the operator about the app first`);
  }
  const manifestRec = await storage.getMemory(sellerGhii, appToolsKey(appId));
  if (!manifestRec) return refuse(404, 'NOT_FOUND', `App "${appId}" declares no tool manifest (${appToolsKey(appId)}) under your account`);
  if (toolsOfRemovedApp(manifestRec)) {
    return refuse(409, 'APP_REMOVED', `The app "${appId}" was removed from your account, so nobody could call its tools. Publish or restore the app under this name first, then list the tool`);
  }
  const parsed = AppToolsDocSchema.safeParse(manifestRec.value);
  if (!parsed.success) return refuse(422, 'INVALID_TOOL_MANIFEST', `App "${appId}" has a malformed tool manifest: ${parsed.error.message}`);
  const tool = parsed.data.tools.find(t => t.name === toolName);
  if (!tool) return refuse(404, 'NOT_FOUND', `Tool "${toolName}" not found on app "${appId}"`);
  // Synchronous metered calls: the tool MUST be bound to a capability. Unbound (task) tools are agent work
  // (metered per delivered task, Gap 2) and are offered through the agent-work kind.
  if (!tool.action_id) return refuse(400, 'TOOL_UNBOUND', `"${toolName}" is not wired to anything that can run, so it cannot be sold as a metered service yet. Give it an action first.`);
  // LEGIBILITY GATE: input + output schema + usage terms are mandatory to list.
  if (!hasSchema(tool.inputSchema) || !hasSchema(tool.outputSchema)) {
    return refuse(400, 'SCHEMA_REQUIRED',
      `Tool "${appId}/${toolName}" must declare a non-empty inputSchema AND outputSchema before it can be offered on EXCHANGE (a consumer must know what to send and receive)`);
  }
  const usageTerms = usageTermsIn(b.usage_terms);
  if (!usageTerms) return refuse(400, 'USAGE_TERMS_REQUIRED', USAGE_TERMS_TEXT);
  // Authoritative terms from the tool's own manifest: the first money price from `priceMoney` or
  // `pricesMoney` (a tool sold only in `pricesMoney` has a price), and the pacing amount, which reads
  // a 3.x `price.morsels` as pacing. With no money the tool is free and lists on the morsel rail.
  const sold = listingTerms(tool.tollMorsels, tool.price?.morsels ?? 0, toolMoneyPrices(tool));
  const row = sold?.rows[0];
  const commercial: ActionCommercial = {
    tollMorsels: row?.unit === 'morsels' ? row.basePrice : undefined,
    payMoney: row?.unit === 'money' ? { amount: row.basePrice, currency: row.currency ?? 'EUR' } : undefined,
    plans: tool.plans as OfferingPlan[] | undefined,
  };
  const priced = resolveActionPricing(commercial, null);
  if (!priced.ok) return refuse(400, priced.code, `Tool "${appId}/${toolName}": ${priced.message}`);
  const coord = appToolCoordinate(owner, appId, toolName);
  const binding = tool.action_id;
  return { ok: true, draft: {
    kind: 'app-tool', ext: coord.ext, action: coord.action, capabilityBinding: binding, surface: null,
    // Snapshot and pin the interface version (idempotent when unchanged; a schema or binding change makes the next one).
    pin: async () => {
      const iface = await ensureInterfaceVersion(storage, sellerGhii, appId, toolName, {
        inputSchema: tool.inputSchema ?? {}, outputSchema: tool.outputSchema ?? {}, binding,
      });
      return { kind: 'app-tool', ownerName: owner, appId, tool: toolName, ifaceVersion: iface.ifaceVersion };
    },
    title: `${appId} · ${toolName}`, description: tool.description || '',
    unit: priced.unit, basePrice: priced.pricePerCall, currency: priced.currency, plans: commercial.plans ?? [],
    tollMorsels: sold?.tollMorsels ?? null, usageTerms,
    deliversData: typeof b.delivers_data === 'boolean' ? b.delivers_data : tool.deliversData ?? proposeDeliversData('app-tool', tool.outputSchema),
  } };
}

/** A provider AGENT sells a task type it performs (metered per delivered task, Gap 2). */
async function agentWorkDraft({ storage, config }: Deps, owner: string, b: Body): Promise<Drafted> {
  const agentName = str(b.agent_name), taskType = str(b.task_type);
  if (!agentName || !taskType) return refuse(400, 'BAD_REQUEST', 'agent_name and task_type are required for an agent-work offering');
  const agent = await storage.getAgent(`${agentName}#${owner}@${config.nodeId}`);
  if (!agent) return refuse(404, 'NOT_FOUND', `Agent "${agentName}" not found under your account`);
  // Legibility gate: the task interface (what you send / what the agent delivers) + usage terms are mandatory.
  const inputSchema = (b.input_schema && typeof b.input_schema === 'object') ? b.input_schema as Body : {};
  const outputSchema = (b.output_schema && typeof b.output_schema === 'object') ? b.output_schema as Body : {};
  if (!hasSchema(inputSchema) || !hasSchema(outputSchema)) {
    return refuse(400, 'SCHEMA_REQUIRED',
      `Agent-work "${agentName}:${taskType}" must declare a non-empty input_schema AND output_schema (a consumer must know what to send and what the agent delivers)`);
  }
  const usageTerms = usageTermsIn(b.usage_terms);
  if (!usageTerms) return refuse(400, 'USAGE_TERMS_REQUIRED', 'usage_terms is required to list an offering — state { derivatives, resale, attribution, note? }');
  // Terms are authoritative from the provider (set on the listing): an optional per-task money price,
  // the pacing amount per task (`toll_morsels`, plus a 3.x `price_morsels` while it is accepted), and
  // optional plans. With no money the work is free and lists on the morsel rail at its pacing amount.
  const pacing = writtenPacing(b);
  if (!pacing.ok) return refuse(400, pacing.code, pacing.message);
  const priceMoney = listingMoney(b.price_money);
  if (!priceMoney.ok) return refuse(400, 'INVALID_INPUT', priceMoney.message);
  const plans = listingPlans(b.plans);
  if (!plans.ok) return refuse(400, 'INVALID_INPUT', plans.message);
  const commercial: ActionCommercial = {
    tollMorsels: priceMoney.money ? undefined : (pacing.amount ?? undefined), payMoney: priceMoney.money, plans: plans.plans,
  };
  const priced = resolveActionPricing(commercial, null);
  if (!priced.ok) return refuse(400, priced.code, `Agent-work "${agentName}:${taskType}": ${priced.message}`);
  // Who may buy it over A2A with no account here, and the daily limit for one such buyer
  // (services/a2a/offering.ts). Absent: allowed, at the default limit.
  if (b.buyers_without_account !== undefined && typeof b.buyers_without_account !== 'boolean') {
    return refuse(400, 'INVALID_INPUT', 'buyers_without_account is true or false.');
  }
  const perDay = b.per_buyer_daily_limit;
  if (perDay !== undefined && !(Number.isInteger(perDay) && (perDay as number) >= 1 && (perDay as number) <= 1000)) {
    return refuse(400, 'INVALID_INPUT', 'per_buyer_daily_limit is a whole number from 1 to 1000.');
  }
  const coord = agentWorkCoordinate(owner, agentName, taskType);
  return { ok: true, draft: {
    ...(b.buyers_without_account !== undefined ? { buyersWithoutAccount: b.buyers_without_account as boolean } : {}),
    ...(perDay !== undefined ? { perBuyerDailyLimit: perDay as number } : {}),
    kind: 'agent-work', ext: coord.ext, action: coord.action,
    surface: { kind: 'agent-work', ownerName: owner, agentName, taskType },
    title: `${agentName}: ${taskType}`, description: (agent.description || '').slice(0, MARKET_LIMITS.description),
    unit: priced.unit, basePrice: priced.pricePerCall, currency: priced.currency, plans: commercial.plans ?? [],
    // On the morsel rail the pacing amount IS the per-task amount, so the toll beside it is 0.
    tollMorsels: priced.unit === 'money' ? pacing.amount : 0,
    taskSpec: { inputSchema, outputSchema }, usageTerms,
    deliversData: typeof b.delivers_data === 'boolean' ? b.delivers_data : proposeDeliversData('agent-work'),
  } };
}

/** The raw data-service surface: an action of an extension the seller owns. */
async function extActionDraft({ storage }: Deps, owner: string, b: Body): Promise<Drafted> {
  const extAddress = str(b.ext), action = str(b.action);
  if (!extAddress || !action) return refuse(400, 'BAD_REQUEST', 'ext and action are required');
  // The provider's own first (services/component-address/address.ts); the listing keeps the stored name.
  const extRec = await findExtension(storage, extAddress, owner, 'manage');
  if (!extRec) return refuse(404, 'NOT_FOUND', `Extension "${extAddress}" not found`);
  if (extRec.installedBy !== owner) return refuse(403, 'FORBIDDEN', 'Only the extension owner may list it');
  const ext = extRec.name;
  const act = extRec.actions.find(a => a.id === action);
  if (!act) return refuse(404, 'NOT_FOUND', `Action "${action}" not found on "${ext}"`);
  const priced = resolveExtActionPricing(act, null);
  if (!priced.ok) return refuse(400, priced.code, priced.message);
  // LEGIBILITY GATE: the action MUST publish an input AND output schema (so a consumer or agent knows what to
  // send and gets back), and the listing MUST state usage terms (so a consumer knows if they may refine or resell).
  if (!hasSchema(act.inputSchema) || !hasSchema(act.outputSchema)) {
    return refuse(400, 'SCHEMA_REQUIRED',
      `Action "${ext}/${action}" must publish a non-empty input AND output schema before it can be offered on EXCHANGE (a consumer must know what to send and receive)`);
  }
  const usageTerms = usageTermsIn(b.usage_terms);
  if (!usageTerms) return refuse(400, 'USAGE_TERMS_REQUIRED', USAGE_TERMS_TEXT);
  return { ok: true, draft: {
    kind: 'ext-action', surface: null, ext, action, capabilityBinding: `ext:${ext}:${action}`,
    title: `${ext}/${action}`, description: '',
    unit: priced.unit, basePrice: priced.pricePerCall, currency: priced.currency,
    plans: (act.commercial as ActionCommercial | undefined)?.plans ?? [],
    // The action's own toll, so the listing states the pacing a contract on it will carry.
    tollMorsels: priced.tollMorsels, usageTerms,
    // The request's statement, else the action's own, else the node's proposal from its output schema (plan D5.5).
    deliversData: typeof b.delivers_data === 'boolean' ? b.delivers_data
      : (act.commercial as { deliversData?: boolean } | undefined)?.deliversData ?? proposeDeliversData('ext-action', act.outputSchema),
  } };
}

/**
 * The seller's live listing of the same call under ANOTHER kind, or null.
 *
 * `ext:laake-fi:getPackage` was on the marketplace twice: once as the raw ext-action and once as the app-tool
 * bound to it. Two titles, two descriptors, two completeness scores (77% and 31%) for one call, and nothing
 * telling a buyer they were the same thing, or telling the provider that authoring one left the other bare.
 */
function sameCallListed(mine: readonly Offering[], draft: Draft): Offering | null {
  if (!draft.capabilityBinding) return null;
  return mine.find((o) => {
    if (o.state !== 'listed' || o.kind === draft.kind) return false;
    const theirs = o.capabilityBinding || (o.kind === 'ext-action' && o.ext && o.action ? `ext:${o.ext}:${o.action}` : null);
    return theirs === draft.capabilityBinding;
  }) ?? null;
}

/** Store the listing: a new one, or the seller's own of the same product, changed in place. */
async function keep(deps: Deps, owner: string, sellerGhii: string, b: Body, draft: Draft, stated: { provenance: Provenance | null; odps: OdpsExtras | null }): Promise<HandListing> {
  const { storage } = deps;
  const mine = (await listAllOfferings(storage)).filter(o => o.providerOwner === owner);
  const other = sameCallListed(mine, draft);
  if (other) {
    return refuse(409, 'CAPABILITY_ALREADY_LISTED',
      `"${draft.capabilityBinding}" is already on the marketplace as "${other.title}" (${other.offeringId}, ${other.kind}). `
      + 'One capability, one listing: a second one splits the description, the usage terms and the '
      + 'ODPS descriptor across two records that have to be kept in step, and a buyer cannot tell '
      + 'they are the same call. Take that listing down first, or sell this capability through it.');
  }
  const key = offeringKey(draft);
  const same = mine.filter(o => offeringKey(o) === key);
  const live = same.filter(o => o.state === 'listed');
  const projected = live.find(o => o.auto);
  if (projected) {
    return refuse(409, 'SOURCE_MANAGED',
      `This product is on the market already as "${projected.title}" (${projected.offeringId}), and that listing comes from its source, ${projected.ext}. `
      + 'Change the price and the texts there, and the listing follows.', { offering_id: projected.offeringId });
  }
  const was = live[0] ?? same[0] ?? null;
  // An address the listing has from before stays; a new one is http or https.
  const notWeb = odpsAddressesNotWeb(stated.odps, was?.odps).map(a => `odps.${a.field}`);
  if (notWeb.length) return refuse(400, 'INVALID_ODPS', `odps is malformed — ${odpsAddressWords(notWeb)}`);
  // Whether it delivers data decides on every kind. A listing of data reaches everyone, so on a node that runs
  // no data intermediation service it is refused before anything is written (plan D7.1). One that is listed
  // as such already stays and may be changed, as in the projection.
  if (!(was?.state === 'listed' && offeringDeliversData(was))) {
    const no = await dataListingRefusal(deps, { providerOwner: owner, kind: draft.kind, deliversData: draft.deliversData });
    if (no) return refuse(no.status, no.code, no.message, { setting: 'AIMEAT_DATA_INTERMEDIATION' });
  }
  if (!live.length && mine.filter(o => o.state === 'listed' && !o.auto).length >= MARKET_LIMITS.listingsPerAccount) {
    return refuse(409, 'TOO_MANY_LISTINGS', `You have ${MARKET_LIMITS.listingsPerAccount} listings by hand on the market, which is the limit. Take one down that you do not need, or let the source list it.`);
  }

  const { pin, ...product } = draft;
  const now = new Date().toISOString();
  const surface = pin ? await pin() : product.surface;
  // What describes a live listing stays when the request does not name it; its price and terms are always the
  // request's. A listing that was taken down and comes back keeps its id only.
  const shown = live[0] ?? null;
  const text = (field: 'title' | 'description'): string => str(b[field]) || (b[field] === undefined ? shown?.[field] : '') || product[field];
  const offering: Offering = {
    ...product, surface,
    ...(product.buyersWithoutAccount === undefined && shown?.buyersWithoutAccount !== undefined ? { buyersWithoutAccount: shown.buyersWithoutAccount } : {}),
    ...(product.perBuyerDailyLimit === undefined && shown?.perBuyerDailyLimit !== undefined ? { perBuyerDailyLimit: shown.perBuyerDailyLimit } : {}),
    offeringId: was?.offeringId ?? newOfferingId(), providerGhii: sellerGhii, providerOwner: owner,
    title: text('title'), description: text('description'),
    provenance: b.provenance === undefined ? shown?.provenance ?? null : stated.provenance,
    odps: b.odps === undefined ? shown?.odps ?? null : stated.odps,
    tags: Array.isArray(b.tags) ? (b.tags as unknown[]).filter((t): t is string => typeof t === 'string') : shown?.tags ?? [],
    state: 'listed', createdAt: was?.createdAt ?? now, updatedAt: now,
  };
  if (was && was.providerGhii !== sellerGhii) await moveOffering(storage, was.providerGhii, offering);
  else await putOffering(storage, offering);
  // A second listing of this product from before 2026-12-22 goes down with the change; contracts made on it stay.
  for (const o of live) if (o.offeringId !== offering.offeringId) await putOffering(storage, { ...o, state: 'delisted', updatedAt: now });
  return { ok: true, offering, changed: live.length > 0 };
}

/**
 * List one product of the caller's account, or change its listing. Pricing is authoritative from the source;
 * agent work has none beside the listing, so its price is the request's.
 */
export async function listByHand(deps: Deps, caller: {
  /** The caller's account name and resolved identity: the owner in person, an agent or an app of theirs. */
  owner: string; principal: string;
}, b: Body): Promise<HandListing> {
  // Provenance and the ODPS authoring block are validated once, before any kind: both are provider
  // promises that get republished as an ODPS document, so a malformed one fails the listing with a reason.
  const provenance = provenanceIn(b.provenance);
  if (!provenance.ok) return refuse(400, 'INVALID_PROVENANCE', `provenance is malformed — ${provenance.message}`);
  const odps = odpsIn(b.odps);
  if (!odps.ok) return refuse(400, 'INVALID_ODPS', `odps is malformed — ${odps.message}`);
  const over = overLimit([
    { name: 'title', value: b.title, max: MARKET_LIMITS.title },
    { name: 'description', value: b.description, max: MARKET_LIMITS.description },
    { name: 'tags', value: b.tags, maxEntries: MARKET_LIMITS.tags, maxEach: MARKET_LIMITS.tag },
    { name: 'usage_terms.note', value: (b.usage_terms as Body | null | undefined)?.note, max: MARKET_LIMITS.note },
    { name: 'task_type', value: b.task_type, max: MARKET_LIMITS.name },
    { name: 'input_schema', value: b.input_schema, maxBytes: MARKET_LIMITS.schemaBytes },
    { name: 'output_schema', value: b.output_schema, maxBytes: MARKET_LIMITS.schemaBytes },
  ]);
  if (over) return refuse(400, 'TOO_LARGE', over);

  const sellerGhii = ownerGhiiOf(caller.principal);
  const drafted = b.kind === 'app-tool' ? await appToolDraft(deps, caller.owner, sellerGhii, b)
    : b.kind === 'agent-work' ? await agentWorkDraft(deps, caller.owner, b)
      : await extActionDraft(deps, caller.owner, b);
  if (!drafted.ok) return drafted;
  return keep(deps, caller.owner, sellerGhii, b, drafted.draft, { provenance: provenance.value, odps: odps.value });
}
