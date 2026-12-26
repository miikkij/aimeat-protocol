/**
 * @file src/services/ai-tools-inventory/view.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's read of the inventory of AI tools: the stored collection (record.ts)
 *   joined with what the node's agents state about themselves now, one row per program, with the
 *   operator's list of approved programs beside it. GET /v1/admin/ai-tools and aimeat_admin_agents
 *   with view "inventory" both answer from readInventoryView.
 *
 *   THE AGENTS ARE READ, NOT COPIED PER SIGHTING. An agent row already says which program it
 *   stated (the client of its MCP sessions, or the platform it reported) and when it was last seen,
 *   so a connected program needs no write of its own: foldAgents lays those facts over the stored
 *   rows. The daily sweep (sweep.ts) writes the same fold into the collection, so the stored rows
 *   keep their first and last sighting when an agent is removed.
 *
 *   SUMS, NOT PEOPLE. A row carries how many agents state the program and how many onboarding
 *   answers named it; an answer count under MIN_ANSWERS is left out and only said to be under it
 *   (the rule of the operator's other node-wide reports, services/value/report.ts). No row names a
 *   person. The operator's agent list (aimeat_admin_agents without a view) is where agents are named.
 *
 *   THE LIMITS ARE PART OF THE ANSWER (INVENTORY_LIMITS): what the node cannot see is said beside
 *   what it shows, on every read.
 *
 *   THE AGENTS ARE READ A PAGE AT A TIME (storage.listAgentsPage), never as one table, and only the
 *   sums per program are kept, so a node with many agents costs the read no more memory than a small one.
 * @structure MIN_ANSWERS · INVENTORY_LIMITS · AgentPrograms · agentPrograms · readAgentPrograms · foldAgents ·
 *   InventoryRowView · InventoryView · rowView · readFoldedInventory · readInventoryView
 * @usage const view = await readInventoryView({ storage, config }, { state: 'unfinished', limit: 100 });
 * @version-history
 *   v1.0.1 — 2026-12-24 — who_decides: the operator's agent changes both settings either way (security
 *     review, item 50.5a).
 *   v1.0.0 — 2026-12-05 — Initial (wish-varjoagenttien-kartoitus).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { isNodeResidentAgent } from '../node/resident-agent.js';
import { programIdOf, programNameOf } from './program-id.js';
import { refusalText, type ApprovedClientsConfig } from './approved-clients.js';
import {
    DAY_MS, PROGRAM_STATES, STALE_DAYS, REMOVE_DAYS, MAX_PROGRAMS, addSource, readInventoryRecord,
    type InventoryRecord, type ProgramRow, type ProgramState,
} from './internal/record.js';

/** An answer count under this is not shown; the row says only that it is under it. */
export const MIN_ANSWERS = 5;

/** What the inventory cannot say, in the words every read carries. */
export const INVENTORY_LIMITS: readonly string[] = [
    'This server sees only the programs that contact it. A tool that never connects here appears only when a person names it in the team onboarding or the operator imports a list that names it.',
    'A program\'s name is the program\'s own statement. Nothing proves which program sent it, so the inventory describes ordinary use and is not audit evidence.',
    'The list of approved programs decides by that stated name. It keeps ordinary use to the approved programs; it does not stop a program that states another program\'s name.',
    'An agent connected with device authorization states no program when it asks to connect, so the list of approved programs does not refuse it. It shows here by the program it reports later, when it reports one.',
];

type Agent = Awaited<ReturnType<Storage['listAgents']>>[number];

/** What the agents of one program say together. */
export interface AgentPrograms {
    byId: Map<string, { name: string; agents: number; owners: Set<string>; first: string; last: string }>;
    /** Agents of people that state no program at all. */
    unnamed: number;
}

/**
 * Agents by the program each states: its MCP client, else the platform it reported. The node's own
 * agents are left out. `into` takes the sums of an earlier page.
 */
