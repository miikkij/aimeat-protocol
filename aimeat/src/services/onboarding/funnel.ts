/**
 * @file src/services/onboarding/funnel.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The MCP onboarding funnel made observable (UX-remake v3, P3). The connector step
 *   happens inside the user's AI tool where this node cannot see it, so the node records the two
 *   ends it CAN see — the hello page being opened, and the first MCP session actually arriving —
 *   and runs one rescue: an account that is a day old with no MCP call yet gets a single email
 *   with the direct link and the tier checklist (the page itself names tier limits as the most
 *   common failure). Markers are memory records in the owner's GHII namespace (memory-contracts:
 *   extend the memory system, not the schema), so the funnel is queryable without a new table
 *   and visible to the owner in their own Memory tab.
 * @structure
 *   - FIRST_MCP_CALL_KEY / HELLO_PAGE_OPENED_KEY / ACTIVATED_KEY / MCP_RESCUE_SENT_KEY: marker keys
 *   - ONBOARDING_KEYS: every remake event key, in ONE place (05-mittaus.md) — nothing that writes
 *     a funnel marker spells a key literal of its own
 *   - recordFirstMcpCall() / recordHelloPageOpened() / recordActivation(): write-once markers
 *   - recordTrack() / readTrack(): which path the account was created on. Write-once; nothing
 *     rewrites it, so a cohort's membership never moves.
 *   - recordOnboardingEvent(): the generic write-once marker every remake phase writes through
 *   - recordWelcomeMatPasted(): the ONE deliberately non-write-once marker (attempts accumulate)
 *   - readOnboardingFunnel(): the operator view's rows (activation, TTFV, rescue, remake events)
 *   - runMcpOnboardingRescueJob(): the scheduled rescue pass (core handler 'mcp-onboarding-rescue')
 * @usage
 *   import { recordFirstMcpCall } from './funnel.js';
 *   void recordFirstMcpCall(storage, config, owner, platform);   // fire-and-forget at MCP init
 * @version-history
 *   2026-12-26 — The rescue pass reads each account once more before its mail, and both writes of the
 *     marker ask for that account: one erased, made anew or deactivated during the pass gets nothing.
 *   2026-12-26 — The AI detection record keeps one earlier reading, without the readings before it, and
 *     names of at most 200 characters (security review portion 80).
 *   2026-12-23 — The reminder in Spanish and in the approved words; its ChatGPT line is the setup table's.
 *   2026-12-02 — The reminder's checklist says Claude needs Pro or higher (Solo walk C13).
 *   2026-11-30 — FIRST_MCP_CALL_KEY is ONBOARDING_KEYS.firstMcpCall, so home/state.ts reads it without
 *     importing this file.
 *   2026-11-13 — ONBOARDING_KEYS, the track, branch and room types, writeMarkerOnce and
 *     recordOnboardingEvent (with the feed maps it reads) moved unchanged to onboarding/markers.ts and
 *     are re-exported here, which ends the import cycles with home-state.ts and inactivity-nudge.ts
 *     (structure programme 2026-11, unit 4).
 *   2026-11-04 — The mail service is read from nodeContext() (services/node-context.ts; codebase analysis 2026-11-03, item D-i).
 *   2026-11-04 — No plain setMemory for a storage without createMemoryIfAbsent: it is required on
 *     Storage (codebase analysis 2026-11-03, item D-e).
 *   v1.5.4 — 2026-11-04 — The rescue goes through mail-gate.ts sendMail as an owner mail (codebase analysis 2026-11-03, item B3).
 *   v1.5.3 — 2026-11-04 — The rescue mails only an address provenOwnerAddress proves, not any address
 *     of an account at level 1 or above (codebase analysis 2026-11-03, item A9).
 *   v1.5.2 — 2026-10-18 — writeMarkerOnce creates the marker with createMemoryIfAbsent and answers
 *     whether this call created it; the AI detection and the welcome-mat count write with
 *     updateRecord; the rescue pass writes its marker before the email, not after.
 *   v1.5.1 — 2026-10-11 — The AI detection record keeps `meets_conditions`, the answer to the
 *     conditions question the Gemini app raises.
 *   v1.5.0 — 2026-10-03 — The return email names the welcome-mat page as the person's profile, a
 *     one-page business card written from an interview, and says "your profile is up" only when the
 *     card is published (it said "your welcome mat is up" to everyone on the first-agent step).
 *   v1.4.2 — 2026-09-23 — The return email's "better-app" text is gone (Jouni's decision): the home
 *     state has not returned that step since 07f7040c5 (2026-09-09). needsBetterApp stays.
 *   v1.4.1 — 2026-09-18 — An asked answer naming a different app replaces an earlier asked answer
 *     ("Gemini", then "gemini-app"). It was dropped, which left the state on the name that raised
 *     the question. The replaced reading stays in `superseded`.
 *   v1.4.0 — 2026-08-27 — The `switched` counter and recordTrackSwitch are gone with the switch they
 *     counted: the home and the profile are two layers of one thing now (home in front, settings and
 *     controls behind), so there is no "leaving for the old path" to measure. `track` stays as the
 *     cohort key the funnel groups by.
 *   v1.3.0 — 2026-08-17 — The welcome mat writes its own feed row. It is the one marker that
 *     accumulates rather than being write-once, so it never reached the recorder that fires on a
 *     first write, and the mat was the one onboarding step missing from the record. Written on the
 *     first attempt that SUCCEEDED: a failed paste is not "you made your mat".
 *   v1.2.0 — 2026-08-07 — REMAKE phase 0: onboarding.track (legacy|remake + switched) written at
 *     account creation, the six remake event keys + the agent-door pair collected into
 *     ONBOARDING_KEYS, generic write-once + attempts-accumulating writers, and readOnboardingFunnel
 *     rewritten onto ONE listMemoryForOwners query (was 4 getMemory per account) now that it reads
 *     eleven markers instead of four.
 *   v1.1.0 — 2026-08-07 — Activation marker + readOnboardingFunnel(): the account's first durable
 *     own output (app / workspace / agent write) as ONE event with a kind, so an activation rate
 *     and TTFV are computable (05-mittaus.md).
 *   v1.0.0 — 2026-08-07 — Initial (UX-remake v3, block 1.6).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { nodeContext } from '../node/context.js';
import { emailTemplateLang, outboundEmailHtml } from '../email/templates.js';
import { buildAiToolSetup } from '../ai/tool-setup.js';
import { provenOwnerAddress } from '../owner/mail-address.js';
import { sendMail } from '../mail-gate.js';
import { logger } from '../../utils/logger.js';
import { recordAccountEvent } from '../account/events.js';
import { deactivatedSince } from '../account/deactivated.js';
import { accountsNow } from '../account/late-write.js';
import {
    ONBOARDING_KEYS, ownerGhii, whileHere, writeMarkerOnce, FEED_LINK_FOR_MARKER,
    type OnboardingTrack, type OnboardingBranch, type OnboardingRoom,
} from './markers.js';

// The marker keys, the track/branch/room types and the write-once marker writer live in
// onboarding/markers.ts, which home-state.ts and inactivity-nudge.ts import without importing this
// file (this file loads both in its rescue pass); re-exported here for every importer of this file.
export {
    ONBOARDING_KEYS, writeMarkerOnce, recordOnboardingEvent,
    type OnboardingTrack, type OnboardingBranch, type OnboardingRoom,
} from './markers.js';

/** Written once, when the owner's first authenticated MCP session initializes. */
export const FIRST_MCP_CALL_KEY = ONBOARDING_KEYS.firstMcpCall;
/** Written once, when a signed-in owner first opens the Hello MCP guidance. */
export const HELLO_PAGE_OPENED_KEY = 'onboarding.hello_page_opened';
/** Written once, when the rescue email for a silent account has been sent (or attempted). */
export const MCP_RESCUE_SENT_KEY = 'onboarding.mcp_rescue_sent';
/**
 * The ACTIVATION marker (05-mittaus.md): the first time this account produced a durable thing of
 * its own — a published app, a published workspace item, or an agent's first write. One event with
 * a `kind` dimension rather than three, so one activation rate is comparable across the personas.
 * Written once; the value records which of the three came first and when.
 */
