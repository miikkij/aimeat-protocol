/**
 * @file src/routes/federation-peer/publications.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A publication network (federation phase E; services/federation/publications/):
 *   The publisher, the signed-in account (memory:read to read, memory:write to change):
 *     GET    /v1/publications                                  your publications
 *     POST   /v1/publications                                  make one
 *     PATCH  /v1/publications/:id                              its title, narrowing, feedback route
 *     POST   /v1/publications/:id/credentials                  give a use-right credential
 *     DELETE /v1/publications/:id/credentials/:serial          revoke one, and what was narrowed from it
 *     POST   /v1/publications/:id/changes                      post a change
 *     GET    /v1/publications/:id/changes/:seq/acks            who acknowledged a safety notice
 *     GET    /v1/publications/:id/feedback                     the feedback holders sent
 *     PATCH  /v1/publications/:id/feedback/:itemId             its status, reply, known issue, acknowledgement
 *   A partner's node, the signed-in account (memory:read to read, social:write to act):
 *     GET    /v1/publications/following                        what you follow
 *     POST   /v1/publications/following                        follow with a credential
 *     GET    /v1/publications/following/:publisher/:id         the local copy
 *     DELETE /v1/publications/following/:publisher/:id         stop following
 *     POST   /v1/publications/following/:publisher/:id/pull    pull the changes now
 *     POST   /v1/publications/following/:publisher/:id/ask     feedback, status, known, ack, revoke at the publisher
 *     POST   /v1/publications/following/:publisher/:id/narrow  narrow your credential for someone further down
 *   The holder, at the publisher's node (credential 'publication-holder', no account):
 *     POST   /v1/federation/publications/:owner/:id/query      changes after a number, own feedback's status, known issues
 *     POST   /v1/federation/publications/:owner/:id/feedback   send feedback
 *     POST   /v1/federation/publications/:owner/:id/ack        acknowledge a safety notice
 *     POST   /v1/federation/publications/:owner/:id/notify     where to send change notices, or none
 *     POST   /v1/federation/publications/:owner/:id/revoke     revoke a credential the holder narrowed
 *   The publisher's notice, at a following node (credential 'publication-notice'):
 *     POST   /v1/federation/publication-notice
 * @structure registerPublicationRoutes()
 * @usage registerPublicationRoutes(router, config, storage) from ../federation-peer.ts
 * @version-history
 *   v1.0.1 — 2026-12-23 — A notice may say that its publisher's account was erased (security review portion 47).
 *     Making a publication says that a signed-in account asks (change-prover run 2 on portion 47).
 *   v1.0.0 — 2026-12-16 — Initial (federation phase E).
 */
import type { Router, Response } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireLocalSession, requireScope } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { validateBody } from '../../models/schemas.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { acceptCredential, credentialOf } from '../../auth/credential-strategies.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import {
  createPublication, listPublications, updatePublication, issueCredential, revokeCredential, postChange, feedbackList,
  feedbackUpdate, safetyAcks, type Out,
} from '../../services/federation/publications/publisher.js';
import {
  changesOp, sendFeedbackOp, statusOp, knownOp, ackOp, notifyOp, revokeNarrowedOp,
} from '../../services/federation/publications/holder-ops.js';
import {
  followOp, listFollowing, readFollowed, unfollowOp, pullOp, followerAsk, narrowOp, pullFollows,
} from '../../services/federation/publications/follower.js';

const id = z.string().max(INPUT_LIMITS.id);
const Tags = z.record(z.string().max(32), z.array(z.string().max(64)).min(1).max(20));
const Ref = z.object({ section: z.string().max(INPUT_LIMITS.name).optional(), lang: z.string().max(32).optional() }).strict();
const Target = z.object({
  version: z.string().max(64).optional(), section: z.string().max(INPUT_LIMITS.name).optional(), lang: z.string().max(32).optional(),
  region: z.string().max(64).optional(), device: z.string().max(INPUT_LIMITS.name).optional(),
}).strict();
const Chain = z.array(z.object({ text: z.string().max(65536), signature: z.string().max(512), pq_signature: z.string().max(8192).optional() }).strict()).min(1).max(5);

