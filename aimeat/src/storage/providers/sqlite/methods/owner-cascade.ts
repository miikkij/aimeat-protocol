/**
 * @file src/storage/providers/sqlite/methods/owner-cascade.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The per-identity cascade delete, extracted from methods/owner.ts by pure move when
 *   that file passed the 800-line limit. Bodies verbatim; merged onto the SqliteStorage prototype
 *   the same way every other method group is.
 *
 *   It is called once per agent GAII AND once per owner GHII by deleteOwner. That second call is the
 *   2026-08-10 fix: the cascade only ever ran for agents, so everything written under the person's
 *   own identity survived the delete of their account, which is most of what a person has.
 * @structure cascadeMethods.cascadeDeleteAgentData(gaii) — every owner-scoped table for one identity
 * @usage Object.assign(SqliteStorage.prototype, cascadeMethods) in providers/sqlite/index.ts
 * @version-history
 *   2026-12-22 — The replies under the identity's board posts go with them (security review portion 32).
 *   2026-12-11 — publish_attempts and publish_metrics of the identity's own connections join the
 *     cascade, before the connections.
 *   2026-11-20 — value_keys and value_daily join the cascade (value signals, phase 1).
 *   2026-11-04 — memory_totals joins the cascade, after memory (codebase analysis 2026-11-03, item C3).
 *   v1.7.0 — 2026-10-22 — knowledge_links joins the cascade: the links of the identity's packages and
 *     the ones it contributed (secaudit 2026-10, v79).
 *   v1.6.0 — 2026-09-29 — classification_audit joins the cascade (TARGET-082 V4).
 *   v1.5.0 — 2026-09-29 — content_labels joins the cascade (TARGET-082).
 *   v1.5.0 — 2026-10-09 — connections, connection_delegations and provider_clients join the
 *     per-identity cascade, so deleteAgent takes an agent's outside accounts and its own app clients
 *     (secrets audit 2026-10-09, chapter 2).
 *   v1.4.0 — 2026-09-26 — Work leaves the per-identity cascade: deleteOwner and deleteAgent settle it
 *     first by one rule (repos/work-erasure.ts), and the rows that rule keeps belong to the other side.
 *   v1.3.0 — 2026-09-19 — ai_decisions joins the cascade (TARGET-080).
 *   v1.2.1 — 2026-09-09 — The tally comment names the function deleteOwner actually calls
 *     (pseudonymiseWriter); the Storage method it named was deleted for having no caller.
 *   v1.2.0 — 2026-09-06 — secrets joins the cascade. A row there is a live credential to somebody
 *     else's service, held under a username that is released for reuse.
 *   v1.1.0 — 2026-09-04 — Six tables join the cascade: memory_history, owner_agent_defaults,
 *     group_shares, agent_usage_event, agent_usage_event_archive and agent_usage_daily. All six had
 *     sat in security/storage-parity-exemptions.json since 2026-08-10 as "decide", and each is now
 *     asserted row-by-row by test/unit/storage-conformance.test.ts on both providers.
 *   v1.0.0 — 2026-08-10 — Extracted from methods/owner.ts (max-file-lines), no behaviour change.
 */
import type { SqliteStorage } from '../index.js';

