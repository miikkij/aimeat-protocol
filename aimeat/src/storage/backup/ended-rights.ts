/**
 * @file src/storage/backup/ended-rights.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every right a restore keeps ended, table by table: which column names the account, when a
 *   row of the replaced database says that the right is ended, which values of that database count over
 *   the backup's, and what happens to a right the replaced database no longer has. The rule itself is in
 *   ended-rights-apply.ts.
 *
 *   A NEW TABLE WITH A CREDENTIAL IN IT gets a row here, or a line below.
 *
 *   NOT HERE, BECAUSE IT IS DATA AND NOT A CREDENTIAL: who is a member of an organism or a sharing
 *   group, what is shared with them, who may read a record or a file (visibility, access codes), the
 *   secrets vault, and an operator's marks on content. A restore is often made to get exactly those back.
 *   The operator's guide says so (docs/operations/backup-and-restore.md).
 *   NOT HERE, BECAUSE IT OPENS NOTHING BY ITSELF: OAuth clients and their approvals, registrations at
 *   outside providers, trusted issuers (no endpoint ends one), pending approvals.
 *   NOT HERE, BECAUSE IT LASTS MINUTES: nonces, one-time keys and claims.
 * @structure NODE_ITSELF · RightContext · SealedValues · Opens · Narrower · Right · isOn · RIGHTS
 * @usage for (const right of RIGHTS) …
 * @version-history
 *   2026-12-27 — The newer read-only state of an account holds after a restore (consumer accounts phase 7).
 *   v1.2.0 — 2026-12-26 — A used invitation stays used; `narrower`: permissions, switches and stops when nothing says
 *     which side is newer (security review portion 61b).
 *   v1.1.0 — 2026-12-26 — `sealed`: which values are sealed with the data key, for a restore that writes it over.
 *   v1.0.0 — 2026-12-25 — Initial: a restore keeps every ended right ended.
 */
import { ownerOfServiceNamespace } from '../../utils/service-namespace.js';
import type { RightsDb, Row, Value } from './rights-db.js';

/** What `account` answers for a right that is the server's own and no account's. */
export const NODE_ITSELF = null;

export interface RightContext {
  db: RightsDb;
  /** The moment of the restore. */
  at: string;
  /** A public key whose private key nobody holds. */
  deadKey(): Promise<string>;
}

/**
 * Values sealed with the data key. When a present one opens with no key the server has after the restore and
 * the backup's do, the backup's stand in their place, together with what describes them.
 */
export interface SealedValues {
  secrets: string[];
  with?: string[];
  /** The column with the outside address the secrets are for. */
  address?: string;
  /** The backup's belong to what is in force now. When not, the present ones go in and open nothing. */
  fits?(backup: Row, present: Row): boolean;
}

/** Does a sealed value of either database open with the keys the server has after the restore. */
export type Opens = (value: string, at: { table: string; column: string; row: Row }) => boolean;

/** list: what both allow. switch: on when both have it on. mark: one that either side has counts. */
export type Narrower = 'list' | 'switch' | 'mark';

export interface Right {
  /** The table's name on PostgreSQL and on SQLite. */
  tables: [string, string];
  key: string[];
  /** The identity the right belongs to, or NODE_ITSELF. Any form of it: it is cut to the account's name. */
  account(row: Row): string | null;
  /** The account is that of the row this one belongs to. */
  through?: { column: string; table: string };
  /** The columns `account` reads, when the key does not hold them. */
  accountColumns?: string[];
  /** Which rows of the table, when not all. SQL that reads the same on both databases. */
  where?: string;
  /** When the right came to be. A row without this is as old as the backup. */
  born?: string;
  /** The replaced database says that this right is ended. `stands`: the account of this name comes back as the one it is now. */
  over?(row: Row, stands: (name: string) => boolean): boolean;
  /** Ended counts whoever the account is: the key is random, so the row is the same one. */
  anyAccount?: boolean;
  /** Written over the backup's when the right is ended. */
  end?: string[];
  /** Written over the backup's in every case: the newer value is the one in force. */
  now?: string[];
  /** Which of `now` are sealed with the data key. */
  sealed?: SealedValues;
  /** When the values above were last changed. */
  since?: string[];
  /** The columns where the narrower of the two values counts when nothing says which side is newer. */
  narrower?: Record<string, Narrower>;
  /** What becomes of a right that is in the backup and no longer in the replaced database. */
  gone: 'delete' | 'keep' | ((row: Row, c: RightContext) => Row | Promise<Row>);
  /** A right the backup does not know goes in as well. */
  add?(row: Row, c: RightContext): boolean;
  /** A last change to what is written over a row that both have. */
  change?(backup: Row, present: Row, set: Row): void;
}

