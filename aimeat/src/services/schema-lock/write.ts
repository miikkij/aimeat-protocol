/**
 * @file src/services/schema-lock/write.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Set, change, remove and read a schema lock: the one implementation behind PUT, DELETE
 *   and GET /v1/memory/:key/schema, aimeat_csm lock_set, lock_remove and lock_get, and the CLI dispatch.
 *   Moved here from routes/schemas.ts, where the handlers held it (security review, item E1.7).
 *
 *   WHO HOLDS A LOCK that is there (lockHold):
 *   - the principal that set it (DATA-15: the exact principal);
 *   - the owner in person, for a lock one of their agents set;
 *   - since 2026-12-25 (Jouni) an agent of the owner, for a lock its owner or another of the owner's
 *     agents set, when it holds memory:write-as-owner. memory:write alone is not enough: every agent
 *     holds that word from its start, and a lock governs every account's writes to a matching key. A
 *     key in an organism's space needs organism:write too, and a CSM's own key csm:write;
 *   - whoever manages the place, for a lock the organism holds on a workspace's keys: the workspace's
 *     creator or a creator or admin of the organism in person, or their agent holding organism:write.
 *   An app, an outside app, a visitor and another account's agent hold nothing they did not set.
 *   A lock changed by an agent in its owner's or a sibling's place keeps its holder, as a place's does.
 *
 *   The organism's or workspace's agent policy is asked after that, for every agent, and may hold the
 *   change for a person (services/organism/agent-policy-set.ts agentSchemaLockHold).
 * @structure SchemaLockAnswer · lockHold · writeSchemaLock · removeSchemaLock · readSchemaLock
 * @usage
 *   const out = await writeSchemaLock({ storage, config }, caller, key, { schema, apply_to: 'prefix', schema_mode: 'open' });
 *   if (!out.ok) return refuse(out);
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial: moved from routes/schemas.ts, and an agent of the owner holds what its
 *     owner and its siblings set (security review, item E1.7).
 */
import type { AimeatConfig } from '../../config.js';
import type { SchemaRecord, Storage } from '../../storage/interface.js';
import { SchemaSetSchema } from '../../models/schemas.js';
import { logger } from '../../utils/logger.js';
import { semanticContextErrors } from '../../utils/onto-context.js';
import { parseGAII } from '../../utils/gaii.js';
import { ownerActRefusal } from '../agent/acts-for-owner.js';
import { recordAgentAct } from '../agent/act-feed.js';
import type { CallerContext } from '../caller-context.js';
import { csmLockShownTo } from '../csm-service.js';
import { emitChange } from '../event-bus.js';
import { operatorOverride } from '../operator/override.js';
import { agentSchemaLockHold } from '../organism/agent-policy-set.js';
import { valueDigest } from '../organism/manifest-change.js';
import { isOrganismNamespace } from '../organism/own-namespace.js';
import { csmLockRemovalRefusal, schemaLockRefusal } from '../schema-lock-rule.js';
import { removeFromCache, validateSchemaItself } from '../schema-validator.js';
import { managesPlaceHeld } from '../workspace/place-held.js';

interface Deps { storage: Storage; config: AimeatConfig }

export interface SchemaLockRefused {
  ok: false; status: number; code: string; message: string; details?: Record<string, unknown>;
}
export type SchemaLockAnswer<T> = { ok: true; data: T } | SchemaLockRefused;

const refuse = (status: number, code: string, message: string, details?: Record<string, unknown>): SchemaLockRefused =>
  ({ ok: false, status, code, message, ...(details ? { details } : {}) });

/** The refusal of a visitor and of the anonymous identity, whichever interface they call on. */
const NEEDS = 'Setting or removing a structure lock needs the account holder, an agent of theirs holding memory:write, or the operator.';

const ORGANISM_KEY =/^organism\.([^.*]+)(?:\.w\.([^.*]+))?(?:\.|$)/;

/** How the caller holds a lock that is there; `keep`: a change leaves its holder as it is. */
type LockHold = { holds: true; keep: boolean } | { holds: false; refused?: SchemaLockRefused };

/**
 * Whether the caller holds this lock (the list in the file header). `refused` is the missing permission
 * of an agent that would hold it with the permission, so the answer can name the word and where it is given.
 *
 * A lock set on REST stores the token's `sub`, which is the bare account name for an owner in person; a
 * lock a package installed in the owner's name stores the GHII (services/component/registrar.ts). Both
 * spellings are the same person.
 */
