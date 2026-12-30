/**
 * @file src/storage/providers/postgres-kysely/methods/identity.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Identity domain for the Postgres+Kysely backend: owners, agents, GHIIs, and token
 *   revocation — translated from the Prisma implementations against the same Owner / Agent / Ghii /
 *   RevokedToken tables. These are the methods the server's anonymous-identity bootstrap and the
 *   register→token→request path exercise. Mappers are module-local (row → *Record).
 * @version-history
 *   2026-12-30 — A value goes to jsonb through jsonText (json-text.ts).
 *   2026-12-29 — updateAgent takes `onlyIf.publicKey`.
 *   2026-12-27 — Owner readOnlyAt, readOnlyBy and readOnlyReason (migration 0210) (consumer accounts phase 7).
 *   2026-12-27 — A list has an order of its own: a row written again moved in it.
 *   2026-12-27 — countAgents counts no agent of a closed account and none decided against (consumer accounts phase 5).
 *   2026-12-26 — deleteOwner takes the account's GHII, for an account without a profile (security review portion 59).
 *   2026-12-25 — An agent's empty permission list is read as empty, and createAgent stores no list when it
 *     is given none, both as on SQLite; updateGHII stores `semantic` (security review portion 58, C5).
 *   2026-12-25 — countOwners.
 *   2026-12-23 — startAgentStoppedBy (security review portion 49).
 *   2026-12-22 — deleteAgent takes `madeAt` (security review portion 31, rounds 10 and 11).
 *   2026-12-23 — createOwner writes disabledAt, disabledBy and managedBy; createAgent writes
 *     credentialsValidAfter, pqPublicKey and pqPinnedAt (security review portion 45, F-685a2a8653, C5).
 *   2026-12-22 — deleteAgent locks the boards it changes first (board-threads.ts) (security review portion 32).
 *   2026-12-23 — countOpenOwnersByManager: the open accounts per manager, one grouped query (security review portion 46).
 *   2026-12-16 — listAgentsNamed takes `limit` (1 to 500), LIMIT in the query (check:unbounded-lists).
 *   2026-12-16 — listAgentsNamed: the agents of given names in one filtered query (security review
 *     portion 23, F-7a0def8bfe).
 *   2026-12-15 — listOwnersManagedBy and listAgentsManagedBy: keyset pages of one SSO connection's
 *     managed accounts and agents, in byte order (COLLATE "C") of the name and the GAII.
 *   2026-12-13 — identities, helloFacts and capabilityMap on create, update and read, JSONB (migration 0161).
 *   2026-12-13 — deleteAgent clears the agent's Agent v2 tasks, turns and push targets
 *     (methods/agent-v2-erasure.ts).
 *   2026-12-05 — managedBy and managedGroups on create, update and read; the groups are a JSON list in TEXT (migration 0150).
 *   2026-12-13 — approvedByPat on create and read (migration 0163); updateAgent passes it through.
 *   2026-12-03 — listAgentsPage: a keyset page of agents in GAII byte order (COLLATE "C").
 *   2026-12-03 — pqPublicKey and pqPinnedAt on read (migration 0142); updateAgent passes them through.
 *   2026-11-19 — countAgents: the total and the recently seen agents in one aggregate query.
 *   2026-11-19 — taskStartAppWaits on create, update and read, TRUE or NULL (migration 0134).
 *   2026-11-02 — listOperatorNames: the active operator accounts' names, one filtered query with a limit.
 *   2026-10-26 — listDisabledOwnerNames: the disabled accounts' names, one filtered query with a limit.
 *   2026-10-25 — credentialsValidAfter on read (migration 0117); updateAgent passes it through
 *     (secaudit2026oct22, mcp-oauth:rekey-leaves-oauth-grant-live).
 *   2026-10-20 — clearGrantsToIdentity, and deleteAgent runs it: the grants another party made TO the
 *     agent end with it (secaudit 2026-10, agent-delete:gaii-keyed-grants-outlive-agent).
 *   2026-10-18 — setAgentScopesIf: one UPDATE conditional on the scope list that was read (check:atomic-writes, boot migrations).
 *   2026-10-23 — taskStartFloor on create, update and read as a JSON list in TEXT (migration 0115).
 *   2026-10-18 — clearance on create and read (migration 0107, plan doc-mvdipuyqraas L2). updateAgent passes it through.
 *   2026-10-16 — operatorAccountState({ claim: true }) takes a transaction-scoped advisory lock first, the
 *     single claim to the first operator (Jouni, 2026-10-16).
 *   2026-10-16 — operatorAccountState: two EXISTS queries (QA audit P7-10).
 *   2026-10-11 — stoppedAt and stoppedBy on create and read (migration 0101). updateAgent passes them through.
 *   2026-10-02 — taskStart on create and read (migration 0092). updateAgent passes it through.
 *   2026-09-26 — deleteAgent settles the agent's work first (settleDeletedAgentWorkDb in
 *     owner-cascade.ts): open work is cancelled and the held morsels go back, what stays keeps the
 *     agent's identity.
 *   2026-09-26 — revokeTokenIfAbsent: an insert that does nothing on conflict, true when it filed the
 *     row (the one-time assertion spend, secaudit 2026-09 N5).
 *   2026-09-09 — getAgentByName, getGHIIsByGhiis and getGHIIByGoogleSub deleted: no caller.
 *   2026-08-31 — Agent v2 identity on create and read: runMode, identityVersion, cardJws,
 *     cardIssuedAt, enrolledAt (migration 0058). updateAgent needs nothing — it passes unknown keys
 *     through generically.
 *   2026-08-23 — Owner lifecycle: disabledAt/disabledBy/managedBy on read and update (migration
 *     0047). Null is a meaningful update value here — reactivation clears the flag.
 *   2026-08-13 — registeredBy on create and on read (migration 0035).
 *   2026-08-13 — consoleUrl on create and on read (migration 0034); updateAgent needs nothing, it
 *     passes unknown keys through.
 *   2026-07-19 — model/modelDetectedBy: indicative primary-LLM attribution on agents (AppDev KB Phase 3)
 *   v1.2.0 — 2026-07-26 — Password lockout actually persists: updateGHII stops deleting
 *     passwordFailedAttempts/passwordLockedUntil as "not columns" (migration 0013 adds them) and
 *     toGHIIRecord projects them, so config.passwordLockoutAttempts can engage. An empty update is a
 *     no-op returning the current row instead of invalid SQL.
 *   v1.1.0 — 2026-07-16 — Add getGHIIsByGhiis batch (Phase 3): many GHII records by ghii in one query.
 *   v1.0.0 — 2026-07-15 — Phase 5: owner/agent/ghii/auth-revoke on Postgres+Kysely.
 */
