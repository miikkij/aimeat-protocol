/**
 * @file erased-account-records.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The identity columns an account erasure decides by one list (ERASED_ACCOUNT_RECORDS), and
 *   what each one gets: the row is deleted with the account, or it stays for somebody else and names the erased
 *   person by the erasure's pseudonym (erased-party.ts). Both storage providers run this one list from
 *   their owner cascade, so the rule cannot drift between them.
 *
 *   WHY. A deleted username is released for reuse (decision 2026-08-10). A row that kept `name@node`
 *   in one of these columns belonged to whoever registered the name next: the inbox, the usage
 *   history, the company and its books, a mail server password, the packages installed. The columns
 *   were listed in security/storage-owner-relations.json with the decision "required" since
 *   2026-09-27 (QA audit 2026-10-14, K3; findings P3-02 and F15-01).
 *
 *   THE RULE. A row that is only this person's own is deleted: their mailbox copies, usage meters,
 *   account events, contact permissions, outbound lists and messages, their mail server credential and
 *   their package installations. A row somebody else still needs, or that the law keeps, stays and
 *   names the person by the pseudonym: bookkeeping (invoices, vouchers, fiscal years, number series)
 *   and the company it belongs to, which accounting law keeps for years after the account; and the
 *   attribution on things that outlive their author (an organism, a shared conversation, a workspace
 *   row, a shared MCP server, a sign-in connection, a published package, a review or discussion, a
 *   component version, a publish attempt, a realtime room, a subdomain site, who sent a mail for
 *   somebody else's company, who archived or deleted somebody else's record, who invited a member).
 *   Pseudonymised rows are
 *   no longer readable through the name, so the next holder of the name inherits none of them.
 *
 *   One pseudonym value per identity of the person (`<pseudonym>`, `<pseudonym>.1`, …), as the
 *   classification audit does, so two identities of one person cannot meet on a unique key such as
 *   FinanceVoucher (ownerGhii, fiscalYearId, voucherNumber).
 * @structure ErasedAccountRecordRule · ERASED_ACCOUNT_RECORDS · ERASED_ACCOUNT_CLEARED ·
 *   ERASED_COUNTERPARTY_TABLES · shareWithoutRecipient(row, ghii, pseudonym) · threadWithoutAccount(thread, name, ghiis) · erasedIdentities(name, ghiis, actors) ·
 *   RECEIVER_PRINCIPAL_COLUMNS · receiverPrincipalPatterns(name, ghiis)
 * @usage
 *   for (const rule of ERASED_ACCOUNT_RECORDS) { … rule.pg or rule.sqlite, rule.column, rule.action }
 * @version-history
 *   2027-01-02 — The receiver in another person's consents, the reader in their consent log, the sender in their
 *     agents' messages and mailbox, and the operator on prompts, templates, trusted issuers and other people's
 *     accounts, agents and apps, and who made a counted workspace record. Found by the register of data stores (security/data-stores.json).
 *   2026-12-30 — Who filled, withdrew or is in the log of another person's secret share (security review
 *     portion 98).
 *   v1.15.0 — 2026-12-26 — An enrolment grant an operator opened for another person's agents is deleted with
 *     the operator's account (security review portion 73).
 *   v1.15.0 — 2026-12-26 — ERASED_ACCOUNT_CLEARED: a gallery listing's edit that waits for an operator
 *     (security review portion 63).
 *   v1.14.0 — 2026-12-26 — Who registered a service integration (MSM), a data description (CSM) and each of
 *     its kept versions, pseudonymised (security review portion 65).
 *   v1.14.0 — 2026-12-26 — ERASED_ACCOUNT_CLEARED: a kept company loses its register checks and the names
 *     its statements disclose (security review portion 79).
 *   v1.13.0 — 2026-12-25 — The names on a gallery listing, its reviews and its discussions, and the owners an
 *     app fork names, pseudonymised (security review portion 60, F-3169997f0c, F-7102cb10bc).
 *   v1.13.0 — 2026-12-25 — Who archived an organism or a memory record, who deleted a memory record and who
 *     invited a member, pseudonymised (security review portion 59, C3).
 *   v1.12.0 — 2026-12-25 — ClassificationAudit.reader joins the list, so an agent removed before the account
 *     is found and pseudonymised there too; each owner cascade had a statement of its own for the
 *     identities that still had a record (security review portion 58, F-f6a955a43e).
 *   v1.11.0 — 2026-12-25 — ERASED_ACCOUNT_CLEARED: the kept text of a post on a channel the person
 *     disconnected before the erasure.
 *   v1.10.0 — 2026-12-25 — ERASED_ACCOUNT_CLEARED: the text of a waiting post (security review, decisions
 *     of portions 53 and 54).
 *   v1.9.0 — 2026-12-24 — OutboundMessage.sentBy, pseudonymised: a company's send log keeps the mail and
 *     not the name of the member who sent it (security review, item 51.3).
 *   v1.8.0 — 2026-12-23 — ERASED_COUNTERPARTY_TABLES: the usage rows of other accounts name the person by
 *     the pseudonym (security review portion 49).
 *   v1.7.0 — 2026-12-22 — threadWithoutAccount: the person and their agents leave the member lists and
 *     the invitations of every group thread, and the manager passes on (security review portion 32).
 *   v1.6.0 — 2026-12-06 — ERASED_ACCOUNT_CLEARED: a company that stays pseudonymised loses its own
 *     e-invoice account, the account's encrypted key and its signatories at the erasure.
 *   v1.5.0 — 2026-12-04 — An AIMEAT group's owner, its maker and who added a member, pseudonymised:
 *     the group stays for its members, and the next holder of the name does not own it.
 *   v1.4.0 — 2026-11-27 — Package.author, pseudonymised: the next holder of an account name is no
 *     longer the author of the erased person's packages (secaudit2026nov26).
 *   v1.3.0 — 2026-11-08 — The person's receiver principals (`receiver:<name>/<receiver>@<node>`), found
 *     in the row and classification-audit columns a receiver writes, are pseudonymised like the
 *     agents (RECEIVER_PRINCIPAL_COLUMNS, receiverPrincipalPatterns; secaudit2026nov08b round 15).
 *   v1.2.0 — 2026-10-25 — ReleasedComponentName.holder, pseudonymised: the next holder of an account
 *     name does not inherit the bare extension and cortex names the erased account released (owner
 *     namespaces wish, secaudit2026oct22).
 *   v1.1.0 — 2026-10-22 — WorkspaceRow.updatedBy and the three writer columns of WorkspaceRowRevision,
 *     pseudonymised like WorkspaceRow.createdBy (secaudit 2026-10, v80).
 *   v1.0.0 — 2026-10-14 — Initial: the 28 relations left "required" (QA audit 2026-10-14, K3).
 */

