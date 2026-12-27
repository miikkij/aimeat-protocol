/**
 * @file src/services/overview/internal/overview-sources.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The counted parts of the overview, each read once for the whole account: calls per
 *   agent, opens per app, calls on the owner's offerings, writes per workspace, and what the owner
 *   offers. services/overview/overview-read.ts puts them together.
 *
 *   EVERY READ IS PINNED TO THE OWNER. The usage cuts are read with the owner in `ownerGhii` or, for
 *   what others used of theirs, in `counterpartyGhii`. One cut names no person, `call.app`, which is
 *   keyed by app only; it is read node-wide and cut to the owner's own app ids here, before anything
 *   leaves this module, because the usage store has no prefix filter on the app id and a read per app
 *   would be 227 reads for one account on aimeat.io.
 *
 *   WRITES PER WORKSPACE COME FROM THE KEYS, NOT THE VALUES. storage.listKeyActivity returns the key,
 *   the writer and the time of each record changed since an instant, never its value, so an account
 *   in 43 organisms costs 43 small reads. The writer of an organism record is the identity it is
 *   stored under, which is how a write by one of the owner's agents is told from anybody else's;
 *   writes by other people are counted, never named.
 *   A WORKSPACE THE READER MAY NOT READ GIVES NO COUNT. dropUnreadable takes its writes and its times
 *   out, by the one workspace read rule (decideWorkspaceRead), so its item is its name only, as the
 *   workspace summary shows it.
 * @structure usageByActor · appUse · providerUse · workspaceActivity · organismsOf · dropUnreadable · ownOfferings · OwnOffering
 * @usage const calls = await usageByActor(storage, ownerGhii, fromDay, toDay);
 * @version-history
 *   2026-12-26 — organismsOf and dropUnreadable: the organisms that admit the reader, and no write
 *     counts of a workspace the reader may not read (security review, F-6a098e3305 and F-2a3bcb0c06).
 *   2026-12-22 — appPlaces moved to services/data-map-record/app-places.ts, which the links between apps and
 *     data products read too.
 *   2026-12-17 — appUse keeps the newest day's write time (lastAt) beside the day.
 *   v1.2.0 — 2026-12-16 — ownOfferings sums the calls from other servers per offering (`fromServers`, federation phase A.4).
 *   v1.1.3 — 2026-12-07 — The offerings lane passes the node's content access (ownPublicManifests).
 *   v1.1.2 — 2026-11-20 — The app file of a data map or a tool manifest comes from htmlFilenameOf.
 *   v1.1.1 — 2026-11-20 — The data-map id comes from services/app-record/app-ref.ts (appDataMapId) instead
 *     of a regex of this file's own; no change in behaviour.
 *   v1.1.0 — 2026-11-09 — appPlaces reads only `apps.` keys (it uses apps.<id>.datamap alone).
 *     ownOfferings reads every agent's offers document in one query
 *     (getMemoryByKeysAnyOwner, kept only under its own agent): two queries per agent before, 162 at 79.
 *   v1.0.0 — 2026-10-31 — Initial (wish-kokonaiskuva-koneet-agentit-sovellukset-tieto-ja-tarjoukset-).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { AgentRecord } from '../../../storage/types/identity.js';
import type { OrganismRecord } from '../../../storage/types/organisms-federation.js';
import { decideWorkspaceRead, managesByMembership } from '../../access-guard.js';
import { organismsAdmitting } from '../../place/agent-access.js';
import { isGEAI } from '../../../utils/gaii.js';
import { queryUsageRollupLive } from '../../usage/usage-read.js';
import { ownPublicManifests } from '../../../commerce/app-tool-catalog.js';
import { isToolPriced } from '../../../models/app-tool-schemas.js';
import { offersKeyFor } from '../../agent/offers-write.js';
import { listOfferings, appToolCoordinate } from '../../exchange/market.js';
import { listEntitlementsByProvider } from '../../metered/entitlements.js';
import { logger } from '../../../utils/logger.js';
import { appDataMapId, htmlFilenameOf } from '../../app-record/app-ref.js';
import type { UseFrom } from '../../federation/member-act/use-from.js';

/** The most records one organism's activity read returns; a busier organism counts what fits. */
const ACTIVITY_ROWS_PER_ORGANISM = 5_000;

