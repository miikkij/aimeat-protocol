/**
 * @file src/services/appdev/kb-report.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Report (upsert) one learned AppDev pitfall: the ONE implementation behind the node's
 *   MCP tool aimeat_appdev_pitfall_report, POST /v1/appdev/pitfalls/learned and, through that route,
 *   both connector doors. Moved here from kb.ts on 2026-11-21, when the report gained the checks that
 *   keep the knowledge base from only growing (rules in kb-quality.ts):
 *   - a new entry is compared with every entry the reporter can read (own, other owners' shared,
 *     curated; active and outdated), and a close one refuses the report with the matches listed until
 *     the call says `supersedes` (update or replace that entry) or `confirm_new`;
 *   - the category is one of a fixed list for a new entry; topic words go to `tags`. Another word is
 *     filed under the nearest fixed category, kept as a tag, and named in a warning (an earlier
 *     client's free-text category still lands);
 *   - a learned entry is stored at most `warn`; `critical` waits as `requested_severity` until a
 *     curator (a node operator) raises it;
 *   - an entry about one app (app_ref, or an owner/file.html in its text) is kept private and the
 *     answer points to App Development Notes; a shared entry names no app;
 *   - status outdated takes `retired_by`; a report that brings a retired entry back says so;
 *   - `evidence` and `seen_version` are asked for (a warning, not a refusal: older clients omit them);
 *   - kind `platform-defect` hands back a ready wish text and tells the node's operator once;
 *   - `way_out` says what will retire the entry; without one an active entry is stored pending and the
 *     answer asks for it (the developer's ruling of 2026-12-29: never refused for the lack of one).
 * @structure PitfallReportInput · PitfallReportResult · reportLearnedPitfall()
 * @usage import { reportLearnedPitfall } from '../services/appdev/kb-report.js';
 * @version-history
 *   v1.3.2 — 2026-12-30 — The one-app check is asked when the entry the report changes is known, so an
 *     entry named by `supersedes` or found under its fixed category is read for this node's names too.
 *     A stored entry is read through readLearnedValue, and the comparison lets other requests run
 *     between two batches (security review portion 98).
 *   v1.3.1 — 2026-12-30 — The one-app check reads the names of the apps the reporter may list, and the
 *     answer to a report under an entry it reads as absent holds no way out of that entry.
 *   v1.3.0 — 2026-12-29 — `way_out { kind, ref }` (fix, kit, check, skill, keep): a wrong shape is refused
 *     400, a missing one is stored as pending with a warning, a fix or a kit without its wish id is
 *     pending, and an entry keeps the way out it had. The similarity check reads the resolution and
 *     the evidence of learned entries, and an entry that would be public is read for this node's own
 *     names (an account address, an app named in plain words).
 *   v1.2.0 — 2026-12-26 — One account's platform defects send the operator at most 10 messages in 24
 *     hours, each with the long texts cut and the entry named; past that the report is stored, answers
 *     operators_told false and says why. A report's own words are split once for the similarity check
 *     A report changes the copy the reporter can read before a hidden one under the same key
 *     (findEntryToChange); about an entry it reads as absent it does not change who may read it
 *     (hiddenRecordRelabel), and the answer does not say what had retired it (security review portion 84).
 *   v1.1.0 — 2026-11-21 — A category outside the fixed list is no longer refused: the entry files
 *     under the nearest fixed one, the word goes to tags, and the answer warns with the list.
 *   v1.0.0 — 2026-11-21 — Moved from kb.ts and extended with the similarity check, the fixed
 *     categories, the severity cap, the app-specific rule, retired_by, evidence and seen_version, and
 *     kind platform-defect.
 */

