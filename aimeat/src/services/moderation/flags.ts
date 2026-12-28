/**
 * @file src/services/moderation/flags.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Raising a moderation flag, once, for every surface that can raise one.
 *
 *   WHY THIS FILE EXISTS. `POST /v1/flags` and `aimeat_flag_report` both wrote a FlagRecord, and the
 *   two copies had drifted apart on four things. Everything below was in the HTTP copy and absent
 *   from the tool copy, so an agent reporting content got a different capability than a person did:
 *
 *     - WHAT CAN BE REPORTED. HTTP takes six target types and six reasons; the tool declared four
 *       and five. The three it was missing are the AI Act correction procedure (TARGET-058 Phase 8):
 *       `app`, `ai_provenance` and `undisclosed_ai` are how anyone reports content that should carry
 *       an AI label and does not. An agent, which is the thing most likely to notice an unlabelled
 *       generation, could not report one at all. The lists live here now and both doors read them,
 *       so the next value added reaches both.
 *     - THE ORGANISM'S OWN SETTING. An organism can turn flagging off for its own memory
 *       (`moderationConfig.flagsEnabled`), and HTTP refuses with 403 when it has. The tool never
 *       looked, so the setting held on one door and not the other.
 *     - THE COUNTER ON THE MEMORY RECORD. Flagging memory increments `flagCount` on the record
 *       itself, which is what every reader of that memory sees. A flag raised through the tool left
 *       the counter untouched, so the same memory read as clean.
 *     - THE SHAPE. `targetId` is 1-256 characters and `description` at most 10 000. The tool took a
 *       plain `z.string()` for both, and the HTTP door's own manual enum checks sat behind
 *       validateBody(FlagCreateSchema) where they could never run. One set of bounds, applied on the
 *       way in, is what both doors were reaching for separately.
 *
 *   The auto-hide decision also lives here, because it is part of what raising a flag DID rather
 *   than part of how an answer is rendered: the weighted count of active flags against the
 *   threshold, per-organism when the target belongs to one.
 *
 *   One capability, one implementation, whatever the interface — CLAUDE.md, Backend.
 * @structure
 *   - FLAG_TARGET_TYPES / FLAG_REASONS / FLAG_LIMITS — what a flag may say, shared by both doors
 *   - resolveOrganismForFlag() — the organism a flagged memory key belongs to, or null
 *   - createModerationFlag() — validation, duplicate check, organism gate, record, side effects
 *   - inAppealOrder() — the run lock of one flag's appeal
 *   - reporterAccount() / activeReporterCount() — one reporting account, one vote toward a hide
 *   - countingFlags() — the flags whose reporter's account is old enough and proven
 *   - countedIn() — the flags that count in an organism that takes no reports
 *   - hiddenByFlags() — the one rule: a decision against the target, or the threshold
 *   - reportsThatHide() — the flags that hide one target now
 *   - withoutFlagHiddenMemory() — memory records minus the ones review or the threshold hides
 * @usage
 *   const out = await createModerationFlag({ storage, config }, flaggedBy, input);
 *   if (!out.ok) return renderRefusal(out);   // each door renders its own way
 * @version-history
 *   2026-12-28 — A report on a private organism the reporter has no relation to answers as one on a missing
 *     organism, also when that organism takes no reports; there it counts toward no hide (countedIn; security
 *     review portion 87).
 *   2026-12-28 — createModerationFlag keeps on the flag whether the reporter could read the target, asked of the
 *     caller's `couldRead` (security review portion 85, A-9).
 *   2026-12-28 — Security review portion 85: a report on an extension or a cortex is stored by its stored name,
 *     whichever of its names was given, and a name that several have is refused with their full names (H-2);
 *     a report on a bare memory key looks up no owner (A-7); reportsThatHide (H-5, H-9).
 *   2026-12-27 — hiddenByFlags: the board, the summary, discovery and a new flag's answer ask one rule. A flag a
 *     moderator actioned hides alone; before, it left the count and could bring a hidden post back
 *     (consumer accounts phase 5, row 3).
 *   2026-12-25 — inAppealOrder: the same run lock for one flag's appeal (security review portion 61a,
 *     coherence C2).
 *   2026-12-25 — The check for an earlier flag of the same reporter and the insert run under one run
 *     lock, so two reports sent at once store one flag (security review portion 61a, lead of u002).
 *   2026-10-31 — One account is one reporter toward a hide: activeReporterCount, which the board hide
 *     and the public summary enforce, and the weighted count, which takes an account's heaviest
 *     principal once. withoutFlagHiddenMemory: discovery, the librarian and organism search hide a
 *     memory record on an actioned flag or on the threshold, not on one unreviewed flag, and a
 *     dismissed flag stops counting (secaudit2026oct31w2 round 10, W2-8 and W2-9).
 *   2026-10-05 — FLAG_TARGET_TYPES and FLAG_REASONS moved unchanged to models/tool-input-vocabulary.ts
 *     and are re-exported: the tool catalog states them (secaudit 2026-10, M3).
 *   v1.0.0 — 2026-08-11 — Initial (August 2026 audit step 8): the flag write moves off both surfaces.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage, FlagRecord, OrganismRecord } from '../../storage/interface.js';
import { emitChange } from '../event-bus.js';
import { logger } from '../../utils/logger.js';
import { localAccountName, localAccountOf, ownerGhiiOf } from '../../utils/gaii.js';
import { RunLock } from '../process/run-lock.js';
import { knownOrganism } from '../place/known-to.js';
import { knownWorkspace } from '../place/workspace-known.js';
import { severalHolders, targetNamed } from './component-target.js';
import { getContentOwner, resolveTargetId } from './target.js';

const locks = new WeakMap<Storage, RunLock>();

/**
 * Run `fn` while no other report of this reporter on this target is checked or stored, in any process
 * of the node: the run lock of services/process/run-lock.ts, as the contact invitations take it.
 * The lease is named by a hash, because a target id may be 256 characters long.
 */