export const ACTIVATED_KEY = 'onboarding.activated';
export type ActivationKind = 'app' | 'workspace' | 'agent';

/** K3: new accounts land on the remake; existing ones stay legacy until they switch themselves. */
export const DEFAULT_TRACK: OnboardingTrack = 'remake';

/**
 * Accounts created before this feature existed are never rescued — a months-old account
 * suddenly getting "you have not connected your AI yet" would read as a data leak, not help.
 */
export const RESCUE_FEATURE_EPOCH = '2026-08-07T00:00:00Z';
const RESCUE_MIN_AGE_MS = 24 * 3600 * 1000;      // give the user a real day first
const RESCUE_MAX_AGE_MS = 7 * 24 * 3600 * 1000;  // after a week, one more email will not save it

// In-process de-dupe so a busy owner costs one storage read per boot, not one per session.
const seenMcpOwners = new Set<string>();
const seenHelloOwners = new Set<string>();
const SEEN_OWNERS_CAP = 50_000;
// Memory audit 2026-08-17: these grow one entry per owner forever; past the cap a reset
// only costs one extra storage read per owner, never correctness.
function capSeen(set: Set<string>): void {
  if (set.size >= SEEN_OWNERS_CAP) set.clear();
}

/**
 * Record the owner's FIRST authenticated MCP session. Called from the MCP initialize path;
 * failures are logged, never thrown — funnel bookkeeping must not break a working connection.
 */
export async function recordFirstMcpCall(
    storage: Storage, config: AimeatConfig, owner: string, client?: string,
): Promise<void> {
    if (!owner || seenMcpOwners.has(owner)) return;
    capSeen(seenMcpOwners);
    seenMcpOwners.add(owner);
    try {
        await writeMarkerOnce(storage, ownerGhii(config, owner), FIRST_MCP_CALL_KEY, {
            at: new Date().toISOString(),
            ...(client ? { client } : {}),
        });
    } catch (err) {
        seenMcpOwners.delete(owner); // let a later session retry
        logger.warn('onboarding-funnel: first_mcp_call marker failed', { owner, error: String(err) });
    }
}

