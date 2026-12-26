/**
 * @file src/services/receivers/internal/pending-change.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A change that gives an approved receiver more, on a node where the operator approves
 *   incoming webhooks (receivers.mode = operator). The operator approved what the receiver may do, so
 *   the settings that would let it do more wait in ReceiverRecord.pendingChange, and the receiver keeps
 *   working with the settings it was approved with. The rest of the same change applies at once.
 *
 *   WHAT GIVES MORE: a verb it does not have, a higher limit (calls a minute, calls a day, message size,
 *   keys under a prefix), a wider circle that reads what it writes, and another schema of the same CSM.
 *   Whether one schema accepts more than another cannot be decided in general, so every version whose
 *   hash differs from the approved one waits. A narrower setting, a name, a description, an end date
 *   and a new key do not wait.
 *
 *   A setting sent again replaces what waits for that setting: the approved value, or a narrower one,
 *   withdraws it. Pure: no storage, no clock beyond the date it stamps.
 * @structure isApproved · splitChange · applyPending · pendingView
 * @usage const { record, pending } = splitChange(cur, wanted, patch, caller.principal);
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review, decisions of portions 53 and 54).
 */
import { randomUUID } from 'node:crypto';
import type { ReceiverPendingChange, ReceiverRecord, ReceiverSchema, ReceiverVerb, ReceiverWriteVisibility } from '../contract.js';

/** The settings an update leads to, after the checks every receiver passes at creation. */
export interface WantedSettings {
    verbs: ReceiverVerb[];
    limits: ReceiverRecord['limits'];
    visibility: ReceiverWriteVisibility;
    /** Only a prefix target has it. */
    maxKeys?: number;
    /** Set when the change names a CSM version. */
    schema?: ReceiverSchema | null;
}

/** Was this receiver working with the operator's approval, before a pause or a stop as well? */
export function isApproved(r: ReceiverRecord): boolean {
    const state = r.state === 'stopped' ? (r.stoppedFrom ?? (r.keyHash ? 'active' : 'proposed')) : r.state;
    return state === 'active' || state === 'paused';
}

/** Who reads a record of this visibility, from the fewest. */
const REACH = (v: string): number => (v === 'private' ? 0 : v === 'owner' ? 1 : 2);

function widerVisibility(from: string, to: string): boolean {
    return to !== from && REACH(to) >= REACH(from) && REACH(to) > 0;
}

const LIMIT_FIELDS = [['per_minute', 'perMinute'], ['per_day', 'perDay'], ['max_bytes', 'maxBytes']] as const;

/**
 * Split a change into what applies now and what waits for the operator. `patch` is the change as it was
 * sent: only a setting it names touches what already waits.
 */
