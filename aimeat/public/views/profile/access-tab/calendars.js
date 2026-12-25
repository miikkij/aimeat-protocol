/**
 * @file views/profile/access-tab/calendars.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The calendars of "Your accounts at other services" on the Access page: Google
 *   Calendar and the Microsoft calendar, each with READING and ADDING EVENTS as two separate
 *   permissions, and the list of what was written into them.
 *
 *   ONE CALENDAR, TWO PERMISSIONS. Each permission is a connection of its own at the node
 *   (google-calendar and google-calendar-write, microsoft-calendar and microsoft-calendar-write), so
 *   a person connects one, both or neither, and withdraws one without the other. A row says what the
 *   permission lets their AI do, whose account it is, and where it stands.
 *
 *   WHEN THE SERVICE HAS NOT SET A CALENDAR UP the row says so in plain words instead of offering a
 *   Connect that would refuse, and the person who runs the service gets the line to its settings.
 *   A person's own app at the provider still works (the OwnApp control the accounts section passes in).
 *
 *   WHAT WAS WRITTEN is the connection history (GET /v1/connections/attempts), the items whose kind
 *   is calendar-event: the event, when it was written, which calendar and who wrote it, with a link
 *   to the event at the provider. It is read again on every live update, never on a timer.
 *
 *   The accounts section (connections.js) owns the lists, the connect round and the own-app form and
 *   passes them in; this file renders, and withdraws a permission with its own words.
 * @structure CALENDAR_PROVIDER_IDS · isCalendarProvider(id) · CalendarsBlock(props)
 * @usage html`<${CalendarsBlock} providers=${providers} connections=${connections} busy=${busy}
 *   isOperator=${isOperator} onConnect=${connect} onChanged=${load} ownApp=${ownApp} showToast=${showToast} />`
 * @version-history
 *   v1.0.1 — 2026-12-25 — An event the calendar did not confirm says so (security review portion 54).
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, connections to the entrepreneur's own programs).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { date as fmtDate, time as fmtTime, calendar as fmtDay } from '/js/format.js';
import { useConfirm } from '/components/Modal.js';
import { List, Row, Name, Cell, When, Doors, Group, More } from '/components/List.js';
import { Action, Actions } from '/components/Action.js';
import { Mark } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { SubHeading } from '/components/SubHeading.js';
import { Stack, Space } from '/components/Layout.js';
import { apiGet, apiDelete } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { needsSignIn } from '/js/connection-wait.js';

/** The four calendar providers. The accounts section leaves them out of its own lists. */
export const CALENDAR_PROVIDER_IDS = ['google-calendar', 'google-calendar-write', 'microsoft-calendar', 'microsoft-calendar-write'];
export const isCalendarProvider = (id) => CALENDAR_PROVIDER_IDS.includes(id);

const c = (key, vars) => t(`profile.access.cal.${key}`, vars);

/** The two calendars, each with its reading and its writing connection and the settings search that finds it. */
const CALENDARS = [
  { key: 'google', company: 'Google', read: 'google-calendar', write: 'google-calendar-write', readDoes: 'readGoogle', settings: 'connections.google' },
  { key: 'microsoft', company: 'Microsoft', read: 'microsoft-calendar', write: 'microsoft-calendar-write', readDoes: 'readMicrosoft', settings: 'connections.microsoft' },
];

/** How many written events the list shows before "show more". */
const PAGE = 6;

/** The calendar a provider id belongs to, or null. */
const calendarOf = (providerId) => CALENDARS.find((cal) => cal.read === providerId || cal.write === providerId) || null;

/** An event's time in the reader's own format: a day or days for an all-day event, a day and clock times otherwise. */
function eventWhen(event) {
  if (event.allDay) {
    const days = event.end && event.end !== event.start ? `${fmtDay(event.start)} – ${fmtDay(event.end)}` : fmtDay(event.start);
    return `${days}, ${c('allDay')}`;
  }
  const clock = { hour: '2-digit', minute: '2-digit' };
  return `${fmtDate(event.start, { weekday: 'short', day: 'numeric', month: 'numeric', year: 'numeric' })} ${fmtTime(event.start, clock)} – ${fmtTime(event.end, clock)}`;
}