/** Record that a signed-in owner opened the Hello MCP guidance. Same never-throw contract. */
export async function recordHelloPageOpened(
    storage: Storage, config: AimeatConfig, owner: string,
): Promise<void> {
    if (!owner || seenHelloOwners.has(owner)) return;
    capSeen(seenHelloOwners);
    seenHelloOwners.add(owner);
    try {
        await writeMarkerOnce(storage, ownerGhii(config, owner), HELLO_PAGE_OPENED_KEY, {
            at: new Date().toISOString(),
        });
    } catch (err) {
        seenHelloOwners.delete(owner);
        logger.warn('onboarding-funnel: hello_page_opened marker failed', { owner, error: String(err) });
    }
}

// Same in-process de-dupe as the MCP marker: one storage read per owner per boot.
const seenChatTurnOwners = new Set<string>();

/**
 * Record the person's FIRST turn in the node's own chat. Fire-and-forget from the turn route;
 * never throws — funnel bookkeeping must not break a conversation. `starter` names the starter
 * button that fired the turn ('page' | 'work' | 'connect'), absent when the person typed their own
 * words, which is itself the answer to "do the starters carry their weight".
 */
export async function recordFirstChatTurn(
    storage: Storage, config: AimeatConfig, owner: string, starter?: string,
): Promise<void> {
    if (!owner || seenChatTurnOwners.has(owner)) return;
    capSeen(seenChatTurnOwners);
    seenChatTurnOwners.add(owner);
    try {
        await writeMarkerOnce(storage, ownerGhii(config, owner), ONBOARDING_KEYS.firstChatTurn, {
            at: new Date().toISOString(),
            ...(starter ? { starter } : {}),
        });
    } catch (err) {
        seenChatTurnOwners.delete(owner); // let a later turn retry
        logger.warn('onboarding-funnel: first_chat_turn marker failed', { owner, error: String(err) });
    }
}

// Same in-process de-dupe for activation: after the first write this owner costs nothing.
const seenActivatedOwners = new Set<string>();

/**
 * Record the account's ACTIVATION — its first durable own output. Fire-and-forget from whichever
 * path produced the thing (app publish, workspace publish, agent write); the marker is write-once,
 * so the first caller wins and later ones are a no-op. Never throws: an activation marker must
 * never be able to fail the publish it is measuring.
 */
export async function recordActivation(
    storage: Storage, config: AimeatConfig, owner: string, kind: ActivationKind,
): Promise<void> {
    if (!owner || seenActivatedOwners.has(owner)) return;
    seenActivatedOwners.add(owner);
    try {
        await writeMarkerOnce(storage, ownerGhii(config, owner), ACTIVATED_KEY, {
            at: new Date().toISOString(),
            kind,
        });
    } catch (err) {
        seenActivatedOwners.delete(owner);
        logger.warn('onboarding-funnel: activation marker failed', { owner, kind, error: String(err) });
    }
}

/**
 * Record which path this account was created on. Called from BOTH account-creation routes
 * (POST /v1/ghii and POST /v1/owners) so no door leaves an account without a track — an untracked
 * account is invisible to one half of the funnel and inflates neither, which is worse than either.
 * Write-once: re-registration in dev/test mode must not relabel an existing cohort.
 */
export async function recordTrack(
    storage: Storage, config: AimeatConfig, owner: string, track: OnboardingTrack = DEFAULT_TRACK,
): Promise<void> {
    if (!owner) return;
    try {
        await writeMarkerOnce(storage, ownerGhii(config, owner), ONBOARDING_KEYS.track, {
            track, at: new Date().toISOString(),
        });
    } catch (err) {
        logger.warn('onboarding-funnel: track marker failed', { owner, track, error: String(err) });
    }
}

/**
 * Read an account's track. Absent marker = an account older than the feature. The marker is
 * write-once and nothing updates it: a record written before 2026-08-27 also carries a `switched`
 * counter from the home-or-profile switch that no longer exists, and it is ignored.
 */
export async function readTrack(
    storage: Storage, config: AimeatConfig, owner: string,
): Promise<{ track: OnboardingTrack }> {
    const rec = await storage.getMemory(ownerGhii(config, owner), ONBOARDING_KEYS.track);
    const v = (rec?.value ?? {}) as { track?: OnboardingTrack };
    return { track: v.track === 'remake' ? 'remake' : 'legacy' };
}

/** What we know about the person's AI, and how we came to know it. */
export interface AiDetection {
    model: string | null;
    vendor: string | null;
    client: string | null;
    mcp: 'yes' | 'no' | 'unknown';
    /** 'meta' = read off the pasted page; 'asked' = the person answered. */
    source: 'meta' | 'asked';
    /** An app name that matched nothing — the list the alias map grows from. */
    unknownClient?: string | null;
    resolvedClient?: string | null;
    /**
     * The person's answer to the paid-tier question, when their app needs one. Kept because the
     * live "are they still blocked?" question has to be RECOMPUTED from what is known, and without
     * this the recomputation would re-ask a question they already answered.
     */
    hasPaidPlan?: boolean | null;
    /** The person's answer to the conditions question (the Gemini app: the United States), kept for the same reason. */
    meetsConditions?: boolean | null;
    /**
     * A FRESH welcome mat, which replaces the record outright rather than deferring to whatever
     * was there. See the ordering note on recordAiModelDetected.
     */
    supersedes?: boolean;
}