import type { AimeatConfig } from '../../config.js';
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import { writeMemoryRecord } from '../memory/write.js';
import type { ContentReader } from '../classification/reader.js';
import { getAppdevPitfalls } from '../../data/appdev-pitfalls.js';
import { findOperatorGhii } from '../operators.js';
import { sendDirectMessage } from '../message/send.js';
import { windowCounter } from '../ephemeral-claims.js';
import { cutText } from '../data-map-record/map-read.js';
import { hiddenRecordRelabel, visibleToSameOwnerReader, READ_AS_OWNER_SCOPE } from '../owner-scope/scope-read.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import {
    PITFALL_PREFIX, PITFALL_SLUG_RE, slugifyKb, pitfallEntryKey, findEntryToChange,
    ownPitfallRecords, sharedPitfallRecords, upsertPitfallManifest, verificationStamp, nodeNamesFor,
    type OwnerScopeViewer,
} from './kb.js';
import { readLearnedValue, type LearnedPitfallValue } from './internal/learned-value.js';
import {
    PITFALL_CATEGORIES, isPitfallCategory, nearestPitfallCategory, similarityTo, SIMILARITY_THRESHOLD, aboutOneApp,
    APP_NOTES_POINTER, SHARED_NAMES_NO_APP, platformDefectWish, readWayOut, WAY_OUT_ASK, type PitfallWayOut,
} from './internal/kb-quality.js';

/** The way-out check, for the PATCH route, which sets the same field the report does. */
export { readWayOut };

export interface PitfallReportInput {
    model: string;
    category: string;
    title: string;
    symptom: string;
    resolution: string;
    slug?: string;
    applies_to?: string[];
    severity?: 'info' | 'warn' | 'critical';
    status?: 'active' | 'outdated';
    app_ref?: string;
    share?: boolean;
    /** A file:line, a doc URL or a reproduction. Asked for; a report without it carries a warning. */
    evidence?: string;
    /** The node version the reporter saw this on. Asked for, as evidence is. */
    seen_version?: string;
    /** Free topic words (the category is one of the fixed list). */
    tags?: string[];
    /** An entry this report replaces: an own entry's key (updated in place), a curated id, or another owner's shared key. */
    supersedes?: string;
    /** The reporter read the close matches and this is a different entry. */
    confirm_new?: boolean;
    /** platform-defect: the platform could prevent this; the answer carries a wish text. */
    kind?: 'pitfall' | 'platform-defect';
    /** With status outdated: what retired it (a commit hash, a lint rule id, an SDK/library version). */
    retired_by?: string;
    /** What will retire the entry, as the caller sent it (checked by kb-quality.ts readWayOut). */
    way_out?: unknown;
}

/** One entry close to a report: what the refusal lists, so the reporter can choose. */
export interface PitfallMatch {
    ref: string;
    source: 'own' | 'shared' | 'curated';
    title: string;
    score: number;
    status: string;
    retired_by?: string;
    open: string;
}

export type PitfallReportResult =
    | {
        ok: true; key: string; category: string; slug: string; updated: boolean; version: number;
        visibility: string; verified_at: string; verified_version: string;
        severity: string; requested_severity?: 'critical';
        /** What the report should have carried and did not, said as what to add. */
        warnings: string[];
        /** What the node did beyond storing the words, and where something else belongs. */
        notes: string[];
        supersedes?: string;
        reactivated?: boolean;
        platform_defect?: { wish_text: string; how: string; operators_told: boolean };
        /** The way out stored on the entry; `pending` while it is not known or its wish is not written. */
        way_out?: PitfallWayOut;
    }
    /** `scopeNeeded` is the permission a refusal asks for. */
    | { ok: false; status: number; code: string; message: string; details?: Record<string, unknown>; scopeNeeded?: typeof READ_AS_OWNER_SCOPE };

/** How many entries a report is compared with before other requests get their turn. */
const COMPARED_AT_ONCE = 20;

/** The texts of an entry the similarity check reads; a curated entry carries its title and symptom only. */
type Comparable = { symptom?: string; resolution?: string; evidence?: string };

