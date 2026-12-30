/**
 * @file src/commerce/app-tool-catalog.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description THE priced-app-tool enumerator (TARGET-034 phase D): one shared scan of every
 *   PUBLIC apps.{appId}.tools manifest on the node, yielding normalized catalog entries every
 *   discovery surface renders from — the ACP product feed, the dedicated GET /v1/commerce/tools
 *   endpoint, and the MCP Server Card's commerce_tools block (inline mode). One scanner means the
 *   surfaces can never drift on gates (public record, priced tool, dotted appIds) or on the sku
 *   grammar "app-tool:<owner>/<appId>:<tool>".
 * @structure PricedAppTool · OwnAppTool · publicManifestTools · listPublicAppTools ·
 *   listPricedAppTools · listOwnAppTools · OWN_TOOLS_CAP · ownPublicManifests · listOwnCallableAppTools ·
 *   OwnerAppToolName · listOwnerAppToolNames · toolPacing · paceFreeToolUse · FreeToolPacing
 * @usage
 *   const tools = await listPricedAppTools(storage, config, 100);
 *   const all = await listPublicAppTools(storage, config, { pricedOnly: false });
 *   const { tools: mine, total } = await listOwnCallableAppTools(storage, config, ownerGhii);
 *   const { byApp, leftOut } = await listOwnerAppToolNames(storage, ownerGhii, config);
 * @version-history
 *   2026-12-30 — A manifest kept under a name without `.html` is left out when the app it stands for is
 *     closed (services/app-record/app-ref.ts closedAppsNamed; security review portion 98).
 *   2026-12-26 — listPublicAppTools takes the reader: an app that opens for some shows its tools to them,
 *     and to anybody else only the tools its owner sells (services/app-rights/tools-manifest-reach.ts).
 *   2026-12-26 — listOwnAppTools: one owner's tools in the catalogue's entry shape, from ownPublicManifests, for
 *     the directory's own scope (security review portion 70, coherence C1). The entry is built in one place.
 *   2026-12-26 — listPublicAppTools leaves out the tools of an app only its owner opens (findClosedApps).
 *   2026-12-25 — PricedAppTool has no `price` field: no 4.x node sends that mirror of `toll_morsels`.
 *   2026-12-25 — paceFreeToolUse takes the capability, whose plain extension name is read for its registrant.
 *   2026-12-17 — paceFreeToolUse records an unpaced call of a free tool in the usage stream, as a paced or a paid
 *     call is recorded, so the provider's Overview counts it: a free tool's calls showed 0 there, from this node
 *     and from other servers alike.
 *   2026-12-16 — paceFreeToolUse notes the use of a member account's forwarded call for the provider's view (federation phase A.4).
 *   2026-12-14 — The owner listings read the manifests in key order (ownPublicManifests): on
 *     PostgreSQL they came in heap order, so a republished manifest moved to the end and was the one
 *     cut at 500, without a word (incident get-v1-commerce-tools-include-own-cuts-an-owner-s-own-app-to).
 *     Both owner listings stop at OWN_TOOLS_CAP (5000) instead of 500 and count what they leave out:
 *     listOwnCallableAppTools answers { tools, total }, listOwnerAppToolNames { byApp, leftOut }.
 *   2026-12-07 — On a closed node a manifest stored at the signed-in level is the public manifest
 *     (services/closed-node-level.ts publicLevelsServed): a public write is stored there, and every
 *     listing and invoke found no tools on such a node. The readers take the node's content access.
 *   2026-11-04 — listPublicAppTools reads the public `apps.*.tools` rows only (key shape and visibility
 *     in SQL), reads their values again only when a manifest changed (publicToolManifestRecords), and
 *     names the operator-hidden apps in one read (now findClosedApps) instead of reading each
 *     manifest's app record with its payload (codebase analysis 2026-11-03, item C7).
 *   2026-10-31 — ownPublicManifests is exported, for the overview's offerings lane (services/overview/internal/overview-sources.ts).
 *   2026-10-25 — listPublicAppTools leaves out the tools of an app the operator hid (operatorHidden),
 *     so discover, the commerce feed and catalog, the .well-known card and the merchant files stop
 *     listing them; a manifest for a file the node does not host is unchanged (secaudit2026oct22).
 *   v1.5.0 — 2026-10-12 — listOwnerAppToolNames(): the names and descriptions of every tool an
 *     owner's own agent can call on the owner's apps, priced ones included, by app. The home's
 *     agent draft reads it (GET /v1/home/agents/choices?include=tools). It and
 *     listOwnCallableAppTools are made from one read of the owner's manifests (ownPublicManifests).
 *   v1.4.0 — 2026-10-11 — A morsel is pacing, never a price (decision-morseli-on-tahdistus-ei-hinta-
 *     tarjouksen-kaksi-arvoa). An entry carries `toll_morsels`; `price` is a deprecated mirror of it
 *     until 4.0.0. The catalog lists every tool offered to other owners (isToolOffered: a money price,
 *     or a pacing amount on a free tool), so a tool that had only a morsel price stays listed as free.
 *     paceFreeToolUse: the one pacing charge for a free tool's use, for the REST invoke route and
 *     its MCP twin.
 *   v1.3.0 — 2026-10-07 — A tool counts as priced by isToolPriced, the invoke route's own test, and
 *     an entry carries every money price (`pricesMoney`, with `priceMoney` its first). A tool sold
 *     only in `pricesMoney` was missing from the feed, this catalog and the MCP card while its
 *     invoke answered 402.
 *   v1.2.0 — 2026-10-07 — listOwnCallableAppTools(): one owner's UNPRICED callable tools, for
 *     GET /v1/commerce/tools?include=own, so an agent reads its own owner's free tools in the same
 *     call as the priced catalog instead of one listing per app. publicManifestTools() is the one
 *     "is this manifest public and well-formed" gate, shared with the WebMCP invoke route, so a
 *     tool this file lists is a tool that route will run.
 *   v1.1.1 — 2026-09-26 — The owner name comes from localAccountName (utils/gaii.ts), which keeps an
 *     identity of another node whole, so it never names the local namesake (secaudit 2026-09, F-1).
 *   v1.1.0 — 2026-08-31 — listPublicAppTools(): the same scan with the price gate made optional, so
 *     the discovery directory can list a FREE published tool too. A free tool is still a thing a
 *     person or an agent can call, and it was invisible everywhere. The commerce surfaces keep
 *     calling listPricedAppTools, which is now the priced-only wrapper — one scanner still, which is
 *     the whole reason this file exists.
 *   v1.0.0 — 2026-07-14 — Extracted from the commerce-acp feed scan + enriched entry shape
 *     (TARGET-034 phase D)
 */
