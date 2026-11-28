/**
 * @file src/services/connections/providers-calendar.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The CALENDAR provider: Google Calendar, read-only. A sibling of providers-mail.ts and
 *   built the same way as the Gmail read provider: the same Google client, offline access, PKCE, one
 *   read scope, and read resources whose URLs the node builds itself.
 *
 *   READING ONLY. `calendar.readonly` is the one scope asked for. Google offers scopes that create,
 *   change and delete events, and none of them are requested: a permission that is never requested
 *   cannot be misused, and the consent screen then says "see your calendars" and nothing more. If
 *   writing ever becomes a feature it becomes a second provider entry with its own consent, as mail
 *   did (`google-mail-send`).
 *
 *   THE PRIMARY CALENDAR, AND NO OTHER. A caller names a time window and a count. The host and the
 *   path are fixed here, so no parameter can send the token to another host or read a calendar the
 *   person was merely shared into (see the security comment on ProviderResource).
 * @structure googleCalendar · calendarEventsUrl · isoInstant · clampCount
 * @usage import { googleCalendar } from './providers-calendar.js';
 * @version-history
 *   v1.0.0 — 2026-11-28 — Initial: `google-calendar` with the `events` resource.
 */
import type { OutboundProvider } from './providers-types.js';

/** The one scope: read events and calendar settings, never change them. */
export const CALENDAR_READ_SCOPE = 'https://www.googleapis.com/auth/calendar.readonly';

/** The primary calendar of the signed-in account. Fixed: nothing a caller sends changes it. */
const PRIMARY = 'https://www.googleapis.com/calendar/v3/calendars/primary';

/** events.list takes at most 2500; one answer is held under the node's 4 MB read ceiling at 250. */
const MAX_EVENTS = 250;
const DEFAULT_EVENTS = 100;
/** When a caller names no end, the window is a week. */
const DEFAULT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Google Calendar, read-only.
 *
 * Shares the Google client with YouTube and Gmail, because they are one registered application at
 * Google. The scope is what differs, and the consent screen names it. The account is learned from
 * the primary calendar itself (services/connections/oauth.ts), whose id is the account's address, so
 * no identity scope is added beside the read one.
 */
export function googleCalendar(clientId: string, clientSecret: string, capabilityOn: boolean): OutboundProvider {
  const configured = Boolean(clientId && clientSecret);
  const enabled = capabilityOn && configured;
  return {
    id: 'google-calendar',
    label: 'Google Calendar',
    credentialShape: 'oauth2',
    instanceScoped: false,
    enabled,
    capabilityOn,
    disabledReason: enabled
      ? null
      : !capabilityOn
        ? 'connections capability is off (AIMEAT_CONNECTIONS_ENABLED)'
        : 'no client credentials (AIMEAT_CONNECT_GOOGLE_CLIENT_ID / _SECRET)',
    client: configured ? { id: clientId, secret: clientSecret } : null,
    scopes: [CALENDAR_READ_SCOPE],
    pkce: true,
    tokenAuth: 'body',
    offlineAccess: true,
    // Reading is all it does. It carries no publish capability, so no surface offers it a post box.
    capabilities: ['read-events'],
    sharedDailyLimit: null,
    attachFields: null,
    resources: {
      events: {
        label: 'the events in your calendar',
        requiresScopes: [CALENDAR_READ_SCOPE],
        url: (params) => calendarEventsUrl(params),
      },
    },
    endpoints: () => ({
      authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
      token: 'https://oauth2.googleapis.com/token',
      revoke: 'https://oauth2.googleapis.com/revoke',
    }),
  };
}

/**
 * The events.list URL for a time window. `from` and `to` are ISO 8601 dates or times; `limit` is
 * clamped to 1..250 (default 100); `page_token` carries on from Google's `nextPageToken`.
 * singleEvents expands a recurring event into its occurrences, which orderBy=startTime requires.
 * Throws with a plain sentence on a bad date, as every read resource does.
 */
export function calendarEventsUrl(params: Record<string, unknown>): string {
  const from = params.from === undefined || params.from === null || params.from === ''
    ? new Date()
    : isoInstant(params.from, 'from');
  const to = params.to === undefined || params.to === null || params.to === ''
    ? new Date(from.getTime() + DEFAULT_WINDOW_MS)
    : isoInstant(params.to, 'to');
  if (to.getTime() <= from.getTime()) {
    throw new Error('The end of the window ("to") is before its start ("from"). Name a later end.');
  }
  const u = new URL(`${PRIMARY}/events`);
  u.searchParams.set('timeMin', from.toISOString());
  u.searchParams.set('timeMax', to.toISOString());
  u.searchParams.set('singleEvents', 'true');
  u.searchParams.set('orderBy', 'startTime');
  u.searchParams.set('maxResults', String(clampCount(params.limit)));
  const page = typeof params.page_token === 'string' ? params.page_token.slice(0, 200) : '';
  if (page) u.searchParams.set('pageToken', page);
  return u.toString();
}

/** ISO 8601: a date, or a date and time with an optional fraction and zone. */
const ISO = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

/**
 * A caller's date as an instant, or a sentence naming the field. A bare date is midnight UTC, and a
 * time without a zone is read as UTC too, so the answer never depends on the server's own zone.
 */
function isoInstant(value: unknown, field: 'from' | 'to'): Date {
  const text = typeof value === 'string' ? value.trim() : '';
  const m = ISO.exec(text);
  const month = m ? Number(m[2]) : 0;
  const day = m ? Number(m[3]) : 0;
  const when = m ? new Date(m[4] !== undefined && m[7] === undefined ? `${text}Z` : text) : null;
  if (!m || month < 1 || month > 12 || day < 1 || day > 31 || !when || Number.isNaN(when.getTime())) {
    throw new Error(`"${field}" must be an ISO date or time, such as 2026-12-01 or 2026-12-01T09:00:00+02:00.`);
  }
  return when;
}

/** A caller-supplied count, made safe without an error: 1..250, and 100 when none is given. */
function clampCount(value: unknown): number {
  const n = Number(value);
  if (value === undefined || value === null || value === '' || !Number.isFinite(n)) return DEFAULT_EVENTS;
  return Math.min(Math.max(Math.floor(n), 1), MAX_EVENTS);
}
