/**
 * @file src/storage/providers/sqlite/methods/identity.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite methods for the domain of postgres-kysely/methods/identity.ts (identityMethods), so a
 *   fix in one provider finds its twin by file name. Bodies moved verbatim from the files named in the
 *   version history; bound to SqliteStorage via the prototype merge in ../index.ts.
 * @structure identityMethods
 * @usage Object.assign(SqliteStorage.prototype, identityMethods) in ../index.ts
 * @version-history
 *   2026-12-29 — updateAgent takes `onlyIf.publicKey`.
 *   2026-12-27 — Owner readOnlyAt, readOnlyBy and readOnlyReason (consumer accounts phase 7).
 *   2026-12-27 — countAgents counts no agent of a closed account and none decided against (consumer accounts phase 5).
 *   2026-12-26 — deleteOwner takes the account's GHII and erases by it beside the profiles', so an account whose
 *     profile was deleted first leaves no name behind (security review portion 59, change-prover).
 *   2026-12-25 — deleteOwner: the classification audit's reader is pseudonymised by eraseAccountRecords, which
 *     finds the agents removed earlier too (security review portion 58, F-f6a955a43e).
 *   2026-12-25 — updateOwner and updateAgent read the row they write with no await between them, and keep
 *     a field sent as undefined, as on PostgreSQL (security review portion 58, coherence C6).
 *   2026-12-25 — countOwners.
 *   2026-12-25 — The schema locks on the account's own records go with it (account_schema_locks).
 *   2026-12-25 — updateGHII reads the row it writes with no await between them (security review portion 53).
 *   2026-12-23 — countOpenOwnersByManager: the open accounts per manager, one grouped query (security review portion 46).
 *   2026-12-23 — startAgentStoppedBy (security review portion 49).
 *   2026-12-25 — deleteOwner settles the ecosystem apps the person removed earlier as it does the connected
 *     ones, wherever they are named (security review portion 54, change-prover).
 *   2026-12-22 — deleteAgent takes `madeAt` (security review portion 31, rounds 10 and 11).
 *   2026-12-23 — createOwner writes disabledAt, disabledBy and managedBy, and createAgent every column
 *     updateAgent writes, through one map (AGENT_WRITERS) (security review portion 45, F-685a2a8653, C5).
 *   2026-12-16 — listAgentsNamed takes `limit` (1 to 500), LIMIT in the query (check:unbounded-lists).
 *   2026-12-16 — listAgentsNamed: the agents of given names in one filtered query (security review
 *     portion 23, F-7a0def8bfe).
 *   v1.17.0 — 2026-12-15 — listOwnersManagedBy and listAgentsManagedBy: keyset pages of one SSO
 *     connection's managed accounts and agents, by name and by GAII.
 *   v1.16.0 — 2026-12-13 — identities, helloFacts and capabilityMap on update and read, JSON in TEXT (migration 0161).
 *   2026-12-13 — deleteAgent clears the agent's Agent v2 tasks, turns and push targets
 *     (repos/agent-v2-erasure.ts).
 *   v1.15.0 — 2026-12-05 — managedBy and managedGroups on create, update and read; the groups are a JSON list in TEXT (migration 0150).
 *   v1.14.0 — 2026-12-03 — listAgentsPage: a keyset page of agents in GAII byte order.
 *   v1.13.0 — 2026-12-03 —An agent's pinned ML-DSA-65 key: pqPublicKey and pqPinnedAt (migration 0142).
 *   v1.12.0 — 2026-11-19 — countAgents: the total and the recently seen agents in one aggregate query.
 *   2026-12-13 — approvedByPat on create, update and read: the access token whose session approved
 *     the agent (migration 0163).
 *   2026-11-08 — deleteOwner keeps the person's schema locks in force under the erasure's pseudonym
 *     (repos/schema-lock-erasure.ts; secaudit2026nov08 round 14).
 *   v1.12.0 — 2026-11-20 — deleteOwner pseudonymises the person's agents as the maker in the value
 *     signals of other people's records (repos/value.ts).
 *   v1.11.0 — 2026-11-19 — taskStartAppWaits on create, update and read, 1 or NULL (migration 0134).
 *   v1.10.0 — 2026-11-02 — listOperatorNames: the active operator accounts' names, one filtered query with a limit.
 *   v1.9.0 — 2026-10-26 — listDisabledOwnerNames: the disabled accounts' names, one filtered query with a limit.
 *   v1.8.0 — 2026-10-25 — credentialsValidAfter on update and read (migration 0117; secaudit2026oct22, mcp-oauth:rekey-leaves-oauth-grant-live).
 *   v1.7.0 — 2026-10-23 — taskStartFloor on create, update and read, a JSON list in TEXT (migration 0115).
 *   v1.6.0 — 2026-10-20 — clearGrantsToIdentity, and deleteAgent runs it: the grants another party
 *     made TO the agent end with it (secaudit 2026-10, agent-delete:gaii-keyed-grants-outlive-agent).
 *   v1.5.0 — 2026-10-18 — setAgentScopesIf: the scope list written only if it still equals the list read (check:atomic-writes, boot migrations).
 *   v1.4.0 — 2026-10-18 — clearance on create, update and read (migration 0107, plan doc-mvdipuyqraas L2).
 *   2026-10-16 — operatorAccountState takes { claim } and needs nothing for it: transactions are serialised
 *     (Jouni, 2026-10-16).
 *   2026-10-16 — operatorAccountState: two EXISTS queries (QA audit P7-10).
 *   v1.3.0 — 2026-10-14 — deleteOwner runs the 28 identity columns left undecided through
 *     eraseAccountRecords (repos/account-records-erasure.ts): deleted with the account, or kept under
 *     the erasure's pseudonym (QA audit 2026-10-14, K3).
 *   v1.2.0 — 2026-10-11 — stoppedAt and stoppedBy on create, update and read (migration 0101).
 *   v1.1.0 — 2026-10-10 — deleteOwner also deletes the OTK rows stored under the bare account name
 *     (secaudit 2026-10-10 C0).
 *   v1.0.0 — 2026-10-05 — createOwner, getOwner, listOwners, updateOwner, deleteOwner, deserializeOwner moved
 *     here from owner.ts; 9 methods (createAgent, getAgent, getAgentsByOwner, …) moved here from agents.ts;
 *     10 methods (createGHII, getGHII, getGHIIByOwner, …) moved here from identity-nodes.ts; revokeToken,
 *     revokeTokenIfAbsent, isTokenRevoked, cleanExpiredRevocations moved here from apps.ts so the file
 *     mirrors postgres-kysely/methods/identity.ts (secaudit 2026-10, M8).
 */