/**
 * Record what the person's AI is. One record, not an append log — but NOT plain write-once,
 * because the two sources are not equal evidence.
 *
 * A model's claim about its own app is unreliable by nature (04-mcp-kyvykkyys.md); the person's
 * own answer is not. So an `asked` reading replaces a `meta` one, and nothing replaces an `asked`
 * one. Under strict write-once the `source` field would be decoration: the page's guess would be
 * frozen in the funnel even after the person corrected it, and every later read would be of the
 * less reliable of the two answers we had.
 */
/** The stored AI detection record, as far as the ordering below reads it. */
type StoredAiDetection = { source?: string; client?: string | null; has_paid_plan?: boolean; meets_conditions?: boolean; [field: string]: unknown };

/** The kept length of a model, vendor or app name read off a pasted page: well past any real one. */
const MAX_AI_NAME = 200;

/** A name as it is stored: a value that is not a text stays as it is. */
function nameOf<T>(value: T): T | string {
    return typeof value === 'string' ? value.slice(0, MAX_AI_NAME) : value;
}

/** A stored reading as it is kept beside the one that replaced it: its own fields, no reading before it. */
function oneReading(stored: StoredAiDetection): StoredAiDetection {
    return Object.fromEntries(Object.entries(stored).filter(([field]) => field !== 'superseded').map(([field, value]) => [field, nameOf(value)]));
}

export async function recordAiModelDetected(
    storage: Storage, config: AimeatConfig, owner: string, detection: AiDetection,
): Promise<void> {
    if (!owner) return;
    const gaii = ownerGhii(config, owner);
    try {
        // Decided and written on the version that was read (updateRecord): a reading that lands
        // first is read again, and the ordering below is applied to it.
        await updateRecord(storage, gaii, ONBOARDING_KEYS.aiModelDetected, v => (v ?? null) as StoredAiDetection | null, prev => {
        // Ordering, weakest to strongest: a page's claim < the person's answer ABOUT that page <
        // a NEW page. A fresh mat supersedes everything, because it is a new artifact made in a
        // different app — this is the whole mechanism of branch B, where someone takes up an app
        // that can connect and pastes a new mat. Without it, the stale "no, I have no paid tier"
        // answer would outlive the app it was about and hold them on the branch-B screen forever.
        //
        // One more step since 2026-09-18: the person's answer may be followed by a NARROWER answer.
        // "Gemini" raises the which-variant question, and "gemini-app" answers it; both are theirs,
        // and the second has to land or the state keeps the name that raised the question. So an
        // asked answer that names a different app replaces an asked one. The earlier reading stays
        // in `superseded` below, as every replaced reading does.
        const refines = detection.source === 'asked' && prev?.source === 'asked'
            && !!detection.client && detection.client !== prev.client;
        // The same holds for an answer to the follow-up question about the same app: "gemini-app"
        // raises the conditions question, and its answer has to land or the state re-asks it.
        const answers = detection.source === 'asked' && prev?.source === 'asked'
            && ((typeof detection.hasPaidPlan === 'boolean' && detection.hasPaidPlan !== prev.has_paid_plan)
                || (typeof detection.meetsConditions === 'boolean' && detection.meetsConditions !== prev.meets_conditions));
        if (prev && !detection.supersedes && !refines && !answers && !(detection.source === 'asked' && prev.source !== 'asked')) return UNCHANGED;
        const now = new Date().toISOString();
        return {
                model: nameOf(detection.model), vendor: nameOf(detection.vendor), client: nameOf(detection.client),
                mcp: detection.mcp, source: detection.source, at: now,
                ...(detection.unknownClient ? { unknown_client: nameOf(detection.unknownClient) } : {}),
                ...(detection.resolvedClient ? { resolved_client: nameOf(detection.resolvedClient) } : {}),
                ...(typeof detection.hasPaidPlan === 'boolean' ? { has_paid_plan: detection.hasPaidPlan } : {}),
                ...(typeof detection.meetsConditions === 'boolean' ? { meets_conditions: detection.meetsConditions } : {}),
                // What the page said, kept when the person's answer supersedes it — the gap
                // between the two IS the measure of how much a model's self-report is worth. The one
                // earlier reading only: with its own `superseded` in it, the record held every paste.
                ...(prev ? { superseded: oneReading(prev) } : {}),
        };
        }, { tag: 'onboarding-funnel' });
    } catch (err) {
        logger.warn('onboarding-funnel: ai_model_detected marker failed', { owner, error: String(err) });
    }
}

/**
 * The welcome-mat paste — the one marker that is NOT write-once. `attempts` accumulates because
 * how many tries the mat took is the direct measure of the prompt's quality (03-welcome-mat.md),
 * and a write-once marker would report every account as a first-try success. `result` holds the
 * LATEST outcome, so ok-after-three-failures reads as ok with attempts=4.
 * There is no `skipped` value and no caller that could produce one: the mat cannot be skipped.
 */
