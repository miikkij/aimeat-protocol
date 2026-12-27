/**
 * @file src/services/catalogue/catalogue-read.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node catalogue's listing rules, held once for the /v1/catalogue routes and the
 *   MCP catalogue tools (CLAUDE.md, Backend: one capability, one implementation). Both surfaces wrote
 *   the same two filters until 2026-11-13:
 *
 *   - An agent tagged `unlisted` (the per-owner Secretary, for one) is out of the public directory.
 *   - The boards directory lists public boards only.
 *
 *   The routes keep their 30-second cache around the raw lists and apply the rule to the cached list;
 *   the tools read fresh through listListedAgents and listPublicBoards.
 * @structure listedAgents · matchDirectoryAgents · publicBoards · listListedAgents · listPublicBoards
 * @usage const agents = await listListedAgents(storage);
 * @version-history
 *   2026-12-27 — Neither list holds what the node withholds (storage/withheld.ts; consumer accounts phase 5).
 *   2026-12-14 — matchDirectoryAgents: the search and category filters, moved from the MCP tool so
 *     GET /v1/catalogue/agents applies them too.
 *   v1.0.0 — 2026-11-13 — Initial (structure programme unit 2).
 */
import type { Storage, AgentRecord, BoardRecord } from '../../storage/interface.js';
import { withoutWithheld, standingAgents } from '../../storage/withheld.js';

/** The agents the public directory lists: every standing agent not tagged `unlisted`. */
export function listedAgents(agents: AgentRecord[]): AgentRecord[] {
    return standingAgents(agents).filter(a => !(a.tags ?? []).includes('unlisted'));
}

/**
 * The directory's two filters: `search` in the display name, description or GAII, and `category` in a
 * capability, both case-insensitive substrings. GET /v1/catalogue/agents and aimeat_catalogue_agents
 * ask this one function; the route took neither until 2026-12-14, so the CLI and connector tool, which
 * call it, answered every listed agent whatever was asked.
 */
export function matchDirectoryAgents(agents: AgentRecord[], filter: { search?: string; category?: string }): AgentRecord[] {
    const q = filter.search?.toLowerCase();
    const cat = filter.category?.toLowerCase();
    return agents.filter(a => {
        if (q && !(a.displayName ?? a.name).toLowerCase().includes(q) && !(a.description ?? '').toLowerCase().includes(q)
            && !a.gaii.toLowerCase().includes(q)) return false;
        if (cat && !a.capabilities.some(c => c.toLowerCase().includes(cat))) return false;
        return true;
    });
}

/** The boards the public directory lists: the public ones. */
export function publicBoards(boards: BoardRecord[]): BoardRecord[] {
    return withoutWithheld(boards, b => b.ownerGaii).filter(b => b.visibility === 'public');
}

/** The agents the public directory lists, read fresh. */
export async function listListedAgents(storage: Storage): Promise<AgentRecord[]> {
    return listedAgents(await storage.listAgents());
}

/** The boards the public directory lists, read fresh. */
export async function listPublicBoards(storage: Storage): Promise<BoardRecord[]> {
    return publicBoards(await storage.listBoards());
}
