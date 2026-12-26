/**
 * @file src/services/connections/internal/providers-calendar.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The CALENDAR providers: Google Calendar and the Microsoft (Outlook) calendar, each as a
 *   READ/WRITE pair in the shape the mail providers set (providers-mail.ts). Reading what is coming up
 *   and adding an event are different consent: a person who lets their AI see their week has not
 *   thereby let it write into it, and a permission that is never requested cannot be misused.
 *
 *     google-calendar           reads the events of the main Google calendar (calendar.readonly)
 *     google-calendar-write     adds an event to a calendar the person owns (calendar.events.owned)
 *     microsoft-calendar        reads events and the list of calendars (Calendars.ReadBasic)
 *     microsoft-calendar-write  adds an event (Calendars.ReadWrite)
 *
 *   A READ CONNECTION NEVER WRITES, AND A WRITE CONNECTION NEVER READS. The read providers declare no
 *   write resource, so services/connections/write.ts has nothing to send through them. The write
 *   providers declare one write resource, `event`, and no read resource: neither provider offers a
 *   scope that only creates, so the consent screen at the provider says more than this node does
 *   (Google: "see, create, change, and delete events on Google calendars you own"; Microsoft: "have
 *   full access to user calendars"), and the narrowing is here. Nothing in this file changes or
 *   deletes an event, and nothing shares a calendar: the sharing scopes (calendar.acls,
 *   Calendars.ReadWrite.Shared) are not requested.
 *
 *   THE CALLER NAMES THE CALENDAR AND THE NODE BUILDS THE ADDRESS. A caller gives a title, a start, an
 *   end, a place, a note and optionally a calendar id (calendar-event.ts checks each one). The host,
 *   the path and the verb are fixed here, so no parameter can send the token to another host. An
 *   event carries no attendee, so neither provider sends an invitation in the person's name.
 *
 *   EVERY WRITE IS RECORDED. The `event` resource declares `history`, so the connection's history
 *   keeps what was written, by whom and where it is (services/connections/write-history.ts), and the
 *   same event asked twice is written once.
 *
 *   SCOPES AND ENDPOINTS were read from the providers' own documentation on 2026-12-05: Google
 *   Calendar API "Choose scopes" and events.insert; Microsoft Graph "Create event", "List
 *   calendarView", "List calendars" and the permissions reference. Calendars.ReadBasic is the least
 *   privileged Microsoft read: it leaves out an event's body and attachments.
 *
 *   THE STAND-IN. `standIn` is a local address that answers in place of the provider, for the sandbox
 *   and the tests (scripts/lib/fake-calendar.ts, behind AIMEAT_CONNECT_FAKE_BASE_URL, which nothing
 *   else sets and which a public node reports as a test switch). A real node passes none.
 * @structure googleCalendar · googleCalendarWrite · microsoftCalendar · microsoftCalendarWrite ·
 *   calendarEventsUrl · CALENDAR_PROVIDER_IDS
 * @usage import { googleCalendar, googleCalendarWrite } from './providers-calendar.js';
 * @version-history
 *   v1.1.0 — 2026-12-05 — `google-calendar-write`, `microsoft-calendar` and `microsoft-calendar-write`;
 *     each provider takes a stand-in address for the sandbox and the tests.
 *   v1.0.0 — 2026-11-28 — Initial: `google-calendar` with the `events` resource.
 */
import { createHash } from 'node:crypto';
import type { OAuthEndpoints, OutboundProvider, ProviderWriteResource } from './providers-types.js';
import { microsoftEndpoints } from './providers-microsoft.js';
import { eventLabel, nextDay, readEvent, type CalendarEvent } from './calendar-event.js';

/** Read events and calendar settings, never change them. */
export const CALENDAR_READ_SCOPE = 'https://www.googleapis.com/auth/calendar.readonly';
/**
 * Events on calendars the person OWNS. Narrower than calendar.events, which also reaches every
 * calendar somebody shared with them. events.insert accepts it (Google, events.insert, Authorization).
 */