import { createHash } from 'node:crypto';
import type { AimeatConfig } from '../config.js';
import type { Storage, MemoryRecord, CapabilityRecord } from '../storage/interface.js';
import { findExtension } from '../services/component-address/address.js';
import { writtenInCapability } from '../services/component-address/name-context.js';
import type { ContentAccess } from '../config/visibility.js';
import { publicLevelsServed, servedAsPublic } from '../services/closed-node-level.js';
import { cached, TTL } from '../services/cache.js';
import { AppToolsDocSchema, appIdFromToolsKey, isToolForSale, isToolOffered, toolMoneyPrices, toolTollMorsels, type AppTool } from '../models/app-tool-schemas.js';
import { localAccountName, ownerGhiiOf } from '../utils/gaii.js';
import { chargePacing, resolvePacingToll, type PacingCharge } from '../services/metered/settlement.js';
import { commerceFeePercent } from '../services/morsel/marketplace-fee.js';
import { noteMemberUse } from '../services/federation/member-act/money.js';
import { recordUsageCall } from '../services/usage/usage-buffer.js';
import { usageActorOfPrincipal } from '../services/caller-facts.js';
import { appPairKey, appsKeptFrom, type ManifestReader } from '../services/app-rights/tools-manifest-reach.js';
import { closedAppsNamed } from '../services/app-record/app-ref.js';