import { withoutMembers, type ThreadMembership } from '../utils/conversation-members.js';
import { isPartyIdentity } from './erased-party.js';

export interface ErasedAccountRecordRule {
  /** The table name on Postgres. */
  pg: string;
  /** The same table on SQLite. */
  sqlite: string;
  /** The identity column, the same name on both providers. */
  column: string;
  /** delete: the row goes with the account. pseudonymise: the row stays and names the erasure's pseudonym. */
  action: 'delete' | 'pseudonymise';
  /**
   * Words the node itself writes in this column and a person can have as an account name: they name no
   * account, so the rule leaves them. `erasure` marks a name an unfinished erasure keeps reserved
   * (services/account/erasure-reservation.ts), `external-ended` an account the node closed on its end day.
   */
  words?: readonly string[];
}

/** In the order security/storage-owner-relations.json lists them. */
export const ERASED_ACCOUNT_RECORDS: readonly ErasedAccountRecordRule[] = [
  // Attribution on a shared server, connection or workspace row: the thing belongs to a node or an organism.
  { pg: 'McpServer', sqlite: 'mcp_servers', column: 'createdBy', action: 'pseudonymise' },
  { pg: 'SsoConnection', sqlite: 'sso_connections', column: 'createdBy', action: 'pseudonymise' },
  { pg: 'WorkspaceRow', sqlite: 'workspace_rows', column: 'createdBy', action: 'pseudonymise' },
  // A row's last writer and its kept revisions name people the same way (secaudit 2026-10, v80).
  { pg: 'WorkspaceRow', sqlite: 'workspace_rows', column: 'updatedBy', action: 'pseudonymise' },
  { pg: 'WorkspaceRowRevision', sqlite: 'workspace_row_revisions', column: 'createdBy', action: 'pseudonymise' },
  { pg: 'WorkspaceRowRevision', sqlite: 'workspace_row_revisions', column: 'updatedBy', action: 'pseudonymise' },
  { pg: 'WorkspaceRowRevision', sqlite: 'workspace_row_revisions', column: 'replacedBy', action: 'pseudonymise' },
  // A move of somebody else's agents this person pressed as the operator: the connector may still spend it
  // for a few minutes, and nobody would answer for the move. The owner presses again.
  { pg: 'AgentEnrolmentGrant', sqlite: 'agent_enrolment_grants', column: 'createdBy', action: 'delete' },
  // Version and publication history.
  { pg: 'ComponentVersion', sqlite: 'component_versions', column: 'createdBy', action: 'pseudonymise' },
  // Only an attempt on somebody else's shared connection is left here: the attempts on the person's
  // own connections are deleted with those connections in the per-identity cascade (2026-12-11).
  { pg: 'PublishAttempt', sqlite: 'publish_attempts', column: 'publisher', action: 'pseudonymise' },
  // The account's own usage meters and account events.
  { pg: 'UsageCall', sqlite: 'usage_calls', column: 'ownerGhii', action: 'delete' },
  { pg: 'UsageCallArchive', sqlite: 'usage_calls_archive', column: 'ownerGhii', action: 'delete' },
  { pg: 'UsageRollup', sqlite: 'usage_rollup', column: 'ownerGhii', action: 'delete' },
  { pg: 'AccountEvent', sqlite: 'account_events', column: 'ownerGhii', action: 'delete' },
  { pg: 'AccountEventArchive', sqlite: 'account_events_archive', column: 'ownerGhii', action: 'delete' },
  // Bookkeeping, which accounting law keeps: it stays, without the name.
  { pg: 'FinanceInvoice', sqlite: 'finance_invoices', column: 'ownerGhii', action: 'pseudonymise' },
  { pg: 'FinanceVoucher', sqlite: 'finance_vouchers', column: 'ownerGhii', action: 'pseudonymise' },
  { pg: 'FinanceFiscalYear', sqlite: 'finance_fiscal_years', column: 'ownerGhii', action: 'pseudonymise' },
  { pg: 'FinanceCounter', sqlite: 'finance_counters', column: 'ownerGhii', action: 'pseudonymise' },
  { pg: 'Company', sqlite: 'companies', column: 'ownerGhii', action: 'pseudonymise' },
  // Sales quotes: no bookkeeping duty keeps them, and each holds a customer's name and email address.
  { pg: 'FinanceQuote', sqlite: 'finance_quotes', column: 'ownerGhii', action: 'delete' },
  // A live mail credential, and the person's outbound contacts and messages.
  { pg: 'CompanySmtp', sqlite: 'company_smtp', column: 'ownerGhii', action: 'delete' },
  { pg: 'OutboundContact', sqlite: 'outbound_contacts', column: 'ownerGhii', action: 'delete' },
  { pg: 'OutboundMessage', sqlite: 'outbound_messages', column: 'ownerGhii', action: 'delete' },
  // The person's own rows are gone by now. What is left is the send log of a company they sent for:
  // the row is that company's record of its mail and stays, without who sent it.
  { pg: 'OutboundMessage', sqlite: 'outbound_messages', column: 'sentBy', action: 'pseudonymise' },
  // The person's mailbox copies and contact permissions. The other side keeps its own copy, and loses
  // its acceptance of the person (eraseAcceptances in both providers).
  { pg: 'ContactConsent', sqlite: 'contact_consents', column: 'ownerGhii', action: 'delete' },
  { pg: 'DirectMessage', sqlite: 'direct_messages', column: 'ownerGhii', action: 'delete' },
  // Things that outlive their creator or author.
  { pg: 'Conversation', sqlite: 'conversations', column: 'createdBy', action: 'pseudonymise' },
  { pg: 'Organism', sqlite: 'organisms', column: 'createdBy', action: 'pseudonymise' },
  { pg: 'Package', sqlite: 'packages', column: 'authorGhii', action: 'pseudonymise' },
  // The bare author name beside it, which every decision on a package compares with the caller's
  // account name: reading a private one, a new version, status, grants, price, sales and refunds
  // (secaudit2026nov26). packageGroupId keeps the name as text: it is the group's address on other
  // nodes, and nothing reads authorship from it.
  { pg: 'Package', sqlite: 'packages', column: 'author', action: 'pseudonymise' },
  { pg: 'TemplateDiscussion', sqlite: 'template_discussions', column: 'authorGhii', action: 'pseudonymise' },
  { pg: 'TemplateReview', sqlite: 'template_reviews', column: 'authorGhii', action: 'pseudonymise' },
  // The bare name beside it, and the gallery listing the person published: routes/templates.ts lets the
  // account whose name is `publishedBy` edit and delete the listing (security review portion 60).
  { pg: 'TemplateDiscussion', sqlite: 'template_discussions', column: 'authorName', action: 'pseudonymise' },
  { pg: 'TemplateReview', sqlite: 'template_reviews', column: 'authorName', action: 'pseudonymise' },
  { pg: 'TemplateListing', sqlite: 'template_listings', column: 'packageAuthor', action: 'pseudonymise' },
  { pg: 'TemplateListing', sqlite: 'template_listings', column: 'publishedBy', action: 'pseudonymise' },
  { pg: 'TemplateListing', sqlite: 'template_listings', column: 'publishedByGhii', action: 'pseudonymise' },
  { pg: 'TemplateListing', sqlite: 'template_listings', column: 'proposedBy', action: 'pseudonymise' },
  { pg: 'TemplateListing', sqlite: 'template_listings', column: 'reviewedBy', action: 'pseudonymise' },
  // A fork's record stays for the app at its other end, without the name of the person who left.
  { pg: 'AppFork', sqlite: 'app_forks', column: 'sourceOwnerGaii', action: 'pseudonymise' },
  { pg: 'AppFork', sqlite: 'app_forks', column: 'sourceOwnerName', action: 'pseudonymise' },
  { pg: 'AppFork', sqlite: 'app_forks', column: 'childOwnerGaii', action: 'pseudonymise' },
  { pg: 'AppFork', sqlite: 'app_forks', column: 'childOwnerName', action: 'pseudonymise' },
  { pg: 'AppFork', sqlite: 'app_forks', column: 'forkedByGaii', action: 'pseudonymise' },
  // An AIMEAT group outlives its owner: its members keep the packages distributed to them
  // (services/packages/distribution/), and only an operator changes the group after the erasure.
  { pg: 'PackageDistributionGroup', sqlite: 'package_distribution_groups', column: 'ownerRef', action: 'pseudonymise' },
  { pg: 'PackageDistributionGroup', sqlite: 'package_distribution_groups', column: 'createdBy', action: 'pseudonymise' },
  { pg: 'PackageDistributionMember', sqlite: 'package_distribution_members', column: 'addedBy', action: 'pseudonymise' },
  // A service integration (MSM), a data description (CSM) and its kept versions stay for the others who use
  // them. The bare name is the registering account, which services/csm/readers.ts isRegisteringAccount
  // compares with the caller's: no account equals a pseudonym, so only the operator changes the row.
  { pg: 'Msm', sqlite: 'msms', column: 'registeredBy', action: 'pseudonymise' },
  { pg: 'Csm', sqlite: 'csms', column: 'registeredBy', action: 'pseudonymise' },
  { pg: 'CsmVersion', sqlite: 'csm_versions', column: 'registeredBy', action: 'pseudonymise' },
  // An installation is the account's own.
  { pg: 'PackageInstance', sqlite: 'package_instances', column: 'ownerGhii', action: 'delete' },
  // Shared published resources: the creator's identity must not pass to the next holder of the name.
  { pg: 'RealtimeRoom', sqlite: 'realtime_rooms', column: 'createdBy', action: 'pseudonymise' },
  { pg: 'SubdomainSite', sqlite: 'subdomain_sites', column: 'createdBy', action: 'pseudonymise' },
  // A released bare extension or cortex name: only its holder reinstalls under it, so the next holder
  // of the account name must not inherit it (services/component-address/address.ts).
  { pg: 'ReleasedComponentName', sqlite: 'released_component_names', column: 'holder', action: 'pseudonymise' },
  // The person, their agents and apps as the reader of somebody else's classified content: the row is the
  // content owner's record and stays (secaudit 2026-10, STO-1). One value per identity, so two of them
  // cannot meet on the audit's unique address.
  { pg: 'ClassificationAudit', sqlite: 'classification_audit', column: 'reader', action: 'pseudonymise' },
  // Who archived, deleted or invited, on a record of another person or an organism. The record stays, and no
  // right is read from the column, but the next holder of the name would be shown as that person.
  { pg: 'Organism', sqlite: 'organisms', column: 'archivedBy', action: 'pseudonymise' },
  { pg: 'OrganismMembership', sqlite: 'organism_memberships', column: 'invitedBy', action: 'pseudonymise' },
  { pg: 'Memory', sqlite: 'memory', column: 'archivedBy', action: 'pseudonymise' },
  { pg: 'Memory', sqlite: 'memory', column: 'deletedBy', action: 'pseudonymise' },
  // Who filled or withdrew another person's secret share, and who is in its log. The share and its log are
  // the maker's; the person's own shares are deleted before this (deleteSecretSharesByOwner, which also
  // takes the person out of the recipients another maker named).
  { pg: 'SecretShare', sqlite: 'secret_shares', column: 'depositedBy', action: 'pseudonymise' },
  { pg: 'SecretShare', sqlite: 'secret_shares', column: 'revokedBy', action: 'pseudonymise' },
  { pg: 'SecretShareEvent', sqlite: 'secret_share_events', column: 'actor', action: 'pseudonymise' },
  { pg: 'SecretShareEvent', sqlite: 'secret_share_events', column: 'onBehalfOf', action: 'pseudonymise' },
  // Whom another person gave a consent, and who read that person's data under one. The consent was revoked
  // before this (clearGrantsToIdentity), and both rows are the giver's record of their own data.
  { pg: 'Consent', sqlite: 'consents', column: 'recipient', action: 'pseudonymise' },
  { pg: 'ConsentAudit', sqlite: 'consent_audit', column: 'accessorGaii', action: 'pseudonymise' },
  // Who wrote to another person's agent, or sent something into another person's mailbox.
  { pg: 'AgentMessage', sqlite: 'agent_messages', column: 'senderGaii', action: 'pseudonymise' },
  { pg: 'MailboxItem', sqlite: 'mailbox_items', column: 'fromGaii', action: 'pseudonymise' },
  // Who made a record of an organism's workspace, in the use counts of that record, which has no owner there.
  { pg: 'ValueKey', sqlite: 'value_keys', column: 'producer', action: 'pseudonymise' },
  // What an operator did on the node and to other people's accounts, agents and apps. The act stands.
  { pg: 'SystemPrompt', sqlite: 'system_prompts', column: 'updatedBy', action: 'pseudonymise' },
  { pg: 'SystemPromptVersion', sqlite: 'system_prompt_versions', column: 'changedBy', action: 'pseudonymise' },
  { pg: 'NotificationTemplate', sqlite: 'notification_templates', column: 'updatedBy', action: 'pseudonymise' },
  { pg: 'TrustedIssuer', sqlite: 'trusted_issuers', column: 'addedBy', action: 'pseudonymise' },
  { pg: 'Owner', sqlite: 'owners', column: 'disabledBy', action: 'pseudonymise', words: ['erasure', 'external-ended'] },
  { pg: 'Owner', sqlite: 'owners', column: 'readOnlyBy', action: 'pseudonymise' },
  { pg: 'Agent', sqlite: 'agents', column: 'stoppedBy', action: 'pseudonymise' },
  { pg: 'App', sqlite: 'apps', column: 'operatorHiddenBy', action: 'pseudonymise' },
  { pg: 'App', sqlite: 'apps', column: 'operatorSeoBlockedBy', action: 'pseudonymise' },
];

