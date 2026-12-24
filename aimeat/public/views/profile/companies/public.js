/**
 * @file public/views/profile/companies/public.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Three sections of one company's page (views/profile/companies/company.js), the
 *   company's public side (design canvas "Yritykset: julkinen agentti ja ajanvaraus", NextGen
 *   2026-12 #7):
 *   - Public facts: the opening hours, the services with their length and price, the contact
 *     details, the frequent questions and the address anyone reads them at; a form writes them.
 *   - Questions with no sign-in: the switch that decides whether the company answers anyone from
 *     those facts. The answer is read from the record; no model is called.
 *   - Booking: on or off, the workspace the bookings are written to (made here with one press),
 *     accepted at once or waiting for the owner, the limits, and the list of bookings with accept,
 *     decline and cancel.
 *
 *   The reads and writes are GET and PUT /v1/companies/:id/public, GET /v1/companies/:id/bookings and
 *   POST /v1/companies/:id/bookings/:bookingId/decision (js/services/companies.js): the same
 *   endpoints the company MCP tool uses, so what an AI changed in a chat shows here. A booking that a
 *   booker confirms, and a decision made elsewhere, arrive as the `companies` live event.
 * @structure CompanyPublic({ co, ctx, nums }) — the three PageSections · factsForm · bookingRows
 * @usage html`<${CompanyPublic} co=${co} ctx=${ctx} nums=${['03', '04', '05']} />`
 * @version-history
 *   2026-12-24 — A decision whose mail had no turn of the account's mail limit says when the mail can go,
 *     and the booking's row sends it (security review, item 37.5; Jouni, 2026-12-24).
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-julkinen-agentti-ja-ajanvaraus).
 */
import { h, Fragment } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { dateTime, duration } from '/js/format.js';
import { swallowed } from '/js/swallowed.js';
import { refusalText } from '/js/refusal-words.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import * as api from '/js/services/companies.js';
import { PageSection } from '/components/PageSection.js';
import { Facts, FactLine } from '/components/Facts.js';
import { Fields, FormActions } from '/components/Field.js';
import { TextField, TextArea } from '/components/TextField.js';
import { Select } from '/components/Select.js';
import { Check } from '/components/Check.js';
import { Choice } from '/components/Choice.js';
import { Switch } from '/components/Switch.js';
import { Note } from '/components/Note.js';
import { Mark } from '/components/Mark.js';
import { Hint } from '/components/Hint.js';
import { HelpLabel } from '/components/HelpTip.js';
import { SubHeading } from '/components/SubHeading.js';
import { Space, Stack, Row as Line } from '/components/Layout.js';
import { Action, Loud } from '/components/Action.js';
import { List, Row, Name, Who, Cell, Doors } from '/components/List.js';
import {
  WEEKDAYS, dayName, hoursLine, serviceLine, limitsLine, closedLine, formOf, factsOf,
} from './public-words.js';

const p = (key, vars) => t('companypage.pub.' + key, vars);
/** A Facts row's name that opens its explanation (`explain.<term>.*`). */
const helpName = (term, words) => html`<${HelpLabel} term=${term} label=${words}>${words}<//>`;

/** The tag a booking's state is shown with. */
const STATE_TONE = { requested: 'attention', confirmed: 'fine', declined: 'off', cancelled: 'off', archived: 'off' };