/** One sellable app-tool as every discovery surface sees it. */
export interface PricedAppTool {
  /** Checkout/feed sku: "app-tool:<owner>/<appId>:<tool>". */
  sku: string;
  /** "ownerName/appId" — the checkout line item's app reference. */
  app: string;
  /** The publishing account, on its own, so a caller does not have to split `app` to get it. */
  ownerName: string;
  /** The published filename this tool belongs to. */
  appId: string;
  /** When the manifest this tool came from was last written. */
  updatedAt: string;
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** 'call' = synchronous capability invoke on completion; 'task' = agent TASK for the seller. */
  fulfillment: 'call' | 'task';
  /** The pacing amount per call, in morsels (toolTollMorsels). Not a price; 0 = unpaced. */
  toll_morsels: number;
  /** Money price in 6-decimal micro-units: the first of `pricesMoney`. */
  priceMoney?: { amount: number; currency: string; scale: 6 };
  /** Every money price, one per currency, `priceMoney` first. Buy in another one with the session `currency`. */
  pricesMoney?: Array<{ amount: number; currency: string; scale: 6 }>;
  /** The WebMCP bridge surfaces for this tool (listing + HTTP invoke; unpaid priced invoke → 402). */
  webmcp: { listing: string; invoke: string };
  /** Ready-made checkout line item — add your `input`, open + complete a session with it. */
  checkout_item: { kind: 'app-tool'; app: string; tool: string };
}

export interface AppToolScanOptions {
  /** Stop after this many entries. */
  cap?: number;
  /**
   * Whether a tool that is not offered to other owners is skipped: one with neither a money price nor
   * a pacing amount (isToolOffered). The commerce surfaces want true (the default). A free tool with a
   * pacing amount is offered and stays listed, without a money price; the feeds that sell only money
   * read `priceMoney`. The directory answers "what can I use here", where every tool counts.
   */
  pricedOnly?: boolean;
  /** Who reads the list. Left out it is a list anybody reads: the app of a tool that opens for some gives only its tools for sale. */
  reader?: ManifestReader;
}

/**
 * One of the caller's own owner's UNPRICED callable tools. Same fields as a priced entry, with
 * `price: null` and no checkout item (there is nothing to buy: the owner's own principals invoke
 * it directly on `webmcp.invoke`), and `own: true` to say so.
 */
export type OwnAppTool = Omit<PricedAppTool, 'price' | 'priceMoney' | 'pricesMoney' | 'checkout_item'> & {
  price: null;
  own: true;
};

/**
 * The tools of a stored apps.{appId}.tools record when it is PUBLIC and well-formed, else null.
 * The one gate for "may this manifest be served": the WebMCP listing and invoke route read through
 * it as well as this catalog, so a tool listed here is a tool that route will run, and a private
 * manifest reads exactly like an absent one everywhere.
 */
export function publicManifestTools(rec: MemoryRecord | null | undefined, access: { contentAccess?: ContentAccess }): AppTool[] | null {
  // On a closed node the manifest a public write stored at the signed-in level is the public one.
  if (!rec || !servedAsPublic(access, rec.visibility)) return null;
  const parsed = AppToolsDocSchema.safeParse(rec.value);
  return parsed.success ? parsed.data.tools : null;
}

/** The WebMCP listing and invoke URLs of one tool. */
function webmcpUrls(config: AimeatConfig, ownerName: string, appId: string, tool: string) {
  const appPath = `${encodeURIComponent(ownerName)}/${encodeURIComponent(appId)}`;
  return {
    listing: `${config.baseUrl}/v1/apps/${appPath}/webmcp`,
    invoke: `${config.baseUrl}/v1/apps/${appPath}/webmcp/tools/${encodeURIComponent(tool)}`,
  };
}

/** The window of the manifest scan, in rows. */
const MANIFEST_SCAN_ROWS = 2000;
/** A manifest's key is `apps.{appId}.tools` (models/app-tool-schemas.ts appToolsKey). */
const TOOLS_KEY_PREFIX = 'apps.';
const TOOLS_KEY_SUFFIX = '.tools';

/**
 * Every owner's PUBLIC `apps.*.tools` records, in key order, at most MANIFEST_SCAN_ROWS, with values.
 *
 * FILTERED IN SQL. The scan read the first 2 000 `apps.*` rows of every kind and visibility, values
 * included, and kept the public tool manifests; the other `apps.*` records (config, workspaces, agent
 * face) took room in the window, so past about 500 apps a tool left discovery with no error. The
 * key shape and the visibility are now the query, so the window holds only the rows the scan uses.
 * At the node's size today the rows are the same (codebase analysis 2026-11-03, item C7).
 *
 * CACHED BY WHAT IS STORED. Every call reads the rows' addresses, versions and update times without
 * the values; the values are read again only when those changed. Any write to a manifest raises its
 * version, so a change is seen on the next call, by whatever door it was written; nothing has to
 * remember to clear this cache.
 */
