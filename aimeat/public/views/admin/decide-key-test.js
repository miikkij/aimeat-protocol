/**
 * @file decide-key-test.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's "does the node's TypeSafe key work?" button, shown under the decision
 *   model's settings in the admin Config tab (TARGET-080). One tiny real call on fixed text; the answer
 *   is the model that replied and TypeSafe's request id, or the reason in words.
 *
 *   It tests the key the node is RUNNING with, so a key typed into the field above and not yet saved
 *   is not what it tests; the note under the button says so.
 * @structure DecideKeyTest — a button and its result line
 * @usage html`<${DecideKeyTest} />` (config-tab.js SECTION_ACTIONS.decide)
 * @version-history
 *   v1.1.1 — 2026-12-03 — A failed test the provider answered is said in the reader's words
 *     (OPERATOR_WORDS); it showed the server's English sentence.
 *   v1.1.0 — 2026-09-27 — Library components only: the button is an Action, its note a meta Note,
 *     the answer a message Note (a refusal in the refusal colour, said as a status as before). The
 *     file writes no class.
 *   v1.0.0 — 2026-09-19 — Initial.
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { apiPost } from '/js/api.js';
import { Action } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { Row, Stack } from '/components/Layout.js';

/**
 * The codes whose words on the owner's card (decideCard.keyTest.<CODE>) also fit the operator: the
 * provider's own answers. The rest send the reader to the operator, or name a setting the server's
 * sentence names better for an operator, so those show the server's sentence.
 */
const OPERATOR_WORDS = new Set(['INVALID_API_KEY', 'JEV_RATE_LIMITED', 'JEV_TIMEOUT', 'JEV_SERVER']);

export function DecideKeyTest() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);

  const run = async () => {
    setBusy(true);
    setResult(null);
    try {
      const r = await apiPost('/v1/admin/decide/test', {});
      const d = r?.data ?? {};
      setResult(d.ok
        ? { ok: true, text: t('dashboard.decideKeyTestOk', { model: d.model || '', request: d.request_id || '' }) }
        : { ok: false, text: (OPERATOR_WORDS.has(d.code) && t(`decideCard.keyTest.${d.code}`)) || d.message || t('dashboard.decideKeyTestFailed') });
    } catch (err) {
      setResult({ ok: false, text: err?.message || t('dashboard.decideKeyTestFailed') });
    } finally {
      setBusy(false);
    }
  };

  return html`
    <${Stack} gap="small" above="medium">
      <${Row} wrap gap="medium">
        <${Action} small onClick=${run} disabled=${busy}>
          ${busy ? t('dashboard.decideKeyTesting') : t('dashboard.decideKeyTest')}
        <//>
        <${Note} kind="meta" inline>${t('dashboard.decideKeyTestNote')}<//>
      <//>
      ${result && html`<${Note} kind="message" error=${!result.ok} role="status">${result.text}<//>`}
    <//>`;
}

export default DecideKeyTest;