export function agentPrograms(agents: readonly Agent[], into: AgentPrograms = { byId: new Map(), unnamed: 0 }): AgentPrograms {
    const { byId } = into;
    for (const a of agents) {
        if (isNodeResidentAgent({ name: a.name, tags: a.tags })) continue;
        // A session whose client named nothing is kept as `unknown` (mcp/session-platform.ts): that is no program.
        const stated = (a.mcpClient && a.mcpClient !== 'unknown' ? a.mcpClient : '') || a.platform || '';
        const id = programIdOf(stated);
        if (!id) { into.unnamed++; continue; }
        const first = a.createdAt;
        const last = [a.mcpLastSeen, a.lastSeen, a.createdAt].filter((t): t is string => typeof t === 'string' && t !== '').sort().at(-1) ?? a.createdAt;
        const was = byId.get(id);
        if (!was) byId.set(id, { name: programNameOf(stated) || id, agents: 1, owners: new Set([a.owner]), first, last });
        else { was.agents++; was.owners.add(a.owner); if (first < was.first) was.first = first; if (last > was.last) was.last = last; }
    }
    return into;
}

/** How many agents one page holds (the most storage.listAgentsPage gives). */
const AGENT_PAGE = 500;

/** Every agent of the node by its stated program, read a page at a time. */
export async function readAgentPrograms(storage: Storage): Promise<AgentPrograms> {
    const sums: AgentPrograms = { byId: new Map(), unnamed: 0 };
    let after: string | undefined;
    for (;;) {
        const page = await storage.listAgentsPage({ ...(after ? { after } : {}), limit: AGENT_PAGE });
        agentPrograms(page, sums);
        const last = page.at(-1);
        if (page.length < AGENT_PAGE || !last) return sums;
        after = last.gaii;
    }
}

/**
 * The stored rows with the agents' facts laid over them: a program agents state gets a row when it
 * has none, its first and last sighting widen, and it reads `connected` unless the node refused it
 * after its agents were last seen. Answers new rows; the input is not changed.
 */
export function foldAgents(rows: readonly ProgramRow[], agents: AgentPrograms): ProgramRow[] {
    const out = rows.map(r => ({ ...r, sources: [...r.sources] }));
    const byId = new Map(out.map(r => [r.id, r]));
    for (const [id, a] of agents.byId) {
        const row = byId.get(id);
        if (!row) {
            if (out.length >= MAX_PROGRAMS) continue;
            const made: ProgramRow = { id, name: a.name, first_seen: a.first, last_seen: a.last, state: 'connected', sources: ['agent'] };
            out.push(made);
            byId.set(id, made);
            continue;
        }
        addSource(row, 'agent');
        if (a.first < row.first_seen) row.first_seen = a.first;
        if (a.last > row.last_seen) row.last_seen = a.last;
        if (row.state !== 'refused' || (row.refused_at ?? row.last_seen) < a.last) row.state = 'connected';
    }
    return out;
}

export interface InventoryRowView {
    program: string;
    name: string;
    state: ProgramState;
    first_seen: string;
    last_seen: string;
    sources: string[];
    /** On the operator's list of approved programs. */
    approved: boolean;
    /** Not seen for STALE_DAYS; it is removed REMOVE_DAYS after its last sighting. */
    stale: boolean;
    /** How many agents state it now, and how many accounts those agents belong to. */
    agents: number;
    owners: number;
    /** How many onboarding answers named it, when at least MIN_ANSWERS did. */
    answers?: number;
    /** Set in place of `answers` when fewer than this many answers named it. */
    answers_fewer_than?: number;
    imported_rows?: number;
    imported_at?: string;
    refused_at?: string;
    invited_at?: string;
}

export interface InventoryView {
    programs: InventoryRowView[];
    /** Rows that match the filter, whatever the page. */
    matched: number;
    next_cursor: string | null;
    /** Every program by state, whatever the filter. */
    totals: Record<ProgramState, number> & { all: number; stale: number };
    /** Agents of people that state no program, so no row counts them. */
    agents_without_program: number;
    approved_clients: { on: boolean; list: string[]; who_decides: string; refused_is_told: string };
    /** The tools the node learned of from outside its own connections: how many programs people named, how many the operator's list names and when it came. */
    outside: { named_by_people: number; imported_programs: number; imported_at: string | null };
    rules: { stale_after_days: number; removed_after_days: number; min_answers: number; max_programs: number; full_on: string | null };
    limits: readonly string[];
}