/** Who wrote: the person, or one of their agents by its name (an agent's identity is name#owner@node). */
function writerWord(writer) {
  const at = String(writer ?? '').indexOf('#');
  return at > 0 ? c('byAgent', { name: writer.slice(0, at) }) : c('byYou');
}

/**
 * @param {{ providers: object[], connections: object[], busy: string, isOperator?: boolean,
 *   onConnect: Function, onChanged: Function, ownApp: Function, showToast: Function }} props
 */
export function CalendarsBlock({ providers, connections, busy, isOperator, onConnect, onChanged, ownApp, showToast }) {
  const [written, setWritten] = useState([]);
  const [showAll, setShowAll] = useState(false);
  const { confirm, ConfirmUI } = useConfirm();

  const loadWritten = useCallback(async () => {
    try {
      const res = await apiGet('/v1/connections/attempts?limit=100');
      setWritten((res?.data?.attempts || []).filter((a) => a.kind === 'calendar-event' && a.event));
    } catch (err) {
      swallowed('calendar-written-load', err);
    }
  }, []);

  // Read at the start, when a connection comes or goes, and on every live update (a write announces
  // itself on the `connections` domain).
  useEffect(() => { void loadWritten(); }, [loadWritten, connections.length]);
  useEffect(() => {
    const handler = () => void loadWritten();
    window.addEventListener('aimeat-live-update', handler);
    return () => window.removeEventListener('aimeat-live-update', handler);
  }, [loadWritten]);

  const withdraw = useCallback((cal, conn, writes) => {
    const name = c(cal.key);
    confirm(c(writes ? 'withdrawWriteAsk' : 'withdrawReadAsk', { calendar: name, account: conn.accountLabel }), async () => {
      try {
        const res = await apiDelete('/v1/connections/' + encodeURIComponent(conn.id));
        showToast(c(res?.data?.told_provider ? 'withdrawn' : 'withdrawnLocal', { service: cal.company }));
        await onChanged();
      } catch (err) {
        swallowed('calendar-withdraw', err);
        showToast(c('withdrawFailed'));
      }
    }, { title: c('withdrawTitle'), confirmLabel: c('withdraw'), danger: true });
  }, [confirm, onChanged, showToast]);

  // Nothing to show on a node that lists none of the four (an older node, or a provider list not read yet).
  const offered = CALENDARS.filter((cal) => providers.some((p) => p.id === cal.read || p.id === cal.write));
  if (!offered.length) return null;

  /** One permission's row: what it lets the AI do, whose account, where it stands, and its one action. */
  const permissionRow = (cal, providerId, writes, note) => {
    const provider = providers.find((p) => p.id === providerId);
    if (!provider) return null;
    const conn = connections.find((x) => x.provider === providerId) || null;
    // The service offers it, or the person brought an app of their own for it.
    const canConnect = provider.nodeConfigured !== false || provider.hasOwnApp;
    const connecting = busy === providerId;
    const meta = conn ? conn.accountLabel : canConnect ? c('notConnected') : c('unavailable');
    return html`
      <${Row} key=${providerId} below=${note || null}>
        <${Name} meta=${meta} desc=${c(writes ? 'writeDoes' : cal.readDoes)}>${c(writes ? 'write' : 'read')}<//>
        <${Doors}>
          ${conn ? html`
            <${Mark} kind="status" tone=${needsSignIn(conn) ? 'attention' : 'fine'}>${needsSignIn(conn) ? c('needsSignIn') : c('connected')}<//>
            ${needsSignIn(conn) ? html`<${Action} small row disabled=${!!busy} onClick=${() => onConnect(provider)}>${connecting ? c('connecting') : c('signInAgain')}<//>` : null}
            <${Action} small row tone="danger" onClick=${() => withdraw(cal, conn, writes)}>${c('withdraw')}<//>`
            : canConnect ? html`<${Action} small row disabled=${!!busy} onClick=${() => onConnect(provider)}>${connecting ? c('connecting') : c('connect')}<//>`
              : null}
        <//>
      <//>`;
  };

  /** What stands under a calendar whose permission the service does not offer: why, and the way on. */
  const notOfferedNote = (cal, provider) => html`
    <${Stack} gap="small">
      ${isOperator ? html`
        <${Note}>${c('operatorNote', { calendar: c(cal.key), company: cal.company })}<//>
        <${Actions}><${Action} small href=${`/v1/admin?tab=config&q=${encodeURIComponent(cal.settings)}`}>${c('operatorOpen')} →<//><//>`
        : html`<${Note}>${c('notOffered', { calendar: c(cal.key) })}<//>`}
      ${ownApp(provider)}
    <//>`;

  const calendarRows = (cal, i) => {
    const read = providers.find((p) => p.id === cal.read);
    const write = providers.find((p) => p.id === cal.write);
    const missing = (p) => p && p.nodeConfigured === false && !p.hasOwnApp && !connections.some((x) => x.provider === p.id);
    // The explanation is said once per calendar, under the first permission it applies to. Each
    // permission the service does not offer keeps its own "use your own app", which is per permission.
    const noteUnder = missing(read) ? cal.read : missing(write) ? cal.write : null;
    const noteFor = (p) => (!p ? null
      : p.id === noteUnder ? notOfferedNote(cal, p)
        : (p.hasOwnApp || p.nodeConfigured === false) ? ownApp(p) : null);
    return html`
      <${Group} key=${cal.key} apart=${i > 0} title=${c(cal.key)}>
        ${permissionRow(cal, cal.read, false, noteFor(read))}
        ${permissionRow(cal, cal.write, true, noteFor(write))}
      <//>`;
  };

  const shown = showAll ? written : written.slice(0, PAGE);

  return html`
    <${ConfirmUI} />
    <${SubHeading} level=${4} desc=${c('intro')}>${c('title')}<//>
    <${List} cols="name-state">
      ${offered.map(calendarRows)}
    <//>
    <${Note}>${c('providerWords')}<//>

    <${Space} above="large">
      <${SubHeading} level=${5}>${c('writtenTitle')}<//>
    <//>
    <${List} cols="when-name-via-doors" keepCols empty=${c('writtenEmpty')}
      head=${shown.length ? [c('colWhen'), c('colWhat'), c('colBy'), ''] : null}>
      ${shown.map((a) => {
        const cal = calendarOf(a.provider);
        // The calendar's short name here (the reading provider's own name), so the column stays narrow.
        const where = [cal ? t(`profile.access.cxProvider.${cal.read.replace(/-/g, '_')}`) : c('gone'), a.event.calendar !== 'primary' ? c('otherCalendar') : null].filter(Boolean).join(', ');
        const failed = a.status !== 'done';
        // The calendar never answered, so the event may be there: "not written" would be a guess.
        const problem = a.status === 'unconfirmed' ? c('unconfirmed') : `${c('failed')}${a.error ? ': ' + a.error : ''}`;
        return html`
          <${Row} key=${a.id}>
            <${When} at=${fmtTime(a.createdAt, { hour: '2-digit', minute: '2-digit' })}>${fmtDate(a.createdAt, { day: 'numeric', month: 'numeric' })}<//>
            <${Name} meta=${eventWhen(a.event)} warn=${false} note=${failed ? problem : null}>${a.event.title}<//>
            <${Cell} meta>${where}<br />${writerWord(a.writer)}<//>
            <${Doors}>${a.externalRef && !failed ? html`<${Action} small row soft href=${a.externalRef} newTab noReferrer>${c('open')}<//>` : null}<//>
          <//>`;
      })}
    <//>
    ${written.length > shown.length ? html`<${More} onMore=${() => setShowAll(true)} label=${c('showRest', { n: written.length - shown.length })} />` : null}
  `;
}