/** The day an ISO instant falls on, as the usage roll-up names its day buckets. */
export const dayOf = (iso: string): string => iso.slice(0, 10);

/** Calls each of the owner's principals made in the period: `call.actor`, keyed by the owner. */
export async function usageByActor(storage: Storage, ownerGhii: string, fromDay: string, toDay: string): Promise<Map<string, number>> {
  const rows = await queryUsageRollupLive(storage, { cut: 'call.actor', grain: 'day', from: fromDay, to: toDay, ownerGhii }, 'call');
  const out = new Map<string, number>();
  for (const r of rows) {
    if (!r.actorGaii) continue;
    out.set(r.actorGaii, (out.get(r.actorGaii) ?? 0) + r.calls);
  }
  return out;
}

/** Opens and tool calls of one app: in the period, and the last day it saw any in the 30-day window. */
/** An app's opens in the period, and its newest open: the day, and the time that day's count was last written. */
export interface AppUse { range: number; lastDay: string | null; lastAt: string | null }

/**
 * Use of the owner's own apps, by filename. `call.app` is keyed by app id (`<owner>/<filename>`) and
 * names nobody, so the node-wide read is cut to the owner's prefix here (see the header).
 */
export async function appUse(storage: Storage, ownerName: string, windowFromDay: string, sinceDay: string, toDay: string): Promise<Map<string, AppUse>> {
  const rows = await queryUsageRollupLive(storage, { cut: 'call.app', grain: 'day', from: windowFromDay, to: toDay }, 'call');
  const prefix = `${ownerName}/`;
  const out = new Map<string, AppUse>();
  for (const r of rows) {
    if (!r.appId || !r.appId.startsWith(prefix)) continue;
    const filename = r.appId.slice(prefix.length);
    const cur = out.get(filename) ?? { range: 0, lastDay: null, lastAt: null };
    if (r.bucket >= sinceDay) cur.range += r.calls;
    if (r.calls > 0 && (!cur.lastDay || r.bucket > cur.lastDay)) { cur.lastDay = r.bucket; cur.lastAt = r.updatedAt ?? null; }
    else if (r.calls > 0 && r.bucket === cur.lastDay && r.updatedAt && (!cur.lastAt || r.updatedAt > cur.lastAt)) cur.lastAt = r.updatedAt;
    out.set(filename, cur);
  }
  return out;
}

/** Calls other people made on what this owner provides, by metered coordinate (`<ext>/<action>`). */
export async function providerUse(storage: Storage, ownerGhii: string, fromDay: string, toDay: string): Promise<Map<string, number>> {
  const rows = await queryUsageRollupLive(storage, { cut: 'call.provider.coordinate', grain: 'day', from: fromDay, to: toDay, counterpartyGhii: ownerGhii }, 'call');
  const out = new Map<string, number>();
  for (const r of rows) {
    if (!r.coordinate) continue;
    out.set(r.coordinate, (out.get(r.coordinate) ?? 0) + r.calls);
  }
  return out;
}

/** Writes into one workspace: in the period, the newest write in the window, and by which writer. */
export interface WorkspaceActivity {
  range: number;
  last: string | null;
  /** Writes in the period by each writer identity (GHII or GAII). */
  byWriter: Map<string, number>;
}

/** Writes into an organism's workspaces, keyed by workspace id, plus the organism's newest write. */
export interface OrganismActivity {
  last: string | null;
  workspaces: Map<string, WorkspaceActivity>;
  truncated: boolean;
  /** The newest write outside every workspace, and the newest of any kind in each: what `last` is made of. */
  lastOutside: string | null;
  lastIn: Map<string, string>;
}

/**
 * Writes per workspace for each organism, from the record keys changed since `windowFrom`
 * (`organism.<org>.w.<ws>.<rest>`). A key outside a workspace (the organism's registry, its meta)
 * moves the organism's `last` and no workspace.
 */
