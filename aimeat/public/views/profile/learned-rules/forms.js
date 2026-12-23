/**
 * @file public/views/profile/learned-rules/forms.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The forms of the Rules for your AI page: a rule the person writes (or changes the words
 *   of), and a no with its reason. Each keeps what is typed in its own state, so a live update of the
 *   list never empties a field.
 * @structure RuleForm · DeclineForm
 * @usage html`<${RuleForm} from=${rule} busy=${busy} send=${(body) => …} onCancel=${…} />`
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
import { Fields, FormActions } from '/components/Field.js';
import { TextField, TextArea } from '/components/TextField.js';
import { Action, Loud } from '/components/Action.js';
import { x } from './frame.js';

const html = htm.bind(h);

/**
 * The words of a rule. `from` is the rule whose words are changed; without it the form makes a new one
 * and also asks what the person corrected, which they may leave empty.
 */
export function RuleForm({ from, busy, send, onCancel }) {
  const [text, setText] = useState(from?.text || '');
  const [when, setWhen] = useState(from?.when || '');
  const [why, setWhy] = useState('');
  const body = () => ({ text, when, ...(from || !why.trim() ? {} : { why }) });
  return html`
    <${Fields}>
      <${TextArea} label=${x('text')} hint=${x('textHint')} rows=${2} grow autoFocus value=${text} maxLength=${300} onInput=${setText} />
      <${TextField} label=${x('when')} hint=${x('whenHint')} value=${when} maxLength=${150} onInput=${setWhen} />
      ${from ? null : html`<${TextArea} label=${x('why')} hint=${x('whyHint')} rows=${2} grow value=${why} maxLength=${1000} onInput=${setWhy} />`}
      <${FormActions}>
        <${Loud} control disabled=${busy || !text.trim()} onClick=${() => send(body())}>${x(from ? (from.state === 'approved' ? 'saveWords' : 'approveWords') : 'writeSend')}<//>
        <${Action} small control onClick=${onCancel}>${x('cancel')}<//>
      <//>
    <//>`;
}

/** A no, with a reason the person may leave out. */
export function DeclineForm({ busy, send, onCancel }) {
  const [reason, setReason] = useState('');
  return html`
    <${Fields}>
      <${TextArea} label=${x('declineReason')} hint=${x('declineReasonHint')} rows=${2} grow autoFocus value=${reason} maxLength=${500} onInput=${setReason} />
      <${FormActions}>
        <${Loud} control disabled=${busy} onClick=${() => send(reason.trim() ? { reason } : {})}>${x('declineSend')}<//>
        <${Action} small control onClick=${onCancel}>${x('cancel')}<//>
      <//>
    <//>`;
}
