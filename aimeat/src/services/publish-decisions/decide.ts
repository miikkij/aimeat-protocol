/**
 * @file src/services/publish-decisions/decide.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reading and deciding publish requests (plan doc-mvcn6c7e4e5q, V4.3). The ask at a door
 *   is ask.ts.
 *
 *   THE DECISION. decidePublishRequest(): who may decide is policy.ts. The request is re-validated
 *   (still waiting, not expired) and the applier of its kind (appliers.ts) makes the target public as
 *   the owner. An applier that finds the target changed since the request (deleted, edited, its
 *   level changed) answers why, and the request is settled `outdated`: the owner approved what they
 *   saw, never something else.
 *
 *   WHO SEES WHICH. The owner and the owner's agents see every request of the account, because an
 *   agent may decide one. An app grant sees the requests it filed.
 *
 *   ONE IMPLEMENTATION, EVERY DOOR. The REST routes (routes/publish-requests.ts) and the MCP tool
 *   aimeat_publish_requests call these functions.
 * @structure PublishViewer · listPublishRequestsFor · readPublishRequestFor · decidePublishRequest
 * @usage const out = await decidePublishRequest({ storage, config }, viewer, id, 'approve');
 * @version-history
 *   2027-01-02 — One decision of an account at a time across the node's processes (publish-requests/queue.ts):
 *     an approval and a decline in two processes were both carried out.
 *   2026-12-30 — An approval that names an earlier revision is refused with 409 REQUEST_CHANGED for every
 *     kind that binds content, an extension's code first (publish-requests/revision.ts; security review
 *     portion 98, F1).
 *   2026-12-26 — An app sees and answers for its own requests only: another publisher's app of the same
 *     file name in the account is a different one (security review portion 76, F-22f28f9f61).
 *   v1.10.0 — 2026-12-17 — A question about a program on a computer is read with every agent's text under
 *     its hash, each named (`programs`), and the agent that asked (`asked_by`), in the list and read alone
 *     (apply-connector-program.ts connectorProgramDetail; decision 2026-12-17, F-9a22ea9dc4).
 *   v1.9.0 — 2026-12-14 — An approval of a grouped request (`public-update`) that names the revision of
 *     the list it was shown is refused with 409 REQUEST_CHANGED when an item joined or got new content
 *     since; nothing is applied, the request keeps waiting and its notice shows the list as it is now.
 *     The notice's Approve names it, so a writer's replacement after the owner read the notice is no
 *     longer applied by that press (F-d78d3d2e8f). A decision without a revision is taken as before.
 *   v1.8.0 — 2026-12-13 — An approved grouped request (`public-update`) names in `outcome.skipped` the
 *     items it left as they were, and one request read alone lists all of its items.
 *   v1.7.1 — 2026-11-28 — `outside` asks caller.anonymous, which covers the minted anonymous token (secaudit2026nov26).
 *   v1.7.0 — 2026-10-30 — The applier is told who pressed approve and whether a person or an AI, so a
 *     kind that only the owner in person may allow checks it again before it writes (apply-card-adult.ts;
 *     secaudit2026oct26 round 8c, commerce-07).
 *   v1.6.0 — 2026-10-29 — A declined request runs its kind's decliner, when it has one (appliers.ts
 *     PUBLISH_DECLINERS: an older accountant grant is removed; secaudit2026oct26 round 8c).
 *   v1.5.0 — 2026-10-30 — A declined `cortex-holder` request can be approved later by its owner: the
 *     Don't allow holds the apps back until the owner changes it (secaudit2026oct26 round 8c).
 *   v1.4.0 — 2026-10-29 — The one who asked reads its own request in the account it asked (`account`),
 *     so a principal of another account sees its question pending (secaudit2026oct26 round 8c).
 *   v1.3.0 — 2026-10-25 — A request that makes nothing public is answered under
 *     approvalDecisionRefusal, and an operator reads and answers the operators' question of another
 *     account by naming it (`account`) (secaudit2026oct22, the developer's approval standard).
 *   v1.2.0 — 2026-10-21 — Approving a request also applies its waiting parts (parts.ts), each checked
 *     as its own request; declining it declines them (store.ts). A part decided on its own decides only
 *     itself, and a request without parts is unchanged (the developer's one-press decision).
 *   v1.1.0 — 2026-10-18 — An approval is held to the label's audience cap again before the applier
 *     runs; a refused one is settled outdated and answered 409 LABEL_CAPS_AUDIENCE (cap-recheck.ts;
 *     plan doc-mvdipuyqraas, L3.3).
 *   v1.0.0 — 2026-10-18 — Initial (plan doc-mvcn6c7e4e5q, V4.3).
 */
