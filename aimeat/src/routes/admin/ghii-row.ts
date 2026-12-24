/**
 * @file src/routes/admin/ghii-row.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one shape an admin answer gives a person's identity (routes/admin/features.ts).
 * @structure adminGhiiRow
 * @usage users.map(adminGhiiRow)
 * @version-history
 *   v1.0.0 — 2026-12-24 — Extracted from features.ts with no change (max-file-lines).
 */
import type { GHIIRecord } from '../../storage/types/identity.js';

// The one shape an admin answer gives a person's identity: an allowlist, so a credential the
// stored row carries (password hash, TOTP secret and backup codes, the plain address) never
// reaches the operator or an operator agent (secaudit2026oct22).
export const adminGhiiRow = (u: GHIIRecord) => {
    let maskedEmail: string | null = null;
    if (u.notificationEmail) {
        const [local, domain] = u.notificationEmail.split('@');
        maskedEmail = (local?.[0] ?? '') + '***@' + (domain ?? '');
    }
    return {
        ghii: u.ghii,
        username: u.username,
        display_name: u.displayName,
        verification_level: u.verificationLevel,
        totp_enabled: u.totpEnabled,
        email_hash: u.emailHash ?? null,
        email_verified: !!u.emailVerifiedAt,
        masked_email: maskedEmail,
        owner_name: u.ownerName,
        allowed_origins: u.allowedOrigins ?? null,
        last_login_at: u.lastLoginAt ?? null,
        login_count: u.loginCount ?? 0,
        created_at: u.createdAt,
        updated_at: u.updatedAt,
    };
};