async function lockHold(deps: Deps, caller: CallerContext, lockedBy: string, key: string, code: string): Promise<LockHold> {
  if (lockedBy === caller.auth.sub || lockedBy === caller.principal) return { holds: true, keep: false };

  const place = ORGANISM_KEY.exec(key);
  const ofPlace = !!place?.[2] && isOrganismNamespace(lockedBy, place[1]!);
  const holder = parseGAII(lockedBy);
  const siblings = !!holder && holder.node === deps.config.nodeId && holder.owner === caller.owner;
  if (caller.inPerson) {
    if (siblings) return { holds: true, keep: false };
    return ofPlace && await managesPlaceHeld(deps.storage, place[1]!, place[2]!, caller.owner)
      ? { holds: true, keep: true } : { holds: false };
  }
  if (caller.kind !== 'agent') return { holds: false };

  const owners = lockedBy === caller.owner || lockedBy === caller.ownerGhii;
  const words: string[] = [];
  if (owners || siblings) words.push('memory:write-as-owner');
  else if (!ofPlace || !(await managesPlaceHeld(deps.storage, place[1]!, place[2]!, caller.owner))) return { holds: false };
  if (place) words.push('organism:write');
  if (key.startsWith('csm.')) words.push('csm:write');
  const refused = await ownerActRefusal(deps, caller, words, { what: 'Changing a structure lock your agent did not set itself', code });
  return refused ? { holds: false, refused } : { holds: true, keep: true };
}

export interface SchemaLockSet {
  key: string; apply_to: 'exact' | 'prefix'; schema_mode: string; locked_by: string; set_at: string;
}

