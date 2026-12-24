/**
 * @file src/routes/schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Schema-locking API for memory keys: owners/operators attach a JSON Schema (with
 *   apply_to scope + mode) to a key, with lock ownership enforced so only the locking principal (or
 *   an operator) can overwrite it, and validator cache invalidation on replace.
 *
 * @structure
 *   - schemaRouter(config, storage): mounts the memory-schema routes
 *   - PUT /v1/memory/:key/schema: validate the schema, enforce lock ownership, persist + cache-bust
 *
 * @version-history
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
 *   2026-10-16 — PUT asks services/schema-lock-rule.ts who may lock which pattern (a node-wide or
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
import { Router, type Request } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth } from '../auth/middleware.js';
import { requireSchemaLockCaller, lockKindRefusal } from '../auth/schema-lock-caller.js';
import { success, error } from '../middleware/envelope.js';
import { validateSchemaItself, removeFromCache } from '../services/schema-validator.js';
import { SchemaSetSchema } from '../models/schemas.js';
import { semanticContextErrors } from '../utils/onto-context.js';
import { emitChange } from '../services/event-bus.js';
import { operatorOverride } from '../services/operator/override.js';
import { schemaLockRefusal, csmLockRemovalRefusal } from '../services/schema-lock-rule.js';
import { csmLockShownTo } from '../services/csm-service.js';
import { callerOf } from '../middleware/caller.js';
import { logger } from '../utils/logger.js';
import { resolveIdentity, parseGAII, isOwnerInPerson } from '../utils/gaii.js';
import { isOrganismNamespace } from '../services/organism/own-namespace.js';
import { managesPlaceHeld } from '../services/workspace/place-held.js';
import { agentSchemaLockHold } from '../services/organism/agent-policy-set.js';
import { valueDigest } from '../services/organism/manifest-change.js';

/**
 * Whether the caller is the principal that set a lock. A lock set on this route stores the token's
 * `sub`, which is the bare account name for an owner in person; a lock a package installed in the
 * owner's name stores the GHII (services/component/registrar.ts). Both spellings are the same
 * person, so both are the caller's own. An agent's `sub` and resolved identity are the same GAII, so
 * an agent still matches only its own locks (DATA-15: the exact principal that set it).
 *
 * The owner in person also holds what their own agents hold (CLAUDE.md, security: the owner sees
 * everything their own agents hold), so a lock one of them set is the owner's to change and remove.
 * One direction: an agent does not take its owner's lock.
 */
function isCallersLock(lockedBy: string, auth: NonNullable<Request['auth']>, nodeId: string): boolean {
  if (lockedBy === auth.sub || lockedBy === resolveIdentity(auth, nodeId)) return true;
  const holder = parseGAII(lockedBy);
  return !!holder && holder.node === nodeId && isOwnerInPerson(auth) && holder.owner === auth.owner;
}

/**
 * Whether the caller, signed in themselves, manages a lock the organism holds on one of its
 * workspace's keys: the workspace's creator or a creator or admin of the organism (managesPlaceHeld).
 * A workspace the organism holds has its locks under `organism:<id>` (services/workspace/provision.ts);
 * the creator changed and removed them as their own before, and still does. An agent does not, as it
 * does not take its owner's lock.
 */
async function managesPlaceLock(storage: Storage, lockedBy: string, key: string, auth: NonNullable<Request['auth']>): Promise<boolean> {
  const m = /^organism\.([^.*]+)\.w\.([^.*]+)(\.|$)/.exec(key);
  if (!m || !isOrganismNamespace(lockedBy, m[1]!) || !isOwnerInPerson(auth)) return false;
  return managesPlaceHeld(storage, m[1]!, m[2]!, auth.owner);
}

