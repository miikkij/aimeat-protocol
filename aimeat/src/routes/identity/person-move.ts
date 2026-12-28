/**
 * @file src/routes/identity/person-move.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A home move over REST (federation phase 4, 4.2, plan doc-mxmp8be9l8tj; the rules are in
 *   services/identity/move-*.ts).
 *
 *   THE PERSON:
 *     GET  /v1/identity/move            the move they asked here, and the one that waits for them here
 *     POST /v1/identity/move            on their member account: ask to move their home here
 *     POST /v1/identity/move/confirm    on their home: confirm the move that waits (move_key when they made one)
 *     POST /v1/identity/move/cancel     on their home: refuse it
 *     POST /v1/identity/move/arrived    on their new home: everything arrived; the old home removes its copies
 *     POST /v1/identity/move-key        on their home: make the move key, answered once
 *     POST /v1/identity/move/with-key   on the new home, without the old one: move with the move key (move-key.ts)
 *   A move and a move key change where the account is and who may move it, so they take the person
 *   signed in themselves, never an agent or a token (Core FED-43; services/identity/in-person.ts);
 *   their AI reads the state and gives them the page.
 *
 *   NODE TO NODE (credential 'person-move', a request signed by an active peer):
 *     POST /v1/federation/person/move-request    the new home asks
 *     POST /v1/federation/person/move-confirmed  the old home sends the confirmed move
 *     POST /v1/federation/person/move-records    the new home takes a page of records
 *     POST /v1/federation/person/move-files      the new home takes a page of files
 *     POST /v1/federation/person/move-done       the new home says all arrived
 *     POST /v1/federation/person/moved           the old home sends the person's new log
 * @structure personMoveRouter(config, storage, peers)
 * @usage app.use(personMoveRouter(config, storage, peers));
 * @version-history
 *   2026-12-28 — The six acts of the person take their own session only, 403 OWNER_IN_PERSON, as
 *     openapi.yaml says; an agent and an access token were not refused in every case (Core FED-43).
 *   2026-12-24 — /move/with-key passes the calling session, which stays (security review portion 53).
 *   v1.1.0 — 2026-12-14 — POST /v1/identity/move/with-key (federation phase 4, 4.3).
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.2).
 */
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../../services/federation.js';
import { requireAuth, requireScope } from '../../auth/middleware.js';
import { requireOwnerPrincipal } from '../../auth/account-security.js';
import { acceptCredential, credentialOf } from '../../auth/credential-strategies.js';
import { callerOf } from '../../middleware/caller.js';
import { success, error } from '../../middleware/envelope.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { validateBody } from '../../models/schemas.js';
import { cancelMoveOut, confirmMoveOut, filesOfMove, moveDone, receiveMoveRequest, recordsPage, type MoveDeps } from '../../services/identity/move-home.js';
import { confirmArrived, moveStatus, receiveMoveConfirmed, startMoveIn } from '../../services/identity/move-new.js';
import { receivePersonMoved } from '../../services/federation-accounts/moved-notice.js';
import { createMoveKey, PersonStoreError } from '../../services/identity-record/person-store.js';
import type { MoveKind } from '../../services/identity-record/move-wire.js';
import { moveWithKey } from '../../services/identity/move-key.js';
import { movePersonRefusal } from '../../services/identity/in-person.js';
import { KeyMoveAgentsSchema, PersonLogSchema } from '../../models/person-move.js';

type Out = { ok: true } & Record<string, unknown> | { ok: false; status: number; code: string; message: string };

const ConfirmBody = z.object({ request_id: z.string().max(80).optional(), move_key: z.string().max(200).optional() }).strict();
const EmptyBody = z.object({}).strict();

// The node messages, checked after their signature (the signature covers the raw body, which a
// check never changes: validateBody keeps req.body as it came).
const Id = z.string().max(128);
const Ghii = z.string().max(300);
const LogBody = PersonLogSchema;
const WithKeyBody = z.object({ move_key: z.string().max(200), log: PersonLogSchema.optional(), agents: KeyMoveAgentsSchema.optional() }).strict();
const Loose = z.record(z.string().max(64), z.unknown());
const MoveRequestBody = z.object({
  kind: z.literal('move-request'), request_id: Id, person_id: Id, ghii: Ghii,
  to: z.object({ node_id: Id, url: z.string().max(500), key: z.string().max(512), ghii: Ghii }).strict(),
}).strict();
const MoveConfirmedBody = z.object({
  kind: z.literal('move-confirmed'), request_id: Id, person_id: Id, log: LogBody,
  agents: z.array(Loose).max(500).optional(), morsels: z.number().int().min(0).optional(), consents: z.array(Loose).max(2000).optional(),
}).strict();
const MoveRecordsBody = z.object({
  kind: z.literal('move-records'), request_id: Id, person_id: Id, source: z.number().int().min(0).max(1000).optional(), after: z.string().max(512).nullable().optional(),
}).strict();
const MoveFilesBody = z.object({
  kind: z.literal('move-files'), request_id: Id, person_id: Id, source: z.number().int().min(0).max(1000), after: z.string().max(512).nullable(),
  key: z.string().max(512).nullable(), offset: z.number().int().min(0),
}).strict();
const MoveDoneBody = z.object({
  kind: z.literal('move-done'), request_id: Id, person_id: Id, counts: Loose.nullable().optional(), purge: z.boolean().optional(),
  kept_back: z.array(z.object({ owner: z.string().max(300), key: z.string().max(512), kind: z.enum(['record', 'file']) }).strict()).max(10_000).optional(),
}).strict();
const PersonMovedBody = z.object({ kind: z.literal('person-moved'), request_id: Id, log: LogBody }).strict();

