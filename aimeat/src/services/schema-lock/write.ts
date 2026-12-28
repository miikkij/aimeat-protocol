/**
 * @file src/services/schema-lock/write.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Set, change, remove and read a schema lock: the one implementation behind PUT, DELETE
 *   and GET /v1/memory/:key/schema, aimeat_csm lock_set, lock_remove and lock_get, and the CLI dispatch.
 *   Moved here from routes/schemas.ts, where the handlers held it (security review, item E1.7).
 *
 *   WHOSE RECORDS IT GOVERNS (services/schema-lock/account.ts). An ordinary account's lock governs that
 *   account's own records and is that account's own row; a node-wide lock (an organism's, a CSM's, the
 *   node's, the operator's) governs every account. A caller meets their own account's row and the
 *   node-wide one, never another account's: that one answers as no lock. The operator reads and removes
 *   one account's lock by naming the account, and the removal is on that account's own record.
 *
 *   WHO HOLDS A LOCK that is there (lockHold):
 *   - the principal that set it (DATA-15: the exact principal);
 *   - the owner in person, for a lock one of their agents set;
 *   - since 2026-12-25 (Jouni) an agent of the owner, for a lock its owner or another of the owner's
 *     agents set, when it holds memory:write-as-owner. memory:write alone is not enough: every agent
 *     holds that word from its start, and a lock governs what every agent and app of the owner may write,
 *     a node-wide one what every account may. A key in an organism's space needs organism:write too, and a CSM's own key csm:write;
 *   - whoever manages the place, for a lock the organism holds on its own or a workspace's keys: the workspace's
 *     creator or a creator or admin of the organism in person, or their agent holding organism:write.
 *     The same people hold a lock on the organism's or a workspace's keys whose setter, an account of
 *     this node or its agent, manages the place no more; the setter then holds it no more
 *     (services/schema-lock/rule.ts keepsPlaceLock).
 *   An app holds no lock. An outside app, a visitor and another account's agent hold nothing they did not set.
 *   A lock changed by an agent in its owner's or a sibling's place keeps its holder, as a place's does.
 *
 *   The organism's or workspace's agent policy is asked after that, for every agent, and may hold the
 *   change for a person (services/place/agent-policy-set.ts agentSchemaLockHold).
 * @structure SchemaLockAnswer · lockHold · namedAccount · writeSchemaLock · removeSchemaLock ·
 *   readSchemaLock · listSchemaLocks
 * @usage
 *   const out = await writeSchemaLock({ storage, config }, caller, key, { schema, apply_to: 'prefix', schema_mode: 'open' });
 *   if (!out.ok) return refuse(out);
 * @version-history
 *   2026-12-28 — A lock an account sets under `csm.` is stored as one that counts in the account's limits
 *     (security review portion 87, F-1; Jouni, 2026-12-28).
 *   2026-12-26 — The account that set a lock on an organism's keys knows of it also after it was removed
 *     from the organism, so it still frees its own area there.
 *   2026-12-26 — The lock on a key of a private organism is read and removed as one that is not there by a
 *     caller with no relation to the organism (lockKnownTo; consumer accounts phase 3).
 *   v1.3.1 — 2026-12-26 — An app holds no lock, also not one stored under its owner's identity (security
 *     review portion 72, F-6e342fdbc0).
 *   v1.3.0 — 2026-12-26 — A lock has a largest size, and an account's and an organism's locks together
 *     (services/place/lock-room.ts); listSchemaLocks reads no schema (security review portion 72,
 *     F-7e4aeccbbb and F-8b85baf2ef).
 *   v1.2.2 — 2026-12-26 — The organism's managers hold a lock the organism holds on its own keys too, which
 *     an erased setter left to it (Jouni; security review U4-18).
 *   v1.2.1 — 2026-12-26 — A lock on an organism's keys whose setter left, was removed or lost the admin
 *     role is held by the place's managers and not by the setter (security review portion 65, F-d321cad7d1).
 *   v1.1.2 — 2026-12-25 — The limit is the account's own number where it held more before (accountLockMax).
 *   v1.1.1 — 2026-12-25 — The operator's NO_SCHEMA answer says to name the account whose lock is meant.
 *   v1.2.0 — 2026-12-25 — listSchemaLocks answers the node-wide locks shown.ts names for its caller; it
 *     named every account and organism that holds one (Jouni, 2026-12-25).
 *   v1.2.0 — 2026-12-25 — writeSchemaLock stores nothing for an account erased while it runs: 410 ACCOUNT_GONE
 *     (security review portion 59).
 *   v1.1.0 — 2026-12-25 — An ordinary account's lock governs its own records and no other account reads
 *     or meets it (Core 6.6). The operator names an account to read or remove its lock. listSchemaLocks,
 *     moved from routes/schemas.ts, answers the node-wide locks and the caller's own.
 *   v1.0.0 — 2026-12-25 — Initial: moved from routes/schemas.ts, and an agent of the owner holds what its
 *     owner and its siblings set (security review, item E1.7).
 */
