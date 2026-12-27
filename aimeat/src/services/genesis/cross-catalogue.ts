/**
 * @file src/services/genesis/cross-catalogue.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The entries of GET /v1/federation/cross-catalogue: this node's federable services and
 *   actions, the actions of its linked nodes, what its genesis peers listed, and the linked nodes'
 *   service summaries. Moved out of routes/federation-genesis.ts, which answers with it.
 *
 *   AN ENTRY IS LISTED BY ITS OWN NODE ONCE. A genesis peer also lists what its federation's members
 *   offer. When this node gets such an entry from the node itself, or it is this node's own, the
 *   relayed one is left out. Entries of a peer that is suspended, removed or no longer linked are not
 *   listed, and with cross-federation switched off no genesis entry is.
 *
 *   ONE BAD ENTRY COSTS ITSELF. Everything from another node is data that node chose; an entry this code
 *   cannot read is left out and logged, and the rest of the list is answered.
 * @structure CrossCatalogueFilters · crossCatalogueEntries(deps, filters)
 * @version-history
 *   v1.0.0 — 2026-12-23 — Moved from the route, with this node's own actions, the rules above and a guard
 *     per entry (security review portion 48).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../federation.js';
import type { ServiceSummary } from '../../utils/service-summary.js';
import { actionPricingFromPeer, presentActionPricing } from '../catalogue/action-pacing.js';
import { matchesActionKeyword, matchesGenesisKeyword, matchesKeyword, matchesLocation } from '../federation/helpers.js';
import { isPeerAction, peerActionSource } from '../federation/peer-actions.js';
import { logger } from '../../utils/logger.js';
import { GENESIS_CACHE_OWNER } from './memory-cache.js';
import { isGenesisCatalogueRow } from './catalogue-entries.js';
import { federableCatalogue } from './sync.js';

type Entry = Record<string, unknown>;

export interface CrossCatalogueDeps {
  config: AimeatConfig;
  storage: Storage;
  peers: ReadonlyMap<string, PeerInfo>;
  networkDirectory?: ReadonlyMap<string, ServiceSummary>;
}

export interface CrossCatalogueFilters {
  serviceType?: string;
  location?: string;
  keyword?: string;
  /** 'local' | 'federated' | 'genesis' | 'network'; absent is all of them. */
  source?: string;
}

/** One entry's address: the node that offers it and its id there, whoever listed it. */
function address(node: unknown, id: unknown): string {
  const n = String(node ?? '');
  const raw = String(id ?? '');
  return `${n}\u0000${raw.startsWith(`${n}:`) ? raw.slice(n.length + 1) : raw}`;
}

/** Run `add` for one item of another node's data; an item it cannot read is left out and logged. */
function guarded(what: string, from: string, add: () => void): void {
  try {
    add();
  } catch (err) {
    logger.warn('cross-catalogue: one entry was left out', { what, from, error: String(err) });
  }
}

export async function crossCatalogueEntries(deps: CrossCatalogueDeps, filters: CrossCatalogueFilters): Promise<Entry[]> {
  const { config, storage } = deps;
  const { serviceType, source } = filters;
  // Read once, before any entry: a filter that is no text fails the call here, and is not one logged failure
  // per entry of the guards below. The route refuses a parameter given twice before it calls (singleQuery).
  const location = filters.location?.toLowerCase();
  const keyword = filters.keyword?.toLowerCase();
  const wants = (section: string): boolean => !source || source === section;
  const local: Entry[] = [];
  const federated: Entry[] = [];

  if (wants('local')) {
    // A public federable CSM only: this list answers anyone, and a private, members or organism CSM
    // answers as a missing one to a caller it refuses (csm/csm-service.ts ruling 2). The actions are the
    // ones the push sends a genesis peer, so a peer that pulls this list finds them here too.
    const own = await federableCatalogue(storage);
    for (const csm of own.csms) {
      if (serviceType && csm.serviceType !== serviceType) continue;
      if (keyword && !matchesKeyword(csm, keyword)) continue;
      local.push({
        type: 'csm', id: csm.name, name: csm.name, service_type: csm.serviceType,
        source_node: config.nodeId, source_type: 'local', federated: true,
      });
    }
    for (const action of own.actions) {
      if (serviceType && action.category !== serviceType) continue;
      if (keyword && !matchesActionKeyword(action, keyword)) continue;
      local.push({
        type: 'action', id: action.id, provider_gaii: action.providerGaii, display_name: action.displayName,
        description: action.description, category: action.category, source_node: config.nodeId, source_type: 'local',
        pricing: presentActionPricing(action.pricing), tags: action.tags, semantic: action.semantic, federated: true,
      });
    }
  }

  if (wants('federated')) {
    for (const action of await storage.listActions(serviceType ? { category: serviceType } : undefined)) {
      // A copy in its de-peering grace (`expiring:`) is not listed, as before.
      if (!isPeerAction(action) || !action.tags.some(t => t.startsWith('federated:'))) continue;
      const from = peerActionSource(action) ?? '';
      guarded('federated action', from, () => {
        if (keyword && !matchesActionKeyword(action, keyword)) return;
        federated.push({
          type: 'action', id: action.id, display_name: action.displayName, description: action.description,
          category: action.category, source_node: from, source_type: 'federated',
          pricing: presentActionPricing(action.pricing), tags: action.tags, semantic: action.semantic,
        });
      });
    }
  }

  const network = wants('network') ? networkEntries(deps, filters) : [];
  const genesis = wants('genesis') && config.crossFederationEnabled
    ? await genesisEntries(deps, { serviceType, location, keyword }, [...federated, ...network]) : [];
  return [...local, ...federated, ...genesis, ...network];
}

