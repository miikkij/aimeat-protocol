/**
 * @file pnl-quotes/reminders.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Payment reminders section of the Profit & loss page (canvas board O07, block
 *   06): the unpaid invoices past their due date, each with its reminder, and the two settings. A
 *   reminder is proposed when an invoice is late enough; its text is a plain template until the
 *   person's AI or the person rewrites it. The person reads it, changes it if they want, and sends
 *   it; nothing is mailed without that unless they switched "send without my approval" on.
 *
 *   Reads GET /v1/finance/reminders (the read also makes the proposals that are due); writes the
 *   text with PUT /v1/finance/reminders/:invoiceId, sends with POST …/send, dismisses with DELETE,
 *   and changes the settings with PUT /v1/finance/settings (the reminders_* fields). Re-reads on the
 *   aimeat-live-update event when the finance domain ticks. Every part is a kit component.
 * @structure stateOf · sentenceOf · ReminderPanel · RemindersSection
 * @usage html`<${RemindersSection} num="06" showToast=${showToast} />`
 * @version-history
 *   v1.2.0 — 2026-12-24 — A text written before a part of the invoice was credited says so with both sums,
 *     and is approved again (Jouni, 2026-12-24).
 *   v1.1.0 — 2026-12-23 — The approval names the text it approves (text_hash), and a reminder that did not
 *     go out, or is on its way, says so, with the reason in the reader's language (security review portion 43).
 *   v1.0.1 — 2026-12-06 — The settings are saved with PUT /v1/finance/settings, the one record of the
 *     finance settings; the reminder route of their own is a deprecated alias.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #10, wish-tarjouksesta-maksuun-yhten-ketjuna).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { tOr } from '/js/i18n.js';
import { apiGet, apiPost, apiPut, apiDelete } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { PageSection } from '/components/PageSection.js';
import { List, Row, Name, Num, Doors, RowOpen } from '/components/List.js';
import { Note } from '/components/Note.js';
import { Hint } from '/components/Hint.js';
import { Mark } from '/components/Mark.js';
import { Check } from '/components/Check.js';
import { Action, Loud, Actions } from '/components/Action.js';
import { TextField, TextArea } from '/components/TextField.js';
import { Row as Line, Stack, Space } from '/components/Layout.js';
import { euros, day, closed, words } from './format.js';

const tt = words('profile.pnl.rem.');

/** The state mark of one overdue invoice's reminder: its word and its tone. */
function stateOf(line) {
  const r = line.reminder;
  if (!r) return ['notYet', 'off'];
  if (r.state === 'proposed') return r.sending ? ['sending', 'off'] : [r.failed ? 'failed' : 'waits', 'attention'];
  return r.state === 'sent' ? ['sent', 'fine'] : ['dismissed', 'off'];
}

/** Who wrote the reminder's text, as words. */
function writer(r) {
  if (r.writtenBy === 'template') return tt('by.template');
  if (r.writtenBy === 'owner') return tt('by.owner');
  return tt('by.agent', { who: r.writtenBy.split('#')[0] });
}

/** Why a reminder did not go out: this section's words for the code, the shared words, else the server's own sentence. */
const whyFailed = (f) => tOr(`profile.pnl.rem.why.${f.code}`, tOr(`refusal.${f.code}`, f.message));

/** What stands with the invoice, in one or two sentences. */
function sentenceOf(line, settings) {
  const inv = line.invoice;
  const parts = [tt(inv.daysLate === 1 ? 's.lateOne' : 's.late', { n: String(inv.daysLate), day: day(inv.dueDate) })];
  const r = line.reminder;
  if (!r) parts.push(settings.propose ? tt('s.notYet', { n: String(settings.after_days) }) : tt('s.off'));
  else if (r.sending) parts.push(tt('s.sending'));
  else if (r.failed) parts.push(tt(r.failed.code === 'SEND_UNKNOWN' ? 's.unknown' : 's.failed', { day: day(r.failed.at), reason: whyFailed(r.failed) }));
  else if (r.creditedAfterText) parts.push(tt('s.credited'));
  else if (r.state === 'proposed') parts.push(writer(r));
  else if (r.state === 'sent') parts.push(tt(r.sentBy === 'auto' ? 's.sentAuto' : 's.sent', { day: day(r.closedAt) }));
  else parts.push(tt('s.dismissed', { day: day(r.closedAt) }));
  return parts.map(closed).join(' ');
}

