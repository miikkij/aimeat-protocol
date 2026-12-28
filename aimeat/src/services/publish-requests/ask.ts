/**
 * @file src/services/publish-requests/ask.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The ask at a door that can make something public (plan doc-mvcn6c7e4e5q, V4.3), in two
 *   steps and one answer.
 *
 *   publishAskOf() runs before anything is stored and says: go ahead, refuse (nobody here to ask), or
 *   ask the owner. On an ask the door stores the content at the level it had (a new record or file:
 *   private) and then files the request with fileAsk(). The caller gets 202 with
 *   publishRequestedBody(): what waits, until when, and the address the owner approves at. So an
 *   agent never hears only "no": it hears what to tell the person.
 *
 *   Its own file, apart from decide.ts, because the doors import it and decide.ts imports the
 *   appliers, which import the doors' services: one file for both would be an import cycle.
 * @structure PublishAsk · accountGhii · publishAskOf · NO_CONTENT_AT_FILING · fileAsk · requesterOf · publishRequestedBody
 * @usage
 *   const ask = publishAskOf(ctx, callerOf(req, config.nodeId, storage), req.auth?.app);
 *   if (ask.kind === 'refused') return res.status(ask.status).json(error(nodeId, ask.code, ask.message));
 *   ... store at the level it had ...
 *   if (ask.kind === 'ask') { const filed = await fileAsk(ctx, caller.owner, ask.requester, draft); ... 202 }
 * @version-history
 *   2026-12-28 — The answer of a cortex request names the boards that open with it (`opens`; security
 *     review portion 87, C-1).
 *   2026-12-26 — The requester of an app grant names the app (`app`, security review portion 76).
 *   2026-12-14 — A cortex request whose library had already moved past the named version when it was
 *     filed binds NO_CONTENT_AT_FILING, a digest no content matches. It was filed with no digest and
 *     held to its version alone, and a cortex's version is whatever its manifest says, so a redeploy
 *     under that version later was published without the owner seeing it (F-854053f8c6).
 *     A file request binds the sha256 of the file's bytes (`target.digest`) beside its creation time
 *     and size, which an overwrite could match.
 *   2026-12-13 — publishAskOf takes `quiet`: a change to an item that is public already asks the same
 *     gate without a line on the owner's feed (public-update.ts).
 *   2026-11-20 — publishAskOf notes an agent that made something public on publish:public past the
 *     node's gate, for the owner's feed (services/ai-standing/use.ts).
 *   2026-10-25 — requesterOf(), and publishRequestedBody answers a request that makes nothing public
 *     with who answers it, what it asks and why, and pending until then (secaudit2026oct22, the
 *     developer's approval standard).
 *   2026-10-22 — fileAsk binds the content digest of a user skill (its files) and of a cortex (its
 *     manifest and served libraries) as `target.digest` (content-digests.ts): a skill deleted and
 *     created again restarts at 1.0.0, and a cortex takes a new manifest under the same version
 *     (secaudit 2026-10, apply-skill.ts:applySkillPublish:semver-restarts-on-delete-recreate,
 *     apply-cortex.ts:applyCortexPublish:version-not-bound-to-manifest-or-reinstalled-libs).
 *   2026-10-20 — fileAsk binds the content digest of a memory record (`target.digest`) and of each
 *     named knowledge entry (`target.entry_digests`) beside the versions (secaudit 2026-10,
 *     apply-memory.ts:applyMemoryPublish:version-restarts-on-bin-takeover).
 *   v1.0.0 — 2026-10-18 — Initial (plan doc-mvcn6c7e4e5q, V4.3).
 */
import { callerPrincipal } from '../../utils/gaii.js';
import type { CallerContext } from '../caller-context.js';
import { publishGateDecision } from '../publishing/publish-gate.js';
import {
  filePublishRequest, approveUrl, memoryValueDigest,
  type PublishRequest, type PublishRequestDraft, type PublishRequester, type PublishStoreCtx,
} from './store.js';
import { opensWords } from './internal/opens.js';
import { userSkillContent, cortexContentDigest, storedFileDigest } from './content-digests.js';
import { logger } from '../../utils/logger.js';
import { noteStandingUse } from '../ai-standing/use.js';
import { PUBLISH_PUBLIC_SCOPE } from '../../utils/scope-coverage.js';

export type PublishAsk =
  | { kind: 'allowed' }
  | { kind: 'refused'; status: 403; code: string; message: string }
  | { kind: 'ask'; requester: PublishRequester };

/** The owner's GHII from an account name (a token's `owner`) or a GHII. */
export function accountGhii(owner: string, nodeId: string): string {
  return owner.includes('@') ? owner : `${owner}@${nodeId}`;
}