function inReporterOrder<T>(storage: Storage, config: AimeatConfig, reporterAndTarget: string, fn: () => Promise<T>): Promise<T> {
    return inModerationOrder(storage, config, 'flag', reporterAndTarget, fn);
}

/**
 * Run `fn` while no other appeal of this flag is checked or stored, in any process of the node, by the
 * same run lock: an appeal is made once per flag (services/moderation/review.ts appealFlag; security
 * review portion 61a, coherence C2).
 */
export function inAppealOrder<T>(storage: Storage, config: AimeatConfig, flagId: string, fn: () => Promise<T>): Promise<T> {
    return inModerationOrder(storage, config, 'appeal', flagId, fn);
}

function inModerationOrder<T>(storage: Storage, config: AimeatConfig, kind: 'flag' | 'appeal', name: string, fn: () => Promise<T>): Promise<T> {
    let lock = locks.get(storage);
    if (!lock) {
        lock = new RunLock(storage, config);
        locks.set(storage, lock);
    }
    return lock.run(`${kind}.${createHash('sha256').update(name).digest('hex').slice(0, 32)}`, fn);
}

/**
 * `app` and `ai_provenance` exist for the AI Act correction procedure (TARGET-058 Phase 8).
 *
 * The Code of Practice (Section 2, Commitment 2) requires a way for a person to report content that
 * should carry an AI label and does not, and until then this node had none. It is deliberately THIS
 * queue rather than a new one: flags already have a review surface, an auto-hide threshold, an
 * appeal path and a set of people who look at them. A fourth inbox would be a queue nobody watches,
 * which is the same as no correction procedure while looking like one.
 *
 * `ai_provenance` takes a record id because that is the identifier a reader actually holds: the
 * label's own "details" link goes to `/v1/provenance/<id>`, so reporting it is a copy-paste rather
 * than an investigation.
 */
// In models/ since 2026-10-05: the tool catalog states them (secaudit 2026-10, M3).
import { FLAG_TARGET_TYPES, FLAG_REASONS } from '../../models/tool-input-vocabulary.js';
import { FLAG_TARGET_ID_MAX } from '../../models/tool-input-vocabulary.js';
export { FLAG_TARGET_TYPES, FLAG_REASONS };

export type FlagTargetType = typeof FLAG_TARGET_TYPES[number];
export type FlagReason = typeof FLAG_REASONS[number];

/** The bounds FlagCreateSchema applies on the HTTP door, named here so both doors share them. */
export const FLAG_LIMITS = {
    targetIdMax: FLAG_TARGET_ID_MAX,
    descriptionMax: 10_000,
} as const;

export interface FlagCreateInput {
    targetType: string;
    targetId: string;
    reason: string;
    description?: string;
}

export type FlagCreateResult =
    | { ok: true; flag: FlagRecord; hidden: boolean }
    | { ok: false; status: number; code: string; message: string };