export const cascadeMethods = {
  /**
   * Cascade-delete all data associated with a single agent GAII.
   * Called inside a transaction by both deleteOwner and deleteAgent.
   */
  cascadeDeleteAgentData(this: SqliteStorage, gaii: string): void {
    // Memory
    this.db.prepare('DELETE FROM memory WHERE ownerGaii = ?').run(gaii);
    // The kept totals of this identity. The delete above already took them to zero, and the trigger
    // removes a row at zero; this names the table for the parity gate and clears anything left.
    this.db.prepare('DELETE FROM memory_totals WHERE ownerGaii = ?').run(gaii);
    // The write tally for THIS namespace. A deleted username is released for reuse, so a surviving
    // row would hand the next registrant somebody else's history. Rows where this identity was the
    // WRITER into somebody ELSE'S namespace are deliberately NOT deleted here — they are that
    // owner's record of who touched their data, and removing them would turn their "four hands" into
    // three. Those are pseudonymised instead, by pseudonymiseWriter (repos/memory-tally.ts), which
    // deleteOwner calls directly.
    this.db.prepare('DELETE FROM memory_write_tally WHERE ownerGaii = ?').run(gaii);
    this.db.prepare('DELETE FROM memory_family_tally WHERE ownerGaii = ?').run(gaii);
    // The value signals of this namespace's records and this person's daily counts. Rows where an
    // agent of theirs made another person's record are pseudonymised by deleteOwner instead
    // (repos/value.ts pseudonymiseProducer), the same rule as the tally above.
    this.db.prepare('DELETE FROM value_keys WHERE ownerGaii = ?').run(gaii);
    this.db.prepare('DELETE FROM value_daily WHERE ownerGhii = ?').run(gaii);
    // The counts of what data of theirs passed through (data_daily); theirs, so they go with them.
    this.db.prepare('DELETE FROM data_daily WHERE ownerGhii = ?').run(gaii);
    // The archived prior versions of a trackable key. The live row goes above; without this line the
    // value the person last overwrote outlives the value they last wrote, which is the wrong way
    // round. Postgres calls this table MemoryVersion, which is why the parity gate needed a name
    // mapping before it could see either side of it.
    this.db.prepare('DELETE FROM memory_history WHERE ownerGaii = ?').run(gaii);
    // Actions
    this.db.prepare('DELETE FROM actions WHERE providerGaii = ?').run(gaii);
    // Work is not deleted here. Both callers settle it first, by one rule (repos/work-erasure.ts):
    // open work is cancelled and what was held for it goes back, finished work stays for the other
    // side. After deleteOwner no row names this identity any more; after deleteAgent the rows that
    // stay keep the agent's identity, and deleting them here would take the other side's records.
    // Wallet transactions
    this.db.prepare('DELETE FROM wallet_transactions WHERE gaii = ?').run(gaii);
    // Board posts authored by this agent. The replies under a post go with it, as when its author
    // deletes it: nobody can read them any more, and each repeats the post's title.
    this.db.prepare(
      `WITH RECURSIVE thread(boardId, id) AS (
         SELECT boardId, id FROM board_posts WHERE authorGaii = ?
         UNION SELECT p.boardId, p.id FROM board_posts p JOIN thread t ON p.boardId = t.boardId AND p.replyTo = t.id)
       DELETE FROM board_posts WHERE (boardId, id) IN (SELECT boardId, id FROM thread)`,
    ).run(gaii);
    // Board subscriptions
    this.db.prepare('DELETE FROM board_subscriptions WHERE gaii = ?').run(gaii);
    // Boards owned by this agent — also delete their posts and subscriptions
    const boardRows = this.db.prepare('SELECT id FROM boards WHERE ownerGaii = ?').all(gaii) as { id: string }[];
    for (const b of boardRows) {
      this.db.prepare('DELETE FROM board_posts WHERE boardId = ?').run(b.id);
      this.db.prepare('DELETE FROM board_subscriptions WHERE boardId = ?').run(b.id);
    }
    this.db.prepare('DELETE FROM boards WHERE ownerGaii = ?').run(gaii);
    // Consents and consent audit
    this.db.prepare('DELETE FROM consent_audit WHERE ownerGaii = ?').run(gaii);
    this.db.prepare('DELETE FROM consents WHERE ownerGaii = ?').run(gaii);
    // Storage files
    this.db.prepare('DELETE FROM storage_files WHERE ownerGaii = ?').run(gaii);
    // Flags raised by this agent
    this.db.prepare('DELETE FROM flags WHERE flaggedBy = ?').run(gaii);
    // Escrow holds
    this.db.prepare('DELETE FROM escrow_holds WHERE fromGaii = ?').run(gaii);
    // OTKs (one-time keys)
    this.db.prepare('DELETE FROM otks WHERE ownerGaii = ?').run(gaii);
    // OAuth refresh tokens and approvals for this agent
    this.db.prepare('DELETE FROM oauth_refresh_tokens WHERE gaii = ?').run(gaii);
    this.db.prepare('DELETE FROM oauth_approvals WHERE gaii = ?').run(gaii);
    // Agent tasks and events
    const taskRows = this.db.prepare('SELECT id FROM agent_tasks WHERE agentGaii = ?').all(gaii) as { id: string }[];
    for (const t of taskRows) {
      this.db.prepare('DELETE FROM agent_task_events WHERE taskId = ?').run(t.id);
    }
    this.db.prepare('DELETE FROM agent_tasks WHERE agentGaii = ?').run(gaii);
    // Agent directives
    this.db.prepare('DELETE FROM agent_directives WHERE agentGaii = ?').run(gaii);
    // Agent activity
    this.db.prepare('DELETE FROM agent_activity WHERE agentGaii = ?').run(gaii);
    // Agent messages
    this.db.prepare('DELETE FROM agent_messages WHERE agentGaii = ?').run(gaii);
    // Telemetry events
    this.db.prepare('DELETE FROM telemetry_events WHERE agentGaii = ?').run(gaii);
    // Webhook delivery logs
    this.db.prepare('DELETE FROM webhook_delivery_log WHERE agentGaii = ?').run(gaii);
    // Onboarding record
    this.db.prepare('DELETE FROM agent_onboarding WHERE agentGaii = ?').run(gaii);
    // The agent rules and budget this identity set for itself.
    this.db.prepare('DELETE FROM owner_agent_defaults WHERE ownerGaii = ?').run(gaii);

    // AI usage: the raw events, their archive, and the daily rollup. Two owner columns, and the
    // cascade walks each identity once, so one clause with the same value catches the agent pass and
    // the GHII pass alike. `consumerGhii` is deliberately NOT matched: on a row where somebody else
    // consumed this owner's capability it names the OTHER party, and clearing by it would delete a
    // counterparty's record of what they spent — the same reasoning that pseudonymises the write
    // tally instead of deleting it.
    //
    // Written out three times rather than looped over the names. A loop reads as one idea, but
    // scripts/check-storage-parity.ts greps these files for `DELETE FROM <table>` and a table name
    // that only ever exists as a template variable is invisible to it: the first draft of this block
    // was a loop, the cascade was correct, and the gate reported all three tables as uncleared.
    this.db.prepare('DELETE FROM agent_usage_event WHERE agentGaii = ? OR ownerGhii = ?').run(gaii, gaii);
    this.db.prepare('DELETE FROM agent_usage_event_archive WHERE agentGaii = ? OR ownerGhii = ?').run(gaii, gaii);
    this.db.prepare('DELETE FROM agent_usage_daily WHERE agentGaii = ? OR ownerGhii = ?').run(gaii, gaii);
    // What an AI decided on this person's behalf (TARGET-080). Theirs, so it goes with them.
    this.db.prepare('DELETE FROM ai_decisions WHERE ownerGhii = ? OR principal = ?').run(gaii, gaii);
    // The classification labels on this person's own content (TARGET-082). Labels on organism
    // content carry no ownerGaii and go with the organism.
    this.db.prepare('DELETE FROM content_labels WHERE ownerGaii = ?').run(gaii);
    // The classification audit log of this person's own content (TARGET-082 V4). Rows in which they
    // were only the reader of someone else's content are that person's record and stay.
    this.db.prepare('DELETE FROM classification_audit WHERE ownerGaii = ?').run(gaii);
    // The knowledge links of this identity's packages (ownerGaii, the namespace of the source
    // manifest, which the memory delete above takes) and the ones it contributed (linked_by, the full
    // identity). Another owner's links TO this person's packages are that owner's and stay
    // (secaudit 2026-10, v79).
    this.db.prepare('DELETE FROM knowledge_links WHERE ownerGaii = ? OR linked_by = ?').run(gaii, gaii);

    // Sharing groups, and the key-space shares inside them. The shares go first and by two keys: by
    // ownerGaii for this person's own shares, then by the id of each group being removed, because a
    // share whose group is gone grants nothing and would sit there unreadable.
    this.db.prepare('DELETE FROM group_shares WHERE ownerGaii = ?').run(gaii);
    const groupRows = this.db.prepare('SELECT id FROM sharing_groups WHERE ownerGaii = ?').all(gaii) as { id: string }[];
    for (const g of groupRows) {
      this.db.prepare('DELETE FROM group_shares WHERE groupId = ?').run(g.id);
    }
    this.db.prepare('DELETE FROM sharing_groups WHERE ownerGaii = ?').run(gaii);

    // The secrets vault. A row here is a LIVE credential to somebody else's service, and a deleted
    // username is released for reuse — so a surviving row would hand the next person to register
    // that name a working key to the previous person's accounts. The same argument the connections
    // rows carry, one step sharper: nothing about this row identifies whose key it is.
    this.db.prepare('DELETE FROM secrets WHERE ownerGaii = ?').run(gaii);

    // Outside accounts this identity connected, the delegations over them, and the app registrations
    // it brought. An agent's are stored under its own GAII, and a new agent made with the same name
    // gets the same GAII, so a surviving row handed the newcomer the old mailbox (secrets audit
    // 2026-10-09, chapter 2). Delegations first: they key on connectionId with no foreign key.
    // The publish history of these connections goes before them, metric samples first: a calendar
    // event's row holds its title and time, and it outlived the connection until 2026-12-11. An
    // attempt this identity made on SOMEBODY ELSE's shared connection is that owner's record and is
    // pseudonymised instead (erased-account-records.ts).
    const ownConnections = 'SELECT id FROM connections WHERE principal = ?';
    this.db.prepare(`DELETE FROM publish_metrics WHERE attemptId IN (SELECT id FROM publish_attempts WHERE connectionId IN (${ownConnections}))`).run(gaii);
    this.db.prepare(`DELETE FROM publish_attempts WHERE connectionId IN (${ownConnections})`).run(gaii);
    this.db.prepare('DELETE FROM connection_delegations WHERE connectionId IN (SELECT id FROM connections WHERE principal = ?)').run(gaii);
    this.db.prepare('DELETE FROM connections WHERE principal = ?').run(gaii);
    this.db.prepare('DELETE FROM provider_clients WHERE principal = ?').run(gaii);
  },
};