/** A true/false column, as either database hands it over. */
export const isOn = (v: Value | undefined): boolean => v === 1 || v === 'true' || v === 't';
const text = (v: Value | undefined): string => (typeof v === 'string' ? v : '');
const by = (column: string) => ({ account: (r: Row) => (r[column] === null || r[column] === undefined ? NODE_ITSELF : text(r[column])), accountColumns: [column] });
const nodeItself = { account: () => NODE_ITSELF };
const statusIn = (...words: string[]) => (r: Row) => words.includes(text(r.status));

/** A stored time in milliseconds, NaN when it is none. PostgreSQL writes `2026-12-01 10:00:00.5` or the same with `+00`, both UTC here. */
export function whenMs(v: Value | undefined): number {
  const s = text(v);
  return Date.parse(/^\d{4}-\d\d-\d\d \d\d:/.test(s) ? `${s.replace(' ', 'T').replace(/\+00$/, '')}Z` : s);
}

/** A secret for an outside address goes to that address only, and only when the backup has one for each of today's. */
const secretsFor = (address: string, secrets: string[]): SealedValues => ({
  secrets, address, fits: (backup, present) => backup[address] === present[address] && secrets.every(k => !present[k] || !!backup[k]),
});

/** A session the backup does not know goes in, ended or not: a token whose session has no row counts as signed in. */
const stillCounts = (r: Row, c: RightContext) => isOn(r.revoked) || whenMs(r.expiresAt) > Date.parse(c.at);

/** An outside party's row holds its state twice: in columns, and in the record the service reads its keys from. */
function stoppedParty(r: Row): Row {
  let record: Record<string, unknown>;
  // eslint-disable-next-line aimeat/no-silent-catch -- a record that does not parse has no key to take out
  try { record = JSON.parse(text(r.record)) as Record<string, unknown>; } catch { record = {}; }
  const epoch = Number(r.epoch ?? 0) + 1;
  return { status: 'stopped', epoch, linkHash: null, linkExpiresAt: null, record: JSON.stringify({ ...record, status: 'stopped', epoch, link: null, keys: [] }) };
}

/** A credential for an outside service, with what is known of it. */
const CREDENTIAL: SealedValues = { secrets: ['credential'], with: ['credentialShape', 'expiresAt', 'status', 'lastError'] };

/** The records a service keeps for an account that hold a credential's hash or a computer's right. */
const CREDENTIAL_RECORDS = `(("ownerGaii" LIKE 'svc:%' AND ("key" LIKE 'backup.computer.%' OR "key" LIKE 'home.computer.%' OR "key" LIKE 'receivers.%')) OR "key" = 'parties' OR ("ownerGaii" = '__link_invites__' AND "key" LIKE 'link-invite.%'))`;