/** Lock the structure of the records a key pattern reaches, or change the lock that is there. */
export async function writeSchemaLock(
  deps: Deps, caller: CallerContext, key: string, body: unknown,
): Promise<SchemaLockAnswer<SchemaLockSet>> {
  const { storage, config } = deps;
  if (caller.anonymous || caller.visitor) return refuse(403, 'ACCESS_DENIED', NEEDS);
  const parsed = SchemaSetSchema.safeParse(body);
  if (!parsed.success) {
    return refuse(400, 'INVALID_INPUT', 'Invalid request body', {
      violations: parsed.error.issues.map(i => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  const { schema, apply_to, schema_mode: mode } = parsed.data;
  const semanticContext = (body as Record<string, unknown>)?.semantic_context;

  const schemaError = validateSchemaItself(schema);
  if (schemaError) return refuse(400, 'INVALID_SCHEMA', schemaError);

  // The semantic context is checked BEFORE anything is written or evicted: a prefix nobody
  // declared, or a per-field mapping naming a field this schema does not have, describes nothing
  // and must not be stored looking as though it does. The check reads only the request body, so it
  // also runs before the lock check, whose operator pass writes the operator trail: a refused
  // write leaves no trail (secaudit 2026-10-10 I8).
  const semanticProblems = semanticContextErrors(semanticContext, schema);
  if (semanticProblems.length > 0) {
    return refuse(400, 'INVALID_SEMANTIC_CONTEXT', semanticProblems[0]!, {
      violations: semanticProblems.map(message => ({ path: 'semantic_context', message })),
    });
  }

  const existing = await storage.getSchema(key, apply_to);
  const hold: LockHold = existing
    ? await lockHold(deps, caller, existing.lockedBy, key, 'SCHEMA_LOCKED_BY_OTHER') : { holds: false };
  // An app grant or an ecosystem app changes only a lock it holds and sets no new one: a lock governs
  // every account's writes to a matching key (auth/schema-lock-caller.ts, decision 13a of 2026-11-05).
  if ((caller.kind === 'app' || caller.kind === 'ecosystem') && !hold.holds) {
    return refuse(403, 'ACCESS_DENIED', `${NEEDS} An app changes or removes only a lock it set itself.`);
  }

  // Who may lock this pattern at all, and whether another account's lock is beside it or already
  // governs its key (services/schema-lock-rule.ts). The same pattern under the same apply_to is
  // lockHold's answer (DATA-15).
  const passes = (ownerOf: string) => operatorOverride(storage, config, caller.auth, { ownerOf, area: 'schema', action: 'update', subject: key });
  const ruled = await schemaLockRefusal(deps, { ...caller.principalView, isOperator: await caller.operator() }, key, apply_to, passes);
  if (ruled) return refuse(ruled.status, ruled.code, ruled.message, ruled.details);

  if (existing && !hold.holds && !(await passes(existing.lockedBy))) {
    return hold.refused
      ?? refuse(403, 'SCHEMA_LOCKED_BY_OTHER', `This structure is locked by ${existing.lockedBy}. Ask them to unlock it, or make your own copy.`);
  }

  // Where an organism's or a workspace's rule on structure changes is on, an agent's lock on its
  // keys waits for a person (services/organism/agent-policy-set.ts). The same lock again changes nothing.
  if (!existing || existing.schemaMode !== mode || valueDigest(existing.schemaJson) !== valueDigest(schema)) {
    const held = await agentSchemaLockHold(deps, caller.principalView, key, apply_to, { schema, mode });
    if (held) return refuse(held.status, held.code, held.message, held.details);
  }

  // Remove the old schema from the validator cache when it is replaced.
  if (existing) removeFromCache(existing.schemaJson);

  const now = new Date().toISOString();
  const keeps = hold.holds && hold.keep;
  const record = await storage.setSchema({
    keyPattern: key,
    applyTo: apply_to,
    schemaJson: schema,
    schemaMode: mode,
    lockedBy: keeps ? existing!.lockedBy : caller.auth.sub,
    setAt: existing?.setAt ?? now,
    updatedAt: now,
    semanticContext: semanticContext && typeof semanticContext === 'object'
      ? semanticContext as Record<string, unknown>
      : undefined,
  });
  logger.info('schema lock set', { key, apply_to, locked_by: record.lockedBy, replaced: existing?.lockedBy ?? null, by: caller.auth.sub });
  if (keeps) await recordAgentAct(deps, caller, { act: 'lock_set', what: key, subject: key });
  emitChange('schemas');
  return { ok: true, data: { key: record.keyPattern, apply_to: record.applyTo, schema_mode: record.schemaMode, locked_by: record.lockedBy, set_at: record.setAt } };
}

/**
 * Remove one lock. One row: the table key is (key pattern, apply_to), and an exact lock and a prefix
 * lock on the same pattern can belong to two different principals. Without `asked` the exact row is the
 * one, else the prefix row; only that row is checked and removed (DATA-15).
 */
export async function removeSchemaLock(
  deps: Deps, caller: CallerContext, key: string, asked: unknown,
): Promise<SchemaLockAnswer<{ key: string; apply_to: 'exact' | 'prefix' }>> {
  const { storage, config } = deps;
  if (caller.anonymous || caller.visitor) return refuse(403, 'ACCESS_DENIED', NEEDS);
  if (asked !== undefined && asked !== 'exact' && asked !== 'prefix') {
    return refuse(400, 'INVALID_INPUT', 'apply_to must be "exact" or "prefix". Leave it out to remove the exact lock, or the prefix lock when there is no exact one.');
  }
  const record: SchemaRecord | null = asked
    ? await storage.getSchema(key, asked)
    : await storage.getSchema(key, 'exact') ?? await storage.getSchema(key, 'prefix');
  if (!record) {
    return refuse(404, 'NO_SCHEMA', `Nothing has a set structure under "${key}" yet. Create one first if you want to lock its shape.`);
  }

  const hold = await lockHold(deps, caller, record.lockedBy, key, 'NOT_SCHEMA_OWNER');
  if (!hold.holds && !(await operatorOverride(storage, config, caller.auth,
    { ownerOf: record.lockedBy, area: 'schema', action: 'delete', subject: key }))) {
    return hold.refused ?? refuse(403, 'NOT_SCHEMA_OWNER', 'Only whoever set this structure, or whoever runs the node, can remove it. Ask one of them.');
  }
  // The holder of a CSM's own lock row removes it only as that CSM's registering account, as only that
  // account sets it (rule 5; services/schema-lock-rule.ts csmLockRemovalRefusal).
  if (hold.holds) {
    const notYours = await csmLockRemovalRefusal(storage, { ...caller.principalView, isOperator: await caller.operator() }, record);
    if (notYours) return refuse(notYours.status, notYours.code, notYours.message, notYours.details);
  }

  const held = await agentSchemaLockHold(deps, caller.principalView, key, record.applyTo, null);
  if (held) return refuse(held.status, held.code, held.message, held.details);

  await storage.deleteSchema(key, record.applyTo);
  removeFromCache(record.schemaJson);
  logger.info('schema lock removed', { key, apply_to: record.applyTo, locked_by: record.lockedBy, removed_by: caller.auth.sub });
  if (hold.holds && hold.keep) await recordAgentAct(deps, caller, { act: 'lock_removed', what: key, subject: key });
  emitChange('schemas');
  return { ok: true, data: { key, apply_to: record.applyTo } };
}

/**
 * The lock that governs a key, whoever asks; `viewer` is null when nobody is signed in. The lock a CSM
 * owns answers as no lock to a caller the CSM's visibility refuses (csmLockShownTo).
 */
export async function readSchemaLock(deps: Deps, viewer: CallerContext | null, key: string): Promise<Record<string, unknown>> {
  const found = await deps.storage.findApplicableSchema(key);
  if (!found || !(await csmLockShownTo(deps.storage, found.keyPattern, viewer))) return { key, has_schema: false };
  return {
    key,
    has_schema: true,
    schema: found.schemaJson,
    apply_to: found.applyTo,
    schema_mode: found.schemaMode,
    locked_by: found.lockedBy,
    set_at: found.setAt,
    semantic_context: found.semanticContext ?? null,
  };
}
