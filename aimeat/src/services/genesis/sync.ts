/**
 * @file src/services/genesis/sync.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Genesis Sync Service — periodic catalogue exchange with cross-federation genesis peers
 *   (RFC v1.6 §13.11.7). Fetches peer catalogues, stores entries under a `genesis:{node}:{entry}` prefix,
 *   prunes stale entries, pushes local federable CSMs, and syncs prefix-subscribed memory. All outbound
 *   URLs are SSRF-validated.
 *
 * @structure
 *   - createGenesisSyncService(config, storage): returns { start, stop, syncNow } or null when disabled
 *   - fetchPeerCatalogue(peer): pulls a peer's cross-catalogue (SSRF-guarded)
 *   - GenesisSyncResult: per-run tally (peers checked/updated/failed, entries fetched/stored/removed, hash)
 *   - federableCatalogue(storage): the public federable CSMs and their actions, which the push sends
 *
 * @version-history
 *   2026-12-30 — A subscribed record's value is sent as every other read shows it (shownMemoryValue): a
 *     workspace share without the hash of its password.
 *   2026-12-27 — Nothing of a closed account is sent, and no record a moderator decided against (consumer
 *     accounts phase 5).
 *   2026-12-24 — With a sync interval of more than about two days, the subscribed records are sent every third
 *     day as well, so the copies do not run out (federation/replica-life.ts; Jouni, 2026-12-24).
 *   2026-12-23 — The pulled entries are stored by storePeerEntries (catalogue-entries.ts): one hop, a
 *     maximum per peer. The push sends no peer's copy as this node's own, and a record the subscribed
 *     push sent is taken back from the peer when it is deleted, made private or loses its consent, as a
 *     replica is (security review portion 48).
 *   2026-11-08 — The catalogue push sends a federable CSM only when it is public, and the actions tied to
 *     those (federableCatalogue), as the local cross-catalogue lists them; a private, members or organism
 *     CSM marked federable was sent by name and listed publicly on the genesis peer (secaudit2026nov08b
 *     round 15, push-lists-non-public-federable-csms).
 *   2026-10-31 — syncSubscribedMemory sends a record only when one of its owner's active federation
 *     consents covers its key (federationConsentCovers), as memory replication does, and obeys only the
 *     subscription record the operator's PUT wrote (its tag). A peer's catalogue entry is stored under
 *     genesisPeerKey, which never names the operator's subscription record (secaudit2026oct31w2 round 10).
 *   v1.5.0 — 2026-10-11 — The catalogue push sends an action's pricing as toll_morsels, the pacing
 *     amount, with base_morsels as a deprecated mirror until 4.0.0 (a morsel is pacing, not a price).
 *   v1.4.1 — 2026-10-06 — syncSubscribedMemory signs the seven fields /v1/federation/replicate verifies
 *     (it signed source_genesis too, so every push got 401), sends the delivery proof, and counts only a
 *     push the peer accepted (wish-genesis-subscribed-memory-sync-never-lands).
 *   v1.4.0 — 2026-10-06 — The catalogue push carries a delivery proof: the genesis peer it is for and
 *     the send time (deliveryProof; secaudit 2026-10 last items, D3).
 *   v1.3.0 — 2026-10-05 — Requests to peer nodes go through peerFetch (utils/peer-fetch.ts): no redirect, a time limit, and the answer read under a ceiling (secaudit 2026-10, C6).
 *   v1.2.0 — 2026-09-29 — syncSubscribedMemory sends only what leaveToPeer lets leave (TARGET-082
 *     V4) and logs the keys that stayed behind, with the reason.
 *   v1.1.0 — 2026-09-08 — The stale-entry prune leaves the operator's subscription record and the
 *     memory cache alone (they share the prefix), and stop() clears the initial timer too.
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */

