/**
 * @file src/storage/providers/postgres-kysely/methods/identity-erasure.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What goes with one identity, and with the cortexes, ecosystem apps and credentials of an
 *   account, for the Postgres backend. Moved out of owner-cascade.ts, so the start steps and the
 *   operator's decision on a held name (held-names.ts) reach the same functions the account deletion
 *   calls without importing the cascade and, through it, the provider class (an import cycle,
 *   check:deps). owner-cascade.ts exports them again for its callers.
 * @structure
 *   - cascadeDeleteIdentityData(db, gaii) — every owner-scoped table for ONE identity (GHII or GAII)
 *   - deleteInstalledCortexesDb(db, name, ghiis, opts) — the cortexes the account installed, with
 *     what their activation made
 *   - deleteEcosystemAppsDb(db, owner, geais, opts) — the ecosystem apps the account connected, as its
 *     agents go
 *   - deleteAccountCredentialsDb(db, owner, opts) — the app grants, personal access tokens and session
 *     rows issued in the account name
 * @usage import { cascadeDeleteIdentityData } from './identity-erasure.js';
 * @version-history
 *   2026-12-28 — deleteInstalledCortexesDb also writes the plain name an erased `<account>/<name>` answered
 *     down as freed (security review portions 85 and 86, F-3).
 *   2026-12-26 — The prompts and ontologies an operator's activation stored under the operator go too.
 *   2026-12-22 — The replies under the identity's board posts go with them (board-threads.ts)
 *     (security review portion 32).
 *   2026-12-11 — PublishAttempt and PublishMetric of the identity's own connections join the
 *     per-identity cascade, before the connections.
 *   2026-11-20 — ValueKey and ValueDaily join the per-identity cascade (value signals, migration 0135).
 *   2026-11-04 — MemoryTotals joins the per-identity cascade, after Memory (codebase analysis 2026-11-03, item C3).
 *   v1.6.0 — 2026-10-29 — deleteInstalledCortexesDb writes each bare cortex name it deletes down as freed
 *     (`freed:<pseudonym>`): free for the next install, and the apps that loaded it ask their owner first
 *     (secaudit2026oct26 round 8c, services/cortex-holder-change.ts).
 *   v1.5.0 — 2026-10-22 — KnowledgeLink joins the per-identity cascade: the links of the identity's
 *     packages and the ones it contributed (secaudit 2026-10, v79).
 *   v1.4.0 — 2026-10-09 — Connection, ConnectionDelegation and ProviderClient join the per-identity
 *     cascade, so deleteAgent takes an agent's outside accounts and its own app clients (secrets
 *     audit 2026-10-09, chapter 2).
 *   v1.3.0 — 2026-09-29 — ClassificationAudit joins the per-identity cascade (TARGET-082 V4).
 *   v1.2.0 — 2026-09-29 — ContentLabel joins the per-identity cascade (TARGET-082).
 *   v1.1.0 — 2026-09-26 — deleteAccountCredentialsDb: what deleteOwnerCascade deleted inline for the
 *     app grants, the personal access tokens and the session rows, with `before` for the operator's
 *     decision on a held name.
 *   2026-12-25 — deleteEcosystemAppsDb: an account deletion also takes what the apps the person removed
 *     earlier left (security review portion 54). removedAppIdentitiesDb looks for them in every column the
 *     deletion settles (storage/removed-app-columns.ts), not only in five tables (change-prover).
 *   v1.0.0 — 2026-09-26 — cascadeDeleteIdentityData and deleteInstalledCortexesDb moved out of
 *     owner-cascade.ts; deleteInstalledCortexesDb takes `names`, for the operator's decision on a
 *     held name. deleteEcosystemAppsDb is what deleteOwnerCascade did for the ecosystem apps inline.
 */
import { sql, type Kysely } from 'kysely';
import type { DB } from '../db-types.js';
import { deleteRepliesUnderDb, lockBoardsOfDb } from './board-threads.js';
import { partyIdentities, erasedPartyPseudonym } from '../../../erased-party.js';
import { REMOVED_APP_COLUMNS } from '../../../removed-app-columns.js';
import { erasedCortexParts, freedPlainNames, shortNamesOf } from '../../../erased-cortex.js';
import { invalidateSchemaLockCache } from '../../../schema-lock-cache.js';
import { FREED_RELEASE_PREFIX, isFreedRelease } from '../../../types/component-versions.js';

