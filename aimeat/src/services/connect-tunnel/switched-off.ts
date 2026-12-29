/**
 * @file src/services/connect-tunnel/switched-off.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The refusal while no computer can connect to this node, because its operator has the
 *   connector tunnel off (feature-switch/switch.ts). Here, so that services/operator/ can ask it:
 *   feature-switch/ imports operator/ for the operator's own rights.
 * @structure tunnelOff(config)
 * @usage const off = tunnelOff(config); if (off) return off;
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (consumer accounts phase 9).
 */
import type { AimeatConfig } from '../../config.js';
import { featureOff, type FeatureRefusal } from '../feature-switch/switch.js';

export const tunnelOff = (config: Partial<AimeatConfig>): FeatureRefusal | null => featureOff(config, 'connectTunnel');
