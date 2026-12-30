/**
 * @file password-validation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Shared password strength validation used by GHII registration and admin setup.
 * @version-history
 *   v1.1.0 -- 2026-12-30 -- A new password has at most 256 characters, as sign-in reads (security review portion 98, V7-D)
 *   v1.0.1 -- 2026-12-26 -- The example password of .env.example is refused as the list meant: its entry
 *     was written with capitals and never matched (security review portion 76)
 *   v1.0.0 -- 2026-05-21 -- Extracted from ghii.ts for reuse in admin.ts
 */

/** In lower case, because the password is compared in lower case. */
const WEAK_PASSWORDS = [
    'password', 'admin', 'testadminpw123', '123456', '12345678', 'letmein', 'qwerty',
    'abc123', 'testadminpw123!', 'secret', 'test', 'demo', 'welcome', 'login',
    'master', 'dragon', 'monkey', 'shadow', 'sunshine', 'trustno1',
];

/** The longest password sign-in reads (GhiiLoginSchema, models/schemas.ts), so a new one is never longer. */
const MAX_PASSWORD = 256;

export function validatePasswordStrength(password: string): string | null {
    if (password.length < 8) return 'Password must be at least 8 characters';
    if (password.length > MAX_PASSWORD) return `Password must be at most ${MAX_PASSWORD} characters`;
    if (!/[A-Z]/.test(password)) return 'Password must contain an uppercase letter';
    if (!/[a-z]/.test(password)) return 'Password must contain a lowercase letter';
    if (!/[0-9]/.test(password)) return 'Password must contain a number';
    if (WEAK_PASSWORDS.includes(password.toLowerCase())) return 'Password is too common';
    return null;
}