export function rowView(row: ProgramRow, agents: AgentPrograms, approved: ReadonlySet<string>, nowMs: number): InventoryRowView {
    const view: InventoryRowView = {
        program: row.id, name: row.name, state: row.state, first_seen: row.first_seen, last_seen: row.last_seen,
        sources: [...row.sources], approved: approved.has(row.id),
        stale: Date.parse(row.last_seen) < nowMs - STALE_DAYS * DAY_MS,
        agents: agents.byId.get(row.id)?.agents ?? 0,
        owners: agents.byId.get(row.id)?.owners.size ?? 0,
    };
    if (row.answers && row.answers >= MIN_ANSWERS) view.answers = row.answers;
    else if (row.answers) view.answers_fewer_than = MIN_ANSWERS;
    if (row.imported) { view.imported_rows = row.imported.rows; view.imported_at = row.imported.at; }
    if (row.refused_at) view.refused_at = row.refused_at;
    if (row.invited_at) view.invited_at = row.invited_at;
    return view;
}

export interface InventoryQuery { state?: unknown; q?: unknown; limit?: unknown; cursor?: unknown }

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;

/** The stored collection with the agents folded in: what the view and every write that names a row read. */
export async function readFoldedInventory(deps: { storage: Storage; config: Pick<AimeatConfig, 'nodeId'> }): Promise<{ inv: InventoryRecord; rows: ProgramRow[]; agents: AgentPrograms }> {
    const [inv, agents] = await Promise.all([readInventoryRecord(deps), readAgentPrograms(deps.storage)]);
    return { inv, rows: foldAgents(inv.programs, agents), agents };
}

/** The inventory as the operator reads it: newest sighting first, filtered by `state` and `q`, `limit` rows at a time. */
export async function readInventoryView(
    deps: { storage: Storage; config: Pick<AimeatConfig, 'nodeId'> & ApprovedClientsConfig },
    query: InventoryQuery = {}, now: Date = new Date(),
): Promise<InventoryView | { ok: false; status: 400; code: 'INVALID_INPUT'; message: string }> {
    const state = typeof query.state === 'string' && query.state ? query.state : null;
    if (state && !PROGRAM_STATES.includes(state as ProgramState) && state !== 'stale') {
        return { ok: false, status: 400, code: 'INVALID_INPUT', message: `state is one of ${[...PROGRAM_STATES, 'stale'].join(', ')}` };
    }
    const q = typeof query.q === 'string' ? query.q.trim().toLowerCase().slice(0, 200) : '';
    const asked = Number.parseInt(String(query.limit ?? ''), 10);
    const limit = Number.isFinite(asked) && asked > 0 ? Math.min(asked, MAX_LIMIT) : DEFAULT_LIMIT;
    const from = Number.parseInt(String(query.cursor ?? ''), 10);
    const offset = Number.isFinite(from) && from > 0 ? from : 0;

    const { inv, rows, agents } = await readFoldedInventory(deps);
    const approved = new Set((deps.config.approvedClientList ?? []).map(programIdOf).filter(Boolean));
    const nowMs = now.getTime();
    const views = rows.map(r => rowView(r, agents, approved, nowMs))
        .sort((a, b) => b.last_seen.localeCompare(a.last_seen) || a.program.localeCompare(b.program));

    const totals = { all: views.length, stale: views.filter(v => v.stale).length, connected: 0, unfinished: 0, refused: 0, reported: 0 };
    for (const v of views) totals[v.state]++;
    const matching = views.filter(v => (!state || (state === 'stale' ? v.stale : v.state === state))
        && (!q || v.program.includes(q) || v.name.toLowerCase().includes(q)));
    const page = matching.slice(offset, offset + limit);
    return {
        programs: page,
        matched: matching.length,
        next_cursor: offset + page.length < matching.length ? String(offset + page.length) : null,
        totals,
        agents_without_program: agents.unnamed,
        approved_clients: {
            on: deps.config.approvedClients === true,
            list: [...approved].sort(),
            who_decides: 'The settings agents.approved_clients (the switch) and agents.approved_client_list (the programs). The operator changes them, and so does an agent of theirs holding operator:admin.',
            refused_is_told: refusalText(deps.config, { name: 'Example Tool' }),
        },
        outside: {
            named_by_people: views.filter(v => v.sources.includes('survey')).length,
            imported_programs: views.filter(v => v.imported_at).length,
            imported_at: views.map(v => v.imported_at).filter((t): t is string => !!t).sort().at(-1) ?? null,
        },
        rules: { stale_after_days: STALE_DAYS, removed_after_days: REMOVE_DAYS, min_answers: MIN_ANSWERS, max_programs: MAX_PROGRAMS, full_on: inv.full_on ?? null },
        limits: INVENTORY_LIMITS,
    };
}