async function publicToolManifestRecords(storage: Storage, access: { contentAccess?: ContentAccess }): Promise<MemoryRecord[]> {
  // One scan per level the node serves as public: 'public', and 'members' on a closed node.
  const perLevel = await Promise.all(publicLevelsServed(access).map(async visibility => {
    const opts = { visibility, limit: MANIFEST_SCAN_ROWS };
    // The same rows as the query below, without values: the `apps.*` rows at this level, kept to the key
    // shape `apps.<something>.tools` in the same order (key, then owner), the first MANIFEST_SCAN_ROWS.
    const meta = (await storage.listAllMemoryMeta({ prefix: TOOLS_KEY_PREFIX, visibility })).items
      .filter(r => r.key.endsWith(TOOLS_KEY_SUFFIX) && r.key.length >= TOOLS_KEY_PREFIX.length + TOOLS_KEY_SUFFIX.length)
      .slice(0, MANIFEST_SCAN_ROWS);
    const stamp = createHash('sha256');
    for (const r of meta) stamp.update(`${r.ownerGaii}\u0000${r.key}\u0000${r.version}\u0000${r.updatedAt}\n`);
    return cached(`app-tools:manifests:${visibility}:${stamp.digest('hex')}`, TTL.catalogue,
      () => storage.listAllMemoryByKeyShape(TOOLS_KEY_PREFIX, TOOLS_KEY_SUFFIX, opts));
  }));
  return perLevel.flat();
}

/**
 * Every tool from every PUBLIC apps.{appId}.tools manifest, capped at `cap` entries.
 * appIds are published filenames and nearly always carry dots ("aimeat-pages.html") — the key is
 * matched greedily between the fixed "apps." prefix and ".tools" suffix.
 */
export async function listPublicAppTools(
  storage: Storage,
  config: AimeatConfig,
  opts: AppToolScanOptions = {},
): Promise<PricedAppTool[]> {
  const cap = opts.cap ?? 500;
  const pricedOnly = opts.pricedOnly ?? true;
  const out: PricedAppTool[] = [];
  const items = await publicToolManifestRecords(storage, config);
  const named = items.flatMap(rec => {
    const appId = appIdFromToolsKey(rec.key);
    return appId ? [{ ownerName: localAccountName(rec.ownerGaii), filename: appId }] : [];
  });
  const closed = new Set((await closedAppsNamed(storage, named)).map(a => appPairKey(a.ownerName, a.filename)));
  const kept = await appsKeptFrom(storage, named, opts.reader ?? null);
  for (const rec of items) {
    if (out.length >= cap) break;
    const appId = appIdFromToolsKey(rec.key);
    if (!appId) continue;
    const tools = publicManifestTools(rec, config);
    if (!tools) continue;
    const ownerName = localAccountName(rec.ownerGaii);
    // An app the operator hid is removed from every public surface, and these lists are public
    // surfaces: discover, the commerce feed and catalog, the .well-known card and the merchant files
    // (secaudit2026oct22, app-tool-catalog-ignores-app-hidden-state). A manifest for a file the node
    // does not host has no app record and keeps its listing. An app only its owner opens is on no
    // public surface either. One read names every closed app, by the row getAppByOwnerName reads (the
    // newest version), instead of one whole app record per manifest.
    if (closed.has(appPairKey(ownerName, appId))) continue;
    // An app that opens for some gives the tools its owner sells, and no other, to a reader it does not open for.
    const forSaleOnly = kept.has(appPairKey(ownerName, appId));
    for (const tool of tools) {
      if (out.length >= cap) break;
      if (forSaleOnly && !isToolForSale(tool)) continue;
      // Offered = a money price (isToolPriced, the invoke route's own 402 test, which reads
      // `pricesMoney` too) or a pacing amount on a free tool. A morsel is never a price, so a tool
      // that had only `price.morsels` stays listed as free with that much pacing: nothing disappears.
      if (pricedOnly && !isToolOffered(tool)) continue;
      out.push(pricedEntry(config, ownerName, appId, rec.updatedAt, tool));
    }
  }
  return out;
}

