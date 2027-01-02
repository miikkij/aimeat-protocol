/**
 * @file src/services/owner-export/erasure-map.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description For every step of an account erasure (services/owner/erasure.ts, each `step('<name>')`),
 *   the data export section that carries what the step deletes, or the reason the step's store stays
 *   out of the export. The export (GDPR Articles 15 and 20) is to hold every store the erasure deletes
 *   as the person's own (decision 4 of the M4 security review, 2026-12-13); this list is where that
 *   is kept true. test/unit/owner-export-erasure-map.test.ts fails when erasure.ts gains a step this
 *   list does not name, or when a section named here is not in the export.
 *
 *   OUT, AND WHY. Five reasons only. A table nothing writes any more (its old rows are cleared). A
 *   count the node keeps beside rows the export carries in full. A credential or secret never leaves the node (a session, a
 *   device authorization, a passkey, a sealed key, a token, a secret share's content). A row another
 *   party keeps, which names the person, stays theirs (a grant someone made to the person, an
 *   organism's group or key history, a place's content risk register, other people's registrations to
 *   the person's apps). A log or a public projection the node keeps for everybody (the site change log,
 *   the public activity feed, the held app address).
 *
 *   THE STORAGE CASCADE. CASCADE_TABLES_IN_EXPORT does the same for every table the account
 *   deletion's storage cascade deletes rows of (storage.deleteOwner and the `delete` rows of
 *   storage/erased-account-records.ts), and its test fails on a cascade table the list does not name.
 * @structure ERASURE_STEPS_IN_EXPORT · CASCADE_TABLES_IN_EXPORT · ErasureStepInExport
 * @usage for (const [step, where] of Object.entries(ERASURE_STEPS_IN_EXPORT)) …
 * @version-history
 *   2027-01-02 — app_permissions: what other people let the person's apps do.
 *   2026-12-28 — shared_records names the records of a library address's holders (services/cortex/holder-change.ts).
 *   2026-12-26 — app_former_names says that its step removes the rows (security review portion 72, coherence).
 *   2026-12-26 — agent_enrolment_grants is a cascade table too, for the ones an operator opened (security
 *     review portion 73).
 *   2026-12-26 — cultivar_parts: the person's Cultivar parts, which the erasure step of the same name takes
 *     (security review portion 71).
 *   2026-12-26 — pending_approvals is in the export: the person's own undecided questions (security review
 *     portion 59).
 *   2026-12-25 — pending_approvals, direct_message_reactions: rows about the person in other people's
 *     places (security review portion 59).
 *   2026-12-25 — account_schema_locks: the structure locks on the person's own records (Core 6.6).
 *   2026-12-25 — app_identities names app_drafts, the drafts that step deletes (security review portion 60).
 *   2026-12-25 — ecosystem_app_data: what the person's outside apps stored in their name (security review,
 *     decisions of portions 53 and 54).
 *   2026-12-25 — team_records: a team's own records only name the person.
 *   2026-12-25 — ecosystem_subscriptions, the event subscriptions of the person's ecosystem apps (security
 *     review portion 54, C5).
 *   2026-12-25 — sign_in_records stays out of the export: sealed credentials, and the count of wrong
 *     passwords and codes (F-b5668af62a).
 *   2026-12-24 — chat_tool_copy says until when the chat tool keeps its copy.
 *   2026-12-23 — publication_notices, the messages an erasure writes to other servers (security review portion 47).
 *   2026-12-23 — signing_requests, the document signing requests of the person and their agents
 *     (services/docsign/erasure.ts; security review portion 51, C1).
 *   2026-12-23 — usage_watch stays out of the export: the node's own record, which the person reads on a
 *     route of its own (security review portion 49).
 *   2026-12-23 — chat_tool_copy, a step that names what stays and deletes nothing (security review portion 42).
 *   2026-12-23 — content_names stays out of the export: a place's records that name who made them (security
 *     review portion 41, F-167fe0c0a3).
 *   2026-12-23 — scheduled_jobs names the held instruction, which its section has on the schedule's row
 *     (security review portion 40, C7).
 *   2026-12-22 — capability_use, the person's calls and vouches in capabilities (security review portion 33).
 *   2026-12-23 — shared_records names all of the node's workflow lists, not the refused triggers alone.
 *   2026-12-22 — shared_records stays out of the export: records of other people and of apps that named the person.
 *   2026-12-22 — node_agent_records stays out of the export: the node's own lists of agents by address.
 *   2026-12-22 — classification_queue stays out of the export: a work list of keys, not the content.
 *   2026-12-23 — security_incidents and operator_notices stay out of the export: the node's own records (security
 *     review portion 45).
 *   2026-12-23 — matters: a matter the person started, and their note on each, are service records; the
 *     agreement copy is a memory record of their own.
 *   2026-12-22 — sent_invitations stays out of the export: it names other people (security review portion 37).
 *   2026-12-21 — install_reservations stays out of the export: a short-lived install place, not the person's data.
 *   2026-12-20 — app_builder_records names app_design_spec_history, the kept earlier spec revisions.
 *   2026-12-16 — publications, a person's publications and follows (federation phase E).
 *   2026-12-16 — external_mark, the outsider mark (services/account/external.ts, federation phase D.1).
 *   2026-12-16 — mcp_grants, the permissions the person wrote on remote MCP servers (security review portion 21).
 *   2026-12-15 — mandate_book, the person's mandate book (services/mandate/book.ts).
 *   2026-12-14 — person_log, the person's persistent identifier and its log (federation phase 4).
 *   v1.1.0 — 2026-12-13 — CASCADE_TABLES_IN_EXPORT: the storage cascade's tables (second round of
 *     decision 4 of the M4 security review).
 *   v1.0.0 — 2026-12-13 — Initial (decision 4 of the M4 security review; coherence finding C11).
 */