export async function workspaceActivity(
  storage: Storage, organismIds: string[], windowFromIso: string, sinceIso: string,
): Promise<Map<string, OrganismActivity>> {
  const out = new Map<string, OrganismActivity>();
  await Promise.all(organismIds.map(async (orgId) => {
    const root = `organism.${orgId}.`;
    const act: OrganismActivity = { last: null, workspaces: new Map(), truncated: false, lastOutside: null, lastIn: new Map() };
    try {
      const rows = await storage.listKeyActivity(root, windowFromIso, ACTIVITY_ROWS_PER_ORGANISM);
      act.truncated = rows.length >= ACTIVITY_ROWS_PER_ORGANISM;
      for (const r of rows) {
        if (!act.last || r.updatedAt > act.last) act.last = r.updatedAt;
        const rest = r.key.slice(root.length);
        const [wsId, area] = rest.startsWith('w.') ? rest.slice(2).split('.') : [];
        if (!wsId) {
          if (!act.lastOutside || r.updatedAt > act.lastOutside) act.lastOutside = r.updatedAt;
          continue;
        }
        if (r.updatedAt > (act.lastIn.get(wsId) ?? '')) act.lastIn.set(wsId, r.updatedAt);
        // The workspace's own description (`<root>.meta.manifest`, its readme) is not a record or a
        // document someone wrote into it; it moves the organism's `last` and nothing else.
        if (area === 'meta') continue;
        const w = act.workspaces.get(wsId) ?? { range: 0, last: null, byWriter: new Map<string, number>() };
        if (!w.last || r.updatedAt > w.last) w.last = r.updatedAt;
        if (r.updatedAt >= sinceIso) {
          w.range += 1;
          w.byWriter.set(r.ownerGaii, (w.byWriter.get(r.ownerGaii) ?? 0) + 1);
        }
        act.workspaces.set(wsId, w);
      }
    } catch (err) {
      logger.warn('overview: workspace activity read failed', { orgId, error: String(err) });
    }
    out.set(orgId, act);
  }));
  return out;
}

/** Who reads the counts: the account, and the principal that asks in its name. */
export interface ActivityReader { owner: string; principal: string; sub: string }

/** The organisms named by `ids` that admit the reader, by id: one read, and one more for a member list that is behind. */
export async function organismsOf(storage: Storage, reader: ActivityReader, ids: ReadonlySet<string>): Promise<Map<string, OrganismRecord>> {
  if (!ids.size) return new Map();
  const found = (await storage.listOrganisms({ member: reader.owner })).filter(o => ids.has(o.id));
  for (const id of ids) {
    if (found.some(o => o.id === id)) continue;
    const o = await storage.getOrganism(id);
    if (o) found.push(o);
  }
  return new Map(organismsAdmitting(found, reader.principal).map(o => [o.id, o]));
}

/**
 * Take out what was written in workspaces the reader may not read: their counts, their writers and
 * their part of the organism's newest write. A manager of the organism reads every workspace in it, so
 * only the workspaces of other organisms are asked about, and of those only the ones with a write.
 */
export async function dropUnreadable(
  deps: { storage: Storage; config: AimeatConfig }, reader: ActivityReader, organisms: Map<string, OrganismRecord>, activity: Map<string, OrganismActivity>,
): Promise<Map<string, OrganismActivity>> {
  const memberships = await deps.storage.listMembershipsByGhii(reader.owner);
  // An ecosystem app reads only the data areas its person granted, whatever its person manages.
  const manages = new Set(isGEAI(reader.principal) ? [] : memberships.filter(managesByMembership).map(m => m.organismId));
  await Promise.all([...activity].map(async ([orgId, act]) => {
    if (manages.has(orgId)) return;
    const organism = organisms.get(orgId);
    for (const wsId of [...act.lastIn.keys()]) {
      const may = organism && (await decideWorkspaceRead(deps.storage, deps.config, organism, reader.sub, reader.owner, reader.principal, wsId)).canRead;
      if (may) continue;
      act.workspaces.delete(wsId);
      act.lastIn.delete(wsId);
    }
    act.last = [act.lastOutside, ...act.lastIn.values()].reduce<string | null>((a, b) => (b && (!a || b > a) ? b : a), null);
  }));
  return activity;
}

/** One offering of the owner's, before it is shaped as an overview item. */
export interface OwnOffering {
  kind: 'app-tools' | 'agent-offer';
  /** The app's filename, or the agent's name. */
  source: string;
  /** For an agent offer: the offer's id. */
  offerId?: string;
  name: string;
  tools: number;
  freeTools: number;
  pricedTools: number;
  capability: boolean;
  exchange: boolean;
  contracts: number;
  /** Calls by others in the period, from the metered coordinates. */
  calls: number;
  /** Of those, the calls that came from other servers, per server with its networks (federation phase A.4). */
  fromServers?: Array<{ node: string; networks: string[]; calls: number }>;
}

