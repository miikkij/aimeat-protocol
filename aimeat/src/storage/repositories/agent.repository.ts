/**
 * @file src/storage/repositories/agent.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Storage-backend-agnostic interface for agent (GAII) persistence: CRUD/lookup by
 *   gaii or owner, plus atomic morsel-balance operations (debit/credit/capped-credit).
 *   Each backend (SQLite, PostgreSQL) implements this contract.
 *
 * @structure
 *   - AgentRepository: create/get/getByOwner/getByOwners/update/delete/list agents
 *   - balance ops: debitBalance, creditBalance, creditBalanceCapped (atomic)
 *
 * @version-history
 *   2026-12-29 — updateAgent takes `onlyIf.publicKey`: a removed computer's cut never replaces a newer key.
 *   2026-12-23 — startAgentStoppedBy: clears a stop only while the record names its stopper (security review
 *     portion 49).
 *   2026-12-22 — deleteAgent takes `madeAt`: a removal deletes only the agent it read, never a new one of
 *     the name (security review portion 31, rounds 10 and 11).
 *   2026-12-22 — updateAgentProfileIf: the owner-managed fields written on the values that were read
 *     (security review portion 31).
 *   2026-12-16 — listAgentsNamed takes `limit` (1 to 500), so the list is bounded (check:unbounded-lists).
 *   2026-12-16 — listAgentsNamed(names): the agents of given names, for the bundled-agent instances read
 *     (security review portion 23, F-7a0def8bfe).
 *   2026-12-15 — listAgentsManagedBy(connectionId, page): a keyset page of one SSO connection's agents.
 *   2026-12-03 — listAgentsPage: a keyset page, for an operator action that tells every agent.
 *   2026-11-19 — countAgents: the two numbers of the front page counters, counted in the database.
 *   2026-11-04 — setAgentScopesIf is required: both providers implement it (codebase analysis
 *     2026-11-03, item D-e).
 *   v1.3.0 — 2026-10-20 — clearGrantsToIdentity: the references where ANOTHER party named this GAII
 *     as the grantee. deleteAgent runs it inside its own transaction, and owner erasure runs it per
 *     agent (secaudit 2026-10, agent-delete:gaii-keyed-grants-outlive-agent).
 *   v1.2.0 — 2026-10-18 — setAgentScopesIf: the scope list written on the list that was read (check:atomic-writes, boot migrations).
 *   v1.1.0 — 2026-09-09 — getAgentByName and transferBalance deleted: no caller.
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import type { AgentRecord, GrantsToIdentityCleared } from '../interface.js';

/** The fields of an agent its owner manages, as updateAgentProfileIf compares and writes them. */
export interface AgentProfileState {
  displayName?: string | null;
  description?: string | null;
  mode?: NonNullable<AgentRecord['mode']>;
  tags?: string[];
  defaultScopes?: string[];
  clearance?: string | null;
}

