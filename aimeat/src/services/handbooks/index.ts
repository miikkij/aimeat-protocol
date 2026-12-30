/**
 * @file index.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Registry of the v2 per-surface handbooks. Each role has its OWN handbook file (kept
 *   deliberately separate from prompt-defaults.ts and from each other so they never get tangled).
 *   Served via GET /v1/agents/me/handbook/surface/:role and the MCP aimeat_handbook_get(surface=...).
 * @structure SURFACE_HANDBOOKS (role -> markdown) + handbookForRole()
 * @version-history
 *   v1.4.0 -- 2026-12-30 -- Every handbook opens with when an agent acts and when it asks (internal/ai-first.ts).
 *   v1.3.0 -- 2026-10-02 -- The chat surface's handbook (handbooks/internal/chat.ts)
 *   v1.2.0 -- 2026-07-28 -- The enterprise handbook becomes the commerce handbook (edition seam removed)
 *   v1.1.0 -- 2026-07-14 -- Add the enterprise surface handbook (company commerce)
 *   v1.0.0 -- 2026-05-30 -- Aggregate the 4 v2 surface handbooks
 */
import type { SurfaceRole } from '../../tool-catalog/surfaces.js';
import { AGENT_HANDBOOK } from './internal/agent.js';
import { APPDEV_HANDBOOK } from './internal/appdev.js';
import { SERVICE_HANDBOOK } from './internal/service.js';
import { ADMIN_HANDBOOK } from './internal/admin.js';
import { COMMERCE_HANDBOOK } from './internal/commerce.js';
import { PRIMITIVES_HANDBOOK } from './internal/primitives.js';
import { FULL_HANDBOOK } from './internal/full.js';
import { CHAT_HANDBOOK } from './internal/chat.js';
import { withAiFirst } from './internal/ai-first.js';

export const SURFACE_HANDBOOKS: Record<SurfaceRole, string> = {
    agent: AGENT_HANDBOOK,
    chat: CHAT_HANDBOOK,
    appdev: APPDEV_HANDBOOK,
    service: SERVICE_HANDBOOK,
    admin: ADMIN_HANDBOOK,
    commerce: COMMERCE_HANDBOOK,
    primitives: PRIMITIVES_HANDBOOK,
    full: FULL_HANDBOOK,
};

/** The operating handbook markdown for a v2 surface role, with the AI-first rule under its heading. */
export function handbookForRole(role: SurfaceRole): string {
    return withAiFirst(SURFACE_HANDBOOKS[role]);
}
