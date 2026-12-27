/**
 * @file src/services/moderation/review.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The moderation review: the flags waiting for a decision, a decision on one, the
 *   content owner's appeal against a flag, the appeals a moderator decides, and a decision on one.
 *   GET /v1/flags, PUT /v1/flags/:id, POST /v1/flags/:flagId/appeal, GET /v1/appeals and POST
 *   /v1/appeals/:id/review run these functions, and so do the MCP tools aimeat_admin_flags,
 *   aimeat_admin_flag_review, aimeat_flag_appeal, aimeat_appeals and aimeat_appeal_review. Moved out
 *   of routes/flags.ts and routes/appeals.ts unchanged, so both surfaces decide who may act in one
 *   place.
 *
 *   WHO DECIDES. A flag: the operator (in person, or their agent holding operator:admin), or an
 *   organism admin in person for content inside the organism; never an admin's agent. An appeal:
 *   the content's owner or one of the owner's agents, or the operator. An appeal's decision: the
 *   operator, or the organism's creator or an admin, in person or through one of their own agents
 *   (services/archive/archive.ts archiveRoleOf); an agent attached to the organism decides nothing. What the
 *   operator decided against the content, only the operator changes (standsByOperator). On content of
 *   their own account an organism's admin does not change what somebody else decided, and decides a
 *   report that nobody else decided (decidedByAnotherOnOwnContent).
 *
 *   A MISSING ID AND ONE THE CALLER MAY NOT ACT ON HAVE ONE ANSWER (404 NOT_FOUND, flagNotFound and
 *   appealNotFound), so nobody learns from an id that somebody's content was flagged. The message says
 *   who may act, in both cases, for a caller who expected to be allowed.
 * @structure ModerationAuth · Refusal · listFlagsForReview · standsByOperator · decidedByAnotherOnOwnContent ·
 *   reviewFlag · getContentOwner · appealFlag · listAppealsFor · reviewAppeal
 * @usage
 *   const out = await reviewAppeal({ storage, config }, req.auth!, id, { decision, note });
 *   if (!out.ok) res.status(out.status).json(error(config.nodeId, out.code, out.message));
 * @version-history
 *   v1.6.0 — 2026-12-27 — An organism's admin does not change what somebody else decided on a report about
 *     content of the admin's own account, nor its appeal: 403 FORBIDDEN (security review portion 72/73, 72-2).
 *   v1.5.0 — 2026-12-27 — The owner of the content is compared by account, so an agent appeals a flag on what
 *     its owner made in person, and the owner one on what an ecosystem app of theirs made. Before, only an
 *     agent's own record admitted its owner, and the flag_actioned notice sends people to their AI.
 *   v1.4.0 — 2026-12-26 — A caller who may not act on a flag or an appeal gets the answer of a missing id,
 *     404 NOT_FOUND, in place of 403 (consumer accounts, open item 7; Jouni, 2026-12-26).
 *   v1.3.0 — 2026-12-26 — An organism's admin no longer changes a decision the operator made against the
 *     content, on the flag or on its appeal (403 FORBIDDEN); an admin's overturn dismisses the flag only
 *     as it was read (security review portion 72, F-ce18dfd800).
 *   v1.2.0 — 2026-12-25 — A flag's and an appeal's decision is written only on the status it read, and
 *     the second of two decisions at once answers 409 ALREADY_REVIEWED; an appeal is checked and stored
 *     under the run lock of its flag, so two at once store one. One decision was lost before, and the
 *     record could say upheld for content that shows (security review portion 61a, coherence C2).
 *   2026-12-25 — The provider of a flagged action is found also after its cortex went private.
 *   v1.1.0 — 2026-12-17 — A flag decided as actioned tells the content's owner why and how to appeal,
 *     as the privacy notice's section 13 promises.
 *   v1.0.1 — 2026-11-19 — getContentOwner finds a bare key by key (listMemoryKeysByPrefix), not by
 *     reading every agent and asking each one.
 *   v1.0.0 — 2026-11-19 — Initial: moved out of routes/flags.ts and routes/appeals.ts for the MCP
 *     tools (feature audit 2026-11-19, 4.4 item 3).
 */
import { randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { FlagRecord, Storage } from '../../storage/interface.js';
import { resolveIdentity, isForeignPrincipal, isValidGAII, localAccountName, ownerGhiiOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { notify } from '../notify.js';
import { isOwnerPrincipal } from '../../auth/account-security.js';
import { actsForOperatorAccount, isOperatorCaller, operatorOverride } from '../operator/override.js';
import { archiveRoleOf } from '../archive-record/state.js';
import { isNodeAccount } from '../audience.js';
import { resolveOrganismForFlag, inAppealOrder, reporterAccount } from './flags.js';
import { isAnOrganismNamespace, recordWriter } from '../place/own-namespace.js';

/** The caller as a token carries it: what req.auth and an MCP session's caller().auth both hold. */
export interface ModerationAuth {
    sub: string;
    owner: string;
    roles: string[];
    scopes?: string[];
    federated?: boolean;
    anonymous?: boolean;
}
interface Deps { storage: Storage; config: AimeatConfig }
export interface Refusal { ok: false; status: number; code: string; message: string }
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

/** A flag that does not exist, and one the caller may not review: one answer. */
const flagNotFound = (id: string): Refusal => refuse(404, 'NOT_FOUND', `Flag not found: ${id}. The answer is the same for a flag that you may not review: `
    + 'the operator reviews any flag, and an admin of an organism reviews, in person, the flags on content inside it.');
/** A flag that does not exist, and one on content that is not the caller's: one answer. */
const flagToAppealNotFound = (id: string): Refusal => refuse(404, 'NOT_FOUND', `Flag not found: ${id}. The answer is the same for a flag on content that is not yours: `
    + 'the owner of the content, one of their agents or the operator appeals a flag.');
/** An appeal that does not exist, and one the caller may not decide: one answer. */
const appealNotFound = (id: string): Refusal => refuse(404, 'NOT_FOUND', `Appeal not found: ${id}. The answer is the same for an appeal that you may not decide: `
    + 'the operator decides any appeal, and the creator or an admin of an organism decides those on content inside it.');

export const VALID_REVIEW_STATUSES = ['dismissed', 'actioned'] as const;

/** The page of a list: page 1 and 20 a page unless asked, at most 100. */
export function pageOf(pageIn: unknown, perPageIn: unknown): { page: number; perPage: number } {
    const page = Math.max(1, parseInt(String(pageIn ?? ''), 10) || 1);
    const perPage = Math.min(100, Math.max(1, parseInt(String(perPageIn ?? ''), 10) || 20));
    return { page, perPage };
}

/** Every flag, filtered by status and target type. The route's operator gate admits the caller. */
export async function listFlagsForReview(
    storage: Storage, filter: { status?: string; targetType?: string; page: number; perPage: number },
) {
    return storage.listFlags(filter);
}

const OPERATOR_DECIDED = 'The operator of this node decided against this content, so only the operator can change that. '
    + 'The owner of the content can appeal the flag once, and the operator decides the appeal.';

/** Did the operator of this node make a decision? Read from who made it: the operator in person, or an agent of theirs. */
const decidedByOperator = async (storage: Storage, reviewedBy: string | undefined): Promise<boolean> =>
    !!reviewedBy && actsForOperatorAccount(storage, undefined, { principal: reviewedBy, owner: localAccountName(reviewedBy) });

/**
 * Does a flag stand against its content by the operator's decision: actioned by the operator, or upheld by
 * the operator on an appeal? Then an organism's admin does not change it: the admin can be the one who
 * wrote the content (F-ce18dfd800). What the operator dismissed is still the organism's to hide.
 */
async function standsByOperator(storage: Storage, flag: FlagRecord): Promise<boolean> {
    if (flag.status === 'actioned' && await decidedByOperator(storage, flag.reviewedBy)) return true;
    if (flag.status === 'dismissed') return false;
    const appeal = await storage.getAppealByFlagId(flag.id);
    return appeal?.status === 'upheld' && await decidedByOperator(storage, appeal.reviewedBy);
}

const SOMEONE_ELSE_DECIDED = 'Someone else already decided this report, and it is on content of your own account, so you do not change '
    + 'that decision. Another admin of the organism or the operator of this node can change it, and you can appeal the flag once.';

/** The account whose content a flag on an organism's record is about, `name@node`, or null when no account is named. */
async function contentAccount(storage: Storage, flag: FlagRecord, nodeId: string): Promise<string | null> {
    const sep = flag.targetType === 'memory' ? flag.targetId.indexOf('::') : -1;
    if (sep < 0) return null;
    let writer = flag.targetId.slice(0, sep);
    if (isAnOrganismNamespace(writer)) {
        // The organism holds the record itself, so the record names the member who wrote it.
        const record = await storage.getMemory(writer, flag.targetId.slice(sep + 2));
        writer = record ? recordWriter(record) : writer;
        if (isAnOrganismNamespace(writer)) return null;
    }
    return reporterAccount(writer, nodeId);
}

/**
 * Did another account already decide this flag, or uphold it on an appeal, while the content is the
 * caller's own? Then an organism's admin leaves that decision to the others who may change it. A report
 * nobody decided, and the caller's own earlier decision, are still the admin's to decide (security review
 * portion 72/73, 72-2; Jouni, 2026-12-27).
 */
async function decidedByAnotherOnOwnContent(deps: Deps, flag: FlagRecord, auth: ModerationAuth): Promise<boolean> {
    const { storage, config } = deps;
    const caller = reporterAccount(resolveIdentity(auth, config.nodeId), config.nodeId);
    if (await contentAccount(storage, flag, config.nodeId) !== caller) return false;
    const byAnother = (reviewedBy: string | undefined): boolean => !!reviewedBy && reporterAccount(reviewedBy, config.nodeId) !== caller;
    if (flag.status !== 'active') return byAnother(flag.reviewedBy);
    const appeal = await storage.getAppealByFlagId(flag.id);
    return appeal?.status === 'upheld' && byAnother(appeal.reviewedBy);
}

/** Decide one flag: dismissed (the content shows again) or actioned. */
export async function reviewFlag(deps: Deps, auth: ModerationAuth, id: string, newStatus: unknown) {
    const { storage } = deps;
    if (!newStatus || typeof newStatus !== 'string' || !(VALID_REVIEW_STATUSES as readonly string[]).includes(newStatus)) {
        return refuse(400, 'VALIDATION_ERROR', `Invalid status. Must be one of: ${VALID_REVIEW_STATUSES.join(', ')}`);
    }
    const existing = await storage.getFlag(id);
    if (!existing) return flagNotFound(id);

    // Phase 2.4 — Allow organism admins to moderate flags within their organism
    //
    // THE ADMIN PATH ASKS WHO IS CALLING, not whose name the call carries. It read the GHII from
    // `req.auth.owner`, which every principal acting for that person carries — so the admin's
    // own agent, holding no scope for this and never granted it, moderated in their name, and a
    // visitor signed in from another node under the same name did too, on a door whose only
    // gate is requireAuth(). The owner name is not a principal (invariant 11). Found by the AI
    // triage of 2026-09-13.
    // Moderating a flag is the node's moderation work, not an act in one person's account, so
    // the operator check writes no trail.
    const isOperator = await isOperatorCaller(storage, auth);
    let isOrganismAdmin = false;
    if (!isOperator && isOwnerPrincipal(auth) && !isForeignPrincipal(auth)) {
        const organism = await resolveOrganismForFlag(storage, existing.targetType, existing.targetId);
        if (organism) {
            // admins[] holds the bare owner name everywhere it is written (organism-lifecycle,
            // membership, workspace-access), so the comparison with the GHII alone matched nobody
            // and an organism admin got 403 here until 2026-10-16. The bare name is safe to
            // compare only because the principal test above has already refused an agent, an app,
            // an ecosystem principal and a visitor from another node. The GHII form stays for a
            // record written in that form; the appeal review asks the same two questions.
            const ghiiRecord = await storage.getGHIIByOwner(auth.owner);
            if (organism.admins.includes(auth.owner)
                || (ghiiRecord && organism.admins.includes(ghiiRecord.ghii))) {
                isOrganismAdmin = true;
            }
        }
    }
    if (!isOperator && !isOrganismAdmin) return flagNotFound(id);
    if (!isOperator && await standsByOperator(storage, existing)) return refuse(403, 'FORBIDDEN', OPERATOR_DECIDED);
    if (!isOperator && await decidedByAnotherOnOwnContent(deps, existing, auth)) return refuse(403, 'FORBIDDEN', SOMEONE_ELSE_DECIDED);

    const now = new Date().toISOString();
    // Written only on the status read above: of two decisions at once, one holds, and the other is
    // refused and tells nobody (security review portion 61a, coherence C2). A later decision reads the
    // status the earlier one wrote, so a flag can still be decided again.
    const updated = await storage.updateFlag(id, { status: newStatus as typeof VALID_REVIEW_STATUSES[number], reviewedBy: auth.sub, reviewedAt: now }, existing.status);
    if (!updated) {
        const nowFlag = await storage.getFlag(id);
        return refuse(409, 'ALREADY_REVIEWED', `The flag was decided by someone else at the same moment: ${nowFlag?.status ?? 'removed'}`);
    }
    // A decision against the content tells its owner why and how to appeal, as the privacy notice
    // promises (section 13). Before 2026-12-17 the owner heard nothing (usage watch brief, E6).
    if (newStatus === 'actioned' && existing.status !== 'actioned') await tellContentOwner(deps, existing);
    return { ok: true as const, flag: updated, existing };
}

const FLAG_REASON_WORDS: Record<string, string> = {
    unreliable: 'it was judged unreliable', inappropriate: 'it was judged inappropriate', illegal: 'it was judged illegal',
    spam: 'it was judged spam', other: 'of a report the moderator upheld',
};

/** Tell the owner of flagged content that a moderator acted on it: why, and how to appeal. Never throws. */
async function tellContentOwner(deps: Deps, flag: { id: string; targetType: string; targetId: string; reason: string }): Promise<void> {
    try {
        const owner = await getContentOwner(deps.storage, flag.targetType, flag.targetId);
        if (!owner) return;
        const ghii = ownerGhiiOf(owner);
        const why = FLAG_REASON_WORDS[flag.reason] ?? FLAG_REASON_WORDS.other;
        await notify(deps.storage, ghii, {
            type: 'flag_actioned',
            title: 'A moderator acted on your content',
            body: `Your ${flag.targetType.replace('_', ' ')} was hidden because ${why}. You can appeal once, in your own words: ask your AI to appeal flag ${flag.id}, or POST /v1/flags/${flag.id}/appeal.`,
            i18n: { key: 'flag_actioned', vars: { target: flag.targetType, reason: flag.reason, flag: flag.id } },
        });
    } catch (err) {
        logger.warn('moderation: the content owner could not be told of a decision', { flag: flag.id, error: String(err) });
    }
}

/**
 * Determine the content owner for a flagged target.
 * Returns the GAII/GHII of whoever owns the flagged content.
 */
export async function getContentOwner(storage: Storage, targetType: string, targetId: string): Promise<string | null> {
    switch (targetType) {
        case 'memory': {
            // A flag on memory carries `${ownerGaii}::${key}` (that is what POST /v1/flags stores),
            // and until 2026-09-08 the whole string was looked up as a key, so the owner of the
            // flagged record was never found and could not appeal (e2e-appeals). A bare key is
            // still accepted and searched across every agent.
            if (targetId.includes('::')) {
                const sep = targetId.indexOf('::');
                const direct = await storage.getMemory(targetId.slice(0, sep), targetId.slice(sep + 2));
                if (direct) return direct.ownerGaii;
            }
            // The records with that exact key, in an agent's namespace: read by key, not by walking
            // every agent on the node.
            for (const row of await storage.listMemoryKeysByPrefix(targetId)) {
                if (row.key !== targetId || !isValidGAII(row.ownerGaii)) continue;
                const mem = await storage.getMemory(row.ownerGaii, targetId);
                if (mem) return mem.ownerGaii;
            }
            return null;
        }
        case 'board_post': {
            // targetId could be "boardId::postId" or just postId
            // Try to find by iterating boards
            const boards = await storage.listBoards();
            for (const board of boards) {
                const post = await storage.getPost(board.id, targetId);
                if (post) return post.authorGaii;
            }
            return null;
        }
        case 'action': {
            // Actions are keyed by `${providerGaii}::${id}` in storage
            // Try to find via listing
            const actions = await storage.listActions({ includePrivate: true });
            for (const action of actions) {
                if (action.id === targetId) return action.providerGaii;
            }
            return null;
        }
        case 'agent': {
            const agent = await storage.getAgent(targetId);
            return agent ? agent.gaii : null;
        }
        default:
            return null;
    }
}

/** The content owner appeals a flag against their content, once. */
export async function appealFlag(deps: Deps, auth: ModerationAuth, flagId: string, reason: unknown) {
    const { storage, config } = deps;
    if (!reason || typeof reason !== 'string') return refuse(400, 'VALIDATION_ERROR', 'reason is required');
    if (reason.length > 10_000) return refuse(400, 'VALIDATION_ERROR', 'reason must be 10000 characters or fewer');

    const flag = await storage.getFlag(flagId);
    if (!flag) return flagToAppealNotFound(flagId);

    // Verify the caller is the content owner. An owner session's `sub` is the bare account
    // name while memory is owned by the GHII, so the resolved identity is compared as well.
    const caller = auth.sub;
    const contentOwner = await getContentOwner(storage, flag.targetType, flag.targetId);

    const callerIdentity = resolveIdentity(auth, config.nodeId);
    let isOwner = contentOwner === caller || contentOwner === callerIdentity;

    // The same account on this node: the person, their agents and their apps appeal for one another. The
    // node is part of the comparison, so a namesake from another node is not the account.
    if (!isOwner && contentOwner && isNodeAccount(auth)) isOwner = ownerGhiiOf(contentOwner) === ownerGhiiOf(callerIdentity);

    // Operators can also appeal on behalf of content owners. Admission is decided here without a
    // write; the operator trail is written only once the appeal is going to be created, so a
    // refused attempt (409 below) leaves none (secaudit 2026-10-10 I5).
    if (!isOwner && !(await isOperatorCaller(storage, auth))) return flagToAppealNotFound(flagId);

    // The check for an earlier appeal and the insert run under the run lock of this flag, so two
    // appeals sent at once store one (security review portion 61a, coherence C2).
    return inAppealOrder(storage, config, flagId, async () => {
        // Check if already appealed. Asked after the ownership check, so a non-owner never learns
        // that an appeal exists.
        const existing = await storage.getAppealByFlagId(flagId);
        if (existing) return refuse(409, 'ALREADY_APPEALED', 'This flag has already been appealed');

        // An operator's appeal for content whose owner is known writes the operator trail in that
        // owner's account; with no owner found, there is no account to write it in.
        if (!isOwner && contentOwner
            && !(await operatorOverride(storage, config, auth, { ownerOf: contentOwner, area: 'appeal', action: 'create', subject: flagId }))) {
            return refuse(403, 'ACCESS_DENIED', 'Only the content owner can appeal a flag');
        }

        const appeal = await storage.createAppeal({
            id: `appeal-${randomBytes(8).toString('hex')}`,
            flagId,
            appealedBy: caller,
            reason,
            status: 'pending',
            createdAt: new Date().toISOString(),
        });
        return { ok: true as const, appeal };
    });
}

/** The appeals the caller decides: every one for the operator, an organism's for its creator or admins. */
export async function listAppealsFor(deps: Deps, auth: ModerationAuth, query: { status?: string; page: number; perPage: number }) {
    const { storage, config } = deps;
    const { status, page, perPage } = query;
    const isOperator = await isOperatorCaller(storage, auth);

    // Find the organisms whose appeals the caller decides: the creator or an admin, in person or
    // through one of their own agents, by the rule the review and archiving ask (services/archive/archive.ts
    // archiveRoleOf). An agent attached to the organism is a member there and sees none. The list
    // read organism.admins for the owner name alone until 2026-10-16 (Jouni, 2026-10-16).
    let adminOrgIds: Set<string> | null = null;
    if (!isOperator) {
        adminOrgIds = new Set<string>();
        const principal = resolveIdentity(auth, config.nodeId);
        // The owner's memberships name the candidate organisms; archiveRoleOf decides the role.
        for (const m of await storage.listMembershipsByGhii(auth.owner)) {
            if (adminOrgIds.has(m.organismId)) continue;
            const org = await storage.getOrganism(m.organismId);
            if (!org) continue;
            const role = await archiveRoleOf(storage, org, { principal, ownerName: auth.owner });
            if (role === 'creator' || role === 'admin') adminOrgIds.add(org.id);
        }
    }

    // Must be operator or admin of at least one organism
    if (!isOperator && (!adminOrgIds || adminOrgIds.size === 0)) {
        return refuse(403, 'FORBIDDEN', 'Only operators or organism admins can list appeals');
    }

    // Fetch all appeals matching status filter
    const allAppeals = await storage.listAppeals({ status, page: 1, perPage: 10000 });

    // If organism admin (not operator), filter to appeals for their organism's content
    let filtered = allAppeals;
    if (!isOperator && adminOrgIds) {
        filtered = [];
        for (const appeal of allAppeals) {
            const flag = await storage.getFlag(appeal.flagId);
            if (!flag) continue;
            // Check if the flag targets content in an organism the caller admins
            if (flag.targetType === 'memory' && flag.targetId.includes('::')) {
                const [, ...keyParts] = flag.targetId.split('::');
                const memoryKey = keyParts.join('::');
                const orgMatch = memoryKey.match(/^organism\.([^.]+)\./);
                if (orgMatch && adminOrgIds.has(orgMatch[1])) filtered.push(appeal);
            }
        }
    }

    // Apply pagination manually
    const start = (page - 1) * perPage;
    return { ok: true as const, appeals: filtered.slice(start, start + perPage), total: filtered.length };
}

/** Decide one appeal: upheld (the flag stays) or overturned (the flag is dismissed, the content shows). */
export async function reviewAppeal(deps: Deps, auth: ModerationAuth, id: string, body: { decision?: unknown; note?: unknown }) {
    const { storage, config } = deps;
    const { decision, note } = body;
    if (!decision || typeof decision !== 'string' || !['upheld', 'overturned'].includes(decision)) {
        return refuse(400, 'VALIDATION_ERROR', 'decision is required and must be "upheld" or "overturned"');
    }
    const appeal = await storage.getAppeal(id);
    if (!appeal) return appealNotFound(id);

    // The organism's creator or an admin reviews an appeal on that organism's content, in person or
    // through one of their own agents, by the rule archiving asks (services/archive/archive.ts
    // archiveRoleOf): an agent attached to the organism is a member there whoever its owner is,
    // and the role is read for the resolved principal, never for the owner name alone. The owner
    // name used to decide it, so an attached agent of an admin decided appeals (Jouni, 2026-10-16).
    const isOperator = await isOperatorCaller(storage, auth);
    let isOrganismAdmin = false;
    const flag = isOperator ? null : await storage.getFlag(appeal.flagId);
    if (!isOperator) {
        if (flag && flag.targetType === 'memory' && flag.targetId.includes('::')) {
            const [, ...keyParts] = flag.targetId.split('::');
            const memoryKey = keyParts.join('::');
            const orgMatch = memoryKey.match(/^organism\.([^.]+)\./);
            if (orgMatch) {
                const organism = await storage.getOrganism(orgMatch[1]);
                if (organism) {
                    const role = await archiveRoleOf(storage, organism, { principal: resolveIdentity(auth, config.nodeId), ownerName: auth.owner });
                    isOrganismAdmin = role === 'creator' || role === 'admin';
                }
            }
        }
    }
    if (!isOperator && !isOrganismAdmin) return appealNotFound(id);

    // Must be pending
    if (appeal.status !== 'pending') {
        return refuse(409, 'ALREADY_REVIEWED', `Appeal has already been reviewed with decision: ${appeal.status}`);
    }
    if (flag && await standsByOperator(storage, flag)) return refuse(403, 'FORBIDDEN', OPERATOR_DECIDED);
    if (flag && await decidedByAnotherOnOwnContent(deps, flag, auth)) return refuse(403, 'FORBIDDEN', SOMEONE_ELSE_DECIDED);

    const now = new Date().toISOString();
    const reviewer = auth.sub;
    const decided = decision as 'upheld' | 'overturned';
    // The appeal is decided first, in one write made only while it is pending: of two decisions at
    // once, one holds and the other is refused, and only the one that held changes the flag (security
    // review portion 61a, coherence C2).
    const updated = await storage.updateAppeal(id, {
        status: decided,
        reviewedBy: reviewer,
        reviewNote: (note as string | undefined) ?? undefined,
        reviewedAt: now,
    }, 'pending');
    if (!updated) {
        const nowAppeal = await storage.getAppeal(id);
        return refuse(409, 'ALREADY_REVIEWED', `Appeal has already been reviewed with decision: ${nowAppeal?.status ?? 'removed'}`);
    }
    if (decided === 'overturned') {
        // Flag status -> "dismissed", content is restored. When that write fails, the appeal is pending
        // again, so the decision can be made again and the record does not say overturned for content
        // that stays hidden.
        const pendingAgain = async (): Promise<void> => {
            await storage.updateAppeal(id, { status: 'pending' }, decided)
                .catch((e: Error) => logger.warn('An appeal could not be made pending again after its flag write failed', { appeal: id, error: e.message }));
        };
        let shown: FlagRecord | null;
        try {
            // An organism's admin dismisses the flag that was read above: one decided meanwhile, by the
            // operator among others, keeps that decision.
            shown = await storage.updateFlag(appeal.flagId, { status: 'dismissed', reviewedBy: reviewer, reviewedAt: now }, flag?.status);
        } catch (err) {
            await pendingAgain();
            throw err;
        }
        if (flag && !shown) {
            await pendingAgain();
            return refuse(409, 'ALREADY_REVIEWED', 'The flag was decided by someone else at the same moment. The appeal is still waiting: read it again and decide.');
        }
    }
    // If "upheld", the flag stays active (content remains hidden)
    const relatedFlag = await storage.getFlag(appeal.flagId);
    return { ok: true as const, appeal: updated, relatedFlag };
}