export function CompanyPublic({ co, ctx, nums }) {
  // undefined while reading, null when the read failed, else the company's public side.
  const [view, setView] = useState(undefined);
  const [bookings, setBookings] = useState(null);
  const [wsName, setWsName] = useState('');
  const [form, setForm] = useState(null);
  const [invalid, setInvalid] = useState([]);
  const [limits, setLimits] = useState(null);
  const [orgPick, setOrgPick] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const v = await api.getPublic(co.id);
      setView(v);
      const target = v?.settings?.booking?.workspace;
      if (!target) { setBookings([]); return; }
      api.listBookings(co.id).then(setBookings, (err) => { swallowed('company public: bookings', err); setBookings([]); });
      api.workspaceName(target.organism_id, target.ws).then(setWsName, (err) => swallowed('company public: workspace name', err));
    } catch (err) { swallowed('company public: read', err); setView(null); }
  }, [co.id]);

  useEffect(() => { setView(undefined); setBookings(null); setForm(null); setLimits(null); load(); }, [load]);
  // A booker's confirmation and a decision made in a chat arrive as an event (frontend.md): no timer asks again.
  useEffect(() => onLiveUpdate(['companies', 'organisms'], () => load()), [load]);

  const say = (words) => ctx.showToast?.(words);
  const refuse = (err) => ctx.showToast?.(refusalText(err, 'companypage.pub.refusal.', 'companypage.pub.refusal.failed'), 'error');
  /** One write: busy while it runs, the page read again after it, the refusal said in words. */
  const run = async (work, done) => {
    setBusy(true);
    try { await work(); await load(); if (done) say(done); return true; } catch (err) { swallowed('company public: write', err); refuse(err); return false; } finally { setBusy(false); }
  };

  const [n1, n2, n3] = nums;
  if (view === undefined || view === null) {
    return html`
      <${PageSection} id="co-public" num=${n1} title=${p('secFacts')} count=${p('secFactsSub')}>
        ${view === undefined ? html`<${Note} kind="loading" />` : html`<${Note} kind="quiet">${p('readFailed')}<//>`}
      <//>`;
  }

  const facts = view.facts;
  const settings = view.settings;
  const booking = settings.booking;
  const node = view.node;
  const answers = settings.answers !== false;
  const served = answers && view.facts_visibility === 'public';
  const bookable = (facts?.services || []).filter((s) => s.bookable === true);

  /* ── the public facts ── */

  const startForm = () => { setInvalid([]); setForm(formOf(facts)); };
  const setField = (key, value) => setForm((f) => ({ ...f, [key]: value }));
  const setHours = (day, value) => setForm((f) => ({ ...f, hours: { ...f.hours, [day]: value } }));
  const setContact = (key, value) => setForm((f) => ({ ...f, contact: { ...f.contact, [key]: value } }));
  const setItem = (list, i, patch) => setForm((f) => ({ ...f, [list]: f[list].map((it, at) => (at === i ? { ...it, ...patch } : it)) }));
  const dropItem = (list, i) => setForm((f) => ({ ...f, [list]: f[list].filter((_, at) => at !== i) }));
  const addItem = (list, item) => setForm((f) => ({ ...f, [list]: [...f[list], item] }));
  const saveForm = async () => {
    const out = factsOf(form);
    setInvalid(out.invalid);
    if (!out.facts) { ctx.showToast?.(p('formInvalid'), 'error'); return; }
    if (await run(() => api.setPublic(co.id, { public_facts: out.facts }), p('factsSaved'))) setForm(null);
  };

  const factsPrompt = p('factsPrompt', { name: co.name, id: co.id, url: view.public_url });
  const factsDoors = form ? null : html`
    <${Action} small disabled=${busy} onClick=${startForm}>${facts ? p('edit') : p('fillIn')}<//>
    <${Action} small soft copy=${factsPrompt} copiedLabel=${t('profile.companies.promptCopied')}>${t('common.copyForAi')}<//>`;

  const contactLine = facts?.contact ? [facts.contact.email, facts.contact.phone, facts.contact.address, facts.contact.website].filter(Boolean).join(' · ') : '';
  const hours = facts ? hoursLine(facts.opening_hours) : '';
  const factRows = [
    { key: 'hours', k: p('hoursK'), v: hours || p('notSet'), missing: !hours,
      sub: facts ? [p('zone', { zone: facts.time_zone }), facts.closed_dates?.length ? p('closed', { dates: closedLine(facts.closed_dates) }) : ''].filter(Boolean).join(' · ') : undefined },
    { key: 'services', k: p('servicesK'), missing: !facts?.services?.length,
      v: facts?.services?.length
        ? facts.services.map((s) => html`<${FactLine} key=${s.id} sub=${s.description || undefined}>${s.bookable ? `${serviceLine(s)} · ${p('canBook')}` : serviceLine(s)}<//>`)
        : p('notSet') },
    booking.enabled ? { key: 'rules', k: p('rulesK'), v: limitsLine(booking) } : null,
    { key: 'contact', k: p('contactK'), v: contactLine || p('notSet'), missing: !contactLine },
    facts?.faq?.length ? { key: 'faq', k: p('faqK'), v: facts.faq.map((f, i) => html`<${FactLine} key=${i} sub=${f.a}>${f.q}<//>`) } : null,
    { key: 'address', k: p('addressK'), v: view.public_url, mono: true, sub: served ? p('addressSub') : p('addressClosed'),
      action: served ? html`<${Action} small soft href=${view.public_url} newTab>${p('open')}<//>` : undefined },
  ];

  const secFacts = html`
    <${PageSection} id="co-public" num=${n1} title=${p('secFacts')} count=${p('secFactsSub')} doors=${factsDoors}>
      <${Note} kind="lead">${p('factsLead')}<//>
      ${!node.facts ? html`<${Note} kind="quiet">${p('nodeFactsOff')}<//>` : null}
      ${form ? factsForm({ form, invalid, busy, setField, setHours, setContact, setItem, dropItem, addItem, saveForm, cancel: () => setForm(null) })
        : html`<${Facts} rows=${factRows} />`}
      <${Hint}>${p('factsHint')}<//>
    <//>`;

  /* ── questions with no sign-in ── */

  const answersNote = !node.facts ? p('nodeFactsOff') : !facts ? p('answersNeedFacts') : answers && !served ? p('answersWaits') : '';
  const secAnswers = html`
    <${PageSection} id="co-answers" num=${n2} title=${p('secAnswers')} count=${p('secAnswersSub')}>
      <${Facts} rows=${[{
        key: 'answers', k: p('answersK'), v: p('answersLabel'), sub: p('answersSub'),
        action: html`<${Switch} on=${answers} label=${answers ? p('on') : p('off')} ariaLabel=${p('answersLabel')} disabled=${busy || !facts}
          onToggle=${() => run(() => api.setPublic(co.id, { public_answers: !answers }), answers ? p('answersOffSaved') : p('answersOnSaved'))} />`,
      }]} />
      ${answersNote ? html`<${Note} kind="quiet">${answersNote}<//>` : null}
    <//>`;

  /* ── booking ── */

  const target = booking.workspace;
  const organisms = ctx.organisms || [];
  const org = orgPick || co.organismId || organisms[0]?.id || '';
  const makeWorkspace = () => run(async () => {
    const made = await api.makeBookingWorkspace(org, p('workspaceName'), view.booking_manifest);
    if (!made) throw Object.assign(new Error('workspace'), { code: 'BOOKING_WORKSPACE_REFUSED' });
    await api.setPublic(co.id, { booking: { workspace: made } });
  }, p('workspaceMade'));
  const setBooking = (patch, done) => run(() => api.setPublic(co.id, { booking: patch }), done);
  const bookingNeeds = !node.booking ? p('nodeBookingOff') : !node.mail ? p('noMail') : !target ? p('needWorkspace')
    : !served ? p('needAnswers') : !bookable.length ? p('needService') : '';

  const calendarRow = target
    ? { key: 'calendar', k: p('calendarK'), v: p('calendarV', { workspace: wsName || target.ws, space: target.space }), sub: p('calendarSub'),
        action: html`<${Action} small soft href=${`/v1/profile?tab=organisms&org=${encodeURIComponent(target.organism_id)}&ws=${encodeURIComponent(target.ws)}`}>${p('open')}<//>` }
    : { key: 'calendar', k: p('calendarK'), controls: true, sub: organisms.length ? p('calendarNone') : p('calendarNoPlace'),
        v: organisms.length ? html`
          <${Select} ariaLabel=${p('calendarPick')} value=${org} onChange=${setOrgPick} options=${organisms.map((o) => ({ value: o.id, label: o.name }))} />
          <${Action} small disabled=${busy || !org} onClick=${makeWorkspace}>${p('makeWorkspace')}<//>`
          : html`<${Action} small soft href="/v1/profile?tab=organisms">${p('toOrganisms')}<//>` };

  const limitsRow = limits
    ? { key: 'limits', k: helpName('company.bookingLimits', p('limitsK')), v: html`
        <${Fields} cols=${3}>
          <${TextField} label=${p('limitNotice')} size="short" inputMode="numeric" value=${limits.notice} onInput=${(v) => setLimits({ ...limits, notice: v })} />
          <${TextField} label=${p('limitAhead')} size="short" inputMode="numeric" value=${limits.ahead} onInput=${(v) => setLimits({ ...limits, ahead: v })} />
          <${TextField} label=${p('limitStep')} size="short" inputMode="numeric" value=${limits.step} onInput=${(v) => setLimits({ ...limits, step: v })} />
        <//>
        <${FormActions}>
          <${Action} small disabled=${busy} onClick=${async () => {
            const ok = await setBooking({ min_notice_minutes: Math.round(Number(limits.notice) * 60), max_days_ahead: Number(limits.ahead), slot_step_minutes: Number(limits.step) }, p('limitsSaved'));
            if (ok) setLimits(null);
          }}>${t('profile.companies.save')}<//>
          <${Action} small soft onClick=${() => setLimits(null)}>${t('common.cancel')}<//>
        <//>` }
    : { key: 'limits', k: helpName('company.bookingLimits', p('limitsK')), v: limitsLine(booking), sub: p('limitsSub', { n: booking.slot_step_minutes }),
        action: html`<${Action} small soft onClick=${() => setLimits({ notice: String(booking.min_notice_minutes / 60), ahead: String(booking.max_days_ahead), step: String(booking.slot_step_minutes) })}>${p('change')}<//>` };

  /** The owner's decision on one booking; the toast says whether the booker's mail left. */
  const decide = (b, decision) => run(async () => {
    const out = await api.decideBooking(co.id, b.booking_id, decision);
    say(`${p('decided.' + decision)}. ${bookerLine(out)}`);
  });
  /** The same decision again, for a booker its mail did not reach: only the mail goes. */
  const mailBooker = (b) => run(async () => { say(bookerLine(await api.decideBooking(co.id, b.booking_id, b.mail_waits))); });
  const cancelBooking = (b) => ctx.confirm(p('cancelConfirm', { who: b.booker?.name || p('bookerGone') }), () => decide(b, 'cancel'), { danger: true });

  const secBooking = html`
    <${PageSection} id="co-booking" num=${n3} title=${p('secBooking')} count=${p('secBookingSub')}>
      <${Facts} rows=${[
        { key: 'on', k: p('secBooking'), v: p('bookingLabel'), sub: bookingNeeds || undefined, subTone: bookingNeeds ? 'notice' : undefined,
          action: html`<${Switch} on=${booking.enabled} label=${booking.enabled ? p('on') : p('off')} ariaLabel=${p('bookingLabel')} disabled=${busy || (!booking.enabled && !target)}
            onToggle=${() => setBooking({ enabled: !booking.enabled }, booking.enabled ? p('bookingOffSaved') : p('bookingOnSaved'))} />` },
        calendarRow,
        { key: 'free', k: p('freeK'), v: p('freeV') },
        { key: 'new', k: helpName('company.bookingApproval', p('newK')), v: html`
          <${Choice} ariaLabel=${p('newK')} value=${booking.approval} disabled=${busy}
            options=${[['auto', p('approvalAuto')], ['owner', p('approvalOwner')]]}
            onChange=${(v) => v && v !== booking.approval && setBooking({ approval: v }, p('approvalSaved'))} />`,
          sub: booking.approval === 'owner' ? p('approvalOwnerSub') : p('approvalAutoSub') },
        limitsRow,
        { key: 'confirm', k: p('confirmK'), v: p('confirmV'), sub: p('confirmSub') },
      ]} />
      <${Space} above="part"><${SubHeading}>${p('bookingsTitle')}<//><//>
      <${List} cols="state-name-who-doors" keepCols loading=${bookings === null ? p('loading') : false}
        head=${[p('col.state'), p('col.booking'), p('col.booker'), '']} empty=${p('bookingsEmpty')}>
        ${bookingRows(bookings || [], { busy, decide, cancelBooking, mailBooker })}
      <//>
      <${Hint}>${p('bookingHint')}<//>
      <${Note} kind="aside">${p('chatAside', { name: co.name })}<//>
    <//>`;

  return html`<${Fragment}>${secFacts}${secAnswers}${secBooking}<//>`;
}