import { jsonText } from '../json-text.js';
import { sql } from 'kysely';
import type { Selectable } from 'kysely';
import type { AgentRecord, GHIIRecord, GHIIPatch, GrantsToIdentityCleared, OwnerRecord } from '../../../interface.js';
import type { Agent, Ghii, Owner } from '../db-types.js';
import type { PostgresKyselyStorage } from '../index.js';
import { jsonb, dbError, scopeListIs } from '../helpers.js';
import { floorListOf } from '../../../scope-list.js';
import { withheldForSql } from '../../../withheld-state.js';
import { deleteOwnerCascade, cascadeDeleteIdentityData, settleDeletedAgentWorkDb } from './owner-cascade.js';
import { lockBoardsOfDb } from './board-threads.js';
import { clearGrantsToIdentityDb } from './grantee-erasure.js';
import { clearDeletedAgentV2Db } from './agent-v2-erasure.js';

const iso = (t: Date | string): string => (t instanceof Date ? t : new Date(t)).toISOString();
const isoOpt = (t: Date | string | null | undefined): string | undefined => (t == null ? undefined : iso(t));
const arr = (a: string[] | null | undefined): string[] | undefined => (a && a.length ? a : undefined);

function toOwnerRecord(r: Selectable<Owner>): OwnerRecord {
  return {
    name: r.name, displayName: r.displayName ?? undefined, publicKey: r.publicKey, roles: r.roles ?? [], createdAt: iso(r.createdAt),
    disabledAt: isoOpt(r.disabledAt) ?? null, disabledBy: r.disabledBy ?? null, managedBy: r.managedBy ?? null,
    readOnlyAt: isoOpt(r.readOnlyAt) ?? null, readOnlyBy: r.readOnlyBy ?? null, readOnlyReason: r.readOnlyReason ?? null,
  };
}

function toAgentRecord(r: Selectable<Agent>): AgentRecord {
  return {
    name: r.name, owner: r.owner, gaii: r.gaii, displayName: r.displayName ?? undefined, description: r.description ?? undefined,
    capabilities: r.capabilities ?? [], publicKey: r.publicKey, trustScore: r.trustScore, morselBalance: r.morselBalance,
    // Not through arr(): an empty list is an agent that holds nothing, and the readers show a missing one as `*`.
    defaultScopes: r.defaultScopes ?? undefined, allowedOrigins: arr(r.allowedOrigins), federate: r.federate ?? false,
    technicalCapabilities: (r.technicalCapabilities ?? undefined) as AgentRecord['technicalCapabilities'],
    domainCapabilities: (r.domainCapabilities ?? undefined) as AgentRecord['domainCapabilities'],
    languages: (r.languages ?? undefined) as AgentRecord['languages'],
    activityStats: (r.activityStats ?? undefined) as AgentRecord['activityStats'],
    modulesLoaded: (r.modulesLoaded ?? undefined) as AgentRecord['modulesLoaded'],
    agentLimitations: (r.agentLimitations ?? undefined) as AgentRecord['agentLimitations'],
    ...(r.identities ? { identities: r.identities as unknown as AgentRecord['identities'] } : {}),
    ...(r.helloFacts ? { helloFacts: r.helloFacts as unknown as AgentRecord['helloFacts'] } : {}),
    ...(r.capabilityMap ? { capabilityMap: r.capabilityMap as unknown as AgentRecord['capabilityMap'] } : {}),
    ...(r.semantic ? { semantic: r.semantic as AgentRecord['semantic'] } : {}),
    webhookUrl: r.webhookUrl ?? undefined, webhookSecret: r.webhookSecret ?? undefined, webhookEnabled: r.webhookEnabled ?? false,
    webhookLastSuccess: isoOpt(r.webhookLastSuccess), webhookLastFailure: isoOpt(r.webhookLastFailure), webhookFailCount: r.webhookFailCount ?? 0,
    platform: r.platform ?? undefined, platformVersion: r.platformVersion ?? undefined, platformDetectedBy: (r.platformDetectedBy ?? undefined) as AgentRecord['platformDetectedBy'],
    model: r.model ?? undefined, modelDetectedBy: (r.modelDetectedBy ?? undefined) as AgentRecord['modelDetectedBy'],
    tags: arr(r.tags), mode: (r.mode ?? 'interactive') as AgentRecord['mode'], maxConcurrentTasks: r.maxConcurrentTasks ?? 1,
    dailySpendLimit: r.dailySpendLimit ?? undefined,
    consoleUrl: r.consoleUrl ?? undefined, registeredBy: r.registeredBy ?? undefined,
    runMode: (r.runMode ?? undefined) as AgentRecord['runMode'],
    // JSONB comes back parsed on pg; a string means an older row or a driver that did not.
    runtimeSource: (typeof r.runtimeSource === 'string'
      ? JSON.parse(r.runtimeSource)
      : r.runtimeSource ?? null) as AgentRecord['runtimeSource'],
    identityVersion: (r.identityVersion ?? undefined) as AgentRecord['identityVersion'],
    cardJws: r.cardJws ?? null, cardIssuedAt: r.cardIssuedAt ?? null, enrolledAt: r.enrolledAt ?? null,
    mcpClient: r.mcpClient ?? null, mcpLastSeen: r.mcpLastSeen ?? null,
    ...(r.taskStart === 'automatic' || r.taskStart === 'confirm' ? { taskStart: r.taskStart } : {}),
    ...(r.stoppedAt ? { stoppedAt: r.stoppedAt, stoppedBy: r.stoppedBy ?? null } : {}),
    ...(r.clearance ? { clearance: r.clearance } : {}),
    ...(floorListOf(r.taskStartFloor) ? { taskStartFloor: floorListOf(r.taskStartFloor) } : {}),
    ...(r.credentialsValidAfter ? { credentialsValidAfter: r.credentialsValidAfter } : {}),
    ...(r.approvedByPat ? { approvedByPat: r.approvedByPat } : {}),
    ...(r.pqPublicKey ? { pqPublicKey: r.pqPublicKey, pqPinnedAt: r.pqPinnedAt ?? null } : {}),
    // floorListOf reads any JSON list of words kept in TEXT; unreadable reads as no groups, which gives no permissions.
    ...(r.managedBy ? { managedBy: r.managedBy, managedGroups: floorListOf(r.managedGroups) ?? [] } : {}),
    ...(r.taskStartAppWaits === true ? { taskStartAppWaits: true } : {}),
    scheduleConstraintDefaults: (r.scheduleConstraintDefaults ?? undefined) as AgentRecord['scheduleConstraintDefaults'],
    createdAt: iso(r.createdAt), lastSeen: iso(r.lastSeen),
  };
}