import { callerPrincipal } from '../../utils/gaii.js';
import type { CallerContext } from '../caller-context.js';
import {
  settlePublishRequest, readPublishRequest, listPublishRequests, summarizePublishRequest,
  effectiveState, requesterName, sameRequester,
  type PublishRequest, type PublishRequestFail, type PublishStoreCtx,
} from '../publish-requests/store.js';
import { inPublishQueue } from '../publish-requests/queue.js';
import { publishDecisionRefusal, approvalDecisionRefusal, publishRequestExpired } from '../publish-requests/policy.js';
import { PUBLISH_APPLIERS, PUBLISH_DECLINERS } from './internal/appliers.js';
import { accountGhii } from '../publish-requests/ask.js';
import { requestCapRefusal } from './cap-recheck.js';
import { requestRevision, revisionChangedMessage } from '../publish-requests/revision.js';
import { refreshPublicUpdateNotice } from '../publish-requests/public-update-notice.js';
import { connectorProgramDetail } from './internal/apply-connector-program.js';

/**
 * A request as it is read: summarizePublishRequest, and for a question about a program on a computer,
 * every agent's text under its hash, each named, and the agent that asked (connectorProgramDetail).
 */
async function requestAsRead(ctx: PublishStoreCtx, ownerGhii: string, r: PublishRequest, now = Date.now(), opts: { allItems?: boolean } = {}) {
  const summary = summarizePublishRequest(r, now, opts);
  if (r.kind !== 'connector-program') return summary;
  const detail = await connectorProgramDetail(ctx, ownerGhii, r);
  return detail ? { ...summary, ...detail } : summary;
}

const fail =(status: number, code: string, message: string): PublishRequestFail => ({ ok: false, status, code, message });

/** Who is reading or deciding: the session's caller object, and an app grant's `owner/filename`. */
export interface PublishViewer {
  caller: CallerContext;
  app?: string;
}

const NO_REQUESTS_HERE = 'A session from another node, or one signed in as nobody, has no requests here.';
const outside = (v: PublishViewer) => v.caller.kind === 'visitor' || v.caller.anonymous;

/**
 * An app sees the requests it filed; the owner and the owner's agents see all of the account's. Its
 * own reference is compared beside its name, which another publisher's app may share (sameRequester).
 */
function visibleTo(ctx: PublishStoreCtx, v: PublishViewer, r: PublishRequest): boolean {
  if (v.caller.kind !== 'app' && v.caller.kind !== 'ecosystem') return true;
  const app = v.app ? { app: v.app } : {};
  return sameRequester(r.requested_by, { principal: callerPrincipal({ ...v.caller.auth, ...app }, ctx.config.nodeId), ...app });
}

export async function listPublishRequestsFor(ctx: PublishStoreCtx, viewer: PublishViewer) {
  if (outside(viewer)) return fail(403, 'ACCESS_DENIED', NO_REQUESTS_HERE);
  const ownerGhii = accountGhii(viewer.caller.owner, ctx.config.nodeId);
  const all = await listPublishRequests(ctx.storage, ownerGhii);
  const mine = all.filter(r => visibleTo(ctx, viewer, r));
  const now = Date.now();
  return {
    ok: true as const,
    requests: await Promise.all(mine.map(r => requestAsRead(ctx, ownerGhii, r, now))),
    waiting: mine.filter(r => effectiveState(r, now) === 'awaiting_owner').length,
  };
}

/**
 * The account a request is read in. The caller's own, unless `account` names another one and the
 * caller is an operator caller: an operator answers the operators' questions of every account from
 * their own session (services/permission/approval-standard.ts). Null when the caller may not look there.
 */
async function accountFor(ctx: PublishStoreCtx, viewer: PublishViewer, account: unknown): Promise<{ ghii: string; foreign: boolean } | null> {
  const own = accountGhii(viewer.caller.owner, ctx.config.nodeId);
  if (typeof account !== 'string' || !account.trim()) return { ghii: own, foreign: false };
  const named = accountGhii(account.trim(), ctx.config.nodeId);
  if (named === own) return { ghii: own, foreign: false };
  return (await viewer.caller.operator()) ? { ghii: named, foreign: true } : null;
}