/**
 * Columns emptied on a row that stays pseudonymised, before its identity column takes the pseudonym:
 * what the row keeps for its duty (a company stays for the bookkeeping that names it) does not include
 * a live credential or other people's names. A company's own e-invoice account and its encrypted key
 * are a credential, as the company's mail server is (CompanySmtp is deleted above); its signatories
 * are named people, and its verification keeps the names each statement discloses. Both providers apply
 * these in the erasure's own statements.
 */
export const ERASED_ACCOUNT_CLEARED: readonly { pg: string; sqlite: string; column: string; clear: readonly string[] }[] = [
  { pg: 'Company', sqlite: 'companies', column: 'ownerGhii', clear: ['einvoiceAccountId', 'einvoiceAccountKeyEnc', 'signatories', 'verification'] },
  // The text of a post the person had waiting on somebody else's channel. The attempt stays in that
  // channel's history; without the post and without its maker it is never sent (waiting-send.ts).
  // `caption` is the text of a post on the person's own channel. The attempts of a connected channel are
  // deleted with it; those of a channel the person disconnected earlier are still here.
  { pg: 'PublishAttempt', sqlite: 'publish_attempts', column: 'publisher', clear: ['post', 'caption'] },
  // A gallery listing stays with the text an operator approved; an edit that waits was never public.
  { pg: 'TemplateListing', sqlite: 'template_listings', column: 'publishedBy', clear: ['proposedEdit'] },
];