/**
 * The organism a flag target belongs to, or null.
 *
 * Only memory carries an organism: the target id is `<ownerGaii>::<key>` and an organism's memory
 * lives under `organism.<id>.`, so the organism is read out of the key rather than passed in by the
 * caller. Its moderation settings then decide whether flagging is open at all and where the
 * auto-hide threshold sits.
 */
export async function resolveOrganismForFlag(
    storage: Storage,
    targetType: string,
    targetId: string,
): Promise<OrganismRecord | null> {
    if (targetType !== 'memory' || !targetId.includes('::')) return null;
    const [, ...keyParts] = targetId.split('::');
    const memoryKey = keyParts.join('::');
    const orgMatch = memoryKey.match(/^organism\.([^.]+)\./);
    if (!orgMatch) return null;
    return storage.getOrganism(orgMatch[1]);
}

/** May the reporter know of the organism a flagged record belongs to: by a relation to it, or by a grant on the record's workspace? */
async function knowsPlace(deps: { storage: Storage; config: AimeatConfig }, organismId: string, targetId: string, flaggedBy: string): Promise<boolean> {
    const ghii = reporterAccount(flaggedBy, deps.config.nodeId);
    const owner = localAccountName(ghii);
    if (await knownOrganism(deps.storage, organismId, { principal: flaggedBy, owner })) return true;
    const ws = /^organism\.[^.]+\.w\.([^.]+)\./.exec(targetId.slice(targetId.indexOf('::') + 2))?.[1];
    return !!ws && knownWorkspace(deps.storage, deps.config, organismId, ws, { principal: ghii, owner });
}

/**
 * Raise one flag. The order is the HTTP route's order, and the tool surface had none of it beyond
 * the duplicate check.
 *
 * `flaggedBy` is the caller's already-resolved identity. The service does not derive it, because the
 * two doors authenticate differently and each one knows who its caller is: an owner or agent JWT on
 * HTTP, the session's agent GAII over MCP.
 */
