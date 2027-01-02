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
 *   WHO DECIDES. A flag: the operator or a moderator (in person, or through an agent; ./staff.ts), or an
 *   organism admin in person for content inside the organism; never an admin's agent. A moderator decides
 *   nothing about their own content, an operator's or the node's own, by the accounts behind the content
 *   (outsideModerator, ./accounts-behind.ts). An appeal, once for each decision on the flag:
 *   the content's owner or one of the owner's agents, or the operator, never a moderator for somebody else.
 *   An appeal's decision: the
 *   operator, or the organism's creator or an admin, in person or through one of their own agents
 *   (services/archive/archive.ts archiveRoleOf); an agent attached to the organism decides nothing. What the
 *   operator decided against the content, only the operator changes (standsByOperator). On content of
 *   their own account an organism's admin does not change what somebody else decided, and decides a
 *   report that nobody else decided (decidedByAnotherOnOwnContent). THE ACCOUNT THAT MADE A DECISION DOES NOT
 *   DECIDE ITS APPEAL (decidedByCaller, 403 ANOTHER_DECIDES), in person or through an agent. An operator does
 *   when nobody else at the node may, and the answer says so in `ownDecision` (Jouni, 2026-12-28).
 *
 *   A MISSING ID AND ONE THE CALLER MAY NOT ACT ON HAVE ONE ANSWER (404 NOT_FOUND, flagNotFound and
 *   appealNotFound), so nobody learns from an id that somebody's content was flagged. The message says
 *   who may act, in both cases, for a caller who expected to be allowed.
 * @structure ModerationAuth · Refusal · listFlagsForReview · reasonProblem · standsByOperator ·
 *   decidedByAnotherOnOwnContent · decidedByCaller · reviewFlag · appealFlag · listAppealsFor · reviewAppeal
 * @usage
 *   const out = await reviewAppeal({ storage, config }, req.auth!, id, { decision, note });
 *   if (!out.ok) res.status(out.status).json(error(config.nodeId, out.code, out.message));
 * @version-history
 *   v1.8.0 — 2026-12-28 — The account that made a decision does not decide its appeal, and the same decision once
 *     more keeps who made it (security review portion 85, A-4).
 *   v1.7.0 — 2026-12-28 — Security review portion 85. outsideModerator asks the accounts behind the content, and
 *     what the node holds itself is the operator's (A-1, A-6). A decision made after an appeal can be appealed
 *     (A-3); the owner is told of a deletion after a hide (A-5); a moderator files no appeal for somebody else
 *     (A-4); an accepted appeal names the other decisions that still stand (H-9). A report by one of the
 *     other names of an extension or a cortex is decided on the component it names (H-2).
 *   v1.6.0 — 2026-12-27 — An organism's admin does not change what somebody else decided on a report about
 *     content of the admin's own account, nor its appeal: 403 FORBIDDEN (security review portion 72/73, 72-2).
 *   2026-12-27 — Consumer accounts phase 5: a decision reads the withheld content again (./withheld.ts), carries
 *     the moderator's reason (needed with moderation.binding_decisions) and says in which role it was made; a
 *     moderator (./staff.ts) decides as the operator does; the notice says "hidden" only when the content is
 *     (./tell-owner.ts), and the person who appealed hears the outcome. getContentOwner moved to ./target.ts.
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
import type { FlagRecord, OrganismRecord, Storage } from '../../storage/interface.js';
import { resolveIdentity, isForeignPrincipal, localAccountOf, ownerGhiiOf } from '../../utils/gaii.js';
import { isOperatorAccount } from '../../utils/operator-account.js';
import { logger } from '../../utils/logger.js';
import { isOwnerPrincipal } from '../../auth/account-security.js';
import { archiveRoleOf } from '../archive-record/state.js';
import { recordOperatorAction } from '../operator-record/access-audit.js';
import { isNodeAccount } from '../audience.js';
import { accountsBehind, type BehindTarget } from './accounts-behind.js';
import { isComponent, severalHolders, targetNamed, type NamedTarget } from './component-target.js';
import { resolveOrganismForFlag, inAppealOrder, isVisitorReport, reporterAccount } from './flags.js';
import { isAnOrganismNamespace, recordWriter } from '../place/own-namespace.js';
import { isStaffAccount, moderatorCheck } from './staff.js';
import { getContentOwner } from './target.js';
import { decisionHides, tellAppellant, tellContentOwner, type DecisionEffect } from './tell-owner.js';
import { refreshWithheld } from './withheld.js';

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
export interface Refusal { ok: false; status: number; code: string; message: string; details?: Record<string, unknown> }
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