function toGHIIRecord(r: Selectable<Ghii>): GHIIRecord {
  return {
    username: r.username, nodeId: r.nodeId, ghii: r.ghii, displayName: r.displayName, bio: r.bio ?? undefined, avatar: r.avatar ?? undefined,
    locale: r.locale ?? undefined, region: r.region ?? undefined, timezone: r.timezone ?? undefined,
    passwordHash: r.passwordHash ?? undefined, verificationLevel: r.verificationLevel as GHIIRecord['verificationLevel'],
    ownerName: r.ownerName, createdAt: iso(r.createdAt), updatedAt: iso(r.updatedAt),
    totpSecret: r.totpSecret ?? undefined, totpEnabled: r.totpEnabled ?? false, totpBackupCodes: arr(r.totpBackupCodes),
    totpLastUsedAt: r.totpLastUsedAt ?? undefined, totpLastUsedCode: r.totpLastUsedCode ?? undefined,
    totpFailedAttempts: r.totpFailedAttempts ?? undefined, totpLockedUntil: r.totpLockedUntil ?? undefined,
    // Password lockout state. Absent from this projection until 2026-07-26, so even a fixed write
    // would have read back "no failed attempts" and the lockout still could not engage.
    passwordFailedAttempts: r.passwordFailedAttempts ?? undefined, passwordLockedUntil: r.passwordLockedUntil ?? undefined,
    emailHash: r.emailHash ?? undefined, emailVerifiedAt: r.emailVerifiedAt ?? undefined, verificationMethod: (r.verificationMethod ?? undefined) as GHIIRecord['verificationMethod'],
    magicLinkEnabled: r.magicLinkEnabled ?? undefined, notificationEmail: r.notificationEmail ?? undefined,
    lastLoginAt: r.lastLoginAt ?? undefined, loginCount: r.loginCount ?? undefined, verifiedAttributes: arr(r.verifiedAttributes),
    verificationIssuer: r.verificationIssuer ?? undefined, verificationCredentialHash: r.verificationCredentialHash ?? undefined,
    ftnVerified: r.ftnVerified ?? undefined, googleSub: r.googleSub ?? undefined,
    externalIdentities: (r.externalIdentities ?? undefined) as GHIIRecord['externalIdentities'],
    trustScore: r.trustScore ?? undefined, morselBalance: r.morselBalance ?? undefined, allowedOrigins: arr(r.allowedOrigins),
    // `semantic` existed on SQLite and not here until migration 0072: optional, so it was
    // dropped on write and undefined on read, on the production backend only. Item 5.8.
    ...(r.semantic ? { semantic: r.semantic as GHIIRecord['semantic'] } : {}),
  };
}