const CreateBody = z.object({
  id, title: z.string().min(1).max(INPUT_LIMITS.name), narrowing: z.boolean().optional(), feedback_route: z.enum(['direct', 'chain']).optional(),
}).strict();
const UpdateBody = z.object({
  title: z.string().min(1).max(INPUT_LIMITS.name).optional(), narrowing: z.boolean().optional(), feedback_route: z.enum(['direct', 'chain']).optional(),
}).strict();
const IssueBody = z.object({
  publications: z.array(id).min(1).max(50).optional(), holder_key: z.string().max(INPUT_LIMITS.id), holder_pq_key: z.string().max(4096).optional(),
  holder_node: z.string().max(128).optional(), label: z.string().max(INPUT_LIMITS.name).optional(), tags: Tags.optional(),
  may_send: z.array(z.enum(['feedback'])).max(1).optional(), may_narrow: z.boolean().optional(), days: z.number().int().min(1).max(730).optional(),
}).strict();
const ChangeBody = z.object({
  kind: z.enum(['update', 'notice', 'safety']).optional(), title: z.string().min(1).max(INPUT_LIMITS.name),
  text: z.string().max(3000).optional(), version: z.string().max(64).optional(), ref: Ref.optional(), audience: Tags.optional(),
}).strict();
const FeedbackPatch = z.object({
  status: z.enum(['new', 'read', 'working', 'fixed', 'declined', 'duplicate']).optional(), reply: z.string().max(2000).optional(),
  fixed_version: z.string().max(64).optional(), duplicate_of: z.string().max(64).optional(),
  known: z.object({ title: z.string().min(1).max(INPUT_LIMITS.name), audience: Tags.optional() }).strict().nullable().optional(),
  acknowledge: z.boolean().optional(),
}).strict();
const FollowBody = z.object({ publisher_url: z.string().max(INPUT_LIMITS.url), publication: id, credential: Chain }).strict();
const AskBody = z.object({
  what: z.enum(['feedback', 'status', 'known', 'ack', 'notify', 'revoke']), kind: z.string().max(32).optional(),
  text: z.string().max(4000).optional(), same_as: z.string().max(64).optional(), target: Target.optional(),
  seq: z.number().int().min(1).optional(), url: z.string().max(INPUT_LIMITS.url).nullable().optional(), narrowed: z.unknown().optional(),
}).strict();
const NarrowBody = z.object({
  holder_key: z.string().max(INPUT_LIMITS.id), holder_pq_key: z.string().max(4096).optional(), holder_node: z.string().max(128).optional(),
  label: z.string().max(INPUT_LIMITS.name).optional(), tags: Tags.optional(), days: z.number().int().min(1).max(730).optional(),
  may_narrow: z.boolean().optional(), may_send_feedback: z.boolean().optional(),
}).strict();
const QueryBody = z.object({ credential: Chain, what: z.enum(['changes', 'status', 'known']), since: z.number().int().min(0).optional() }).strict();
const HolderFeedbackBody = z.object({
  credential: Chain, kind: z.string().max(32).optional(), text: z.string().max(4000).optional(), same_as: z.string().max(64).optional(), target: Target.optional(),
}).strict();
const AckBody = z.object({ credential: Chain, seq: z.number().int().min(1) }).strict();
const NotifyBody = z.object({ credential: Chain, url: z.string().max(INPUT_LIMITS.url).nullable() }).strict();
const RevokeBody = z.object({ credential: Chain, narrowed: z.object({ text: z.string().max(65536), signature: z.string().max(512), pq_signature: z.string().max(8192).optional() }).strict() }).strict();
const NoticeBody = z.object({ notice: z.object({ text: z.string().max(65536), signature: z.string().max(512), pq_signature: z.string().max(8192).optional() }).strict() }).strict();

