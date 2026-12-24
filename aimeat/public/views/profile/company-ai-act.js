/**
 * @file public/views/profile/company-ai-act.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The AI Act status of one company, on its page under Companies: one table of
 *   obligation, evidence and gap (GET /v1/companies/:id/ai-act, services/compliance/ai-act-status.ts).
 *   The obligations concern an organisation that uses AI in its work and not a private person's own
 *   use, which is why the status is on the company. The people counted are the owner and the active
 *   members of the shared place the company is linked to.
 *
 *   WHAT THE OWNER DOES HERE. Prints the status as a PDF. Reminds the people without a recorded AI
 *   onboarding (POST /v1/companies/:id/ai-act/remind): each gets a notification with the sentence to
 *   say to their own AI, and nothing is recorded for them. Copies that sentence for their own AI when
 *   their own onboarding is missing. A row's button opens the page where its gap is fixed.
 *
 *   The section reads its own data and re-reads it on a live update, so the company page passes only
 *   the company. Made of the component kit: it passes data and never a class.
 * @structure CompanyAiAct
 * @usage html`<${CompanyAiAct} company=${co} />`
 * @version-history
 *   v1.0.1 — 2026-12-24 — The answer to a reminder also names who was reminded less than a week ago and
 *     who it did not reach (security review portion 52, F-393689b31f).
 *   v1.0.0 — 2026-12-05 — Initial (wish-ai-act-tila-yhdell-sivulla-velvoitteet-todisteet-ja-puutteet).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { apiGet, apiPost } from '/js/api.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { swallowed } from '/js/swallowed.js';
import { PageSection } from '/components/PageSection.js';
import { Note } from '/components/Note.js';
import { Action, Loud, Actions } from '/components/Action.js';
import { PrintPage, PrintOnly } from '/components/PrintPage.js';
import { goTab } from './companies/frame.js';
import { AiActTable, AiActNote, AiActPrint, tabOfFix } from '../ai-act-table.js';

const html = htm.bind(h);
const A = (key, vars) => t('aiAct.' + key, vars);

export function CompanyAiAct({ company, num = '07' }) {
  const [status, setStatus] = useState(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);   // { text, error } after a reminder
  const [printing, setPrinting] = useState(false);
  const id = company?.id;

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const r = await apiGet(`/v1/companies/${encodeURIComponent(id)}/ai-act`);
      setStatus(r?.data?.ai_act || null);
      setFailed(false);
    } catch (e) {
      setFailed(true);
      swallowed('company-ai-act: load', e);
    }
  }, [id]);

  useEffect(() => { setStatus(null); setMessage(null); load(); }, [load]);
  useEffect(() => onLiveUpdate(['compliance', 'organisms', 'companies', 'apps'], load), [load]);
  // The document prints after it has painted, and the page comes back when the print dialog closes.
  useEffect(() => {
    if (!printing) return;
    window.print();
    setPrinting(false);
  }, [printing]);

  const remind = async () => {
    setBusy(true);
    try {
      const r = await apiPost(`/v1/companies/${encodeURIComponent(id)}/ai-act/remind`, {});
      const { invited = [], recently_reminded: lately = [], not_sent: notSent = [] } = r?.data || {};
      const said = [
        invited.length ? A('reminded', { names: invited.join(', ') }) : '',
        lately.length ? A('remindedLately', { names: lately.join(', ') }) : '',
        notSent.length ? A('remindNotSent', { names: notSent.join(', ') }) : '',
      ].filter(Boolean);
      setMessage({ text: said.join(' ') || A('remindedNone'), error: notSent.length > 0 });
    } catch (e) {
      setMessage({ text: e?.message || A('remindFailed'), error: true });
      swallowed('company-ai-act: remind', e);
    }
    setBusy(false);
  };

  // A row's button: another Settings page, or the section of this page that links a shared place.
  const openFix = (fix) => {
    const to = tabOfFix(fix);
    if (!to) return;
    if (to.tab === 'companies') { document.getElementById('co-actors')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
    goTab(to.tab);
  };

  const literacy = (status?.rows || []).find((r) => r.code === 'ai-literacy');
  const e = literacy?.evidence || {};
  // The owner's own onboarding is missing: the sentence to say to their own AI, ready to copy.
  const ownMissing = !!literacy && !e.you;
  // Someone other than the owner is without one, and the owner sees who: the reminder can go.
  const canRemind = !!e.names_shown && (e.missing || 0) - (ownMissing ? 1 : 0) > 0;
  const extra = (row) => (row.code === 'ai-literacy' && ownMissing
    ? html`<${Action} small soft copy=${A('ownPrompt')} copiedLabel=${A('copied')}>${A('copyPrompt')}<//>` : null);

  return html`
    <${PageSection} id="co-aiact" num=${num} title=${A('title')}>
      <${Note} kind="lead">${A('lead.company')}<//>
      ${!status
        ? (failed ? html`<${Note} kind="quiet">${A('loadFailed')}<//>` : html`<${Note} kind="loading">${A('loading')}<//>`)
        : html`
          <${AiActTable} status=${status} onDoor=${openFix} extra=${extra} />
          <${Actions} under>
            <${Loud} control onClick=${() => setPrinting(true)}>${A('print')}<//>
            <${Action} small disabled=${busy || !canRemind} onClick=${remind}>${A('remind')}<//>
          <//>
          ${message ? html`<${Note} kind="message" error=${!!message.error}>${message.text}<//>` : null}
          <${AiActNote} status=${status} />
          ${printing ? html`<${PrintPage}><${PrintOnly}><${AiActPrint} status=${status} alone place=${status.company?.place || ''} /><//><//>` : null}`}
    <//>`;
}

export default CompanyAiAct;