export async function recordWelcomeMatPasted(
    storage: Storage, config: AimeatConfig, owner: string, result: 'ok' | 'failed',
): Promise<{ attempts: number }> {
    const gaii = ownerGhii(config, owner);
    // The count is raised on the version that was read (updateRecord), so two pastes at once both
    // count; `prev` is the record this write replaced.
    let prev: { attempts?: number; result?: string } = {};
    // The mat's CONTENT never enters telemetry (05-mittaus.md): the page is the person's own.
    const stored = await updateRecord(storage, gaii, ONBOARDING_KEYS.welcomeMatPasted,
        v => (v ?? {}) as { attempts?: number; result?: string; at?: string },
        cur => {
            prev = cur;
            return { result, attempts: (typeof cur.attempts === 'number' ? cur.attempts : 0) + 1, at: new Date().toISOString() };
        }, { tag: 'onboarding-funnel' });
    const attempts = stored.attempts as number;

    // The one row this function owes the person's record. It cannot come through
    // recordOnboardingEvent(), which fires on a write-once marker, because this marker is the one
    // that accumulates: three failed attempts and a success are four writes of the same key.
    //
    // So the condition is the EVENT rather than the write. A failed paste is not "you made your
    // mat", and the second success is not a second mat — the row is written once, on the first
    // attempt that worked.
    if (result === 'ok' && prev.result !== 'ok') {
        void recordAccountEvent(storage, {
            ownerGhii: gaii,
            kind: 'welcome_mat',
            subject: ONBOARDING_KEYS.welcomeMatPasted,
            link: FEED_LINK_FOR_MARKER[ONBOARDING_KEYS.welcomeMatPasted]?.(owner) ?? '/v1/home',
        }, config);
    }
    return { attempts };
}

/** One account's funnel state, as the operator view reads it. */
export interface FunnelRow {
    owner: string;
    ghii: string;
    createdAt: string;
    locale: string;
    helloOpenedAt: string | null;
    firstMcpCallAt: string | null;
    mcpClient: string | null;
    activatedAt: string | null;
    activationKind: ActivationKind | null;
    /** Signup → activation, in minutes. Null until activated. */
    ttfvMinutes: number | null;
    rescueSentAt: string | null;
    // ── remake (05-mittaus.md) ──
    /** Which path the account was created on. `legacy` also covers pre-feature accounts. */
    track: OnboardingTrack;
    matResult: 'ok' | 'failed' | null;
    matAttempts: number;
    /** The model's own claim about itself — unreliable by nature, kept for exactly that reason. */
    aiModel: string | null;
    /** The deciding field: MCP is a property of the CLIENT APP, not the model. */
    aiClient: string | null;
    aiMcp: 'yes' | 'no' | 'unknown' | null;
    /** 'meta' = read off the page; 'asked' = the person answered. 'asked' is the trustworthy one. */
    aiSource: 'meta' | 'asked' | null;
    branch: OnboardingBranch | null;
    firstAgentConnectedAt: string | null;
    homeInitializedAt: string | null;
    /** The FIRST room entered — which of the four the person wanted, not where they ended up. */
    room: OnboardingRoom | null;
    /** The first turn in the node's own chat — the step between landing and activating. */
    firstChatTurnAt: string | null;
    /** Which starter button fired it ('page' | 'work' | 'connect'); null = typed their own words. */
    chatStarter: string | null;
}

/**
 * The whole funnel as rows, newest account first — the operator surface (05-mittaus.md) and the
 * only place these markers are read together. Test accounts (uxtest-*) are excluded here rather
 * than at write time, so a re-run measures itself but never pollutes the operator's numbers.
 */
export async function readOnboardingFunnel(
    storage: Storage, opts: { since?: string; limit?: number } = {},
): Promise<FunnelRow[]> {
    const limit = Math.min(Math.max(opts.limit ?? 200, 1), 1000);
    const sinceMs = opts.since ? Date.parse(opts.since) : NaN;
    const ghiis = (await storage.listGHIIs())
        .filter(g => !g.username.startsWith('uxtest-'))
        // The shared anonymous-mode identity is the node's own, not a person who signed up. It has
        // no track marker, so once cohorts are split by track it renders as a phantom "1 legacy
        // account created this week" — a number an operator would try to explain.
        .filter(g => g.username !== 'anonymous')
        .filter(g => (Number.isFinite(sinceMs) ? Date.parse(g.createdAt) >= sinceMs : true))
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
        .slice(0, limit);

    // ONE query for every account's every onboarding.* marker. The per-account Promise.all this
    // replaces cost 4 round trips each; the remake reads eleven, which at 200 accounts would have
    // been 2200 lookups to render one operator table.
    const all = await storage.listMemoryForOwners(ghiis.map(g => g.ghii), { prefix: 'onboarding.' });
    const byGhii = new Map<string, Map<string, Record<string, unknown>>>();
    for (const m of all) {
        const forOwner = byGhii.get(m.ownerGaii) ?? new Map<string, Record<string, unknown>>();
        forOwner.set(m.key, (m.value && typeof m.value === 'object' ? m.value : {}) as Record<string, unknown>);
        byGhii.set(m.ownerGaii, forOwner);
    }

    const rows: FunnelRow[] = [];
    for (const g of ghiis) {
        const marks = byGhii.get(g.ghii) ?? new Map<string, Record<string, unknown>>();
        const val = (key: string): Record<string, unknown> => marks.get(key) ?? {};
        const str = (key: string, field: string): string | null => {
            const v = val(key)[field];
            return typeof v === 'string' ? v : null;
        };
        const activatedAt = str(ACTIVATED_KEY, 'at');
        const created = Date.parse(g.createdAt);
        const actMs = activatedAt ? Date.parse(activatedAt) : NaN;
        const track = val(ONBOARDING_KEYS.track);
        const mat = val(ONBOARDING_KEYS.welcomeMatPasted);
        rows.push({
            owner: g.ownerName,
            ghii: g.ghii,
            createdAt: g.createdAt,
            locale: g.locale === 'fi' ? 'fi' : 'en',
            helloOpenedAt: str(HELLO_PAGE_OPENED_KEY, 'at'),
            firstMcpCallAt: str(FIRST_MCP_CALL_KEY, 'at'),
            mcpClient: str(FIRST_MCP_CALL_KEY, 'client'),
            activatedAt,
            activationKind: (val(ACTIVATED_KEY).kind as ActivationKind) ?? null,
            ttfvMinutes: (Number.isFinite(created) && Number.isFinite(actMs))
                ? Math.round((actMs - created) / 60000) : null,
            rescueSentAt: str(MCP_RESCUE_SENT_KEY, 'at'),
            // An account with no track marker pre-dates the feature, so it is legacy by construction.
            track: track.track === 'remake' ? 'remake' : 'legacy',
            matResult: mat.result === 'ok' ? 'ok' : mat.result === 'failed' ? 'failed' : null,
            matAttempts: typeof mat.attempts === 'number' ? mat.attempts : 0,
            aiModel: str(ONBOARDING_KEYS.aiModelDetected, 'model'),
            aiClient: str(ONBOARDING_KEYS.aiModelDetected, 'client'),
            aiMcp: (val(ONBOARDING_KEYS.aiModelDetected).mcp as FunnelRow['aiMcp']) ?? null,
            aiSource: (val(ONBOARDING_KEYS.aiModelDetected).source as FunnelRow['aiSource']) ?? null,
            branch: (val(ONBOARDING_KEYS.branchTaken).branch as OnboardingBranch) ?? null,
            firstAgentConnectedAt: str(ONBOARDING_KEYS.firstAgentConnected, 'at'),
            homeInitializedAt: str(ONBOARDING_KEYS.homeInitialized, 'at'),
            room: (val(ONBOARDING_KEYS.roomEntered).room as OnboardingRoom) ?? null,
            firstChatTurnAt: str(ONBOARDING_KEYS.firstChatTurn, 'at'),
            chatStarter: str(ONBOARDING_KEYS.firstChatTurn, 'starter'),
        });
    }
    return rows;
}

