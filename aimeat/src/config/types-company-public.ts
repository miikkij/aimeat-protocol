/**
 * @file src/config/types-company-public.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The settings of a company's public facts and appointment booking
 *   (services/company-public/), and their loader. Both switches are off until the operator turns them
 *   on: each one opens a route to callers with no account.
 *
 *   TWO SWITCHES, ONE UNDER THE OTHER. `companyPublicEnabled` opens the public read of a company's
 *   facts. `companyBookingEnabled` opens the booking routes and is read only while the first is on.
 *
 *   THE TWO NUMBERS bound what a booking keeps: how long a booking request waits for its email to be
 *   confirmed, and how long the booker's name and email are kept after the booked time.
 * @structure CompanyPublicConfig · loadCompanyPublicConfig()
 * @usage export interface AimeatConfig extends CompanyPublicConfig { … }
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-julkinen-agentti-ja-ajanvaraus).
 */

export interface CompanyPublicConfig {
  /** Whether a company's public facts are served to callers with no account. Off by default: `=== 'true'`. */
  companyPublicEnabled: boolean;
  /** Whether a caller with no account can ask for a booking. Off by default, and read only while companyPublicEnabled. */
  companyBookingEnabled: boolean;
  /** Minutes a booking request waits for the booker to confirm their email before it expires. */
  companyBookingHoldMinutes: number;
  /** Days after the booked time that the booker's name and email are kept. */
  companyBookingContactDays: number;
}

/** A whole number from the environment inside [min, max], else the default. */
function intBetween(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = raw === undefined || raw.trim() === '' ? NaN : Number(raw);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

export function loadCompanyPublicConfig(env: NodeJS.ProcessEnv = process.env): CompanyPublicConfig {
  return {
    companyPublicEnabled: env.AIMEAT_COMPANY_PUBLIC === 'true',
    companyBookingEnabled: env.AIMEAT_COMPANY_BOOKING === 'true',
    companyBookingHoldMinutes: intBetween(env.AIMEAT_COMPANY_BOOKING_HOLD_MINUTES, 30, 5, 1440),
    companyBookingContactDays: intBetween(env.AIMEAT_COMPANY_BOOKING_CONTACT_DAYS, 30, 1, 3650),
  };
}