import type { AimeatConfig } from '../../config.js';
import type { SchemaLockHead, SchemaRecord, Storage } from '../../storage/interface.js';
import { lockBytes } from '../../storage/schema-lock-size.js';
import { SchemaSetSchema } from '../../models/schemas.js';
import { logger } from '../../utils/logger.js';
import { semanticContextErrors } from '../../utils/onto-context.js';
import { parseGAII } from '../../utils/gaii.js';
import { accountsNow } from '../account/late-write.js';
import { ownerActRefusal } from '../permission/acts-for-owner.js';
import { recordAgentAct } from '../agent-record/act-feed.js';
import type { CallerContext } from '../caller-context.js';
import { csmLockShownTo } from '../csm/csm-service.js';
import { emitChange } from '../event-bus.js';
import { operatorOverride } from '../operator/override.js';
import { agentSchemaLockHold } from '../place/agent-policy-set.js';
import { lockRoom, lockRoomRefusal } from '../place/lock-room.js';
import { valueDigest } from '../place/manifest-change.js';
import { knownOrganism } from '../place/known-to.js';
import { isOrganismNamespace } from '../place/own-namespace.js';
import { lockHolderAccount } from '../csm/erased-lock-holders.js';
import { csmLockRemovalRefusal, keepsPlaceLock, schemaLockRefusal } from './rule.js';
import { removeFromCache, validateSchemaItself } from '../schema-validator.js';
import { managesPlaceHeld } from '../workspace/place-held.js';
import { accountOfNamespace, lockAccountFor, lockCountsFor } from './account.js';
import { accountLockLimit, accountLockMax, SchemaLockLimitError } from './limit.js';
import { lockPlace, newLockPlace, storeLocks } from './place.js';
import { locksShownTo } from './internal/shown.js';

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

/**
 * Whether the caller may know of this lock: one on a private organism's keys is known to whom the
 * organism is, and to the account that set it, also after that account was removed from the organism.
 */