/**
 * The return message (06-koti-feed-suostumus.md). ONE message, never a series: a second reminder
 * about the same thing is already spam, and an empty reminder teaches people to ignore the sender.
 *
 * `step` is where the person actually stopped, so the message continues from there instead of
 * restarting them. A remake account gets the home; a legacy one keeps the wording it had, because
 * its screens are the ones it will actually see.
 */
function rescueEmailContent(
    config: AimeatConfig, locale: string, step: 'welcome-mat' | 'first-agent' | null,
    /** The person's profile card is published (home-state `mat.done`). */
    profileDone = false,
): { subject: string; heading: string; paragraphs: string[]; checklist: string[]; closing: string } {
    const link = `${config.baseUrl}/v1/profile?tab=mcp`;

    // ── The remake path: continue from the step they stopped on, and link straight to it. ──
    // The page the welcome-mat prompt makes is the person's profile: a one-page business card
    // written from an interview (journey-state.ts). The mail says so in those words.
    if (step) {
        const home = `${config.baseUrl}/v1/home`;
        if (locale === 'fi') {
            const byStep: Record<string, { subject: string; heading: string; body: string }> = {
                'welcome-mat': {
                    subject: 'Tee profiilisi tekoälysi kanssa',
                    heading: 'Yksi asia kesken',
                    body: 'Loit tilin, mutta profiilisi on vielä tekemättä. Profiili on yhden sivun käyntikortti: tekoälysi haastattelee sinua työstäsi ja kirjoittaa sen vastauksistasi. Vie kehote omaan tekoälykeskusteluusi ja liitä vastaus takaisin. Sen jälkeen käyntikorttisi on omassa osoitteessaan.',
                },
                'first-agent': {
                    subject: 'Yhdistä tekoälysi AIMEATiin',
                    heading: 'Yksi asia kesken',
                    body: profileDone
                        ? 'Profiilisi on valmis: käyntikortti, jonka tekoälysi kirjoitti haastattelusi pohjalta. Jäljellä on enää yksi asia: yhdistä tekoälysi agentiksi AIMEAT-tiliisi, niin se voi lukea ja kirjoittaa tietoja puolestasi.'
                        : 'Jäljellä on enää yksi asia: yhdistä tekoälysi agentiksi AIMEAT-tiliisi, niin se voi lukea ja kirjoittaa tietoja puolestasi. Tekoälysi voi myös tehdä profiilisi: se haastattelee sinua työstäsi ja kirjoittaa yhden sivun käyntikortin, jota ihmiset ja heidän tekoälynsä voivat lukea.',
                },
            };
            const c = byStep[step];
            return {
                subject: c.subject,
                heading: c.heading,
                paragraphs: [c.body, `Jatka siitä, mihin jäit: ${home}`],
                checklist: [],
                closing: 'Emme lähetä toista muistutusta.',
            };
        }
        if (locale === 'es') {
            const byStep: Record<string, { subject: string; heading: string; body: string }> = {
                'welcome-mat': {
                    subject: 'Crea tu perfil con tu IA',
                    heading: 'Falta un paso',
                    body: 'Creaste una cuenta, pero todavía no tienes perfil. Tu perfil es una tarjeta de presentación de una página: tu IA te entrevista sobre tu trabajo y la escribe con tus respuestas. Copia un prompt en el chat de tu propia IA y pega aquí la respuesta. Después, tu tarjeta tendrá su propia dirección.',
                },
                'first-agent': {
                    subject: 'Conecta tu IA a AIMEAT',
                    heading: 'Falta un paso',
                    body: profileDone
                        ? 'Tu perfil está listo: la tarjeta de presentación que tu IA escribió a partir de tu entrevista. Falta un paso: conecta tu IA como agente a tu cuenta de AIMEAT, para que pueda leer y escribir información por ti.'
                        : 'Falta un paso: conecta tu IA como agente a tu cuenta de AIMEAT, para que pueda leer y escribir información por ti. Tu IA también puede crear tu perfil: te entrevista sobre tu trabajo y escribe una tarjeta de presentación de una página que las personas y sus IA pueden leer.',
                },
            };
            const c = byStep[step];
            return {
                subject: c.subject,
                heading: c.heading,
                paragraphs: [c.body, `Continúa donde lo dejaste: ${home}`],
                checklist: [],
                closing: 'No te enviaremos otro recordatorio.',
            };
        }
        const byStep: Record<string, { subject: string; heading: string; body: string }> = {
            'welcome-mat': {
                subject: 'Make your profile with your AI',
                heading: 'One thing left',
                body: 'You created an account, and your profile is still to do. Your profile is a one-page business card: your AI interviews you about your work and writes it from your answers. You take one prompt to your own AI chat and paste the answer back. After that your card has its own address.',
            },
            'first-agent': {
                subject: 'Connect your AI to AIMEAT',
                heading: 'One thing left',
                body: profileDone
                    ? 'Your profile is up: the business card your AI wrote from your interview. There is one thing left: connect your AI as an agent to your AIMEAT account, so it can read and write things for you.'
                    : 'There is one thing left: connect your AI as an agent to your AIMEAT account, so it can read and write things for you. Your AI can also make your profile: it interviews you about your work and writes a one-page business card that people and their AIs can read.',
            },
        };
        const c = byStep[step];
        return {
            subject: c.subject,
            heading: c.heading,
            paragraphs: [c.body, `Carry on where you left off: ${home}`],
            checklist: [],
            closing: 'We will not send another reminder.',
        };
    }

    // The setup page's own line about ChatGPT plans, so the mail and the page never disagree.
    const chatgpt = `ChatGPT: ${buildAiToolSetup(config, { lang: locale }).find(t => t.id === 'chatgpt')?.mcp?.plans ?? ''}`;

    if (locale === 'fi') {
        return {
            subject: 'Tekoälyäsi ei ole vielä yhdistetty AIMEAT-tiliisi',
            heading: 'Yhteys puuttuu',
            paragraphs: [
                'Loit tilin, mutta siihen ei ole vielä yhdistetty tekoälyä. Kun yhteys on valmis, käytät koko AIMEATia siitä keskusteluohjelmasta, jota jo käytät.',
                `Ohjeet yhteyden muodostamiseen (kolme vaihetta): ${link}`,
                'Yleisimmät syyt, joiden vuoksi yhdistäminen epäonnistuu:',
            ],
            checklist: [
                'Claudessa tarvitset Pro-tason tai ylemmän: ilmaisella tilillä voi olla yksi oma konnektori, mutta sen käyttörajat eivät riitä varsinaiseen työhön.',
                chatgpt,
                'Aloita yhdistämisen jälkeen UUSI keskustelu. Jo avoinna olleessa keskustelussa työkalut eivät ole käytettävissä.',
                'Valitse työkalusi vahvin malli ja ota ajattelu käyttöön. Vahvalla mallilla yhdistäminen onnistuu kerralla.',
            ],
            closing: 'Emme lähetä toista muistutusta. Jos et halua yhdistää tekoälyä, voit jättää viestin huomiotta.',
        };
    }
    if (locale === 'es') {
        return {
            subject: 'Tu IA todavía no está conectada a tu cuenta de AIMEAT',
            heading: 'Falta la conexión',
            paragraphs: [
                'Creaste una cuenta, pero todavía no tiene ninguna IA conectada. Cuando la conexión esté lista, usarás todo AIMEAT desde el chat que ya usas.',
                `Instrucciones para la conexión (tres pasos): ${link}`,
                'Las causas más comunes de que la conexión falle:',
            ],
            checklist: [
                'Claude requiere Pro o un plan superior: una cuenta gratuita admite un conector personalizado, pero sus límites de uso no alcanzan para el trabajo real.',
                chatgpt,
                'Después de conectar, empieza una conversación NUEVA. En un chat que ya estaba abierto, las herramientas no están disponibles.',
                'Elige el modelo más potente que ofrezca tu IA y activa el razonamiento. Con un modelo potente, la conexión sale bien a la primera.',
            ],
            closing: 'No te enviaremos otro recordatorio. Si no quieres conectar una IA, puedes ignorar este correo.',
        };
    }
    return {
        subject: 'Your AI is not connected to your AIMEAT account yet',
        heading: 'Connection missing',
        paragraphs: [
            'You created an account, but no AI is connected to it yet. When the connection is ready, you use all of AIMEAT from the chat you already use.',
            `Instructions for the connection (three steps): ${link}`,
            'The most common failure points, in this order:',
        ],
        checklist: [
            'Claude needs Pro or a higher plan: a free account holds one custom connector, but its limits run out in real work.',
            chatgpt,
            'After connecting, start a NEW conversation. A chat that was already open does not get the tools.',
            'Pick the strongest model your AI offers and turn thinking on. The connection steps go right the first time on a strong model.',
        ],
        closing: 'We will not send another reminder. If you do not want to connect an AI, you can ignore it.',
    };
}