/**
 * The usage tables whose rows of OTHER accounts name the person as the counterparty: the seller of a
 * call somebody else made, or the account an operator read. The row belongs to the caller and stays; the
 * counterparty takes the pseudonym, because a provider's report selects on it and would give the erased
 * person's sales to the next holder of the name. `meta`: the table also keeps the account an operator
 * read as `meta.inspected`. One statement per table, because no index serves the column. `consumerGhii`
 * is not here: that decision is in security/storage-owner-relations.json.
 */
export const ERASED_COUNTERPARTY_TABLES: ReadonlyArray<{ pg: string; sqlite: string; meta: boolean }> = [
  { pg: 'UsageCall', sqlite: 'usage_calls', meta: true },
  { pg: 'UsageCallArchive', sqlite: 'usage_calls_archive', meta: true },
  { pg: 'UsageRollup', sqlite: 'usage_rollup', meta: false },
];

/**
 * Another person's secret share after the erasure of one of its recipients, as the two JSON texts the row
 * stores: the recipients name the pseudonym, and the content key wrapped for the person's browsers goes,
 * because the browsers' own keys go with the account. Null when the row does not name the person.
 */
export function shareWithoutRecipient(row: { recipients: string; e2eKeys: string | null }, ghii: string, pseudonym: string): { recipients: string; e2eKeys: string | null } | null {
  const recipients = JSON.parse(row.recipients) as { people?: unknown };
  const keys = row.e2eKeys === null ? null : JSON.parse(row.e2eKeys) as unknown;
  const people = Array.isArray(recipients.people) ? recipients.people as unknown[] : [];
  const isTheirs = (k: unknown): boolean => (k as { ghii?: unknown } | null)?.ghii === ghii;
  if (!people.includes(ghii) && !(Array.isArray(keys) && keys.some(isTheirs))) return null;
  return {
    recipients: JSON.stringify({ ...recipients, people: people.map(p => (p === ghii ? pseudonym : p)) }),
    e2eKeys: Array.isArray(keys) ? JSON.stringify(keys.filter(k => !isTheirs(k))) : row.e2eKeys,
  };
}