/** One tool of one manifest as the catalogue lists it. */
function pricedEntry(config: AimeatConfig, ownerName: string, appId: string, updatedAt: string, tool: AppTool): PricedAppTool {
  const appRef = `${ownerName}/${appId}`;
  const money = toolMoneyPrices(tool).map((m) => ({ amount: m.amount, currency: m.currency, scale: 6 as const }));
  return {
    sku: `app-tool:${appRef}:${tool.name}`,
    app: appRef,
    ownerName,
    appId,
    updatedAt,
    name: tool.name,
    description: tool.description ?? '',
    inputSchema: tool.inputSchema ?? { type: 'object', properties: {} },
    fulfillment: tool.action_id ? 'call' : 'task',
    toll_morsels: toolTollMorsels(tool),
    ...(money.length ? { priceMoney: money[0], pricesMoney: money } : {}),
    webmcp: webmcpUrls(config, ownerName, appId, tool.name),
    checkout_item: { kind: 'app-tool', app: appRef, tool: tool.name },
  };
}

/**
 * Every tool of one owner's PUBLIC manifests, priced or not, in key order, as listPublicAppTools lists
 * them: what the directory's own scope answers "what tools do my apps have" with. Made from
 * ownPublicManifests, as the other owner listings are, so another account's tools do not push the
 * owner's out of the node-wide list's first 500 (security review portion 70, coherence C1).
 */
export async function listOwnAppTools(storage: Storage, config: AimeatConfig, ownerGhii: string, cap = OWN_TOOLS_CAP): Promise<PricedAppTool[]> {
  const out: PricedAppTool[] = [];
  for (const { appId, ownerName, updatedAt, tools } of await ownPublicManifests(storage, ownerGhii, config)) {
    for (const tool of tools) {
      if (out.length >= cap) return out;
      out.push(pricedEntry(config, ownerName, appId, updatedAt, tool));
    }
  }
  return out;
}

/** One of an owner's public, well-formed tool manifests. */
export interface OwnManifest { appId: string; ownerName: string; updatedAt: string; tools: AppTool[] }

/**
 * The most tools one owner listing answers with. A manifest holds at most 200 tools
 * (AppToolsDocSchema), so this is 25 full manifests; a listing that reaches it says how many it left
 * out. Measured on aimeat.io on 2026-12-14: one account, 54 apps with tools, 500+ callable tools.
 */
export const OWN_TOOLS_CAP = 5000;

/** Byte order of the key, the order a keyspace page uses (COLLATE "C" on PostgreSQL, BINARY on SQLite). */
const byKey = (a: MemoryRecord, b: MemoryRecord) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

/**
 * The public, well-formed tool manifests stored under one owner, in key order. The one read both
 * owner listings below are made from: only the records under `ownerGhii`, the identity the invoke
 * route reads a manifest from, so another owner's tools cannot enter either list.
 *
 * KEY ORDER, NOT THE STORE'S ORDER. listMemory with no page options has no ORDER BY on PostgreSQL,
 * so the rows came in heap order, and a manifest moved to the end each time it was written again.
 * With a cap on the listing, the owner's most recently republished app was the one that fell out,
 * and how many of its tools fell out changed from day to day (incident 2026-12-14, an agent told
 * every morning that a tool of its owner's app did not exist).
 */
export async function ownPublicManifests(storage: Storage, ownerGhii: string, access: { contentAccess?: ContentAccess }): Promise<OwnManifest[]> {
  const out: OwnManifest[] = [];
  const records = (await Promise.all(publicLevelsServed(access)
    .map(visibility => storage.listMemory(ownerGhii, { prefix: 'apps.', visibility })))).flat().sort(byKey);
  for (const rec of records) {
    const appId = appIdFromToolsKey(rec.key);
    if (!appId) continue;
    const tools = publicManifestTools(rec, access);
    if (!tools) continue;
    out.push({ appId, ownerName: localAccountName(rec.ownerGaii), updatedAt: rec.updatedAt, tools });
  }
  return out;
}

/**
 * The UNPRICED callable tools of one owner's PUBLIC manifests: what that owner's own principals
 * (the owner, their agents, their apps) can run directly on the WebMCP invoke route.
 *
 * Reads only the records stored under `ownerGhii`, the identity the invoke route reads the manifest
 * from, so another owner's free tools cannot enter this list whatever their manifests say. A tool
 * with a price in any of its three fields (isToolPriced) is left out: it is in the priced catalog
 * already, and the invoke route would answer 402. A tool with no action_id is left out too: an
 * unpriced task tool has nothing to run, and the invoke route answers 422 for it.
 *
 * `total` counts every such tool, also those past `cap`, so the caller can say how many it left out.
 */
