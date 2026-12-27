/**
 * @file src/services/genesis/peering.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Service managing cross-federation "genesis" peerings — request/approve/suspend/remove
 *   peer records, and compute network-reach statistics. The cross-node catalogue is aggregated by
 *   the route (routes/federation-genesis.ts), not here.
 *
 * @structure
 *   - GenesisPeeringService: interface for the peering lifecycle + stats read
 *   - createGenesisPeeringService(config, storage): implementation enforcing maxGenesisPeers + uniqueness
 *   - crossFederationOff(config) / GenesisPeeringRefused: the refusals
 *   - getNetworkStats: totals peers/organisms/owners/agents and derives networkReach
 *
 * @version-history
 *   2026-12-27 — The public count leaves out the organisms kept from the public (consumer accounts phase 5).
 *   v1.4.0 — 2026-12-24 — getNetworkStats counts the servers and the public organisms for everybody, and the
 *     private organisms, the accounts and the agents for the operator only (Jouni, 2026-12-24). It counts
 *     every organism, not the first page of 20.
 *   v1.3.0 — 2026-12-23 — removePeering removes what this node kept of the peer (removeGenesisPeerRows).
 *     crossFederationOff: the one refusal while cross-federation is switched off, and
 *     GenesisPeeringRefused, a refusal the caller may read (security review portion 48).
 *   v1.2.0 — 2026-10-12 — requestPeering asks peerUrlRefusal: a public node takes an https:// genesis
 *     address only from 4.0.0 (Core 2026-11 FED-13).
 *   v1.1.0 — 2026-09-08 — getCrossCatalogue removed: no caller, the route builds its own aggregate.
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage, GenesisPeerRecord } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { peerUrlRefusal } from '../peer/url-policy.js';
import { removeGenesisPeerRows } from './catalogue-entries.js';

/** A peering request a rule refuses, whose text the caller may read. Any other error is a failure here. */
export class GenesisPeeringRefused extends Error {}

/**
 * The refusal while the operator has cross-federation switched off, or null while it is on. The setting
 * is read when it is asked, so a change of it takes effect at once.
 */
export function crossFederationOff(config: Pick<AimeatConfig, 'crossFederationEnabled'>): { status: 403; code: string; message: string } | null {
  if (config.crossFederationEnabled) return null;
  return {
    status: 403, code: 'CROSS_FEDERATION_OFF',
    message: 'Cross-federation is switched off on this node. Its operator turns it on with the setting cross_federation.enabled.',
  };
}

export interface GenesisPeeringService {
  requestPeering(genesisNodeId: string, genesisUrl: string, publicKey: string): Promise<GenesisPeerRecord>;
  approvePeering(id: string): Promise<GenesisPeerRecord | null>;
  suspendPeering(id: string): Promise<GenesisPeerRecord | null>;
  removePeering(id: string): Promise<boolean>;
  /** `public` (the default) counts the servers and the public organisms only; `operator` counts the private
   *  organisms, the accounts and the agents too. */
  getNetworkStats(view?: 'public' | 'operator'): Promise<Record<string, unknown>>;
}

export function createGenesisPeeringService(config: AimeatConfig, storage: Storage): GenesisPeeringService {
  return {
    async requestPeering(genesisNodeId, genesisUrl, publicKey) {
      // Before anything is read or written: a public node takes an https:// peer address only
      // (Core 2026-11 FED-13, peer-url-policy.ts). The route answers the thrown message.
      const schemeRefusal = peerUrlRefusal(config, genesisUrl);
      if (schemeRefusal) throw new GenesisPeeringRefused(`${schemeRefusal.code}: ${schemeRefusal.message}`);
      const existing = await storage.getGenesisPeerByNodeId(genesisNodeId);
      if (existing) {
        throw new GenesisPeeringRefused('Peering already exists with this node');
      }
      const peers = await storage.listGenesisPeers();
      if (peers.length >= config.maxGenesisPeers) {
        throw new GenesisPeeringRefused('Maximum genesis peers reached');
      }
      const now = new Date().toISOString();
      logger.info(`Genesis peering requested from ${genesisNodeId} at ${genesisUrl}`);
      return storage.createGenesisPeer({
        id: randomUUID(),
        genesisNodeId,
        genesisUrl,
        publicKey,
        status: 'pending',
        lastSyncAt: now,
        catalogueHash: '',
        createdAt: now,
        updatedAt: now,
      });
    },

    async approvePeering(id) {
      return storage.updateGenesisPeer(id, {
        status: 'active',
        updatedAt: new Date().toISOString(),
      });
    },

    async suspendPeering(id) {
      return storage.updateGenesisPeer(id, {
        status: 'suspended',
        updatedAt: new Date().toISOString(),
      });
    },

    async removePeering(id) {
      const peer = await storage.getGenesisPeer(id);
      const removed = await storage.deleteGenesisPeer(id);
      if (removed && peer) {
        // Its catalogue, its people's cached answers and the operator's subscription for it end with the
        // peering; until 2026-12-23 they stayed, listed and obeyed again when a peer of that name came back.
        try {
          const rows = await removeGenesisPeerRows(storage, peer.genesisNodeId);
          logger.info(`Genesis peering with ${peer.genesisNodeId} removed`, { rows });
        } catch (err) {
          logger.warn('removePeering: rows of the removed genesis peer stay until their lifetime ends', { peer: peer.genesisNodeId, error: String(err) });
        }
      }
      return removed;
    },

    async getNetworkStats(view = 'public') {
      const peers = await storage.listGenesisPeers();
      const activePeers = peers.filter(p => p.status === 'active');
      const servers = {
        localNode: config.nodeId,
        totalGenesisPeers: peers.length,
        activeGenesisPeers: activePeers.length,
      };
      const reach = {
        networkReach: activePeers.length + 1, // +1 for self
        lastUpdated: new Date().toISOString(),
      };
      // Every one of them: without perPage the list is one page of 20.
      const every = { perPage: Number.MAX_SAFE_INTEGER };
      if (view === 'public') {
        // The organisms the front page counts too (services/live/node-totals.ts).
        const organisms = await storage.listOrganisms({ ...every, visibility: 'public', archived: 'exclude', leaveOutWithheld: true });
        return { ...servers, localOrganisms: organisms.length, ...reach };
      }
      const organisms = await storage.listOrganisms(every);
      const owners = await storage.listOwners();
      const agents = await storage.listAgents();
      return {
        ...servers, localOrganisms: organisms.length, localOwners: owners.length, localAgents: agents.length, ...reach,
      };
    },
  };
}
