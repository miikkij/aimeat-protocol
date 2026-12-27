/**
 * @file src/services/company/company-smtp.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A company's own sending identity: store it, read it back without the
 *   password, and build a nodemailer transport from it at send time.
 *
 *   Two rules that are the whole point of this file:
 *   1. The password is stored as AES-256-GCM ciphertext and NEVER returned by any read.
 *      Without an encryption key the node REFUSES to store one rather than writing it in
 *      the clear — a credential that cannot be protected is not accepted.
 *   2. The transport is built per send and closed after: a company's SMTP server is its
 *      own, and holding a long-lived pooled connection per company would leak both file
 *      descriptors and the fact of who sent when.
 *
 *   3. With authMethod 'entra' there is no mailbox password at all: an Entra ID app registration
 *      proves itself with its client secret (sealed like the password), the node fetches an app-only
 *      token for Exchange Online (services/email/entra-app-token.ts, scope ENTRA_SMTP_SCOPE) and signs
 *      in with XOAUTH2. The token is kept per company until shortly before it expires.
 *
 *   4. The password goes only over a protected connection, unless the owner chose otherwise for a mail
 *      server that has none (allowUnprotected; mustUseTls). The choice is for one server: another host
 *      starts without it.
 *
 * @structure setCompanySmtp · setCompanySmtpProtection · getCompanySmtpPublic · resolveCompanySender · companyToken · sendAsCompany
 * @usage const sender = await resolveCompanySender(config, storage, sendingCompany.company);
 * @version-history
 *   2026-12-27 — The choice to send without protection is stored over the server it was made for, and a save
 *     that leaves it out keeps the one stored at the write (change prover).
 *   2026-12-26 — A password goes only over a protected connection, unless the owner allows sending without
 *     one: allowUnprotected, setCompanySmtpProtection (security review portion 79, F-2a53943bdb).
 *   2026-12-26 — A send has the node's connect and socket limits and a limit for the whole send, which ends
 *     the connection; an app registration's token is sent only over TLS (security review portion 79).
 *   2026-12-25 — A sending identity is stored only while the company's owner has the account it had when the
 *     save started, 410 ACCOUNT_GONE (services/account/late-write.ts; security review portion 60).
 *   2026-12-23 — The stored password or client secret is not kept when the host changes: it went to the
 *     new server at the next send. A password save answers password_needed and a note; an app
 *     registration without a new secret is refused (security review portion 31, decision D4).
 *   2026-12-22 — sendAsCompany takes the send's own reply-to address, which was dropped here and used
 *     on every other way out (security review portion 37, C7). The From is a name and an address for the
 *     mail library to write, and the log lines carry the mail's type, the company and the error's code
 *     with every address replaced, never the subject (portion 37, F-6b897f4a05).
 *   2026-12-23 — A stored secret that this node's key does not open is a CompanyError that says so, not a
 *     fault with no code (security review portion 43).
 *   2026-12-21 — The kept token is found by the stored ciphertext of the client secret, not by a
 *     SHA-256 of the secret itself: a fast hash of a credential is what CodeQL js/insufficient-password-hash
 *     names, and the ciphertext changes with every saved secret just the same.
 *   2026-12-20 — authMethod 'entra' (wish-yrityksen-oma-smtp-ilman-salasanaa-exchange-online-basic-aut):
 *     tenant id, client id and client secret instead of a password, XOAUTH2 at send. Changing the method
 *     drops the stored secret unless a new one comes with it, so a password is never sent as a client
 *     secret or the other way round. A token refusal is told in fixed words naming the company's field.
 *   2026-10-25 — The SMTP host passes the outbound address rules at save and before each send
 *     (smtp-host-check.ts): a private-network host only when the operator lists it in
 *     email.company_smtp_private_hosts, loopback on a local node as before. The send connects to the
 *     checked address with the host name kept for TLS, and a failure is told in fixed words by its
 *     code, never with the remote end's first line (secaudit2026oct22, sendAsCompany:smtp-host-address-class).
 *   v1.1.1 — 2026-10-05 — Addresses are checked with isValidEmail (utils/email-validator.ts), which
 *     also caps the length (secaudit 2026-10, M2).
 *   v1.1.0 — 2026-08-24 — resolveCompanySender no longer authorizes. Sending as a company is no
 *     longer the same question as owning it (an organism's members may speak for a company bound
 *     to that organism), and a second copy of that rule here would drift from the one that
 *     decides. It takes the already-granted company and builds the transport. Returns null when
 *     the company has no identity of its own, which is the honest fallback to the node's shared
 *     sender rather than a failure.
 *   v1.0.0 — 2026-08-07 — Per-company sending identity for the outbound door.
 */