/** A Kysely handle: the root connection or an open transaction. */
type Db = Kysely<DB>;

/**
 * Delete every owner-scoped row belonging to ONE identity. Called once per agent GAII and once per
 * owner GHII, exactly like the SQLite cascade: owner sessions and app grants both resolve to the
 * GHII, so most of what a person has is written under that identity rather than an agent's.
 */
export async function cascadeDeleteIdentityData(db: Db, gaii: string): Promise<void> {
  // Held already when the caller locked the boards of the whole account (deleteOwnerCascade, deleteAgent).
  await lockBoardsOfDb(db, [gaii]);
  // Memory and micro-memory
  await db.deleteFrom('Memory').where('ownerGaii', '=', gaii).execute();
  // The kept totals of this identity (migration 0125). AFTER the memory delete, whose trigger appends
  // the rows that take them to zero: deleted first, those rows would stay behind as a negative total
  // for whoever registers the released name next.
  await db.deleteFrom('MemoryTotals').where('ownerGaii', '=', gaii).execute();

  // The write tally for THIS namespace. A deleted username is released for reuse, so a surviving row
  // would hand the next registrant somebody else's history. Rows where this identity was the WRITER
  // into somebody ELSE'S namespace are deliberately NOT deleted here — they are that owner's record
  // of who touched their data, and removing them would turn their "four hands" into three. Those are
  // pseudonymised instead, by pseudonymiseTallyWriterDb (methods/memory-tally.ts), which the owner
  // cascade (owner-cascade.ts deleteOwnerCascade) calls directly.
  await db.deleteFrom('MemoryWriteTally').where('ownerGaii', '=', gaii).execute();
  await db.deleteFrom('MemoryFamilyTally').where('ownerGaii', '=', gaii).execute();
  // The value signals of this namespace's records and this person's daily counts. Rows where an agent
  // of theirs made another person's record are pseudonymised by the owner cascade instead
  // (methods/value.ts pseudonymiseValueProducerDb), the same rule as the tally above.
  await db.deleteFrom('ValueKey').where('ownerGaii', '=', gaii).execute();
  await db.deleteFrom('ValueDaily').where('ownerGhii', '=', gaii).execute();
  // The counts of what data of theirs passed through (migration 0136); theirs, so they go with them.
  await db.deleteFrom('DataDaily').where('ownerGhii', '=', gaii).execute();

  // The archived prior versions of a trackable key. The live row goes above; without this line the
  // value the person last overwrote outlives the value they last wrote, which is the wrong way round.
  // SQLite calls this table memory_history, which is why the parity gate needed a name mapping
  // before it could see either side of it.
  await db.deleteFrom('MemoryVersion').where('ownerGaii', '=', gaii).execute();

  // Actions offered by this identity
  await db.deleteFrom('Action').where('providerGaii', '=', gaii).execute();

  // Work is not deleted here. Both callers settle it first, by one rule (settleLeavingPartyWorkDb in
  // work-ledger-erasure.ts): open work is cancelled and what was held for it goes back, finished work
  // stays for the other side. After deleteOwnerCascade no row names this identity any more; after
  // deleteAgent the rows that stay keep the agent's identity, and deleting them here would take the
  // other side's records.

  // Wallet ledger
  await db.deleteFrom('Transaction').where('gaii', '=', gaii).execute();

  // Boards: posts authored, subscriptions held, then boards owned (with their posts and subscriptions)
  // The replies under a post go with it, as when its author deletes it: nobody can read them any more,
  // and each repeats the post's title.
  await deleteRepliesUnderDb(db, await db.deleteFrom('BoardPost').where('authorGaii', '=', gaii).returning(['boardId', 'postId']).execute());
  await db.deleteFrom('BoardSubscription').where('gaii', '=', gaii).execute();
  const boards = await db.selectFrom('Board').select('boardId').where('ownerGaii', '=', gaii).execute();
  const boardIds = boards.map(b => b.boardId);
  if (boardIds.length) {
    await db.deleteFrom('BoardPost').where('boardId', 'in', boardIds).execute();
    await db.deleteFrom('BoardSubscription').where('boardId', 'in', boardIds).execute();
  }
  await db.deleteFrom('Board').where('ownerGaii', '=', gaii).execute();

  // Consent and its audit trail
  await db.deleteFrom('ConsentAudit').where('ownerGaii', '=', gaii).execute();
  await db.deleteFrom('Consent').where('ownerGaii', '=', gaii).execute();

  // Files
  await db.deleteFrom('StorageFile').where('ownerGaii', '=', gaii).execute();

  // Moderation flags raised by this identity
  await db.deleteFrom('Flag').where('flaggedBy', '=', gaii).execute();

  // Escrow holds
  await db.deleteFrom('EscrowHold').where('fromGaii', '=', gaii).execute();

  // One-time keys
  await db.deleteFrom('Otk').where('ownerGaii', '=', gaii).execute();

  // OAuth tokens and approvals
  await db.deleteFrom('OAuthRefreshToken').where('gaii', '=', gaii).execute();
  await db.deleteFrom('OAuthApproval').where('gaii', '=', gaii).execute();

  // Tasks and their event log. AgentTaskEvent.taskId references AgentTask.id (the surrogate), unlike
  // the dispute and board relations above.
  const tasks = await db.selectFrom('AgentTask').select('id').where('agentGaii', '=', gaii).execute();
  const taskIds = tasks.map(t => t.id);
  if (taskIds.length) await db.deleteFrom('AgentTaskEvent').where('taskId', 'in', taskIds).execute();
  await db.deleteFrom('AgentTask').where('agentGaii', '=', gaii).execute();

  // Directives, activity, messages, telemetry, webhook log, onboarding
  await db.deleteFrom('AgentDirective').where('agentGaii', '=', gaii).execute();
  await db.deleteFrom('AgentActivity').where('agentGaii', '=', gaii).execute();
  await db.deleteFrom('AgentMessage').where('agentGaii', '=', gaii).execute();
  await db.deleteFrom('TelemetryEvent').where('agentGaii', '=', gaii).execute();
  await db.deleteFrom('WebhookDeliveryLog').where('agentGaii', '=', gaii).execute();
  await db.deleteFrom('AgentOnboarding').where('agentGaii', '=', gaii).execute();

  // The agent rules and budget this identity set for itself.
  await db.deleteFrom('OwnerAgentDefault').where('ownerGaii', '=', gaii).execute();

  // AI usage: the raw events, their archive, and the daily rollup. Two owner columns, and the
  // cascade walks each identity once, so one clause with the same value catches the agent pass and
  // the GHII pass alike. `consumerGhii` is deliberately NOT matched: on a row where somebody else
  // consumed this owner's capability it names the OTHER party, and clearing by it would delete a
  // counterparty's record of what they spent — the same reasoning that pseudonymises the write tally
  // instead of deleting it.
  //
  // Written out three times rather than looped over the names. A loop reads as one idea, but
  // scripts/check-storage-parity.ts greps these files for `deleteFrom('<Table>')` and a table name
  // that only ever exists as a loop variable is invisible to it: the first draft of this block was a
  // loop, the cascade was correct, and the gate reported all three tables as uncleared.
  await db.deleteFrom('AgentUsageEvent')
    .where(eb => eb.or([eb('agentGaii', '=', gaii), eb('ownerGhii', '=', gaii)])).execute();
  await db.deleteFrom('AgentUsageEventArchive')
    .where(eb => eb.or([eb('agentGaii', '=', gaii), eb('ownerGhii', '=', gaii)])).execute();
  await db.deleteFrom('AgentUsageDaily')
    .where(eb => eb.or([eb('agentGaii', '=', gaii), eb('ownerGhii', '=', gaii)])).execute();
  // What an AI decided on this person's behalf (TARGET-080). Theirs, so it goes with them.
  await db.deleteFrom('AiDecision')
    .where(eb => eb.or([eb('ownerGhii', '=', gaii), eb('principal', '=', gaii)])).execute();
  // The classification labels on this person's own content (TARGET-082). Labels on organism
  // content carry no ownerGaii and go with the organism.
  await db.deleteFrom('ContentLabel').where('ownerGaii', '=', gaii).execute();
  // The classification audit log of this person's own content (TARGET-082 V4). Rows in which they
  // were only the reader of someone else's content are that person's record and stay.
  await db.deleteFrom('ClassificationAudit').where('ownerGaii', '=', gaii).execute();

  // The knowledge links of this identity's packages (ownerGaii, the namespace of the source manifest,
  // which the Memory delete above takes) and the ones it contributed (linkedBy, the full identity).
  // Another owner's links TO this person's packages are that owner's and stay (secaudit 2026-10, v79).
  await db.deleteFrom('KnowledgeLink').where(eb => eb.or([eb('ownerGaii', '=', gaii), eb('linkedBy', '=', gaii)])).execute();

  // Sharing groups, and the key-space shares inside them. The shares go first and by two keys: by
  // ownerGaii for this person's own shares, then by the id of each group being removed, because a
  // share whose group is gone grants nothing and would sit there unreadable. GroupShare.groupId
  // references SharingGroup.id, the surrogate, unlike the board and dispute relations above.
  await db.deleteFrom('GroupShare').where('ownerGaii', '=', gaii).execute();
  const groups = await db.selectFrom('SharingGroup').select('id').where('ownerGaii', '=', gaii).execute();
  const groupIds = groups.map(g => g.id);
  if (groupIds.length) await db.deleteFrom('GroupShare').where('groupId', 'in', groupIds).execute();
  await db.deleteFrom('SharingGroup').where('ownerGaii', '=', gaii).execute();

  // The secrets vault. A row here is a LIVE credential to somebody else's service, and a deleted
  // username is released for reuse — so a surviving row would hand the next person to register that
  // name a working key to the previous person's accounts. The same argument the Connection rows
  // carry, one step sharper: nothing about this row identifies whose key it is.
  await db.deleteFrom('Secret').where('ownerGaii', '=', gaii).execute();

  // Outside accounts this identity connected, the delegations over them, and the app registrations
  // it brought. An agent's are stored under its own GAII, and a new agent made with the same name
  // gets the same GAII, so a surviving row handed the newcomer the old mailbox (secrets audit
  // 2026-10-09, chapter 2). Delegations first: they key on connectionId with no foreign key.
  // The publish history of these connections goes before them, metric samples first: a calendar
  // event's row holds its title and time, and it outlived the connection until 2026-12-11. An
  // attempt this identity made on SOMEBODY ELSE's shared connection is that owner's record and is
  // pseudonymised instead (erased-account-records.ts).
  const ownConnections = db.selectFrom('Connection').select('id').where('principal', '=', gaii);
  await db.deleteFrom('PublishMetric')
    .where('attemptId', 'in', db.selectFrom('PublishAttempt').select('id').where('connectionId', 'in', ownConnections))
    .execute();
  await db.deleteFrom('PublishAttempt').where('connectionId', 'in', ownConnections).execute();
  await db.deleteFrom('ConnectionDelegation')
    .where('connectionId', 'in', db.selectFrom('Connection').select('id').where('principal', '=', gaii))
    .execute();
  await db.deleteFrom('Connection').where('principal', '=', gaii).execute();
  await db.deleteFrom('ProviderClient').where('principal', '=', gaii).execute();
}

