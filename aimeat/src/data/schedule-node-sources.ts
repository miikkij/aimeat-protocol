/**
 * @file src/data/schedule-node-sources.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The lists of this node a scheduled `ai` job may read (`input_sources`), each with the
 *   permission its reader needs. Data alone, with no import: the tool catalogue takes the names for the
 *   input schema of aimeat_schedule_create, and the catalogue imports no service.
 * @structure NODE_SOURCES · NodeSourceId · NODE_SOURCE_IDS
 * @usage import { NODE_SOURCES, NODE_SOURCE_IDS } from '../data/schedule-node-sources.js';
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */

/** Every source, with the permission its reader needs. */
export const NODE_SOURCES = {
    team_waiting: 'organism:read',
    late_invoices: 'finance:read',
} as const satisfies Record<string, string>;

export type NodeSourceId = keyof typeof NODE_SOURCES;

/** The names alone, in the shape the tool catalogue's input schema takes. */
export const NODE_SOURCE_IDS = Object.keys(NODE_SOURCES) as [NodeSourceId, ...NodeSourceId[]];
