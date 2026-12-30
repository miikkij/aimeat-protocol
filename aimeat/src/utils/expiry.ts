/**
 * @file src/utils/expiry.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How long something may last, when the length comes from outside this node. JavaScript has
 *   no date past the year 275760, and `toISOString` throws for one, so a length nobody checked ended
 *   the request with an internal error. A length may be ten years at most.
 *
 *   TWO SOURCES, TWO ANSWERS. Another server's token answer (`expires_in`) is not the caller's to put
 *   right, so `expiryFrom` clamps it and never refuses; a value that is no number counts as not given,
 *   which means the token does not expire. A length the caller gives (`ttl_hours`, `days`, a token's
 *   `expires_in`) is refused with a sentence that says what it may be, on every surface the same.
 * @structure LIFETIME_MAX_DAYS · LIFETIME_MAX_HOURS · LIFETIME_MAX_SECONDS · expiryFrom(expiresIn, now?) ·
 *   secondsFrom(expiresIn) · lifetimeProblem(name, value, max) · dateOfSeconds(value)
 * @usage
 *   const expiresAt = expiryFrom(token.expires_in);                      // ISO time, or null: does not expire
 *   const problem = lifetimeProblem('ttl_hours', ttl_hours, LIFETIME_MAX_HOURS);
 *   if (problem) return toolError('INVALID_INPUT', problem);
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */

/** Ten years, in the units the fields use. */
export const LIFETIME_MAX_DAYS = 3650;
export const LIFETIME_MAX_HOURS = LIFETIME_MAX_DAYS * 24;
export const LIFETIME_MAX_SECONDS = LIFETIME_MAX_HOURS * 3600;

/** The seconds another server's `expires_in` says, from 0 to ten years; undefined when it is no number. */
export function secondsFrom(expiresIn: unknown): number | undefined {
    if (typeof expiresIn !== 'number' || !Number.isFinite(expiresIn)) return undefined;
    return Math.min(LIFETIME_MAX_SECONDS, Math.max(0, expiresIn));
}

/** When a token with this `expires_in` ends, as an ISO time; null when none is given, which means it does not expire. */
export function expiryFrom(expiresIn: unknown, now = Date.now()): string | null {
    const seconds = secondsFrom(expiresIn);
    return seconds === undefined ? null : new Date(now + seconds * 1000).toISOString();
}

/** What is wrong with a length a caller gave, or null. A fraction is allowed; `max` is in the field's own unit. */
export function lifetimeProblem(name: string, value: unknown, max: number): string | null {
    return typeof value === 'number' && value > 0 && value <= max
        ? null
        : `${name} must be a number above 0 and at most ${max} (ten years).`;
}

/** A time another server gave in seconds since 1970, as an ISO time; null when it is no time a date can hold. */
export function dateOfSeconds(value: unknown): string | null {
    if (typeof value !== 'number') return null;
    const at = new Date(value * 1000);
    return Number.isNaN(at.getTime()) ? null : at.toISOString();
}
