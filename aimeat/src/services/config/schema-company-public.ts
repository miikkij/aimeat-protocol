/**
 * @file src/services/config/schema-company-public.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The config rows of a company's public facts and appointment booking
 *   (config/types-company-public.ts). Its own file because schema.ts is at the line ceiling.
 *
 *   AN AI MAY ONLY SWITCH THEM OFF (services/config/strictness.ts). Each of the two switches opens a
 *   route to callers with no account, so off is the strict value: switching one on, or removing a
 *   saved off, is refused to an AI credential with PERSON_REQUIRED on every path that writes settings.
 * @structure COMPANY_PUBLIC_CONFIG_FIELDS
 * @usage import { COMPANY_PUBLIC_CONFIG_FIELDS } from './schema-company-public.js';
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial: features.company_public, features.company_booking,
 *     features.company_booking_hold_minutes and features.company_booking_contact_days
 *     (wish-yrityksen-julkinen-agentti-ja-ajanvaraus).
 */
import type { CompanyPublicConfig } from '../../config/types-company-public.js';
import type { ConfigFieldShape, TightenOnly } from './field-def.js';

const bool = (v: unknown): boolean => typeof v === 'boolean';
const intIn = (min: number, max: number) => (v: unknown): boolean =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/** Off is the strict value: an AI may switch the setting off, and only a person switches it on. */
const offIsStrict = (path: string, whatOnDoes: string): TightenOnly => ({
  order: [],
  loosens: (from, to) => from === false && to === true,
  refusal: () => ({
    details: { setting: path, from: false, to: true },
    message: `Switching ${path} on ${whatOnDoes}, so an AI does not make that change. `
      + 'The operator makes it on the admin Config page, signed in themselves. An AI may still switch it off.',
  }),
});

export const COMPANY_PUBLIC_CONFIG_FIELDS: ConfigFieldShape<keyof CompanyPublicConfig>[] = [
  {
    key: 'companyPublicEnabled', dotPath: 'features.company_public', envVar: 'AIMEAT_COMPANY_PUBLIC',
    type: 'boolean', validate: bool, immutable: false,
    aiMayOnlyTighten: offIsStrict('features.company_public', 'serves companies\' public facts to callers with no account'),
    description: 'A company\'s public facts (opening hours, services, prices) are served to anyone, also to an AI with no account here. '
      + 'The answer comes from the record the company\'s owner wrote, no AI model is called, and nothing is changed. Off by default',
  },
  {
    key: 'companyBookingEnabled', dotPath: 'features.company_booking', envVar: 'AIMEAT_COMPANY_BOOKING',
    type: 'boolean', validate: bool, immutable: false,
    aiMayOnlyTighten: offIsStrict('features.company_booking', 'lets callers with no account ask for a booking'),
    description: 'A person with no account can book a time with a company that switched booking on. The booking is stored only after the person '
      + 'opens the link sent to their email. Needs the public facts setting and outgoing email. Off by default',
  },
  {
    key: 'companyBookingHoldMinutes', dotPath: 'features.company_booking_hold_minutes', envVar: 'AIMEAT_COMPANY_BOOKING_HOLD_MINUTES',
    type: 'number', validate: intIn(5, 1440), immutable: false, range: '5-1440',
    description: 'Minutes a booking request waits for the person to open the link in their email. After that the request is gone and nothing was stored',
  },
  {
    key: 'companyBookingContactDays', dotPath: 'features.company_booking_contact_days', envVar: 'AIMEAT_COMPANY_BOOKING_CONTACT_DAYS',
    type: 'number', validate: intIn(1, 3650), immutable: false, range: '1-3650',
    description: 'Days after the booked time that the booker\'s name and email are kept. After that they are removed and the booking stays without them',
  },
];
