/**
 * @file src/services/node-admin/restore.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The import behind POST /v1/admin/restore: writes the owners, agents, actions, boards,
 *   agents' memory records and wallet transactions of an `aimeat backup` file, and reports per kind
 *   how many were imported, how many were skipped because the record already exists, and how many
 *   failed for any other reason. `restored` is true only when nothing failed.
 * @structure restoreBackup(storage, body, actor?) · RestoreActor · RestoreOutcome
 * @usage const outcome = await restoreBackup(storage, req.body, actor);
 * @version-history
 *   2026-12-26 — An agent that is not on the server any more comes back without its credentials, as in a
 *     whole restore (storage/backup/ended-rights.ts), and `reconnect` names it (security review, decision U3-5).
 *   2026-12-25 — Comment only: which backups leave an agent's empty permission list out (security review
 *     portion 58, C5).
 *   2026-12-22 — An agent whose name a removal still clears is a failure line that says to try again
 *     (services/agent/free-name.ts; security review portion 31, round 11).
 *   2026-12-23 — Security review portion 45. The operator's agent restores every owner and agent row
 *     without the operator role and without a permission word it does not hold (`left_out` names them,
 *     F-0787340b79), and a memory record only into the agent whose list it stands in and never a key
 *     the memory routes refuse (F-7b640bdae0). A row with no permission list gets none, not `*`. The
 *     restore itself is in the operator history, and the per-person line counts actions, boards and
 *     transactions too (F-fa24170d53). The operator in person restores a file as it is.
 *   2026-10-27 — secaudit2026oct26: with the restoring actor, one operator-trail line per person the
 *     restore wrote into, and an agent the operator's agent restores gets no looser a clearance than
 *     the restoring agent's own (clearanceBoundByApprover). The operator in person restores as before.
 *   v1.0.0 — 2026-10-16 — Extracted from routes/admin-monitoring.ts. Every create error was logged as
 *     "skip duplicates" at warn level and the answer always said `restored: true`; a duplicate is now
 *     told apart from any other failure (the record with the same key exists afterwards), other
 *     failures are counted and logged at error level, and `restored` is false when any occurred
 *     (QA audit P6-07).
 */
import type { Storage, MemoryRecord, WalletTransaction } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { logger } from '../../utils/logger.js';
import { ownerGhiiOf, localAccountOf } from '../../utils/gaii.js';
import { recordOperatorAction, recordOperatorNodeAct } from '../operator-record/access-audit.js';
import { clearanceBoundByApprover } from '../agent/clearance.js';
import { isOperatorAccount } from '../../utils/operator-account.js';
import { uncoveredScopes } from '../../utils/scope-coverage.js';
import { writtenKeyRefusal } from '../../utils/reserved-keys.js';
import { isSecretRecordKey, isWorkspaceShareKey } from '../secret/records.js';
import { holdNameFree } from '../agent/free-name.js';
import { generateKeyPair } from '../../auth/keypair.js';

type Kind = 'owners' | 'agents' | 'actions' | 'boards' | 'memories' | 'transactions';
type Counts = Record<Kind, number>;
/** What a person's own line counts. `records` is the word the feed sentence uses for memories. */
type Tallied = 'records' | 'agents' | 'actions' | 'boards' | 'transactions';

/** The most failure lines the answer carries; the log has every one. */
const MAX_FAILURE_LINES = 20;

export interface RestoreFailure { kind: Kind; key: string; error: string }

/** What a restored row came back without, when the operator's agent restored it: the operator role of
 *  an account, or the permission words of an agent that the restoring agent does not hold itself. */
export interface RestoreLeftOut { kind: 'owners' | 'agents'; key: string; words: string[] }

export interface RestoreOutcome {
  /** True only when every record was imported or already existed. */
  restored: boolean;
  imported: Counts;
  /** Records skipped because a record with the same key already exists on this node. */
  skipped_duplicates: Counts;
  /** Records that were not written for any other reason. */
  failed: Counts;
  /** The first failures, with the record's key and the storage error. */
  failures: RestoreFailure[];
  /** Imported rows that came back without the operator role or some permission words. Empty when the
   *  operator restores in person. */
  left_out: RestoreLeftOut[];
  /** The agents that came back without their credentials: the owner of each connects it again. */
  reconnect: string[];
}

