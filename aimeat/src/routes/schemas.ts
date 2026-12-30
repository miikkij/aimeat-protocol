/**
 * @file src/routes/schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Schema-locking API for memory keys: owners/operators attach a JSON Schema (with
 *   apply_to scope + mode) to a key, with lock ownership enforced so only the locking principal (or
 *   an operator) can overwrite it, and validator cache invalidation on replace. The write, the removal
 *   and the read of one lock are services/schema-lock/write.ts, shared with aimeat_csm.
 *
 * @structure
 *   - schemaRouter(config, storage): mounts the memory-schema routes
 *   - PUT /v1/memory/:key/schema: validate the schema, enforce lock ownership, persist + cache-bust
 *
 * @version-history
 *   2026-12-30 — A path parameter with a `%` in it is a text (routeText), not a 500 (security review portion 98).
 *   2026-12-26 — GET /v1/schemas reads the locks without their schemas (security review portion 72).
 *   2026-12-26 — GET /v1/schemas answers without a sign-in, as it did, with the node's and its operator's
 *     locks (Jouni, 2026-12-25).
 *   2026-12-25 — GET /v1/schemas leaves out the locks of other accounts and of organisms the caller is not
 *     in; it answered both to anyone. One lock by its key stays open to read.
 *   2026-12-25 — An ordinary account's lock governs that account's own records and answers as no lock to
 *     every other caller; GET, DELETE and the list take ?account= from the operator (Core 6.6;
 *     services/schema-lock/account.ts).
 *   2026-12-25 — The handlers call services/schema-lock/write.ts, where an agent of the owner holding
 *     memory:write-as-owner also changes and removes a lock its owner or a sibling set, and with
 *     organism:write a place's lock its owner manages (security review, item E1.7; Jouni, 2026-12-25).
 *     Until then an agent did not take its owner's lock.
 *   2026-12-24 — PUT and DELETE ask the agent policy of the organism or workspace whose keys the lock
 *     governs: with the rule on structure changes on, an agent's lock was written without the approval.
 *   2026-12-06 — A lock the organism holds on one of its workspace's keys is changed and removed by
 *     that workspace's creator and the organism's creators and admins, signed in themselves
 *     (managesPlaceLock), and a change keeps it the organism's; they were refused once the organism
 *     held its workspaces.
 *   2026-11-08 — DELETE refuses the holder of a CSM's own lock row (`csm.<name>`, prefix) that is not
 *     the CSM's registering account, its agent or the operator, with 403 SCHEMA_PATTERN_NOT_YOURS, as
 *     PUT refuses it by rule 5 (secaudit2026nov08b round 15, D1).
 *   2026-11-08 — GET /v1/schemas and GET /v1/memory/:key/schema leave out the lock row a CSM owns when
 *     the CSM's visibility refuses the caller, so a private, members or organism CSM's name, account
 *     and compiled schema are not public (secaudit2026nov08 round 14).
 *   2026-11-06 — PUT and DELETE ask one gate, auth/schema-lock-caller.ts (decision 13a of 2026-11-05,
 *     verb parity): the owner in person, the owner's agent holding memory:write and the operator;
 *     an app grant or an ecosystem app only on a lock it holds. PUT refused every agent and DELETE
 *     admitted any holder of memory:write. The owner in person changes and removes a lock their
 *     own agent holds.
 *   2026-10-20 — PUT and DELETE take a lock as the caller's own when it names the token's `sub` or the
 *     resolved identity (isCallersLock): an owner was refused on a lock their own package installed
 *     under the GHII.
 *   2026-10-16 — PUT asks services/schema-lock/rule.ts who may lock which pattern (a node-wide or
 *     another organism's pattern, a lock beside or under another account's lock are refused), and
 *     DELETE removes one row, (key, apply_to), with ?apply_to= to name it; it removed every row of
 *     the pattern, another principal's included. Both write a log line (QA audit S2-04, F05a-01).
 *   v1.2.1 — 2026-10-10 — semantic_context is checked before the lock check, so an operator's refused schema write leaves no operator trail (secaudit 2026-10-10 I8).
 *   v1.2.0 — 2026-10-05 — Operator checks ask isOperatorCaller/operatorOverride: the operator's agent holding operator:admin passes as on MCP, and a pass in another person's account writes the operator trail (secaudit 2026-10, C2).
 *   v1.1.0 — 2026-09-08 — semantic_context is checked before the write: its prefixes must resolve,
 *     and every field its `properties` map names must be a field of the schema it describes. Both
 *     were stored unexamined, so a per-field mapping with a typo in the field name looked complete
 *     and pointed at nothing.
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import { routeText } from '../utils/uri-decode.js';
import { Router, type Request } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth } from '../auth/middleware.js';
import { isAnonymousPrincipal } from '../auth/anonymous-principal.js';
import { requireSchemaLockCaller } from '../auth/schema-lock-caller.js';
import { success, error } from '../middleware/envelope.js';
import { callerOf } from '../middleware/caller.js';
import { listSchemaLocks, readSchemaLock, removeSchemaLock, writeSchemaLock } from '../services/schema-lock/write.js';

export function schemaRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const deps = { storage, config };
  /** The caller of a read, as the CSM routes take it: null when nobody (or the anonymous identity) is signed in. */
  const readerOf = (req: Request) => (req.auth && !isAnonymousPrincipal(req.auth) ? callerOf(req, config.nodeId, storage) : null);

  // PUT /v1/memory/:key/schema — set a schema for a memory key
  router.put('/v1/memory/:key/schema', requireAuth(), requireSchemaLockCaller(storage), async (req, res) => {
    const key = routeText(req.params.key);
    const out = await writeSchemaLock(deps, callerOf(req, config.nodeId, storage), key, req.body);
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message, out.status, out.details));
      return;
    }
    res.status(200).json(success(config.nodeId, { status: 'schema_set', ...out.data }, [
      { description: 'Read this schema', method: 'GET', url: `/v1/memory/${encodeURIComponent(key)}/schema` },
      { description: 'Delete this schema', method: 'DELETE', url: `/v1/memory/${encodeURIComponent(key)}/schema` },
      { description: 'List all schemas', method: 'GET', url: '/v1/schemas' },
    ]));
  });

  // GET /v1/memory/:key/schema — the lock that governs a key in the caller's records (Tier 0, no auth:
  // the node-wide one). Another account's lock, and the lock a CSM owns to a caller the CSM's
  // visibility refuses, answer as no lock.
  router.get('/v1/memory/:key/schema', async (req, res) => {
    const key = routeText(req.params.key);
    const out = await readSchemaLock(deps, readerOf(req), key, req.query.account);
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message, out.status, out.details));
      return;
    }
    res.json(success(config.nodeId, out.data));
  });

  // DELETE /v1/memory/:key/schema — delete schema for a memory key
  router.delete('/v1/memory/:key/schema', requireAuth(), requireSchemaLockCaller(storage), async (req, res) => {
    const key = routeText(req.params.key);
    const out = await removeSchemaLock(deps, callerOf(req, config.nodeId, storage), key, req.query.apply_to, req.query.account);
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message, out.status, out.details));
      return;
    }
    res.status(200).json(success(config.nodeId, { status: 'schema_removed', ...out.data }, [
      { description: 'List all schemas', method: 'GET', url: '/v1/schemas' },
    ]));
  });

  // GET /v1/schemas — no auth: the node's own locks and its operator's. Signed in, also the caller's own
  // account's, those of the caller's organisms and those of the CSMs the caller may read
  // (services/schema-lock/internal/shown.ts).
  router.get('/v1/schemas', async (req, res) => {
    const out = await listSchemaLocks(deps, readerOf(req), typeof req.query.prefix === 'string' ? req.query.prefix : undefined, req.query.account);
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message, out.status, out.details));
      return;
    }
    const schemas = out.data;

    res.json(success(config.nodeId, {
      schemas: schemas.map(s => ({
        key: s.keyPattern,
        apply_to: s.applyTo,
        schema_mode: s.schemaMode,
        locked_by: s.lockedBy,
        set_at: s.setAt,
        has_semantic: !!s.hasSemantic,
        account: s.account ?? null,
      })),
      total: schemas.length,
    }));
  });

  return router;
}
