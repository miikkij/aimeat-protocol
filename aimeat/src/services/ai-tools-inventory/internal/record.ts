/**
 * @file src/services/ai-tools-inventory/internal/record.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The inventory of AI tools the people of this node use: ONE record in the node's own
 *   namespace (`system@<node>`, key `ai-tools.inventory`), a collection read as a unit with one row
 *   per client program. Never a row per sighting: an event changes the program's row, and a row is
 *   written at most once per day and kind of event (sightings.ts).
 *
 *   WHY MEMORY AND NOT A TABLE. A row is five facts (program, first seen, last seen, state, sources)
 *   and three counts; the collection is capped at MAX_PROGRAMS rows of at most about 300 bytes, well
 *   under the 1024 kB of one memory value. It is read whole by one operator view and written on its
 *   version (services/record-cas.ts), so no query needs an index.
 *
 *   WHAT A ROW SAYS, AND WHAT IT CANNOT. The node sees only programs that contact it, plus what
 *   people answer in the team onboarding and what the operator imports. A program's name is the
 *   program's own statement. The inventory describes ordinary use; it does not stop or reveal a
 *   program that states a false name.
 *
 *   LIFECYCLE (sweep.ts): a row not seen for STALE_DAYS is shown stale, and removed after
 *   REMOVE_DAYS without a sighting.
 *
 *   LIVE. Every write of the collection fires a change on the domain `ai-tools` (updateInventory), so
 *   an open operator page reads the inventory again without polling. The event carries no content.
 * @structure INVENTORY_KEY · INVENTORY_DOMAIN · ProgramState · ProgramSource · ProgramRow · InventoryRecord ·
 *   inventoryOwner · parseInventory · readInventoryRecord · updateInventory · upsertRow · addSource
 * @usage await updateInventory(deps, inv => { upsertRow(inv, 'Claude Code', now); return inv; });
 * @version-history
 *   v1.2.0 — 2026-12-29 — The share holds every row nobody signed in with, a begun or refused sign-in
 *     included, because the authorization endpoint takes no credential either (nobodySignedIn,
 *     never_signed_in; security review part H, H-5).
 *   v1.1.0 — 2026-12-26 — The rows only a registration made (it takes no credential) hold at most
 *     REGISTRATION_SHARE places, and a refused one gives its place as an unfinished one does: invented
 *     client names no longer fill the collection (security review portion 70, F-c8f4336b28).
 *   v1.0.0 — 2026-12-05 — Initial (wish-varjoagenttien-kartoitus).
 */
import type { Storage } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import { updateRecord, UNCHANGED } from '../../record-cas.js';
import { emitChange } from '../../event-bus.js';
import { PROGRAM_ID_RE, programIdOf, programNameOf } from '../program-id.js';

export const INVENTORY_KEY = 'ai-tools.inventory';
/** The live domain a page listens on for a changed inventory. */
export const INVENTORY_DOMAIN = 'ai-tools';
export const INVENTORY_TYPE = 'aimeat.ai-tools-inventory/v1' as const;
/** The most programs the collection holds. */
export const MAX_PROGRAMS = 2000;
/** A row not seen for this many days is shown stale. */
export const STALE_DAYS = 90;
/** A row not seen for this many days is removed. */
export const REMOVE_DAYS = 365;
/** A row nobody signed in with, older than this, may give its place to a new program when the collection is full. */
const EVICT_AFTER_DAYS = 30;
/**
 * The most rows nobody signed in with: a registration (POST /v1/mcp/register), a sign-in that began
 * (GET /v1/mcp/authorize) or a refusal of either made them, and none of those takes a credential.
 * A new such row past the share takes the place of the oldest one last seen a day or more ago, or is
 * not recorded that day; so invented names fill this share at most, at most this many writes a day,
 * and the rest of the collection stays for the programs people sign in with, state or name
 * (security review portion 70, F-c8f4336b28; sign-ins counted since 2026-12-29).
 */
export const REGISTRATION_SHARE = 200;
/** A row nobody signed in with, last seen this recently, keeps its place in the share. */
const REGISTRATION_REPLACE_AFTER_DAYS = 1;

/**
 * True when nobody signed in with the program and nobody named it: only the OAuth endpoints that take
 * no credential made and changed its row. A refused program keeps no other trace of an earlier
 * sign-in, so its row says it in `never_signed_in`; a refused row stored before that mark counts only
 * when the refusal is what made it, and any other such row keeps its place.
 */