/**
 * The kinds whose Don't allow keeps something held back that the owner may later release by approving
 * the same request: an app held from a cortex's new holder (services/cortex/holder-change.ts). For
 * every other kind a decided request stays decided, as before.
 */
const REVERSIBLE_KINDS: ReadonlySet<string> = new Set(['cortex-holder']);

/** Did this viewer ask it: its principal, its GHII in person, or its token's subject? */
function askedBy(v: PublishViewer, r: PublishRequest): boolean {
  const me = [v.caller.principal, v.caller.auth.sub, ...(v.caller.inPerson ? [v.caller.ownerGhii] : [])];
  return me.includes(r.requested_by.principal) || me.includes(r.requested_by.sub);
}

/** A request in another account is visible to an operator only when the operators answer it. */
const operatorsQuestion = (r: PublishRequest) => r.approval?.approver === 'operators';

export async function readPublishRequestFor(ctx: PublishStoreCtx, viewer: PublishViewer, id: string, account?: unknown) {
  if (outside(viewer)) return fail(403, 'ACCESS_DENIED', NO_REQUESTS_HERE);
  const where = await accountFor(ctx, viewer, account);
  if (!where) {
    // The one who asked reads its own question in the account it asked, as pending until it is
    // answered (the approval standard, rule 3; secaudit2026oct26 round 8c, a cortex's new holder).
    const askedIn = typeof account === 'string' && account.trim() ? accountGhii(account.trim(), ctx.config.nodeId) : null;
    const asked = askedIn ? await readPublishRequest(ctx.storage, askedIn, id) : null;
    if (asked && askedIn && askedBy(viewer, asked)) return { ok: true as const, request: await requestAsRead(ctx, askedIn, asked) };
    return fail(404, 'NOT_FOUND', 'No such request on this account.');
  }
  const r = await readPublishRequest(ctx.storage, where.ghii, id);
  if (!r || (where.foreign ? !operatorsQuestion(r) : !visibleTo(ctx, viewer, r))) return fail(404, 'NOT_FOUND', 'No such request on this account.');
  return { ok: true as const, request: await requestAsRead(ctx, where.ghii, r, Date.now(), { allItems: true }) };
}

/**
 * Approve or decline one request. An approval makes the target public as the owner, through the
 * applier of its kind; a target that changed since the request settles it `outdated` instead. A
 * request that makes nothing public (`approval`) is answered under approvalDecisionRefusal, in the
 * account `account` names when an operator answers another account's question.
 */