export interface AgentRepository {
  createAgent(agent: AgentRecord): Promise<AgentRecord>;
  getAgent(gaii: string): Promise<AgentRecord | null>;
  getAgentsByOwner(owner: string): Promise<AgentRecord[]>;
  /** Agents for MANY owners in ONE `owner IN (…)` query, grouped by owner name (every requested owner is
   *  a key, empty array if none). Batches the members-roster fan-out (getAgentsByOwner per member). */
  getAgentsByOwners(owners: string[]): Promise<Record<string, AgentRecord[]>>;
  /**
   * Write the named fields. With `onlyIf`, only while the agent still has that public key, in one
   * statement: null when it has another one, so a caller that ends a key never replaces a newer one.
   */
  updateAgent(gaii: string, updates: Partial<AgentRecord>, onlyIf?: { publicKey: string }): Promise<AgentRecord | null>;
  /**
   * Write `next` as the agent's scope list only if the stored list still equals `expected`, the list
   * the caller read (an empty `expected` also matches no list). False when another writer changed it
   * meanwhile, so the caller reads again and merges. The agent row has no version column, so the
   * condition is the value itself (services/scope/list-swap.ts).
   */
  setAgentScopesIf(gaii: string, expected: readonly string[], next: string[]): Promise<boolean>;
  /** Clear the agent's stop in one statement, only while `stoppedBy` is the one named. False when another
   *  stopper holds it, or nobody does. */
  startAgentStoppedBy(gaii: string, stoppedBy: string): Promise<boolean>;
  /**
   * Write the named owner-managed fields only while every field in `expected` still holds the value
   * the caller read (null for none; an empty text or list also matches none; an agent with no stored
   * mode is `interactive`). False when another writer changed one of them or the agent is gone, and then
   * nothing is written. A caller that writes `defaultScopes` names the list it read in `expected`.
   */
  updateAgentProfileIf(gaii: string, expected: AgentProfileState, next: AgentProfileState): Promise<boolean>;
  /**
   * Delete the agent and everything stored under it. With `madeAt`, only while the record is the one
   * made at that time, asked inside the same transaction: false when another agent has the name now, and
   * then nothing of it is deleted.
   */
  deleteAgent(gaii: string, madeAt?: string): Promise<boolean>;
  /**
   * Clear every reference in which ANOTHER party named this GAII as the one it grants to: a consent
   * whose `recipient` is this exact GAII (revoked, so the grantor keeps the record), the organisms
   * that list it in `agentGaiis`, the boards that list it in `allowedGaiis`, the sharing groups that
   * hold it as a member, and `registeredBy` on the agents it registered.
   *
   * The per-identity cascade deletes what the identity OWNS. This is the other direction, and it has
   * to be cleared for the same reason: a GAII is `name#owner@node`, rebuilt from the name, and the
   * registration check only asks whether the name is taken right now — so the next agent registered
   * under that name walked into every grant the deleted one held (secaudit 2026-10,
   * agent-delete:gaii-keyed-grants-outlive-agent).
   *
   * Matches on the EXACT GAII only. A pattern grant (`*`, `ghii:…`, `node:…`) names a class and not
   * this agent, so it is the grantor's standing decision and stays.
   *
   * `deleteAgent` already runs this inside its own transaction. Call it directly only where an agent
   * goes some other way, as owner erasure does (services/owner/erasure.ts).
   */
  clearGrantsToIdentity(gaii: string): Promise<GrantsToIdentityCleared>;
  listAgents(): Promise<AgentRecord[]>;
  /**
   * The agents whose name is one of `names`, whoever their owner is, in byte order of their GAII. One
   * filtered query, not the node's whole agent table (the bundled-agent instances read,
   * services/app/agent-deploy.ts). An empty list selects nothing. At most `limit` (1 to 500) rows: a
   * derived name is held by one agent per owner who deployed it, so the list grows with the node.
   */
  listAgentsNamed(names: readonly string[], limit: number): Promise<AgentRecord[]>;
  /**
   * One keyset page of agents in byte order of their GAII, after `after` (exclusive), at most `limit`
   * (1 to 500). A caller that must reach every agent walks the pages instead of reading the table.
   */
  listAgentsPage(query: { after?: string; limit: number }): Promise<AgentRecord[]>;
  /**
   * One keyset page of the agents an SSO connection's identity provider connected (`managedBy`), in
   * byte order of their GAII, after `page.after` (exclusive), at most `page.limit` (1 to 500), whoever
   * their owner is. One filtered query, not the node's whole agent table.
   */
  listAgentsManagedBy(connectionId: string, page: { after?: string; limit: number }): Promise<AgentRecord[]>;
  /**
   * How many agents the node holds (`total`), and how many of them were last seen after `seenAfterIso`
   * (`seen`). Counted in the database, so the front page counters (services/live/node-totals.ts)
   * read no agent row. An agent kept from the public (storage/withheld-state.ts) is not counted.
   */
  countAgents(seenAfterIso: string): Promise<{ total: number; seen: number }>;

  /** Atomically debit balance. Returns false if insufficient funds. */
  debitBalance(gaii: string, amount: number): Promise<boolean>;

  /** Atomically credit balance. Returns false if agent not found. */
  creditBalance(gaii: string, amount: number): Promise<boolean>;

  /** Atomically credit balance with a cap. Returns actual amount credited (may be 0 if already at cap). */
  creditBalanceCapped(gaii: string, amount: number, cap: number): Promise<number>;
}
