/**
 * @file src/storage/backup/account-tables.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which tables the restore of ONE account brings back from a backup of the whole server, how
 *   a row of each is recognised as the account's, and why every other table of an account stays out.
 *
 *   What comes back is what the person made: their records, files, apps, messages and books. What gives a
 *   right does not come back (a credential, a consent, a share, an agent), because the person may have
 *   ended it since, and money and logs do not, because they say what happened on this server.
 *
 *   A NEW TABLE with an account's rows is named here, in ACCOUNT_TABLES or in LEFT_OUT with its reason.
 *   test/unit/account-restore-tables.test.ts holds the two lists to the tables the account's erasure clears
 *   (services/owner-export/erasure-map.ts).
 * @structure AccountTable · ACCOUNT_TABLES · tableOf(id) · LEFT_OUT
 * @usage for (const t of ACCOUNT_TABLES) read(t.names[side], t.mine);
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (consumer accounts phase 7).
 */

export type AccountTableId = 'identity' | 'app' | 'draft' | 'app_row' | 'memory' | 'history' | 'file' | 'workspace_row'
  | 'message' | 'company' | 'year' | 'invoice' | 'voucher' | 'quote' | 'link';

/** Whose value a column holds: one of the account's identities, one of its apps, or an organism only it is a member of. */
export type HeldBy = 'identities' | 'apps' | 'organisms';

export interface AccountTable {
  id: AccountTableId;
  /** The name on PostgreSQL, and on SQLite. */
  names: readonly [string, string];
  /** The columns that name one row, on PostgreSQL and on SQLite. */
  key: readonly [readonly string[], readonly string[]];
  /** A row is the account's when one of these columns holds a value of the named set. */
  mine: ReadonlyArray<readonly [column: string, by: HeldBy]>;
  /** The columns that join the rows of one thing: the versions of an app, the earlier versions of a record. */
  unit: readonly string[];
  /** The columns that hold what the person wrote. A difference in them is a change. */
  content: readonly string[];
  /** The column with bytes. */
  bytes?: string;
  /** Columns written empty: a sealed credential of another service, a check that was made, and the organism whose managers had rights over an app. Each is given again, not restored. */
  empty?: readonly string[];
}

const same = (...columns: string[]): readonly [readonly string[], readonly string[]] => [columns, columns];

/** In the order the rows are written: an app before what its space holds. */
export const ACCOUNT_TABLES: readonly AccountTable[] = [
  { id: 'identity', names: ['AppIdentity', 'app_identity'], key: same('appId'), mine: [['ownerGhii', 'identities']], unit: ['ownerGhii', 'filename'], content: [], empty: ['organismId', 'custody'] },
  { id: 'app', names: ['App', 'apps'], key: same('ownerGaii', 'filename', 'versionNumber'), mine: [['ownerGaii', 'identities']], unit: ['ownerGaii', 'filename'], content: [], bytes: 'data' },
  { id: 'draft', names: ['AppDraft', 'app_drafts'], key: same('ownerGaii', 'filename'), mine: [['ownerGaii', 'identities']], unit: ['ownerGaii', 'filename'], content: [], bytes: 'data' },
  // A row another person wrote into the account's app is that person's (author), and it stays out.
  { id: 'app_row', names: ['AppRow', 'app_rows'], key: same('appId', 'side', 'space', 'rowId'), mine: [['author', 'identities']], unit: ['appId'], content: ['body'] },
  {
    id: 'memory', names: ['Memory', 'memory'], key: same('ownerGaii', 'key'), unit: ['ownerGaii', 'key'], content: ['value'],
    mine: [['ownerGaii', 'identities'], ['ownerGaii', 'apps'], ['ownerGaii', 'organisms']],
  },
  {
    id: 'history', names: ['MemoryVersion', 'memory_history'], key: same('ownerGaii', 'key', 'version'), unit: ['ownerGaii', 'key'], content: [],
    mine: [['ownerGaii', 'identities'], ['ownerGaii', 'apps'], ['ownerGaii', 'organisms']],
  },
  {
    id: 'file', names: ['StorageFile', 'storage_files'], key: same('ownerGaii', 'key'), unit: ['ownerGaii', 'key'], content: ['data'], bytes: 'data',
    mine: [['ownerGaii', 'identities'], ['ownerGaii', 'apps'], ['ownerGaii', 'organisms']],
  },
  { id: 'workspace_row', names: ['WorkspaceRow', 'workspace_rows'], key: same('organismId', 'wsId', 'namespace', 'rowId'), mine: [['createdBy', 'identities'], ['organismId', 'organisms']], unit: ['organismId', 'wsId'], content: ['body'] },
  // Each person has a copy of a message of their own; the other person's copy is not touched.
  { id: 'message', names: ['DirectMessage', 'direct_messages'], key: [['id'], ['id', 'ownerGhii']], mine: [['ownerGhii', 'identities']], unit: ['conversationId'], content: [] },
  { id: 'company', names: ['Company', 'companies'], key: same('id'), mine: [['ownerGhii', 'identities']], unit: ['id'], content: [], empty: ['einvoiceAccountId', 'einvoiceAccountKeyEnc', 'verification', 'signatories'] },
  { id: 'year', names: ['FinanceFiscalYear', 'finance_fiscal_years'], key: same('id'), mine: [['ownerGhii', 'identities']], unit: ['id'], content: [] },
  { id: 'invoice', names: ['FinanceInvoice', 'finance_invoices'], key: same('id'), mine: [['ownerGhii', 'identities']], unit: ['id'], content: [] },
  { id: 'voucher', names: ['FinanceVoucher', 'finance_vouchers'], key: same('id'), mine: [['ownerGhii', 'identities']], unit: ['id'], content: [] },
  { id: 'quote', names: ['FinanceQuote', 'finance_quotes'], key: same('id'), mine: [['ownerGhii', 'identities']], unit: ['id'], content: [] },
  { id: 'link', names: ['KnowledgeLink', 'knowledge_links'], key: same('ownerGaii', 'source', 'target'), mine: [['ownerGaii', 'identities']], unit: ['ownerGaii'], content: [] },
];