export function nobodySignedIn(r: ProgramRow): boolean {
    if (r.state !== 'unfinished' && r.state !== 'refused') return false;
    if (!r.sources.length || r.sources.some(s => s !== 'registration' && s !== 'sign-in')) return false;
    return r.never_signed_in === true || !r.sources.includes('sign-in') || !r.refused_at || r.refused_at === r.first_seen;
}

/**
 * How many rows nobody signed in with the collection holds past REGISTRATION_SHARE: as many new rows
 * as this may take their places when the collection is full (upsertRow), a collection filled before
 * the share existed included.
 */
export function registrationRowsOverShare(inv: InventoryRecord): number {
    return Math.max(0, inv.programs.filter(nobodySignedIn).length - REGISTRATION_SHARE);
}

/** The row nobody signed in with that was last seen longest ago, when it was last seen before `before`. */
function oldestRegistrationRow(rows: ProgramRow[], before: string | null): ProgramRow | undefined {
    return rows.filter(r => nobodySignedIn(r) && (before === null || r.last_seen < before))
        .sort((a, b) => a.last_seen.localeCompare(b.last_seen)).at(0);
}
export const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * What happened the last time the node saw the program: `connected` (a person signed in with it,
 * or an agent states it), `unfinished` (it registered or began a sign-in that nobody finished),
 * `refused` (the node refused it), `reported` (people or the operator's list named it; the node
 * has not seen it connect).
 */
export type ProgramState = 'connected' | 'unfinished' | 'refused' | 'reported';
export const PROGRAM_STATES: readonly ProgramState[] = ['connected', 'unfinished', 'refused', 'reported'];

/** Where the node learned of the program. */
export type ProgramSource = 'registration' | 'sign-in' | 'agent' | 'survey' | 'import';
const SOURCES: readonly ProgramSource[] = ['registration', 'sign-in', 'agent', 'survey', 'import'];

export interface ProgramRow {
    id: string;
    /** The name as first stated. */
    name: string;
    first_seen: string;
    last_seen: string;
    state: ProgramState;
    sources: ProgramSource[];
    /** How many onboarding answers named it: one per person and team (survey.ts). */
    answers?: number;
    /** How many rows of the operator's last imported list named it, and when that list came. */
    imported?: { rows: number; at: string };
    /** When the node last refused it. */
    refused_at?: string;
    /** Set while nobody has signed in with it since the row was made (nobodySignedIn); not shown to anyone. */
    never_signed_in?: true;
    /** When the operator last invited someone to connect it. */
    invited_at?: string;
}

export interface InventoryRecord {
    type: typeof INVENTORY_TYPE;
    programs: ProgramRow[];
    /** The last day (YYYY-MM-DD) a new program was not recorded because the collection was full. */
    full_on?: string;
    /** The last day a new program nobody signed in with was not recorded because their share was full. */
    registrations_full_on?: string;
}

export type InventoryDeps = { storage: Storage; config: Pick<AimeatConfig, 'nodeId'> };

/** The node's own namespace. */
export function inventoryOwner(config: Pick<AimeatConfig, 'nodeId'>): string {
    return `system@${config.nodeId}`;
}

const isIso = (v: unknown): v is string => typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v));

function parseRow(v: unknown): ProgramRow | null {
    if (!v || typeof v !== 'object') return null;
    const r = v as Partial<ProgramRow>;
    if (typeof r.id !== 'string' || !PROGRAM_ID_RE.test(r.id) || !isIso(r.first_seen) || !isIso(r.last_seen)) return null;
    if (!PROGRAM_STATES.includes(r.state as ProgramState)) return null;
    const row: ProgramRow = {
        id: r.id, name: programNameOf(r.name) || r.id, first_seen: r.first_seen, last_seen: r.last_seen,
        state: r.state as ProgramState,
        sources: Array.isArray(r.sources) ? SOURCES.filter(s => (r.sources as unknown[]).includes(s)) : [],
    };
    if (typeof r.answers === 'number' && Number.isInteger(r.answers) && r.answers > 0) row.answers = r.answers;
    if (r.imported && typeof r.imported.rows === 'number' && r.imported.rows > 0 && isIso(r.imported.at)) row.imported = { rows: r.imported.rows, at: r.imported.at };
    if (isIso(r.refused_at)) row.refused_at = r.refused_at;
    if (r.never_signed_in === true) row.never_signed_in = true;
    if (isIso(r.invited_at)) row.invited_at = r.invited_at;
    return row;
}