/** Where an erasure step's store is in the export: the sections, or the reason it stays out. */
export type ErasureStepInExport = { sections: readonly string[] } | { out: string };

const CREDENTIAL = 'A credential: it never leaves the node.';

export const ERASURE_STEPS_IN_EXPORT: Readonly<Record<string, ErasureStepInExport>> = Object.freeze({
  publish_pending_updates: { sections: ['publish_pending_content'] },
  chat_tool_copy: { out: 'The step deletes nothing: it says that the chat tool keeps its own copy of the conversations, which are in memories, until its process ends.' },
  ghii_memory: { sections: ['memories'] },
  matters: { sections: ['memories'] },
  service_records: { sections: ['memories'] },
  person_log: { sections: ['person_log'] },
  mandate_book: { sections: ['mandate_book'] },
  signing_requests: { sections: ['signing_requests'] },
  classification_exceptions: { sections: ['classification_exceptions'] },
  classification_queue: { out: 'The node\'s list of content that waits for the classifier: it holds the keys of records the export carries in full.' },
  shared_records: { out: 'An app\'s roles, the node\'s lists of workflows, its records of whose library an address gives and which apps wait for an answer, other people\'s grants and the use counts of material are not the person\'s own records; the person\'s own receipts of use are in their service records.' },
  node_agent_records: { out: 'The node\'s own work lists of agents by address: which had a default once, which a stop left running, which a removal has still to clear. The agents themselves are in the export.' },
  content_risk: { out: 'The marks are the risk register of the place the person wrote into, kept by that place; the person\'s own writing is in their memory records.' },
  content_names: { out: 'The fingerprint of a workspace document and the content settings of a workspace or an organism are that place\'s records; they only name who made them.' },
  operator_service_lines: { sections: ['operator_service_lines'] },
  ecosystem_subscriptions: { sections: ['ecosystem_subscriptions'] },
  consents: { sections: ['ghii_consents_granted'] },
  organism_groups: { out: 'An organism\'s groups are the organism\'s; the person\'s memberships are in organism_memberships.' },
  memberships: { sections: ['organism_memberships'] },
  team_records: { out: 'A team\'s records (who asked, decided, sent and took work, the tools it uses, the AI it allows) are the team\'s; they only name the person. The memberships are in organism_memberships.' },
  join_requests: { sections: ['organism_join_requests'] },
  grants_to_account: { out: 'Grants other people made to the person are the granters\' records.' },
  grants_to_agents: { out: 'Grants other people made to the person\'s agents are the granters\' records.' },
  sessions: { out: CREDENTIAL },
  capabilities: { sections: ['capabilities'] },
  capability_use: { sections: ['capability_calls', 'capability_vouches'] },
  // With the held instruction of a schedule (schedule/instruction-hold.ts), as `held_instruction` on its row.
  scheduled_jobs: { sections: ['scheduled_jobs'] },
  device_auth: { out: CREDENTIAL },
  agent_enrolment_grants: { out: 'An enrolment grant is a credential an agent uses once to join the account.' },
  agent_v2_messages: { sections: ['agent_v2_messages'] },
  agent_v2_push_configs: { sections: ['agent_v2_push_configs'] },
  agent_v2_tasks: { sections: ['agent_v2_tasks'] },
  connections: { sections: ['connections'] },
  mcp_servers: { sections: ['mcp_servers'] },
  own_file_stores: { sections: ['own_file_stores'] },
  mcp_user_credentials: { out: CREDENTIAL },
  mcp_grants: { sections: ['mcp_grants'] },
  secret_shares: { out: 'A secret share holds a secret: it never leaves the node through the export.' },
  help_questions: { sections: ['help_questions'] },
  vault_device_keys: { out: 'Key material of the person\'s browsers for end-to-end shares.' },
  provider_clients: { out: 'A client registration carries a client secret.' },
  apps: { sections: ['published_apps'] },
  app_identities: { sections: ['app_spaces', 'app_drafts'] },
  app_former_names: { out: 'The former address of an app that moved to another account is that app\'s history. The step removes it, because it names the person.' },
  app_rows: { sections: ['app_rows_written'] },
  app_addresses: { out: 'The held address is the node\'s record that keeps an address from passing to the next holder of the name.' },
  site_change_log: { out: 'The node\'s change log of its sites, kept for everybody under a pseudonym.' },
  moderation: { sections: ['flags_against_content', 'appeals', 'agents.flags_against'] },
  public_activity: { out: 'The node\'s public activity feed, a projection of records the export carries itself (apps, posts).' },
  app_parties: { out: 'The people who registered to the person\'s apps without an account, and what they kept there, are those people\'s own data.' },
  workflow_runs: { sections: ['memories'] },
  security_incidents: { out: 'The node\'s own security record, kept under a pseudonym; a refused upload kept with it is a file the node did not accept into the account.' },
  operator_notices: { out: 'The node\'s record of which notice codes its operator has sent, kept under a pseudonym; the notice itself is in the person\'s notifications.' },
  usage_watch: { out: 'The steps and findings of the node\'s usage watch are its own security record, kept under a pseudonym until their retention ends; the person reads those about their account at GET /v1/usage-watch/mine.' },
  app_domains: { sections: ['app_domains'] },
  compliance_docs: { sections: ['app_compliance_docs'] },
  app_permissions: { out: 'Other people\'s own records of what they let the person\'s apps do: their shared channels, organisms, MCP servers, company pages and notification choices.' },
  app_membership: { sections: ['app_roster'] },
  app_builder_records: { sections: ['app_design_specs', 'app_design_spec_history', 'app_roadmaps', 'app_plans', 'app_products', 'app_product_purchases', 'app_feedback_received'] },
  cultivar_parts: { sections: ['cultivar_parts'] },
  app_feedback_given: { sections: ['app_feedback_given'] },
  external_mark: { sections: ['outsider_mark'] },
  publication_notices: { out: 'The messages to other servers that an erasure itself writes: none exist while the account does. The publications and follows they are about are in publications.' },
  publications: { sections: ['publications'] },
  entitlements: { sections: ['exchange_contracts'] },
  package_records: { sections: ['package_records'] },
  company_bookings: { out: 'The bookings of the person\'s companies are rows of the organism\'s workspace they are in, and the step takes the bookers\' names out of them.' },
  name_bound_grants: { out: 'Approvals, accountant grants and agreements other people keep that name the person.' },
  code_invitation: { out: 'The organism\'s list of the keys it gave out is the organism\'s history.' },
  sent_invitations: { out: 'An invitation nobody has answered names the invited person and their address; it ends with the account that sent it.' },
  passkeys: { out: CREDENTIAL },
  sign_in_records: { out: 'A code key\'s sealed first password and agent keys are credentials, which never leave the node; the wrong passwords and codes are the node\'s own count for its sign-in lock.' },
  extensions: { sections: ['extensions_installed'] },
  install_reservations: { out: 'A reservation holds an install place for 120 seconds while an install runs; it is the node\'s count, and the installed extensions and cortexes are in their own sections.' },
  ext_instances: { sections: ['extension_instances'] },
  knowledge_links: { sections: ['knowledge_links'] },
  knowledge_reviews: { sections: ['knowledge_reviews'] },
});

