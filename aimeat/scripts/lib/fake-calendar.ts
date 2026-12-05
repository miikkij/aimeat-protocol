/**
 * @file scripts/lib/fake-calendar.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The stand-in behind the four calendar providers in the sandbox and the tests: a Google
 *   Calendar and a Microsoft Graph calendar that answer on a loopback address, so connecting a
 *   calendar, reading it and adding an event can be run end to end with no account at either company.
 *   The node reaches it when AIMEAT_CONNECT_FAKE_BASE_URL is set (services/connections/providers.ts),
 *   under `/standin/google` and `/standin/microsoft` of the test mailbox's server
 *   (scripts/lib/fake-mail-server.ts).
 *
 *   NO REAL PROVIDER IS CALLED. It answers what the node's calendar providers ask and nothing else:
 *     - an authorization round: a consent page that names the permissions asked, in the provider's
 *       own words, with Allow and Cancel; the token and revoke endpoints
 *     - Google: userinfo, the primary calendar's record, events.list, events.insert
 *     - Microsoft: /me, the list of calendars, calendarView, "Create event"
 *     - a page per provider that shows the calendar, so a person can see an event land
 *
 *   IT HOLDS THE PERMISSIONS AS THE PROVIDERS DO. A token carries the scopes its consent granted,
 *   and each call checks them: a token with the read scope alone is refused a write with the
 *   provider's own 403, and a revoked token is refused everything. That is what lets the sandbox show
 *   that a read connection cannot write, at the provider as well as at the node.
 *
 *   The events are kept in memory and are gone when the server stops.
 * @structure createCalendarStandIn(origin) → { handle(req, res, url) }
 * @usage const calendars = createCalendarStandIn(() => `http://127.0.0.1:${port}`); if (await calendars.handle(req, res, url)) return;
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, connections to the entrepreneur's own programs).
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';

type Provider = 'google' | 'microsoft';

/** The invented accounts the stand-in signs in as. */
export const STAND_IN_ACCOUNTS: Record<Provider, string> = {
  google: 'alice.salon@gmail.example',
  microsoft: 'alice@salon.example',
};

const NAMES: Record<Provider, string> = { google: 'Google', microsoft: 'Microsoft' };

/** What each scope lets an app do, in the provider's own words (their documentation, 2026-12-05). */
const SCOPE_WORDS: Record<string, string> = {
  'https://www.googleapis.com/auth/calendar.readonly': 'See and download any calendar you can access using your Calendar.',
  'https://www.googleapis.com/auth/calendar.events.owned': 'See, create, change, and delete events on Google calendars you own.',
  'https://www.googleapis.com/auth/userinfo.email': 'See your primary Google Account email address.',
  'Calendars.ReadBasic': 'Read basic details of user calendars.',
  'Calendars.ReadWrite': 'Have full access to user calendars.',
  'User.Read': 'Sign you in and read your profile.',
  offline_access: 'Maintain access to data you have given it access to.',
};

const GOOGLE_READ = ['https://www.googleapis.com/auth/calendar.readonly', 'https://www.googleapis.com/auth/calendar'];
const GOOGLE_WRITE = ['https://www.googleapis.com/auth/calendar.events.owned', 'https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/calendar'];
const GRAPH_READ = ['Calendars.ReadBasic', 'Calendars.Read', 'Calendars.ReadWrite'];
const GRAPH_WRITE = ['Calendars.ReadWrite'];

/** A second calendar per account, so naming a calendar can be tried. */
const SECOND_CALENDAR: Record<Provider, { id: string; name: string }> = {
  google: { id: 'salon-bookings@group.calendar.google.example', name: 'Salon bookings' },
  microsoft: { id: 'AAMkStandInSalonBookings=', name: 'Salon bookings' },
};
const GRAPH_DEFAULT_ID = 'AAMkStandInDefault=';

interface StoredEvent {
  id: string;
  /** 'primary', or the second calendar's id. */
  calendar: string;
  title: string;
  allDay: boolean;
  /** Timed: a UTC instant. All day: a date; `end` is then the day after the last day. */
  start: string;
  end: string;
  place: string;
  note: string;
  created: string;
  /** How it came to be: part of the sample, or written through the node. */
  source: 'sample' | 'written';
  transactionId?: string;
}