/**
 * What the owner offers: each app's public tool manifest as one item (every tool in it is a
 * capability on the node), and each agent offer (a capability when public). EXCHANGE listings and
 * their contracts come from the marketplace's own records.
 */
export async function ownOfferings(
  deps: { storage: Storage; config: AimeatConfig }, ownerName: string, ownerGhii: string, agents: AgentRecord[], callsByCoordinate: Map<string, number>,
  fromByCoordinate: Map<string, Map<string, UseFrom>> = new Map(),
): Promise<OwnOffering[]> {
  const { storage } = deps;
  const out: OwnOffering[] = [];
  const [manifests, listings, entitlements] = await Promise.all([
    ownPublicManifests(storage, ownerGhii, deps.config),
    listOfferings(storage).then(all => all.filter(o => o.providerGhii === ownerGhii))
      .catch((err) => { logger.warn('overview: EXCHANGE listings read failed', { error: String(err) }); return []; }),
    listEntitlementsByProvider(storage, ownerGhii)
      .catch((err) => { logger.warn('overview: contracts read failed', { error: String(err) }); return []; }),
  ]);
  const contractsOn = (ext: string, action?: string) =>
    entitlements.filter(e => e.ext === ext && (action === undefined || e.action === action)).length;
  const listedExt = new Set(listings.map(o => o.ext));

  for (const { appId, tools } of manifests) {
    if (tools.length === 0) continue;
    const filename = htmlFilenameOf(appId);
    const ext = appToolCoordinate(ownerName, appId, '').ext;
    let priced = 0;
    let calls = 0;
    const from = new Map<string, UseFrom>();
    for (const t of tools) {
      if (isToolPriced(t)) priced += 1;
      calls += callsByCoordinate.get(`${ext}/${t.name}`) ?? 0;
      for (const [node, u] of fromByCoordinate.get(`${ext}/${t.name}`) ?? []) {
        const was = from.get(node) ?? { calls: 0, networks: [] };
        from.set(node, { calls: was.calls + u.calls, networks: [...new Set([...was.networks, ...u.networks])].sort() });
      }
    }
    out.push({
      kind: 'app-tools', source: filename, name: appDataMapId(filename),
      tools: tools.length, freeTools: tools.length - priced, pricedTools: priced,
      capability: true,
      exchange: listedExt.has(ext) || tools.some(t => (t as { exchange?: boolean }).exchange === true && isToolPriced(t)),
      contracts: contractsOn(ext), calls,
      ...(from.size ? { fromServers: [...from].map(([node, u]) => ({ node, networks: u.networks, calls: u.calls })).sort((a, b) => b.calls - a.calls) } : {}),
    });
  }

  // Every agent's offers document in ONE read: loadAgentOffers per agent resolved the agent and read
  // its record, two queries each (162 at 79 agents). These agents are the owner's own already, and a
  // record is kept only under its own agent's identity, as that read did.
  let docs = new Map<string, unknown>();
  try {
    const keys = [...new Set(agents.map(a => offersKeyFor(a.name)))];
    const recs = keys.length ? await storage.getMemoryByKeysAnyOwner(keys) : [];
    docs = new Map(recs.map(r => [`${r.ownerGaii}\n${r.key}`, r.value]));
  } catch (err) {
    logger.warn('overview: agent offers read failed', { error: String(err) });
  }
  for (const a of agents) {
    const doc = docs.get(`${a.gaii}\n${offersKeyFor(a.name)}`) as { offers?: unknown[] } | undefined;
    for (const offer of doc?.offers ?? []) {
      const o = offer as { id: string; title: string; visibility?: string; exchange?: boolean; priceMoney?: { amount?: number } | null };
      const priced = !!o.priceMoney?.amount;
      const ext = `agentwork:${ownerName}/${a.name}`;
      out.push({
        kind: 'agent-offer', source: a.name, offerId: o.id, name: o.title,
        tools: 1, freeTools: priced ? 0 : 1, pricedTools: priced ? 1 : 0,
        capability: o.visibility === 'public',
        exchange: o.exchange === true || listedExt.has(ext),
        contracts: contractsOn(ext, o.id), calls: callsByCoordinate.get(`${ext}/${o.id}`) ?? 0,
      });
    }
  }
  return out;
}
