/**
 * @file src/storage/rows-left.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where rows can stand that an older account erasure left under the account's name, and how
 *   they are counted by name. The start step services/owner/rows-left-once.ts reads the counts; both
 *   providers run the reads (repos/rows-left.ts, methods/rows-left.ts). Nothing here changes a row.
 *
 *   ONE LIST. The columns come from what an erasure decides (erased-account-records.ts), so a rule added
 *   there is read here too. This file adds only what the list does not say: the time each row was
 *   written, which tells a row of an earlier holder of a name from a row of the account that has it now.
 *   test/unit/account-records-erasure.test.ts refuses a rule with neither a time nor a reason.
 *
 *   WHAT NAMES AN ACCOUNT. A full identity of this node (`name@node`, an agent, an app or a receiver of
 *   it); the bare name in the registrant of an MSM or a CSM, which only an account of this node can be;
 *   the source and the publisher in the data of an app; and the seller in the coordinate of a call whose seller
 *   takes an erasure's pseudonym already. A bare name anywhere else can be another node's account or a
 *   word: those places (FOLLOWS) are read only for names that are known from an erasure or another place.
 * @structure RowTime · timeOf(table, column) · isUntimed(column) · LeftRowPart · LEFT_ROW_PARTS · LeftRowsInput ·
 *   LeftRowsPage · LeftRows · LeftRowGroup · foldLeftRows() · eventAccounts()
 * @usage for (const { id } of LEFT_ROW_PARTS) { const page = await storage.countLeftRows({ nodeId, part: id, … }); }
 * @version-history
 *   2027-01-02 — The names in other people's consents, consent logs, agent messages and mailboxes, and an
 *     operator's name on what they changed: their times, and PARTS_OF_2027_01 for the nodes that ran the step before.
 *   2026-12-30 — When a secret share was filled or withdrawn, and each event of its log (security review portion 98).
 *   v1.1.0 — 2026-12-30 — The coordinate of a loaded skill names an account too.
 *   v1.0.0 — 2026-12-26 — Initial (rows of older erasures; Jouni, 2026-12-26).
 */
import { ACCOUNT_COORDINATES } from '../utils/coordinate-kinds.js';
import { validateOwnerName } from '../utils/gaii.js';
import { ERASED_ACCOUNT_RECORDS, ERASED_COUNTERPARTY_TABLES } from './erased-account-records.js';
import { erasedNames } from './erased-names.js';
import { ERASED_PARTY_PREFIX } from './erased-party.js';
import { APP_USAGE_TABLES, EVENT_TABLES, SELLER_USAGE_TABLES, eventWithoutParty, type EventNames } from './erased-seller-names.js';
import { DOER_COLUMNS, accountNamed } from './names-left.js';

/** The column that says when a row was written. SQLite keeps every time as text; `as` says what PostgreSQL has. */
export interface RowTime { column: string; as: 'text' | 'timestamp' | 'bucket' }
const text = (column: string): RowTime => ({ column, as: 'text' });
const stamp = (column: string): RowTime => ({ column, as: 'timestamp' });

