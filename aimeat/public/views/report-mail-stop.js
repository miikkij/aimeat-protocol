/**
 * @file public/views/report-mail-stop.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The page the stop link of a mailed compliance report opens, at
 *   /v1/report-mail-stop?token=<token> (services/compliance-report/report-mail.ts writes the address). The
 *   reader may have no account, so the page asks for no sign-in: the token is the only credential.
 *
 *   Opening the page stops nothing, because mail scanners open every link. The button sends the token
 *   (POST /v1/public/compliance-report-mail/stop), and the page then says that the emails stopped, or
 *   that the address was not on the list any more.
 * @structure default export ReportMailStop() — asking · stopped · not on the list
 * @usage routed at /v1/report-mail-stop by spa.html (and SPA_PAGE_PATHS in src/data/spa-page-paths.ts)
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { apiPost } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { refusalCode, refusalText } from '/js/refusal-words.js';
import { AskPage } from '/components/AskPage.js';
import { Loud } from '/components/Action.js';
import { Label } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { Stack } from '/components/Layout.js';

const html = htm.bind(h);
const S = (key) => t('reportMailStop.' + key);
const GONE = 'LINK_NOT_VALID';

export default function ReportMailStop() {
  const token = new URLSearchParams(window.location.search).get('token') || '';
  const [state, setState] = useState(token ? 'asking' : 'gone');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const stop = async () => {
    setBusy(true); setError('');
    try {
      await apiPost('/v1/public/compliance-report-mail/stop', { token });
      setState('stopped');
    } catch (err) {
      swallowed('report-mail-stop: stop', err);
      if (refusalCode(err) === GONE) setState('gone');
      else setError(refusalText(err, 'reportMailStop.refusal.', 'reportMailStop.refusal.failed'));
    } finally { setBusy(false); }
  };

  const tag = html`<${Label}>${S('tag')}<//>`;
  if (state !== 'asking') {
    const gone = state === 'gone';
    return html`<${AskPage} tag=${tag} title=${S(gone ? 'goneTitle' : 'doneTitle')}>
      <${Note} kind="lead">${S(gone ? 'refusal.' + GONE : 'done')}<//>
    <//>`;
  }
  return html`
    <${AskPage} tag=${tag} title=${S('title')}
      doors=${html`<${Loud} control disabled=${busy} onClick=${stop}>${busy ? S('working') : S('stop')}<//>`}>
      <${Stack} gap="medium">
        <${Note} kind="lead">${S('lead')}<//>
        ${error ? html`<${Note} kind="message" error>${error}<//>` : null}
      <//>
    <//>`;
}