export const tableOf = (id: AccountTableId): AccountTable => ACCOUNT_TABLES.find(t => t.id === id)!;

const ACCOUNT = 'The account itself is never restored: it exists, or it was deleted for good.';
const CREDENTIAL = 'A credential or a sign-in. The person may have ended it since the backup.';
const RIGHT = 'A permission, a share or a consent. The person may have ended it since the backup, and only they give it again.';
const AGENT = 'An agent or what it keeps beside its records. A removed agent is connected again, not restored.';
const LOG = 'The server\'s own record of what happened, or a count of it.';
const COUNT = 'A count beside rows that come back. The database keeps it by itself or it starts again.';
const MONEY = 'Money and pacing. A balance is what happened on this server, never what a backup says.';
const SHARED = 'Shared with other people, whose content a restore of one account does not change.';
const INSTALLED = 'Installed code or a setting of it. It is installed again from where it came.';
const SETTING = 'A setting or an address a program works by. The person sets it again.';
const CONTACT = 'Another person\'s contact details or their answer to a message. They may have withdrawn it since.';

/** Why a table an account has rows in is not restored, by its name on SQLite. */
export const LEFT_OUT: Readonly<Record<string, string>> = Object.freeze({
  owners: ACCOUNT, ghiis: ACCOUNT, personal_nodes: ACCOUNT, email_verifications: CREDENTIAL,
  agents: AGENT, agent_enrolment_grants: CREDENTIAL, agent_tasks: AGENT, agent_task_events: AGENT, agent_directives: AGENT, agent_messages: AGENT,
  agent_onboarding: AGENT, owner_agent_defaults: SETTING, webhook_delivery_log: LOG, telemetry_events: LOG,
  agent_activity: LOG, agent_usage_event: LOG, agent_usage_event_archive: LOG, agent_usage_daily: LOG, ai_decisions: LOG,
  usage_calls: LOG, usage_calls_archive: LOG, usage_rollup: LOG, account_events: LOG, account_events_archive: LOG,
  memory_totals: COUNT, memory_write_tally: COUNT, memory_family_tally: COUNT, value_keys: COUNT, value_daily: COUNT, data_daily: COUNT,
  content_labels: 'A classification label. Content without one is classified again.', classification_audit: LOG,
  sharing_groups: RIGHT, group_shares: RIGHT, consents: RIGHT, consent_audit: LOG, flags: LOG, pending_approvals: RIGHT,
  actions: SETTING, wallet_transactions: MONEY, escrow_holds: MONEY, listings: MONEY, purchases: MONEY,
  boards: SHARED, board_posts: SHARED, board_subscriptions: SHARED, direct_message_reactions: SHARED, mailbox_items: LOG,
  connections: CREDENTIAL, connection_delegations: RIGHT, publish_attempts: LOG, publish_metrics: LOG,
  ecosystem_apps: RIGHT, eco_automation_recipes: SETTING, eco_auth: CREDENTIAL,
  cortex_extensions: INSTALLED, cortex_lib_files: INSTALLED, component_versions: INSTALLED, dependency_edges: INSTALLED, package_instances: INSTALLED,
  schemas: INSTALLED, account_schema_locks: COUNT, chat_instances: AGENT,
  notification_preferences: SETTING, personal_push_subscriptions: SETTING, push_subscriptions: SETTING, company_smtp: CREDENTIAL,
  outbound_contacts: CONTACT, outbound_messages: CONTACT, contact_consents: CONTACT,
  oauth_approvals: RIGHT, app_grants: RIGHT, secrets: CREDENTIAL, provider_clients: CREDENTIAL, oauth_refresh_tokens: CREDENTIAL, otks: CREDENTIAL,
  sessions: CREDENTIAL, personal_access_tokens: CREDENTIAL, revoked_tokens: CREDENTIAL,
});