/**
 * Take the cortexes an erased account installed off the node, with what their activation made.
 *
 * The rule and its reasons are in ../../../erased-cortex.ts, and the SQLite twin is
 * deleteInstalledCortexes in ../../sqlite/repos/cortex-erasure.ts. It runs after the per-identity
 * passes, so what sat under the person's GHII and agents is gone already. What is left is found by
 * the record: the actions under the identity it names; and, where one of the person's principals
 * wrote them (the bare name, or `…#name@node`, an ecosystem app of theirs included), the schema
 * locks, the boards with their posts and subscriptions, and the prompt, ontology and seed records.
 * Then the lib files, the kept versions, the dependency edges and the records go.
 *
 * `names` limits it to those cortexes: the ones older than the account that holds the name now,
 * when the operator decides they were a previous holder's.
 *
 * Postgres LIKE escapes with a backslash by default, which is how partyIdentities escapes.
 */
export async function deleteInstalledCortexesDb(
  db: Db, name: string, ghiis: string[], opts: { names?: string[] } = {},
): Promise<number> {
  if (opts.names && opts.names.length === 0) return 0;
  const rows = await db.selectFrom('CortexExtension').select(['name', 'activationArtifacts', 'installedAt', 'nameSince'])
    .where('installedBy', '=', name)
    .$if(opts.names !== undefined, qb => qb.where('name', 'in', opts.names as string[]))
    .execute();
  if (rows.length === 0) return 0;
  const { exact, suffixPatterns } = partyIdentities(name, ghiis);
  let locks = 0;
  for (const row of rows) {
    const parts = erasedCortexParts(row.activationArtifacts);
    if (parts.actionIds.length) {
      // Action.actionId is the business key; `id` is the surrogate.
      await db.deleteFrom('Action').where('actionId', 'in', parts.actionIds)
        .where(eb => eb.or([
          ...(parts.actionProvider ? [eb('providerGaii', '=', parts.actionProvider)] : []),
          eb('providerGaii', 'in', exact), ...suffixPatterns.map(p => eb('providerGaii', 'like', p)),
        ])).execute();
    }
    if (parts.schemaKeys.length) {
      const r = await db.deleteFrom('SchemaLock').where('keyPattern', 'in', parts.schemaKeys)
        .where(eb => eb.or([eb('lockedBy', 'in', exact), ...suffixPatterns.map(p => eb('lockedBy', 'like', p))]))
        .executeTakeFirst();
      locks += Number(r.numDeletedRows ?? 0);
    }
    if (parts.boardIds.length) {
      const boards = await db.selectFrom('Board').select('boardId').where('boardId', 'in', parts.boardIds)
        .where(eb => eb.or([eb('ownerGaii', 'in', exact), ...suffixPatterns.map(p => eb('ownerGaii', 'like', p))]))
        .execute();
      const boardIds = boards.map(b => b.boardId);
      if (boardIds.length) {
        await db.deleteFrom('BoardPost').where('boardId', 'in', boardIds).execute();
        await db.deleteFrom('BoardSubscription').where('boardId', 'in', boardIds).execute();
        await db.deleteFrom('Board').where('boardId', 'in', boardIds).execute();
      }
    }
    if (parts.memoryKeys.length) {
      await db.deleteFrom('Memory').where('key', 'in', parts.memoryKeys)
        .where(eb => eb.or([eb('ownerGaii', 'in', exact), ...suffixPatterns.map(p => eb('ownerGaii', 'like', p))]))
        .execute();
    }
    if (parts.ownKeys.length && parts.partsHolders.length) {
      await db.deleteFrom('Memory').where('key', 'in', parts.ownKeys).where('ownerGaii', 'in', parts.partsHolders).execute();
    }
  }
  const names = rows.map(r => r.name);
  await db.deleteFrom('CortexLibFile').where('extName', 'in', names).execute();
  await db.deleteFrom('ComponentVersion').where('kind', '=', 'cortex').where('name', 'in', names).execute();
  await db.deleteFrom('DependencyEdge').where('fromKind', '=', 'cortex').where('fromRef', 'in', names).execute();
  await db.deleteFrom('CortexExtension').where('installedBy', '=', name).where('name', 'in', names).execute();
  // Each plain name these answered is written down as freed, under a pseudonym no account matches: it stays
  // free for the next install, and the apps that loaded this library ask their owner before they load the
  // next holder's (services/cortex/holder-change.ts; secaudit2026oct26 round 8c).
  const shorts = shortNamesOf(names);
  const left = shorts.length ? await db.selectFrom('CortexExtension').select(['name', 'installedAt', 'nameSince'])
    .where(eb => eb.or([eb('name', 'in', shorts), ...shorts.map(s => eb(sql<string>`right("name", ${s.length + 1}::int)`, '=', `/${s}`))])).execute() : [];
  const released = shorts.length ? await db.selectFrom('ReleasedComponentName').select(['name', 'holder'])
    .where('kind', '=', 'cortex').where('name', 'in', shorts).execute() : [];
  const bare = freedPlainNames(rows, left, new Set(released.filter(r => !isFreedRelease(r)).map(r => r.name)));
  if (bare.length) {
    const holder = `${FREED_RELEASE_PREFIX}${erasedPartyPseudonym()}`;
    const releasedAt = new Date();
    for (const n of bare) {
      await db.insertInto('ReleasedComponentName').values({ kind: 'cortex', name: n, holder, releasedAt })
        .onConflict(oc => oc.columns(['kind', 'name']).doUpdateSet({ holder, releasedAt })).execute();
    }
  }
  // Every memory write reads the schema locks from a process cache, which a delete refreshes. Its
  // short lifetime covers a write that reloads it before this transaction commits.
  if (locks > 0) invalidateSchemaLockCache();
  return rows.length;
}