/** Every entry the reporter can read, as candidates for the similarity check and for `supersedes`. */
async function candidates(
    storage: Storage, config: AimeatConfig, reader: ContentReader, view: OwnerScopeViewer,
): Promise<Array<PitfallMatch & Comparable>> {
    const out: Array<PitfallMatch & Comparable> = [];
    // Read as this reporter may: the owner-scope view and the classification check, as every listing
    // that hands entries to a caller does, because the refusal lists what it found.
    // A learned entry is compared on its resolution and evidence too (kb-quality.ts similarityTo).
    for (const r of await ownPitfallRecords(storage, config, reader, view)) {
        const v = readLearnedValue(r.value);
        out.push({
            ref: r.key, source: 'own', title: v.title ?? r.key, symptom: v.symptom, resolution: v.resolution, evidence: v.evidence,
            score: 0, status: v.status ?? 'active',
            ...(v.retired_by ? { retired_by: v.retired_by } : {}),
            open: `aimeat_memory_read ${JSON.stringify({ key: r.key, owner_scope: true })}`,
        });
    }
    for (const r of await sharedPitfallRecords(storage, config, reader)) {
        const v = readLearnedValue(r.value);
        out.push({
            ref: r.key, source: 'shared', title: v.title ?? r.key, symptom: v.symptom, resolution: v.resolution, evidence: v.evidence,
            score: 0, status: v.status ?? 'active',
            ...(v.retired_by ? { retired_by: v.retired_by } : {}),
            open: `aimeat_memory_read_public ${JSON.stringify({ gaii: r.ownerGaii, key: r.key })}`,
        });
    }
    for (const p of getAppdevPitfalls({ includeOutdated: true })) {
        out.push({
            ref: p.id, source: 'curated', title: p.title, symptom: p.symptom, score: 0, status: p.status ?? 'active',
            open: `GET ${config.baseUrl.replace(/\/+$/, '')}/v1/appdev/pitfalls/${p.id}`,
        });
    }
    return out;
}

/** The key a `supersedes` value names among the candidates: a full key, `category/slug`, or a curated id. */
function resolveSupersedes<T extends { ref: string }>(ref: string, pool: T[]): T | undefined {
    const r = ref.trim();
    return pool.find(c => c.ref === r)
        ?? pool.find(c => c.ref === `${PITFALL_PREFIX}${r.replace(/^\/+/, '').toLowerCase()}`);
}

/**
 * Messages one reporting account's defects send the operator in 24 hours. 10: a day of building meets
 * a few defects of the platform, and a person reads ten; the messages take no part in the operator's
 * own send limit, so without a number of their own nothing bounded them.
 */
const DEFECT_MESSAGES_PER_DAY = 10;
const DAY_MS = 24 * 60 * 60 * 1000;
const toldByAccount = windowCounter('appdev-platform-defect');

/** The characters of each reported text a message carries: a short paragraph. The entry holds the whole. */
const MESSAGE_TEXT_MAX = 400;

/**
 * Tell the node's operator about a platform defect, once, as the node tells it about its own faults:
 * told, or why not (no operator could be told, or the account used the day's messages). Never throws.
 */
async function tellOperator(
    storage: Storage, config: AimeatConfig, reporter: string, input: PitfallReportInput, key: string,
): Promise<'told' | 'nobody' | 'day-used'> {
    try {
        const operator = await findOperatorGhii(storage, config);
        if (!operator) return 'nobody';
        const account = ownerGhiiOf(reporter);
        if ((await toldByAccount.bump(account, { windowMs: DAY_MS })).count > DEFECT_MESSAGES_PER_DAY) return 'day-used';
        const short = platformDefectWish({
            title: cutText(input.title, MESSAGE_TEXT_MAX), symptom: cutText(input.symptom, MESSAGE_TEXT_MAX), resolution: cutText(input.resolution, MESSAGE_TEXT_MAX),
            evidence: input.evidence && cutText(input.evidence, MESSAGE_TEXT_MAX), seen_version: input.seen_version, key,
        });
        const sent = await sendDirectMessage({ storage, config, peers: new Map() }, {
            senderGhii: operator,
            recipientGhii: operator,
            subject: 'A builder reported a platform defect',
            body: `${reporter} reported this through aimeat_appdev_pitfall_report with kind platform-defect. `
                + `The whole text is in that account's entry ${key}; a long text is cut here.\n\n${short}`,
            kind: 'system-fault',
            skipContactGate: true,
            sendLimit: 'exempt',
        });
        // A message that was not sent takes nothing from the day's number.
        if (!sent.ok) await toldByAccount.release(account);
        return sent.ok ? 'told' : 'nobody';
    } catch (err) {
        logger.warn('[appdev] the operator could not be told about a platform defect report', { error: String(err) });
        return 'nobody';
    }
}