/**
 * A group thread's member lists after the erasure, or null when neither names the person. The two
 * lists are JSON, so the column rules above do not reach them, and a name left in one made the next
 * holder of the name a member (security review portion 32, F-6630317ae2). The person and everything
 * acting for them leave, and the manager passes on as when a member leaves. A thread of a named address
 * keeps its opener, which the column rule then pseudonymises: its members are a role, and an opener is
 * nobody's successor. A thread nobody is left in loses its open invitations: nobody is there to join.
 * Both providers apply this before the column rules.
 */
export function threadWithoutAccount(
  thread: ThreadMembership & { alias?: string }, name: string, ghiis: string[],
): Required<ThreadMembership> | null {
  const goes = (identity: string) => isPartyIdentity(identity, name, ghiis);
  if (![...thread.participants, ...(thread.invited ?? [])].some(goes)) return null;
  const left = withoutMembers(thread, goes);
  return {
    participants: left.participants,
    invited: left.participants.length ? left.invited : [],
    createdBy: thread.alias ? thread.createdBy : left.createdBy,
  };
}

/**
 * Every value one of these columns may hold for the person, each with the pseudonym it becomes: the
 * bare name, each GHII, and each agent or ecosystem app acting for them. The first identity takes the
 * pseudonym itself and every other one `<pseudonym>.<n>`.
 */