import type { AimeatConfig } from '../../config.js';
import type { Storage, GenesisPeerRecord, CsmRecord, ActionRecord } from '../../storage/interface.js';
import { computeCatalogueHash } from '../../utils/catalogue-hash.js';
import { standingActions } from '../../storage/withheld.js';
import { validateOutboundUrl } from '../../utils/url-validator.js';
import { peerFetch } from '../../utils/peer-fetch.js';
import { sign } from '../../auth/keypair.js';
import { deliveryProof } from '../signed-node-request.js';
import { logger } from '../../utils/logger.js';
import { leaveToPeer } from '../classification/egress.js';
import { presentActionPricing } from '../catalogue/action-pacing.js';
import { federationConsentCovers, noteSentToPeer, recordMark, retractNoLongerEligible, keptFromPeers } from '../memory/replication.js';
import { REPLICA_RENEW_AFTER_MS } from '../federation/replica-life.js';
import { csmShownTo } from '../csm/readers.js';
import { shownMemoryValue } from '../secret/records.js';
import { isPeerAction } from '../federation/peer-actions.js';
import { forgetEndedGenesisPeer, isGenesisCatalogueRow, storePeerEntries } from './catalogue-entries.js';
import { GENESIS_CACHE_OWNER as GENESIS_SYSTEM_GAII, GENESIS_SUBSCRIPTION_TAG, genesisSubscriptionKey } from './memory-cache.js';

export interface GenesisSyncResult {
  peersChecked: number;
  peersUpdated: number;
  peersFailed: number;
  entriesFetched: number;
  entriesStored: number;
  entriesRemoved: number;
  memorySubscriptionsSent: number;
  catalogueHash: string;
  syncedAt: string;
}

export interface GenesisSyncService {
  start(): NodeJS.Timeout;
  stop(): void;
  syncNow(): Promise<GenesisSyncResult>;
}

/**
 * What the catalogue push sends a genesis peer: the CSMs marked federable that are public, and the
 * actions tied to one of them (by category or a `csm:<name>` tag) or tagged `federate:`. The peer
 * stores the push as public genesis entries and lists them to anyone, so a private, members or
 * organism CSM stays out, as it does from the local cross-catalogue and the peer service summary
 * (ruling 2 of 2026-11-07: a CSM the caller may not read answers as a missing one).
 */
export async function federableCatalogue(storage: Storage): Promise<{ csms: CsmRecord[]; actions: ActionRecord[] }> {
  const csms: CsmRecord[] = [];
  for (const c of await storage.listCsms()) if (c.federate === true && await csmShownTo(storage, c, null)) csms.push(c);
  // This node's own actions only: a peer's copy is that peer's to list (peer-actions.ts isPeerAction).
  const actions = standingActions(await storage.listActions()).filter(action => !isPeerAction(action) && (
    csms.some(csm => {
      const def = csm.definition as { service?: { type?: string } };
      return action.category === def?.service?.type || action.tags.includes(`csm:${csm.name}`);
    }) || action.tags.some(t => t.startsWith('federate:'))),
  );
  return { csms, actions };
}