export async function listOwnCallableAppTools(
  storage: Storage,
  config: AimeatConfig,
  ownerGhii: string,
  cap = OWN_TOOLS_CAP,
): Promise<{ tools: OwnAppTool[]; total: number }> {
  const out: OwnAppTool[] = [];
  let total = 0;
  for (const { appId, ownerName, updatedAt, tools } of await ownPublicManifests(storage, ownerGhii, config)) {
    for (const tool of tools) {
      if (isToolOffered(tool) || !tool.action_id) continue;
      total++;
      if (out.length >= cap) continue;
      out.push({
        sku: `app-tool:${ownerName}/${appId}:${tool.name}`,
        app: `${ownerName}/${appId}`,
        ownerName,
        appId,
        updatedAt,
        name: tool.name,
        description: tool.description ?? '',
        inputSchema: tool.inputSchema ?? { type: 'object', properties: {} },
        fulfillment: 'call',
        toll_morsels: 0,
        price: null,
        webmcp: webmcpUrls(config, ownerName, appId, tool.name),
        own: true,
      });
    }
  }
  return { tools: out, total };
}

/** One tool of an owner's app, as a page names it to the person or to a model: no schema, no price. */
export interface OwnerAppToolName {
  name: string;
  /** "app-tool:<owner>/<appId>:<tool>", the address an agent calls the tool by. */
  sku: string;
  /** The tool's own description, cut at OWNER_TOOL_DESCRIPTION_MAX characters. */
  description: string;
}

/** The longest description listOwnerAppToolNames answers with. A manifest allows 10 000 characters. */
export const OWNER_TOOL_DESCRIPTION_MAX = 300;

/**
 * Every tool an agent of this owner can call on the owner's own apps, by app id (the published
 * filename), in the manifest's order: the tools of the owner's PUBLIC manifests that have something
 * to run (`action_id`), priced or not. The owner's own principals run both free on the WebMCP
 * invoke route (services/metered/access.ts answers `free_owner` before any price is asked).
 *
 * A tool with no `action_id` is left out whether or not it has a price. It is fulfilled as a task,
 * and only through a checkout session (commerce/sellable-resolvers.ts); a direct call answers 422
 * TOOL_NOT_INVOKABLE for the owner too (routes/webmcp.ts). The first version of this function
 * listed a priced one as callable, and a draft would have told an agent to call a tool that
 * nothing runs (found in review, 2026-10-12).
 *
 * Reads only the records stored under `ownerGhii`, the same read as listOwnCallableAppTools, so
 * another owner's tools cannot enter. Stops at `cap` tools, and `leftOut` counts the tools past it.
 * Measured on aimeat.io on 2026-10-12: one account, 26 manifests, 157 such tools, 22 of them priced.
 */
export async function listOwnerAppToolNames(
  storage: Storage,
  ownerGhii: string,
  access: { contentAccess?: ContentAccess },
  cap = OWN_TOOLS_CAP,
): Promise<{ byApp: Map<string, OwnerAppToolName[]>; leftOut: number }> {
  const out = new Map<string, OwnerAppToolName[]>();
  let count = 0;
  let leftOut = 0;
  for (const { appId, ownerName, tools } of await ownPublicManifests(storage, ownerGhii, access)) {
    const named: OwnerAppToolName[] = [];
    const appRef = `${ownerName}/${appId}`;
    for (const tool of tools) {
      if (!tool.action_id) continue;
      if (count >= cap) { leftOut++; continue; }
      named.push({
        name: tool.name,
        sku: `app-tool:${appRef}:${tool.name}`,
        description: (tool.description ?? '').trim().slice(0, OWNER_TOOL_DESCRIPTION_MAX),
      });
      count++;
    }
    if (named.length > 0) out.set(appId, named);
  }
  return { byApp: out, leftOut };
}

/**
 * The pacing one use of a FREE tool is charged on an invoke route, in morsels: what the tool declares
 * (toolTollMorsels, which reads a deprecated `price.morsels` as pacing) within the node's per-use
 * ceiling. 0 when the tool declares none; the raw paywall then paces the action as it always did.
 */
export function toolPacing(config: AimeatConfig, tool: AppTool): number {
  const declared = toolTollMorsels(tool);
  return declared > 0 ? resolvePacingToll(config, declared) : 0;
}

