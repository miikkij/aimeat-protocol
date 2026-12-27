/**
 * @file public/views/report.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The page where anybody reports content of this server, with no account, at
 *   /v1/report (moderation.public_reports). An app's info panel opens it with the app's address filled
 *   in (?url=<address>, utils/app-info-badge.ts); the terms name it.
 *
 *   The page sends the address, the reason and the reporter's own words to POST /v1/reports and shows
 *   the report's number. It never says whether the address holds anything, because the server does not:
 *   the answer to a stranger is the same for content that exists and content that does not. It asks for
 *   no name and no address, so it says that nobody can write back, and where to write for an answer.
 * @structure default export ReportContent() — the form · received · not taken here
 * @usage routed at /v1/report by spa.html (and SPA_PAGE_PATHS in src/data/spa-page-paths.ts)
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 5).
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { apiPost } from '/js/api.js';
import { contactHref } from '/js/site.js';
import { swallowed } from '/js/swallowed.js';
import { refusalCode, refusalText } from '/js/refusal-words.js';
import { AskPage } from '/components/AskPage.js';
import { Action, Loud } from '/components/Action.js';
import { Label } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { Fields } from '/components/Field.js';
import { TextField, TextArea } from '/components/TextField.js';
import { Select } from '/components/Select.js';

const html = htm.bind(h);
const S = (key, vars) => t('reportContent.' + key, vars);
const REASONS = ['illegal', 'inappropriate', 'spam', 'unreliable', 'undisclosed_ai', 'other'];

/** Where a person writes when they want an answer; null on a server that names no address. */
const Write = () => {
  const href = contactHref(S('mailSubject'));
  return href ? html`<${Action} href=${href}>${S('write')}<//>` : null;
};

export default function ReportContent() {
  const [url, setUrl] = useState(new URLSearchParams(window.location.search).get('url') || '');
  const [reason, setReason] = useState('');
  const [words, setWords] = useState('');
  const [reference, setReference] = useState('');
  const [closed, setClosed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const send = async () => {
    setBusy(true); setError('');
    try {
      const res = await apiPost('/v1/reports', { url: url.trim(), reason, ...(words.trim() ? { description: words.trim() } : {}) });
      setReference((res.data ?? res).reference);
    } catch (err) {
      swallowed('report: send', err);
      if (refusalCode(err) === 'NOT_FOUND') setClosed(true);
      else setError(refusalText(err, 'reportContent.refusal.', 'reportContent.refusal.failed'));
    } finally { setBusy(false); }
  };

  const tag = html`<${Label}>${S('tag')}<//>`;
  if (closed) {
    return html`<${AskPage} tag=${tag} title=${S('closedTitle')} doors=${html`<${Write} />`}>
      <${Note} kind="lead">${S('closed')}<//>
    <//>`;
  }
  if (reference) {
    return html`<${AskPage} tag=${tag} title=${S('doneTitle')} doors=${html`<${Write} />`}>
      <${Note} kind="lead">${S('done')}<//>
      <${Note}>${S('reference', { reference })}<//>
    <//>`;
  }
  return html`
    <${AskPage} tag=${tag} title=${S('title')}
      doors=${html`<${Loud} control disabled=${busy || !url.trim() || !reason} onClick=${send}>${S(busy ? 'working' : 'send')}<//>`}>
      <${Note} kind="lead">${S('lead')}<//>
      <${Fields}>
        <${TextField} label=${S('url')} hint=${S('urlHint')} name="url" value=${url} onInput=${setUrl} required />
        <${Select} label=${S('reason')} name="reason" value=${reason} onChange=${setReason} placeholder=${S('reasonPick')} required
          options=${REASONS.map((r) => [r, S('reasons.' + r)])} />
        <${TextArea} label=${S('words')} hint=${S('wordsHint')} name="description" value=${words} onInput=${setWords} maxLength=${4000} />
      <//>
      <${Note}>${S('noReply')}<//>
      ${error ? html`<${Note} kind="message" error>${error}<//>` : null}
    <//>`;
}