/** The account name the node files its own decisions under: `system@<node>` (./decision.ts). */
export const NODE_REPORTER = 'system';

const OPERATOR_DECIDED = 'The operator of this node decided against this content, so only the operator can change that. '
    + 'The owner of the content can appeal the flag once, and the operator decides the appeal.';

/** The shortest and the longest reason of a decision, in characters. */
const REASON_MIN = 3;
const REASON_MAX = 1000;

/** What is wrong with the reason of a decision, or null. Without moderation.binding_decisions a reason may be left out. */
export function reasonProblem(config: Pick<AimeatConfig, 'bindingDecisions'>, reason: unknown): Refusal | null {
    if (reason !== undefined && reason !== null && typeof reason !== 'string') return refuse(400, 'VALIDATION_ERROR', 'reason is text.');
    const text = (reason ?? '').trim();
    if (text.length > REASON_MAX) return refuse(400, 'VALIDATION_ERROR', `reason is at most ${REASON_MAX} characters.`);
    if (config.bindingDecisions && text.length < REASON_MIN) {
        return refuse(400, 'REASON_REQUIRED', 'Say why in `reason`: the owner of the content reads it with the decision, and can appeal once. Where a tool takes no reason, use aimeat_admin_content_decide.');
    }
    return null;
}

/**
 * Does a flag stand against its content by the operator's decision: actioned by the operator, or upheld by
 * the operator on an appeal? Then an organism's admin does not change it: the admin can be the one who
 * wrote the content (F-ce18dfd800). What the operator dismissed is still the organism's to hide.
 */
async function standsByOperator(storage: Storage, flag: FlagRecord): Promise<boolean> {
    if (flag.status === 'actioned' && (flag.reviewedAs ? flag.reviewedAs === 'node' : await isStaffAccount(storage, flag.reviewedBy))) return true;
    if (flag.status === 'dismissed') return false;
    const appeal = await storage.getAppealByFlagId(flag.id);
    return appeal?.status === 'upheld' && await isStaffAccount(storage, appeal.reviewedBy);
}

/** Is this content a moderator's to decide about, whichever moderator it is: neither the node's own nor an operator's? */
async function forModerators(storage: Storage, behind: BehindTarget): Promise<boolean> {
    if (behind.node) return false;
    for (const name of behind.accounts) if (isOperatorAccount(await storage.getOwner(name))) return false;
    return true;
}

/**
 * What a moderator does not decide: their own content, an operator's, and what the node holds itself. Whoever
 * runs the node decides those, so the role cannot be used to clear the moderator's own content, to act against
 * an operator or to change the node's own state. Content held under an extension, an app or an organism is that
 * of the accounts behind it (./accounts-behind.ts).
 */
export async function outsideModerator(
    { storage, config }: Deps, staff: { name: string; operator: boolean }, target: { type: string; id: string }, contentOwner: string | null,
): Promise<Refusal | null> {
    if (staff.operator) return null;
    const behind = await accountsBehind(storage, target, contentOwner, config.nodeId);
    const theirs = !behind.accounts.includes(staff.name) && await forModerators(storage, behind);
    return theirs ? null : refuse(403, 'OPERATOR_DECIDES', 'A moderator does not decide about their own content, about an operator\'s or about what the node holds itself. An operator of this node decides this one.');
}