/** By table, and by `table.column` where one column of a table has a time of its own. */
const TIMES: Readonly<Record<string, RowTime>> = {
  McpServer: text('createdAt'), SsoConnection: stamp('createdAt'),
  WorkspaceRow: text('createdAt'), 'WorkspaceRow.updatedBy': text('updatedAt'),
  WorkspaceRowRevision: text('createdAt'), 'WorkspaceRowRevision.updatedBy': text('updatedAt'), 'WorkspaceRowRevision.replacedBy': text('replacedAt'),
  ComponentVersion: stamp('createdAt'), PublishAttempt: text('createdAt'),
  UsageCall: text('ts'), UsageCallArchive: text('ts'), UsageRollup: { column: 'bucket', as: 'bucket' },
  AgentUsageEvent: text('ts'), AgentUsageEventArchive: text('ts'), AgentEnrolmentGrant: text('createdAt'),
  AccountEvent: text('at'), AccountEventArchive: text('at'),
  FinanceInvoice: text('createdAt'), FinanceVoucher: text('createdAt'), FinanceFiscalYear: text('createdAt'), FinanceQuote: text('createdAt'),
  // What its holder edits counts from the last edit, so nothing the current holder has worked on is older.
  Company: text('createdAt'), CompanySmtp: text('updatedAt'), OutboundContact: text('updatedAt'), ContactConsent: stamp('updatedAt'),
  OutboundMessage: text('createdAt'), DirectMessage: stamp('createdAt'), Conversation: stamp('createdAt'), Organism: stamp('createdAt'),
  Package: stamp('createdAt'), PackageInstance: stamp('installedAt'),
  TemplateDiscussion: stamp('createdAt'), TemplateReview: stamp('createdAt'), TemplateListing: stamp('createdAt'),
  'TemplateListing.proposedBy': stamp('proposedAt'), 'TemplateListing.reviewedBy': stamp('reviewedAt'),
  AppFork: stamp('forkedAt'), AppDraft: stamp('updatedAt'),
  PackageDistributionGroup: text('createdAt'), PackageDistributionMember: text('addedAt'),
  Msm: stamp('registeredAt'), Csm: stamp('registeredAt'), CsmVersion: stamp('createdAt'),
  RealtimeRoom: stamp('createdAt'), SubdomainSite: stamp('createdAt'), ReleasedComponentName: stamp('releasedAt'), ClassificationAudit: text('lastAt'),
  'SecretShare.depositedBy': text('depositedAt'), 'SecretShare.revokedBy': text('revokedAt'), SecretShareEvent: text('at'),
  Consent: stamp('grantedAt'), ConsentAudit: stamp('timestamp'), AgentMessage: stamp('createdAt'), MailboxItem: stamp('createdAt'), ValueKey: stamp('producedAt'),
  SystemPrompt: stamp('updatedAt'), SystemPromptVersion: stamp('changedAt'), NotificationTemplate: stamp('updatedAt'), TrustedIssuer: stamp('createdAt'),
  'Owner.disabledBy': stamp('disabledAt'), 'Owner.readOnlyBy': stamp('readOnlyAt'), 'Agent.stoppedBy': text('stoppedAt'),
  'App.operatorHiddenBy': stamp('operatorHiddenAt'), 'App.operatorSeoBlockedBy': stamp('operatorSeoBlockedAt'),
};

/**
 * The columns of the erasure's list that have no time here, so the operator's decision leaves them. A
 * number series has none, and going on with the next number repeats no invoice number. Who archived,
 * deleted or invited is settled with the names in other people's records (names-left.ts).
 */
export const isUntimed = (column: string): boolean => column === 'FinanceCounter.ownerGhii' || DOER_COLUMNS.some(c => `${c.pg}.${c.column}` === column);

/** When a row was written that names an identity in this column, or null when the column is untimed. */
export function timeOf(table: string, column: string): RowTime | null {
  const key = `${table}.${column}`;
  return isUntimed(key) ? null : TIMES[key] ?? TIMES[table] ?? null;
}

/** The columns that hold only a bare name, each beside a column with the full identity. */
const BARE_BESIDE_FULL = new Set([
  'Package.author', 'TemplateDiscussion.authorName', 'TemplateReview.authorName', 'TemplateListing.packageAuthor', 'TemplateListing.publishedBy',
  'AppFork.sourceOwnerName', 'AppFork.childOwnerName',
]);
/** The columns where a bare name is an account of this node. */
const BARE_IS_OURS = new Set([
  'Msm.registeredBy', 'Csm.registeredBy', 'CsmVersion.registeredBy', 'NotificationTemplate.updatedBy', 'TrustedIssuer.addedBy',
  'App.operatorHiddenBy', 'App.operatorSeoBlockedBy',
]);

export interface LeftRowPart {
  id: string;
  pg: string;
  sqlite: string;
  column: string;
  at: RowTime;
  /** What the column holds, so how an account is read from it. */
  holds: 'identity' | 'registrant' | 'coordinate' | 'app' | 'source' | 'event';
  /** The rows in the operator's words. */
  word: string;
}

