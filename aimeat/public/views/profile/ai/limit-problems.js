/**
 * @file public/views/profile/ai/limit-problems.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The sentences about a stored AI budget, app limit or app list that is not valid, on the AI
 *   models page and on the older settings panel. A value the node can correct has a button beside its
 *   sentence, which asks the node to take out what is not valid in the value as stored.
 * @structure LimitProblems({ settings, fields, onFixed })
 * @usage html`<${LimitProblems} settings=${aiSettings} fields=${['app_allowlist']} onFixed=${reload} />`
 * @version-history
 *   v1.1.0 — 2026-12-22 — The button sends no value of the page's own, and the message says what it did (round 5).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, round 4).
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { apiPost } from '/js/api.js';
import { refusalMessage } from '/js/refusal-words.js';
import { limitProblems, repairWords } from '/js/services/ai-app-usage.js';
import { Note } from '/components/Note.js';
import { Action } from '/components/Action.js';
import { Row, Stack } from '/components/Layout.js';
import { stayAt } from './held-key.js';

const html = htm.bind(h);

/**
 * @param {{ settings: any, fields: string[], onFixed?: () => any }} props `settings` is the answer of
 *   GET /v1/ai/settings; `onFixed` reads it again after a save
 */
export function LimitProblems({ settings, fields, onFixed }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const problems = limitProblems(settings, fields);
  if (!problems.length && !message) return null;
  const id = `ai-limit-problems-${fields[0]}`;

  async function clear(fix) {
    setBusy(true);
    setMessage(null);
    try {
      setMessage({ text: repairWords(await apiPost('/v1/ai/settings', fix.body)) });
      await onFixed?.();
    } catch (e) { setMessage({ text: refusalMessage(e, t('aipage.saveFailed')), error: true }); }
    setBusy(false);
    // The pressed button goes with its sentence; the focus stays here, at the words that say what happened.
    stayAt(id);
  }

  return html`
    <${Stack} id=${id} focusLabel=${t('aipage.limitProblem.group')}>
      ${problems.map((p) => html`
        <${Row} key=${p.field} wrap>
          <${Note} kind="message" error>${p.words}<//>
          ${p.fix ? html`<${Action} small disabled=${busy} onClick=${() => clear(p.fix)}>${p.fix.label}<//>` : null}
        <//>`)}
      ${message ? html`<${Note} kind="message" error=${message.error}>${message.text}<//>` : null}
    <//>`;
}