const NO_WRITER = 'Nothing on the node writes this table any more; the cascade clears rows an older version left.';
const DERIVED = 'A count the node keeps beside rows the export carries in full; the export holds those rows.';

/**
 * For every table the account deletion's storage cascade deletes rows of (storage.deleteOwner: the
 * per-identity cascade, its helpers, and the `delete` rows of storage/erased-account-records.ts),
 * named as SQLite names it, the export sections that carry the person's rows, or why they stay out.
 * `agents.<field>` is a field of each agent's entry. `ecosystem_app_data` has one entry per outside app,
 * the removed ones included, with a list for each table that names it: the cascade runs for them too.
 * The PostgreSQL cascade deletes the same tables under its own names; check:storage-parity holds the two
 * cascades to each other.
 * test/unit/owner-export-erased-stores.test.ts reads every `DELETE FROM` of the SQLite cascade files and
 * fails on a table this list does not name.
 */
export const CASCADE_TABLES_IN_EXPORT: Readonly<Record<string, ErasureStepInExport>> = Object.freeze({
  // The account, its identities and agents.
  owners: { sections: ['owner'] },
  ghiis: { sections: ['ghii'] },
  agents: { sections: ['agents'] },
  agent_enrolment_grants: { out: `${CREDENTIAL} The cascade takes the ones the person opened as the operator, for another account's agents.` },
  // Memory and what the node keeps about it.
  memory: { sections: ['memories', 'agents.memories', 'ecosystem_app_data'] },
  memory_history: { sections: ['memory_history', 'ecosystem_app_data'] },
  memory_totals: { sections: ['memory_totals'] },
  memory_write_tally: { sections: ['memory_hands'] },
  memory_family_tally: { out: `${DERIVED} The family tally is memory_hands summed by key family.` },
  value_keys: { sections: ['value_signals'] },
  value_daily: { sections: ['value_daily'] },
  data_daily: { sections: ['data_daily'] },
  storage_files: { sections: ['storage_files', 'agents.storage_files', 'ecosystem_app_data'] },
  content_labels: { sections: ['content_labels'] },
  classification_audit: { sections: ['classification_audit'] },
  knowledge_links: { sections: ['knowledge_links'] },
  sharing_groups: { sections: ['sharing_groups'] },
  group_shares: { sections: ['group_shares'] },
  // Work, money, boards, consents, flags.
  actions: { sections: ['actions_published', 'ecosystem_app_data'] },
  wallet_transactions: { sections: ['ghii_transactions', 'agents.transactions'] },
  boards: { sections: ['boards_owned', 'ecosystem_app_data'] },
  board_posts: { sections: ['ghii_board_posts', 'agents.board_posts', 'ecosystem_app_data'] },
  board_subscriptions: { sections: ['ghii_board_subscriptions', 'agents.board_subscriptions'] },
  consents: { sections: ['ghii_consents_granted', 'agents.consents_granted', 'ecosystem_app_data'] },
  consent_audit: { sections: ['ghii_consent_audit', 'agents.consent_audit'] },
  flags: { sections: ['ghii_flags_filed', 'agents.flags_filed'] },
  escrow_holds: { out: NO_WRITER },
  listings: { out: NO_WRITER },
  purchases: { out: NO_WRITER },
  // The agents' own records.
  agent_tasks: { sections: ['agent_tasks'] },
  agent_task_events: { sections: ['agent_tasks'] },
  agent_directives: { sections: ['agents.directives'] },
  agent_activity: { sections: ['agents.activity'] },
  agent_messages: { sections: ['agents.messages'] },
  telemetry_events: { out: `${NO_WRITER} Telemetry is counted in agent_activity, which is agents.activity.` },
  webhook_delivery_log: { sections: ['agents.webhook_deliveries'] },
  agent_onboarding: { sections: ['agents.onboarding'] },
  owner_agent_defaults: { sections: ['agent_defaults'] },
  agent_usage_event: { sections: ['ai_usage_events'] },
  agent_usage_event_archive: { sections: ['ai_usage_events'] },
  agent_usage_daily: { sections: ['ai_usage_daily'] },
  ai_decisions: { sections: ['ai_decisions'] },
  // Outside accounts and the apps and components the person connected or installed.
  connections: { sections: ['connections', 'ecosystem_app_data'] },
  connection_delegations: { sections: ['connection_delegations'] },
  publish_attempts: { sections: ['publish_history'] },
  publish_metrics: { sections: ['publish_history'] },
  ecosystem_apps: { sections: ['ecosystem_apps'] },
  eco_automation_recipes: { sections: ['ecosystem_recipes'] },
  cortex_extensions: { sections: ['cortexes_installed'] },
  cortex_lib_files: { out: 'The code of an installed cortex, served by the cortex\'s own endpoint; cortexes_installed names it.' },
  component_versions: { out: 'The registry\'s version record of an installed component, which belongs to the component; cortexes_installed names it.' },
  dependency_edges: { out: 'The registry\'s dependency graph of installed components.' },
  schemas: { out: 'The schema locks an installed cortex set on keys; they belong to the component and go with it.' },
  account_schema_locks: { sections: ['structure_locks'] },
  oauth_approvals: { sections: ['oauth_approvals'] },
  // The personal node, notifications, chats.
  personal_nodes: { sections: ['personal_node'] },
  mailbox_items: { sections: ['mailbox_items'] },
  notification_preferences: { sections: ['personal_node'] },
  personal_push_subscriptions: { sections: ['personal_push_subscriptions'] },
  push_subscriptions: { sections: ['push_subscription'] },
  chat_instances: { sections: ['chat_instances'] },
  // The storage rule list's `delete` rows (storage/erased-account-records.ts).
  usage_calls: { sections: ['usage_calls'] },
  usage_calls_archive: { sections: ['usage_calls'] },
  usage_rollup: { out: `${DERIVED} The rollup sums usage_calls for the usage pages.` },
  account_events: { sections: ['account_events'] },
  account_events_archive: { sections: ['account_events'] },
  finance_quotes: { sections: ['quotes'] },
  company_smtp: { sections: ['companies'] },
  outbound_contacts: { sections: ['outbound_contacts'] },
  outbound_messages: { sections: ['outbound_messages'] },
  contact_consents: { sections: ['contacts'] },
  direct_messages: { sections: ['message_threads'] },
  package_instances: { sections: ['package_instances'] },
  // The person's name in other people's records (storage/erased-names.ts).
  pending_approvals: { sections: ['organism_pending_approvals'] },
  direct_message_reactions: { out: 'A mark on a message; the message itself is in the export.' },
  // Credentials and secrets.
  secrets: { out: CREDENTIAL },
  provider_clients: { out: CREDENTIAL },
  oauth_refresh_tokens: { out: CREDENTIAL },
  otks: { out: CREDENTIAL },
  sessions: { out: CREDENTIAL },
  personal_access_tokens: { out: CREDENTIAL },
  app_grants: { out: 'An app grant is the credential an app holds to act for the person; the apps they took are in app_purchases.' },
  eco_auth: { out: CREDENTIAL },
  email_verifications: { out: 'A verification code: a credential.' },
  revoked_tokens: { out: 'The node\'s list of revoked token ids, which keeps them refused.' },
});