/** The stored value as an inventory; anything else reads as an empty one. */
export function parseInventory(v: unknown): InventoryRecord {
    const raw = v as Partial<InventoryRecord> | null | undefined;
    const programs = Array.isArray(raw?.programs) ? raw.programs.map(parseRow).filter((r): r is ProgramRow => r !== null) : [];
    const out: InventoryRecord = { type: INVENTORY_TYPE, programs };
    if (typeof raw?.full_on === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.full_on)) out.full_on = raw.full_on;
    if (typeof raw?.registrations_full_on === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.registrations_full_on)) out.registrations_full_on = raw.registrations_full_on;
    return out;
}

export async function readInventoryRecord(deps: InventoryDeps): Promise<InventoryRecord> {
    return parseInventory((await deps.storage.getMemory(inventoryOwner(deps.config), INVENTORY_KEY))?.value);
}

/**
 * Change the inventory on its version. `change` gets a copy it may edit in place and answers it,
 * or UNCHANGED to write nothing; it may run more than once.
 */
export async function updateInventory(
    deps: InventoryDeps, change: (inv: InventoryRecord) => InventoryRecord | typeof UNCHANGED,
): Promise<InventoryRecord> {
    let wrote = false;
    const stored = await updateRecord(deps.storage, inventoryOwner(deps.config), INVENTORY_KEY, parseInventory,
        (cur) => {
            const next = change({ ...cur, programs: cur.programs.map(r => ({ ...r, sources: [...r.sources] })) });
            wrote = next !== UNCHANGED;
            return next;
        },
        { tag: 'ai-tools-inventory' });
    if (wrote) emitChange(INVENTORY_DOMAIN);
    return stored;
}

export function addSource(row: ProgramRow, source: ProgramSource): boolean {
    if (row.sources.includes(source)) return false;
    row.sources.push(source);
    return true;
}

/**
 * The row of the program `name` states, made when there is none. Answers null when the name holds
 * no letter or digit, or when the collection is full and no old row nobody signed in with can give its
 * place: then `full_on` is set to the day of `at`. A new row from a registration, or from a sign-in
 * that did not end in a token, past REGISTRATION_SHARE, that no such row seen a day ago can make room
 * for, answers null too, and sets `registrations_full_on`.
 */
export function upsertRow(
    inv: InventoryRecord, name: string, at: string, fresh: { state: ProgramState; source: ProgramSource },
    idFrom: string = name,
): { row: ProgramRow; made: boolean } | null {
    const id = programIdOf(idFrom);
    if (!id) return null;
    const found = inv.programs.find(r => r.id === id);
    if (found) return { row: found, made: false };
    const row: ProgramRow = { id, name: programNameOf(name) || id, first_seen: at, last_seen: at, state: fresh.state, sources: [fresh.source] };
    const registrationRows = inv.programs.filter(nobodySignedIn).length;
    if (nobodySignedIn(row) && registrationRows >= REGISTRATION_SHARE) {
        // The share is full: the oldest row nobody signed in with, seen a day or more ago, gives its place.
        const before = new Date(Date.parse(at) - REGISTRATION_REPLACE_AFTER_DAYS * DAY_MS).toISOString();
        const old = oldestRegistrationRow(inv.programs, before);
        if (!old) { inv.registrations_full_on = at.slice(0, 10); return null; }
        inv.programs = inv.programs.filter(r => r !== old);
    } else if (inv.programs.length >= MAX_PROGRAMS) {
        // A row nobody signed in with, a month old, gives its place, a refused one too; and any of them
        // while they hold more than their share (a collection filled before the share existed).
        const before = new Date(Date.parse(at) - EVICT_AFTER_DAYS * DAY_MS).toISOString();
        const old = oldestRegistrationRow(inv.programs, registrationRows > REGISTRATION_SHARE ? null : before);
        if (!old) { inv.full_on = at.slice(0, 10); return null; }
        inv.programs = inv.programs.filter(r => r !== old);
    }
    inv.programs.push(row);
    return { row, made: true };
}

export { UNCHANGED };