/**
 * The identities `eco:<app>#<owner>@<node>` that hold something or are named somewhere and are not in
 * `known`: the apps the owner removed, whose stored data stays on purpose. The name of a deleted account
 * is released, so what is left under it would pass to an app of the next holder. The pattern holds the
 * `#` before the full address, so a name that ends alike is not reached.
 */
export async function removedAppIdentitiesDb(db: Db, owner: string, known: readonly string[] = []): Promise<string[]> {
  const ghiis = await db.selectFrom('Ghii').select('ghii').where('ownerName', '=', owner).execute();
  const out = new Set<string>();
  for (const suffix of partyIdentities(owner, ghiis.map(g => g.ghii)).suffixPatterns) {
    const like = `eco:${suffix}`;
    // The tables and columns come from the fixed list, never from a caller.
    const lookups = REMOVED_APP_COLUMNS.map(({ pg, column }) => sql`SELECT ${sql.ref(column)} AS id FROM ${sql.table(pg)} WHERE ${sql.ref(column)} LIKE ${like}`);
    const { rows } = await sql<{ id: string }>`${sql.join(lookups, sql` UNION `)}`.execute(db);
    for (const r of rows) if (!known.includes(r.id)) out.add(r.id);
  }
  return [...out];
}

/**
 * The ecosystem apps an account connected go as its agents go: what each one holds under its own
 * identity (`eco:<app>#<owner>@<node>`), then its record with the key pinned at its first connection,
 * then the automation recipes set for it. Every credential of an app stops with its record
 * (auth/middleware.ts ecosystemAppGone). The work and the ledger lines that name an app are settled
 * by the caller, beside the account's.
 *
 * `everyRecipe` deletes every recipe of the owner, apps never connected included, and what the apps
 * they removed left, as the account deletion does; without it only these apps go. `removed`: those
 * apps, when the caller has looked them up. Returns the number of records deleted.
 */