/**
 * May the caller make it public, and if not, who is asking the owner. Asked before anything is
 * stored. `app` is an app grant's `owner/filename`, which names the app in the request.
 */
export function publishAskOf(ctx: PublishStoreCtx, caller: CallerContext, app?: string, opts: { quiet?: boolean } = {}): PublishAsk {
  const d = publishGateDecision(ctx.config, caller);
  if (d.allowed) {
    // An agent that makes something public on publish:public, where the node's gate would otherwise
    // have asked the owner, acted without asking: one line on the owner's feed per day
    // (services/ai-standing/use.ts). `quiet`: a change to something public already makes nothing
    // public, so it adds no line (public-update.ts).
    if (!opts.quiet && caller.kind === 'agent' && (ctx.config.publishGate ?? 'off') !== 'off') noteStandingUse(caller.principal, [PUBLISH_PUBLIC_SCOPE], 'make public');
    return { kind: 'allowed' };
  }
  if (d.ask === null) return { kind: 'refused', status: d.status, code: d.code, message: d.message };
  // An app is named eco:<app>#<owner>@<node> (callerPrincipal); an agent by its GAII.
  const principal = d.ask === 'app'
    ? callerPrincipal({ ...caller.auth, ...(app ? { app } : {}) }, ctx.config.nodeId)
    : caller.principal;
  return { kind: 'ask', requester: { principal, kind: d.ask, sub: caller.auth.sub, ...(d.ask === 'app' && app ? { app } : {}) } };
}

/**
 * The digest a cortex request binds when the library had already moved past the named version at
 * filing: never the digest of any content, so the applier's digest compare refuses the request even
 * when a redeploy later writes the same version string with another manifest. A cortex's version is
 * whatever its manifest says, so the version alone binds nothing (finding F-854053f8c6). A request
 * without a digest is still held to its version alone (apply-cortex.ts, the requests filed before the
 * digests existed).
 *
 * The other kinds keep binding nothing in that case, because their version cannot come back: a
 * memory record or knowledge entry gets a higher version on every write, a binned one included
 * (storage setMemory), and every delete an agent reaches settles the requests on it (memory-bin/bin.ts,
 * settleRequestsForBinnedRecord); a skill's version only goes up (skills.ts bumpPatch), and deleting
 * it settles its requests (settleRequestsForRemovedTarget).
 */
export const NO_CONTENT_AT_FILING = 'none: the content had moved past this version when the request was filed';

/**
 * The content digests a memory, knowledge, skill, cortex or file request binds beside the versions it
 * names, read from the content as it stands at filing. Content whose version is no longer the one
 * named gets no digest, which the version check refuses on approval, except a cortex, which binds
 * NO_CONTENT_AT_FILING (above).
 */
async function contentBinding(ctx: PublishStoreCtx, target: PublishRequestDraft['target'], kind: PublishRequestDraft['kind']): Promise<Record<string, string>> {
  // A user skill and a cortex: the digest of the files (and the cortex manifest) at the version named.
  if (kind === 'skill') {
    const now = await userSkillContent(ctx, String(target.owner ?? ''), String(target.name ?? ''));
    return now && now.version === String(target.version) ? { digest: now.digest } : {};
  }
  if (kind === 'cortex') {
    const ext = target.name ? await ctx.storage.getCortexExtension(String(target.name)) : null;
    return { digest: ext && ext.version === String(target.version) ? await cortexContentDigest(ctx.storage, ext) : NO_CONTENT_AT_FILING };
  }
  // A stored file: the digest of its bytes while it is still the upload the request names (its
  // creation time and size). An overwrite keeps neither for certain, but nothing stops one from
  // matching both, so the bytes are bound too (apply-file.ts). Another upload by then gets no digest:
  // the creation time or the size already refuses that request on approval.
  if (kind === 'file') {
    const owner = String(target.owner ?? '');
    const key = String(target.key ?? '');
    const meta = owner && key ? await ctx.storage.getStorageFileMeta(owner, key) : null;
    if (!meta || meta.createdAt !== String(target.created_at) || meta.size !== Number(target.size)) return {};
    const digest = await storedFileDigest(ctx.storage, owner, key);
    return digest ? { digest } : {};
  }
  const ns = String(target.namespace ?? '');
  if (!ns) return {};
  if (kind === 'memory') {
    const record = await ctx.storage.getMemory(ns, String(target.key ?? ''));
    return record && record.version === Number(target.version) ? { digest: memoryValueDigest(record.value) } : {};
  }
  if (kind === 'knowledge') {
    let entries: Record<string, unknown>;
    try {
      entries = JSON.parse(String(target.entries ?? '{}')) as Record<string, unknown>;
    } catch (err) {
      logger.warn('Publish request: the entry list of a knowledge request does not parse at filing', { error: String(err) });
      return {};
    }
    const digests: Record<string, string> = {};
    for (const [key, version] of Object.entries(entries ?? {})) {
      const record = await ctx.storage.getMemory(ns, key);
      if (record && record.version === Number(version)) digests[key] = memoryValueDigest(record.value);
    }
    return { entry_digests: JSON.stringify(digests) };
  }
  return {};
}

