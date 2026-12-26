/**
 * @file company-smtp-schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A company's own sending identity: the SMTP server its outbound mail leaves
 *   through, so a customer sees mail from the company's domain rather than the node's shared
 *   sender. The password is never carried in this record — it lives encrypted in storage and
 *   is decrypted only at send time, so no read path can return it.
 * @structure CompanySmtpAuthMethod · CompanySmtpRecord (stored) · CompanySmtpPublic (what any read returns)
 * @version-history
 *   v1.2.0 — 2026-12-26 — allowUnprotected: the owner's choice to send without a protected connection.
 *   v1.1.0 — 2026-12-20 — authMethod 'entra': the server is signed in to with an access token from an
 *     Entra ID app registration (client credentials, SMTP XOAUTH2), so Exchange Online keeps taking the
 *     company's mail after Basic authentication for SMTP AUTH is turned off. The client secret is stored
 *     in passwordEnc, sealed as the password is.
 *   v1.0.0 — 2026-08-07 — Per-company sending identity for the outbound door.
 */

/**
 * How the node signs in to the company's server: 'password' sends the username and the password
 * (SMTP AUTH PLAIN/LOGIN); 'entra' fetches an app-only token from Microsoft Entra ID and sends it
 * with XOAUTH2, the way Exchange Online takes mail without a password.
 */
export type CompanySmtpAuthMethod = 'password' | 'entra';

export interface CompanySmtpRecord {
  companyId: string;
  ownerGhii: string;
  host: string;
  port: number;
  secure: boolean;
  /** The mailbox the token signs in as when authMethod is 'entra' (the from address when null). */
  username: string | null;
  /**
   * AES-256-GCM ciphertext (services/encryption.ts). Never leaves the server. The password for
   * authMethod 'password', the app registration's client secret for 'entra'.
   */
  passwordEnc: string | null;
  authMethod: CompanySmtpAuthMethod;
  /** The directory (tenant) id or a domain of the tenant that owns the mailbox; 'entra' only. */
  entraTenantId: string | null;
  /** The application (client) id of the app registration; 'entra' only. */
  entraClientId: string | null;
  fromAddress: string;
  fromName: string | null;
  replyTo: string | null;
  /** The owner's choice to send the password also when the server gives no protected connection. Absent is no. */
  allowUnprotected?: boolean;
  createdAt: string;
  updatedAt: string;
}

/** The shape every read returns: the password (or the client secret) is replaced by whether one is set. */
export type CompanySmtpPublic = Omit<CompanySmtpRecord, 'passwordEnc'> & { passwordSet: boolean };

export function toPublicSmtp(row: CompanySmtpRecord): CompanySmtpPublic {
  const { passwordEnc, ...rest } = row;
  return { ...rest, allowUnprotected: rest.allowUnprotected === true, passwordSet: !!passwordEnc };
}