async function lockKnownTo({ storage, config }: Deps, viewer: CallerContext | null, lock: Pick<SchemaRecord, 'keyPattern' | 'lockedBy'>): Promise<boolean> {
  const id = ORGANISM_KEY.exec(lock.keyPattern)?.[1];
  if (!id || !(await storage.getOrganism(id))) return true;
  const person = viewer && !viewer.anonymous && !viewer.visitor ? viewer : null;
  const setter = lockHolderAccount(lock.lockedBy, config.nodeId);
  if (person && setter !== null && setter === accountOfNamespace(person.owner)) return true;
  return !!(await knownOrganism(storage, id, { principal: person?.principal, owner: person?.owner, auth: person?.auth ?? null }));
}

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
  // An app acts in its owner's identity, so the comparisons below would take a lock stored under that
  // identity (a workspace's, an installed package's) for the app's own. It never set one.
  if (caller.kind === 'app') return { holds: false };
  const place = ORGANISM_KEY.exec(key);
  const setter = place ? lockHolderAccount(lockedBy, deps.config.nodeId) : null;
  if (setter && !(await keepsPlaceLock(deps.storage, key, setter))) return lapsedHold(deps, caller, setter, place!, code);
  if (lockedBy === caller.auth.sub || lockedBy === caller.principal) return { holds: true, keep: false };

  const ofPlace = !!place && isOrganismNamespace(lockedBy, place[1]!);
  const holder = parseGAII(lockedBy);
  const siblings = !!holder && holder.node === deps.config.nodeId && holder.owner === caller.owner;
  if (caller.inPerson) {
    if (siblings) return { holds: true, keep: false };
    return ofPlace && await managesPlaceHeld(deps.storage, place[1]!, place[2], caller.owner)
      ? { holds: true, keep: true } : { holds: false };
  }
  if (caller.kind !== 'agent') return { holds: false };

  const owners = lockedBy === caller.owner || lockedBy === caller.ownerGhii;
  const words: string[] = [];
  if (owners || siblings) words.push('memory:write-as-owner');
  else if (!ofPlace || !(await managesPlaceHeld(deps.storage, place[1]!, place[2], caller.owner))) return { holds: false };
  if (place) words.push('organism:write');
  if (key.startsWith('csm.')) words.push('csm:write');
  return agentHold(deps, caller, words, code);
}

/** The hold of the owner's agent on a lock it did not set itself, with these permission words. */
async function agentHold(deps: Deps, caller: CallerContext, words: string[], code: string): Promise<LockHold> {
  const refused = await ownerActRefusal(deps, caller, words, { what: 'Changing a structure lock your agent did not set itself', code });
  return refused ? { holds: false, refused } : { holds: true, keep: true };
}

/**
 * The hold on a lock whose setter manages the place no more: the place's managers hold it, as they hold
 * one the organism holds, and the setter hears who does.
 */
async function lapsedHold(deps: Deps, caller: CallerContext, setter: string, place: RegExpExecArray, code: string): Promise<LockHold> {
  if (setter === caller.owner) {
    return { holds: false, refused: refuse(403, code,
      'You set this structure when you managed this organism or workspace, and it belongs to the place now. An admin of the organism, the workspace\'s creator, or whoever runs the node can change or remove it.') };
  }
  if (!caller.inPerson && caller.kind !== 'agent') return { holds: false };
  if (!(await managesPlaceHeld(deps.storage, place[1]!, place[2], caller.owner))) return { holds: false };
  return caller.inPerson ? { holds: true, keep: true } : agentHold(deps, caller, ['organism:write'], code);
}

export interface SchemaLockSet {
  key: string; apply_to: 'exact' | 'prefix'; schema_mode: string; locked_by: string; set_at: string;
  /** The account whose records the lock governs; null: every account's. */
  account: string | null;
}

/**
 * The account whose locks the call is about besides the node-wide ones: the caller's own, or the one the
 * operator names. Undefined for nobody signed in and for a visitor from another node.
 */
async function namedAccount(viewer: CallerContext | null, asked: unknown): Promise<{ account: string | undefined; named: boolean } | SchemaLockRefused> {
  const own = accountOfNamespace(viewer?.owner);
  if (asked === undefined || asked === null || asked === '') return { account: own, named: false };
  const name = typeof asked === 'string' ? accountOfNamespace(asked) : undefined;
  if (name && name === own) return { account: own, named: false };
  if (!viewer || !(await viewer.operator())) {
    return refuse(403, 'ACCESS_DENIED', 'You read and change the structure locks of your own account. Only whoever runs the node can name another account.');
  }
  return name ? { account: name, named: true }
    : refuse(400, 'INVALID_INPUT', 'account is the name of an account on this node, such as "alice".');
}