export const identityMethods = {
  // ── Owners ──
  async createOwner(this: PostgresKyselyStorage, owner: OwnerRecord): Promise<OwnerRecord> {
    const [row] = await this.db.insertInto('Owner').values({
      name: owner.name, displayName: owner.displayName ?? null, publicKey: owner.publicKey,
      roles: owner.roles ?? [], createdAt: new Date(owner.createdAt),
      disabledAt: owner.disabledAt ? new Date(owner.disabledAt) : null, disabledBy: owner.disabledBy ?? null, managedBy: owner.managedBy ?? null,
      readOnlyAt: owner.readOnlyAt ? new Date(owner.readOnlyAt) : null, readOnlyBy: owner.readOnlyBy ?? null, readOnlyReason: owner.readOnlyReason ?? null,
    }).returningAll().execute();
    return toOwnerRecord(row);
  },
  async getOwner(this: PostgresKyselyStorage, name: string): Promise<OwnerRecord | null> {
    const r = await this.db.selectFrom('Owner').selectAll().where('name', '=', name).executeTakeFirst();
    return r ? toOwnerRecord(r) : null;
  },
  async listOwners(this: PostgresKyselyStorage): Promise<OwnerRecord[]> {
    return (await this.db.selectFrom('Owner').selectAll().orderBy('createdAt').orderBy('id').execute()).map(toOwnerRecord);
  },
  async countOwners(this: PostgresKyselyStorage): Promise<number> {
    const r = await this.db.selectFrom('Owner').select(eb => eb.fn.countAll().as('n')).executeTakeFirst();
    return Number(r?.n ?? 0);
  },
  async listOwnersManagedBy(this: PostgresKyselyStorage, connectionId: string, page: { after?: string; limit: number }): Promise<OwnerRecord[]> {
    const limit = Math.min(Math.max(Math.floor(page.limit) || 1, 1), 500);
    // Byte order (COLLATE "C"), the order SQLite gives TEXT, so both twins draw the same page boundary.
    let q = this.db.selectFrom('Owner').selectAll().where('managedBy', '=', connectionId);
    if (page.after) q = q.where(sql<boolean>`"name" COLLATE "C" > ${page.after}`);
    return (await q.orderBy(sql`"name" COLLATE "C"`).limit(limit).execute()).map(toOwnerRecord);
  },
  async countOpenOwnersByManager(this: PostgresKyselyStorage, prefix: string): Promise<Array<{ managedBy: string; open: number }>> {
    const rows = await this.db.selectFrom('Owner').select(['managedBy', sql<string>`count(*)`.as('open')])
      .where('managedBy', 'is not', null).where(sql<boolean>`starts_with("managedBy", ${prefix})`).where('disabledAt', 'is', null)
      .groupBy('managedBy').orderBy(sql`"managedBy" COLLATE "C"`).execute();
    return rows.map(r => ({ managedBy: r.managedBy as string, open: Number(r.open) }));
  },
  async listDisabledOwnerNames(this: PostgresKyselyStorage, opts: { limit: number }): Promise<string[]> {
    const rows = await this.db.selectFrom('Owner').select('name').where('disabledAt', 'is not', null)
      .orderBy('disabledAt').limit(Math.max(0, Math.floor(opts.limit))).execute();
    return rows.map(r => r.name);
  },
  async listOperatorNames(this: PostgresKyselyStorage, opts: { limit: number; role?: 'operator' | 'moderator' }): Promise<string[]> {
    const rows = await this.db.selectFrom('Owner').select('name')
      .where(sql<boolean>`${opts.role ?? 'operator'} = any("roles")`).where('disabledAt', 'is', null)
      .orderBy('name').limit(Math.max(0, Math.floor(opts.limit))).execute();
    return rows.map(r => r.name);
  },
  async operatorAccountState(this: PostgresKyselyStorage, opts?: { claim?: boolean }): Promise<{ anyOwner: boolean; anyOperator: boolean }> {
    // The claim: held until the open transaction ends, so two writers of a first operator read one
    // after the other (owner.repository.ts). Outside a transaction it is released at once.
    if (opts?.claim) await sql`SELECT pg_advisory_xact_lock(hashtext('aimeat.operator-claim'))`.execute(this.db);
    const r = await this.db.selectNoFrom([
      sql<boolean>`exists(select 1 from "Owner" where "name" <> 'anonymous')`.as('anyOwner'),
      sql<boolean>`exists(select 1 from "Owner" where 'operator' = any("roles"))`.as('anyOperator'),
    ]).executeTakeFirst();
    return { anyOwner: !!r?.anyOwner, anyOperator: !!r?.anyOperator };
  },
  async updateOwner(this: PostgresKyselyStorage, name: string, updates: Partial<OwnerRecord>): Promise<OwnerRecord | null> {
    const data: Record<string, unknown> = {};
    if (updates.displayName !== undefined) data.displayName = updates.displayName;
    if (updates.publicKey !== undefined) data.publicKey = updates.publicKey;
    if (updates.roles !== undefined) data.roles = updates.roles;
    // Lifecycle fields: null is a meaningful write (reactivation clears the flag), so the
    // undefined-check pattern above carries it through rather than dropping it.
    if (updates.disabledAt !== undefined) data.disabledAt = updates.disabledAt === null ? null : new Date(updates.disabledAt);
    if (updates.disabledBy !== undefined) data.disabledBy = updates.disabledBy;
    if (updates.managedBy !== undefined) data.managedBy = updates.managedBy;
    if (updates.readOnlyAt !== undefined) data.readOnlyAt = updates.readOnlyAt === null ? null : new Date(updates.readOnlyAt);
    if (updates.readOnlyBy !== undefined) data.readOnlyBy = updates.readOnlyBy;
    if (updates.readOnlyReason !== undefined) data.readOnlyReason = updates.readOnlyReason;
    if (Object.keys(data).length === 0) return this.getOwner(name);
    const rows = await this.db.updateTable('Owner').set(data).where('name', '=', name).returningAll().execute();
    return rows[0] ? toOwnerRecord(rows[0]) : null;
  },
  /**
   * Erase an owner and everything owner-scoped underneath, in ONE transaction. Until 2026-08-11 this
   * cleared five tables where SQLite cleared forty-one and still returned true, so on the production
   * backend a deleted account left its work, disputes, wallet ledger, board posts, files, consents,
   * telemetry, OAuth tokens and push subscriptions behind. The table list now lives in
   * ./owner-cascade.ts next to the SQLite one it mirrors.
   */
  async deleteOwner(this: PostgresKyselyStorage, name: string, ghii?: string): Promise<boolean> {
    try {
      return await this.transaction(() => deleteOwnerCascade(this.db, name, ghii), { againOnDeadlock: true });
    } catch (err) { throw dbError('deleteOwner', err); }
  },

  // ── Agents ──
  async createAgent(this: PostgresKyselyStorage, a: AgentRecord): Promise<AgentRecord> {
    const [row] = await this.db.insertInto('Agent').values({
      name: a.name, owner: a.owner, gaii: a.gaii, displayName: a.displayName ?? null, description: a.description ?? null,
      capabilities: a.capabilities ?? [], publicKey: a.publicKey, trustScore: a.trustScore, morselBalance: a.morselBalance,
      allowedOrigins: a.allowedOrigins ?? [], defaultScopes: a.defaultScopes ?? null, federate: a.federate ?? false,
      technicalCapabilities: jsonb(a.technicalCapabilities ?? null), domainCapabilities: jsonb(a.domainCapabilities ?? null),
      activityStats: jsonb(a.activityStats ?? null), modulesLoaded: jsonb(a.modulesLoaded ?? null),
      agentLimitations: jsonb(a.agentLimitations ?? null), languages: jsonb(a.languages ?? null),
      identities: jsonb(a.identities ?? null), helloFacts: jsonb(a.helloFacts ?? null), capabilityMap: jsonb(a.capabilityMap ?? null),
      semantic: jsonb(a.semantic ?? null),
      mode: a.mode ?? 'interactive', maxConcurrentTasks: a.maxConcurrentTasks ?? 1, dailySpendLimit: a.dailySpendLimit ?? null,
      scheduleConstraintDefaults: jsonb(a.scheduleConstraintDefaults ?? null), webhookUrl: a.webhookUrl ?? null,
      webhookSecret: a.webhookSecret ?? null, webhookEnabled: a.webhookEnabled ?? false,
      webhookLastSuccess: a.webhookLastSuccess ? new Date(a.webhookLastSuccess) : null,
      webhookLastFailure: a.webhookLastFailure ? new Date(a.webhookLastFailure) : null, webhookFailCount: a.webhookFailCount ?? 0,
      platform: a.platform ?? null, platformVersion: a.platformVersion ?? null, platformDetectedBy: a.platformDetectedBy ?? null,
      model: a.model ?? null, modelDetectedBy: a.modelDetectedBy ?? null, consoleUrl: a.consoleUrl ?? null, registeredBy: a.registeredBy ?? null,
      runMode: a.runMode ?? null, runtimeSource: a.runtimeSource ? jsonText(a.runtimeSource) : null,
      identityVersion: a.identityVersion ?? null,
      cardJws: a.cardJws ?? null, cardIssuedAt: a.cardIssuedAt ?? null, enrolledAt: a.enrolledAt ?? null,
      mcpClient: a.mcpClient ?? null, mcpLastSeen: a.mcpLastSeen ?? null, taskStart: a.taskStart ?? null,
      stoppedAt: a.stoppedAt ?? null, stoppedBy: a.stoppedBy ?? null, clearance: a.clearance ?? null,
      taskStartFloor: a.taskStartFloor?.length ? jsonText(a.taskStartFloor) : null,
      taskStartAppWaits: a.taskStartAppWaits ? true : null,
      managedBy: a.managedBy ?? null, managedGroups: a.managedBy ? jsonText(a.managedGroups ?? []) : null,
      approvedByPat: a.approvedByPat ?? null, credentialsValidAfter: a.credentialsValidAfter ?? null,
      pqPublicKey: a.pqPublicKey ?? null, pqPinnedAt: a.pqPinnedAt ?? null,
      tags: a.tags ?? [], createdAt: new Date(a.createdAt), lastSeen: new Date(a.lastSeen),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any).returningAll().execute();
    return toAgentRecord(row);
  },
  async getAgent(this: PostgresKyselyStorage, gaii: string): Promise<AgentRecord | null> {
    const r = await this.db.selectFrom('Agent').selectAll().where('gaii', '=', gaii).executeTakeFirst();
    return r ? toAgentRecord(r) : null;
  },
  // ORDER BY is load-bearing, not tidiness: callers take agents[0] as "the" agent (the home card),
  // and an unordered Postgres scan returns heap order, which changes whenever a row is UPDATEd —
  // and a throttled lastSeen touch IS an update. The home therefore showed a different agent after
  // each heartbeat, with nobody having done anything. createdAt then gaii, matching sqlite.
  async getAgentsByOwner(this: PostgresKyselyStorage, owner: string): Promise<AgentRecord[]> {
    return (await this.db.selectFrom('Agent').selectAll().where('owner', '=', owner)
      .orderBy('createdAt', 'asc').orderBy('gaii', 'asc').execute()).map(toAgentRecord);
  },
  async getAgentsByOwners(this: PostgresKyselyStorage, owners: string[]): Promise<Record<string, AgentRecord[]>> {
    const out: Record<string, AgentRecord[]> = {};
    if (owners.length === 0) return out;
    for (const o of owners) out[o] = [];
    const rows = (await this.db.selectFrom('Agent').selectAll().where('owner', 'in', owners)
      .orderBy('createdAt', 'asc').orderBy('gaii', 'asc').execute()).map(toAgentRecord);
    for (const a of rows) (out[a.owner] ??= []).push(a);
    return out;
  },
  async listAgents(this: PostgresKyselyStorage): Promise<AgentRecord[]> {
    return (await this.db.selectFrom('Agent').selectAll().orderBy('createdAt').orderBy('id').execute()).map(toAgentRecord);
  },
  async listAgentsNamed(this: PostgresKyselyStorage, names: readonly string[], limit: number): Promise<AgentRecord[]> {
    if (names.length === 0) return [];
    const max = Math.min(Math.max(Math.floor(limit) || 1, 1), 500);
    return (await this.db.selectFrom('Agent').selectAll().where('name', 'in', [...names])
      .orderBy(sql`"gaii" COLLATE "C"`).limit(max).execute()).map(toAgentRecord);
  },
  async listAgentsPage(this: PostgresKyselyStorage, query: { after?: string; limit: number }): Promise<AgentRecord[]> {
    const limit = Math.min(Math.max(Math.floor(query.limit) || 1, 1), 500);
    // Byte order (COLLATE "C"), the order SQLite gives TEXT, so both twins draw the same page boundary.
    let q = this.db.selectFrom('Agent').selectAll();
    if (query.after) q = q.where(sql<boolean>`"gaii" COLLATE "C" > ${query.after}`);
    return (await q.orderBy(sql`"gaii" COLLATE "C"`).limit(limit).execute()).map(toAgentRecord);
  },
  async listAgentsManagedBy(this: PostgresKyselyStorage, connectionId: string, page: { after?: string; limit: number }): Promise<AgentRecord[]> {
    const limit = Math.min(Math.max(Math.floor(page.limit) || 1, 1), 500);
    let q = this.db.selectFrom('Agent').selectAll().where('managedBy', '=', connectionId);
    if (page.after) q = q.where(sql<boolean>`"gaii" COLLATE "C" > ${page.after}`);
    return (await q.orderBy(sql`"gaii" COLLATE "C"`).limit(limit).execute()).map(toAgentRecord);
  },
  async countAgents(this: PostgresKyselyStorage, seenAfterIso: string): Promise<{ total: number; seen: number }> {
    const { accounts, ids } = withheldForSql('agent');
    const r = await this.db.selectFrom('Agent').select([
      sql<string>`count(*)`.as('total'),
      sql<string>`count(*) filter (where ${sql.ref('lastSeen')} > ${new Date(seenAfterIso)})`.as('seen'),
    ]).where(sql<boolean>`"owner" <> ALL(${accounts}::text[]) AND "gaii" <> ALL(${ids}::text[])`).executeTakeFirst();
    return { total: Number(r?.total ?? 0), seen: Number(r?.seen ?? 0) };
  },
  async updateAgent(this: PostgresKyselyStorage, gaii: string, updates: Partial<AgentRecord>, onlyIf?: { publicKey: string }): Promise<AgentRecord | null> {
    // Json columns must be wrapped with jsonb(); Date columns need Date coercion. Everything else passes
    // through. Build the SET map from only the keys present so a partial update touches nothing extra.
    const jsonCols = new Set(['technicalCapabilities', 'domainCapabilities', 'activityStats', 'modulesLoaded', 'agentLimitations', 'languages', 'scheduleConstraintDefaults', 'runtimeSource', 'identities', 'helloFacts', 'capabilityMap']);
    const dateCols = new Set(['createdAt', 'lastSeen', 'webhookLastSuccess', 'webhookLastFailure']);
    const data: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(updates)) {
      if (v === undefined) continue;
      if (jsonCols.has(k)) data[k] = jsonb((v ?? null) as Parameters<typeof jsonb>[0]);
      // A TEXT column holding a JSON list: pg would write a JS array as its own array literal.
      else if (k === 'taskStartFloor') data[k] = Array.isArray(v) && v.length ? jsonText(v) : null;
      else if (k === 'managedGroups') data[k] = Array.isArray(v) ? jsonText(v) : null;
      // Stored as TRUE or NULL, as SQLite stores 1 or NULL: false and "nobody has said" read the same.
      else if (k === 'taskStartAppWaits') data[k] = v === true ? true : null;
      else if (dateCols.has(k)) data[k] = v == null ? null : new Date(v as string);
      else data[k] = v;
    }
    if (Object.keys(data).length === 0) return this.getAgent(gaii);
    try {
      let q = this.db.updateTable('Agent').set(data as never).where('gaii', '=', gaii);
      if (onlyIf) q = q.where('publicKey', '=', onlyIf.publicKey);
      const rows = await q.returningAll().execute();
      return rows[0] ? toAgentRecord(rows[0]) : null;
    } catch (err) { throw dbError('updateAgent', err); }
  },
  /** @see AgentRepository.startAgentStoppedBy */
  async startAgentStoppedBy(this: PostgresKyselyStorage, gaii: string, stoppedBy: string): Promise<boolean> {
    try {
      const r = await this.db.updateTable('Agent').set({ stoppedAt: null, stoppedBy: null } as never)
        .where('gaii', '=', gaii).where('stoppedBy', '=', stoppedBy).executeTakeFirst();
      return Number(r.numUpdatedRows ?? 0) > 0;
    } catch (err) { throw dbError('startAgentStoppedBy', err); }
  },
  async setAgentScopesIf(this: PostgresKyselyStorage, gaii: string, expected: readonly string[], next: string[]): Promise<boolean> {
    try {
      const r = await this.db.updateTable('Agent').set({ defaultScopes: next } as never)
        .where('gaii', '=', gaii).where(scopeListIs('defaultScopes', expected)).executeTakeFirst();
      return Number(r.numUpdatedRows ?? 0) > 0;
    } catch (err) { throw dbError('setAgentScopesIf', err); }
  },
  /** Same cascade as deleteOwner, for one agent — matching SQLite, which has always run the full
   *  cascade here. This cleared only Memory until 2026-08-11, so disconnecting an agent left its
   *  tasks, messages, telemetry, directives, OAuth tokens and webhook log behind. */
  async deleteAgent(this: PostgresKyselyStorage, gaii: string, madeAt?: string): Promise<boolean> {
    try {
      return await this.transaction(async () => {
        await lockBoardsOfDb(this.db, [gaii]);
        // The row is locked with the answer: a delete beside this one waits, and then finds no such agent.
        if (madeAt !== undefined && !await this.db.selectFrom('Agent').select('gaii').where('gaii', '=', gaii)
          .where('createdAt', '=', new Date(madeAt) as never).forUpdate().executeTakeFirst()) return false;
        // The agent's work first, by the rule an erasure follows: open work is cancelled and what was
        // held for it goes back, to the requester or to this agent's owner, and what stays keeps the
        // agent's identity, because its owner is still here.
        await settleDeletedAgentWorkDb(this.db, gaii);
        await cascadeDeleteIdentityData(this.db, gaii);
        // What OTHERS granted to this GAII, which no owner column can find (methods/grantee-erasure.ts).
        await clearGrantsToIdentityDb(this.db, gaii);
        // Its Agent v2 tasks, turns and push targets, which are fenced by account and not by identity,
        // so the cascade above never reached them (methods/agent-v2-erasure.ts).
        await clearDeletedAgentV2Db(this.db, gaii, new Date().toISOString());
        const r = await this.db.deleteFrom('Agent').where('gaii', '=', gaii).executeTakeFirst();
        return Number(r.numDeletedRows ?? 0) > 0;
      }, { againOnDeadlock: true });
    } catch (err) { throw dbError('deleteAgent', err); }
  },

  /** @see AgentRepository.clearGrantsToIdentity */
  async clearGrantsToIdentity(this: PostgresKyselyStorage, gaii: string): Promise<GrantsToIdentityCleared> {
    try {
      return await clearGrantsToIdentityDb(this.db, gaii);
    } catch (err) { throw dbError('clearGrantsToIdentity', err); }
  },

  // ── GHIIs ──
  async createGHII(this: PostgresKyselyStorage, r: GHIIRecord): Promise<GHIIRecord> {
    try {
      const [row] = await this.db.insertInto('Ghii').values({
        username: r.username, nodeId: r.nodeId, ghii: r.ghii, displayName: r.displayName, bio: r.bio ?? null, avatar: r.avatar ?? null,
        locale: r.locale ?? null, region: r.region ?? null, timezone: r.timezone ?? null,
        passwordHash: r.passwordHash ?? null, verificationLevel: r.verificationLevel, ownerName: r.ownerName,
        totpSecret: r.totpSecret ?? null, totpEnabled: r.totpEnabled ?? false, totpBackupCodes: r.totpBackupCodes ?? [],
        totpLastUsedAt: r.totpLastUsedAt ?? null, totpLastUsedCode: r.totpLastUsedCode ?? null, totpFailedAttempts: r.totpFailedAttempts ?? 0,
        totpLockedUntil: r.totpLockedUntil ?? null, emailHash: r.emailHash ?? null, emailVerifiedAt: r.emailVerifiedAt ?? null,
        notificationEmail: r.notificationEmail ?? null, verificationMethod: r.verificationMethod ?? null, magicLinkEnabled: r.magicLinkEnabled ?? false,
        lastLoginAt: r.lastLoginAt ?? null, loginCount: r.loginCount ?? 0, verifiedAttributes: r.verifiedAttributes ?? [],
        verificationIssuer: r.verificationIssuer ?? null, verificationCredentialHash: r.verificationCredentialHash ?? null,
        ftnVerified: r.ftnVerified ?? false, googleSub: r.googleSub ?? null, externalIdentities: jsonb(r.externalIdentities ?? null),
        trustScore: r.trustScore ?? null, morselBalance: r.morselBalance ?? null, allowedOrigins: r.allowedOrigins ?? [],
        semantic: jsonb(r.semantic ?? null),
        createdAt: new Date(r.createdAt), updatedAt: new Date(r.updatedAt),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any).returningAll().execute();
      return toGHIIRecord(row);
    } catch (e) {
      if ((e as { code?: string })?.code === '23505') throw new Error('GHII_TAKEN', { cause: e });   // unique violation
      throw e;
    }
  },
  async getGHII(this: PostgresKyselyStorage, ghii: string): Promise<GHIIRecord | null> {
    const r = await this.db.selectFrom('Ghii').selectAll().where('ghii', '=', ghii).executeTakeFirst();
    return r ? toGHIIRecord(r) : null;
  },
  async getGHIIByOwner(this: PostgresKyselyStorage, ownerName: string): Promise<GHIIRecord | null> {
    const r = await this.db.selectFrom('Ghii').selectAll().where('ownerName', '=', ownerName).executeTakeFirst();
    return r ? toGHIIRecord(r) : null;
  },
  async deleteGHII(this: PostgresKyselyStorage, ghii: string): Promise<boolean> {
    const r = await this.db.deleteFrom('Ghii').where('ghii', '=', ghii).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0) > 0;
  },
  async getGHIIByEmailHash(this: PostgresKyselyStorage, emailHash: string): Promise<GHIIRecord | null> {
    const r = await this.db.selectFrom('Ghii').selectAll().where('emailHash', '=', emailHash).executeTakeFirst();
    return r ? toGHIIRecord(r) : null;
  },
  async getGHIIsByEmailHash(this: PostgresKyselyStorage, emailHash: string): Promise<GHIIRecord[]> {
    const rows = await this.db.selectFrom('Ghii').selectAll().where('emailHash', '=', emailHash).execute();
    return rows.map(toGHIIRecord);
  },
  async getGHIIByExternalId(this: PostgresKyselyStorage, provider: string, sub: string): Promise<GHIIRecord | null> {
    // Google keeps its indexed mirror column; all providers also live in the externalIdentities JSON map.
    if (provider === 'google') {
      const byMirror = await this.db.selectFrom('Ghii').selectAll().where('googleSub', '=', sub).executeTakeFirst();
      if (byMirror) return toGHIIRecord(byMirror);
    }
    const r = await this.db.selectFrom('Ghii').selectAll().where(sql<boolean>`"externalIdentities"->>${provider} = ${sub}`).executeTakeFirst();
    return r ? toGHIIRecord(r) : null;
  },
  async listGHIIs(this: PostgresKyselyStorage, opts?: { q?: string; level?: number }): Promise<GHIIRecord[]> {
    let query = this.db.selectFrom('Ghii').selectAll();
    if (opts?.q) {
      const like = '%' + opts.q + '%';
      query = query.where(eb => eb.or([
        eb(sql`"username"`, 'ilike', like), eb(sql`"displayName"`, 'ilike', like), eb(sql`"bio"`, 'ilike', like),
      ]));
    }
    if (opts?.level !== undefined) query = query.where('verificationLevel', '>=', opts.level);
    return (await query.orderBy('createdAt').orderBy('id').execute()).map(toGHIIRecord);
  },
  async updateGHII(this: PostgresKyselyStorage, ghii: string, updates: GHIIPatch): Promise<GHIIRecord | null> {
    try {
      const data = { ...updates } as Record<string, unknown>;
      // `passwordFailedAttempts` / `passwordLockedUntil` USED to be deleted here as "not columns".
      // That is how the brute-force lockout came to be dead: on a wrong password the UPDATE had
      // nothing left to set, the resulting error was swallowed into null, and the route answered a
      // clean 401 while the counter stayed at zero forever. Migration 0013 adds both columns (their
      // totp equivalents were always there). See also the empty-update guard below.
      // A key present with an UNDEFINED value is not a column to set, and Kysely throws on one. The
      // sqlite provider originally never noticed, because it spread the patch over the whole row and rewrote
      // every column, so `{ x: undefined }` reaches the database as NULL and reads as "cleared".
      // Over here the same patch was a 500. PUT /v1/ghii/cors sent exactly that to clear the origin
      // list, so the account CORS setting could be cleared on one backend and crashed on the other.
      // Both providers now preserve undefined; a caller that wants to CLEAR passes null.
      for (const [k, v] of Object.entries(data)) if (v === undefined) delete data[k];
      if (data.createdAt) data.createdAt = new Date(data.createdAt as string);
      if (data.updatedAt) data.updatedAt = new Date(data.updatedAt as string);
      if ('externalIdentities' in data) data.externalIdentities = jsonb((data.externalIdentities ?? null) as Parameters<typeof jsonb>[0]);   // Json column
      if ('semantic' in data) data.semantic = jsonb((data.semantic ?? null) as Parameters<typeof jsonb>[0]);
      // An UPDATE with no columns is invalid SQL, and "update nothing" is not a failure. Answer it
      // the way a successful no-op update would: with the current row.
      if (Object.keys(data).length === 0) return this.getGHII(ghii);
      const rows = await this.db.updateTable('Ghii').set(data as never).where('ghii', '=', ghii).returningAll().execute();
      return rows[0] ? toGHIIRecord(rows[0]) : null;
    } catch (err) { throw dbError('updateGHII', err); }
  },

  // ── Token revocation (RevokedToken) ──
  async revokeToken(this: PostgresKyselyStorage, tokenHash: string, expiresAt: number): Promise<void> {
    await this.db.insertInto('RevokedToken').values({ tokenHash, expiresAt })
      .onConflict(oc => oc.column('tokenHash').doUpdateSet({ expiresAt })).execute();
  },
  /** One statement: the insert does nothing on the unique tokenHash, and RETURNING says whether it filed a row. */
  async revokeTokenIfAbsent(this: PostgresKyselyStorage, tokenHash: string, expiresAt: number): Promise<boolean> {
    const row = await this.db.insertInto('RevokedToken').values({ tokenHash, expiresAt })
      .onConflict(oc => oc.column('tokenHash').doNothing()).returning('id').executeTakeFirst();
    return !!row;
  },
  async isTokenRevoked(this: PostgresKyselyStorage, tokenHash: string): Promise<boolean> {
    const r = await this.db.selectFrom('RevokedToken').select('id').where('tokenHash', '=', tokenHash).executeTakeFirst();
    return !!r;
  },
  async cleanExpiredRevocations(this: PostgresKyselyStorage): Promise<number> {
    const now = Math.floor(Date.now() / 1000);
    const r = await this.db.deleteFrom('RevokedToken').where('expiresAt', '<', now).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0);
  },
};