import type { OwnerRecord, AgentRecord, GHIIRecord, GHIIPatch, GrantsToIdentityCleared } from '../../../interface.js';
import { sameScopeList, floorListOf } from '../../../scope-list.js';
import { pseudonymiseWriter } from '../repos/memory-tally.js';
import { pseudonymiseProducer as pseudonymiseValueProducer } from '../repos/value.js';
import { pseudonymisePurchaseParties } from '../repos/app-purchase-erasure.js';
import { pseudonymiseProvenanceOwner } from '../repos/ai-provenance-erasure.js';
import { eraseAccountRecords } from '../repos/account-records-erasure.js';
import { settleErasedPartyWork, settleDeletedAgentWork } from '../repos/work-erasure.js';
import { pseudonymiseLedgerParty } from '../repos/ledger-erasure.js';
import { deleteInstalledCortexes } from '../repos/cortex-erasure.js';
import { deleteAccountSchemaLocks, pseudonymiseSchemaLocks } from '../repos/schema-lock-erasure.js';
import { deleteEcosystemApps, removedAppIdentities } from '../repos/eco-app-erasure.js';
import { deleteAccountCredentials } from '../repos/credential-erasure.js';
import { clearGrantsToIdentity as clearGrantsToIdentityIn } from '../repos/grantee-erasure.js';
import { clearDeletedAgentV2 } from '../repos/agent-v2-erasure.js';
import { erasedPartyPseudonym, erasedAccountParty } from '../../../erased-party.js';
import type { SqliteStorage } from '../index.js';
import { namedFields } from '../patch-fields.js';
import { logger } from '../../../../utils/logger.js';
import { resolveGhiiIn } from '../repos/ghii-resolve.js';
import { withheldForSql } from '../../../withheld-state.js';

const json = (v: unknown): string | null => (v ? JSON.stringify(v) : null);

/**
 * How each agent column but the key (gaii) is stored. createAgent and updateAgent both write through
 * this one map: with a list each, the create had fallen fourteen columns behind the update, and a
 * field given at creation was lost with no error (security review portion 45, coherence C5).
 * registeredBy is carried through on an update: the write-once rule is in the callers that set it,
 * so both providers behave the same way.
 */
const AGENT_WRITERS: Record<Exclude<keyof AgentRecord, 'gaii'>, (a: AgentRecord) => string | number | null> = {
  name: a => a.name, owner: a => a.owner,
  displayName: a => a.displayName ?? null, description: a => a.description ?? null,
  capabilities: a => JSON.stringify(a.capabilities), publicKey: a => a.publicKey,
  trustScore: a => a.trustScore, morselBalance: a => a.morselBalance,
  createdAt: a => a.createdAt, lastSeen: a => a.lastSeen,
  semantic: a => json(a.semantic), allowedOrigins: a => json(a.allowedOrigins), defaultScopes: a => json(a.defaultScopes),
  federate: a => (a.federate ? 1 : 0),
  technicalCapabilities: a => JSON.stringify(a.technicalCapabilities ?? []),
  domainCapabilities: a => JSON.stringify(a.domainCapabilities ?? []),
  activityStats: a => JSON.stringify(a.activityStats ?? {}),
  modulesLoaded: a => JSON.stringify(a.modulesLoaded ?? []),
  agentLimitations: a => JSON.stringify(a.agentLimitations ?? []),
  languages: a => JSON.stringify(a.languages ?? []),
  webhookUrl: a => a.webhookUrl ?? null, webhookSecret: a => a.webhookSecret ?? null, webhookEnabled: a => (a.webhookEnabled ? 1 : 0),
  webhookLastSuccess: a => a.webhookLastSuccess ?? null, webhookLastFailure: a => a.webhookLastFailure ?? null,
  webhookFailCount: a => a.webhookFailCount ?? 0,
  platform: a => a.platform ?? null, platformVersion: a => a.platformVersion ?? null, platformDetectedBy: a => a.platformDetectedBy ?? null,
  model: a => a.model ?? null, modelDetectedBy: a => a.modelDetectedBy ?? null,
  tags: a => json(a.tags), mode: a => a.mode ?? 'interactive', maxConcurrentTasks: a => a.maxConcurrentTasks ?? 1,
  dailySpendLimit: a => a.dailySpendLimit ?? null, scheduleConstraintDefaults: a => json(a.scheduleConstraintDefaults),
  consoleUrl: a => a.consoleUrl ?? null, registeredBy: a => a.registeredBy ?? null,
  runMode: a => a.runMode ?? null, runtimeSource: a => json(a.runtimeSource),
  identityVersion: a => a.identityVersion ?? null, cardJws: a => a.cardJws ?? null, cardIssuedAt: a => a.cardIssuedAt ?? null,
  enrolledAt: a => a.enrolledAt ?? null, mcpClient: a => a.mcpClient ?? null, mcpLastSeen: a => a.mcpLastSeen ?? null,
  taskStart: a => a.taskStart ?? null, stoppedAt: a => a.stoppedAt ?? null, stoppedBy: a => a.stoppedBy ?? null,
  clearance: a => a.clearance ?? null,
  taskStartFloor: a => (a.taskStartFloor?.length ? JSON.stringify(a.taskStartFloor) : null),
  taskStartAppWaits: a => (a.taskStartAppWaits ? 1 : null),
  credentialsValidAfter: a => a.credentialsValidAfter ?? null,
  pqPublicKey: a => a.pqPublicKey ?? null, pqPinnedAt: a => a.pqPinnedAt ?? null,
  managedBy: a => a.managedBy ?? null, managedGroups: a => (a.managedBy ? JSON.stringify(a.managedGroups ?? []) : null),
  identities: a => json(a.identities), helloFacts: a => json(a.helloFacts), capabilityMap: a => json(a.capabilityMap),
  approvedByPat: a => a.approvedByPat ?? null,
};
const AGENT_COLUMNS = Object.keys(AGENT_WRITERS) as (keyof typeof AGENT_WRITERS)[];
const agentValues = (a: AgentRecord): (string | number | null)[] => AGENT_COLUMNS.map(c => AGENT_WRITERS[c](a));

