/**
 * @file src/services/content-review/decide.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A moderator opens one piece of somebody's content, and decides about it: hide it, show it
 *   again, or delete it. One implementation for /v1/moderation/content, /v1/moderation/decisions and the
 *   tools aimeat_admin_content and aimeat_admin_content_decide. How each kind is read and deleted is in
 *   kinds.ts; the decision itself, the notice to the owner and the appeal are services/moderation/.
 *
 *   WHO SEES WHAT. Content anybody could read is open to every moderator. Private content is open to an
 *   operator, and to a moderator while a report stands by somebody else with an account here who could read it
 *   when they reported it (reporter-read.ts; Jouni, 2026-12-28). A dismissed report opens nothing, and one that
 *   was acted on keeps the content open for the appeal. A message is open to neither until a
 *   person who received it reported it. What the node holds itself (moderation/accounts-behind.ts) is an
 *   operator's, whatever a report says, and another person's handover topic is shown to nobody. The answer to
 *   somebody who may not open it is that of content that does not exist.
 *
 *   WHAT IS KEPT. Opening private content and every decision write the operator trail, so the person reads
 *   in their own account that it happened. A reported message is the exception: its sender is not told
 *   that somebody read it, because that would tell them who reported it.
 * @structure ContentAct · readContent() · readContentBytes() · decideContent()
 * @usage const out = await decideContent(deps, auth, { type: 'file', id, act: 'delete', reason });
 * @version-history
 *   v1.2.0 — 2026-12-28 — A report opens private content to a moderator only when its reporter could read the
 *     content, and not once it is dismissed; the records the node's services keep are an operator's also when
 *     they are public (security review portion 85, A-9 and D-2).
 *   v1.1.0 — 2026-12-28 — Security review portion 85: what the node holds itself is an operator's (A-1), a value
 *     is shown as on the operator's memory page (A-2), a deletion is in the owner's history when it is made
 *     (A-10), `show` withdraws every decision and names what still hides the content (H-5), and an extension or
 *     a cortex is opened by any of its names (H-2).
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 5, row 7).
 */
import type { FlagRecord } from '../../storage/interface.js';
import { FLAG_REASONS, FLAG_TARGET_TYPES } from '../../models/tool-input-vocabulary.js';
import { localAccountOf, resolveIdentity } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { isServiceNamespace } from '../../utils/service-namespace.js';
import { emitChange } from '../event-bus.js';
import { accountsBehind } from '../moderation/accounts-behind.js';
import { isComponent, severalHolders, targetNamed } from '../moderation/component-target.js';
import { isVisitorReport, reporterAccount, reportsThatHide, type FlagReason } from '../moderation/flags.js';
import { liftDecision, recordDecision } from '../moderation/decision.js';
import { NODE_REPORTER, outsideModerator, reasonProblem, type ModerationAuth, type Refusal } from '../moderation/review.js';
import { moderatorCheck } from '../moderation/staff.js';
import { actionProviders, withNode, type Target, type TargetType } from '../moderation/target.js';
import { decisionHides } from '../moderation/tell-owner.js';
import { recordOperatorAction } from '../operator-record/access-audit.js';
import { deleteAppAsStaff, hideApp } from './app-acts.js';
import { KINDS, type Found, type RawBytes, type ReviewDeps } from './kinds.js';
import { reporterCouldRead } from './reporter-read.js';

export const CONTENT_ACTS = ['hide', 'show', 'delete'] as const;
export type ContentAct = typeof CONTENT_ACTS[number];

type Staff = { name: string; operator: boolean };
/** `ids`: the target's id, and the form it was asked by, which an older report may be stored under. */
interface Opened { staff: Staff; target: Target; found: Found; flags: FlagRecord[]; ids: string[] }

const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

const NOT_OPEN = 'No such content, or it is private and no report opens it. A moderator opens private content only while a report on it stands by somebody else with an account here who could read it, and a message only when a person who received it reported it. An operator opens the rest.';

/**
 * Does a report on private content open it to this moderator? One that is dismissed does not, nor one without
 * an account, by the node itself or by an account of another node. A moderator's own report opens nothing
 * either: it would be a key to every private record on the node, and a report without an account may be theirs.
 */
async function opensContent(deps: ReviewDeps, staff: Staff, target: Target, f: FlagRecord): Promise<boolean> {
    if (f.status === 'dismissed' || isVisitorReport(f)) return false;
    const reporter = localAccountOf(reporterAccount(f.flaggedBy, deps.config.nodeId));
    if (!reporter || reporter === NODE_REPORTER || reporter === staff.name) return false;
    // A flag from before the mark is asked about now.
    return f.reporterCouldRead ?? reporterCouldRead(deps, target, f.flaggedBy);
}

const isType = (type: unknown): type is TargetType => (FLAG_TARGET_TYPES as readonly unknown[]).includes(type);