/** What the active genesis peers listed, each entry once. `listedHere` are the entries this answer
 *  already has from the nodes that offer them. */
async function genesisEntries(deps: CrossCatalogueDeps, filters: CrossCatalogueFilters, listedHere: Entry[]): Promise<Entry[]> {
  const { config, storage } = deps;
  const { serviceType, location, keyword } = filters;
  const active = new Set((await storage.listGenesisPeers({ status: 'active' })).map(p => p.genesisNodeId));
  if (active.size === 0) return [];

  const rows = (await storage.listMemory(GENESIS_CACHE_OWNER, { prefix: 'genesis:' }))
    // Catalogue entries only: not the operator's subscription records, and not cached answers to a local
    // reader's genesis memory read, which this public listing would hand to anyone (secaudit2026oct31w2 round 10).
    .filter(isGenesisCatalogueRow)
    .map(mem => ({ mem, val: (mem.value && typeof mem.value === 'object' ? mem.value : {}) as Entry }))
    .filter(({ val }) => active.has(String(val.source_genesis)))
    .map(r => ({ ...r, from: String(r.val.source_genesis), node: r.val.sourceNode ?? r.val.source_node }));
  const isOwn = (r: { from: string; node: unknown }): boolean => r.node === undefined || r.node === r.from;

  const known = new Set(listedHere.map(e => address(e.source_node, e.id)));
  for (const r of rows) if (isOwn(r)) known.add(address(r.from, r.val.id ?? r.val.name));

  const out: Entry[] = [];
  for (const r of rows) {
    guarded('genesis entry', r.from, () => {
      const { mem, val } = r;
      if (!isOwn(r)) {
        const at = address(r.node, val.id ?? val.name);
        if (r.node === config.nodeId || known.has(at)) return;
        known.add(at);
      }
      if (serviceType && val.service_type !== serviceType && val.category !== serviceType) return;
      if (keyword && !matchesGenesisKeyword(val, keyword)) return;
      if (location && !matchesLocation(val, location)) return;
      // The stored value goes underneath: until 2026-09-08 it was spread over the fields set here, so
      // `id` was the REMOTE entry's id and two federations sending the same id were indistinguishable
      // (e2e-genesis-federation). The remote id survives as remote_id.
      out.push({
        ...val,
        ...(val.pricing ? { pricing: presentActionPricing(actionPricingFromPeer(val.pricing)) } : {}),
        type: val.type ?? 'genesis_entry',
        id: mem.key,
        remote_id: val.id,
        source_type: 'genesis',
        source_genesis: val.source_genesis,
        source_node: r.node,
        fetched_at: val.fetched_at,
      });
    });
  }
  return out;
}

/** The service summaries of the linked nodes. A node that left keeps no entries here, though the
 *  heartbeat may not have cleared its summary yet. */
function networkEntries(deps: CrossCatalogueDeps, filters: CrossCatalogueFilters): Entry[] {
  const { serviceType, keyword } = filters;
  const has = (name: unknown): boolean => !keyword || String(name ?? '').toLowerCase().includes(keyword.toLowerCase());
  const out: Entry[] = [];
  for (const [nodeId, summary] of deps.networkDirectory ?? []) {
    const peer = deps.peers.get(nodeId);
    if (!peer || peer.status === 'depeering') continue;
    const from = { source_node: nodeId, source_type: 'network' };
    guarded('service summary', nodeId, () => {
      for (const action of summary.actions) {
        if (serviceType && action.category !== serviceType) continue;
        if (has(action.displayName)) out.push({ type: 'action', id: action.id, name: action.displayName, category: action.category, ...from, provider_gaii: action.providerGaii });
      }
      for (const agent of summary.agents) {
        if (has(agent.displayName)) out.push({ type: 'agent', id: agent.gaii, name: agent.displayName || agent.gaii, ...from });
      }
      for (const board of summary.boards) {
        if (has(board.name)) out.push({ type: 'board', id: board.id, name: board.name, ...from });
      }
      for (const csm of summary.csms) {
        if (serviceType && csm.serviceType !== serviceType) continue;
        if (has(csm.name)) out.push({ type: 'csm', id: csm.name, name: csm.name, service_type: csm.serviceType, ...from });
      }
    });
  }
  return out;
}