export async function createModerationFlag(
    deps: { storage: Storage; config: AimeatConfig },
    flaggedBy: string,
    input: FlagCreateInput,
    /**
     * `staff`: the node's own decision (services/moderation/decision.ts), which an organism's flag setting does
     * not stop, and whose target the caller has resolved. `contentOwner`: whose content it was, when it is
     * deleted already. `unclear`: the id names several things, so the report has no owner until a moderator says which.
     * `couldRead`: can the reporter read the target now (services/content-review/report.ts)? Its answer is kept on
     * the flag, for the review alone.
     */
    opts: { staff?: boolean; contentOwner?: string; unclear?: boolean; couldRead?: (target: { type: FlagTargetType; id: string }) => Promise<boolean> } = {},
): Promise<FlagCreateResult> {
    const { storage, config } = deps;

    const targetType = String(input.targetType ?? '');
    const givenId = String(input.targetId ?? '');
    const named = opts.staff
        ? { id: await resolveTargetId(storage, targetType, givenId, config), several: [] }
        : await targetNamed(storage, targetType, givenId, config, { name: localAccountOf(reporterAccount(flaggedBy, config.nodeId)) });
    if (named.several.length) return severalHolders(targetType, named);
    let targetId = named.id;
    const reason = String(input.reason ?? '');

    if (!targetType || !targetId || !reason) {
        return {
            ok: false, status: 400, code: 'VALIDATION_ERROR',
            message: 'Missing required fields: targetType, targetId, reason',
        };
    }
    if (!(FLAG_TARGET_TYPES as readonly string[]).includes(targetType)) {
        return {
            ok: false, status: 400, code: 'VALIDATION_ERROR',
            message: `Invalid targetType: "${targetType}". Must be one of: ${FLAG_TARGET_TYPES.join(', ')}`,
        };
    }
    if (!(FLAG_REASONS as readonly string[]).includes(reason)) {
        return {
            ok: false, status: 400, code: 'VALIDATION_ERROR',
            message: `Invalid reason: "${reason}". Must be one of: ${FLAG_REASONS.join(', ')}`,
        };
    }
    if (targetId.length > FLAG_LIMITS.targetIdMax) {
        return {
            ok: false, status: 400, code: 'VALIDATION_ERROR',
            message: `targetId must be 1-${FLAG_LIMITS.targetIdMax} characters`,
        };
    }
    if (input.description !== undefined && input.description.length > FLAG_LIMITS.descriptionMax) {
        return {
            ok: false, status: 400, code: 'VALIDATION_ERROR',
            message: `description must be at most ${FLAG_LIMITS.descriptionMax} characters`,
        };
    }

    // A message is reported by a person who received it, and only then can a moderator read it
    // (services/content-review/kinds.ts). The id is looked up in the reporter's own mailbox, so the answer
    // tells nothing about anybody else's messages.
    if (targetType === 'message') {
        const messageId = targetId.slice(targetId.lastIndexOf('::') + (targetId.includes('::') ? 2 : 1));
        const held = await storage.getDirectMessage(messageId, reporterAccount(flaggedBy, config.nodeId));
        if (!held || held.senderGhii === held.ownerGhii) {
            return { ok: false, status: 404, code: 'NOT_FOUND', message: 'No such message in your inbox. You report a message that you received, by its id.' };
        }
        targetId = `${held.senderGhii}::${messageId}`;
    }

    // An organism may turn flagging off for its own content. The tool surface never asked.
    const organism = await resolveOrganismForFlag(storage, targetType, targetId);
    // Its settings answer a reporter who may know of it. To anybody else a private organism is one that is not
    // there (services/place/known-to.ts), so their report is taken as a report on a missing one is.
    const place = organism && (opts.staff || await knowsPlace(deps, organism.id, targetId, flaggedBy)) ? organism : null;
    /** Such a report on an organism that takes none is kept for the moderators and counts for nothing there (countedIn). */
    const uncounted = !!organism && !place && !organism.moderationConfig.flagsEnabled;

    // One principal, one flag per target. A second report from the same reporter would count twice
    // towards auto-hide, which is what the weighting below exists to prevent. The check and the insert
    // run under one lock per reporter and target, so two reports sent at once store one flag.
    const taken = await inReporterOrder(storage, config, `${targetType}\n${targetId}\n${flaggedBy}`, async (): Promise<FlagRecord | FlagCreateResult> => {
        const existing = await storage.getFlagByUser(targetType, targetId, flaggedBy);
        if (existing) {
            return { ok: false, status: 409, code: 'ALREADY_FLAGGED', message: 'You have already flagged this target' };
        }

        if (place && !place.moderationConfig.flagsEnabled && !opts.staff) {
            return {
                ok: false, status: 403, code: 'FLAGS_DISABLED',
                message: 'Flagging is disabled for this organism\'s content',
            };
        }

        // A memory key without its holder can be many people's, so its owner is looked up when a decision or an
        // appeal needs one, and not for every report.
        const noOwner = opts.unclear || (targetType === 'memory' && !targetId.includes('::'));
        const contentOwner = opts.contentOwner ?? (noOwner ? null : await getContentOwner(storage, targetType, targetId, config.nodeId));
        // The report is stored whatever this answers: without a mark the review asks again when it opens the content.
        const couldRead = await opts.couldRead?.({ type: targetType as FlagTargetType, id: targetId }).catch((err: unknown) => {
            logger.warn('moderation: whether a reporter can read the target could not be asked', { target: `${targetType}:${targetId}`.slice(0, 200), error: String(err) });
            return undefined;
        });
        const reporterCouldRead = uncounted ? false : couldRead;
        return storage.createFlag({
            id: `flag-${randomBytes(8).toString('hex')}`,
            targetType: targetType as FlagRecord['targetType'],
            targetId,
            flaggedBy,
            reason: reason as FlagRecord['reason'],
            description: input.description ?? undefined,
            status: 'active',
            createdAt: new Date().toISOString(),
            ...(contentOwner ? { contentOwner } : {}),
            ...(reporterCouldRead === undefined ? {} : { reporterCouldRead }),
        });
    });
    if ('ok' in taken) return taken;
    const flag = taken;

    // The counter on the memory record itself, which is what every reader of that memory sees. A
    // flag raised through the tool used to leave it untouched, so the same memory read as clean.
    // The flag stands even if the counter cannot be bumped: losing the report is worse than a stale
    // count, which the flag list still corrects.
    if (targetType === 'memory' && targetId.includes('::') && !uncounted) {
        try {
            const [ownerGaii, ...keyParts] = targetId.split('::');
            await storage.incrementMemoryFlagCount(ownerGaii, keyParts.join('::'));
        } catch (err) {
            logger.warn('createModerationFlag: continuing after a suppressed failure', { error: String(err) });
        }
    }

    // Auto-hide, weighted by the reporter's trust score and account age (SECURITY P3-11) so a fresh
    // throwaway identity cannot hide content on its own. The threshold is the organism's when the
    // target belongs to one, the node's otherwise. One account is one reporter: its session and its
    // agents together weigh what the heaviest of them weighs (secaudit2026oct31w2 round 10, W2-8).
    const activeFlags = await countingFlags(storage, config, await storage.getFlagsByTarget(targetType, targetId));
    const weightByAccount = new Map<string, number>();
    for (const f of activeFlags) {
        if (f.status !== 'active') continue;
        const reporter = await storage.getAgent(f.flaggedBy);
        let weight = 0.5;
        if (reporter) {
            const trustFactor = Math.max(0.1, (reporter.trustScore ?? 50) / 100);
            const owner = await storage.getOwner(reporter.owner);
            const ageDays = owner ? Math.floor((Date.now() - new Date(owner.createdAt).getTime()) / 86_400_000) : 0;
            const ageFactor = Math.min(1, ageDays / 30); // Full weight after 30 days
            weight = Math.max(0.1, trustFactor * Math.max(0.2, ageFactor));
        }
        const account = reporterAccount(f.flaggedBy, config.nodeId);
        weightByAccount.set(account, Math.max(weightByAccount.get(account) ?? 0, weight));
    }
    let weightedFlagCount = 0;
    for (const w of weightByAccount.values()) weightedFlagCount += w;
    const autoHideThreshold = place
        ? place.moderationConfig.autoHideThreshold
        : config.autoHideThreshold;
    const hidden = weightedFlagCount >= autoHideThreshold || activeFlags.some(f => f.status === 'actioned');

    // A moderation queue open in a browser listens on this domain. Without the event a flag raised
    // by an agent sat unseen until somebody reloaded the page.
    emitChange('flags');

    return { ok: true, flag, hidden };
}