import { createTransport } from 'nodemailer';
import { isIP, Socket } from 'node:net';
import { isLoopbackIp } from '../../utils/blocked-ip.js';
import { checkSmtpHost, isListedPrivateHost } from './internal/smtp-host-check.js';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { CompanySmtpRecord, CompanySmtpPublic, CompanySmtpAuthMethod } from '../../models/company-smtp-schemas.js';
import { toPublicSmtp } from '../../models/company-smtp-schemas.js';
import type { EmailAttachment } from '../email.js';
import { withoutAddresses } from '../email/transport-health.js';
import { encrypt, decrypt, getEncryptionKey } from '../encryption.js';
import { accountsNow } from '../account/late-write.js';
import { logger } from '../../utils/logger.js';
import { isValidEmail } from '../../utils/email-validator.js';
import { CompanyError, requireOwnCompany } from '../company-record/own-company.js';
import type { CompanyRecord } from '../../models/company-schemas.js';
import { entraTokenSource, type EntraTokenSource } from '../email/entra-app-token.js';
import { isValidClientId, isValidTenantId } from '../../config/smtp.js';

/** The API an Exchange Online SMTP token is for (Microsoft: "Authenticate an SMTP connection using OAuth"). */
export const ENTRA_SMTP_SCOPE = 'https://outlook.office365.com/.default';

export interface CompanySmtpInput {
  host: string;
  port?: number;
  secure?: boolean;
  username?: string | null;
  /**
   * Plaintext on the way in only; stored encrypted. Omit on an update to keep the stored one, which
   * stays only while the host and the sign-in method stay. With
   * authMethod 'entra' this is the app registration's client secret.
   */
  password?: string | null;
  /** 'password' when omitted on a new identity; omitted on an update keeps the stored method. */
  authMethod?: CompanySmtpAuthMethod;
  entraTenantId?: string | null;
  entraClientId?: string | null;
  fromAddress: string;
  fromName?: string | null;
  replyTo?: string | null;
  /** Send the password also when the server gives no protected connection. Omitted keeps the choice while the host stays. */
  allowUnprotected?: boolean;
}