/**
 * True when the extension action behind a capability (`ext:{name}:{action}`) has its own money price.
 * Once a free tool's pacing is charged, the raw paywall stands down on a `settled` pass so the action
 * is not paced a second time for the same use; an action that sells for money keeps the `unpriced`
 * pass, which still leaves its own price owed (services/extension-access/paywall.ts). A plain name that
 * means the registrant's own `<owner>/<name>` is read as the call reads it when that record carries
 * `nameSince`; one from before is not found here, so what its tools cost stays as it was.
 */
async function actionSellsForMoney(storage: Storage, cap: CapabilityRecord | undefined): Promise<boolean> {
  const m = /^ext:([^:]+):(.+)$/.exec(cap?.source?.ref ?? '');
  if (!cap || !m) return false;
  const meant = await findExtension(storage, m[1]!, writtenInCapability(cap));
  const ext = meant?.nameSince ? meant : await storage.getExtension(m[1]!);
  return !!ext?.actions.find(a => a.id === m[2])?.commercial?.payMoney;
}

/** What paceFreeToolUse decided: run the call (with the pass to mint, and the charge to reverse on failure), or refuse. */
export type FreeToolPacing =
  | { kind: 'run'; pass: 'unpriced' | 'settled'; charge: PacingCharge | null }
  | { kind: 'anonymous'; toll: number }
  | { kind: 'insufficient'; toll: number };

/**
 * Pace one use of a FREE tool (no money price) on an invoke route, for the REST WebMCP route and its
 * MCP twin alike (ruling decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa). Another
 * owner's use is charged the tool's pacing through chargePacing before the call: part burns, the
 * operator keeps the marketplace share, the rest is credited to the app owner. The app owner's own
 * principals use it free. An anonymous caller is refused (`anonymous`), a short balance too
 * (`insufficient`, nothing moved). On `run`, mint an internal pass of `pass` for the call and call
 * `charge.reverse()` when it fails. Whether the action sells for money is asked before the charge, so
 * nothing between the charge and the call can throw.
 */
export async function paceFreeToolUse(args: {
  config: AimeatConfig; storage: Storage; caller: string; anonymous?: boolean;
  ownerName: string; appId: string; tool: AppTool; cap?: CapabilityRecord;
}): Promise<FreeToolPacing> {
  const { config, storage, caller, ownerName, appId, tool } = args;
  const toll = localAccountName(caller) === ownerName ? 0 : toolPacing(config, tool);
  // A forwarded call's use is noted for the provider's view of where its users came from (federation phase A.4).
  const noteUse = () => {
    if (localAccountName(caller) === ownerName) return;
    // The metered coordinate of an app tool (exchange/market.ts appToolCoordinate), written here: importing
    // market.ts from this file closes an import cycle through team-record/action-gate.ts and agent/ties.ts.
    noteMemberUse(caller, `${ownerName}@${config.nodeId}`, `apptool:${ownerName}/${appId}/${tool.name}`);
  };
  if (toll <= 0) {
    noteUse();
    // A free call is use too: the provider's Overview reads its calls from the usage stream, where a paced
    // or paid call is recorded when it is charged (services/metered/access.ts).
    recordUsageCall({
      ownerGhii: ownerGhiiOf(caller), actorGaii: caller, actorKind: usageActorOfPrincipal(caller), surface: 'apptool',
      coordinate: `apptool:${ownerName}/${appId}/${tool.name}`, appId: `${ownerName}/${appId}`,
      counterpartyGhii: `${ownerName}@${config.nodeId}`, outcome: 'ok', reason: 'free',
    });
    return { kind: 'run', pass: 'unpriced', charge: null };
  }
  if (args.anonymous) return { kind: 'anonymous', toll };
  const pass = (await actionSellsForMoney(storage, args.cap)) ? 'unpriced' : 'settled';
  const charge = await chargePacing({
    config, storage, caller, providerGhii: `${ownerName}@${config.nodeId}`, amount: toll,
    label: `apptool:${ownerName}/${appId}:${tool.name}`, feePercent: commerceFeePercent(config),
  });
  if (!charge) return { kind: 'insufficient', toll };
  noteUse();
  return { kind: 'run', pass, charge };
}

/** The priced-only scan the commerce surfaces sell from. Positional `cap` kept for its callers. */
export async function listPricedAppTools(
  storage: Storage,
  config: AimeatConfig,
  cap = 500,
): Promise<PricedAppTool[]> {
  return listPublicAppTools(storage, config, { cap, pricedOnly: true });
}