const zero = (): Counts => ({ owners: 0, agents: 0, actions: 0, boards: 0, memories: 0, transactions: 0 });

function errorText(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).slice(0, 300);
}

/**
 * A primary-key or unique violation: Postgres SQLSTATE 23505, better-sqlite3 SQLITE_CONSTRAINT_*.
 * Used for transactions, which have no getter by id to ask instead. The same test as
 * routes/agent-tasks/dedupe.ts isUniqueViolation, which a service may not import.
 */
function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; message?: string } | null;
  if (!e) return false;
  if (e.code === '23505') return true;
  if (typeof e.code === 'string' && e.code.startsWith('SQLITE_CONSTRAINT')) return true;
  return /unique constraint|UNIQUE constraint failed|duplicate key/i.test(e.message || '');
}

/** Who restores, for the operator trail and the clearance bound. Absent: the import alone, as before. */
export interface RestoreActor {
  config: AimeatConfig;
  /** The operator's GHII. */
  operatorGhii: string;
  /** The exact principal: the operator in person, or their agent holding operator:admin. */
  actorGaii: string;
  /** True for the operator in person; false for the operator's agent. */
  inPerson: boolean;
  /** The roles and the permission words the caller holds now (callerOf(req).auth). Read only for the
   *  operator's agent; absent means none. */
  auth?: { roles: string[]; scopes: string[] };
}

/**
 * Why the operator's agent may not write this memory record, or null. A backup carries records of the
 * node's agents, each in the list of the agent that holds it, and no credential. So the record must
 * name the agent whose list it stands in, and its key must be one the memory routes accept from an
 * agent: a record elsewhere, such as an account's AI address or its payout settings, is one the node
 * acts on (security review portion 45, F-7b640bdae0).
 */
async function agentRecordRefusal(storage: Storage, listOf: string, m: MemoryRecord, actor: RestoreActor): Promise<string | null> {
  // First, because a failure line keeps 300 characters.
  const inPerson = 'Only the operator in person restores this record.';
  if (m?.ownerGaii !== listOf) return `${inPerson} It belongs to ${String(m?.ownerGaii ?? 'nobody')}, not to the agent whose list it is in.`;
  if (!await storage.getAgent(listOf)) return `${inPerson} ${listOf} is not an agent on this node.`;
  const key = String(m.key ?? '');
  if (isSecretRecordKey(key) || isWorkspaceShareKey(key)) return `${inPerson} "${key}" holds a credential, which no backup carries.`;
  const refused = writtenKeyRefusal(key, actor.auth ?? { roles: [] });
  return refused ? `${inPerson} ${refused.message}` : null;
}

/**
 * Does an agent row keep the key it has in the file? Only when this import itself brought its account back,
 * as on a new machine. An account that was here before the import does not have the agent any more, so the
 * agent was removed, or it belongs to an earlier holder of the name: the rule of a whole restore
 * (storage/backup/ended-rights.ts, the Agent row), where the present database says what ended.
 */
function keepsItsKey(row: { gaii?: string; owner?: string }, broughtBack: Set<string>): boolean {
  const ghii = ownerGhiiOf(String(row.gaii ?? ''));
  const account = row.owner ?? localAccountOf(ghii);
  return !!account && broughtBack.has(account) && (ghii === account || ghii.startsWith(`${account}@`));
}

/** What ends the credentials a row had, the fields the whole restore writes: a key whose private half nobody
 *  holds, the ML-DSA-65 pin of the old key cleared, and no token from before now. */
const withoutCredentials = async () =>
  ({ publicKey: (await generateKeyPair()).publicKey, pqPublicKey: null, pqPinnedAt: null, credentialsValidAfter: new Date().toISOString() });