export const CALENDAR_WRITE_SCOPE = 'https://www.googleapis.com/auth/calendar.events.owned';
/** Which account this is. The write scope cannot read the primary calendar's own record. */
const GOOGLE_EMAIL_SCOPE = 'https://www.googleapis.com/auth/userinfo.email';

/** Microsoft: read events without their body and attachments. The least privileged read. */
export const MS_CALENDAR_READ_SCOPE = 'Calendars.ReadBasic';
/** Microsoft: the only scope "Create event" accepts. */
export const MS_CALENDAR_WRITE_SCOPE = 'Calendars.ReadWrite';

/** The four calendar providers, so a page or a setting can ask whether a provider is one. */
export const CALENDAR_PROVIDER_IDS = ['google-calendar', 'google-calendar-write', 'microsoft-calendar', 'microsoft-calendar-write'] as const;

const GOOGLE_API = 'https://www.googleapis.com';
const GRAPH_API = 'https://graph.microsoft.com';

/** The client the stand-in accepts. It reaches a loopback address and nothing else. */
const STAND_IN_CLIENT = { id: 'calendar-stand-in', secret: 'calendar-stand-in' };

/** events.list takes at most 2500; one answer is held under the node's 4 MB read ceiling at 250. */
const MAX_EVENTS = 250;
const DEFAULT_EVENTS = 100;
/** When a caller names no end, the window is a week. */
const DEFAULT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** A Google calendar id: an address, such as abc123@group.calendar.google.com. */
const GOOGLE_CALENDAR_ID = /^[A-Za-z0-9._%+#@-]{1,254}$/;
/** A Graph calendar id: URL-safe base64. */
const GRAPH_CALENDAR_ID = /^[A-Za-z0-9_=+-]{1,300}$/;

function off(capabilityOn: boolean, configured: boolean, names: string): string | null {
  if (capabilityOn && configured) return null;
  return !capabilityOn
    ? 'connections capability is off (AIMEAT_CONNECTIONS_ENABLED)'
    : `no client credentials (${names})`;
}

const GOOGLE_NAMES = 'AIMEAT_CONNECT_GOOGLE_CLIENT_ID / _SECRET';
const MICROSOFT_NAMES = 'AIMEAT_CONNECT_MICROSOFT_CLIENT_ID / _SECRET';

/** The client this provider talks as: the configured one, or the stand-in's own. */
function clientOf(clientId: string, clientSecret: string, standIn: string): { id: string; secret: string } | null {
  if (clientId && clientSecret) return { id: clientId, secret: clientSecret };
  return standIn ? STAND_IN_CLIENT : null;
}

function googleEndpoints(standIn: string): OAuthEndpoints {
  return standIn
    ? { authorize: `${standIn}/authorize`, token: `${standIn}/token`, revoke: `${standIn}/revoke` }
    : {
      authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
      token: 'https://oauth2.googleapis.com/token',
      revoke: 'https://oauth2.googleapis.com/revoke',
    };
}

/** Microsoft's three addresses, or the stand-in's. Revoking stays local, as for every Microsoft provider. */
function graphEndpoints(standIn: string, tenant: string): OAuthEndpoints {
  return standIn
    ? { authorize: `${standIn}/authorize`, token: `${standIn}/token`, revoke: null }
    : microsoftEndpoints(tenant);
}

// ── Google ───────────────────────────────────────────────────────────────────────────────────

/**
 * Google Calendar, read-only.
 *
 * Shares the Google client with YouTube and Gmail, because they are one registered application at
 * Google. The scope is what differs, and the consent screen names it. The account is learned from
 * the primary calendar itself (services/connections/oauth.ts), whose id is the account's address, so
 * no identity scope is added beside the read one.
 *
 * THE PRIMARY CALENDAR, AND NO OTHER, for reading: a caller names a time window and a count.
 */
export function googleCalendar(clientId: string, clientSecret: string, capabilityOn: boolean, standIn = ''): OutboundProvider {
  const client = clientOf(clientId, clientSecret, standIn);
  const enabled = capabilityOn && Boolean(client);
  const api = standIn || GOOGLE_API;
  return {
    id: 'google-calendar',
    label: 'Google Calendar',
    credentialShape: 'oauth2',
    instanceScoped: false,
    enabled,
    capabilityOn,
    disabledReason: off(capabilityOn, Boolean(client), GOOGLE_NAMES),
    client,
    scopes: [CALENDAR_READ_SCOPE],
    pkce: true,
    tokenAuth: 'body',
    offlineAccess: true,
    // Reading is all it does. It carries no publish capability, so no surface offers it a post box.
    capabilities: ['read-events'],
    sharedDailyLimit: null,
    attachFields: null,
    identityUrl: `${api}/calendar/v3/calendars/primary`,
    resources: {
      events: {
        label: 'the events in your calendar',
        requiresScopes: [CALENDAR_READ_SCOPE],
        url: (params) => calendarEventsUrl(params, `${api}/calendar/v3/calendars/primary`),
      },
    },
    endpoints: () => googleEndpoints(standIn),
  };
}

/**
 * Google Calendar, writing: one new event in a calendar the person owns.
 *
 * A SECOND PROVIDER RATHER THAN A WIDER SCOPE on the first, for the reason the mail pair gives. The
 * write scope cannot read the primary calendar's record, so the account is learned from userinfo
 * with the email scope, as `google-mail-send` learns it.
 */
export function googleCalendarWrite(clientId: string, clientSecret: string, capabilityOn: boolean, standIn = ''): OutboundProvider {
  const client = clientOf(clientId, clientSecret, standIn);
  const enabled = capabilityOn && Boolean(client);
  const api = standIn || GOOGLE_API;
  return {
    id: 'google-calendar-write',
    label: 'Google Calendar (writing)',
    credentialShape: 'oauth2',
    instanceScoped: false,
    enabled,
    capabilityOn,
    disabledReason: off(capabilityOn, Boolean(client), GOOGLE_NAMES),
    client,
    scopes: [CALENDAR_WRITE_SCOPE, GOOGLE_EMAIL_SCOPE],
    pkce: true,
    tokenAuth: 'body',
    offlineAccess: true,
    capabilities: ['write-events'],
    sharedDailyLimit: null,
    attachFields: null,
    identityUrl: `${api}/oauth2/v3/userinfo`,
    writeResources: {
      event: {
        label: 'an event in your calendar',
        requiresScopes: [CALENDAR_WRITE_SCOPE],
        method: 'POST',
        url(params) {
          const event = readEvent(params, GOOGLE_CALENDAR_ID);
          return `${api}/calendar/v3/calendars/${encodeURIComponent(event.calendar ?? 'primary')}/events`;
        },
        body: (params) => googleEventBody(readEvent(params, GOOGLE_CALENDAR_ID)),
        history: {
          label: (params) => eventLabel(readEvent(params, GOOGLE_CALENDAR_ID)),
          ref: (data) => linkOf(data, 'htmlLink'),
        },
      } satisfies ProviderWriteResource,
    },
    endpoints: () => googleEndpoints(standIn),
  };
}

/** The Events resource events.insert takes: only `start` and `end` are required. */
function googleEventBody(event: CalendarEvent): Record<string, unknown> {
  const zone = event.timeZone ? { timeZone: event.timeZone } : {};
  return {
    summary: event.title,
    ...(event.place ? { location: event.place } : {}),
    ...(event.note ? { description: event.note } : {}),
    // An all-day event's end is the day AFTER its last day at Google (the end is exclusive).
    start: event.allDay ? { date: event.start } : { dateTime: event.start, ...zone },
    end: event.allDay ? { date: nextDay(event.end) } : { dateTime: event.end, ...zone },
  };
}

/**
 * The events.list URL for a time window. `from` and `to` are ISO 8601 dates or times; `limit` is
 * clamped to 1..250 (default 100); `page_token` carries on from Google's `nextPageToken`.
 * singleEvents expands a recurring event into its occurrences, which orderBy=startTime requires.
 * Throws with a plain sentence on a bad date, as every read resource does.
 */
export function calendarEventsUrl(params: Record<string, unknown>, calendar = `${GOOGLE_API}/calendar/v3/calendars/primary`): string {
  const { from, to } = windowOf(params);
  const u = new URL(`${calendar}/events`);
  u.searchParams.set('timeMin', from.toISOString());
  u.searchParams.set('timeMax', to.toISOString());
  u.searchParams.set('singleEvents', 'true');
  u.searchParams.set('orderBy', 'startTime');
  u.searchParams.set('maxResults', String(clampCount(params.limit)));
  const page = typeof params.page_token === 'string' ? params.page_token.slice(0, 200) : '';
  if (page) u.searchParams.set('pageToken', page);
  return u.toString();
}

// ── Microsoft ────────────────────────────────────────────────────────────────────────────────

/**
 * The Microsoft calendar (Outlook, Microsoft 365), reading: the events of a time window and the list
 * of the person's calendars. The same app registration as the Outlook mail pair, the same three
 * Microsoft differences (the tenant in the URL, `offline_access` as a scope, the identity from `/me`
 * with `User.Read`).
 */
export function microsoftCalendar(clientId: string, clientSecret: string, tenant: string, capabilityOn: boolean, standIn = ''): OutboundProvider {
  const client = clientOf(clientId, clientSecret, standIn);
  const api = standIn || GRAPH_API;
  return {
    id: 'microsoft-calendar',
    label: 'Microsoft Calendar',
    credentialShape: 'oauth2',
    instanceScoped: false,
    enabled: capabilityOn && Boolean(client),
    capabilityOn,
    disabledReason: off(capabilityOn, Boolean(client), MICROSOFT_NAMES),
    client,
    scopes: [MS_CALENDAR_READ_SCOPE, 'User.Read', 'offline_access'],
    pkce: true,
    tokenAuth: 'body',
    offlineAccess: false,
    capabilities: ['read-events'],
    sharedDailyLimit: null,
    attachFields: null,
    identityUrl: `${api}/v1.0/me`,
    resources: {
      events: {
        label: 'the events in your calendar',
        requiresScopes: [MS_CALENDAR_READ_SCOPE],
        url: (params) => graphEventsUrl(params, `${api}/v1.0`),
      },
      calendars: {
        label: 'the list of your calendars',
        requiresScopes: [MS_CALENDAR_READ_SCOPE],
        url: () => `${api}/v1.0/me/calendars?$select=id,name,canEdit,isDefaultCalendar,owner`,
      },
    },
    endpoints: (_instance, forTenant) => graphEndpoints(standIn, forTenant || tenant),
  };
}

/** The Microsoft calendar, writing: one new event in the default calendar or a named one. */
export function microsoftCalendarWrite(clientId: string, clientSecret: string, tenant: string, capabilityOn: boolean, standIn = ''): OutboundProvider {
  const client = clientOf(clientId, clientSecret, standIn);
  const api = standIn || GRAPH_API;
  return {
    id: 'microsoft-calendar-write',
    label: 'Microsoft Calendar (writing)',
    credentialShape: 'oauth2',
    instanceScoped: false,
    enabled: capabilityOn && Boolean(client),
    capabilityOn,
    disabledReason: off(capabilityOn, Boolean(client), MICROSOFT_NAMES),
    client,
    scopes: [MS_CALENDAR_WRITE_SCOPE, 'User.Read', 'offline_access'],
    pkce: true,
    tokenAuth: 'body',
    offlineAccess: false,
    capabilities: ['write-events'],
    sharedDailyLimit: null,
    attachFields: null,
    identityUrl: `${api}/v1.0/me`,
    writeResources: {
      event: {
        label: 'an event in your calendar',
        requiresScopes: [MS_CALENDAR_WRITE_SCOPE],
        method: 'POST',
        url(params) {
          const event = readEvent(params, GRAPH_CALENDAR_ID);
          return event.calendar
            ? `${api}/v1.0/me/calendars/${encodeURIComponent(event.calendar)}/events`
            : `${api}/v1.0/me/calendar/events`;
        },
        body: (params) => graphEventBody(readEvent(params, GRAPH_CALENDAR_ID)),
        history: {
          label: (params) => eventLabel(readEvent(params, GRAPH_CALENDAR_ID)),
          ref: (data) => linkOf(data, 'webLink'),
        },
      } satisfies ProviderWriteResource,
    },
    endpoints: (_instance, forTenant) => graphEndpoints(standIn, forTenant || tenant),
  };
}

/**
 * The event "Create event" takes. Times go as UTC: Graph's list of zone names is Windows' own plus a
 * short list that leaves out many IANA names, and an instant in UTC needs none of them. An all-day
 * event runs from midnight to the midnight after its last day. `transactionId` is derived from the
 * event itself, so a repeated request is one event at Graph too.
 */
function graphEventBody(event: CalendarEvent): Record<string, unknown> {
  const at = (instant: string): { dateTime: string; timeZone: string } => ({ dateTime: instant.replace(/Z$/, ''), timeZone: 'UTC' });
  const day = (date: string): { dateTime: string; timeZone: string } => ({ dateTime: `${date}T00:00:00`, timeZone: 'UTC' });
  return {
    subject: event.title,
    ...(event.note ? { body: { contentType: 'text', content: event.note } } : {}),
    ...(event.place ? { location: { displayName: event.place } } : {}),
    ...(event.allDay ? { isAllDay: true } : {}),
    start: event.allDay ? day(event.start) : at(event.start),
    end: event.allDay ? day(nextDay(event.end)) : at(event.end),
    transactionId: createHash('sha256').update(eventLabel(event)).digest('hex').slice(0, 32),
  };
}

/**
 * The calendarView URL for a time window: the default calendar, or the one `calendar` names (an id
 * from the `calendars` resource). `limit` is clamped to 1..250; `page_token` is the `$skip` of the
 * last answer's @odata.nextLink.
 */
function graphEventsUrl(params: Record<string, unknown>, base: string): string {
  const { from, to } = windowOf(params);
  const named = typeof params.calendar === 'string' ? params.calendar.trim() : '';
  if (named && named !== 'default' && named !== 'primary' && !GRAPH_CALENDAR_ID.test(named)) {
    throw new Error('That is not a calendar id. Leave "calendar" out to read the main calendar, or take an id from the calendars list.');
  }
  const where = named && named !== 'default' && named !== 'primary'
    ? `me/calendars/${encodeURIComponent(named)}/calendarView`
    : 'me/calendar/calendarView';
  const u = new URL(`${base}/${where}`);
  u.searchParams.set('startDateTime', from.toISOString());
  u.searchParams.set('endDateTime', to.toISOString());
  u.searchParams.set('$orderby', 'start/dateTime');
  u.searchParams.set('$top', String(clampCount(params.limit)));
  u.searchParams.set('$select', 'subject,start,end,isAllDay,location,showAs,isCancelled,organizer,webLink');
  const skip = Number(params.page_token);
  if (Number.isInteger(skip) && skip > 0 && skip < 100_000) u.searchParams.set('$skip', String(skip));
  return u.toString();
}

// ── Shared ───────────────────────────────────────────────────────────────────────────────────

/** A link out of a provider's answer, when it is an https address or the stand-in's own. */
function linkOf(data: unknown, field: string): string | null {
  const value = data && typeof data === 'object' ? (data as Record<string, unknown>)[field] : undefined;
  return typeof value === 'string' && /^https?:\/\//.test(value) && value.length <= 2000 ? value : null;
}

/** The time window a read names: from now for a week when nothing is said. */
function windowOf(params: Record<string, unknown>): { from: Date; to: Date } {
  const from = params.from === undefined || params.from === null || params.from === ''
    ? new Date()
    : isoInstant(params.from, 'from');
  const to = params.to === undefined || params.to === null || params.to === ''
    ? new Date(from.getTime() + DEFAULT_WINDOW_MS)
    : isoInstant(params.to, 'to');
  if (to.getTime() <= from.getTime()) {
    throw new Error('The end of the window ("to") is before its start ("from"). Name a later end.');
  }
  return { from, to };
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
