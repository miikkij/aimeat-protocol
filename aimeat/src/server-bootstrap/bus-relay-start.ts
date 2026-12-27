/**
 * @file src/server-bootstrap/bus-relay-start.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Start the event bus between this node's processes (services/process/bus-relay.ts) with the
 *   registries each process keeps in memory, so a decision the operator made on one process is in
 *   force on all of them within the time a NOTIFY takes, and not at their next restart:
 *     federation peers   `federation`          services/federation/peer-end.ts refreshPeers
 *     internet openings  `internet-openings`   services/internet-opening/opening-registry.ts refreshOpenings
 *     maintenance mode   `maintenance`         services/node/maintenance-cache.ts refresh (the 5 s re-read stays)
 *     stored settings    `config`              services/hooks/settings-reload.ts
 *     AI model catalogue `ai-catalog`          services/ai-catalog/store.ts loadCatalog
 *   Each registry was loaded at boot before this runs. On SQLite (one process per database) it starts
 *   nothing.
 * @structure registryReloads(deps, reloadSettings) · startNodeBusRelay(deps)
 * @usage await startNodeBusRelay({ storage, config, peers, maintenance });   // initializeServices
 *   With several processes per node (node.processes = multiple) each registry also has a stored mark
 *   that a timer compares, so a lost event is made good within REGISTRY_RESYNC_MS.
 * @version-history
 *   v1.1.1 — 2026-12-23 — A peer another process removed leaves nothing this one stored late (security review portion 48).
 *   2026-12-23 — The settings are not marked as read here: the rows the start applied are the ones in use
 *     (config/overrides.ts), and one saved since then is applied at the first reload (security review portion 50, C4).
 *   v1.2.0 — 2026-12-23 — The AI model catalogue: only the process that refreshed it used the new prices
 *     until the others restarted (security review portion 38, F-13df928844).
 *   v1.1.0 — 2026-11-08 — Several processes: registry marks and the resync timer (secaudit2026nov08 round 14).
 *   v1.0.0 — 2026-11-04 — Initial (codebase analysis 2026-11-03, HA stage 2, e2-bus).
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { PeerInfo } from '../services/federation.js';
import type { MaintenanceCache } from '../services/node/maintenance-cache.js';
import { startBusRelay, type RemoteReload } from '../services/process/bus-relay.js';
import { refreshPeers } from '../services/federation/peer-end.js';
import { refreshOpenings } from '../services/internet-opening/opening-registry.js';
import { refreshAppDomains } from '../services/app-domains-record/registry.js';
import { createStoredConfigReload } from '../services/hooks/settings-reload.js';
import { loadCatalog } from '../services/ai-catalog/store.js';
import { singleProcess } from '../services/process-lease.js';
import { logger } from '../utils/logger.js';

export interface BusRelayDeps {
  storage: Storage;
  config: AimeatConfig;
  peers: Map<string, PeerInfo>;
  maintenance: MaintenanceCache;
}

/** The registries this process reads again when another process of the node changed them. */
export function registryReloads(deps: BusRelayDeps, reloadSettings: () => Promise<unknown>): RemoteReload[] {
  const { storage, config, peers, maintenance } = deps;
  return [
    { name: 'federation peers', domains: ['federation'], run: () => refreshPeers({ storage, config, peers }) },
    { name: 'internet openings', domains: ['internet-openings'], run: () => refreshOpenings({ storage, config }) },
    { name: 'app domains', domains: ['app-domains'], run: () => refreshAppDomains({ storage, config }) },
    { name: 'maintenance', domains: ['maintenance'], run: () => maintenance.refresh() },
    { name: 'settings', domains: ['config'], run: async () => { await reloadSettings(); } },
    // A refresh runs in one process (services/ai/catalog/refresh.ts); the others price calls with it too.
    { name: 'AI model catalogue', domains: ['ai-catalog'], run: () => loadCatalog(storage, config) },
  ];
}

/** Start the relay for this node, when its storage has a wire. Never throws: the node runs without it. */
export async function startNodeBusRelay(deps: BusRelayDeps): Promise<void> {
  const { storage, config } = deps;
  if (!storage.busWire) return;
  try {
    const settings = createStoredConfigReload(config, storage);
    const reloads = registryReloads(deps, () => settings.reload());
    // Several processes per node: the registries also carry stored marks a timer compares, so a lost
    // event cannot keep a removed peer or a closed opening in force (services/process/bus-relay.ts).
    await startBusRelay(storage, config.nodeId, reloads, { severalProcesses: !singleProcess(config) });
  } catch (err) {
    logger.error('bus: the event bus between this node\'s processes did not start; this process runs on its own', { error: String(err) });
  }
}