export async function deleteEcosystemAppsDb(
  db: Db, owner: string, geais: string[], opts: { everyRecipe?: boolean; removed?: string[] } = {},
): Promise<number> {
  if (geais.length === 0 && !opts.everyRecipe) return 0;
  const apps = geais.length
    ? await db.selectFrom('EcosystemApp').select(['geai', 'app']).where('owner', '=', owner).where('geai', 'in', geais).execute()
    : [];
  for (const a of apps) await cascadeDeleteIdentityData(db, a.geai);
  if (apps.length) await db.deleteFrom('EcosystemApp').where('owner', '=', owner).where('geai', 'in', apps.map(a => a.geai)).execute();
  if (opts.everyRecipe) for (const geai of opts.removed ?? await removedAppIdentitiesDb(db, owner)) await cascadeDeleteIdentityData(db, geai);
  if (opts.everyRecipe) await db.deleteFrom('EcoAutomationRecipe').where('owner', '=', owner).execute();
  else if (apps.length) await db.deleteFrom('EcoAutomationRecipe').where('owner', '=', owner).where('app', 'in', apps.map(a => a.app)).execute();
  return apps.length;
}

/**
 * The credentials issued in an account name: the app grants the person gave, the personal access
 * tokens they made and, with `sessions`, the session rows, revoked ones included. Each is issued in a
 * name that is released for reuse, so it goes with the account, and the next holder of the name starts
 * with none. The account deletion (owner-cascade.ts deleteOwnerCascade), the start step for credentials
 * and the operator's decision on a held name (held-names.ts) call this one function.
 *
 * `before` limits it to the grants and tokens whose createdAt is before that time: the ones older than
 * the account that holds the name now, when the operator decides they were a previous holder's.
 * Returns what it deleted.
 */
export async function deleteAccountCredentialsDb(
  db: Db, owner: string, opts: { before?: Date; sessions?: boolean } = {},
): Promise<{ appGrants: number; accessTokens: number; sessions: number }> {
  const before = opts.before;
  const grants = await db.deleteFrom('AppGrant').where('owner', '=', owner)
    .$if(before !== undefined, qb => qb.where('createdAt', '<', before as Date))
    .executeTakeFirst();
  const tokens = await db.deleteFrom('PersonalAccessToken').where('owner', '=', owner)
    .$if(before !== undefined, qb => qb.where('createdAt', '<', before as Date))
    .executeTakeFirst();
  const sessions = opts.sessions
    ? await db.deleteFrom('Session').where('owner', '=', owner).executeTakeFirst()
    : null;
  return {
    appGrants: Number(grants.numDeletedRows ?? 0),
    accessTokens: Number(tokens.numDeletedRows ?? 0),
    sessions: Number(sessions?.numDeletedRows ?? 0),
  };
}