export function splitChange(
    r: ReceiverRecord, wanted: WantedSettings, patch: Record<string, unknown>, by: string,
): { record: ReceiverRecord; pending: ReceiverPendingChange | null; added: boolean } {
    const waits: Partial<ReceiverPendingChange> = { ...(r.pendingChange ?? {}) };
    const record: ReceiverRecord = { ...r, limits: { ...r.limits } };
    let added = false;
    /** One named setting: it waits when it gives more, and applies when it does not. */
    const settle = <K extends 'verbs' | 'limits' | 'visibility' | 'maxKeys' | 'schema'>(field: K, wider: boolean, value: ReceiverPendingChange[K] | undefined): void => {
        if (wider) { waits[field] = value; added = true; } else delete waits[field];
    };

    if (patch.verbs !== undefined) {
        const wider = wanted.verbs.some(v => !r.verbs.includes(v));
        record.verbs = wider ? r.verbs.filter(v => wanted.verbs.includes(v)) : wanted.verbs;
        settle('verbs', wider, wanted.verbs);
    }
    const sent = (patch.limits && typeof patch.limits === 'object' ? patch.limits : {}) as Record<string, unknown>;
    const limits: NonNullable<ReceiverPendingChange['limits']> = { ...(r.pendingChange?.limits ?? {}) };
    for (const [name, field] of LIMIT_FIELDS) {
        if (sent[name] === undefined) continue;
        if (wanted.limits[field] > r.limits[field]) { limits[field] = wanted.limits[field]; added = true; }
        else { record.limits[field] = wanted.limits[field]; delete limits[field]; }
    }
    if (Object.keys(limits).length) waits.limits = limits; else delete waits.limits;
    if (patch.visibility !== undefined) {
        // A workspace target does not use the visibility, so nothing there reads more by it.
        const wider = (r.target.kind === 'key' || r.target.kind === 'prefix') && widerVisibility(r.visibility, wanted.visibility);
        if (!wider) record.visibility = wanted.visibility;
        settle('visibility', wider, wanted.visibility);
    }
    if (patch.target_max_keys !== undefined && r.target.kind === 'prefix' && wanted.maxKeys !== undefined) {
        const wider = wanted.maxKeys > r.target.maxKeys;
        if (!wider) record.target = { ...r.target, maxKeys: wanted.maxKeys };
        settle('maxKeys', wider, wanted.maxKeys);
    }
    if (wanted.schema) {
        const wider = wanted.schema.hash !== r.schema?.hash;
        if (!wider) record.schema = wanted.schema;
        settle('schema', wider, wanted.schema);
    }

    const settings = settingsOf(waits);
    if (!Object.keys(settings).length) return { record: { ...record, pendingChange: null }, pending: null, added: false };
    // A new id whenever what waits changed, so a decision names the change the operator read.
    const same = !added && r.pendingChange && JSON.stringify(settings) === JSON.stringify(settingsOf(r.pendingChange));
    const pending: ReceiverPendingChange = same
        ? r.pendingChange!
        : { id: `chg_${randomUUID().replace(/-/g, '')}`, askedAt: new Date().toISOString(), askedBy: by, ...settings };
    return { record: { ...record, pendingChange: pending }, pending, added };
}

function settingsOf(p: Partial<ReceiverPendingChange>): Omit<ReceiverPendingChange, 'id' | 'askedAt' | 'askedBy'> {
    const settings = { ...p };
    delete settings.id;
    delete settings.askedAt;
    delete settings.askedBy;
    return settings;
}

/** The receiver with its waiting change in force: what the operator's approval writes. */
export function applyPending(r: ReceiverRecord): ReceiverRecord {
    const p = r.pendingChange;
    if (!p) return r;
    return {
        ...r,
        ...(p.verbs ? { verbs: p.verbs } : {}),
        ...(p.limits ? { limits: { ...r.limits, ...p.limits } } : {}),
        ...(p.visibility ? { visibility: p.visibility } : {}),
        ...(p.maxKeys !== undefined && r.target.kind === 'prefix' ? { target: { ...r.target, maxKeys: p.maxKeys } } : {}),
        ...(p.schema ? { schema: p.schema } : {}),
        pendingChange: null,
    };
}

/** A waiting change as the owner and the operator read it. */
export function pendingView(p: ReceiverPendingChange): Record<string, unknown> {
    return {
        id: p.id, asked_at: p.askedAt, asked_by: p.askedBy,
        ...(p.verbs ? { verbs: p.verbs } : {}),
        ...(p.limits ? { limits: {
            ...(p.limits.perMinute !== undefined ? { per_minute: p.limits.perMinute } : {}),
            ...(p.limits.perDay !== undefined ? { per_day: p.limits.perDay } : {}),
            ...(p.limits.maxBytes !== undefined ? { max_bytes: p.limits.maxBytes } : {}),
        } } : {}),
        ...(p.visibility ? { visibility: p.visibility } : {}),
        ...(p.maxKeys !== undefined ? { target_max_keys: p.maxKeys } : {}),
        ...(p.schema ? { schema: { csm: p.schema.csm, version: p.schema.version, hash: p.schema.hash } } : {}),
    };
}