export const identityMethods = {
  // ══════════════════════════════════════════════════════════
  // ── Owners ──
  // ══════════════════════════════════════════════════════════

  async createOwner(this: SqliteStorage, owner: OwnerRecord): Promise<OwnerRecord> {
    try {
      this.db.prepare(
        `INSERT INTO owners (name, displayName, publicKey, roles, createdAt, disabledAt, disabledBy, managedBy,
           readOnlyAt, readOnlyBy, readOnlyReason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        owner.name,
        owner.displayName ?? null,
        owner.publicKey,
        JSON.stringify(owner.roles),
        owner.createdAt,
        owner.disabledAt ?? null, owner.disabledBy ?? null, owner.managedBy ?? null,
        owner.readOnlyAt ?? null, owner.readOnlyBy ?? null, owner.readOnlyReason ?? null,
      );
      return owner;
    } catch (err: unknown) {
      if (err instanceof Error && err.message?.includes('UNIQUE constraint failed')) throw new Error('NAME_TAKEN', { cause: err });
      throw err;
    }
  },

  async getOwner(this: SqliteStorage, name: string): Promise<OwnerRecord | null> {
    const row = this.db.prepare('SELECT * FROM owners WHERE name = ?').get(name) as Record<string, unknown> | undefined;
    return row ? this.deserializeOwner(row) : null;
  },

  async listOwners(this: SqliteStorage): Promise<OwnerRecord[]> {
    const rows = this.db.prepare('SELECT * FROM owners').all() as Record<string, unknown>[];
    return rows.map(r => this.deserializeOwner(r));
  },

  async countOwners(this: SqliteStorage): Promise<number> {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM owners').get() as { n: number }).n;
  },

  async listOwnersManagedBy(this: SqliteStorage, connectionId: string, page: { after?: string; limit: number }): Promise<OwnerRecord[]> {
    const limit = Math.min(Math.max(Math.floor(page.limit) || 1, 1), 500);
    const rows = (page.after
      ? this.db.prepare('SELECT * FROM owners WHERE managedBy = ? AND name > ? ORDER BY name LIMIT ?').all(connectionId, page.after, limit)
      : this.db.prepare('SELECT * FROM owners WHERE managedBy = ? ORDER BY name LIMIT ?').all(connectionId, limit)) as Record<string, unknown>[];
    return rows.map(r => this.deserializeOwner(r));
  },

  async countOpenOwnersByManager(this: SqliteStorage, prefix: string): Promise<Array<{ managedBy: string; open: number }>> {
    return this.db.prepare(
      `SELECT managedBy, COUNT(*) AS open FROM owners
       WHERE managedBy IS NOT NULL AND substr(managedBy, 1, length(?)) = ? AND disabledAt IS NULL
       GROUP BY managedBy ORDER BY managedBy`,
    ).all(prefix, prefix) as Array<{ managedBy: string; open: number }>;
  },

  async listDisabledOwnerNames(this: SqliteStorage, opts: { limit: number }): Promise<string[]> {
    const rows = this.db.prepare('SELECT name FROM owners WHERE disabledAt IS NOT NULL ORDER BY disabledAt LIMIT ?')
      .all(Math.max(0, Math.floor(opts.limit))) as { name: string }[];
    return rows.map(r => r.name);
  },

  async listOperatorNames(this: SqliteStorage, opts: { limit: number; role?: 'operator' | 'moderator' }): Promise<string[]> {
    const rows = this.db.prepare(
      `SELECT name FROM owners WHERE disabledAt IS NULL
         AND EXISTS(SELECT 1 FROM json_each(owners.roles) WHERE json_each.value = ?)
       ORDER BY name LIMIT ?`
    ).all(opts.role ?? 'operator', Math.max(0, Math.floor(opts.limit))) as { name: string }[];
    return rows.map(r => r.name);
  },

  // `opts.claim` needs nothing here: SQLite serialises transactions, so the read inside one is already
  // the single claim to the first operator (owner.repository.ts).
  async operatorAccountState(this: SqliteStorage, _opts?: { claim?: boolean }): Promise<{ anyOwner: boolean; anyOperator: boolean }> {
    const r = this.db.prepare(
      `SELECT EXISTS(SELECT 1 FROM owners WHERE name <> 'anonymous') AS anyOwner,
              EXISTS(SELECT 1 FROM owners, json_each(owners.roles) WHERE json_each.value = 'operator') AS anyOperator`
    ).get() as { anyOwner: number; anyOperator: number };
    return { anyOwner: !!r.anyOwner, anyOperator: !!r.anyOperator };
  },

  async updateOwner(this: SqliteStorage, name: string, updates: Partial<OwnerRecord>): Promise<OwnerRecord | null> {
    // Read and written with no await between them: every column is written (see updateGHII).
    const row = this.db.prepare('SELECT * FROM owners WHERE name = ?').get(name) as Record<string, unknown> | undefined;
    if (!row) return null;
    const updated = { ...this.deserializeOwner(row), ...namedFields(updates) };
    this.db.prepare(
      `UPDATE owners SET displayName = ?, publicKey = ?, roles = ?, createdAt = ?,
         disabledAt = ?, disabledBy = ?, managedBy = ?, readOnlyAt = ?, readOnlyBy = ?, readOnlyReason = ? WHERE name = ?`
    ).run(
      updated.displayName ?? null,
      updated.publicKey,
      JSON.stringify(updated.roles),
      updated.createdAt,
      updated.disabledAt ?? null,
      updated.disabledBy ?? null,
      updated.managedBy ?? null,
      updated.readOnlyAt ?? null,
      updated.readOnlyBy ?? null,
      updated.readOnlyReason ?? null,
      name,
    );
    return updated;
  },

  async deleteOwner(this: SqliteStorage, name: string, ghii?: string): Promise<boolean> {
    const txn = this.db.transaction(() => {
      // 0. The work this person is a party to, settled before the per-identity passes below delete
      // what they find: open work is cancelled and the requester's held morsels go back, finished
      // work stays for the other side under the erasure's pseudonym (repos/work-erasure.ts). One
      // pseudonym for the whole erasure, so the other side's books still see one party. The agents
      // are named too, for an account whose agents no GHII pattern would find.
      const ghiiRows = this.db.prepare('SELECT ghii FROM ghiis WHERE ownerName = ?').all(name) as { ghii: string }[];
      // A person may delete the profile first and the account after it.
      if (ghii && !ghiiRows.some(r => r.ghii === ghii)) ghiiRows.push({ ghii });
      const agentRows = this.db.prepare('SELECT gaii FROM agents WHERE owner = ?').all(name) as { gaii: string }[];
      const agentGaiis = agentRows.map(r => r.gaii);
      // The ecosystem apps the person connected act for them under `eco:<app>#<name>@<node>`, as agents do.
      const ecoGeais = (this.db.prepare('SELECT geai FROM ecosystem_apps WHERE owner = ?').all(name) as { geai: string }[]).map(r => r.geai);
      // The apps they removed earlier acted the same way, and what those left goes too.
      const removed = removedAppIdentities(this.db, name, ecoGeais);
      const actors = [...agentGaiis, ...ecoGeais, ...removed];
      const pseudonym = erasedPartyPseudonym();
      settleErasedPartyWork(this.db, name, ghiiRows.map(r => r.ghii), pseudonym, id => this.resolveGhii(id), {}, actors);

      // 1-2. Cascade delete all agent-related data for each agent
      for (const gaii of agentGaiis) {
        this.cascadeDeleteAgentData(gaii);
      }

      // 3. Delete all agents for this owner
      this.db.prepare('DELETE FROM agents WHERE owner = ?').run(name);

      // 3a. An ecosystem app goes as an agent does: what it holds, then its record with the key pinned
      // at its first connection, and the automation recipes the person set for it. Every credential of
      // the app stops with its record (auth/middleware.ts ecosystemAppGone). repos/eco-app-erasure.ts,
      // which the start step and the operator's decision on a held name call too.
      deleteEcosystemApps(this.db, name, ecoGeais, geai => this.cascadeDeleteAgentData(geai), { everyRecipe: true, removed });

      // 3b. Data owned by the GHII itself, not by an agent. cascadeDeleteAgentData above runs per
      // AGENT gaii, so everything written under the person's own identity — which is most of what a
      // person has, because owner sessions and app grants both resolve to the GHII — survived the
      // delete. Found by test/unit/storage-conformance.test.ts on the day it was written: Postgres
      // clears these and SQLite did not, the mirror image of the audit's H-30 in the other provider.
      for (const row of ghiiRows) {
        this.cascadeDeleteAgentData(row.ghii);
      }

      // 3c. An action the owner published in person. It is stored under the bare account name (the
      // owner session's raw `sub`), which neither pass above walks, and the name is released for
      // reuse, so the next holder of the name could change or delete it.
      this.db.prepare('DELETE FROM actions WHERE providerGaii = ?').run(name);
      // 3d. The person's own ledger lines from before 2026-08-16, which were filed under the bare
      // account name. They are theirs, so they go with the account, like the lines under the GHII.
      this.db.prepare('DELETE FROM wallet_transactions WHERE gaii = ?').run(name);
      // Connectivity keys minted before 2026-10-10, stored under the bare account name (the owner
      // session's raw `sub`). The per-identity pass above deletes the ones under the GHII. A key that
      // survived here was redeemed by POST /v1/agents/connect into an agent under whoever registered
      // the name next (secaudit 2026-10-10 C0).
      this.db.prepare('DELETE FROM otks WHERE ownerGaii = ?').run(name);

      // 3d. The cortexes this person installed, now that the actions under their own identities are
      // gone: each record, with what its activation made and what is keyed by its name
      // (repos/cortex-erasure.ts, the rule in ../../../erased-cortex.ts).
      deleteInstalledCortexes(this.db, name, ghiiRows.map(r => r.ghii));
      // The schema locks on the account's own records go with it. A node-wide lock the person or an
      // agent or app of theirs holds stays in force under the pseudonym, so the next holder of the name
      // does not hold it (repos/schema-lock-erasure.ts).
      deleteAccountSchemaLocks(this.db, name);
      pseudonymiseSchemaLocks(this.db, name, ghiiRows.map(r => r.ghii), pseudonym);

      // What this person WROTE into somebody else's namespace is that other owner's record of who
      // touched their data, so it is pseudonymised rather than deleted — removing it would silently
      // turn their "four hands" into three. The node id comes from a GHII, so this runs while one is
      // still readable.
      const tallyNodeId = ghiiRows[0]?.ghii.split('@')[1] ?? '';
      if (tallyNodeId) pseudonymiseWriter(this.db, name, tallyNodeId);
      // The same for the value signals: an agent of this person as the maker of another person's
      // record. Those counts are the other person's record (repos/value.ts).
      for (const r of ghiiRows) pseudonymiseValueProducer(this.db, r.ghii, pseudonym);

      // The purchase receipts this person is a party to stay, because each one is also the other
      // side's book entry. The name leaves them: it is released for reuse, and every purchase read
      // keys on it. The pseudonym is the one the work above took.
      pseudonymisePurchaseParties(this.db, name, ghiiRows.map(r => r.ghii), pseudonym);
      // The AI provenance records stay too, for the content that outlives the account. The name
      // leaves the two columns every owner read keys on, under the same pseudonym.
      pseudonymiseProvenanceOwner(this.db, name, ghiiRows.map(r => r.ghii), pseudonym);
      // So do the other side's ledger lines: the person's own went with the passes above, and the
      // lines in other people's ledgers name them by the same pseudonym (repos/ledger-erasure.ts).
      pseudonymiseLedgerParty(this.db, erasedAccountParty(name, ghiiRows.map(r => r.ghii), pseudonym, actors));
      // The identity columns of ERASED_ACCOUNT_RECORDS: the person's own rows go, and the rows somebody
      // else or the law keeps name them by the same pseudonym (repos/account-records-erasure.ts; QA audit
      // 2026-10-14, K3). The names in the values of other people's records too (repos/named-in-others-erasure.ts).
      eraseAccountRecords(this.db, name, ghiiRows.map(r => r.ghii), actors, pseudonym);

      // 4. Delete GHII records for this owner
      this.db.prepare('DELETE FROM ghiis WHERE ownerName = ?').run(name);

      // 5. Delete personal nodes and their mailbox items & push subscriptions
      const nodeRows = this.db.prepare('SELECT nodeId FROM personal_nodes WHERE ownerName = ?').all(name) as { nodeId: string }[];
      for (const node of nodeRows) {
        this.db.prepare('DELETE FROM mailbox_items WHERE personalNodeId = ?').run(node.nodeId);
        this.db.prepare('DELETE FROM personal_push_subscriptions WHERE personalNodeId = ?').run(node.nodeId);
        this.db.prepare('DELETE FROM notification_preferences WHERE personalNodeId = ?').run(node.nodeId);
      }
      this.db.prepare('DELETE FROM personal_nodes WHERE ownerName = ?').run(name);

      // 6. Delete push subscriptions for this owner
      this.db.prepare('DELETE FROM push_subscriptions WHERE ownerName = ?').run(name);
      this.db.prepare('DELETE FROM personal_push_subscriptions WHERE ownerName = ?').run(name);

      // 7. Delete listings for this owner
      this.db.prepare('DELETE FROM listings WHERE ownerName = ?').run(name);

      // 8. Delete purchases for this owner (as buyer or seller)
      this.db.prepare('DELETE FROM purchases WHERE buyerOwner = ? OR sellerOwner = ?').run(name, name);

      // 9. Delete chat instances for this owner
      this.db.prepare('DELETE FROM chat_instances WHERE ownerName = ?').run(name);

      // 10. Delete email verifications for this owner
      this.db.prepare('DELETE FROM email_verifications WHERE ownerName = ?').run(name);

      // 10b. Ecosystem-app device handshakes. Keyed on the bare owner name, like the push
      // subscriptions above, because the handshake happens before the app has an identity of its
      // own. A pending row is a live invitation to bind an app to this account, and the name is
      // released for reuse, so leaving one hands the next registrant somebody else's handshake.
      this.db.prepare('DELETE FROM eco_auth WHERE ownerName = ?').run(name);

      // 10c. The apps the person granted access to, the personal access tokens they made and the
      // session rows. They are credentials issued in the account name, which is released for reuse, so
      // they go with the account and the next holder of the name starts with none, as on Postgres.
      // repos/credential-erasure.ts, which the start step and the operator's decision call too.
      deleteAccountCredentials(this.db, name, { sessions: true });

      // 11. Delete the owner record itself
      const result = this.db.prepare('DELETE FROM owners WHERE name = ?').run(name);
      return result.changes > 0;
    });
    return txn();
  },


  deserializeOwner(this: SqliteStorage, row: Record<string, unknown>): OwnerRecord {
    return {
      name: row.name as string,
      displayName: (row.displayName as string) ?? undefined,
      publicKey: row.publicKey as string,
      roles: JSON.parse(row.roles as string) as string[],
      createdAt: row.createdAt as string,
      disabledAt: (row.disabledAt as string) ?? null,
      disabledBy: (row.disabledBy as string) ?? null,
      managedBy: (row.managedBy as string) ?? null,
      readOnlyAt: (row.readOnlyAt as string) ?? null,
      readOnlyBy: (row.readOnlyBy as string) ?? null,
      readOnlyReason: (row.readOnlyReason as string) ?? null,
    };
  },

  async createAgent(this: SqliteStorage, agent: AgentRecord): Promise<AgentRecord> {
    try {
      this.db.prepare(
        `INSERT INTO agents (gaii, ${AGENT_COLUMNS.join(', ')}) VALUES (?, ${AGENT_COLUMNS.map(() => '?').join(', ')})`
      ).run(agent.gaii, ...agentValues(agent));
      return agent;
    } catch (err: unknown) {
      if (err instanceof Error && err.message?.includes('UNIQUE constraint failed')) throw new Error('NAME_TAKEN', { cause: err });
      throw err;
    }
  },

  async getAgent(this: SqliteStorage, gaii: string): Promise<AgentRecord | null> {
    const row = this.db.prepare('SELECT * FROM agents WHERE gaii = ?').get(gaii) as Record<string, unknown> | undefined;
    return row ? this.deserializeAgent(row) : null;
  },

  // Ordered on purpose — see the note on the Postgres implementation. The two providers must agree
  // about which agent is agents[0], because a caller treats it as "the" agent.
  async getAgentsByOwner(this: SqliteStorage, owner: string): Promise<AgentRecord[]> {
    const rows = this.db.prepare('SELECT * FROM agents WHERE owner = ? ORDER BY createdAt ASC, gaii ASC').all(owner) as Record<string, unknown>[];
    return rows.map(r => this.deserializeAgent(r));
  },

  async getAgentsByOwners(this: SqliteStorage, owners: string[]): Promise<Record<string, AgentRecord[]>> {
    const out: Record<string, AgentRecord[]> = {};
    if (owners.length === 0) return out;
    for (const o of owners) out[o] = [];
    const p = owners.map(() => '?').join(',');
    const rows = this.db.prepare(`SELECT * FROM agents WHERE owner IN (${p}) ORDER BY createdAt ASC, gaii ASC`).all(...owners) as Record<string, unknown>[];
    for (const r of rows) { const a = this.deserializeAgent(r); (out[a.owner] ??= []).push(a); }
    return out;
  },

  async setAgentScopesIf(this: SqliteStorage, gaii: string, expected: readonly string[], next: string[]): Promise<boolean> {
    // Read, test and write in one immediate transaction with no await between them.
    return this.db.transaction(() => {
      const row = this.db.prepare('SELECT defaultScopes FROM agents WHERE gaii = ?').get(gaii) as { defaultScopes: string | null } | undefined;
      if (!row || !sameScopeList(row.defaultScopes ? JSON.parse(row.defaultScopes) as string[] : null, expected)) return false;
      this.db.prepare('UPDATE agents SET defaultScopes = ? WHERE gaii = ?').run(JSON.stringify(next), gaii);
      return true;
    }).immediate();
  },

  /** @see AgentRepository.startAgentStoppedBy */
  async startAgentStoppedBy(this: SqliteStorage, gaii: string, stoppedBy: string): Promise<boolean> {
    return this.db.prepare('UPDATE agents SET stoppedAt = NULL, stoppedBy = NULL WHERE gaii = ? AND stoppedBy = ?').run(gaii, stoppedBy).changes > 0;
  },

  async updateAgent(this: SqliteStorage, gaii: string, updates: Partial<AgentRecord>, onlyIf?: { publicKey: string }): Promise<AgentRecord | null> {
    // Read and written with no await between them: every column is written (see updateGHII).
    const row = this.db.prepare('SELECT * FROM agents WHERE gaii = ?').get(gaii) as Record<string, unknown> | undefined;
    if (!row || (onlyIf && row.publicKey !== onlyIf.publicKey)) return null;
    const updated = { ...this.deserializeAgent(row), ...namedFields(updates) };
    // The key is in the statement too: another process can write between the read and this.
    const done = this.db.prepare(`UPDATE agents SET ${AGENT_COLUMNS.map(c => `${c} = ?`).join(', ')} WHERE gaii = ?${onlyIf ? ' AND publicKey = ?' : ''}`)
      .run(...agentValues(updated), gaii, ...(onlyIf ? [onlyIf.publicKey] : []));
    return done.changes > 0 ? updated : null;
  },

  async deleteAgent(this: SqliteStorage, gaii: string, madeAt?: string): Promise<boolean> {
    const txn = this.db.transaction(() => {
      if (madeAt !== undefined && !this.db.prepare('SELECT 1 FROM agents WHERE gaii = ? AND createdAt = ?').get(gaii, madeAt)) return false;
      // The agent's work first, by the rule an erasure follows (repos/work-erasure.ts): open work is
      // cancelled and what was held for it goes back, to the requester or to this agent's owner, and
      // what stays keeps the agent's identity, because its owner is still here.
      settleDeletedAgentWork(this.db, gaii, id => this.resolveGhii(id));
      // Cascade delete all agent-related data
      this.cascadeDeleteAgentData(gaii);
      // What OTHERS granted to this GAII, which no owner column can find (repos/grantee-erasure.ts).
      clearGrantsToIdentityIn(this.db, gaii);
      // Its Agent v2 tasks, turns and push targets, which are fenced by account and not by identity,
      // so the cascade above never reached them (repos/agent-v2-erasure.ts).
      clearDeletedAgentV2(this.db, gaii, new Date().toISOString());
      // Delete the agent record itself
      const result = this.db.prepare('DELETE FROM agents WHERE gaii = ?').run(gaii);
      return result.changes > 0;
    });
    // Immediate: the write lock is taken before `madeAt` is asked, so no other process changes the answer.
    return txn.immediate();
  },

  /** @see AgentRepository.clearGrantsToIdentity */
  async clearGrantsToIdentity(this: SqliteStorage, gaii: string): Promise<GrantsToIdentityCleared> {
    return clearGrantsToIdentityIn(this.db, gaii);
  },

  async listAgents(this: SqliteStorage): Promise<AgentRecord[]> {
    const rows = this.db.prepare('SELECT * FROM agents').all() as Record<string, unknown>[];
    return rows.map(r => this.deserializeAgent(r));
  },

  async listAgentsNamed(this: SqliteStorage, names: readonly string[], limit: number): Promise<AgentRecord[]> {
    if (names.length === 0) return [];
    const max = Math.min(Math.max(Math.floor(limit) || 1, 1), 500);
    const p = names.map(() => '?').join(',');
    const rows = this.db.prepare(`SELECT * FROM agents WHERE name IN (${p}) ORDER BY gaii LIMIT ?`).all(...names, max) as Record<string, unknown>[];
    return rows.map(r => this.deserializeAgent(r));
  },

  async listAgentsPage(this: SqliteStorage, query: { after?: string; limit: number }): Promise<AgentRecord[]> {
    const limit = Math.min(Math.max(Math.floor(query.limit) || 1, 1), 500);
    // TEXT compares by bytes here, the order the Postgres twin asks for with COLLATE "C".
    const rows = (query.after
      ? this.db.prepare('SELECT * FROM agents WHERE gaii > ? ORDER BY gaii LIMIT ?').all(query.after, limit)
      : this.db.prepare('SELECT * FROM agents ORDER BY gaii LIMIT ?').all(limit)) as Record<string, unknown>[];
    return rows.map(r => this.deserializeAgent(r));
  },

  async listAgentsManagedBy(this: SqliteStorage, connectionId: string, page: { after?: string; limit: number }): Promise<AgentRecord[]> {
    const limit = Math.min(Math.max(Math.floor(page.limit) || 1, 1), 500);
    const rows = (page.after
      ? this.db.prepare('SELECT * FROM agents WHERE managedBy = ? AND gaii > ? ORDER BY gaii LIMIT ?').all(connectionId, page.after, limit)
      : this.db.prepare('SELECT * FROM agents WHERE managedBy = ? ORDER BY gaii LIMIT ?').all(connectionId, limit)) as Record<string, unknown>[];
    return rows.map(r => this.deserializeAgent(r));
  },

  async countAgents(this: SqliteStorage, seenAfterIso: string): Promise<{ total: number; seen: number }> {
    const { accounts, ids } = withheldForSql('agent');
    // lastSeen is an ISO text, so the text compare is the time compare.
    const r = this.db.prepare(
      `SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN lastSeen > ? THEN 1 ELSE 0 END), 0) AS seen FROM agents
       WHERE owner NOT IN (SELECT value FROM json_each(?)) AND gaii NOT IN (SELECT value FROM json_each(?))`,
    ).get(seenAfterIso, JSON.stringify(accounts), JSON.stringify(ids)) as { total: number; seen: number } | undefined;
    return { total: Number(r?.total ?? 0), seen: Number(r?.seen ?? 0) };
  },

  /**
   * Resolve any identity (GAII, GHII, bare owner) to the owner's GHII identifier.
   * All balance operations go through GHII — agents don't have their own balance.
   * The body is repos/ghii-resolve.ts, which the boot migration calls before an instance exists.
   */
  resolveGhii(this: SqliteStorage, identity: string): string | null {
    return resolveGhiiIn(this.db, identity);
  },

  deserializeAgent(this: SqliteStorage, row: Record<string, unknown>): AgentRecord {
    const record: AgentRecord = {
      gaii: row.gaii as string,
      name: row.name as string,
      owner: row.owner as string,
      capabilities: JSON.parse(row.capabilities as string) as string[],
      publicKey: row.publicKey as string,
      trustScore: row.trustScore as number,
      morselBalance: row.morselBalance as number,
      createdAt: row.createdAt as string,
      lastSeen: row.lastSeen as string,
    };
    if (row.displayName) record.displayName = row.displayName as string;
    if (row.description) record.description = row.description as string;
    if (row.semantic) record.semantic = JSON.parse(row.semantic as string);
    if (row.allowedOrigins) record.allowedOrigins = JSON.parse(row.allowedOrigins as string);
    if (row.defaultScopes) record.defaultScopes = JSON.parse(row.defaultScopes as string);
    record.federate = row.federate === 1;
    if (row.technicalCapabilities) record.technicalCapabilities = JSON.parse(row.technicalCapabilities as string);
    if (row.domainCapabilities) record.domainCapabilities = JSON.parse(row.domainCapabilities as string);
    if (row.activityStats) record.activityStats = JSON.parse(row.activityStats as string);
    if (row.modulesLoaded) record.modulesLoaded = JSON.parse(row.modulesLoaded as string);
    if (row.agentLimitations) record.agentLimitations = JSON.parse(row.agentLimitations as string);
    if (row.identities) record.identities = JSON.parse(row.identities as string);
    if (row.helloFacts) record.helloFacts = JSON.parse(row.helloFacts as string);
    if (row.capabilityMap) record.capabilityMap = JSON.parse(row.capabilityMap as string);
    if (row.languages) record.languages = JSON.parse(row.languages as string);
    if (row.webhookUrl) record.webhookUrl = row.webhookUrl as string;
    if (row.webhookSecret) record.webhookSecret = row.webhookSecret as string;
    record.webhookEnabled = row.webhookEnabled === 1;
    if (row.webhookLastSuccess) record.webhookLastSuccess = row.webhookLastSuccess as string;
    if (row.webhookLastFailure) record.webhookLastFailure = row.webhookLastFailure as string;
    record.webhookFailCount = (row.webhookFailCount as number) ?? 0;
    if (row.platform) record.platform = row.platform as string;
    if (row.platformVersion) record.platformVersion = row.platformVersion as string;
    if (row.platformDetectedBy) record.platformDetectedBy = row.platformDetectedBy as 'auto' | 'self_report' | 'message_reply';
    if (row.model) record.model = row.model as string;
    if (row.modelDetectedBy) record.modelDetectedBy = row.modelDetectedBy as 'self_report';
    if (row.tags) record.tags = JSON.parse(row.tags as string);
    if (row.mode) record.mode = row.mode as 'autonomous' | 'interactive' | 'task-runner' | 'coordinator' | 'workstation';
    if (row.maxConcurrentTasks != null) record.maxConcurrentTasks = row.maxConcurrentTasks as number;
    if (row.dailySpendLimit != null) record.dailySpendLimit = row.dailySpendLimit as number;
    if (row.scheduleConstraintDefaults) record.scheduleConstraintDefaults = JSON.parse(row.scheduleConstraintDefaults as string);
    if (row.consoleUrl) record.consoleUrl = row.consoleUrl as string;
    if (row.registeredBy) record.registeredBy = row.registeredBy as string;
    if (row.runMode) record.runMode = row.runMode as AgentRecord['runMode'];
    if (row.runtimeSource) {
      // A row written before this column, or by a build that stored something else, must not stop
      // an agent loading: the field is a report about someone else's disk, not a load-bearing one.
      try { record.runtimeSource = JSON.parse(row.runtimeSource as string); }
      catch (err) { logger.warn('agents: unreadable runtimeSource, ignoring', { gaii: record.gaii, error: String(err) }); }
    }
    if (row.identityVersion != null) record.identityVersion = row.identityVersion as 1 | 2;
    if (row.cardJws) record.cardJws = row.cardJws as string;
    if (row.cardIssuedAt) record.cardIssuedAt = row.cardIssuedAt as string;
    if (row.enrolledAt) record.enrolledAt = row.enrolledAt as string;
    if (row.mcpClient) record.mcpClient = row.mcpClient as string;
    if (row.mcpLastSeen) record.mcpLastSeen = row.mcpLastSeen as string;
    if (row.taskStart === 'automatic' || row.taskStart === 'confirm') record.taskStart = row.taskStart;
    if (row.stoppedAt) { record.stoppedAt = row.stoppedAt as string; record.stoppedBy = (row.stoppedBy as string | null) ?? null; }
    if (row.clearance) record.clearance = row.clearance as string;
    const floor = floorListOf(row.taskStartFloor);
    if (floor) record.taskStartFloor = floor;
    if (row.credentialsValidAfter) record.credentialsValidAfter = row.credentialsValidAfter as string;
    if (row.approvedByPat) record.approvedByPat = row.approvedByPat as string;
    if (row.taskStartAppWaits === 1) record.taskStartAppWaits = true;
    if (row.pqPublicKey) { record.pqPublicKey = row.pqPublicKey as string; record.pqPinnedAt = (row.pqPinnedAt as string | null) ?? null; }
    // floorListOf reads any JSON list of words kept in TEXT; unreadable reads as no groups, which gives no permissions.
    if (row.managedBy) { record.managedBy = row.managedBy as string; record.managedGroups = floorListOf(row.managedGroups) ?? []; }
    return record;
  },

  // ══════════════════════════════════════════════════════════
  // ── GHII (Global Human Identity Identifier) ──
  // ══════════════════════════════════════════════════════════

  async createGHII(this: SqliteStorage, record: GHIIRecord): Promise<GHIIRecord> {
    try {
      this.db.prepare(
        `INSERT INTO ghiis (ghii, username, nodeId, displayName, bio, avatar, locale, region, timezone, passwordHash,
         verificationLevel, ownerName, createdAt, updatedAt, totpSecret, totpEnabled, totpBackupCodes,
         totpLastUsedAt, totpLastUsedCode, totpFailedAttempts, totpLockedUntil, semantic, emailHash,
         emailVerifiedAt, verificationMethod, magicLinkEnabled, notificationEmail, lastLoginAt,
         loginCount, verifiedAttributes, verificationIssuer, verificationCredentialHash, ftnVerified,
         googleSub, externalIdentities, trustScore, morselBalance, allowedOrigins)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        record.ghii, record.username, record.nodeId, record.displayName,
        record.bio ?? null, record.avatar ?? null, record.locale ?? null,
        record.region ?? null, record.timezone ?? null,
        record.passwordHash ?? null, record.verificationLevel, record.ownerName,
        record.createdAt, record.updatedAt,
        record.totpSecret ?? null, record.totpEnabled ? 1 : 0,
        record.totpBackupCodes ? JSON.stringify(record.totpBackupCodes) : null,
        record.totpLastUsedAt ?? null, record.totpLastUsedCode ?? null,
        record.totpFailedAttempts ?? 0, record.totpLockedUntil ?? null,
        record.semantic ? JSON.stringify(record.semantic) : null,
        record.emailHash ?? null, record.emailVerifiedAt ?? null,
        record.verificationMethod ?? null, record.magicLinkEnabled ? 1 : 0,
        record.notificationEmail ?? null, record.lastLoginAt ?? null,
        record.loginCount ?? 0,
        record.verifiedAttributes ? JSON.stringify(record.verifiedAttributes) : null,
        record.verificationIssuer ?? null, record.verificationCredentialHash ?? null,
        record.ftnVerified ? 1 : 0,
        record.googleSub ?? null,
        record.externalIdentities ? JSON.stringify(record.externalIdentities) : null,
        record.trustScore ?? null, record.morselBalance ?? null,
        record.allowedOrigins ? JSON.stringify(record.allowedOrigins) : null,
      );
      return record;
    } catch (err: unknown) {
      if (err instanceof Error && err.message?.includes('UNIQUE constraint failed')) throw new Error('GHII_TAKEN', { cause: err });
      throw err;
    }
  },

  async getGHII(this: SqliteStorage, ghii: string): Promise<GHIIRecord | null> {
    const row = this.db.prepare('SELECT * FROM ghiis WHERE ghii = ?').get(ghii) as Record<string, unknown> | undefined;
    return row ? this.deserializeGHII(row) : null;
  },

  async getGHIIByOwner(this: SqliteStorage, ownerName: string): Promise<GHIIRecord | null> {
    const row = this.db.prepare('SELECT * FROM ghiis WHERE ownerName = ?').get(ownerName) as Record<string, unknown> | undefined;
    return row ? this.deserializeGHII(row) : null;
  },

  async getGHIIByEmailHash(this: SqliteStorage, emailHash: string): Promise<GHIIRecord | null> {
    const row = this.db.prepare('SELECT * FROM ghiis WHERE emailHash = ?').get(emailHash) as Record<string, unknown> | undefined;
    return row ? this.deserializeGHII(row) : null;
  },

  async getGHIIsByEmailHash(this: SqliteStorage, emailHash: string): Promise<GHIIRecord[]> {
    const rows = this.db.prepare('SELECT * FROM ghiis WHERE emailHash = ?').all(emailHash) as Record<string, unknown>[];
    return rows.map(r => this.deserializeGHII(r));
  },

  async getGHIIByExternalId(this: SqliteStorage, provider: string, sub: string): Promise<GHIIRecord | null> {
    // Google keeps its indexed mirror column for a fast path; all providers also live in the
    // generic externalIdentities JSON map, matched with json_extract (JSON1, built into better-sqlite3).
    if (provider === 'google') {
      const byMirror = this.db.prepare('SELECT * FROM ghiis WHERE googleSub = ?').get(sub) as Record<string, unknown> | undefined;
      if (byMirror) return this.deserializeGHII(byMirror);
    }
    const row = this.db.prepare("SELECT * FROM ghiis WHERE json_extract(externalIdentities, '$.' || ?) = ?")
      .get(provider, sub) as Record<string, unknown> | undefined;
    return row ? this.deserializeGHII(row) : null;
  },

  async updateGHII(this: SqliteStorage, ghii: string, updates: GHIIPatch): Promise<GHIIRecord | null> {
    // Read and written with no await between them: the whole row is written, so a change made in between
    // (a spent backup code) would be written back as it was.
    const stored = this.db.prepare('SELECT * FROM ghiis WHERE ghii = ?').get(ghii) as Record<string, unknown> | undefined;
    if (!stored) return null;
    const existing = this.deserializeGHII(stored);
    // Match PostgreSQL's patch contract. Null clears an optional field and reads as absent;
    // undefined is not an instruction to clear a value already stored on the account.
    const patch = Object.fromEntries(Object.entries(updates).filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, value === null ? undefined : value])) as Partial<GHIIRecord>;
    const updated = { ...existing, ...patch, updatedAt: new Date().toISOString() };
    this.db.prepare(
      `UPDATE ghiis SET username = ?, nodeId = ?, displayName = ?, bio = ?, avatar = ?, locale = ?, region = ?, timezone = ?,
       passwordHash = ?, verificationLevel = ?, ownerName = ?, createdAt = ?, updatedAt = ?,
       totpSecret = ?, totpEnabled = ?, totpBackupCodes = ?, totpLastUsedAt = ?,
       totpLastUsedCode = ?, totpFailedAttempts = ?, totpLockedUntil = ?,
       passwordFailedAttempts = ?, passwordLockedUntil = ?, semantic = ?,
       emailHash = ?, emailVerifiedAt = ?, verificationMethod = ?, magicLinkEnabled = ?,
       notificationEmail = ?, lastLoginAt = ?, loginCount = ?, verifiedAttributes = ?,
       verificationIssuer = ?, verificationCredentialHash = ?, ftnVerified = ?,
       googleSub = ?, externalIdentities = ?, trustScore = ?, morselBalance = ?, allowedOrigins = ?
       WHERE ghii = ?`
    ).run(
      updated.username, updated.nodeId, updated.displayName,
      updated.bio ?? null, updated.avatar ?? null, updated.locale ?? null,
      updated.region ?? null, updated.timezone ?? null,
      updated.passwordHash ?? null, updated.verificationLevel, updated.ownerName,
      updated.createdAt, updated.updatedAt,
      updated.totpSecret ?? null, updated.totpEnabled ? 1 : 0,
      updated.totpBackupCodes ? JSON.stringify(updated.totpBackupCodes) : null,
      updated.totpLastUsedAt ?? null, updated.totpLastUsedCode ?? null,
      updated.totpFailedAttempts ?? 0, updated.totpLockedUntil ?? null,
      updated.passwordFailedAttempts ?? 0, updated.passwordLockedUntil ?? null,
      updated.semantic ? JSON.stringify(updated.semantic) : null,
      updated.emailHash ?? null, updated.emailVerifiedAt ?? null,
      updated.verificationMethod ?? null, updated.magicLinkEnabled ? 1 : 0,
      updated.notificationEmail ?? null, updated.lastLoginAt ?? null,
      updated.loginCount ?? 0,
      updated.verifiedAttributes ? JSON.stringify(updated.verifiedAttributes) : null,
      updated.verificationIssuer ?? null, updated.verificationCredentialHash ?? null,
      updated.ftnVerified ? 1 : 0,
      updated.googleSub ?? null,
      updated.externalIdentities ? JSON.stringify(updated.externalIdentities) : null,
      updated.trustScore ?? null, updated.morselBalance ?? null,
      updated.allowedOrigins ? JSON.stringify(updated.allowedOrigins) : null,
      ghii,
    );
    return updated;
  },

  async listGHIIs(this: SqliteStorage, opts?: { q?: string; level?: number }): Promise<GHIIRecord[]> {
    const rows = this.db.prepare('SELECT * FROM ghiis').all() as Record<string, unknown>[];
    let results = rows.map(r => this.deserializeGHII(r));
    if (opts?.q) {
      const q = opts.q.toLowerCase();
      results = results.filter(r =>
        r.username.toLowerCase().includes(q) ||
        r.displayName.toLowerCase().includes(q) ||
        (r.bio?.toLowerCase().includes(q) ?? false)
      );
    }
    if (opts?.level !== undefined) {
      results = results.filter(r => r.verificationLevel >= opts.level!);
    }
    return results;
  },

  async deleteGHII(this: SqliteStorage, ghii: string): Promise<boolean> {
    const result = this.db.prepare('DELETE FROM ghiis WHERE ghii = ?').run(ghii);
    return result.changes > 0;
  },

  deserializeGHII(this: SqliteStorage, row: Record<string, unknown>): GHIIRecord {
    const record: GHIIRecord = {
      username: row.username as string,
      nodeId: row.nodeId as string,
      ghii: row.ghii as string,
      displayName: row.displayName as string,
      verificationLevel: row.verificationLevel as 0 | 1 | 2 | 3,
      ownerName: row.ownerName as string,
      createdAt: row.createdAt as string,
      updatedAt: row.updatedAt as string,
      totpEnabled: (row.totpEnabled as number) === 1,
    };
    if (row.bio) record.bio = row.bio as string;
    if (row.avatar) record.avatar = row.avatar as string;
    if (row.locale) record.locale = row.locale as string;
    if (row.region) record.region = row.region as string;
    if (row.timezone) record.timezone = row.timezone as string;
    if (row.passwordHash) record.passwordHash = row.passwordHash as string;
    if (row.totpSecret) record.totpSecret = row.totpSecret as string;
    if (row.totpBackupCodes) record.totpBackupCodes = JSON.parse(row.totpBackupCodes as string);
    if (row.totpLastUsedAt) record.totpLastUsedAt = row.totpLastUsedAt as string;
    if (row.totpLastUsedCode) record.totpLastUsedCode = row.totpLastUsedCode as string;
    if (row.totpFailedAttempts) record.totpFailedAttempts = row.totpFailedAttempts as number;
    if (row.totpLockedUntil) record.totpLockedUntil = row.totpLockedUntil as string;
    // Password lockout state — the columns existed but no provider read or wrote them, so
    // config.passwordLockoutAttempts could never engage (every wrong password read back 0 attempts).
    if (row.passwordFailedAttempts) record.passwordFailedAttempts = row.passwordFailedAttempts as number;
    if (row.passwordLockedUntil) record.passwordLockedUntil = row.passwordLockedUntil as string;
    if (row.semantic) record.semantic = JSON.parse(row.semantic as string);
    if (row.emailHash) record.emailHash = row.emailHash as string;
    if (row.emailVerifiedAt) record.emailVerifiedAt = row.emailVerifiedAt as string;
    if (row.verificationMethod) record.verificationMethod = row.verificationMethod as GHIIRecord['verificationMethod'];
    if (row.magicLinkEnabled) record.magicLinkEnabled = (row.magicLinkEnabled as number) === 1;
    if (row.notificationEmail) record.notificationEmail = row.notificationEmail as string;
    if (row.lastLoginAt) record.lastLoginAt = row.lastLoginAt as string;
    if (row.loginCount) record.loginCount = row.loginCount as number;
    if (row.verifiedAttributes) record.verifiedAttributes = JSON.parse(row.verifiedAttributes as string);
    if (row.verificationIssuer) record.verificationIssuer = row.verificationIssuer as string;
    if (row.verificationCredentialHash) record.verificationCredentialHash = row.verificationCredentialHash as string;
    if (row.ftnVerified) record.ftnVerified = (row.ftnVerified as number) === 1;
    if (row.googleSub) record.googleSub = row.googleSub as string;
    if (row.externalIdentities) record.externalIdentities = JSON.parse(row.externalIdentities as string);
    if (row.trustScore !== null && row.trustScore !== undefined) record.trustScore = row.trustScore as number;
    if (row.morselBalance !== null && row.morselBalance !== undefined) record.morselBalance = row.morselBalance as number;
    if (row.allowedOrigins) record.allowedOrigins = JSON.parse(row.allowedOrigins as string);
    return record;
  },
  // ── Token Revocation ──
  // ══════════════════════════════════════════════════════════

  async revokeToken(this: SqliteStorage, tokenHash: string, expiresAt: number): Promise<void> {
    this.db.prepare(
      'INSERT OR REPLACE INTO revoked_tokens (token_hash, expires_at) VALUES (?, ?)'
    ).run(tokenHash, expiresAt);
  },

  /** One statement: INSERT OR IGNORE files the hash only when it is absent, and `changes` says whether it did. */
  async revokeTokenIfAbsent(this: SqliteStorage, tokenHash: string, expiresAt: number): Promise<boolean> {
    return this.db.prepare(
      'INSERT OR IGNORE INTO revoked_tokens (token_hash, expires_at) VALUES (?, ?)'
    ).run(tokenHash, expiresAt).changes === 1;
  },

  async isTokenRevoked(this: SqliteStorage, tokenHash: string): Promise<boolean> {
    const row = this.db.prepare('SELECT 1 FROM revoked_tokens WHERE token_hash = ?').get(tokenHash);
    return !!row;
  },

  async cleanExpiredRevocations(this: SqliteStorage): Promise<number> {
    const result = this.db.prepare('DELETE FROM revoked_tokens WHERE expires_at < ?').run(Math.floor(Date.now() / 1000));
    return result.changes;
  },
};
