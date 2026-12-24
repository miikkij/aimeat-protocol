/**
 * @file src/storage/repositories/identity.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Backend-agnostic storage interface for human identity — the persistence contract each
 *   provider implements for GHII records (incl. lookups by owner, email hash and external OIDC id),
 *   chat instances, and email verifications.
 *
 * @structure
 *   - IdentityRepository: interface for GHII CRUD + lookups, chat-instance CRUD, and email-verification lifecycle
 *
 * @version-history
 *   2026-12-25 — spendTotpBackupCode: a backup code leaves the stored list once (security review portion 53).
 *   2026-10-27 — reserveEmailVerificationAttempt: a conditional increment of a code's guess count, so
 *     the five-guess cap holds under overlapping guesses (secaudit2026oct26, password-reset-attempt-cap-read-then-write).
 *   v1.3.0 — 2026-10-05 — spendEmailVerification: a conditional spend, so a single-use link is spent
 *     once under concurrent redeems (secaudit 2026-10, AUTH-3).
 *   v1.2.0 — 2026-09-09 — getGHIIsByGhiis, getGHIIByGoogleSub, deleteExpiredEmailVerifications and
 *     getEmailVerificationsByOwner deleted: no caller (Google sign-in reads getGHIIByExternalId).
 *   v1.1.0 — 2026-07-16 — Add getGHIIsByGhiis batch primitive (Phase 3 fan-out→IN; matches list).
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import type { GHIIRecord, GHIIPatch, ChatInstanceRecord, EmailVerificationRecord } from '../interface.js';

export interface IdentityRepository {
  createGHII(record: GHIIRecord): Promise<GHIIRecord>;
  getGHII(ghii: string): Promise<GHIIRecord | null>;
  getGHIIByOwner(ownerName: string): Promise<GHIIRecord | null>;
  /** Omitted/undefined fields are preserved; null clears optional fields. */
  updateGHII(ghii: string, updates: GHIIPatch): Promise<GHIIRecord | null>;
  getGHIIByEmailHash(emailHash: string): Promise<GHIIRecord | null>;
  /**
   * ALL GHII records sharing an email hash. Normally 0 or 1 (the one-verified-email-per-account-per-node
   * invariant is DB-enforced by a partial-unique index), but the resolver still reads the full set so a
   * would-be duplicate is ASSERTED (logged + treated as ambiguous) rather than silently picked.
   */
  getGHIIsByEmailHash(emailHash: string): Promise<GHIIRecord[]>;
  /** Look up a GHII by an external OIDC identity (provider id + stable subject). */
  getGHIIByExternalId(provider: string, sub: string): Promise<GHIIRecord | null>;
  listGHIIs(opts?: { q?: string; level?: number }): Promise<GHIIRecord[]>;
  deleteGHII(ghii: string): Promise<boolean>;
  createChatInstance(record: ChatInstanceRecord): Promise<ChatInstanceRecord>;
  getChatInstance(id: string): Promise<ChatInstanceRecord | null>;
  listChatInstances(opts?: { ownerName?: string; platform?: string; ghii?: string }): Promise<ChatInstanceRecord[]>;
  updateChatInstance(id: string, updates: Partial<ChatInstanceRecord>): Promise<ChatInstanceRecord | null>;
  deleteChatInstance(id: string): Promise<boolean>;
  createEmailVerification(record: EmailVerificationRecord): Promise<EmailVerificationRecord>;
  getEmailVerification(id: string): Promise<EmailVerificationRecord | null>;
  getActiveEmailVerification(ownerName: string, purpose: string): Promise<EmailVerificationRecord | null>;
  updateEmailVerification(id: string, updates: Partial<EmailVerificationRecord>): Promise<EmailVerificationRecord | null>;
  /** Mark a pending record verified, only if it is still pending: true for the one caller that spent it. */
  spendEmailVerification(id: string, verifiedAt: string): Promise<boolean>;
  /**
   * Count one guess against a pending record, only while fewer than `max` were counted: one
   * conditional increment, so overlapping guesses are each counted. True when this guess may be
   * compared, false when the cap is reached or the record is no longer pending.
   */
  reserveEmailVerificationAttempt(id: string, max: number): Promise<boolean>;
  /**
   * Remove one hashed backup code from the account's list, in one write on the list as it is stored
   * now: true for the one caller that removed it, false when the list no longer holds it (another
   * sign-in used it, or the codes were replaced).
   */
  spendTotpBackupCode(ghii: string, hashedCode: string): Promise<boolean>;
}