/**
 * Import a backup body. Owners, agents, actions and boards are created; a create that throws is a
 * duplicate when the record with that key exists afterwards, and a failure otherwise. Memory records
 * are written with setMemory (an existing key is replaced, as before) and transactions appended. An
 * agent that is not here any more comes back without its credentials (keepsItsKey), whoever restores.
 *
 * With `actor` (POST /v1/admin/restore), two more things happen (secaudit2026oct26,
 * restoreBackup:raw-cross-account-writes-without-guard-or-trail). Each person whose data the restore
 * wrote reads one line in their account feed naming the operator and the counts
 * (operator-access-audit.ts recordOperatorAction; the operator's own account gets none), and the
 * restore itself is one act in the operator history, with the counts and the names of the accounts it
 * brought back as operators. And when the operator's AGENT restores, a row it creates gets no looser a
 * clearance than the restoring agent's own (agent-clearance.ts clearanceBoundByApprover), no
 * permission word that agent does not hold (scope-coverage.ts, the rule of an approval by an agent) and
 * no operator role: the caller writes the whole body, so a row would otherwise give it more than the
 * operator ticked. `left_out` names what a row lost; the operator ticks it afterwards or restores the
 * file in person.
 */
export async function restoreBackup(storage: Storage, body: unknown, actor?: RestoreActor): Promise<RestoreOutcome> {
  const b = (body ?? {}) as {
    owners?: unknown[]; agents?: unknown[]; actions?: unknown[]; boards?: unknown[];
    agent_data?: Record<string, { memories?: MemoryRecord[]; transactions?: WalletTransaction[] }>;
  };
  const out: RestoreOutcome = { restored: true, imported: zero(), skipped_duplicates: zero(), failed: zero(), failures: [], left_out: [], reconnect: [] };
  /** The words the operator's agent holds; null when nothing is bounded (in person, or no actor). */
  const held = actor && !actor.inPerson ? actor.auth?.scopes ?? [] : null;

  const fail = (kind: Kind, key: string, err: unknown): void => {
    out.failed[kind]++;
    const error = errorText(err);
    logger.error('POST /v1/admin/restore: a record was not imported', { kind, key, error });
    if (out.failures.length < MAX_FAILURE_LINES) out.failures.push({ kind, key, error });
  };

  /** Create one record; on a throw, ask storage whether the key exists to tell a duplicate apart. */
  const createOne = async <T>(kind: Kind, rec: T, key: string, create: (r: T) => Promise<unknown>,
    exists: () => Promise<unknown> | null): Promise<boolean> => {
    try {
      await create(rec);
      out.imported[kind]++;
      return true;
    } catch (err) {
      let present = false;
      try { present = !!(await exists()); } catch (probeErr) {
        logger.error('POST /v1/admin/restore: the duplicate check failed', { kind, key, error: errorText(probeErr) });
      }
      if (present) out.skipped_duplicates[kind]++;
      else fail(kind, key, err);
      return false;
    }
  };

  const operatorsRestored: string[] = [];
  /** The accounts this import created. */
  const broughtBack = new Set<string>();
  for (const o of (b.owners ?? []) as Array<{ name?: string; roles?: unknown }>) {
    const name = String(o?.name ?? '');
    // The file gives the list, so it is read as a list of words whatever its shape.
    const roles = (Array.isArray(o?.roles) ? o.roles : o?.roles ? [o.roles] : []).map(String);
    const operator = isOperatorAccount({ roles });
    const row = held && o?.roles ? { ...o, roles: roles.filter(r => r !== 'operator') } : o;
    if (!await createOne('owners', row as never, name, r => storage.createOwner(r), () => name ? storage.getOwner(name) : null)) continue;
    broughtBack.add(name);
    if (operator && held) out.left_out.push({ kind: 'owners', key: name, words: ['operator'] });
    else if (operator) operatorsRestored.push(name);
  }
  // The persons the restore wrote into, with what it wrote, for the operator trail.
  const touched = new Map<string, Record<Tallied, number>>();
  const tally = (principal: string, kind: Tallied): void => {
    const ghii = ownerGhiiOf(principal);
    const t = touched.get(ghii) ?? { records: 0, agents: 0, actions: 0, boards: 0, transactions: 0 };
    t[kind]++;
    touched.set(ghii, t);
  };
  // The restoring agent's own clearance; null for the operator in person or an agent with none.
  const boundBy = actor && !actor.inPerson ? (await storage.getAgent(actor.actorGaii))?.clearance ?? null : null;

  for (const a of (b.agents ?? []) as Array<{ gaii?: string; owner?: string; clearance?: string | null; defaultScopes?: string[] }>) {
    const gaii = String(a?.gaii ?? '');
    const connected = keepsItsKey(a ?? {}, broughtBack);
    // A backup made on PostgreSQL before 2026-12-25 left an empty list out, and the readers show a missing
    // one as `*`: an agent that held nothing is stored with the empty list it had.
    const wanted = Array.isArray(a?.defaultScopes) ? a.defaultScopes.map(String) : [];
    const dropped = held ? uncoveredScopes(held, wanted) : [];
    const row = {
      ...a, defaultScopes: wanted.filter(w => !dropped.includes(w)),
      ...(boundBy !== null && gaii
        ? { clearance: await clearanceBoundByApprover({ storage, config: actor!.config }, ownerGhiiOf(gaii), a.clearance ?? null, boundBy) }
        : {}),
    };
    if (!await createOne('agents', row as never, gaii, async r => {
      // Asked only when no agent has the name: a duplicate is told apart below, as before.
      if (actor && gaii && !await storage.getAgent(gaii)) await holdNameFree({ storage, config: actor.config }, gaii);
      return storage.createAgent(connected ? r : { ...(r as object), ...await withoutCredentials() } as never);
    }, () => gaii ? storage.getAgent(gaii) : null)) continue;
    tally(gaii, 'agents');
    if (dropped.length) out.left_out.push({ kind: 'agents', key: gaii, words: dropped });
    if (!connected) out.reconnect.push(gaii);
  }
  for (const a of (b.actions ?? []) as Array<{ id?: string; providerGaii?: string }>) {
    const id = String(a?.id ?? '');
    const provider = String(a?.providerGaii ?? '');
    if (await createOne('actions', a as never, `${provider}/${id}`, r => storage.createAction(r),
      () => id && provider ? storage.getAction(id, provider) : null)) tally(provider, 'actions');
  }
  for (const bd of (b.boards ?? []) as Array<{ id?: string; ownerGaii?: string }>) {
    const id = String(bd?.id ?? '');
    if (await createOne('boards', bd as never, id, r => storage.createBoard(r), () => id ? storage.getBoard(id) : null)) tally(String(bd?.ownerGaii ?? ''), 'boards');
  }
  for (const [gaii, data] of Object.entries(b.agent_data ?? {})) {
    for (const m of data?.memories ?? []) {
      try {
        const refused = held ? await agentRecordRefusal(storage, gaii, m, actor!) : null;
        if (refused) { fail('memories', `${gaii}/${m?.key ?? ''}`, refused); continue; }
        await storage.setMemory(m);
        out.imported.memories++;
        tally(String(m?.ownerGaii ?? gaii), 'records');
      } catch (err) { fail('memories', `${gaii}/${m?.key ?? ''}`, err); }
    }
    for (const tx of data?.transactions ?? []) {
      try { await storage.addTransaction(tx); out.imported.transactions++; tally(String(tx?.gaii ?? gaii), 'transactions'); } catch (err) {
        if (isUniqueViolation(err)) out.skipped_duplicates.transactions++;
        else fail('transactions', `${gaii}/${(tx as { id?: string })?.id ?? ''}`, err);
      }
    }
  }

  // One line per person, before the answer (recordOperatorAction never throws).
  if (actor) {
    recordOperatorNodeAct({
      operatorGhii: actor.operatorGhii, actorGaii: actor.actorGaii, area: 'backup', action: 'restore',
      meta: {
        ...out.imported, failed: Object.values(out.failed).reduce((n, c) => n + c, 0),
        ...(operatorsRestored.length ? { operators: operatorsRestored.slice(0, MAX_FAILURE_LINES).join(', ') } : {}),
      },
    });
    for (const [ownerGhii, t] of touched) {
      await recordOperatorAction(storage, actor.config, {
        operatorGhii: actor.operatorGhii, actorGaii: actor.actorGaii, ownerOf: ownerGhii,
        area: 'backup', action: 'restore', subject: 'backup.restore',
        data: {
          records: String(t.records), agents: String(t.agents),
          ...(t.actions ? { actions: String(t.actions) } : {}), ...(t.boards ? { boards: String(t.boards) } : {}),
          ...(t.transactions ? { transactions: String(t.transactions) } : {}),
        },
      });
    }
  }

  out.restored = Object.values(out.failed).every(n => n === 0);
  return out;
}