/** The form that writes the public facts: hours per weekday, services, contact details, questions. */
function factsForm({ form, invalid, busy, setField, setHours, setContact, setItem, dropItem, addItem, saveForm, cancel }) {
  const bad = (name) => invalid.includes(name);
  return html`
    <${Stack} gap="large" above="medium">
      <${Stack} gap="small">
        <${SubHeading} desc=${p('formHoursHint')}>${p('hoursK')}<//>
        <${Fields} cols=${4}>
          ${WEEKDAYS.map((day) => html`
            <${TextField} key=${day} label=${dayName(day, 'long')} placeholder=${p('formClosed')} value=${form.hours[day]} invalid=${bad(day)} onInput=${(v) => setHours(day, v)} />`)}
          <${TextField} label=${p('formZone')} code value=${form.time_zone} onInput=${(v) => setField('time_zone', v)} />
        <//>
        <${Fields} cols=${2}>
          <${TextField} label=${p('formClosedDates')} hint=${p('formClosedDatesHint')} placeholder="2026-12-24, 2026-12-25" value=${form.closed} invalid=${bad('closed')} onInput=${(v) => setField('closed', v)} />
        <//>
      <//>
      <${Stack} gap="small">
        <${SubHeading} desc=${p('formServicesHint')}>${p('servicesK')}<//>
        ${form.services.map((s, i) => html`
          <${Fields} key=${i} cols=${4}>
            <${TextField} label=${p('svcName')} value=${s.name} invalid=${bad(`service:${i}`)} onInput=${(v) => setItem('services', i, { name: v })} />
            <${TextField} label=${p('svcMinutes')} size="short" inputMode="numeric" value=${s.minutes} onInput=${(v) => setItem('services', i, { minutes: v })} />
            <${TextField} label=${p('svcPrice', { currency: form.currency })} size="short" inputMode="decimal" value=${s.price} onInput=${(v) => setItem('services', i, { price: v })} />
            <${Line} gap="medium" justify="between">
              <${Check} checked=${s.bookable} onChange=${(on) => setItem('services', i, { bookable: on })}>${p('svcBookable')}<//>
              <${Action} small soft onClick=${() => dropItem('services', i)}>${p('remove')}<//>
            <//>
          <//>`)}
        <${Line} gap="medium" align="end">
          <${TextField} label=${p('formCurrency')} size="short" code value=${form.currency} invalid=${bad('currency')} onInput=${(v) => setField('currency', v)} />
          <${Action} small onClick=${() => addItem('services', { id: '', name: '', minutes: '', price: '', bookable: false })}>${p('addService')}<//>
        <//>
      <//>
      <${Stack} gap="small">
        <${SubHeading}>${p('contactK')}<//>
        <${Fields} cols=${2}>
          <${TextField} label=${p('contactEmail')} value=${form.contact.email} onInput=${(v) => setContact('email', v)} />
          <${TextField} label=${p('contactPhone')} value=${form.contact.phone} onInput=${(v) => setContact('phone', v)} />
          <${TextField} label=${p('contactAddress')} value=${form.contact.address} onInput=${(v) => setContact('address', v)} />
          <${TextField} label=${p('contactWebsite')} placeholder="https://…" value=${form.contact.website} onInput=${(v) => setContact('website', v)} />
        <//>
        <${Fields}>
          <${TextArea} label=${p('formDescription')} rows=${2} value=${form.description} onInput=${(v) => setField('description', v)} />
        <//>
      <//>
      <${Stack} gap="small">
        <${SubHeading} desc=${p('formFaqHint')}>${p('faqK')}<//>
        ${form.faq.map((f, i) => html`
          <${Fields} key=${i} cols=${2}>
            <${TextField} label=${p('faqQ')} value=${f.q} onInput=${(v) => setItem('faq', i, { q: v })} />
            <${TextField} label=${p('faqA')} value=${f.a} onInput=${(v) => setItem('faq', i, { a: v })}
              actions=${html`<${Action} small soft onClick=${() => dropItem('faq', i)}>${p('remove')}<//>`} />
          <//>`)}
        <${Line}><${Action} small onClick=${() => addItem('faq', { q: '', a: '' })}>${p('addQuestion')}<//><//>
      <//>
      <${FormActions}>
        <${Loud} control disabled=${busy} onClick=${saveForm}>${t('profile.companies.save')}<//>
        <${Action} small soft onClick=${cancel}>${t('common.cancel')}<//>
      <//>
    <//>`;
}

/** Whether the booker was mailed, and when not, why and when the mail can go. */
function bookerLine(out) {
  if (out?.booker_told) return p('toldBooker');
  if (!out?.booker_mail) return p('notToldBooker');
  const wait = out.booker_mail.retry_after_sec;
  return wait ? p('notToldLimit', { time: duration(wait * 1000, { style: 'long' }) }) : p('notToldBlocked');
}

/** The bookings as list rows: the state, the time on the company's clock with the service, the booker, the decision. */
function bookingRows(bookings, { busy, decide, cancelBooking, mailBooker }) {
  return bookings.map((b) => {
    const zone = b.time_zone || undefined;
    const waits = b.status === 'requested';
    return html`
      <${Row} key=${b.booking_id} rail=${waits ? 'warn' : undefined} faded=${b.status !== 'requested' && b.status !== 'confirmed'}>
        <${Cell}><${Mark} kind="status" tone=${STATE_TONE[b.status] || 'off'}>${p('state.' + b.status)}<//><//>
        <${Name} meta=${b.note || undefined}>${p('bookingLine', { when: dateTime(b.start, { weekday: 'short', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: zone }), service: b.service_name || b.service_id })}<//>
        <${Who} clip sub=${b.booker?.email} title=${b.booker?.email}>${b.booker?.name || p('bookerGone')}<//>
        <${Doors}>
          ${waits ? html`
            <${Action} small row disabled=${busy} onClick=${() => decide(b, 'accept')}>${p('accept')}<//>
            <${Action} small row soft disabled=${busy} onClick=${() => decide(b, 'decline')}>${p('decline')}<//>` : null}
          ${b.mail_waits ? html`<${Action} small row disabled=${busy} onClick=${() => mailBooker(b)}>${p('mailBooker')}<//>` : null}
          ${b.status === 'confirmed' ? html`<${Action} small row soft disabled=${busy} onClick=${() => cancelBooking(b)}>${p('cancelBooking')}<//>` : null}
        <//>
      <//>`;
  });
}