/** The content behind a target, for a caller who may open it. */
async function open(deps: ReviewDeps, auth: ModerationAuth, type: unknown, id: unknown): Promise<{ ok: true; opened: Opened } | Refusal> {
    const { storage, config } = deps;
    const staff = await moderatorCheck(storage, auth);
    if (!staff.ok) return refuse(403, 'ACCESS_DENIED', 'An operator or a moderator of this node is required.');
    if (!isType(type)) return refuse(400, 'VALIDATION_ERROR', `type is one of: ${FLAG_TARGET_TYPES.join(', ')}.`);
    if (typeof id !== 'string' || !id.trim()) return refuse(400, 'VALIDATION_ERROR', 'id is the target id of a report, as aimeat_admin_flags lists it.');
    const named = await targetNamed(storage, type, id, config, { name: staff.name, staff: staff.operator ? 'operator' : 'moderator' });
    const target: Target = { type, id: named.id };
    if (named.several.length) {
        // The list of reports gives the stored name, so a plain name with a report on that one means it.
        const its = named.stored ? await storage.getFlagsByTarget(type, named.id) : [];
        if (!its.some(f => f.contentOwner)) return severalHolders(type, named);
    }
    if (type === 'action' && !target.id.includes('::')) {
        const providers = await actionProviders(storage, target.id);
        if (providers.length > 1) {
            return refuse(409, 'SEVERAL_PROVIDERS', `${providers.length} providers have an action with this id. Name the one you mean: ${providers.slice(0, 20).map(p => `${p}::${target.id}`).join(', ')}.`);
        }
    }
    const row = await KINDS[type]?.find(deps, target.id, auth);
    if (!row) return refuse(404, 'NOT_FOUND', NOT_OPEN);
    // The full identity: the operator trail writes nothing for an owner given by the account name alone.
    const found: Found = { ...row, owner: withNode(row.owner, config.nodeId) };
    const ids = [...new Set([target.id, id.trim()])];
    const flags = (await Promise.all(ids.map(one => storage.getFlagsByTarget(target.type, one)))).flat()
        // A report under another name of a component, known to be about somebody else's, is not about this one.
        .filter(f => f.targetId === target.id || !isComponent(type) || !f.contentOwner || f.contentOwner === found.owner);
    // What the node's services keep about a person is no content, whatever visibility it was stored with.
    if (!staff.operator && type === 'memory' && isServiceNamespace(row.owner ?? '')) return refuse(404, 'NOT_FOUND', NOT_OPEN);
    if (!found.open && !staff.operator) {
        // What the node holds itself is the operator's, whatever a report says.
        if ((await accountsBehind(storage, target, found.owner, config.nodeId)).node) return refuse(404, 'NOT_FOUND', NOT_OPEN);
        let opened = false;
        for (const f of flags) if ((opened = await opensContent(deps, staff, target, f))) break;
        if (!opened) return refuse(404, 'NOT_FOUND', NOT_OPEN);
    }
    return { ok: true, opened: { staff, target, found, flags, ids } };
}

async function trail(deps: ReviewDeps, auth: ModerationAuth, { staff, target, found }: Opened, action: 'read' | ContentAct): Promise<void> {
    if (!found.owner) return;
    await recordOperatorAction(deps.storage, deps.config, {
        operatorGhii: `${staff.name}@${deps.config.nodeId}`, actorGaii: resolveIdentity(auth, deps.config.nodeId),
        ownerOf: found.owner, area: 'moderation', action, subject: `${target.type}:${target.id}`.slice(0, 200),
        ...(target.type === 'message' ? { ownEvent: true } : {}),
    });
}

/** One piece of content with the reports on it, for a person who judges it. */
export async function readContent(deps: ReviewDeps, auth: ModerationAuth, type: unknown, id: unknown) {
    const out = await open(deps, auth, type, id);
    if (!out.ok) return out;
    const { staff, target, found, flags } = out.opened;
    if (found.unreadable) return refuse(404, 'NOT_FOUND', NOT_OPEN);
    if (!found.open) await trail(deps, auth, out.opened, 'read');
    const kind = KINDS[target.type]!;
    const acts: ContentAct[] = [
        ...(target.type === 'app' || decisionHides(deps.config, target.type) ? ['hide', 'show'] as const : []),
        ...((found.erase || target.type === 'app') && (staff.operator || !kind.operatorDeletes) ? ['delete'] as const : []),
    ];
    return {
        ok: true as const,
        item: {
            type: target.type, id: target.id, owner: found.owner, title: found.title, created_at: found.createdAt ?? null, url: found.url ?? null,
            open: found.open, has_file: !!found.raw, content: found.content, acts,
            reports: flags.map(f => ({ id: f.id, reason: f.reason, description: f.description ?? null, status: f.status, created_at: f.createdAt, review_note: f.reviewNote ?? null })),
        },
    };
}