/**
 * File the request, after the door stored the content at the level it was allowed to set. A memory,
 * knowledge, skill or cortex request also binds the digest of the content it names, so an approval
 * publishes only the content that was there when it was asked (apply-memory.ts, apply-knowledge.ts,
 * apply-skill.ts, apply-cortex.ts).
 */
export async function fileAsk(
  ctx: PublishStoreCtx, owner: string, requester: PublishRequester, draft: Omit<PublishRequestDraft, 'requested_by'>,
): ReturnType<typeof filePublishRequest> {
  const target = { ...draft.target, ...await contentBinding(ctx, draft.target, draft.kind) };
  return filePublishRequest(ctx, accountGhii(owner, ctx.config.nodeId), { ...draft, target, requested_by: requester });
}

/**
 * Who asks, for a question no publish gate decides (services/permission/approval-standard.ts): an app grant by
 * its app (`eco:<app>#<owner>@<node>`), an ecosystem app by its GEAI, an agent by its GAII, and the
 * account holder in person by their GHII. `app` is an app grant's `owner/filename`.
 */
export function requesterOf(ctx: PublishStoreCtx, caller: CallerContext, app?: string): PublishRequester {
  if (caller.kind === 'app' || caller.kind === 'ecosystem') {
    return { principal: callerPrincipal({ ...caller.auth, ...(app ? { app } : {}) }, ctx.config.nodeId), kind: 'app', sub: caller.auth.sub, ...(app ? { app } : {}) };
  }
  return { principal: caller.kind === 'agent' ? caller.principal : caller.ownerGhii, kind: caller.kind === 'agent' ? 'agent' : 'person', sub: caller.auth.sub };
}

/** What a door answers for a filed request that makes nothing public: pending, who answers, and what to say. */
function approvalRequestedBody(ctx: PublishStoreCtx, r: PublishRequest, words: NonNullable<PublishRequest['approval']>, alreadyWaiting: boolean) {
  const operators = words.approver === 'operators';
  const url = approveUrl(ctx.config.baseUrl);
  return {
    request_id: r.id,
    status: operators ? 'awaiting_operator' as const : 'awaiting_owner' as const,
    waiting_for: words.approver,
    kind: r.kind,
    title: r.title,
    asks: words.asks,
    why: words.why,
    expires_at: r.expires_at,
    already_waiting: alreadyWaiting,
    ...(operators ? {} : { approve_url: url }),
    next_step: `Nothing changed yet: ${words.why} It waits for ${operators ? "this node's operators, who have been told" : 'your owner'} until ${r.expires_at.slice(0, 10)}. `
      + (operators
        ? `Tell your owner in one sentence that you asked the operators to ${words.asks}. `
        : `Tell your owner in one sentence that you asked to ${words.asks}, and give them this address: ${url}. `)
      + 'The answer comes back either way, as a message with this request id; aimeat_publish_requests and GET /v1/publish-requests/{request_id} read its state at any time.',
  };
}

/** What a door answers for a filed request, the same on REST and on MCP. */
export function publishRequestedBody(ctx: PublishStoreCtx, filed: { request: PublishRequest; alreadyWaiting: boolean }) {
  const r = filed.request;
  if (r.approval) return approvalRequestedBody(ctx, r, r.approval, filed.alreadyWaiting);
  const url = approveUrl(ctx.config.baseUrl);
  return {
    request_id: r.id,
    status: 'awaiting_owner' as const,
    kind: r.kind,
    title: r.title,
    expires_at: r.expires_at,
    already_waiting: filed.alreadyWaiting,
    approve_url: url,
    ...(r.opens ? { opens: r.opens } : {}),
    next_step: 'It is not public yet: making something public to anyone takes your owner\'s approval or the "publish:public" permission. '
      + (r.opens ? `These boards become public with it, with the number of posts in each: ${opensWords(r.opens)}. Name them to your owner. ` : '')
      + `It waits for your owner until ${r.expires_at.slice(0, 10)}. Tell them in one sentence what you asked to make public (${r.title}) and give them this address: ${url}. `
      + 'You hear the answer as a message with this request id; aimeat_publish_requests reads it at any time.',
  };
}