export const RIGHTS: Right[] = [
  // ── The account and how a person signs in ──
  {
    tables: ['Owner', 'owners'], key: ['name'], account: r => text(r.name), gone: 'keep',
    over: r => r.disabledAt !== null && r.disabledAt !== undefined, end: ['disabledAt', 'disabledBy'],
    now: ['disabledAt', 'disabledBy', 'roles', 'readOnlyAt', 'readOnlyBy', 'readOnlyReason'],
    narrower: { roles: 'list' },
  },
  {
    tables: ['Ghii', 'ghiis'], key: ['ghii'], ...by('ownerName'), gone: 'keep', since: ['updatedAt'],
    now: ['passwordHash', 'passwordFailedAttempts', 'passwordLockedUntil', 'totpSecret', 'totpEnabled', 'totpBackupCodes', 'totpLastUsedAt', 'totpLastUsedCode', 'totpFailedAttempts',
      'totpLockedUntil', 'emailHash', 'emailVerifiedAt', 'notificationEmail', 'magicLinkEnabled', 'googleSub', 'externalIdentities', 'updatedAt'],
    // Two-step sign-in that was taken off since stays off, a new setup begun or not.
    sealed: { secrets: ['totpSecret'], with: ['totpEnabled', 'totpBackupCodes', 'totpLastUsedAt', 'totpLastUsedCode'], fits: (_, now) => isOn(now.totpEnabled) },
  },
  { tables: ['Passkey', 'passkeys'], key: ['id'], ...by('owner'), born: 'createdAt', gone: 'delete', now: ['counter', 'lastUsedAt'], since: ['lastUsedAt'], add: () => true },
  { tables: ['VaultDeviceKey', 'vault_device_keys'], key: ['ownerGhii', 'keyId'], ...by('ownerGhii'), born: 'createdAt', gone: 'delete' },
  { tables: ['EmailVerification', 'email_verifications'], key: ['id'], ...by('ownerName'), born: 'createdAt', gone: 'delete', over: r => text(r.status) !== 'pending', end: ['status', 'attempts', 'verifiedAt'], now: ['attempts'] },

  // ── What is signed in ──
  {
    tables: ['Session', 'sessions'], key: ['sessionId'], ...by('owner'), born: 'issuedAt', since: ['lastUsedAt'],
    over: r => isOn(r.revoked), end: ['revoked'], now: ['refreshTokenHash', 'prevTokenHash', 'prevValidUntil', 'skippedTokenHash', 'lastUsedAt', 'idleExpiresAt', 'expiresAt'],
    gone: (_, c) => ({ revoked: c.db.flag(true) }), add: stillCounts,
  },
  { tables: ['OAuthRefreshToken', 'oauth_refresh_tokens'], key: ['tokenHash'], ...by('owner'), born: 'createdAt', gone: 'delete', add: () => true },
  {
    tables: ['PersonalAccessToken', 'personal_access_tokens'], key: ['id'], ...by('owner'), born: 'createdAt',
    over: r => isOn(r.revoked), anyAccount: true, end: ['revoked'], now: ['expiresAt', 'scopes', 'grantOwner', 'grantOperator', 'readOwnerData'], gone: (_, c) => ({ revoked: c.db.flag(true) }),
    narrower: { scopes: 'list', grantOwner: 'switch', grantOperator: 'switch', readOwnerData: 'switch' },
  },
  { tables: ['PushSubscription', 'push_subscriptions'], key: ['ownerName', 'endpoint'], ...by('ownerName'), born: 'createdAt', gone: 'delete' },
  { tables: ['PersonalPushSubscription', 'personal_push_subscriptions'], key: ['id'], ...by('ownerName'), born: 'createdAt', gone: 'delete' },

  // ── Agents and apps that act in a person's name ──
  {
    tables: ['Agent', 'agents'], key: ['gaii'], ...by('owner'), born: 'createdAt', since: ['credentialsValidAfter', 'createdAt'],
    now: ['publicKey', 'pqPublicKey', 'pqPinnedAt', 'credentialsValidAfter', 'identityVersion', 'cardJws', 'cardIssuedAt', 'enrolledAt', 'defaultScopes', 'clearance', 'stoppedAt', 'stoppedBy',
      'webhookUrl', 'webhookSecret', 'webhookEnabled'],
    sealed: secretsFor('webhookUrl', ['webhookSecret']),
    narrower: { defaultScopes: 'list', clearance: 'mark', stoppedAt: 'mark', stoppedBy: 'mark' },
    // Removed and connected again under its name: a token of the agent that was removed is older than the new one.
    change: (backup, present, set) => {
      const made = whenMs(present.createdAt);
      if (made > whenMs(backup.createdAt) && !(whenMs(present.credentialsValidAfter) > made)) set.credentialsValidAfter = new Date(made).toISOString();
    },
    // The way the server ends an agent's credentials (services/agent/credential-cut.ts): the record stays,
    // and its key, its tokens and its sessions open nothing until the owner connects it again.
    gone: async (_, c) => ({ publicKey: await c.deadKey(), pqPublicKey: null, pqPinnedAt: null, credentialsValidAfter: c.at }),
  },
  {
    tables: ['AgentV2PushConfig', 'agent_v2_push_configs'], key: ['id'], ...by('owner'), born: 'createdAt', gone: 'delete', now: ['disabledAt', 'url', 'token', 'authSchemes', 'authCredentials'], since: ['updatedAt'],
    sealed: { ...secretsFor('url', ['token', 'authCredentials']), with: ['authSchemes'] },
  },
  { tables: ['BoardSubscription', 'board_subscriptions'], key: ['id'], ...by('gaii'), born: 'createdAt', gone: 'delete' },
  { tables: ['AgentEnrolmentGrant', 'agent_enrolment_grants'], key: ['id'], ...by('owner'), born: 'createdAt', gone: 'delete', over: r => r.usedAt !== null && r.usedAt !== undefined, end: ['usedAt', 'usedBy'], now: ['expiresAt'] },
  { tables: ['DeviceAuth', 'device_auth'], key: ['deviceCode'], ...by('ownerName'), born: 'createdAt', gone: 'delete', over: r => text(r.status) !== 'pending', end: ['status', 'approvedBy', 'scopes', 'agentCredentials'] },
  { tables: ['EcoAuth', 'eco_auth'], key: ['deviceCode'], ...by('ownerName'), born: 'createdAt', gone: 'delete', over: r => text(r.status) !== 'pending', end: ['status', 'approvedBy', 'scopes', 'dataAreas', 'appCredentials'] },
  {
    tables: ['AppGrant', 'app_grants'], key: ['grantId'], ...by('owner'), born: 'createdAt', since: ['scopesFixedAt', 'lastUsedAt'],
    over: r => isOn(r.revoked), end: ['revoked'], now: ['scopes', 'ownerAddedScopes', 'scopesFixedAt', 'refreshTokenHash', 'spendCapMorsels'], gone: (_, c) => ({ revoked: c.db.flag(true), refreshTokenHash: null }),
    narrower: { scopes: 'list', ownerAddedScopes: 'list' },
  },
  {
    tables: ['EcosystemApp', 'ecosystem_apps'], key: ['geai'], ...by('owner'), born: 'createdAt',
    over: r => text(r.status) !== 'active', end: ['status'], now: ['publicKey', 'scopes', 'dataAreas', 'capabilityApprovals'], gone: () => ({ status: 'revoked' }),
    narrower: { scopes: 'list', dataAreas: 'list' },
  },
  {
    tables: ['AppParty', 'app_parties'], key: ['uid'], ...by('ownerGhii'), born: 'createdAt', since: ['updatedAt'],
    over: statusIn('stopped'), end: ['status', 'epoch', 'record', 'linkHash', 'linkExpiresAt', 'pendingSince', 'version'],
    now: ['status', 'epoch', 'record', 'linkHash', 'linkExpiresAt', 'verifiedAt', 'pendingSince', 'updatedAt', 'version'], gone: stoppedParty,
  },

  // ── What a person let others do or have ──
  {
    tables: ['Consent', 'consents'], key: ['id'], ...by('ownerGaii'), born: 'grantedAt',
    over: r => text(r.status) !== 'active', end: ['status', 'revokedAt'], now: ['expires'], gone: (_, c) => ({ status: 'revoked', revokedAt: c.at }),
  },
  {
    tables: ['SecretShare', 'secret_shares'], key: ['id'], ...by('ownerGhii'), born: 'createdAt', since: ['updatedAt'],
    over: statusIn('ended', 'revoked'), end: ['status', 'ciphertext', 'e2eKeys', 'depositTokenHash', 'codeHash', 'codeSalt', 'revokedAt', 'revokedBy', 'updatedAt'],
    now: ['pickups', 'maxPickups', 'expiresAt', 'requestExpiresAt', 'recipients', 'codeHash', 'codeSalt', 'codeLogin'],
    // Closed shares are removed after a while, so one that is gone was closed.
    gone: (_, c) => ({ status: 'revoked', ciphertext: null, e2eKeys: null, depositTokenHash: null, codeHash: null, codeSalt: null, revokedAt: c.at, updatedAt: c.at }),
  },
  {
    // Used counts too: a code key that was used is no password any more (services/owner/key-credentials.ts). When the
    // restore takes away the account that used it, that person may use it again.
    tables: ['Invitation', 'invitations'], key: ['id'], ...by('invitedBy'), born: 'createdAt', anyAccount: true,
    over: (r, stands) => ['cancelled', 'expired'].includes(text(r.status)) || (text(r.acceptedBy) !== '' && stands(text(r.acceptedBy))),
    end: ['status', 'acceptedAt', 'acceptedBy'], now: ['expiresAt'], gone: () => ({ status: 'cancelled' }),
  },
  { tables: ['ContactConsent', 'contact_consents'], key: ['ownerGhii', 'contactId'], ...by('ownerGhii'), over: r => r.state === 'blocked', end: ['state', 'updatedAt'], gone: 'keep' },
  {
    tables: ['OutboundContact', 'outbound_contacts'], key: ['id'], ...by('ownerGhii'), gone: 'keep',
    over: r => isOn(r.optedOut) || [r.optOutAt, r.unsubscribedAt, r.senderOptOutAt, r.removedAt, r.suppressedAt].some(v => v !== null && v !== undefined),
    end: ['optedOut', 'optOutAt', 'optOutBy', 'unsubscribedAt', 'resubscribedAt', 'senderOptOutAt', 'removedAt', 'suppressedAt', 'bounceCount'],
  },

  // ── What the server may do elsewhere in a person's name ──
  {
    tables: ['Connection', 'connections'], key: ['id'], ...by('principal'), born: 'createdAt', since: ['updatedAt'], gone: 'delete', now: ['credential', 'credentialShape', 'scopes', 'expiresAt', 'status', 'lastError', 'updatedAt'],
    sealed: CREDENTIAL, narrower: { scopes: 'list' },
  },
  {
    tables: ['ConnectionDelegation', 'connection_delegations'], key: ['id'], account: () => NODE_ITSELF, through: { column: 'connectionId', table: 'Connection' },
    born: 'createdAt', since: ['updatedAt'], gone: 'delete', now: ['enabled', 'moderation', 'fixed', 'perUserLimit', 'updatedAt'],
    narrower: { enabled: 'switch' },
  },
  { tables: ['McpUserCredential', 'mcp_user_credentials'], key: ['serverId', 'ownerGhii'], ...by('ownerGhii'), born: 'createdAt', since: ['updatedAt'], gone: 'delete', now: ['credential', 'expiresAt', 'status', 'lastError', 'updatedAt'], sealed: CREDENTIAL },
  {
    // The record comes back, switched off: its owner switches it on.
    tables: ['McpServer', 'mcp_servers'], key: ['id'], ...by('ownerGhii'), born: 'createdAt', since: ['updatedAt'],
    over: r => !isOn(r.enabled), end: ['enabled'], now: ['credential', 'credentialShape', 'expiresAt', 'status', 'lastError', 'updatedAt'], gone: (_, c) => ({ enabled: c.db.flag(false) }),
    sealed: CREDENTIAL,
  },
  { tables: ['PersonalNode', 'personal_nodes'], key: ['nodeId'], ...by('ownerName'), born: 'createdAt', since: ['updatedAt'], gone: 'delete', now: ['publicKey'] },

  // ── The server's own ──
  {
    tables: ['FederationPeer', 'federation_peers'], key: ['nodeId'], ...nodeItself, born: 'addedAt', gone: 'delete',
    now: ['status', 'publicKey', 'pqPublicKey', 'pqPinnedAt', 'expiresAt', 'depeerGraceEnd', 'shareCatalogue', 'replicateMemory', 'allowRouting', 'allowMessaging', 'allowBroadcast', 'allowSettlement',
      'supportUpstream', 'allowFederatedAuth', 'federationAuthScopes'],
    narrower: { shareCatalogue: 'switch', replicateMemory: 'switch', allowRouting: 'switch', allowMessaging: 'switch', allowBroadcast: 'switch', allowSettlement: 'switch', allowFederatedAuth: 'switch', federationAuthScopes: 'list' },
  },
  {
    tables: ['SsoConnection', 'sso_connections'], key: ['id'], ...nodeItself, born: 'createdAt', since: ['updatedAt'], gone: 'delete',
    now: ['domains', 'saml', 'allowIdpInitiated', 'scimTokenHash', 'scimTokenCreatedAt', 'mcpAccess', 'updatedAt'],
  },

  // ── The same, kept as records ──
  {
    tables: ['Memory', 'memory'], key: ['ownerGaii', 'key'], where: CREDENTIAL_RECORDS, born: 'createdAt', since: ['updatedAt'],
    account: r => (r.ownerGaii === '__link_invites__' ? NODE_ITSELF : ownerOfServiceNamespace(r.ownerGaii) ?? text(r.ownerGaii)),
    over: r => r.deletedAt !== null && r.deletedAt !== undefined, end: ['deletedAt', 'deletedBy'], now: ['value', 'version', 'updatedAt', 'byteSize', 'searchValues', 'searchBlob'],
    gone: (_, c) => ({ deletedAt: c.at }),
  },
];