const b64 = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');
function unb64<T>(text: string): T | null {
  try { return JSON.parse(Buffer.from(text, 'base64url').toString('utf8')) as T; } catch { return null; }
}

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));

function json(res: ServerResponse, status: number, body: unknown): true {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
  return true;
}

function page(res: ServerResponse, status: number, title: string, body: string): true {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
body{font:16px/1.5 system-ui,sans-serif;margin:0;background:#f4f4f1;color:#1a1a2e}
main{max-width:560px;margin:32px auto;background:#fff;border:2px solid #1a1a2e;padding:24px 28px}
h1{font-size:22px;margin:0 0 4px}
.tag{display:inline-block;font:700 12px ui-monospace,monospace;background:#ffb52e;border:1px solid #1a1a2e;padding:1px 8px;margin-bottom:12px}
ul{padding-left:20px}
li{margin:6px 0}
.row{display:flex;gap:12px;margin-top:20px}
a.btn{display:inline-block;padding:10px 18px;border:2px solid #1a1a2e;color:#1a1a2e;text-decoration:none;font-weight:700}
a.btn.go{background:#1a1a2e;color:#fff}
table{border-collapse:collapse;width:100%;margin-top:12px}
td,th{text-align:left;padding:6px 8px;border-bottom:1px solid #ddd;vertical-align:top;font-size:14px}
.new{background:#fff6e0}
small{color:#5b6270}
</style></head><body><main>${body}</main></body></html>`);
  return true;
}

async function readRaw(req: IncomingMessage): Promise<string> {
  return new Promise((done) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => done(raw));
  });
}

/** The sample events an account starts with, counted from the moment the server starts. */
function sampleEvents(now: number): StoredEvent[] {
  const day = 86_400_000;
  const at = (days: number, hour: number, minute = 0): string => {
    const d = new Date(now + days * day);
    d.setUTCHours(hour, minute, 0, 0);
    return d.toISOString().replace(/\.\d{3}Z$/, 'Z');
  };
  const created = new Date(now - 3 * day).toISOString();
  return [
    { id: 'sample-1', calendar: 'primary', title: 'Bob: haircut', allDay: false, start: at(1, 8), end: at(1, 8, 45), place: 'Salon, chair 2', note: '', created, source: 'sample' },
    { id: 'sample-2', calendar: 'primary', title: 'Supplier call', allDay: false, start: at(2, 12), end: at(2, 12, 30), place: '', note: 'Colour order for January', created, source: 'sample' },
    { id: 'sample-3', calendar: 'primary', title: 'Carol: colour and cut', allDay: false, start: at(3, 9), end: at(3, 11), place: 'Salon, chair 1', note: '', created, source: 'sample' },
  ];
}

export interface CalendarStandIn {
  /** Answers a request under /standin/…; false when the path is not the stand-in's. */
  handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean>;
  /** The events of one provider's account, for a test to read. */
  events(provider: Provider): readonly StoredEvent[];
}

/** `origin` answers the server's own address, which the links to the calendar page are built from. */
export function createCalendarStandIn(origin: () => string): CalendarStandIn {
  const now = Date.now();
  const store: Record<Provider, StoredEvent[]> = { google: sampleEvents(now), microsoft: sampleEvents(now) };
  const revoked = new Set<string>();

  /** The scopes a request's token carries, or null when it carries no token of this stand-in. */
  const scopesOf = (req: IncomingMessage, provider: Provider): string[] | null => {
    const token = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    if (!token.startsWith('cal-at-') || revoked.has(token)) return null;
    const claims = unb64<{ p: Provider; s: string[] }>(token.slice('cal-at-'.length).split('.')[0] ?? '');
    return claims && claims.p === provider && Array.isArray(claims.s) ? claims.s : null;
  };
  const has = (scopes: string[], any: string[]): boolean => any.some((s) => scopes.includes(s));
  const viewLink = (provider: Provider, id: string): string => `${origin()}/standin/${provider}/calendar/view?event=${encodeURIComponent(id)}`;

  const inWindow = (e: StoredEvent, from: number, to: number): boolean => {
    const start = Date.parse(e.allDay ? `${e.start}T00:00:00Z` : e.start);
    const end = Date.parse(e.allDay ? `${e.end}T00:00:00Z` : e.end);
    return end > from && start < to;
  };
  const sorted = (list: StoredEvent[]): StoredEvent[] => [...list].sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));

  // ── The authorization round ────────────────────────────────────────────────────────────────

  function consent(res: ServerResponse, provider: Provider, url: URL): true {
    const scopes = (url.searchParams.get('scope') ?? '').split(/[\s,]+/).filter(Boolean);
    const allow = new URL(`${origin()}/standin/${provider}/approve`);
    for (const name of ['redirect_uri', 'state', 'scope']) allow.searchParams.set(name, url.searchParams.get(name) ?? '');
    const cancel = new URL(allow);
    cancel.searchParams.set('deny', '1');
    return page(res, 200, `${NAMES[provider]} stand-in: allow access`, `
<div class="tag">LOCAL STAND-IN</div>
<h1>An application wants to reach your ${esc(NAMES[provider])} account</h1>
<p><small>This page stands in for ${esc(NAMES[provider])}'s own consent screen. No real ${esc(NAMES[provider])} account is involved: the account is <b>${esc(STAND_IN_ACCOUNTS[provider])}</b>, kept by this sandbox.</small></p>
<p>If you allow, it will be able to:</p>
<ul>${scopes.map((s) => `<li>${esc(SCOPE_WORDS[s] ?? s)}<br><small>${esc(s)}</small></li>`).join('')}</ul>
<div class="row"><a class="btn go" id="allow" href="${esc(allow.toString())}">Allow</a><a class="btn" id="cancel" href="${esc(cancel.toString())}">Cancel</a></div>`);
  }

  function approve(res: ServerResponse, provider: Provider, url: URL): true {
    let back: URL;
    try { back = new URL(url.searchParams.get('redirect_uri') ?? ''); } catch { return json(res, 400, { error: 'invalid_request', error_description: 'redirect_uri is missing' }); }
    // A stand-in sends a browser only to this machine.
    if (!/^(localhost|127\.0\.0\.1|\[::1\]|[a-z0-9.-]+\.localhost)$/i.test(back.hostname)) {
      return json(res, 400, { error: 'invalid_request', error_description: 'the stand-in redirects only to a loopback address' });
    }
    back.searchParams.set('state', url.searchParams.get('state') ?? '');
    if (url.searchParams.get('deny')) back.searchParams.set('error', 'access_denied');
    else {
      const scopes = (url.searchParams.get('scope') ?? '').split(/[\s,]+/).filter(Boolean);
      back.searchParams.set('code', `cal-code-${b64({ p: provider, s: scopes })}.${randomBytes(6).toString('hex')}`);
    }
    res.writeHead(302, { Location: back.toString() });
    res.end();
    return true;
  }

  async function token(req: IncomingMessage, res: ServerResponse, provider: Provider): Promise<true> {
    const form = new URLSearchParams(await readRaw(req));
    const grant = form.get('grant_type');
    const carried = grant === 'authorization_code'
      ? (form.get('code') ?? '').replace(/^cal-code-/, '')
      : grant === 'refresh_token' ? (form.get('refresh_token') ?? '').replace(/^cal-rt-/, '') : '';
    const claims = unb64<{ p: Provider; s: string[] }>(carried.split('.')[0] ?? '');
    if (!claims || claims.p !== provider || revoked.has(form.get('refresh_token') ?? '')) {
      return json(res, 400, { error: 'invalid_grant', error_description: 'The stand-in did not issue that code or token.' });
    }
    const body = b64({ p: provider, s: claims.s });
    return json(res, 200, {
      access_token: `cal-at-${body}.${randomBytes(8).toString('hex')}`,
      refresh_token: `cal-rt-${body}.${randomBytes(8).toString('hex')}`,
      expires_in: 3600, token_type: 'Bearer', scope: claims.s.join(' '),
    });
  }

  // ── The calendar page a person looks at ────────────────────────────────────────────────────

  function view(res: ServerResponse, provider: Provider, url: URL): true {
    const marked = url.searchParams.get('event') ?? '';
    // An all-day event is stored with the day after its last day as its end, as both providers do.
    const lastDay = (e: StoredEvent): string => new Date(Date.parse(`${e.end}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    const when = (e: StoredEvent): string => (e.allDay
      ? `${e.start}${lastDay(e) > e.start ? ` to ${lastDay(e)}` : ''} (all day)`
      : `${e.start.replace('T', ' ').replace(/:00Z$/, ' UTC')} to ${e.end.slice(11, 16)}`);
    const calendarName = (e: StoredEvent): string => (e.calendar === 'primary' ? 'Main calendar' : SECOND_CALENDAR[provider].name);
    const rows = sorted(store[provider]).map((e) => `<tr class="${e.source === 'written' ? 'new' : ''}"${e.id === marked ? ' id="marked"' : ''}>
<td>${esc(when(e))}</td><td><b>${esc(e.title)}</b>${e.place ? `<br><small>${esc(e.place)}</small>` : ''}${e.note ? `<br><small>${esc(e.note)}</small>` : ''}</td>
<td>${esc(calendarName(e))}</td><td>${e.source === 'written' ? 'written through the node' : 'sample'}</td></tr>`).join('');
    return page(res, 200, `${NAMES[provider]} stand-in: calendar`, `
<div class="tag">LOCAL STAND-IN</div>
<h1>${esc(NAMES[provider])} calendar of ${esc(STAND_IN_ACCOUNTS[provider])}</h1>
<p><small>This page stands in for the calendar at ${esc(NAMES[provider])}. A highlighted row was written through a connection of the node.</small></p>
<table><tr><th>When</th><th>What</th><th>Calendar</th><th>From</th></tr>${rows}</table>`);
  }

  // ── Google ─────────────────────────────────────────────────────────────────────────────────

  const googleDenied = (res: ServerResponse): true => json(res, 403, { error: { code: 403, message: 'Request had insufficient authentication scopes.', status: 'PERMISSION_DENIED' } });

  const googleEvent = (e: StoredEvent): Record<string, unknown> => ({
    kind: 'calendar#event', id: e.id, status: 'confirmed', htmlLink: viewLink('google', e.id),
    created: e.created, updated: e.created, summary: e.title,
    ...(e.place ? { location: e.place } : {}), ...(e.note ? { description: e.note } : {}),
    creator: { email: STAND_IN_ACCOUNTS.google }, organizer: { email: STAND_IN_ACCOUNTS.google, self: true },
    start: e.allDay ? { date: e.start } : { dateTime: e.start, timeZone: 'UTC' },
    end: e.allDay ? { date: e.end } : { dateTime: e.end, timeZone: 'UTC' },
  });

  /** The calendar a Google path names, or null when the account has none by that id. */
  const googleCalendar = (id: string): string | null => {
    if (id === 'primary' || id === STAND_IN_ACCOUNTS.google) return 'primary';
    return id === SECOND_CALENDAR.google.id ? id : null;
  };

  async function google(req: IncomingMessage, res: ServerResponse, path: string, url: URL): Promise<boolean> {
    const scopes = scopesOf(req, 'google');
    if (!scopes) return json(res, 401, { error: { code: 401, message: 'Invalid Credentials', status: 'UNAUTHENTICATED' } });
    if (path === '/oauth2/v3/userinfo') {
      if (!scopes.includes('https://www.googleapis.com/auth/userinfo.email')) return googleDenied(res);
      return json(res, 200, { sub: 'stand-in-google-1', email: STAND_IN_ACCOUNTS.google, email_verified: true });
    }
    if (path === '/calendar/v3/calendars/primary') {
      if (!has(scopes, GOOGLE_READ)) return googleDenied(res);
      return json(res, 200, { kind: 'calendar#calendar', id: STAND_IN_ACCOUNTS.google, summary: STAND_IN_ACCOUNTS.google, timeZone: 'Europe/Helsinki' });
    }
    const m = /^\/calendar\/v3\/calendars\/([^/]+)\/events$/.exec(path);
    if (!m) return json(res, 404, { error: { code: 404, message: 'Not Found' } });
    const calendar = googleCalendar(decodeURIComponent(m[1]!));
    if (!calendar) return json(res, 404, { error: { code: 404, message: 'Not Found', status: 'NOT_FOUND' } });
    if (req.method === 'GET') {
      if (!has(scopes, [...GOOGLE_READ, ...GOOGLE_WRITE])) return googleDenied(res);
      const from = Date.parse(url.searchParams.get('timeMin') ?? '') || 0;
      const to = Date.parse(url.searchParams.get('timeMax') ?? '') || Number.MAX_SAFE_INTEGER;
      const max = Math.max(1, Math.min(2500, Number(url.searchParams.get('maxResults')) || 250));
      const items = sorted(store.google.filter((e) => e.calendar === calendar && inWindow(e, from, to))).slice(0, max);
      return json(res, 200, { kind: 'calendar#events', summary: STAND_IN_ACCOUNTS.google, timeZone: 'Europe/Helsinki', items: items.map(googleEvent) });
    }
    if (req.method === 'POST') {
      if (!has(scopes, GOOGLE_WRITE)) return googleDenied(res);
      const body = unjson(await readRaw(req));
      const start = body.start as { date?: string; dateTime?: string } | undefined;
      const end = body.end as { date?: string; dateTime?: string } | undefined;
      if (!start || !end || (!start.date && !start.dateTime) || (!end.date && !end.dateTime)) {
        return json(res, 400, { error: { code: 400, message: 'Missing end time.', status: 'INVALID_ARGUMENT' } });
      }
      const event: StoredEvent = {
        id: randomBytes(13).toString('hex'), calendar, title: String(body.summary ?? ''), allDay: Boolean(start.date),
        start: start.date ?? instant(start.dateTime!), end: end.date ?? instant(end.dateTime!),
        place: String(body.location ?? ''), note: String(body.description ?? ''), created: new Date().toISOString(), source: 'written',
      };
      store.google.push(event);
      return json(res, 200, googleEvent(event));
    }
    return json(res, 405, { error: { code: 405, message: 'Method Not Allowed' } });
  }

  // ── Microsoft ──────────────────────────────────────────────────────────────────────────────

  const graphDenied = (res: ServerResponse): true => json(res, 403, { error: { code: 'ErrorAccessDenied', message: 'Access is denied. Check credentials and try again.' } });

  const graphEvent = (e: StoredEvent): Record<string, unknown> => ({
    id: e.id, subject: e.title, isAllDay: e.allDay, isCancelled: false, showAs: 'busy', webLink: viewLink('microsoft', e.id),
    createdDateTime: e.created, lastModifiedDateTime: e.created,
    start: { dateTime: (e.allDay ? `${e.start}T00:00:00` : e.start.replace(/Z$/, '')) + '.0000000', timeZone: 'UTC' },
    end: { dateTime: (e.allDay ? `${e.end}T00:00:00` : e.end.replace(/Z$/, '')) + '.0000000', timeZone: 'UTC' },
    location: { displayName: e.place },
    organizer: { emailAddress: { name: 'Alice', address: STAND_IN_ACCOUNTS.microsoft } },
    ...(e.transactionId ? { transactionId: e.transactionId } : {}),
  });

  const graphCalendar = (id: string | undefined): string | null => {
    if (!id || id === GRAPH_DEFAULT_ID) return 'primary';
    return id === SECOND_CALENDAR.microsoft.id ? id : null;
  };

  async function microsoft(req: IncomingMessage, res: ServerResponse, path: string, url: URL): Promise<boolean> {
    const scopes = scopesOf(req, 'microsoft');
    if (!scopes) return json(res, 401, { error: { code: 'InvalidAuthenticationToken', message: 'Access token is empty or was not issued by this stand-in.' } });
    if (path === '/v1.0/me') {
      if (!scopes.includes('User.Read')) return graphDenied(res);
      return json(res, 200, { id: 'stand-in-microsoft-1', displayName: 'Alice', mail: STAND_IN_ACCOUNTS.microsoft, userPrincipalName: STAND_IN_ACCOUNTS.microsoft });
    }
    if (path === '/v1.0/me/calendars' && req.method === 'GET') {
      if (!has(scopes, GRAPH_READ)) return graphDenied(res);
      const owner = { name: 'Alice', address: STAND_IN_ACCOUNTS.microsoft };
      return json(res, 200, { value: [
        { id: GRAPH_DEFAULT_ID, name: 'Calendar', canEdit: true, isDefaultCalendar: true, owner },
        { id: SECOND_CALENDAR.microsoft.id, name: SECOND_CALENDAR.microsoft.name, canEdit: true, isDefaultCalendar: false, owner },
      ] });
    }
    const viewPath = /^\/v1\.0\/me\/(?:calendar|calendars\/([^/]+))\/calendarView$/.exec(path);
    if (viewPath && req.method === 'GET') {
      if (!has(scopes, GRAPH_READ)) return graphDenied(res);
      const calendar = graphCalendar(viewPath[1] ? decodeURIComponent(viewPath[1]) : undefined);
      if (!calendar) return json(res, 404, { error: { code: 'ErrorItemNotFound', message: 'The specified object was not found in the store.' } });
      const from = Date.parse(url.searchParams.get('startDateTime') ?? '');
      const to = Date.parse(url.searchParams.get('endDateTime') ?? '');
      if (Number.isNaN(from) || Number.isNaN(to)) return json(res, 400, { error: { code: 'ErrorInvalidParameter', message: 'This request requires a time window specified by the query string parameters StartDateTime and EndDateTime.' } });
      const top = Math.max(1, Math.min(1000, Number(url.searchParams.get('$top')) || 10));
      const skip = Math.max(0, Number(url.searchParams.get('$skip')) || 0);
      const all = sorted(store.microsoft.filter((e) => e.calendar === calendar && inWindow(e, from, to)));
      return json(res, 200, { value: all.slice(skip, skip + top).map(graphEvent) });
    }
    const eventsPath = /^\/v1\.0\/me\/(?:calendar|calendars\/([^/]+))\/events$/.exec(path);
    if (eventsPath && req.method === 'POST') {
      if (!has(scopes, GRAPH_WRITE)) return graphDenied(res);
      const calendar = graphCalendar(eventsPath[1] ? decodeURIComponent(eventsPath[1]) : undefined);
      if (!calendar) return json(res, 404, { error: { code: 'ErrorItemNotFound', message: 'The specified object was not found in the store.' } });
      const body = unjson(await readRaw(req));
      const start = body.start as { dateTime?: string } | undefined;
      const end = body.end as { dateTime?: string } | undefined;
      if (!start?.dateTime || !end?.dateTime) return json(res, 400, { error: { code: 'ErrorPropertyValidationFailure', message: 'At least one property failed validation.' } });
      const transactionId = typeof body.transactionId === 'string' ? body.transactionId : undefined;
      // The same transactionId is the same event: Graph answers the one it already has.
      const earlier = transactionId ? store.microsoft.find((e) => e.transactionId === transactionId) : undefined;
      if (earlier) return json(res, 201, graphEvent(earlier));
      const allDay = body.isAllDay === true;
      const event: StoredEvent = {
        id: `AAMkStandIn${randomBytes(12).toString('base64url')}=`, calendar, title: String(body.subject ?? ''), allDay,
        start: allDay ? start.dateTime.slice(0, 10) : instant(`${start.dateTime}Z`), end: allDay ? end.dateTime.slice(0, 10) : instant(`${end.dateTime}Z`),
        place: String((body.location as { displayName?: unknown } | undefined)?.displayName ?? ''),
        note: String((body.body as { content?: unknown } | undefined)?.content ?? ''),
        created: new Date().toISOString(), source: 'written', ...(transactionId ? { transactionId } : {}),
      };
      store.microsoft.push(event);
      return json(res, 201, graphEvent(event));
    }
    return json(res, 404, { error: { code: 'BadRequest', message: 'Resource not found for the segment.' } });
  }

  return {
    events: (provider) => store[provider],
    async handle(req, res, url) {
      const m = /^\/standin\/(google|microsoft)(\/.*)$/.exec(url.pathname);
      if (!m) return false;
      const provider = m[1] as Provider;
      const path = m[2]!;
      if (path === '/authorize' && req.method === 'GET') return consent(res, provider, url);
      if (path === '/approve' && req.method === 'GET') return approve(res, provider, url);
      if (path === '/token' && req.method === 'POST') return token(req, res, provider);
      if (path === '/revoke') {
        const form = new URLSearchParams(await readRaw(req));
        const given = form.get('token') ?? url.searchParams.get('token') ?? '';
        if (given) revoked.add(given);
        return json(res, 200, {});
      }
      if (path === '/calendar/view' && req.method === 'GET') return view(res, provider, url);
      return provider === 'google' ? google(req, res, path, url) : microsoft(req, res, path, url);
    },
  };
}

function unjson(raw: string): Record<string, unknown> {
  try {
    const v = JSON.parse(raw || '{}') as unknown;
    return v && typeof v === 'object' ? v as Record<string, unknown> : {};
  } catch { return {}; }
}

/** A provider's dateTime as a UTC instant without milliseconds. */
function instant(dateTime: string): string {
  const when = new Date(dateTime);
  return Number.isNaN(when.getTime()) ? dateTime : when.toISOString().replace(/\.\d{3}Z$/, 'Z');
}