/** The rows of each table in the operator's words; anything else is 'other records'. */
const WORDS: Readonly<Record<string, string>> = {
  DirectMessage: 'messages', Conversation: 'group threads', ContactConsent: 'contact permissions', OutboundContact: 'contacts', OutboundMessage: 'sent mails',
  FinanceInvoice: 'invoices', FinanceQuote: 'quotes', FinanceVoucher: 'vouchers', FinanceFiscalYear: 'fiscal years', Company: 'companies', CompanySmtp: 'mail servers',
  UsageCall: 'usage rows', UsageCallArchive: 'usage rows', UsageRollup: 'usage rows', AgentUsageEvent: 'usage rows', AgentUsageEventArchive: 'usage rows',
  AccountEvent: 'account events', AccountEventArchive: 'account events', AppDraft: 'app drafts', App: 'copies of apps', AppFork: 'copies of apps',
  Package: 'packages', PackageInstance: 'installed packages', WorkspaceRow: 'workspace rows', WorkspaceRowRevision: 'workspace rows',
  Consent: 'consents of other people', ConsentAudit: 'consents of other people', AgentMessage: 'messages to other people\'s agents', MailboxItem: 'mailbox items of other people', ValueKey: 'use counts of workspace records',
  Owner: 'limits set on other accounts', Agent: 'agents stopped', 'App.operatorHiddenBy': 'apps hidden', 'App.operatorSeoBlockedBy': 'apps kept out of search',
};
const wordOf = (table: string, column: string): string => WORDS[`${table}.${column}`] ?? WORDS[table] ?? 'other records';

const part = (table: { pg: string; sqlite: string }, column: string, holds: LeftRowPart['holds'], at = timeOf(table.pg, column)): LeftRowPart[] =>
  (at ? [{ id: `${table.pg}.${column}`, pg: table.pg, sqlite: table.sqlite, column, at, holds, word: wordOf(table.pg, column) }] : []);

/** The places whose value alone says that it names an account of this node. */
const NAMING: readonly LeftRowPart[] = [
  ...ERASED_ACCOUNT_RECORDS.filter(r => !BARE_BESIDE_FULL.has(`${r.pg}.${r.column}`))
    .flatMap(r => part(r, r.column, BARE_IS_OURS.has(`${r.pg}.${r.column}`) ? 'registrant' : 'identity')),
  ...ERASED_COUNTERPARTY_TABLES.flatMap(t => part(t, 'counterpartyGhii', 'identity')),
  ...SELLER_USAGE_TABLES.flatMap(t => part(t, 'coordinate', 'coordinate')),
  ...part({ pg: 'AppDraft', sqlite: 'app_drafts' }, 'ownerGaii', 'identity'),
  ...part({ pg: 'App', sqlite: 'apps' }, 'manifest', 'source', stamp('createdAt')),
];

/** The places read only for names known from elsewhere: a bare name in them can be a word. */
const FOLLOWS: readonly LeftRowPart[] = [
  ...[...SELLER_USAGE_TABLES, ...APP_USAGE_TABLES].flatMap(t => part(t, 'appId', 'app')),
  ...EVENT_TABLES.flatMap(t => part(t, 'data', 'event')),
];

/** Every place, in the order they are read: the ones that need known names last. */
export const LEFT_ROW_PARTS: readonly LeftRowPart[] = [...NAMING, ...FOLLOWS];

/**
 * The places added to the erasure's list after the first version of the start step (2026-12-26). A node that
 * ran the step then has not read them, so the step reads these once more on their own. A rule added to
 * ERASED_ACCOUNT_RECORDS later needs a list and a round of its own (rows-left-once.ts ROUNDS).
 */
export const PARTS_OF_2027_01: ReadonlySet<string> = new Set([
  'SecretShare.depositedBy', 'SecretShare.revokedBy', 'SecretShareEvent.actor', 'SecretShareEvent.onBehalfOf',
  'Consent.recipient', 'ConsentAudit.accessorGaii', 'AgentMessage.senderGaii', 'MailboxItem.fromGaii', 'ValueKey.producer',
  'SystemPrompt.updatedBy', 'SystemPromptVersion.changedBy', 'NotificationTemplate.updatedBy', 'TrustedIssuer.addedBy',
  'Owner.disabledBy', 'Owner.readOnlyBy', 'Agent.stoppedBy', 'App.operatorHiddenBy', 'App.operatorSeoBlockedBy',
]);