/** The bytes of a file, an app or a portfolio page. */
export async function readContentBytes(deps: ReviewDeps, auth: ModerationAuth, type: unknown, id: unknown): Promise<{ ok: true; bytes: RawBytes } | Refusal> {
    const out = await open(deps, auth, type, id);
    if (!out.ok) return out;
    const bytes = await out.opened.found.raw?.();
    if (!bytes) return refuse(400, 'NOT_A_FILE', 'This kind of content has no file. Read it with GET /v1/moderation/content.');
    if (!out.opened.found.open) await trail(deps, auth, out.opened, 'read');
    return { ok: true, bytes };
}

export interface ContentDecision { type: unknown; id: unknown; act: unknown; reason?: unknown; category?: unknown }

/** What was done. `flag_id` is the decision; `still_held_by`: after `show`, the undecided reports whose number still hides it. */
export interface ContentDecided { ok: true; type: TargetType; id: string; act: ContentAct; flag_id: string | null; still_held_by?: string[] }

/** Hide, show or delete one piece of content. The owner of what is hidden or deleted is told, with the reason. */
export async function decideContent(deps: ReviewDeps, auth: ModerationAuth, input: ContentDecision): Promise<ContentDecided | Refusal> {
    const { storage, config } = deps;
    const act = input.act as ContentAct;
    if (!CONTENT_ACTS.includes(act)) return refuse(400, 'VALIDATION_ERROR', `act is one of: ${CONTENT_ACTS.join(', ')}.`);
    if (input.category !== undefined && !(FLAG_REASONS as readonly unknown[]).includes(input.category)) return refuse(400, 'VALIDATION_ERROR', `category is one of: ${FLAG_REASONS.join(', ')}.`);
    const category = input.category as FlagReason | undefined;
    const out = await open(deps, auth, input.type, input.id);
    if (!out.ok) return out;
    const { staff, target, found } = out.opened;
    const kind = KINDS[target.type]!;

    const notTheirs = await outsideModerator(deps, staff, target, found.owner);
    if (notTheirs) return notTheirs;
    if (act !== 'show') {
        const problem = reasonProblem(config, input.reason);
        if (problem) return problem;
    }
    const answer = async () => {
        emitChange('flags');
        const flags = act === 'show' ? [] : await storage.getFlagsByTarget(target.type, target.id);
        // Reports that wait for a decision can still hide it by their number; `show` decides none of them.
        const holding = act === 'show' ? await reportsThatHide(deps, target.type, target.id) : [];
        return {
            ok: true as const, type: target.type, id: target.id, act, flag_id: flags.find(f => f.status === 'actioned')?.id ?? null,
            ...(holding.length ? { still_held_by: holding } : {}),
        };
    };
    const done = async () => {
        await trail(deps, auth, out.opened, act);
        return answer();
    };
    if (act === 'show') {
        // `show` is asked for by name, so it withdraws every decision against the content, a decided report included.
        // Not under another name of an extension or a cortex: that can be the stored name of somebody else's.
        for (const id of isComponent(target.type) ? [target.id] : out.opened.ids) {
            const refused = await liftDecision(deps, auth, { type: target.type, id }, { all: true });
            if (refused) return refused;
        }
    }

    if (target.type === 'app') {
        const slash = target.id.indexOf('/');
        const asked = { owner: target.id.slice(0, slash), filename: target.id.slice(slash + 1), by: staff.name, reason: input.reason, ...(category ? { category } : {}) };
        const did = act === 'delete' ? await deleteAppAsStaff(deps, auth, asked) : await hideApp(deps, auth, { ...asked, hidden: act === 'hide' });
        return did.ok ? done() : did;
    }
    if (act === 'show') return done();
    if (act === 'hide') {
        if (!decisionHides(config, target.type)) {
            return refuse(409, 'NOT_HIDEABLE', `A decision does not hide this kind of content (${target.type}) on this node${found.erase ? '. Delete it instead' : ''}. An operator can turn on moderation.hide_closed_content, which hides every kind that has readers.`);
        }
    } else {
        if (!found.erase) return refuse(409, 'NOT_DELETABLE', `The node does not delete this kind of content (${target.type}) here.${target.type === 'account' ? ' An account is closed and erased on the operator\'s account pages.' : ''}`);
        if (kind.operatorDeletes && !staff.operator) return refuse(403, 'OPERATOR_DECIDES', `Deleting this kind of content (${target.type}) is for an operator, because it runs or holds other data. A moderator hides it.`);
        const refused = await found.erase({ principal: resolveIdentity(auth, config.nodeId), name: staff.name });
        if (refused) return refused;
        // The content is gone now, so the owner's history says so before anything else can fail.
        await trail(deps, auth, out.opened, act);
    }
    const kept = await recordDecision(deps, auth, target, {
        reason: input.reason, effect: act === 'hide' ? 'hidden' : 'deleted', ...(category ? { category } : {}), ...(found.owner ? { owner: found.owner } : {}),
    });
    if (act === 'hide') return kept.ok ? done() : kept;
    // A deletion is answered as made, as the app and component paths answer it.
    if (!kept.ok) logger.error('moderation: content was deleted, and the decision could not be stored', { target: `${target.type}:${target.id}`, code: kept.code, message: kept.message });
    return answer();
}