/** An app the operator hid shows again when the node's own decision about it is withdrawn. */
async function showAppAgain(storage: Storage, config: AimeatConfig, flag: Pick<FlagRecord, 'targetType' | 'targetId' | 'flaggedBy' | 'status'>): Promise<void> {
    if (flag.targetType !== 'app' || flag.flaggedBy !== `${NODE_REPORTER}@${config.nodeId}` || flag.status !== 'actioned') return;
    const slash = flag.targetId.indexOf('/');
    const app = await storage.getAppByOwnerName(flag.targetId.slice(0, slash), flag.targetId.slice(slash + 1));
    if (app?.operatorHidden) await storage.setAppOperatorHidden(app.ownerGaii, app.filename, false);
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

/** How many staff accounts of one role are read, and how many names one refusal gives. */
const STAFF_READ = 200;
const NAMES_GIVEN = 5;
const nameList = (names: string[]): string => names.slice(0, NAMES_GIVEN).join(', ') + (names.length > NAMES_GIVEN ? ` and ${names.length - NAMES_GIVEN} more` : '');

const OWN_DECISION = 'You decided the appeal of your own decision, because this node has no other operator or moderator who may decide it.';
const WITHDRAW = 'You can still withdraw the decision yourself: dismiss the flag.';

/**
 * Whether an appeal waits for somebody else, because the caller's account made the decision it is about
 * (Jouni, 2026-12-28). Null: the caller did not make it. `own`: the caller did, and decides all the same, as an
 * operator of a node where nobody else may. A refusal names who can decide: the operators and moderators for one
 * of them, and the organism's other admins for an admin, who is not told who runs the node.
 */
async function decidedByCaller(
    deps: Deps, auth: ModerationAuth, flag: FlagRecord, staff: Awaited<ReturnType<typeof moderatorCheck>>, organism: OrganismRecord | null,
): Promise<Refusal | { own: true } | null> {
    const { storage, config } = deps;
    const caller = reporterAccount(resolveIdentity(auth, config.nodeId), config.nodeId);
    if (flag.status !== 'actioned' || !flag.reviewedBy || reporterAccount(flag.reviewedBy, config.nodeId) !== caller) return null;
    const another = (who: string): Refusal => refuse(403, 'ANOTHER_DECIDES', `You made the decision that this appeal is about, so somebody else decides the appeal: ${who}. ${WITHDRAW}`);
    if (!staff.ok) {
        const writer = await contentAccount(storage, flag, config.nodeId);
        const admins = organism ? [...new Set([organism.creatorGhii, ...organism.admins].filter(Boolean).map(a => reporterAccount(a, config.nodeId)))] : [];
        const others = admins.filter(a => a !== caller && a !== writer).map(a => localAccountOf(a) ?? a);
        return another(others.length ? `another admin of the organism (${nameList(others)}) or an operator of this node` : 'an operator of this node');
    }
    const owner = flag.contentOwner ?? await getContentOwner(storage, flag.targetType, flag.targetId, config.nodeId);
    const behind = await accountsBehind(storage, { type: flag.targetType, id: flag.targetId }, owner, config.nodeId);
    const free = (name: string): boolean => name !== staff.name && !behind.accounts.includes(name);
    const operators = (await storage.listOperatorNames({ limit: STAFF_READ })).filter(free);
    const moderators = await forModerators(storage, behind)
        ? (await storage.listOperatorNames({ limit: STAFF_READ, role: 'moderator' })).filter(name => free(name) && !operators.includes(name)) : [];
    if (!operators.length && !moderators.length) return staff.operator ? { own: true } : another('an operator of this node');
    return another([
        ...(operators.length ? [`an operator of this node (${nameList(operators)})`] : []),
        ...(moderators.length ? [`a moderator (${nameList(moderators)})`] : []),
    ].join(' or '));
}

/**
 * Which extension or cortex a report means whose id is not a stored name with a known owner: the id as a
 * reporter typed it, on a report from before the stored name was looked up or on one without an account. Null
 * for every other flag, which means what it says. A plain name whose component was removed is left as it is:
 * the report can be about that one, and not about another account's that has the same name today.
 */
async function componentReported({ storage, config }: Deps, flag: FlagRecord, staff: Awaited<ReturnType<typeof moderatorCheck>>): Promise<NamedTarget | null> {
    if (!staff.ok || flag.contentOwner || flag.flaggedBy === `${NODE_REPORTER}@${config.nodeId}` || !isComponent(flag.targetType)) return null;
    const named = await targetNamed(storage, flag.targetType, flag.targetId, config, { name: staff.name, staff: staff.operator ? 'operator' : 'moderator' });
    // A signed-in report by a name that is a stored one was stored for that one.
    if (named.several.length) return named.stored && !isVisitorReport(flag) ? null : named;
    if (named.stored || named.id === flag.targetId) return null;
    return await storage.getReleasedComponentName(flag.targetType, flag.targetId) ? null : named;
}

/**
 * Decide one flag: dismissed (the content shows again) or actioned. `reason` is why, in words the owner of the
 * content reads. `effect` is what the caller has done to the content itself, when it did more than decide.
 */
export async function reviewFlag(deps: Deps, auth: ModerationAuth, id: string, newStatus: unknown, more: { reason?: unknown; effect?: DecisionEffect } = {}) {
    const { storage, config } = deps;
    if (!newStatus || typeof newStatus !== 'string' || !(VALID_REVIEW_STATUSES as readonly string[]).includes(newStatus)) {
        return refuse(400, 'VALIDATION_ERROR', `Invalid status. Must be one of: ${VALID_REVIEW_STATUSES.join(', ')}`);
    }
    if (newStatus === 'actioned') {
        const problem = reasonProblem(config, more.reason);
        if (problem) return problem;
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
    // the operator check writes no trail. A moderator (./staff.ts) decides as the operator does.
    const staff = await moderatorCheck(storage, auth);
    const isOperator = staff.ok;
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
    const named = await componentReported(deps, existing, staff);
    // A decision against content is not made by a name that several have; a report that is set aside needs no name.
    if (named?.several.length && newStatus === 'actioned') return severalHolders(existing.targetType, named);
    const targetId = named?.id ?? existing.targetId;
    const contentOwner = existing.contentOwner ?? (named?.several.length ? null : await getContentOwner(storage, existing.targetType, targetId, config.nodeId));
    const notTheirs = staff.ok ? await outsideModerator(deps, staff, { type: existing.targetType, id: targetId }, contentOwner) : null;
    if (notTheirs) return notTheirs;
    if (!isOperator && await standsByOperator(storage, existing)) return refuse(403, 'FORBIDDEN', OPERATOR_DECIDED);
    if (!isOperator && await decidedByAnotherOnOwnContent(deps, existing, auth)) return refuse(403, 'FORBIDDEN', SOMEONE_ELSE_DECIDED);

    const effect = more.effect ?? (decisionHides(config, existing.targetType) ? 'hidden' : 'noted');
    const reviewNote = typeof more.reason === 'string' && more.reason.trim() ? more.reason.trim() : undefined;
    // A decision against the content that its owner has not heard of: the first one, a deletion of what was
    // only hidden, and a component switched off for a reason of its own. The same decision once more is none.
    const newToOwner = newStatus === 'actioned'
        && (existing.status !== 'actioned' || effect === 'deleted' || (effect === 'stopped' && reviewNote !== (existing.reviewNote ?? undefined)));
    // The time of the decision that stands, which an appeal is about (appealFlag).
    const reviewedAt = newStatus === 'actioned' && !newToOwner && existing.reviewedAt ? existing.reviewedAt : new Date().toISOString();
    // And who made it, who does not decide that appeal (decidedByCaller). The node's decision after an
    // organism's admin's is a decision of its own.
    const reviewedAs = isOperator ? 'node' : 'organism';
    const reviewedBy = newStatus === 'actioned' && !newToOwner && existing.reviewedBy && existing.reviewedAs === reviewedAs ? existing.reviewedBy : auth.sub;
    // Written only on the status read above: of two decisions at once, one holds, and the other is
    // refused and tells nobody (security review portion 61a, coherence C2). A later decision reads the
    // status the earlier one wrote, so a flag can still be decided again.
    const updated = await storage.updateFlag(id, {
        status: newStatus as typeof VALID_REVIEW_STATUSES[number], reviewedBy, reviewedAt, reviewNote, reviewedAs,
        ...(contentOwner && !existing.contentOwner ? { contentOwner } : {}),
        ...(targetId !== existing.targetId ? { targetId } : {}),
    }, existing.status);
    if (!updated) {
        const nowFlag = await storage.getFlag(id);
        return refuse(409, 'ALREADY_REVIEWED', `The flag was decided by someone else at the same moment: ${nowFlag?.status ?? 'removed'}`);
    }
    if (newStatus === 'dismissed') await showAppAgain(storage, config, existing);
    await refreshWithheld();
    // A decision against the content tells its owner why and how to appeal, as the privacy notice
    // promises (section 13). Before 2026-12-17 the owner heard nothing (usage watch brief, E6).
    if (newToOwner) await tellContentOwner(deps, updated, effect);
    return { ok: true as const, flag: updated, existing };
}

/**
 * The content owner appeals a flag against their content, once for each decision on it: a flag is decided
 * again on the same row, and what came after the earlier appeal has not been appealed.
 */
export async function appealFlag(deps: Deps, auth: ModerationAuth, flagId: string, reason: unknown) {
    const { storage, config } = deps;
    if (!reason || typeof reason !== 'string') return refuse(400, 'VALIDATION_ERROR', 'reason is required');
    if (reason.length > 10_000) return refuse(400, 'VALIDATION_ERROR', 'reason must be 10000 characters or fewer');

    const flag = await storage.getFlag(flagId);
    if (!flag) return flagToAppealNotFound(flagId);

    // Verify the caller is the content owner. An owner session's `sub` is the bare account
    // name while memory is owned by the GHII, so the resolved identity is compared as well.
    const caller = auth.sub;
    const contentOwner = flag.contentOwner ?? await getContentOwner(storage, flag.targetType, flag.targetId, config.nodeId);

    const callerIdentity = resolveIdentity(auth, config.nodeId);
    let isOwner = contentOwner === caller || contentOwner === callerIdentity;

    // The same account on this node: the person, their agents and their apps appeal for one another. The
    // node is part of the comparison, so a namesake from another node is not the account.
    if (!isOwner && contentOwner && isNodeAccount(auth)) isOwner = ownerGhiiOf(contentOwner) === ownerGhiiOf(callerIdentity);

    // Operators can also appeal on behalf of content owners, and a moderator cannot: the owner appeals once, so
    // an appeal by whoever decided would take the owner's place. Admission is decided here without a
    // write; the operator trail is written only once the appeal is going to be created, so a
    // refused attempt (409 below) leaves none (secaudit 2026-10-10 I5).
    const staff = isOwner ? null : await moderatorCheck(storage, auth);
    if (!isOwner && !(staff?.ok && staff.operator)) return flagToAppealNotFound(flagId);

    // The check for an earlier appeal and the insert run under the run lock of this flag, so two
    // appeals sent at once store one (security review portion 61a, coherence C2).
    return inAppealOrder(storage, config, flagId, async () => {
        // Check if already appealed. Asked after the ownership check, so a non-owner never learns
        // that an appeal exists.
        const existing = await storage.getAppealByFlagId(flagId);
        if (existing) {
            const now = await storage.getFlag(flagId);
            const decidedSince = existing.status !== 'pending' && now?.status === 'actioned' && Date.parse(now.reviewedAt ?? '') > Date.parse(existing.createdAt);
            if (!decidedSince) return refuse(409, 'ALREADY_APPEALED', 'This flag has already been appealed');
        }

        // An operator's appeal for content whose owner is known writes the operator trail in that
        // owner's account; with no owner found, there is no account to write it in.
        if (staff?.ok && contentOwner) {
            await recordOperatorAction(storage, config, {
                operatorGhii: `${staff.name}@${config.nodeId}`, actorGaii: callerIdentity,
                ownerOf: contentOwner, area: 'appeal', action: 'create', subject: flagId,
            });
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
    const isOperator = (await moderatorCheck(storage, auth)).ok;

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
    const staff = await moderatorCheck(storage, auth);
    const isOperator = staff.ok;
    let isOrganismAdmin = false;
    let organism: OrganismRecord | null = null;
    const appealed = await storage.getFlag(appeal.flagId);
    const flag = isOperator ? null : appealed;
    if (!isOperator) {
        if (flag && flag.targetType === 'memory' && flag.targetId.includes('::')) {
            const [, ...keyParts] = flag.targetId.split('::');
            const memoryKey = keyParts.join('::');
            const orgMatch = memoryKey.match(/^organism\.([^.]+)\./);
            if (orgMatch) {
                organism = await storage.getOrganism(orgMatch[1]);
                if (organism) {
                    const role = await archiveRoleOf(storage, organism, { principal: resolveIdentity(auth, config.nodeId), ownerName: auth.owner });
                    isOrganismAdmin = role === 'creator' || role === 'admin';
                }
            }
        }
    }
    if (!isOperator && !isOrganismAdmin) return appealNotFound(id);
    const notTheirs = staff.ok && appealed
        ? await outsideModerator(deps, staff, { type: appealed.targetType, id: appealed.targetId },
            appealed.contentOwner ?? await getContentOwner(storage, appealed.targetType, appealed.targetId, config.nodeId)) : null;
    if (notTheirs) return notTheirs;

    // Must be pending
    if (appeal.status !== 'pending') {
        return refuse(409, 'ALREADY_REVIEWED', `Appeal has already been reviewed with decision: ${appeal.status}`);
    }
    if (flag && await standsByOperator(storage, flag)) return refuse(403, 'FORBIDDEN', OPERATOR_DECIDED);
    if (flag && await decidedByAnotherOnOwnContent(deps, flag, auth)) return refuse(403, 'FORBIDDEN', SOMEONE_ELSE_DECIDED);
    const mine = appealed ? await decidedByCaller(deps, auth, appealed, staff, organism) : null;
    if (mine && 'code' in mine) return mine;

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
    if (decided === 'overturned' && appealed) await showAppAgain(storage, config, appealed);
    await refreshWithheld();
    // Another decision on the same content is not withdrawn with this one, because it can have a reason of
    // its own: the moderator's answer and the notice to the appellant name it.
    const stillHeldBy = decided === 'overturned' && appealed
        ? (await storage.getFlagsByTarget(appealed.targetType, appealed.targetId)).filter(f => f.status === 'actioned' && f.id !== appealed.id).map(f => f.id) : [];
    await tellAppellant(deps, updated, decided, stillHeldBy);
    // If "upheld", the flag stays active (content remains hidden)
    const relatedFlag = await storage.getFlag(appeal.flagId);
    return { ok: true as const, appeal: { ...updated, ...(stillHeldBy.length ? { stillHeldBy } : {}), ...(mine ? { ownDecision: OWN_DECISION } : {}) }, relatedFlag };
}