export async function decidePublishRequest(
  ctx: PublishStoreCtx, decider: PublishViewer, id: string, decision: unknown, account?: unknown, revision?: unknown,
) {
  if (decision !== 'approve' && decision !== 'decline') return fail(400, 'INVALID_INPUT', 'decision is "approve" or "decline".');
  if (outside(decider)) return fail(403, 'ACCESS_DENIED', NO_REQUESTS_HERE);
  const where = await accountFor(ctx, decider, account);
  if (!where) return fail(404, 'NOT_FOUND', 'No such request on this account.');
  const ownerGhii = where.ghii;
  return inPublishQueue(ctx, ownerGhii, async () => {
    const request = await readPublishRequest(ctx.storage, ownerGhii, id);
    if (!request || (where.foreign ? !operatorsQuestion(request) : !visibleTo(ctx, decider, request))) {
      return fail(404, 'NOT_FOUND', 'No such request on this account.');
    }
    const refusal = request.approval
      ? approvalDecisionRefusal(decider.caller, { ...request, approval: request.approval }, decision,
        request.approval.approver === 'operators' && await decider.caller.operator())
      : publishDecisionRefusal(decider.caller, request, decision);
    if (refusal) return { ok: false as const, ...refusal };
    // A Don't allow that holds something back stays until the owner changes it, and the owner may
    // change it on the same request: approving it then is the release (REVERSIBLE_KINDS).
    const reversal = request.state === 'declined' && decision === 'approve' && REVERSIBLE_KINDS.has(request.kind);
    if (request.state !== 'awaiting_owner' && !reversal) {
      return fail(409, 'ALREADY_DECIDED', `This request is already ${request.state}. Nothing changed.`);
    }
    if (!reversal && publishRequestExpired(request, Date.now())) {
      await settlePublishRequest(ctx, ownerGhii, request, 'expired', { by: null });
      return fail(410, 'EXPIRED', 'This request expired before anyone decided it. Nothing was made public. The one who asked can ask again.');
    }
    // The person who pressed, by their own account: an operator answering another account is not that account.
    const by = decider.caller.inPerson ? decider.caller.ownerGhii : decider.caller.principal;
    if (decision === 'decline') {
      // A declined parent declines its waiting parts too (store.ts settlePublishRequest).
      const settled = await settlePublishRequest(ctx, ownerGhii, request, 'declined', { by });
      // A kind whose "Don't allow" changes something (appliers.ts PUBLISH_DECLINERS).
      await PUBLISH_DECLINERS[request.kind]?.(ctx, ownerGhii, request);
      return { ok: true as const, decision, request: summarizePublishRequest(settled) };
    }
    // An approval that names the revision it was shown (the notice's button does) applies only that:
    // a grouped request's list, or the content of any other request (publish-requests/revision.ts).
    // What came since was not shown, so nothing is applied and the request keeps waiting. The notice
    // of a grouped request is brought to the list as it stands now (F-d78d3d2e8f); every other one was
    // announced again when it moved (store.ts). A decision that names no revision is taken as before.
    const revisionNow = requestRevision(request);
    if (revisionNow && typeof revision === 'string' && revision !== revisionNow) {
      if (request.kind === 'public-update') await refreshPublicUpdateNotice(ctx.storage, ownerGhii, request, requesterName(request.requested_by));
      return fail(409, 'REQUEST_CHANGED', revisionChangedMessage(request));
    }
    const kind = decider.caller.kind === 'agent' ? 'ai' as const : 'human' as const;
    const out = await approveOne(ctx, ownerGhii, request, by, kind);
    if (!out.ok) return out;
    // One press decides the parts too (parts.ts): each waiting part is checked and applied as its own
    // request, so a part whose content changed is settled outdated without undoing the parent.
    for (const id of request.parts ?? []) {
      const part = await readPublishRequest(ctx.storage, ownerGhii, id);
      if (!part || part.state !== 'awaiting_owner' || part.part_of !== request.id) continue;
      await approveOne(ctx, ownerGhii, part, by, kind, true);
    }
    return { ok: true as const, decision, request: summarizePublishRequest(out.settled) };
  });
}

/**
 * Apply one approved request: the label's audience cap again, then the applier of its kind. A refusal
 * settles it outdated and answers why; `withParent` marks a part decided by its parent's press.
 */
async function approveOne(
  ctx: PublishStoreCtx, ownerGhii: string, request: PublishRequest, by: string, kind: 'ai' | 'human', withParent = false,
): Promise<{ ok: true; settled: PublishRequest } | PublishRequestFail> {
  // The label's audience cap is asked again before anything is applied (plan doc-mvdipuyqraas,
  // L3.3): a request never carries content past it, whoever approves.
  const capped = await requestCapRefusal(ctx, ownerGhii, request, { principal: by, kind });
  if (capped) {
    await settlePublishRequest(ctx, ownerGhii, request, 'outdated', { by, withParent, outcome: { reason: capped.message } });
    return fail(409, 'LABEL_CAPS_AUDIENCE', `${capped.message} The request is closed; nothing was made public.`);
  }
  const applier = PUBLISH_APPLIERS[request.kind];
  const applied = applier
    ? await applier(ctx, ownerGhii, request, { by, kind })
    : { ok: false as const, reason: 'this kind of content cannot be made public through a request on this node' };
  if (!applied.ok) {
    await settlePublishRequest(ctx, ownerGhii, request, 'outdated', { by, withParent, outcome: { reason: applied.reason } });
    return fail(409, 'OUTDATED', `This can no longer be made public as asked: ${applied.reason}. Nothing was made public. ${requesterName(request.requested_by)} can ask again.`);
  }
  // A grouped request names the items it left as they were (apply-public-update.ts).
  const outcome = applied.url || applied.skipped?.length
    ? { ...(applied.url ? { url: applied.url } : {}), ...(applied.skipped?.length ? { skipped: applied.skipped } : {}) }
    : null;
  const settled = await settlePublishRequest(ctx, ownerGhii, request, 'approved', { by, withParent, outcome });
  return { ok: true, settled };
}
