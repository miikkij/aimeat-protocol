/**
 * @file src/services/ai-tools-inventory/sightings.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Records in the inventory (record.ts) what the node saw a client program do where it
 *   connects over MCP OAuth: it registered, it began a sign-in, a person signed in with it, or the
 *   node refused it. mcp/oauth.ts calls noteProgram at those four points.
 *
 *   ONE WRITE PER PROGRAM, EVENT AND DAY. The registration endpoint takes no credential, so a
 *   sighting must not become a write per request. A sighting that changes nothing the row says
 *   (same state, same day, same source) writes nothing, and this process remembers what it noted
 *   today, so a repeat costs no read either. While the collection is full, a program this process
 *   has not seen in it is skipped without a read for the rest of the day.
 *
 *   NEVER FAILS THE REQUEST. A sighting that cannot be written is logged; the registration or
 *   sign-in it belongs to goes on.
 * @structure ProgramEvent · noteProgram · resetSightingMemo
 * @usage await noteProgram({ storage, config }, { name: clientName, label }, 'registered');
 * @version-history
 *   v1.0.2 — 2026-12-29 — A sign-in that began or was refused counts in that share too, and the row says
 *     while nobody has signed in with the program (record.ts nobodySignedIn; security review part H, H-5).
 *   v1.0.1 — 2026-12-26 — While the registrations' share is full (record.ts REGISTRATION_SHARE), a new
 *     program's registration is skipped without a read for the rest of the day, as a full collection
 *     is (security review portion 70, F-c8f4336b28).
 *   v1.0.0 — 2026-12-05 — Initial (wish-varjoagenttien-kartoitus).
 */
import { logger } from '../../utils/logger.js';
import { addSource, nobodySignedIn, updateInventory, upsertRow, UNCHANGED, type InventoryDeps, type ProgramSource, type ProgramState } from './internal/record.js';
import { statedProgramId, type StatedProgram } from './approved-clients.js';

/**
 * `registered`: Dynamic Client Registration stored the client. `sign-in-started`: a client that is
 * a URL began a sign-in. `signed-in`: an authorization code became a token. `refused-registration`
 * and `refused-sign-in`: the list of approved programs refused it there.
 */
export type ProgramEvent = 'registered' | 'sign-in-started' | 'signed-in' | 'refused-registration' | 'refused-sign-in';

const EVENT: Record<ProgramEvent, { source: ProgramSource; fresh: ProgramState }> = {
    'registered': { source: 'registration', fresh: 'unfinished' },
    'sign-in-started': { source: 'sign-in', fresh: 'unfinished' },
    'signed-in': { source: 'sign-in', fresh: 'connected' },
    'refused-registration': { source: 'registration', fresh: 'refused' },
    'refused-sign-in': { source: 'sign-in', fresh: 'refused' },
};

/** What this process noted today: `<id>|<event>` → day. Bounded; cleared whole when it fills. */
// process-local: nothing breaks; a second process reads the row once more and finds nothing to write
const noted = new Map<string, string>();
const MAX_NOTED = 5000;
/** The ids this process last read in the collection, and the day it last read it full. */
// process-local: nothing breaks; a second process reads the full collection once more that day
let knownIds = new Set<string>();
// process-local: nothing breaks; a second process learns the collection is full from its own read
let fullDay = '';
/** The day this process last read the share of the programs nobody signed in with full (record.ts REGISTRATION_SHARE). */
// process-local: nothing breaks; a second process reads the collection once more that day and writes nothing
let registrationsFullDay = '';

/** The state a row takes after `event`. A program somebody is connected with stays connected when it registers again. */
function stateAfter(was: ProgramState, event: ProgramEvent): ProgramState {
    const fresh = EVENT[event].fresh;
    return fresh === 'unfinished' && was === 'connected' ? 'connected' : fresh;
}

/** Record that the node saw the stated program do `event` at `now`. Never throws. */
export async function noteProgram(deps: InventoryDeps, program: StatedProgram, event: ProgramEvent, now: Date = new Date()): Promise<void> {
    const id = statedProgramId(program);
    if (!id) return;
    const at = now.toISOString();
    const day = at.slice(0, 10);
    const memoKey = `${id}|${event}`;
    if (noted.get(memoKey) === day) return;
    if (fullDay === day && !knownIds.has(id)) return;
    const { source } = EVENT[event];
    if (event !== 'signed-in' && registrationsFullDay === day && !knownIds.has(id)) return;
    const refused = event === 'refused-registration' || event === 'refused-sign-in';
    try {
        const stored = await updateInventory(deps, (inv) => {
            const fullBefore = inv.full_on;
            const registrationsFullBefore = inv.registrations_full_on;
            const hit = upsertRow(inv, program.name, at, { state: EVENT[event].fresh, source }, program.label || program.name);
            if (!hit) return inv.full_on === fullBefore && inv.registrations_full_on === registrationsFullBefore ? UNCHANGED : inv;
            const { row, made } = hit;
            // Read before the event changes the row: a refusal hides whether somebody was signed in with it.
            const unused = event !== 'signed-in' && nobodySignedIn(row);
            const next = stateAfter(row.state, event);
            const same = !made && row.state === next && row.last_seen.slice(0, 10) === day && row.sources.includes(source)
                && (!refused || (row.refused_at ?? '').slice(0, 10) === day);
            if (same) return UNCHANGED;
            row.state = next;
            row.last_seen = at;
            addSource(row, source);
            if (refused) row.refused_at = at;
            if (unused) row.never_signed_in = true;
            else delete row.never_signed_in;
            return inv;
        });
        knownIds = new Set(stored.programs.map(r => r.id));
        fullDay = stored.full_on === day && !knownIds.has(id) ? day : '';
        if (event !== 'signed-in') registrationsFullDay = stored.registrations_full_on === day && !knownIds.has(id) ? day : '';
        if (noted.size >= MAX_NOTED) noted.clear();
        // Another event of the same program may change the row again today, so only this one is remembered.
        for (const other of Object.keys(EVENT)) noted.delete(`${id}|${other}`);
        noted.set(memoKey, day);
    } catch (err) {
        logger.warn('ai-tools inventory: a sighting was not recorded', { program: id, event, error: String(err) });
    }
}

/** For tests: forget what this process noted. */
export function resetSightingMemo(): void {
    noted.clear();
    knownIds = new Set();
    fullDay = '';
    registrationsFullDay = '';
}
