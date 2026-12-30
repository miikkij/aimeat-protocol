/**
 * @file src/services/appdev/internal/learned-value.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The stored value of a learned AppDev entry, and the one function that reads it.
 *
 *   WHY. An entry is an ordinary memory record, so a client can write one without the report, and its
 *   value then holds what that client sent. The lists, the overview and the similarity check read the
 *   entries of every account that shares one, so a field of another type in one record stopped the
 *   answer for everybody. A reader takes each field only in its own type; a field that is left out
 *   reads as missing, which entries of older clients do as well.
 * @structure LearnedPitfallValue · readLearnedValue() · sharedSeverity()
 * @usage import { readLearnedValue } from './internal/learned-value.js';
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial; LearnedPitfallValue moved here from kb.ts (security review portion 98).
 */
import { readWayOut, type PitfallWayOut } from './kb-quality.js';

export interface LearnedPitfallValue {
    title: string;
    symptom: string;
    resolution: string;
    model: string;
    category: string;
    slug: string;
    applies_to: string[];
    severity: 'info' | 'warn' | 'critical';
    status: 'active' | 'outdated';
    app_ref?: string;
    reported_by: string;
    created: string;
    updated: string;
    /** When this entry was last checked against the platform, and the node version it was checked on. */
    verified_at?: string;
    verified_version?: string;
    /** A file:line, a doc URL or a reproduction that shows the claim, and the node version it was seen on. */
    evidence?: string;
    seen_version?: string;
    /** Free topic words; the category is one of PITFALL_CATEGORIES (kb-quality.ts). */
    tags?: string[];
    /** pitfall (default) or platform-defect: the platform could prevent this. */
    kind?: 'pitfall' | 'platform-defect';
    /** The severity the reporter asked for when it was more than a learned entry is stored with. */
    requested_severity?: 'critical';
    /** Set when a curator (a node operator) raised the entry to critical. */
    severity_raised_by?: string;
    /** What retired an outdated entry: a commit hash, a lint rule id or an SDK/library version. */
    retired_by?: string;
    /** Set when a report brought a retired entry back: when, on which version, and what had retired it. */
    reactivated?: { at: string; version: string; retired_by?: string };
    /** The curated id or another owner's entry this one replaces (an own entry is updated in place). */
    supersedes?: string;
    /** What will retire the entry (kb-quality.ts WAY_OUT_KINDS); `pending` while it is not known or its wish is not written. */
    way_out?: PitfallWayOut;
}

/** The texts an entry is opened for: kept whole, whatever their length. */
const BODIES = ['symptom', 'resolution', 'evidence'] as const;
/**
 * The texts an index row carries, cut at 400 characters: twice what the longest of them takes in a
 * report, so no reported entry is cut and a row stays a row.
 */
const LABELS = [
    'title', 'model', 'category', 'slug', 'app_ref', 'reported_by', 'created', 'updated', 'verified_at',
    'verified_version', 'seen_version', 'severity_raised_by', 'retired_by', 'supersedes',
] as const;
const LABEL_MAX = 400;
/** How many areas or topic words are read of one entry; a report stores at most 8 topic words. */
const WORDS_MAX = 50;

const words = (raw: unknown): string[] | undefined => Array.isArray(raw)
    ? raw.filter((w): w is string => typeof w === 'string').slice(0, WORDS_MAX).map(w => w.slice(0, LABEL_MAX))
    : undefined;

/** A stored way out in a shape the report writes, `pending` included; anything else reads as none. */
function storedWayOut(raw: unknown): PitfallWayOut | undefined {
    if (raw === null || typeof raw !== 'object') return undefined;
    if ((raw as PitfallWayOut).kind === undefined) return (raw as PitfallWayOut).pending === true ? { pending: true } : undefined;
    const read = readWayOut(raw);
    return read.ok ? read.value : undefined;
}

/** What a stored value says as a learned entry: each field in its own type, or not at all. */
export function readLearnedValue(raw: unknown): Partial<LearnedPitfallValue> {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const v = raw as Record<string, unknown>;
    const out: Partial<LearnedPitfallValue> = {};
    for (const f of BODIES) { const t = v[f]; if (typeof t === 'string') out[f] = t; }
    for (const f of LABELS) { const t = v[f]; if (typeof t === 'string') out[f] = t.slice(0, LABEL_MAX); }
    const areas = words(v.applies_to);
    if (areas) out.applies_to = areas;
    const topics = words(v.tags);
    if (topics) out.tags = topics;
    if (v.severity === 'info' || v.severity === 'warn' || v.severity === 'critical') out.severity = v.severity;
    if (v.status === 'active' || v.status === 'outdated') out.status = v.status;
    if (v.kind === 'pitfall' || v.kind === 'platform-defect') out.kind = v.kind;
    if (v.requested_severity === 'critical') out.requested_severity = 'critical';
    const wayOut = storedWayOut(v.way_out);
    if (wayOut) out.way_out = wayOut;
    return out;
}

/**
 * The severity another owner's entry is listed with. `critical` is an operator's word, and an entry is
 * raised in the operator's own scope, so it counts only from an operator's account; from any other
 * account the entry is listed as `warn`, the most a report stores.
 */
export function sharedSeverity(stored: LearnedPitfallValue['severity'] | undefined, byOperator: boolean): LearnedPitfallValue['severity'] {
    return stored === 'critical' && !byOperator ? 'warn' : stored ?? 'warn';
}