/**
 * The account behind a reporter. An agent, an ecosystem app and an app grant name their owner after
 * the '#'; an owner session's `flaggedBy` is the bare account name (POST /v1/flags stamps req.auth.sub),
 * which is this node's account; a visitor from another node keeps its home GHII.
 */
export function reporterAccount(flaggedBy: string, nodeId: string): string {
    const owner = ownerGhiiOf(flaggedBy);
    return owner.includes('@') ? owner : `${owner}@${nodeId}`;
}

/**
 * The active flags on one target, counted once per reporting account. This is the count the node
 * enforces against its auto-hide threshold: a person's own session and every agent they approved are
 * one reporter, so nobody reaches the threshold alone (secaudit2026oct31w2 round 10, W2-8).
 */
export function activeReporterCount(flags: ReadonlyArray<Pick<FlagRecord, 'status' | 'flaggedBy'>>, nodeId: string): number {
    const accounts = new Set<string>();
    for (const f of flags) if (f.status === 'active') accounts.add(reporterAccount(f.flaggedBy, nodeId));
    return accounts.size;
}

/** Who filed a report made without an account: this, and the report's own random part (services/moderation/public-report.ts). */
export const VISITOR_REPORTER = 'visitor:';
export const isVisitorReport = (f: Pick<FlagRecord, 'flaggedBy'>): boolean => f.flaggedBy.startsWith(VISITOR_REPORTER);

/**
 * The flags whose reporter counts toward a hide. With moderation.reporter_min_age_days above 0 an active
 * flag counts only when its reporter's account is that old and has a proven e-mail address, so a person
 * cannot hide another's content with accounts made for it. The other flags stay, for the moderators; a
 * decided flag is always kept. A reporter of another node has no account here to read, so it counts for none.
 */
export async function countingFlags<F extends Pick<FlagRecord, 'status' | 'flaggedBy'>>(
    storage: Pick<Storage, 'getGHIIByOwner'>, config: Pick<AimeatConfig, 'nodeId' | 'reporterMinAgeDays'>, flags: F[],
): Promise<F[]> {
    // A report made without an account waits for a moderator and never hides anything by itself.
    if (flags.some(f => isVisitorReport(f))) flags = flags.filter(f => f.status !== 'active' || !isVisitorReport(f));
    if (!(config.reporterMinAgeDays > 0)) return flags;
    const oldEnough = Date.now() - config.reporterMinAgeDays * 86_400_000;
    const stands = new Map<string, boolean>();
    const kept: F[] = [];
    for (const f of flags) {
        if (f.status !== 'active') { kept.push(f); continue; }
        const account = reporterAccount(f.flaggedBy, config.nodeId);
        let counts = stands.get(account);
        if (counts === undefined) {
            const name = localAccountOf(account);
            const person = name ? await storage.getGHIIByOwner(name) : null;
            counts = !!person?.emailVerifiedAt && Date.parse(person.createdAt) <= oldEnough;
            stands.set(account, counts);
        }
        if (counts) kept.push(f);
    }
    return kept;
}