/** Stores (or replaces) a company's sending identity. Refuses a password it cannot encrypt. */
export async function setCompanySmtp(
  config: AimeatConfig, storage: Storage, ownerGhii: string, companyId: string, input: CompanySmtpInput,
): Promise<CompanySmtpSaved> {
  // Before the host is looked up over DNS, which is where the account can go.
  const accounts = await accountsNow(storage, ownerGhii);
  await requireOwnCompany(storage, ownerGhii, companyId);

  const host = (input.host ?? '').trim();
  if (!host || host.length > 253) throw new CompanyError('INVALID_SMTP', 400, 'host is required');
  // A private-network host only when the operator listed it (services/company/internal/smtp-host-check.ts).
  const checked = await checkSmtpHost(host, config.companySmtpPrivateHosts);
  if (!checked.ok) throw new CompanyError(checked.code, 400, checked.message);
  const fromAddress = (input.fromAddress ?? '').trim().toLowerCase();
  if (!isValidEmail(fromAddress)) throw new CompanyError('INVALID_SMTP', 400, 'fromAddress must be an email address');
  const port = input.port ?? 587;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new CompanyError('INVALID_SMTP', 400, 'port must be 1-65535');
  if (input.replyTo && !isValidEmail(input.replyTo.trim())) {
    throw new CompanyError('INVALID_SMTP', 400, 'replyTo must be an email address');
  }

  const existing = await storage.getCompanySmtp(companyId);
  const authMethod: CompanySmtpAuthMethod = input.authMethod ?? existing?.authMethod ?? 'password';
  const newSecret = input.password !== undefined && input.password !== null && input.password !== '';
  // A stored secret belongs to the method it was given for: a mailbox password is never sent to
  // Entra as a client secret, nor a client secret to the mail server as a password.
  const sameMethod = existing?.authMethod === authMethod;
  // It belongs to the server it was given for too: another host never gets the old one's password.
  const otherHost = !!existing && !sameHost(existing.host, host);
  const secretStaysBehind = !newSecret && sameMethod && otherHost && !!existing?.passwordEnc;
  let passwordEnc = existing && sameMethod && !otherHost ? existing.passwordEnc : null;
  if (newSecret) {
    const key = getEncryptionKey(config);
    if (!key) {
      // Refusing beats storing a credential in the clear, and saying so beats a silent downgrade.
      throw new CompanyError('NO_ENCRYPTION_KEY', 503,
        `This node cannot store an SMTP ${authMethod === 'entra' ? 'client secret' : 'password'}: AIMEAT_ENCRYPTION_KEY is unset`);
    }
    passwordEnc = encrypt(input.password!, key);
  }

  let entraTenantId: string | null = null;
  let entraClientId: string | null = null;
  const username = input.username?.trim() || null;
  if (authMethod === 'entra') {
    entraTenantId = (input.entraTenantId === undefined ? existing?.entraTenantId : input.entraTenantId)?.trim() || null;
    entraClientId = (input.entraClientId === undefined ? existing?.entraClientId : input.entraClientId)?.trim().toLowerCase() || null;
    if (!isValidTenantId(entraTenantId)) {
      throw new CompanyError('INVALID_SMTP', 400,
        'entra_tenant_id must be the directory (tenant) id of the organisation that owns the mailbox, or one of its domains; "common" and "organizations" cannot issue an app-only token');
    }
    if (!isValidClientId(entraClientId)) {
      throw new CompanyError('INVALID_SMTP', 400, 'entra_client_id must be the application (client) id of the app registration, a GUID');
    }
    if (!passwordEnc) {
      throw new CompanyError('INVALID_SMTP', 400,
        existing && existing.authMethod !== 'entra'
          ? 'client_secret is required when the sign-in changes to entra: the stored password is not kept'
          : secretStaysBehind
            ? `client_secret is required for the mail server ${host}: the stored one was given for ${existing!.host} and is not used for another server. Nothing was changed. Send host and client_secret together`
            : 'client_secret is required: the app registration proves itself with it');
    }
    if (username && !isValidEmail(username)) {
      throw new CompanyError('INVALID_SMTP', 400, 'username must be the mailbox address the token signs in as');
    }
  }

  const now = new Date().toISOString();
  const row: CompanySmtpRecord = {
    companyId, ownerGhii, host, port,
    secure: input.secure ?? (port === 465),
    username: authMethod === 'entra' && username ? username.toLowerCase() : username,
    passwordEnc,
    authMethod, entraTenantId, entraClientId,
    fromAddress,
    fromName: input.fromName?.trim() || null,
    replyTo: input.replyTo?.trim().toLowerCase() || null,
    // An app registration's token never goes without protection. Left out, the stored choice stays (below).
    allowUnprotected: authMethod === 'password' && input.allowUnprotected === true,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  // The choice was made about one server. A save that leaves it out keeps what is stored at the write, not
  // what was read above: a yes taken back meanwhile stays taken back, and another server starts without one.
  const keepUnprotected = input.allowUnprotected === undefined;
  await accounts.write(() => storage.setCompanySmtp(row, { keepUnprotected }));
  const stored = keepUnprotected ? await storage.getCompanySmtp(companyId) : undefined;
  return {
    smtp: toPublicSmtp(stored ? { ...row, allowUnprotected: stored.allowUnprotected } : row),
    ...(secretStaysBehind ? {
      password_needed: true as const,
      note: `The settings are saved for the mail server ${host}, without a password. The stored password was given for ${existing!.host} and is not used for another server. Give the password of ${host} to send with it.`,
    } : {}),
  };
}

/** The company's sending identity whose protection can be chosen: its own, with a password sign-in. Throws the refusal. */
export async function mustHavePasswordMail(storage: Storage, companyId: string): Promise<CompanySmtpRecord> {
  const row = await storage.getCompanySmtp(companyId);
  if (!row) {
    throw new CompanyError('NO_COMPANY_MAIL', 409, 'This company has no mail server of its own, so its mail goes through this server\'s shared sender and there is nothing to choose. Save the mail server first (PUT /v1/companies/<id>/smtp, or the company\'s mail settings).');
  }
  if (row.authMethod === 'entra') {
    throw new CompanyError('INVALID_SMTP', 400, 'This company signs in to its mail server with an app registration, whose token is sent only over a protected connection.');
  }
  return row;
}

/** Store the owner's choice to send without a protected connection, and nothing else of the identity. */
export async function setCompanySmtpProtection(storage: Storage, ownerGhii: string, companyId: string, allowUnprotected: boolean): Promise<CompanySmtpPublic> {
  const accounts = await accountsNow(storage, ownerGhii);
  await requireOwnCompany(storage, ownerGhii, companyId);
  const row = await mustHavePasswordMail(storage, companyId);
  const updatedAt = new Date().toISOString();
  const written = await accounts.write(() => storage.setCompanySmtpUnprotected(companyId, row.host, allowUnprotected, updatedAt));
  if (!written) {
    throw new CompanyError('MAIL_SERVER_CHANGED', 409,
      `The company's mail server was changed or removed at the same moment, and this choice was about ${row.host}. Nothing was changed. Look at the mail settings and choose again.`);
  }
  return toPublicSmtp({ ...row, allowUnprotected, updatedAt });
}

/** Whether two host names are one server: letter case, blanks and a final dot make no difference. */
function sameHost(a: string, b: string): boolean {
  const plain = (h: string) => h.trim().toLowerCase().replace(/\.$/, '');
  return plain(a) === plain(b);
}

/** What a save of the sending identity answers. `password_needed` and `note` come when the host changed and
 *  no password was given with it, so the stored one, given for the old host, is gone. */
export interface CompanySmtpSaved {
  smtp: CompanySmtpPublic;
  password_needed?: true;
  note?: string;
}

/** The sending identity as any read returns it: no password, only whether one is set. */
export async function getCompanySmtpPublic(storage: Storage, ownerGhii: string, companyId: string): Promise<CompanySmtpPublic | null> {
  await requireOwnCompany(storage, ownerGhii, companyId);
  const row = await storage.getCompanySmtp(companyId);
  return row ? toPublicSmtp(row) : null;
}

export async function deleteCompanySmtp(storage: Storage, ownerGhii: string, companyId: string): Promise<void> {
  await requireOwnCompany(storage, ownerGhii, companyId);
  await storage.deleteCompanySmtp(companyId);
  // The token fetched with the removed client secret goes too.
  forgetCompanyToken(companyId);
}

export interface CompanySender {
  smtp: CompanySmtpRecord;
  password: string | null;
  /** The operator's list of private mail servers a company may use (config.companySmtpPrivateHosts). */
  privateHosts: readonly string[];
  /** Entra ID's sign-in host for an 'entra' identity: the node's own (email.entra_authority), the public cloud by default. */
  entraAuthority?: string;
  /** How long a send may take (sendLimitsOf); the node's defaults without it. */
  limits?: SendLimits;
  /** The page with the company's mail settings, for a refusal the owner can change there. */
  settingsUrl?: string;
}

/** The time limits of one send, in ms. */
export interface SendLimits {
  /** The TCP connection, and then the server's greeting; undefined: the mail library's own limit. */
  connectMs: number | undefined;
  /** Silence on the open connection; undefined: the mail library's own limit. */
  socketMs: number | undefined;
  /** The whole send. A server that answers a byte at a time is never silent, so only this ends it. */
  totalMs: number;
}

/** Long enough for a mail with attachments over a slow line. payment-reminders/internal/send.ts SENDING_STANDS_MS is longer. */
const SEND_TOTAL_MS = 5 * 60_000;
const DEFAULT_LIMITS: SendLimits = { connectMs: 10_000, socketMs: 60_000, totalMs: SEND_TOTAL_MS };

/** The limits the operator set for the node's own mail (email.smtp_connect_timeout_ms, email.smtp_socket_timeout_ms). */
function sendLimitsOf(config: Pick<AimeatConfig, 'smtpConnectTimeoutMs' | 'smtpSocketTimeoutMs'>): SendLimits {
  const set = (ms: number | undefined, otherwise: number | undefined) => (ms === undefined ? otherwise : ms > 0 ? ms : undefined);
  return {
    connectMs: set(config.smtpConnectTimeoutMs, DEFAULT_LIMITS.connectMs),
    socketMs: set(config.smtpSocketTimeoutMs, DEFAULT_LIMITS.socketMs),
    totalMs: SEND_TOTAL_MS,
  };
}

/**
 * Whether a send must have TLS before it signs in. The mail library uses STARTTLS only when the server
 * offers it, and somebody on the way can take the offer out of the server's answer. An app registration's
 * token is for Exchange Online, which always offers it, so without TLS the token is not sent. A mailbox
 * password is held the same way, unless the owner allowed it for this server (allowUnprotected). A server
 * that takes mail with no sign-in gets no password, so nothing is asked of it.
 */
export function mustUseTls(
  smtp: Pick<CompanySmtpRecord, 'authMethod' | 'secure' | 'host'> & Partial<Pick<CompanySmtpRecord, 'username' | 'allowUnprotected'>>,
  address: string, privateHosts: readonly string[],
): boolean {
  const heldSecret = smtp.authMethod === 'entra' || (!!smtp.username && smtp.allowUnprotected !== true);
  return heldSecret && !smtp.secure && !isLoopbackIp(address) && !isListedPrivateHost(smtp.host, address, privateHosts);
}

/**
 * Build the transport for a company whose right to speak has ALREADY been decided.
 *
 * It used to re-check ownership here, which was the whole authorization for sending as a company
 * and is now too narrow: a company bound to an organism may also be spoken for by that organism's
 * members. Two checks in two places would drift, so this one takes the company the caller was
 * granted (services/outbound/company-sender-access.ts) and does no authorizing of its own. The
 * type is the reminder: you cannot call this without having resolved access first.
 */
export async function resolveCompanySender(
  config: AimeatConfig, storage: Storage, company: CompanyRecord,
): Promise<CompanySender | null> {
  const smtp = await storage.getCompanySmtp(company.id);
  if (!smtp) return null;
  let password: string | null = null;
  if (smtp.passwordEnc) {
    const key = getEncryptionKey(config);
    if (!key) {
      throw new CompanyError('NO_ENCRYPTION_KEY', 503,
        'The stored SMTP password cannot be read: AIMEAT_ENCRYPTION_KEY is unset');
    }
    try {
      password = decrypt(smtp.passwordEnc, key);
    } catch (e) {
      logger.warn(`[company-smtp] the stored secret of company ${company.id} does not open with this node's key: ${(e as Error).message}`);
      throw new CompanyError('SMTP_SECRET_UNREADABLE', 409,
        'The company\'s stored mail password cannot be opened, because the server\'s encryption key has changed. Nothing was sent. Enter the password again in the company\'s mail settings.');
    }
  }
  return {
    smtp, password, privateHosts: config.companySmtpPrivateHosts, entraAuthority: config.entraAuthority, limits: sendLimitsOf(config),
    settingsUrl: `${config.baseUrl}/v1/profile?tab=companies`,
  };
}

/** Token sources kept per company and credential, so a send reuses a token until it nears expiry. */
// process-local: a second process fetches its own token from Entra ID once; nothing is lost.
const TOKEN_SOURCES = new Map<string, EntraTokenSource>();
const TOKEN_SOURCES_MAX = 500;

function tokenSourceKey(smtp: CompanySmtpRecord): string {
  // The stored ciphertext names the secret: every save seals it again with a fresh IV, so a new secret
  // gets a new source and the old token goes. The secret itself is never hashed into the key.
  return `${smtp.companyId}|${smtp.entraTenantId}|${smtp.entraClientId}|${smtp.passwordEnc ?? ''}`;
}

/**
 * The access token the company's app registration gets for Exchange Online. Throws the token
 * source's MailTransportError; sendAsCompany turns it into fixed words.
 */
export async function companyToken(
  smtp: CompanySmtpRecord, secret: string, authority?: string,
  deps: Parameters<typeof entraTokenSource>[2] = {},
): Promise<string> {
  const key = `${tokenSourceKey(smtp)}|${authority ?? ''}`;
  let source = TOKEN_SOURCES.get(key);
  if (!source) {
    source = entraTokenSource(
      { tenantId: smtp.entraTenantId ?? '', clientId: smtp.entraClientId ?? '', clientSecret: secret, ...(authority ? { authority } : {}) },
      ENTRA_SMTP_SCOPE, deps);
    for (const k of TOKEN_SOURCES.keys()) {
      if (k.startsWith(`${smtp.companyId}|`)) TOKEN_SOURCES.delete(k);
    }
    if (TOKEN_SOURCES.size >= TOKEN_SOURCES_MAX) TOKEN_SOURCES.delete(TOKEN_SOURCES.keys().next().value!);
    TOKEN_SOURCES.set(key, source);
  }
  return source.getToken();
}

/** Forget a company's kept token, so the next send asks Entra ID again (after a refused sign-in). */
function forgetCompanyToken(companyId: string): void {
  for (const k of TOKEN_SOURCES.keys()) {
    if (k.startsWith(`${companyId}|`)) TOKEN_SOURCES.delete(k);
  }
}

/**
 * A refused token request in fixed words that name the company's own fields. The token source's
 * own sentences name the node's own Entra settings (AIMEAT_EMAIL_ENTRA_CLIENT_ID and the others), which
 * are not what a company's owner set.
 */
function tokenFailureText(err: unknown): string {
  const code = typeof (err as { code?: unknown })?.code === 'string' ? (err as { code: string }).code : 'ENTRA_TOKEN_UNAVAILABLE';
  switch (code) {
    case 'ENTRA_SECRET_EXPIRED': return `The client secret of the company's app registration has expired. Make a new one in Entra ID and save it on the company's sending identity (${code}).`;
    case 'ENTRA_CREDENTIAL_REJECTED': return `Entra ID refused the company's app registration. Check the client id and the client secret: the secret's value, not its id (${code}).`;
    case 'ENTRA_TENANT_UNKNOWN': return `Entra ID did not find the company's tenant. Check the tenant id (${code}).`;
    case 'ENTRA_SCOPE_REJECTED': return `Entra ID issued no token for Exchange Online. Give the app registration the Office 365 Exchange Online permission SMTP.SendAsApp and grant admin consent (${code}).`;
    case 'ENTRA_UNREACHABLE': return `Entra ID (login.microsoftonline.com) could not be reached. Outbound HTTPS to it must be open (${code}).`;
    default: return `Entra ID issued no token for the company's app registration (${code}).`;
  }
}

/**
 * The reason a send failed, in fixed words by the error's code. The client's own message carries
 * what the remote end said (nodemailer puts a refused greeting's first line in it), and that is
 * never passed back: it read the first line of whatever service a host and port pointed at.
 */
function sendFailureText(err: unknown, host: string, port: number, authMethod: CompanySmtpAuthMethod = 'password', settingsUrl?: string): string {
  const e = (err ?? {}) as { code?: unknown; originalCode?: unknown; responseCode?: unknown };
  const code = typeof e.code === 'string' ? e.code : 'ERROR';
  const sys = typeof e.originalCode === 'string' ? ` ${e.originalCode}` : '';
  const smtp = typeof e.responseCode === 'number' ? `, SMTP ${e.responseCode}` : '';
  switch (code) {
    case 'EAUTH': return authMethod === 'entra'
      ? `The company's mail server refused the app registration's token (${code}${smtp}). In Exchange Online the app's service principal must be registered and given access to the mailbox, and SMTP AUTH must be on for that mailbox.`
      : `The company's mail server refused the sign-in (${code}${smtp}).`;
    case 'EENVELOPE': return `The company's mail server refused the sender or the recipient (${code}${smtp}).`;
    case 'ETLS': return `The company's mail server ${host}:${port} gave no protected connection (${code}${smtp}), so nothing was sent. Use the server's TLS port, or a server that offers STARTTLS.`
      + (authMethod === 'entra' ? '' : ` When this server has no protection at all, the company's owner can allow sending without it in the company's mail settings${settingsUrl ? ` (${settingsUrl})` : ''}, and their AI with aimeat_company_update { mail_without_protection: true }: the password then goes in plain text.`);
    case 'EMESSAGE': return `The company's mail server did not take the message (${code}${smtp}).`;
    default: return `The company's mail server ${host}:${port} did not accept the connection as a mail server (${code}${sys}${smtp}).`;
  }
}

/** What the log calls a company's mail: the type services/email.ts gives the same mail when it goes through the node. */
const MAIL_TYPE = 'outbound';

/**
 * Sends one message through the company's own SMTP server. Never throws on a delivery
 * failure — the outbound door records the outcome in its log, and an exception here would
 * lose that record.
 */
export async function sendAsCompany(
  sender: CompanySender, to: string, subject: string, html: string, text: string,
  attachments: EmailAttachment[] = [],
  // Extra headers the caller wants on the wire. Today that is the optional AI disclosure, and
  // it rides here rather than in the body because its audience is machines.
  headers: Record<string, string> = {},
  // The address the caller asked replies to go to; the company's own reply address without one.
  replyTo?: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const { smtp, password } = sender;
  // Checked again at send: the operator's list may have changed, and a name may resolve elsewhere
  // now. The connection goes to the address checked here, with the host name kept for TLS.
  const checked = await checkSmtpHost(smtp.host, sender.privateHosts);
  if (!checked.ok) return { ok: false, error: checked.message };
  if (checked.address === null) {
    return { ok: false, error: `The company's mail server ${smtp.host} could not be found (DNS).` };
  }
  let auth: { user: string; pass: string } | { type: 'OAuth2'; user: string; accessToken: string } | undefined;
  if (smtp.authMethod === 'entra') {
    if (!password) return { ok: false, error: 'The company\'s app registration has no client secret stored. Save one on the company\'s sending identity.' };
    try {
      auth = { type: 'OAuth2', user: smtp.username ?? smtp.fromAddress, accessToken: await companyToken(smtp, password, sender.entraAuthority) };
    } catch (err) {
      logger.error(`Company SMTP token refused: ${MAIL_TYPE}`, { company: smtp.companyId, code: (err as { code?: string }).code });
      return { ok: false, error: tokenFailureText(err) };
    }
  } else if (smtp.username) {
    auth = { user: smtp.username, pass: password ?? '' };
  }
  const limits = sender.limits ?? DEFAULT_LIMITS;
  // The node's own socket: closing the transport leaves a send in progress open, destroying this ends it.
  const socket = new Socket();
  const transporter = createTransport({
    host: checked.address,
    port: smtp.port,
    secure: smtp.secure,
    ...(isIP(smtp.host.replace(/^\[|\]$/g, '')) ? {} : { servername: smtp.host }),
    ...(mustUseTls(smtp, checked.address, sender.privateHosts) ? { requireTLS: true } : {}),
    ...(limits.connectMs ? { connectionTimeout: limits.connectMs, greetingTimeout: limits.connectMs } : {}),
    ...(limits.socketMs ? { socketTimeout: limits.socketMs } : {}),
    auth,
    socket,
  });
  let tookTooLong = false;
  const total = setTimeout(() => { tookTooLong = true; socket.destroy(); }, limits.totalMs);
  try {
    // Name and address apart, so the mail library quotes the name and no name can change the address.
    const from = smtp.fromName ? { name: smtp.fromName, address: smtp.fromAddress } : smtp.fromAddress;
    await transporter.sendMail({
      from, to, subject, html, text,
      ...(Object.keys(headers).length ? { headers } : {}),
      replyTo: replyTo ?? smtp.replyTo ?? undefined,
      attachments: attachments.map((a) => ({ filename: a.filename, content: a.content, contentType: a.contentType })),
    });
    // Never log the recipient address or the subject (the same privacy rule the shared service keeps).
    logger.info(`Company SMTP send ok: ${MAIL_TYPE}`, { company: smtp.companyId });
    return { ok: true };
  } catch (err) {
    const e = err as { message?: unknown; code?: unknown; responseCode?: unknown };
    logger.error(`Company SMTP send failed: ${MAIL_TYPE}`, {
      company: smtp.companyId, code: e?.code, status: e?.responseCode, error: withoutAddresses(String(e?.message ?? err)),
    });
    if (smtp.authMethod === 'entra' && (err as { code?: unknown })?.code === 'EAUTH') forgetCompanyToken(smtp.companyId);
    return {
      ok: false,
      error: tookTooLong
        ? `The company's mail server ${smtp.host}:${smtp.port} did not finish taking the mail in ${Math.ceil(limits.totalMs / 60_000)} minutes, so the send was ended.`
        : sendFailureText(err, smtp.host, smtp.port, smtp.authMethod, sender.settingsUrl),
    };
  } finally {
    clearTimeout(total);
    transporter.close();
  }
}
