/**
 * @file src/config/monitoring.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may read the node's statistics (/v1/stats) and its metrics, and whether each is on.
 *   Its own file because config.ts is at the line ceiling.
 * @structure MonitoringConfig · monitoringDefaults()
 * @usage const config = { ...monitoringDefaults(), ... };
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from config.ts unchanged.
 */
type ReadAccess = 'public' | 'authenticated' | 'operator';

/** Declared here, not picked from AimeatConfig, so this file imports no config type (config/decide.ts gives the reason). */
interface MonitoringConfig {
  statsEnabled: boolean;
  statsAccess: ReadAccess;
  metricsEnabled: boolean;
  metricsAccess: ReadAccess;
}

export const monitoringDefaults = (): MonitoringConfig => ({
  statsEnabled: process.env.AIMEAT_STATS_ENABLED !== 'false',
  statsAccess: (process.env.AIMEAT_STATS_ACCESS as ReadAccess) ?? 'public',
  metricsEnabled: process.env.AIMEAT_METRICS_ENABLED === 'true',
  metricsAccess: (process.env.AIMEAT_METRICS_ACCESS as ReadAccess) ?? 'operator',
});