/**
 * The flags that count in this organism. One that takes no reports refuses them from whoever knows of it, and
 * keeps the others for the moderators; such a report, by somebody who could not read the content, counts
 * toward no hide. A decided flag is always kept, and so is every flag anywhere else.
 */
export function countedIn<F extends Pick<FlagRecord, 'status' | 'reporterCouldRead'>>(
    organism: Pick<OrganismRecord, 'moderationConfig'> | null, flags: F[],
): F[] {
    return !organism || organism.moderationConfig.flagsEnabled ? flags : flags.filter(f => f.status !== 'active' || f.reporterCouldRead !== false);
}

/**
 * Do these flags hide their target? A moderator's decision against it hides it alone, and so do the
 * active flags once `threshold` accounts have raised one. A dismissed flag counts for neither. A
 * threshold of 0 or less switches the count off, and never the decision.
 */
export function hiddenByFlags(flags: ReadonlyArray<Pick<FlagRecord, 'status' | 'flaggedBy'>>, threshold: number, nodeId: string): boolean {
    if (flags.some(f => f.status === 'actioned')) return true;
    return Number.isFinite(threshold) && threshold > 0 && activeReporterCount(flags, nodeId) >= threshold;
}

/**
 * The flags that hide one target now, by id: the decisions against it, or the waiting reports that reached the
 * threshold. A waiting report hides a memory record (withoutFlagHiddenMemory) and a board post, and no other kind.
 */
export async function reportsThatHide(deps: { storage: Storage; config: Pick<AimeatConfig, 'nodeId' | 'autoHideThreshold' | 'reporterMinAgeDays'> }, targetType: string, targetId: string): Promise<string[]> {
    const { storage, config } = deps;
    const flags = await countingFlags(storage, config, await storage.getFlagsByTarget(targetType, targetId));
    const decided = flags.filter(f => f.status === 'actioned');
    if (decided.length || (targetType !== 'memory' && targetType !== 'board_post')) return decided.map(f => f.id);
    const organism = await resolveOrganismForFlag(storage, targetType, targetId);
    const threshold = organism ? organism.moderationConfig.autoHideThreshold : config.autoHideThreshold;
    const counted = countedIn(organism, flags);
    return hiddenByFlags(counted, threshold, config.nodeId) ? counted.filter(f => f.status === 'active').map(f => f.id) : [];
}

/**
 * `records` without the memory records that flags hide from discovery and search.
 *
 * `flagCount` on a record is the raw number of flags ever raised on it, which its owner and the
 * operator see, and nothing lowers it. Read as "hide at 1" it let one unreviewed report from any
 * account remove another owner's record from discovery, the librarian and organism search, for its
 * owner too, and a dismissed flag never gave it back (W2-9). A record is hidden here when a reviewer
 * actioned a flag on it, or when the active flags, one per reporting account, reach the auto-hide
 * threshold (the organism's for an organism record, the node's otherwise). A dismissed flag counts
 * for neither. Only records whose counter is above 0 are looked up, one flag query each.
 */
export async function withoutFlagHiddenMemory<T extends { ownerGaii: string; key: string; flagCount?: number }>(
    deps: { storage: Storage; config: Pick<AimeatConfig, 'nodeId' | 'autoHideThreshold' | 'reporterMinAgeDays'> },
    records: T[],
): Promise<T[]> {
    const flagged = records.filter(r => (r.flagCount ?? 0) > 0);
    if (flagged.length === 0) return records;
    const { storage, config } = deps;
    const hidden = new Set<T>();
    for (const r of flagged) {
        const targetId = `${r.ownerGaii}::${r.key}`;
        const flags = await countingFlags(storage, config, await storage.getFlagsByTarget('memory', targetId));
        const organism = await resolveOrganismForFlag(storage, 'memory', targetId);
        const threshold = organism ? organism.moderationConfig.autoHideThreshold : config.autoHideThreshold;
        if (hiddenByFlags(countedIn(organism, flags), threshold, config.nodeId)) hidden.add(r);
    }
    return hidden.size === 0 ? records : records.filter(r => !hidden.has(r));
}