/** Whether a part answers only for the names it is asked about. */
export const needsNames = (p: LeftRowPart): boolean => p.holds === 'app' || p.holds === 'event';

export interface LeftRowsInput {
  nodeId: string;
  /** The id of one of LEFT_ROW_PARTS. */
  part: string;
  /** Only these account names; null for every one, which a part of FOLLOWS does not take. */
  names: readonly string[] | null;
  /** Only rows written before this time (ISO); null for every row. */
  before: string | null;
  /** Where the page before ended, as it answered in `next`; null for the first page. */
  after: string | null;
}

/** The rows of one name in one part. The times are ISO, null where no row has a readable one. */
export interface LeftRows { name: string; rows: number; oldest: string | null; newest: string | null }

export interface LeftRowsPage { rows: LeftRows[]; next: string | null }

/** One stored value with its rows, as a provider reads it. */
export interface LeftRowGroup { v: unknown; n: number | string; oldest: string | Date | null; newest: string | Date | null }

const KINDS = ACCOUNT_COORDINATES;
const valid = (name: string | undefined): string | null => (name && validateOwnerName(name) === null ? name : null);

/** The account a stored value names, or null. */
function accountIn(p: LeftRowPart, value: unknown, nodeId: string): string | null {
  if (typeof value !== 'string' || value.startsWith(ERASED_PARTY_PREFIX)) return null;
  if (p.holds === 'coordinate') {
    const kind = KINDS.find(k => value.startsWith(k));
    return kind ? valid(value.slice(kind.length).split('/', 1)[0]) : null;
  }
  if (p.holds === 'app') return value.includes('/') ? valid(value.split('/', 1)[0]) : null;
  // A copy names its source as a bare account, its publisher as an identity, and a publishing app as `<account>/<file>`.
  if (p.holds === 'source' && !value.includes('@')) return valid(value.split('/', 1)[0]);
  if (p.holds === 'registrant' && !value.includes('@')) return valid(value);
  const receiver = /^receiver:([^/@]+)\/[^@]+@(.+)$/.exec(value);
  if (receiver) return receiver[2] === nodeId ? valid(receiver[1]) : null;
  // A workspace role is a consent to `ghii:<account>@<node>` (services/place/roles.ts).
  return accountNamed(value.startsWith('ghii:') ? value.slice('ghii:'.length) : value, nodeId);
}

const iso = (at: string | Date | null): string | null => {
  const ms = at === null ? Number.NaN : new Date(at).getTime();
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};

/** The groups of one part by the account they name. */
export function foldLeftRows(p: LeftRowPart, input: LeftRowsInput, groups: readonly LeftRowGroup[]): LeftRows[] {
  const wanted = input.names && new Set(input.names);
  const out = new Map<string, LeftRows>();
  for (const g of groups) {
    const name = accountIn(p, g.v, input.nodeId);
    if (name === null || (wanted && !wanted.has(name))) continue;
    const row = out.get(name) ?? { name, rows: 0, oldest: null, newest: null };
    const oldest = iso(g.oldest), newest = iso(g.newest);
    out.set(name, {
      name, rows: row.rows + Number(g.n),
      oldest: row.oldest !== null && (oldest === null || row.oldest < oldest) ? row.oldest : oldest,
      newest: row.newest !== null && (newest === null || row.newest > newest) ? row.newest : newest,
    });
  }
  return [...out.values()];
}

/** The names of `names` an event names, as the erasure reads it. Each word of the event is looked up first. */
export function eventAccounts(row: EventNames, names: ReadonlySet<string>, nodeId: string): string[] {
  const words = new Set(`${row.actorGaii} ${row.subject} ${row.link} ${JSON.stringify(row.data ?? null)}`.match(/[a-z0-9-]+/g) ?? []);
  return [...words].filter(w => names.has(w) && eventWithoutParty(row, erasedNames(w, [`${w}@${nodeId}`], ERASED_PARTY_PREFIX)) !== null);
}