export function schemaRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  /** The caller of a read, as the CSM routes take it: null when nobody (or the anonymous identity) is signed in. */
  const readerOf = (req: Request) => (req.auth && !req.auth.anonymous ? callerOf(req, config.nodeId, storage) : null);
  /** The caller of a change, as the agent policy takes it. */
  const holdCallerOf = (req: Request) => ({ principal: resolveIdentity(req.auth!, config.nodeId), roles: req.auth!.roles, owner: req.auth!.owner });

  // PUT /v1/memory/:key/schema — set a schema for a memory key
  router.put('/v1/memory/:key/schema', requireAuth(), requireSchemaLockCaller(storage), async (req, res) => {
    const key = decodeURIComponent(req.params.key as string);
    const parsed = SchemaSetSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'Invalid request body', 400, {
        violations: parsed.error.issues.map(i => ({ path: i.path.join('.'), message: i.message })),
      }));
      return;
    }
    const { schema, apply_to, schema_mode } = parsed.data;
    const semantic_context = (req.body as Record<string, unknown>)?.semantic_context;

    const schemaError = validateSchemaItself(schema);
    if (schemaError) {
      res.status(400).json(error(config.nodeId, 'INVALID_SCHEMA', schemaError));
      return;
    }

    const mode = schema_mode;
    const now = new Date().toISOString();

    // The semantic context is checked BEFORE anything is written or evicted: a prefix nobody
    // declared, or a per-field mapping naming a field this schema does not have, describes nothing
    // and must not be stored looking as though it does. The check reads only the request body, so it
    // also runs before the lock check, whose operator pass writes the operator trail: a refused
    // write leaves no trail (secaudit 2026-10-10 I8).
    const semanticProblems = semanticContextErrors(semantic_context, schema);
    if (semanticProblems.length > 0) {
      res.status(400).json(error(config.nodeId, 'INVALID_SEMANTIC_CONTEXT', semanticProblems[0], 400, {
        violations: semanticProblems.map((message) => ({ path: 'semantic_context', message })),
      }));
      return;
    }

    // An app grant or an ecosystem app changes only a lock it holds and sets no new one
    // (auth/schema-lock-caller.ts): a lock governs every account's writes to a matching key.
    const existing = await storage.getSchema(key, apply_to);
    // A lock the organism holds stays the organism's when its workspace's manager changes it.
    const placeLock = !!existing && await managesPlaceLock(storage, existing.lockedBy, key, req.auth!);
    const kindRefusal = lockKindRefusal(req.auth!, !!existing && (placeLock || isCallersLock(existing.lockedBy, req.auth!, config.nodeId)));
    if (kindRefusal) {
      res.status(403).json(error(config.nodeId, kindRefusal.code, kindRefusal.message));
      return;
    }

    // Who may lock this pattern at all, and whether another account's lock is beside it or already
    // governs its key (services/schema-lock-rule.ts). The same pattern under the same apply_to is
    // the DATA-15 check below, which compares the exact principal that set it.
    const caller = callerOf(req, config.nodeId, storage);
    const ruled = await schemaLockRefusal({ storage, config },
      { ...caller.principalView, isOperator: await caller.operator() }, key, apply_to,
      (ownerOf) => operatorOverride(storage, config, req.auth, { ownerOf, area: 'schema', action: 'update', subject: key }));
    if (ruled) {
      res.status(ruled.status).json(error(config.nodeId, ruled.code, ruled.message, ruled.status, ruled.details));
      return;
    }

    if (existing && !placeLock && !isCallersLock(existing.lockedBy, req.auth!, config.nodeId) && !(await operatorOverride(storage, config, req.auth,
      { ownerOf: existing.lockedBy, area: 'schema', action: 'update', subject: key }))) {
      res.status(403).json(error(config.nodeId, 'SCHEMA_LOCKED_BY_OTHER', `This structure is locked by ${existing.lockedBy}. Ask them to unlock it, or make your own copy.`));
      return;
    }

    // Where an organism's or a workspace's rule on structure changes is on, an agent's lock on its
    // keys waits for a person (services/organism/agent-policy-set.ts). The same lock again changes nothing.
    if (!existing || existing.schemaMode !== mode || valueDigest(existing.schemaJson) !== valueDigest(schema)) {
      const held = await agentSchemaLockHold({ storage, config }, holdCallerOf(req), key, apply_to, schema);
      if (held) {
        res.status(held.status).json(error(config.nodeId, held.code, held.message, held.status, held.details));
        return;
      }
    }

    // Remove old schema from validator cache if overwriting
    if (existing) {
      removeFromCache(existing.schemaJson);
    }

    const record = await storage.setSchema({
      keyPattern: key,
      applyTo: apply_to,
      schemaJson: schema,
      schemaMode: mode,
      lockedBy: placeLock ? existing!.lockedBy : req.auth!.sub,
      setAt: existing?.setAt ?? now,
      updatedAt: now,
      semanticContext: semantic_context && typeof semantic_context === 'object'
        ? semantic_context as Record<string, unknown>
        : undefined,
    });
    logger.info('schema lock set', { key, apply_to, locked_by: record.lockedBy, replaced: existing?.lockedBy ?? null });

    res.status(200).json(success(config.nodeId, {
      status: 'schema_set',
      key: record.keyPattern,
      apply_to: record.applyTo,
      schema_mode: record.schemaMode,
      locked_by: record.lockedBy,
      set_at: record.setAt,
    }, [
      { description: 'Read this schema', method: 'GET', url: `/v1/memory/${encodeURIComponent(key)}/schema` },
      { description: 'Delete this schema', method: 'DELETE', url: `/v1/memory/${encodeURIComponent(key)}/schema` },
      { description: 'List all schemas', method: 'GET', url: '/v1/schemas' },
    ]));
    emitChange('schemas');
  });

  // GET /v1/memory/:key/schema — read schema for a memory key (Tier 0, no auth). The lock a CSM owns
  // answers as no lock to a caller the CSM's visibility refuses (csmLockShownTo).
  router.get('/v1/memory/:key/schema', async (req, res) => {
    const key = decodeURIComponent(req.params.key as string);

    const found = await storage.findApplicableSchema(key);
    const record = found && await csmLockShownTo(storage, found.keyPattern, readerOf(req)) ? found : null;

    if (record) {
      res.json(success(config.nodeId, {
        key,
        has_schema: true,
        schema: record.schemaJson,
        apply_to: record.applyTo,
        schema_mode: record.schemaMode,
        locked_by: record.lockedBy,
        set_at: record.setAt,
        semantic_context: record.semanticContext ?? null,
      }));
    } else {
      res.json(success(config.nodeId, {
        key,
        has_schema: false,
      }));
    }
  });

  // DELETE /v1/memory/:key/schema — delete schema for a memory key
  router.delete('/v1/memory/:key/schema', requireAuth(), requireSchemaLockCaller(storage), async (req, res) => {
    const key = decodeURIComponent(req.params.key as string);
    const asked = req.query.apply_to;
    if (asked !== undefined && asked !== 'exact' && asked !== 'prefix') {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'apply_to must be "exact" or "prefix". Leave it out to remove the exact lock, or the prefix lock when there is no exact one.'));
      return;
    }

    // One row: the table key is (key pattern, apply_to), and an exact lock and a prefix lock on the
    // same pattern can belong to two different principals. Without ?apply_to= the exact row is the
    // one, else the prefix row, as before; only that row is checked and removed (DATA-15).
    const record = asked
      ? await storage.getSchema(key, asked)
      : await storage.getSchema(key, 'exact') ?? await storage.getSchema(key, 'prefix');

    if (!record) {
      res.status(404).json(error(config.nodeId, 'NO_SCHEMA', `Nothing has a set structure under "${key}" yet. Create one first if you want to lock its shape.`));
      return;
    }

    const holds = isCallersLock(record.lockedBy, req.auth!, config.nodeId) || await managesPlaceLock(storage, record.lockedBy, key, req.auth!);
    if (!holds && !(await operatorOverride(storage, config, req.auth,
      { ownerOf: record.lockedBy, area: 'schema', action: 'delete', subject: key }))) {
      res.status(403).json(error(config.nodeId, 'NOT_SCHEMA_OWNER', 'Only whoever set this structure, or whoever runs the node, can remove it. Ask one of them.'));
      return;
    }
    // The holder of a CSM's own lock row removes it only as that CSM's registering account, as only that
    // account sets it (rule 5; services/schema-lock-rule.ts csmLockRemovalRefusal).
    if (holds) {
      const caller = callerOf(req, config.nodeId, storage);
      const notYours = await csmLockRemovalRefusal(storage, { ...caller.principalView, isOperator: await caller.operator() }, record);
      if (notYours) {
        res.status(notYours.status).json(error(config.nodeId, notYours.code, notYours.message, notYours.status, notYours.details));
        return;
      }
    }

    const held = await agentSchemaLockHold({ storage, config }, holdCallerOf(req), key, record.applyTo, null);
    if (held) {
      res.status(held.status).json(error(config.nodeId, held.code, held.message, held.status, held.details));
      return;
    }

    await storage.deleteSchema(key, record.applyTo);
    removeFromCache(record.schemaJson);
    logger.info('schema lock removed', { key, apply_to: record.applyTo, locked_by: record.lockedBy, removed_by: req.auth!.sub });

    res.status(200).json(success(config.nodeId, {
      status: 'schema_removed',
      key,
      apply_to: record.applyTo,
    }, [
      { description: 'List all schemas', method: 'GET', url: '/v1/schemas' },
    ]));
    emitChange('schemas');
  });

  // GET /v1/schemas — list all schemas (Tier 0, no auth), less the lock rows of CSMs this caller may
  // not read (csmLockShownTo).
  router.get('/v1/schemas', async (req, res) => {
    const prefix = req.query.prefix as string | undefined;

    const viewer = readerOf(req);
    const schemas = [];
    for (const s of await storage.listSchemas(prefix)) if (await csmLockShownTo(storage, s.keyPattern, viewer)) schemas.push(s);

    res.json(success(config.nodeId, {
      schemas: schemas.map(s => ({
        key: s.keyPattern,
        apply_to: s.applyTo,
        schema_mode: s.schemaMode,
        locked_by: s.lockedBy,
        set_at: s.setAt,
        has_semantic: !!s.semanticContext,
      })),
      total: schemas.length,
    }));
  });

  return router;
}