/**
 * The rescue pass. For each account created after the feature epoch, older than a day and
 * younger than a week, with a VERIFIED email, no MCP session seen and no rescue sent: send one
 * email and mark it sent. Runs as core handler 'mcp-onboarding-rescue'.
 */
export async function runMcpOnboardingRescueJob(
    config: AimeatConfig,
    storage: Storage,
    /** Test seam: freeze the clock and the epoch. Production callers pass nothing. */
    opts: { now?: number; epoch?: number } = {},
): Promise<void> {
    const email = nodeContext().email;
    if (!email || !email.enabled) return;

    const epoch = opts.epoch ?? Date.parse(RESCUE_FEATURE_EPOCH);
    const now = opts.now ?? Date.now();
    const startedAt = new Date().toISOString();
    const ghiis = await storage.listGHIIs();
    let sent = 0;

    for (const g of ghiis) {
        // Proven address only (owner-mail-address.ts): notificationEmail alone can be someone else's
        // address, and the account's level stays when the address changes.
        const to = provenOwnerAddress(g);
        if (!to) continue;
        if (g.username.startsWith('uxtest-')) continue; // measurement test accounts stay out of funnels
        const created = Date.parse(g.createdAt);
        if (!Number.isFinite(created) || created < epoch) continue;
        const age = now - created;
        if (age < RESCUE_MIN_AGE_MS || age > RESCUE_MAX_AGE_MS) continue;

        if (await storage.getMemory(g.ghii, MCP_RESCUE_SENT_KEY)) continue;
        if (await storage.getMemory(g.ghii, FIRST_MCP_CALL_KEY)) continue;
        // The footer of every email we send says "manage your notification settings in your
        // profile". Until now nothing on the server read that setting, so the sentence was not
        // true. Checked here, after eligibility and before the marker, so someone who turns
        // notifications back on is still reachable.
        const { mayEmailOwner } = await import('../inactivity-nudge.js');
        // `true`: this pass has always run without consulting the switch, and turning it off
        // for everyone who never opened the tab is not a side effect to ship quietly.
        if (!await mayEmailOwner(storage, g.ghii, true)) continue;

        // The list was read before every mail of this pass, and each mail takes time, so the account is
        // read once more: one erased, made anew under the same name or deactivated since then gets
        // nothing, and the mail goes to the address the account has now (as inactivity-nudge.ts does).
        const accounts = await accountsNow(storage, g.ghii, [], { startedAt });
        const account = await storage.getGHII(g.ghii);
        if (!account || !provenOwnerAddress(account) || await deactivatedSince(storage, g.ghii)) continue;

        const locale = emailTemplateLang(account.locale);
        // A remake account gets the message that continues its actual step; a legacy one keeps the
        // wording written for the screens it will actually see.
        const trackVal = (await storage.getMemory(g.ghii, ONBOARDING_KEYS.track))?.value as { track?: string } | undefined;
        let step: 'welcome-mat' | 'first-agent' | null = null;
        let profileDone = false;
        if (trackVal?.track === 'remake') {
            const { readHomeState } = await import('../home/state.js');
            const st = await readHomeState(storage, config, g.ownerName);
            // An initialized home needs no reminder at all — skip it entirely.
            if (st.initialized) continue;
            step = st.step;
            profileDone = st.mat.done;
        }
        const c = rescueEmailContent(config, locale, step, profileDone);
        const bodyHtml = c.paragraphs.map(p => `<p>${p}</p>`).join('')
            + (c.checklist.length ? `<ul>${c.checklist.map(i => `<li>${i}</li>`).join('')}</ul>` : '')
            + `<p>${c.closing}</p>`;
        const textBody = [...c.paragraphs, ...c.checklist.map(i => `- ${i}`), '', c.closing].join('\n');
        const { html, text } = outboundEmailHtml(c.heading, bodyHtml, textBody, locale);

        // Marked sent BEFORE the send, and even when the send then fails: this email must never
        // become a retry loop against an address that bounces, and of two passes at once (a manual
        // run beside a scheduled one) only the one whose marker landed sends.
        if (!await writeMarkerOnce(storage, g.ghii, MCP_RESCUE_SENT_KEY, { at: new Date().toISOString(), delivered: false }, accounts)) continue;
        const ok = await sendMail(email, { kind: 'owner', account }, { form: 'html', subject: c.subject, html, text }).then(r => r === 'sent', err => {
            logger.warn('onboarding-funnel: rescue email send failed', { owner: g.ownerName, error: String(err) });
            return false;
        });
        if (ok) {
            await whileHere(accounts, () => updateRecord(storage, g.ghii, MCP_RESCUE_SENT_KEY, v => (v ?? {}) as Record<string, unknown>,
                cur => ({ ...cur, delivered: true }), { tag: 'onboarding-funnel' }));
            sent++;
        }
    }

    if (sent > 0) logger.info(`MCP onboarding rescue: sent ${sent} email(s)`);
}