export function createGenesisSyncService(config: AimeatConfig, storage: Storage): GenesisSyncService | null {
  if (!config.crossFederationEnabled) {
    logger.info('Genesis sync disabled');
    return null;
  }

  let intervalTimer: NodeJS.Timeout | null = null;
  let initialTimer: NodeJS.Timeout | null = null;
  let renewalTimer: NodeJS.Timeout | null = null;

  /**
   * Fetch catalogue from a genesis peer's cross-catalogue endpoint.
   */
  async function fetchPeerCatalogue(peer: GenesisPeerRecord): Promise<{
    entries: Array<Record<string, unknown>>;
    catalogueHash?: string;
    error?: string;
  }> {
    try {
      const urlCheck = await validateOutboundUrl(peer.genesisUrl);
      if (!urlCheck.valid) {
        return { entries: [], error: `SSRF blocked: ${urlCheck.reason}` };
      }

      const resp = await peerFetch(`${peer.genesisUrl}/v1/federation/cross-catalogue`, {
        method: 'GET',
        headers: { 'Accept': 'application/json' },
      }, { timeoutMs: config.federationTimeoutMs });
      if (!resp.ok) return { entries: [], error: resp.message };

      if (resp.status < 200 || resp.status >= 300) {
        return { entries: [], error: `HTTP ${resp.status}` };
      }
      if (resp.json === undefined) return { entries: [], error: 'The answer is not JSON.' };

      const body = resp.json as { data?: { entries?: unknown; catalogue_hash?: unknown } } | null;
      const entries = body?.data?.entries ?? [];
      if (!Array.isArray(entries)) return { entries: [], error: 'The entries in the answer are not a list.' };
      const hash = body?.data?.catalogue_hash;

      return {
        entries: entries as Array<Record<string, unknown>>,
        catalogueHash: typeof hash === 'string' ? hash.slice(0, 200) : undefined,
      };
    } catch (err) {
      return {
        entries: [],
        error: err instanceof Error ? err.message : 'unknown error',
      };
    }
  }

  /**
   * Push local federable CSMs to a genesis peer via POST.
   */
  async function pushLocalCatalogue(peer: GenesisPeerRecord): Promise<{ success: boolean; error?: string }> {
    try {
      const urlCheck = await validateOutboundUrl(peer.genesisUrl);
      if (!urlCheck.valid) {
        return { success: false, error: `SSRF blocked: ${urlCheck.reason}` };
      }

      const { csms: federableCsms, actions: federableActions } = await federableCatalogue(storage);

      const catalogueHash = await computeCatalogueHash(storage);

      const payload = {
        source_node: config.nodeId,
        entries: federableActions.map(a => ({
          id: a.id,
          type: 'action',
          provider_gaii: a.providerGaii,
          display_name: a.displayName,
          description: a.description,
          category: a.category,
          // toll_morsels is the pacing amount.
          pricing: presentActionPricing(a.pricing),
          tags: a.tags,
          semantic: a.semantic,
        })),
        csms: federableCsms.map(c => ({
          name: c.name,
          service_type: c.serviceType,
        })),
        catalogue_hash: catalogueHash,
      };

      // Sign the push payload
      const nodeKey = await storage.getNodeKey();
      let pushSignature: string | undefined;
      let delivery: Record<string, string> = {};
      if (nodeKey?.privateKey) {
        pushSignature = await sign(nodeKey.privateKey, JSON.stringify(payload));
        // Nothing signed says when this was sent: the delivery proof does, and names the peer
        // (secaudit 2026-10 last items, D3).
        delivery = await deliveryProof(nodeKey.privateKey, JSON.stringify(payload), peer.genesisNodeId);
      }

      const resp = await peerFetch(`${peer.genesisUrl}/v1/federation/genesis-catalogue-ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, signature: pushSignature, ...delivery }),
      }, { timeoutMs: config.federationTimeoutMs });
      if (!resp.ok) return { success: false, error: resp.message };

      // 404 is acceptable — peer may not support ingest endpoint yet
      if (resp.status === 404) {
        return { success: true }; // graceful degradation
      }

      if (resp.status < 200 || resp.status >= 300) {
        return { success: false, error: `HTTP ${resp.status}: ${resp.text.slice(0, 200)}` };
      }

      return { success: true };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : 'unknown error' };
    }
  }

  /**
   * Store fetched genesis catalogue entries as memory records (catalogue-entries.ts) and remove the
   * ones the peer no longer lists. Returns count of new/updated entries.
   */
  async function storeGenesisEntries(
    peerId: string,
    entries: Array<Record<string, unknown>>,
  ): Promise<{ stored: number; removed: number }> {
    const genesisPrefix = `genesis:${peerId}:`;
    const { stored, keys: incomingKeys } = await storePeerEntries({ config, storage }, peerId, entries, 'pulled');

    // Remove stale entries: keys with this genesis prefix that are no longer in the remote catalogue
    let removed = 0;
    try {
      const existingEntries = await storage.listMemory(GENESIS_SYSTEM_GAII, { prefix: genesisPrefix });
      for (const existing of existingEntries) {
        // Three things share the `genesis:{peer}:` prefix: the catalogue entries this prune is
        // for, the operator's subscription record (PUT .../subscriptions) and the cross-genesis
        // memory cache. Until 2026-09-08 the prune took all three, so a subscription lasted
        // exactly one sync and syncSubscribedMemory, later in the same cycle, never saw one
        // (e2e-genesis-federation).
        if (!isGenesisCatalogueRow(existing)) continue;
        if (!incomingKeys.has(existing.key)) {
          await storage.deleteMemory(GENESIS_SYSTEM_GAII, existing.key);
          removed++;
        }
      }
    } catch (err) {
      // listMemory with prefix may not return results if no entries exist yet
      logger.warn('entryId: continuing after a suppressed failure', { error: String(err) });
    }

    return { stored, removed };
  }

  /**
   * E.3: Sync memory entries matching subscribed prefixes to a genesis peer.
   * Reads `subscribe_memory_prefixes` from peer metadata (stored as memory). What the peer took goes
   * into `confirmed`, so the retraction pass after it asks only about the rest.
   */
  async function syncSubscribedMemory(peer: GenesisPeerRecord, confirmed: Set<string>): Promise<number> {
    // Check if peer has subscribed prefixes (stored in peer metadata)
    const subscriptionKey = genesisSubscriptionKey(peer.genesisNodeId);
    const subscriptionRecord = await storage.getMemory(GENESIS_SYSTEM_GAII, subscriptionKey);

    // Only the record the operator's PUT wrote, which carries its tag. A record a peer's entry
    // overwrote before peer keys were kept apart carries the catalogue's tags and is not obeyed.
    if (!subscriptionRecord || !(subscriptionRecord.tags ?? []).includes(GENESIS_SUBSCRIPTION_TAG)) return 0;

    const subscriptions = subscriptionRecord.value as { prefixes?: string[] };
    if (!subscriptions.prefixes || subscriptions.prefixes.length === 0) return 0;

    let totalSent = 0;

    // Gather all agents' memories matching subscribed prefixes
    const agents = await storage.listAgents();

    for (const prefix of subscriptions.prefixes) {
      for (const agent of agents) {
        if (agent.gaii === GENESIS_SYSTEM_GAII) continue; // skip system agent

        try {
          // Federation-managed entries are not this node's to send on.
          const candidates = (await storage.listMemory(agent.gaii, { prefix, visibility: 'public' })).filter(m =>
            !(m.key.startsWith('replica:') || m.key.startsWith('federated:') ||
              m.key.startsWith('genesis:') || m.key.startsWith('expiring:') ||
              m.key.includes('._conflict_') || keptFromPeers(m.ownerGaii, m.key)));
          // What leaves for the peer is decided by each record's classification (TARGET-082), and
          // what stays behind is logged by key, so a missing record on the peer has a reason here.
          const memories = await leaveToPeer({ storage, config }, candidates, peer.genesisNodeId);
          if (memories.length < candidates.length) {
            const sent = new Set(memories);
            logger.info('genesis sync: classified memory stayed on this node', {
              peer: peer.genesisNodeId, owner: agent.gaii,
              reason: 'its classification may not leave its organism',
              keys: candidates.filter(m => !sent.has(m)).map(m => m.key).slice(0, 20),
            });
          }

          // The owner's federation consent decides what leaves, key by key, as memory replication and
          // the answering side of the genesis read decide it (federationConsentCovers). Asking only
          // whether SOME federation consent existed sent every public key under the operator's prefix
          // (secaudit2026oct31w2 round 10, genesis-sync:subscribed-push-ignores-consent-pattern).
          const consents = memories.length > 0 ? await storage.listConsents(agent.gaii) : [];
          for (const memory of memories) {
            if (!federationConsentCovers(consents, memory.key, peer.genesisNodeId)) continue;

            // Push to peer
            try {
              const urlCheck = await validateOutboundUrl(peer.genesisUrl);
              if (!urlCheck.valid) continue;

              // The seven fields /v1/federation/replicate verifies, in its order, and nothing else:
              // this payload also signed `source_genesis`, which the receiver does not read, so
              // every push was refused with 401 (wish-genesis-subscribed-memory-sync-never-lands).
              const payload = {
                source_node: config.nodeId,
                gaii: agent.gaii,
                key: memory.key,
                value: shownMemoryValue(memory.key, memory.value),
                visibility: memory.visibility,
                version: memory.version,
                timestamp: memory.updatedAt,
              };

              const nodeKey = await storage.getNodeKey();
              let memSig: string | undefined;
              let delivery: Record<string, string> = {};
              if (nodeKey?.privateKey) {
                memSig = await sign(nodeKey.privateKey, JSON.stringify(payload));
                // The timestamp is the record's update time, so the send time and the peer go in
                // the delivery proof, as memory-replication.ts sends it (secaudit 2026-10, D3).
                delivery = await deliveryProof(nodeKey.privateKey, JSON.stringify(payload), peer.genesisNodeId);
              }

              const sent = await peerFetch(`${peer.genesisUrl}/v1/federation/replicate`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ...payload, signature: memSig, ...delivery }),
              }, { timeoutMs: config.federationTimeoutMs });
              if (!sent.ok) throw new Error(sent.message);
              // peerFetch is ok for any answer; a refusal is not a push, and it is counted as one
              // no more.
              if (sent.status < 200 || sent.status >= 300) {
                throw new Error(`the peer refused the replicate (HTTP ${sent.status}): ${sent.text.slice(0, 200)}`);
              }

              totalSent++;
              noteSentToPeer(peer.genesisNodeId, agent.gaii, memory.key);
              confirmed.add(recordMark(agent.gaii, memory.key));
            } catch (err) {
              // Skip individual failures
              logger.warn('syncSubscribedMemory: continuing after a suppressed failure', { error: String(err) });
            }
          }
        } catch (err) {
          // Skip agent on error
          logger.warn('syncSubscribedMemory: continuing after a suppressed failure', { error: String(err) });
        }
      }
    }

    return totalSent;
  }

  /** Send every active peer the records it subscribed to, and nothing else of a round. */
  async function renewSubscribed(): Promise<void> {
    if (!config.crossFederationEnabled) return;
    for (const peer of await storage.listGenesisPeers({ status: 'active' })) await syncSubscribedMemory(peer, new Set());
  }

  /**
   * Main sync cycle — fetches from peers, stores entries, pushes local catalogue.
   */
  async function syncNow(): Promise<GenesisSyncResult> {
    // The operator can turn cross-federation off while the scheduler runs: a round then asks nobody.
    const activePeers = config.crossFederationEnabled ? await storage.listGenesisPeers({ status: 'active' }) : [];
    const catalogueHash = await computeCatalogueHash(storage);
    const now = new Date().toISOString();

    let peersUpdated = 0;
    let peersFailed = 0;
    let totalFetched = 0;
    let totalStored = 0;
    let totalRemoved = 0;
    let totalMemorySubs = 0;

    for (const peer of activePeers) {
      try {
        // 1. Fetch catalogue from peer
        const fetchResult = await fetchPeerCatalogue(peer);

        if (fetchResult.error) {
          logger.warn(`Genesis sync: failed to fetch from ${peer.genesisNodeId}`, {
            error: fetchResult.error,
          });
          peersFailed++;
          continue;
        }

        totalFetched += fetchResult.entries.length;

        // 2. Store fetched entries locally with genesis: prefix
        const storeResult = await storeGenesisEntries(peer.genesisNodeId, fetchResult.entries);
        totalStored += storeResult.stored;
        totalRemoved += storeResult.removed;

        // 3. Push local federable catalogue to peer
        const pushResult = await pushLocalCatalogue(peer);
        if (!pushResult.success) {
          logger.warn(`Genesis sync: failed to push to ${peer.genesisNodeId}`, {
            error: pushResult.error,
          });
        }

        // 4. E.3: Sync subscribed memory prefixes
        const confirmed = new Set<string>();
        const memorySent = await syncSubscribedMemory(peer, confirmed);
        totalMemorySubs += memorySent;

        // What an earlier push sent and may no longer stay there: a deleted record, one made private, a
        // consent that ended, an erased account. Asked also when the subscription itself is gone.
        await retractNoLongerEligible({ nodeId: peer.genesisNodeId, url: peer.genesisUrl }, confirmed, config, storage);

        // 5. Update peer sync metadata
        const kept = await storage.updateGenesisPeer(peer.id, {
          lastSyncAt: now,
          catalogueHash: fetchResult.catalogueHash ?? catalogueHash,
          updatedAt: now,
        });
        // The operator removed the peering while this ran: what step 2 stored goes with it.
        if (!kept) await forgetEndedGenesisPeer(storage, peer.genesisNodeId);
        peersUpdated++;
      } catch (err) {
        peersFailed++;
        logger.warn(`Genesis sync: error syncing with ${peer.genesisNodeId}`, {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    logger.info('Genesis sync completed', {
      peersChecked: activePeers.length,
      peersUpdated,
      peersFailed,
      entriesFetched: totalFetched,
      entriesStored: totalStored,
      entriesRemoved: totalRemoved,
      memorySubscriptionsSent: totalMemorySubs,
    });

    return {
      peersChecked: activePeers.length,
      peersUpdated,
      peersFailed,
      entriesFetched: totalFetched,
      entriesStored: totalStored,
      entriesRemoved: totalRemoved,
      memorySubscriptionsSent: totalMemorySubs,
      catalogueHash,
      syncedAt: now,
    };
  }

  return {
    start() {
      const intervalHours = config.genesisSyncIntervalHours;
      logger.info('Genesis sync scheduler started', { intervalHours });

      // Recurring sync with jitter (±25% to prevent thundering herd)
      const baseMs = intervalHours * 3_600_000;

      function scheduleNext(): void {
        const jitter = baseMs * 0.25 * (Math.random() * 2 - 1);
        const nextMs = Math.max(60_000, baseMs + jitter);
        intervalTimer = setTimeout(() => {
          syncNow().catch(err => {
            logger.error('Genesis sync failed', { error: (err as Error).message });
          }).finally(() => {
            scheduleNext();
          });
        }, nextMs);
      }

      // The records a peer subscribed to are copies there that run out 168 hours after they arrived, and
      // each round sends them again. With an interval that long, they are sent every third day as well
      // (federation/replica-life.ts).
      if (baseMs * 1.25 > REPLICA_RENEW_AFTER_MS) {
        // process-local: a second process renews the same records once more, and the peer keeps one copy of each
        renewalTimer = setInterval(() => {
          renewSubscribed().catch(err => { logger.warn('Genesis memory renewal failed', { error: String(err) }); });
        }, REPLICA_RENEW_AFTER_MS);
      }

      // Initial sync 30s after start (allow server startup to complete). Kept so stop() can clear
      // it: background-jobs.ts discards the returned handle.
      initialTimer = setTimeout(() => {
        syncNow().catch(err => {
          logger.error('Genesis initial sync failed', { error: (err as Error).message });
        });
      }, 30_000);

      scheduleNext();

      return initialTimer;
    },

    stop() {
      if (renewalTimer) {
        clearInterval(renewalTimer);
        renewalTimer = null;
      }
      if (intervalTimer) {
        clearTimeout(intervalTimer);
        intervalTimer = null;
      }
      if (initialTimer) {
        clearTimeout(initialTimer);
        initialTimer = null;
      }
    },

    syncNow,
  };
}