export function personMoveRouter(config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo>): Router {
  const router = Router();
  const deps: MoveDeps = { storage, config, peers };
  const nodeRate = rateLimit(() => ({ max: 600, windowMs: 60_000 }));
  const answer = (res: Response, out: Out) => {
    if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message)); return; }
    const data: Record<string, unknown> = { ...out };
    delete data.ok;
    res.set('Cache-Control', 'no-store');
    res.json(success(config.nodeId, data));
  };

  // Every act of the person asks this first. A caller who is nobody goes on to requireOwnerPrincipal,
  // which answers them 401.
  const inPerson = (req: Request, res: Response, next: NextFunction) => {
    const caller = callerOf(req, config.nodeId, storage);
    const no = caller.anonymous ? null : movePersonRefusal(config, caller);
    if (no) { answer(res, no); return; }
    next();
  };

  router.get('/v1/identity/move', requireAuth(), requireScope('memory:read'), async (req, res) => {
    const caller = callerOf(req, config.nodeId, storage);
    if (caller.visitor || caller.anonymous) { res.status(403).json(error(config.nodeId, 'NOT_YOUR_HOME', 'Your moves are kept by your home node.')); return; }
    res.json(success(config.nodeId, await moveStatus(deps, caller.ownerGhii)));
  });

  router.post('/v1/identity/move', requireAuth(), inPerson, requireOwnerPrincipal(),validateBody(EmptyBody, config.nodeId), async (req, res) => {
    answer(res, await startMoveIn(deps, callerOf(req, config.nodeId, storage).ownerGhii));
  });

  router.post('/v1/identity/move/confirm', requireAuth(), inPerson, requireOwnerPrincipal(),validateBody(ConfirmBody, config.nodeId), async (req, res) => {
    const b = req.body as z.infer<typeof ConfirmBody>;
    answer(res, await confirmMoveOut(deps, callerOf(req, config.nodeId, storage).ownerGhii, b));
  });

  router.post('/v1/identity/move/cancel', requireAuth(), inPerson, requireOwnerPrincipal(),validateBody(EmptyBody, config.nodeId), async (req, res) => {
    answer(res, await cancelMoveOut(deps, callerOf(req, config.nodeId, storage).ownerGhii));
  });

  router.post('/v1/identity/move/arrived', requireAuth(), inPerson, requireOwnerPrincipal(),validateBody(EmptyBody, config.nodeId), async (req, res) => {
    answer(res, await confirmArrived(deps, callerOf(req, config.nodeId, storage).ownerGhii));
  });

  router.post('/v1/identity/move/with-key', requireAuth(), inPerson, requireOwnerPrincipal(),validateBody(WithKeyBody, config.nodeId), async (req, res) => {
    const b = req.body as z.infer<typeof WithKeyBody>;
    answer(res, await moveWithKey(deps, callerOf(req, config.nodeId, storage).ownerGhii, b, req.auth!.sessionId));
  });

  router.post('/v1/identity/move-key', requireAuth(), inPerson, requireOwnerPrincipal(),validateBody(EmptyBody, config.nodeId), async (req, res) => {
    const caller = callerOf(req, config.nodeId, storage);
    try {
      const made = await createMoveKey(storage, config, caller.ownerGhii);
      res.set('Cache-Control', 'no-store');
      res.json(success(config.nodeId, {
        move_key: made.privateKey, public_key: made.publicKey, person_id: made.state.id,
        note: 'This is your move key. It is shown this once and not kept here. Keep it where you keep a recovery code: from now on a move of your home needs it as well as your sign-in, and with it and an account export you move even without this node.',
      }));
    } catch (err) {
      if (err instanceof PersonStoreError) { res.status(err.status).json(error(config.nodeId, err.code, err.message)); return; }
      throw err;
    }
  });

  // Each node route: the signed message, of the one kind the route takes. acceptCredential stays on
  // each route's own chain, where scripts/check-federation-signatures.ts reads it.
  const handle = (kind: MoveKind, run: (msg: ReturnType<typeof credentialOf<'person-move'>>) => Promise<Out>) => async (req: Request, res: Response) => {
    const msg = credentialOf(req, 'person-move');
    if (msg.kind !== kind) { res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', `This route takes a ${kind} message.`)); return; }
    answer(res, await run(msg));
  };
  router.post('/v1/federation/person/move-request', nodeRate, acceptCredential('person-move', { config, peers }), validateBody(MoveRequestBody, config.nodeId), handle('move-request', msg => receiveMoveRequest(deps, msg)));
  router.post('/v1/federation/person/move-confirmed', nodeRate, acceptCredential('person-move', { config, peers }), validateBody(MoveConfirmedBody, config.nodeId), handle('move-confirmed', msg => receiveMoveConfirmed(deps, msg)));
  router.post('/v1/federation/person/move-records', nodeRate, acceptCredential('person-move', { config, peers }), validateBody(MoveRecordsBody, config.nodeId), handle('move-records', async msg => {
    const out = await recordsPage(deps, msg);
    return out.ok ? { ok: true, ...out.data } : out;
  }));
  router.post('/v1/federation/person/move-files', nodeRate, acceptCredential('person-move', { config, peers }), validateBody(MoveFilesBody, config.nodeId), handle('move-files', async msg => {
    const out = await filesOfMove(deps, msg);
    return out.ok ? { ok: true, ...out.data } : out;
  }));
  router.post('/v1/federation/person/move-done', nodeRate, acceptCredential('person-move', { config, peers }), validateBody(MoveDoneBody, config.nodeId), handle('move-done', msg => moveDone(deps, msg)));
  router.post('/v1/federation/person/moved', nodeRate, acceptCredential('person-move', { config, peers }), validateBody(PersonMovedBody, config.nodeId), handle('person-moved', msg => receivePersonMoved(deps, msg)));

  return router;
}