/**
 * Report (upsert) one learned pitfall. Upserts by {category, slug}, or into the own entry `supersedes`
 * names, in whichever of the owner's identities already holds it, and stamps `verified_at` /
 * `verified_version`: a report is a claim about this node as it is now, so re-reporting an entry is
 * how it is re-verified.
 */
export async function reportLearnedPitfall(
    storage: Storage, config: AimeatConfig,
    who: { principal: string; scopes: string[]; roles: string[] },
    input: PitfallReportInput, softwareVersion: string,
    opts: {
        /** The caller's classification reader: the entries a report is compared with are read through it. */
        reader: ContentReader;
        /** Who reads the owner scope (ownerScopeView). Without it the reporter reads as not reading as the owner. */
        view?: OwnerScopeViewer;
        /** True for a node operator, the curator who may store `critical`. */
        curator?: boolean;
    },
): Promise<PitfallReportResult> {
    let cat = slugifyKb(input.category);
    let slg = input.slug ? input.slug.toLowerCase() : slugifyKb(input.title);
    if (!PITFALL_SLUG_RE.test(cat) || !PITFALL_SLUG_RE.test(slg)) {
        return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'Invalid category/slug — use kebab-case (a-z, 0-9, dashes)' };
    }
    let key = pitfallEntryKey(cat, slg);
    const now = new Date();
    const view = opts.view ?? { principal: who.principal, readsAll: false };
    let existing = await findEntryToChange(storage, config, who.principal, key, view);
    const warnings: string[] = [];
    const notes: string[] = [];

    // A way out of the wrong shape is refused before anything is read; a missing one is stored pending below.
    const wayOutIn = readWayOut(input.way_out);
    if (!wayOutIn.ok) return { ok: false, status: 400, code: 'INVALID_INPUT', message: wayOutIn.message };

    // An entry that would be public is also read for this node's own names: an account address, or
    // an app the reporter may list, named in plain words (kb-quality.ts namesThisNode).
    const namesOne = async (wouldBePublic: boolean) =>
        aboutOneApp(input, wouldBePublic ? await nodeNamesFor(storage, config, opts.reader, opts.curator) : undefined);
    if (input.share === true && await namesOne(true)) {
        return { ok: false, status: 400, code: 'INVALID_INPUT', message: SHARED_NAMES_NO_APP };
    }

    let supersededRef: string | undefined;
    let pool: Awaited<ReturnType<typeof candidates>> | undefined;
    if (input.supersedes?.trim()) {
        pool = await candidates(storage, config, opts.reader, view);
        const target = resolveSupersedes(input.supersedes, pool);
        // An own entry is updated in place: its key, its history and its identity stay. It is read
        // again for the write, unpresented, as every read-to-update here is (findEntryToChange).
        const ownRecord = target?.source === 'own' ? await findEntryToChange(storage, config, who.principal, target.ref, view) : null;
        if (!target || (target.source === 'own' && !ownRecord)) {
            return {
                ok: false, status: 404, code: 'NOT_FOUND',
                message: `supersedes names no entry you can read: "${input.supersedes}". Give an own entry's key (packages/appdev-pitfalls/<category>/<slug> or <category>/<slug>), a curated id, or a shared entry's key, as aimeat_appdev_pitfall_list shows them.`,
            };
        }
        if (ownRecord) {
            existing = ownRecord;
            key = ownRecord.key;
            const v = readLearnedValue(ownRecord.value);
            const parts = key.slice(PITFALL_PREFIX.length).split('/');
            cat = v.category ?? parts[0];
            slg = v.slug ?? parts.slice(1).join('/');
        } else {
            supersededRef = target.ref;
            notes.push(target.source === 'curated'
                ? `The curated entry ${target.ref} is changed by the node's maintainers; your entry records that it supersedes it.`
                : `The shared entry ${target.ref} belongs to another owner; your entry records that it supersedes it.`);
        }
    }

    // A new entry under a word outside the fixed list files under the nearest fixed category, keeps the
    // word as a tag and says so. An entry already stored under such a word stays where it is.
    let categoryTag: string | undefined;
    if (!existing && !isPitfallCategory(cat)) {
        const nearest = nearestPitfallCategory(cat);
        warnings.push(`category "${input.category}" is not one of the fixed list: ${PITFALL_CATEGORIES.join(', ')}. `
            + `The entry was filed under "${nearest}" and "${cat}" was added to its tags. Next time choose the closest category and put topic words in tags.`);
        categoryTag = cat;
        cat = nearest;
        key = pitfallEntryKey(cat, slg);
        existing = await findEntryToChange(storage, config, who.principal, key, view);
    }

    // Asked here, when the entry this report changes is known: `supersedes` and the category above
    // both choose it, and a public entry stays public when the call says nothing. A call with share
    // true that names an app was refused above.
    const oneApp = input.share !== true && await namesOne(input.share === undefined && existing?.visibility === 'public');

    // A new entry is compared with everything the reporter can read. An update of an own entry by its
    // own {category, slug} is not: the reporter named the entry.
    if (!existing && !input.confirm_new && !input.supersedes?.trim()) {
        pool ??= await candidates(storage, config, opts.reader, view);
        const scoreOf = similarityTo({ title: input.title, symptom: input.symptom, resolution: input.resolution, evidence: input.evidence });
        const close: typeof pool = [];
        for (const [i, c] of pool.entries()) {
            // Other requests are answered between two batches: the pool grows with what accounts share.
            if (i > 0 && i % COMPARED_AT_ONCE === 0) await new Promise(resolve => setImmediate(resolve));
            const score = scoreOf(c);
            if (score >= SIMILARITY_THRESHOLD) close.push({ ...c, score });
        }
        const matches: PitfallMatch[] = close
            .sort((a, b) => b.score - a.score)
            .slice(0, 5)
            .map(c => ({
                ref: c.ref, source: c.source, title: c.title, score: c.score, status: c.status,
                ...(c.retired_by ? { retired_by: c.retired_by } : {}), open: c.open,
            }));
        if (matches.length > 0) {
            const list = matches.map(m => `${m.ref} (${m.source}, ${m.status}${m.retired_by ? `, retired by ${m.retired_by}` : ''}, score ${m.score}): ${m.title}`).join('; ');
            return {
                ok: false, status: 409, code: 'SIMILAR_ENTRY',
                message: `This report is close to ${matches.length === 1 ? 'an entry' : `${matches.length} entries`} already in the knowledge base: ${list}. `
                    + 'Open them first (each match\'s `open`). If one says the same thing, report again with supersedes: "<its ref>": an own entry is updated in place '
                    + '(a retired one comes back), another is recorded as replaced. If yours is a different trap, report again with confirm_new: true.',
                details: { matches, threshold: SIMILARITY_THRESHOLD },
            };
        }
    }

    // An entry the reporter reads as absent (its owner's or a sibling agent's private one) takes the
    // report's words, and who may read it stays as it is: a call that asks to share or to unshare it is
    // refused, and the rule that keeps an entry about one app with its owner does not open it either.
    const hidden = !!existing && !view.readsAll && !visibleToSameOwnerReader(existing, view.principal);
    const refused = input.share === undefined ? null
        : hiddenRecordRelabel(existing, view.principal, view.readsAll, input.share ? 'public' : 'owner');
    if (refused) return { ok: false, status: 403, code: 'SCOPE_DENIED', message: refused, scopeNeeded: READ_AS_OWNER_SCOPE };

    const prior = existing ? readLearnedValue(existing.value) : undefined;
    const status = input.status ?? 'active';
    let reactivated: LearnedPitfallValue['reactivated'];
    if (prior?.status === 'outdated' && status === 'active') {
        reactivated = { at: now.toISOString(), version: softwareVersion, ...(prior.retired_by ? { retired_by: prior.retired_by } : {}) };
        const by = hidden ? undefined : prior.retired_by;
        warnings.push(`This entry had been marked outdated${by ? ` (retired by ${by})` : ''}. Your report brings it back to the active list; say in its evidence what still breaks${by ? ` after ${by}` : ''}.`);
    }
    // A re-report of a retired entry keeps what retired it unless it names something new.
    const retiredBy = status === 'outdated'
        ? (input.retired_by?.trim() || (prior?.status === 'outdated' ? prior.retired_by : undefined))
        : undefined;
    if (status === 'outdated' && !retiredBy) {
        warnings.push('An outdated entry says what retired it: pass retired_by (a commit hash, a lint rule id, or an SDK or library version).');
    }

    // The way out: what the caller sent, else what the entry had, else pending (a platform defect's is a
    // fix). An active entry with none is stored and the answer asks for it, as the developer ruled on
    // 2026-12-29: a report is never refused for the lack of one. A retired entry needs none.
    const wayOut: PitfallWayOut | undefined = wayOutIn.value
        ?? prior?.way_out
        ?? (status === 'active' ? { ...(input.kind === 'platform-defect' ? { kind: 'fix' as const } : {}), pending: true as const } : undefined);
    // Of an entry the reporter reads as absent, the answer says what the call sent and asks for a way out
    // when it sent none, whether or not the entry has one.
    const wayOutKnown = hidden ? undefined : prior?.way_out;
    const wayOutSaid = hidden ? wayOutIn.value : wayOut;
    if (status === 'active' && !wayOutIn.value && !wayOutKnown) warnings.push(WAY_OUT_ASK);
    else if (wayOutIn.value?.pending) {
        warnings.push(`The way out is a ${wayOutIn.value.kind} with no wish yet, so it is stored pending. When the wish is written, put its id on the entry: report again with way_out { kind: "${wayOutIn.value.kind}", ref: "<wish id>" }, or PATCH /v1/appdev/pitfalls/learned/{category}/{slug} { "way_out": ... }.`);
    }

    let severity: LearnedPitfallValue['severity'] = input.severity ?? 'warn';
    let requestedSeverity: 'critical' | undefined;
    let raisedBy: string | undefined;
    if (severity === 'critical') {
        if (opts.curator) raisedBy = who.principal;
        else if (prior?.severity === 'critical' && prior.severity_raised_by) raisedBy = prior.severity_raised_by;
        else {
            severity = 'warn';
            requestedSeverity = 'critical';
            notes.push('A learned entry is stored at most as warn. It keeps requested_severity critical, and a node operator raises it when the trap is critical for every builder.');
        }
    }

    if (!input.evidence?.trim()) warnings.push('Add evidence: a file and line, a documentation URL, or the steps that reproduce it. An entry without evidence cannot be checked against the code later.');
    if (!input.seen_version?.trim()) warnings.push(`Add seen_version: the node version you saw this on (this node runs ${softwareVersion}).`);

    const normModel = input.model.trim().toLowerCase();
    const stamp = verificationStamp(softwareVersion, now);
    const topicTags = [...new Set([...(categoryTag ? [categoryTag] : []), ...(input.tags ?? []).map(t => slugifyKb(t))].filter(t => t && t !== 'entry'))].slice(0, 8);
    const value: LearnedPitfallValue = {
        title: input.title, symptom: input.symptom, resolution: input.resolution,
        model: normModel,
        category: cat, slug: slg,
        applies_to: (input.applies_to ?? []).map(a => a.toLowerCase()),
        severity,
        status,
        ...(requestedSeverity ? { requested_severity: requestedSeverity } : {}),
        ...(raisedBy ? { severity_raised_by: raisedBy } : {}),
        ...(input.app_ref ? { app_ref: input.app_ref } : {}),
        ...(input.evidence?.trim() ? { evidence: input.evidence.trim() } : {}),
        ...(input.seen_version?.trim() ? { seen_version: input.seen_version.trim() } : {}),
        ...(topicTags.length ? { tags: topicTags } : {}),
        ...(input.kind === 'platform-defect' ? { kind: 'platform-defect' as const } : {}),
        ...(retiredBy ? { retired_by: retiredBy } : {}),
        ...(reactivated ? { reactivated } : {}),
        ...(supersededRef ? { supersedes: supersededRef } : {}),
        ...(wayOut ? { way_out: wayOut } : {}),
        reported_by: who.principal,
        created: prior?.created ?? now.toISOString(),
        updated: now.toISOString(),
        ...stamp,
    };
    // An entry about one app stays with its owner unless the call says otherwise, and the answer says
    // where such a lesson belongs; share:true with an app was refused above.
    const visibility = hidden
        ? existing!.visibility
        : oneApp ? 'owner'
        : input.share === true ? 'public' : input.share === false ? 'owner' : (existing?.visibility ?? 'owner');
    if (oneApp) notes.push(APP_NOTES_POINTER);
    const tags = ['knowledge-entry', 'pitfall', `model:${normModel}`, ...value.applies_to.map(a => `applies:${a}`)];

    // The entry is a memory record, so it answers to memory's rules: the archive guard, the key and
    // value-size ceilings, the byte quota. Written into whichever of the owner's identities already
    // holds the key, so an update never forks a second copy.
    const written = await writeMemoryRecord({ storage, config }, {
        principal: who.principal,
        targetGaii: existing?.ownerGaii ?? who.principal,
        scopes: who.scopes,
        roles: who.roles,
    }, {
        key, value, visibility: visibility as MemoryRecord['visibility'], tags,
        pipeline: 'appdev.pitfall_report',
        ownerScoped: true,
    });
    if (!written.ok) return { ok: false, status: written.status, code: written.code, message: written.message };
    await upsertPitfallManifest(storage, config, who.principal, key, input.title);

    let platformDefect: { wish_text: string; how: string; operators_told: boolean } | undefined;
    if (input.kind === 'platform-defect') {
        // Told once, when the entry is new: a reworded re-report is not a second defect.
        const told = existing ? 'before' : await tellOperator(storage, config, who.principal, input, key);
        const said = {
            told: 'this node\'s operator was told as well.',
            before: 'this node\'s operator was told when the entry was first reported.',
            nobody: 'no operator on this node could be told, so send it to support@operators with aimeat_dm_send.',
            'day-used': `this node's operator was not told: ${DEFECT_MESSAGES_PER_DAY} reports of this account have reached them in 24 hours. The entry is stored; what cannot wait goes to support@operators with aimeat_dm_send.`,
        };
        platformDefect = {
            wish_text: platformDefectWish({ ...input, key }),
            how: `The platform owner tracks defects as wishes. Give wish_text to the person you work for, so it reaches the platform owner as a wish; ${said[told]}`,
            operators_told: told === 'told',
        };
    }

    return {
        ok: true, key, category: cat, slug: slg,
        updated: !!existing, version: (existing?.version ?? 0) + 1, visibility,
        ...stamp,
        severity,
        ...(requestedSeverity ? { requested_severity: requestedSeverity } : {}),
        warnings, notes,
        ...(supersededRef ? { supersedes: supersededRef } : {}),
        ...(reactivated ? { reactivated: true } : {}),
        ...(platformDefect ? { platform_defect: platformDefect } : {}),
        ...(wayOutSaid ? { way_out: wayOutSaid } : {}),
    };
}