/** Lock the structure of the records a key pattern reaches, or change the lock that is there. */
export async function writeSchemaLock(
  deps: Deps, caller: CallerContext, key: string, body: unknown,
): Promise<SchemaLockAnswer<SchemaLockSet>> {
  const { storage, config } = deps;
  if (caller.anonymous || caller.visitor) return refuse(403, 'ACCESS_DENIED', NEEDS);
  const accounts = await accountsNow(storage, caller.ownerGhii);
  const parsed = SchemaSetSchema.safeParse(body);
  if (!parsed.success) {
    return refuse(400, 'INVALID_INPUT', 'Invalid request body', {
      violations: parsed.error.issues.map(i => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  const { schema, apply_to, schema_mode: mode } = parsed.data;
  const semanticContext = (body as Record<string, unknown>)?.semantic_context as SchemaRecord['semanticContext'];
  const isOperator = await caller.operator();
  const account = lockAccountFor(key, caller.owner, isOperator);

  // The size is asked before the schema is compiled: compiling a schema of half a megabyte takes seconds.
  // A lock that is there over the limit can be set again, or made smaller. The operator has no limit.
  const room = isOperator ? undefined : lockRoom(config);
  const bytes = lockBytes({ schemaJson: schema, semanticContext });
  if (room && bytes > room.lockBytes) {
    const there = (account ? await storage.getSchema(key, apply_to, account) : null) ?? await storage.getSchema(key, apply_to);
    if (!there || lockBytes(there) < bytes) {
      const large = lockRoomRefusal('lockBytes', room, lockCountsFor(key, caller.owner, isOperator) ? 'account' : 'organism');
      return refuse(large.status, large.code, large.message, { ...large.details });
    }
  }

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

  // The caller meets their own account's lock on the pattern, else the node-wide one.
  const existing = (account ? await storage.getSchema(key, apply_to, account) : null) ?? await storage.getSchema(key, apply_to);
  const hold: LockHold = existing
    ? await lockHold(deps, caller, existing.lockedBy, key, 'SCHEMA_LOCKED_BY_OTHER') : { holds: false };
  // An app sets and changes no lock, and an ecosystem app changes only one it holds and sets no new one: a
  // lock governs everything the account's other apps and agents write too (auth/schema-lock-caller.ts,
  // decision 13a of 2026-11-05).
  if ((caller.kind === 'app' || caller.kind === 'ecosystem') && !hold.holds) {
    return refuse(403, 'ACCESS_DENIED', `${NEEDS} ${caller.kind === 'app' ? 'An app sets, changes and removes no lock.' : 'An app changes or removes only a lock it set itself.'}`);
  }

  // Who may lock this pattern at all, and whether another account's lock is beside it or already
  // governs its key (services/schema-lock/rule.ts). The same pattern under the same apply_to is
  // lockHold's answer (DATA-15).
  const passes = (ownerOf: string) => operatorOverride(storage, config, caller.auth, { ownerOf, area: 'schema', action: 'update', subject: key });
  const ruled = await schemaLockRefusal(deps, { ...caller.principalView, isOperator }, key, apply_to, passes);
  if (ruled) return refuse(ruled.status, ruled.code, ruled.message, ruled.details);

  if (existing && !hold.holds && !(await passes(existing.lockedBy))) {
    return hold.refused
      ?? refuse(403, 'SCHEMA_LOCKED_BY_OTHER', `This structure is locked by ${existing.lockedBy}. Ask them to unlock it, or make your own copy.`);
  }

  // Where an organism's or a workspace's rule on structure changes is on, an agent's lock on its
  // keys waits for a person (services/place/agent-policy-set.ts). The same lock again changes nothing.
  if (!existing || existing.schemaMode !== mode || valueDigest(existing.schemaJson) !== valueDigest(schema)) {
    const held = await agentSchemaLockHold(deps, caller.principalView, key, apply_to, { schema, mode });
    if (held) return refuse(held.status, held.code, held.message, held.details);
  }

  // Remove the old schema from the validator cache when it is replaced.
  if (existing) removeFromCache(existing.schemaJson);

  const now = new Date().toISOString();
  const keeps = hold.holds && hold.keep;
  const place = existing && !existing.account
    ? await lockPlace(storage, config.nodeId, { keyPattern: key, applyTo: apply_to, owner: caller.owner, isOperator })
    : newLockPlace(config.nodeId, { keyPattern: key, owner: caller.owner, isOperator });
  const record: SchemaRecord = {
    keyPattern: key,
    applyTo: apply_to,
    schemaJson: schema,
    schemaMode: mode,
    lockedBy: keeps ? existing!.lockedBy : caller.auth.sub,
    setAt: existing?.setAt ?? now,
    updatedAt: now,
    semanticContext: semanticContext && typeof semanticContext === 'object' ? semanticContext : undefined,
  };
  // The rule above counted the account's locks; another request may have taken the last place since. The
  // size of this one lock is asked above, beside the row it takes the place of, wherever that row is.
  const max = await accountLockMax(storage, config.nodeId, place.account ?? caller.owner);
  try {
    if (!(await storeLocks(storage, [{ record, place }], max, accounts, room && { ...room, lockBytes: Infinity }))) {
      throw new SchemaLockLimitError(accountLockLimit(max));
    }
  } catch (err) {
    if (!(err instanceof SchemaLockLimitError)) throw err;
    return refuse(err.refusal.status, err.refusal.code, err.refusal.message, { ...err.refusal.details });
  }
  // The operator's node-wide lock takes the place of one on the operator's own records.
  if (isOperator) await storage.deleteSchema(key, apply_to, caller.owner);
  logger.info('schema lock set', { key, apply_to, account: place.account ?? null, locked_by: record.lockedBy, replaced: existing?.lockedBy ?? null, by: caller.auth.sub });
  if (keeps) await recordAgentAct(deps, caller, { act: 'lock_set', what: key, subject: key });
  emitChange('schemas');
  return { ok: true, data: { key: record.keyPattern, apply_to: record.applyTo, schema_mode: record.schemaMode, locked_by: record.lockedBy, set_at: record.setAt, account: place.account ?? null } };
}

/**
 * Remove one lock. One row: an exact lock and a prefix lock on the same pattern can belong to two
 * different principals. The caller's own account's rows are looked at before the node-wide ones, and the
 * operator's the other way round; without `asked` the exact row is the one, else the prefix row. Only
 * that row is checked and removed (DATA-15). `of` is the account the operator names, whose rows alone
 * are then looked at.
 */
export async function removeSchemaLock(
  deps: Deps, caller: CallerContext, key: string, asked: unknown, of?: unknown,
): Promise<SchemaLockAnswer<{ key: string; apply_to: 'exact' | 'prefix'; account: string | null }>> {
  const { storage, config } = deps;
  if (caller.anonymous || caller.visitor) return refuse(403, 'ACCESS_DENIED', NEEDS);
  if (asked !== undefined && asked !== 'exact' && asked !== 'prefix') {
    return refuse(400, 'INVALID_INPUT', 'apply_to must be "exact" or "prefix". Leave it out to remove the exact lock, or the prefix lock when there is no exact one.');
  }
  const who = await namedAccount(caller, of);
  if ('ok' in who) return who;
  const isOperator = await caller.operator();
  const own = who.account ? () => storage.getSchema(key, asked, who.account) : async () => null;
  const nodeWide = who.named ? async () => null : () => storage.getSchema(key, asked);
  const record: SchemaRecord | null = isOperator ? await nodeWide() ?? await own() : await own() ?? await nodeWide();
  if (!record || !(await lockKnownTo(deps, caller, record))) {
    // An operator removed any account's lock without naming the account until 2026-12-25.
    const naming = isOperator && !who.named ? ' If one account set the lock on its own records, name that account in `account`.' : '';
    return refuse(404, 'NO_SCHEMA', `Nothing has a set structure under "${key}" yet. Create one first if you want to lock its shape.${naming}`);
  }

  const hold = await lockHold(deps, caller, record.lockedBy, key, 'NOT_SCHEMA_OWNER');
  if (!hold.holds && !(await operatorOverride(storage, config, caller.auth,
    { ownerOf: record.lockedBy, area: 'schema', action: 'delete', subject: key }))) {
    return hold.refused ?? refuse(403, 'NOT_SCHEMA_OWNER', 'Only whoever set this structure, or whoever runs the node, can remove it. Ask one of them.');
  }
  // The holder of a CSM's own lock row removes it only as that CSM's registering account, as only that
  // account sets it (rule 5; services/schema-lock/rule.ts csmLockRemovalRefusal).
  if (hold.holds) {
    const notYours = await csmLockRemovalRefusal(storage, { ...caller.principalView, isOperator }, record);
    if (notYours) return refuse(notYours.status, notYours.code, notYours.message, notYours.details);
  }

  const held = await agentSchemaLockHold(deps, caller.principalView, key, record.applyTo, null);
  if (held) return refuse(held.status, held.code, held.message, held.details);

  await storage.deleteSchema(key, record.applyTo, record.account);
  removeFromCache(record.schemaJson);
  logger.info('schema lock removed', { key, apply_to: record.applyTo, account: record.account ?? null, locked_by: record.lockedBy, removed_by: caller.auth.sub });
  if (hold.holds && hold.keep) await recordAgentAct(deps, caller, { act: 'lock_removed', what: key, subject: key });
  emitChange('schemas');
  return { ok: true, data: { key, apply_to: record.applyTo, account: record.account ?? null } };
}

/**
 * The lock that governs a key in the caller's own records, or the node-wide one when nobody is signed in
 * (`viewer` null). Another account's lock answers as no lock, and so does the lock a CSM owns to a caller
 * the CSM's visibility refuses (csmLockShownTo). `of` is the account the operator names.
 */
export async function readSchemaLock(
  deps: Deps, viewer: CallerContext | null, key: string, of?: unknown,
): Promise<SchemaLockAnswer<Record<string, unknown>>> {
  const who = await namedAccount(viewer, of);
  if ('ok' in who) return who;
  const found = await deps.storage.findApplicableSchema(key, who.account);
  if (!found || !(await csmLockShownTo(deps.storage, found.keyPattern, viewer))
    || !(await lockKnownTo(deps, viewer, found))) return { ok: true, data: { key, has_schema: false } };
  return { ok: true, data: {
    key,
    has_schema: true,
    schema: found.schemaJson,
    apply_to: found.applyTo,
    schema_mode: found.schemaMode,
    locked_by: found.lockedBy,
    set_at: found.setAt,
    semantic_context: found.semanticContext ?? null,
    account: found.account ?? null,
  } };
}

/**
 * The locks the caller, null for nobody signed in, may see: of the node-wide ones those shown.ts names
 * (the node's; signed in also their organisms' and readable CSMs'), and their own account's. With `of`,
 * the account the operator names in the place of their own.
 */
export async function listSchemaLocks(
  deps: Deps, viewer: CallerContext | null, prefix: string | undefined, of?: unknown,
): Promise<SchemaLockAnswer<SchemaLockHead[]>> {
  const who = await namedAccount(viewer, of);
  if ('ok' in who) return who;
  const locks = await locksShownTo(deps, viewer, await deps.storage.listSchemas(prefix, { heads: true }));
  if (who.account) locks.push(...await deps.storage.listAccountSchemas(who.account, prefix, { heads: true }));
  return { ok: true, data: locks };
}