export function erasedIdentities(name: string, ghiis: string[], actors: string[], pseudonym: string): Array<{ identity: string; replacement: string }> {
  return [...new Set([...ghiis, name, ...actors])].map((identity, i) => ({ identity, replacement: i ? `${pseudonym}.${i}` : pseudonym }));
}

/**
 * The columns a receiver of the person writes its principal into (`receiver:<name>/<receiver>@<node>`,
 * services/receivers/contract.ts receiverPrincipalOf): the rows it appends to a row space and their
 * kept revisions (services/receivers/receive.ts runSpace), and the classification audit of what it
 * read back (it reads as its principal). A receiver is a service record that the erasure removes, and
 * one deleted before the account left its rows as well, so the values are found in these columns,
 * not in a table of receivers. The principal holds the bare account name, which is released for reuse,
 * so a later account's receiver of the same name had the same principal and took the rows as its own
 * (secaudit2026nov08b round 15, receiver-principal-not-pseudonymised).
 */
export const RECEIVER_PRINCIPAL_COLUMNS: ReadonlyArray<Pick<ErasedAccountRecordRule, 'pg' | 'sqlite' | 'column'>> = [
  { pg: 'WorkspaceRow', sqlite: 'workspace_rows', column: 'createdBy' },
  { pg: 'WorkspaceRow', sqlite: 'workspace_rows', column: 'updatedBy' },
  { pg: 'WorkspaceRowRevision', sqlite: 'workspace_row_revisions', column: 'createdBy' },
  { pg: 'WorkspaceRowRevision', sqlite: 'workspace_row_revisions', column: 'updatedBy' },
  { pg: 'WorkspaceRowRevision', sqlite: 'workspace_row_revisions', column: 'replacedBy' },
  { pg: 'ClassificationAudit', sqlite: 'classification_audit', column: 'reader' },
];

/** LIKE has its own wildcards. A stored identity must match itself and nothing wider. */
function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, m => `\\${m}`);
}

/**
 * LIKE patterns, escaped with a backslash, for every receiver principal of the person:
 * `receiver:<name>/<any receiver>@<node>` for the node of each GHII. An account name holds no '/', so
 * the pattern cannot reach another account's receivers.
 */
export function receiverPrincipalPatterns(name: string, ghiis: string[]): string[] {
  const nodes = [...new Set(ghiis.map(g => g.slice(g.lastIndexOf('@') + 1)).filter(Boolean))];
  return nodes.map(node => `receiver:${escapeLike(name)}/%@${escapeLike(node)}`);
}