export function registerPublicationRoutes(router: Router, config: AimeatConfig, storage: Storage): void {
  const deps = { storage, config };
  const answer = (res: Response, out: Out, status = 200): void => {
    if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message)); return; }
    const data: Record<string, unknown> = { ...out };
    delete data.ok;
    res.status(status).json(success(config.nodeId, data));
  };
  const read = [requireAuth(), requireLocalSession(), requireScope('memory:read')];
  const publish = [requireAuth(), requireLocalSession(), requireScope('memory:write')];
  const follow = [requireAuth(), requireLocalSession(), requireScope('social:write')];
  const holderRate = rateLimit(() => ({ max: 120, windowMs: 60_000 }));
  const p = (v: unknown) => String(v ?? '');

  // A partner's node first: `following` is not a publication id.
  router.get('/v1/publications/following', ...read, async (req, res) => answer(res, await listFollowing(deps, req.auth!.owner)));
  router.post('/v1/publications/following', ...follow, validateBody(FollowBody, config.nodeId), async (req, res) => {
    const b = req.body as z.infer<typeof FollowBody>;
    answer(res, await followOp(deps, req.auth!.owner, b), 201);
  });
  router.get('/v1/publications/following/:publisher/:id', ...read, async (req, res) => answer(res, await readFollowed(deps, req.auth!.owner, p(req.params.publisher), p(req.params.id))));
  router.delete('/v1/publications/following/:publisher/:id', ...follow, async (req, res) => answer(res, await unfollowOp(deps, req.auth!.owner, p(req.params.publisher), p(req.params.id))));
  router.post('/v1/publications/following/:publisher/:id/pull', ...follow, async (req, res) => answer(res, await pullOp(deps, req.auth!.owner, p(req.params.publisher), p(req.params.id))));
  router.post('/v1/publications/following/:publisher/:id/ask', ...follow, validateBody(AskBody, config.nodeId), async (req, res) => {
    const { what, ...rest } = req.body as z.infer<typeof AskBody>;
    answer(res, await followerAsk(deps, req.auth!.owner, p(req.params.publisher), p(req.params.id), what, rest));
  });
  router.post('/v1/publications/following/:publisher/:id/narrow', ...follow, validateBody(NarrowBody, config.nodeId), async (req, res) => {
    res.set('Cache-Control', 'no-store');
    answer(res, await narrowOp(deps, req.auth!.owner, p(req.params.publisher), p(req.params.id), req.body as z.infer<typeof NarrowBody>), 201);
  });

  // The publisher.
  router.get('/v1/publications', ...read, async (req, res) => answer(res, await listPublications(deps, req.auth!.owner)));
  router.post('/v1/publications', ...publish, validateBody(CreateBody, config.nodeId), async (req, res) => {
    answer(res, await createPublication(deps, req.auth!.owner, req.body as z.infer<typeof CreateBody>, { signedIn: true }), 201);
  });
  router.patch('/v1/publications/:id', ...publish, validateBody(UpdateBody, config.nodeId), async (req, res) => {
    answer(res, await updatePublication(deps, req.auth!.owner, p(req.params.id), req.body as z.infer<typeof UpdateBody>));
  });
  router.post('/v1/publications/:id/credentials', ...publish, validateBody(IssueBody, config.nodeId), async (req, res) => {
    const b = req.body as z.infer<typeof IssueBody>;
    res.set('Cache-Control', 'no-store');
    answer(res, await issueCredential(deps, req.auth!.owner, { ...b, publications: b.publications ?? [p(req.params.id)] }), 201);
  });
  router.delete('/v1/publications/:id/credentials/:serial', ...publish, async (req, res) => {
    answer(res, await revokeCredential(deps, req.auth!.owner, p(req.params.id), p(req.params.serial)));
  });
  router.post('/v1/publications/:id/changes', ...publish, validateBody(ChangeBody, config.nodeId), async (req, res) => {
    answer(res, await postChange(deps, req.auth!.owner, p(req.params.id), req.body as z.infer<typeof ChangeBody>), 201);
  });
  router.get('/v1/publications/:id/changes/:seq/acks', ...read, async (req, res) => {
    answer(res, await safetyAcks(deps, req.auth!.owner, p(req.params.id), Number(req.params.seq)));
  });
  router.get('/v1/publications/:id/feedback', ...read, async (req, res) => {
    answer(res, await feedbackList(deps, req.auth!.owner, p(req.params.id), typeof req.query.status === 'string' ? req.query.status : undefined));
  });
  router.patch('/v1/publications/:id/feedback/:itemId', ...publish, validateBody(FeedbackPatch, config.nodeId), async (req, res) => {
    answer(res, await feedbackUpdate(deps, req.auth!.owner, p(req.params.id), p(req.params.itemId), req.body as z.infer<typeof FeedbackPatch>));
  });

  // The holder, with its credential: checked before anything is read or written.
  router.post('/v1/federation/publications/:owner/:id/query', holderRate, validateBody(QueryBody, config.nodeId), acceptCredential('publication-holder', { storage, config }), async (req, res) => {
    const ctx = credentialOf(req, 'publication-holder');
    const b = req.body as z.infer<typeof QueryBody>;
    answer(res, b.what === 'changes' ? await changesOp(deps, ctx, b.since ?? 0) : b.what === 'status' ? await statusOp(deps, ctx) : await knownOp(deps, ctx));
  });
  router.post('/v1/federation/publications/:owner/:id/feedback', holderRate, validateBody(HolderFeedbackBody, config.nodeId), acceptCredential('publication-holder', { storage, config }), async (req, res) => {
    const b = req.body as z.infer<typeof HolderFeedbackBody>;
    answer(res, await sendFeedbackOp(deps, credentialOf(req, 'publication-holder'), { kind: b.kind, text: b.text, same_as: b.same_as, target: b.target }), 201);
  });
  router.post('/v1/federation/publications/:owner/:id/ack', holderRate, validateBody(AckBody, config.nodeId), acceptCredential('publication-holder', { storage, config }), async (req, res) => {
    answer(res, await ackOp(deps, credentialOf(req, 'publication-holder'), (req.body as z.infer<typeof AckBody>).seq));
  });
  router.post('/v1/federation/publications/:owner/:id/notify', holderRate, validateBody(NotifyBody, config.nodeId), acceptCredential('publication-holder', { storage, config }), async (req, res) => {
    answer(res, await notifyOp(deps, credentialOf(req, 'publication-holder'), (req.body as z.infer<typeof NotifyBody>).url));
  });
  router.post('/v1/federation/publications/:owner/:id/revoke', holderRate, validateBody(RevokeBody, config.nodeId), acceptCredential('publication-holder', { storage, config }), async (req, res) => {
    answer(res, await revokeNarrowedOp(deps, credentialOf(req, 'publication-holder'), (req.body as z.infer<typeof RevokeBody>).narrowed));
  });

  // The publisher's notice at a node that follows: checked, then the node pulls with its own credential.
  router.post('/v1/federation/publication-notice', holderRate, validateBody(NoticeBody, config.nodeId),
    acceptCredential('publication-notice', { storage, config }), async (req, res) => {
      answer(res, await pullFollows(deps, credentialOf(req, 'publication-notice')));
    });
}