/** One overdue invoice's reminder: the text, and what the person does with it. */
function ReminderPanel({ line, onDone, showToast }) {
  const r = line.reminder;
  const at = `/v1/finance/reminders/${line.invoice.id}`;
  const [subject, setSubject] = useState(r?.subject ?? '');
  const [message, setMessage] = useState(r?.message ?? '');
  const [busy, setBusy] = useState(false);
  // A text the person's AI wrote meanwhile replaces what the fields show, unless the person is editing.
  useEffect(() => { setSubject(r?.subject ?? ''); setMessage(r?.message ?? ''); }, [r?.subject, r?.message, r?.state]);

  const run = useCallback(async (work, doneKey) => {
    setBusy(true);
    try {
      await work();
      if (doneKey) showToast?.(tt(doneKey), 'success');
    } catch (e) { showToast?.(e?.code === 'REMINDER_CHANGED' ? tt('changed') : e?.message || String(e), 'error'); }
    await onDone();
    setBusy(false);
  }, [onDone, showToast]);

  const changed = !!r && (subject !== r.subject || message !== r.message);
  const save = () => apiPut(at, { subject: subject.trim(), message: message.trim() });
  // The approval names the text on the screen: the one just saved, or the one that was read. A text the
  // person's AI wrote since then is not mailed on this press.
  const approve = async () => {
    const shown = changed ? (await save())?.data?.reminder : r;
    await apiPost(`${at}/send`, shown?.textHash ? { text_hash: shown.textHash } : {});
  };

  if (!r) return html`<${Note} kind="quiet">${tt('panel.notYet')}<//>`;
  if (r.state !== 'proposed') {
    return html`
      <${Stack} gap="small">
        <${Note} kind="quiet">${tt(r.state === 'sent' ? 'panel.sent' : 'panel.dismissed', { n: String(r.round) })}<//>
        ${r.state === 'sent' && html`<${TextArea} label=${r.subject} rows=${8} value=${r.message} readOnly />`}
      <//>`;
  }
  return html`
    <${Stack} gap="medium">
      ${r.creditedAfterText && html`<${Note} kind="aside">${tt('credited', {
        before: euros(r.creditedAfterText.beforeMinor), now: euros(r.creditedAfterText.nowMinor),
      })}<//>`}
      <${TextField} label=${tt('subject')} value=${subject} onInput=${setSubject} />
      <${TextArea} label=${tt('message')} rows=${10} value=${message} onInput=${setMessage} />
      <${Actions} under>
        <${Loud} control disabled=${busy || r.sending || !line.invoice.buyerHasEmail || message.trim().length < 10}
          onClick=${() => run(approve, 'done.sent')}>${tt('approveSend')}<//>
        ${changed && html`<${Action} disabled=${busy || message.trim().length < 10} onClick=${() => run(save, 'done.saved')}>${tt('save')}<//>`}
        <${Action} disabled=${busy} onClick=${() => run(() => apiDelete(at), 'done.dismissed')}>${tt('dismiss')}<//>
      <//>
      <${Hint}>${line.invoice.buyerHasEmail ? tt('sendHint') : tt('needEmail')}<//>
    <//>`;
}

export function RemindersSection({ num, showToast }) {
  const [data, setData] = useState(null);
  const [openId, setOpenId] = useState(null);
  const [days, setDays] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await apiGet('/v1/finance/reminders');
      const d = res?.data ?? { reminders: [], settings: { propose: true, after_days: 7, auto_send: false } };
      setData(d);
      setDays(String(d.settings.after_days));
    } catch (e) { swallowed('pnl reminders: list', e); setData({ reminders: [], settings: { propose: true, after_days: 7, auto_send: false } }); }
  }, []);

  useEffect(() => { load(); }, [load]);

  // Live: a finance-domain tick (a new proposal, a text the AI wrote, a payment) re-reads the list.
  useEffect(() => {
    const handler = (e) => {
      const domains = e.detail?.domains;
      if (!domains || domains.has('finance')) load();
    };
    window.addEventListener('aimeat-live-update', handler);
    return () => window.removeEventListener('aimeat-live-update', handler);
  }, [load]);

  // The reminder settings are part of the finance settings (one record, PUT /v1/finance/settings).
  const set = useCallback(async (patch) => {
    try {
      const body = {};
      if (patch.propose !== undefined) body.reminders_propose = patch.propose;
      if (patch.after_days !== undefined) body.reminders_after_days = patch.after_days;
      if (patch.auto_send !== undefined) body.reminders_auto_send = patch.auto_send;
      await apiPut('/v1/finance/settings', body);
      await load();
    } catch (e) { showToast?.(e?.message || String(e), 'error'); }
  }, [load, showToast]);

  if (data === null) return null;
  const { reminders, settings } = data;
  const wanted = Math.round(Number(days));
  const daysValid = days.trim() !== '' && Number.isInteger(wanted) && wanted >= 0 && wanted <= 90;
  return html`
    <${PageSection} id="pnl-reminders" num=${num} title=${tt('title')}>
      <${List} cols="name-kind-doors" head=${reminders.length ? [tt('colInvoice'), tt('colSum'), ''] : null} empty=${tt('empty')}>
        ${reminders.map((line) => {
          const [word, tone] = stateOf(line);
          const id = line.invoice.id;
          const isOpen = openId === id;
          return html`<${Row} key=${id} open=${isOpen} onToggle=${() => setOpenId(isOpen ? null : id)}
              panel=${isOpen ? html`<${ReminderPanel} line=${line} showToast=${showToast} onDone=${load} />` : null}>
            <${Name} desc=${sentenceOf(line, settings)} tag=${html`<${Mark} kind="status" tone=${tone}>${tt(`state.${word}`)}<//>`}>${line.invoice.invoiceNumber}, ${line.invoice.buyerName}<//>
            <${Num}>${euros(line.invoice.totalGrossMinor)}<//>
            <${Doors}><${RowOpen} open=${isOpen} /><//>
          <//>`;
        })}
      <//>

      <${Space} above="large">
        <${Stack} gap="medium">
          <${Check} checked=${settings.propose} onChange=${() => set({ propose: !settings.propose })}
            hint=${tt('proposeHint')}>${tt('propose', { n: String(settings.after_days) })}<//>
          ${settings.propose && html`<${Line} gap="medium" align="end" wrap>
            <${TextField} label=${tt('afterDays')} inputMode="numeric" value=${days} onInput=${setDays} />
            ${daysValid && wanted !== settings.after_days && html`<${Action} onClick=${() => set({ after_days: wanted })}>${tt('saveDays')}<//>`}
          <//>`}
          <${Check} checked=${settings.auto_send} onChange=${() => set({ auto_send: !settings.auto_send })}
            hint=${tt(settings.auto_send ? 'autoOnHint' : 'autoOffHint')}>${tt('autoSend')}<//>
        <//>
      <//>
    <//>
  `;
}
