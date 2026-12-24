/**
 * @file federation-tab.join.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The admin Federation page's form for joining another AIMEAT server: the address, the tier this
 *   server gives the other once it accepts, and what happens next or why it did not go through, in the
 *   operator's language. Beside it the sentence to give one's own AI, which does the same with the MCP tool
 *   aimeat_admin_federation_join. Both run services/federation/join.ts through POST /v1/admin/federation/join.
 *   The tier `home` joins this AIMEAT as a person's home computer; its state is then in the box of
 *   federation-tab.home-link.js, and the form closes.
 * @structure JoinForm({ busy, result, home, onJoin, onClose }) · joinPrompt(url, tier)
 * @version-history
 *   v1.1.0 — 2026-12-24 — The tier `home`: this AIMEAT joins one on the internet as a home computer.
 *   v1.0.0 — 2026-12-22 — Initial: the page had no way to join another server and no word to give an AI.
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { Action, Actions } from '/components/Action.js';
import { SettingBox } from '/components/Box.js';
import { TextField } from '/components/TextField.js';
import { Choice } from '/components/Choice.js';
import { Space } from '/components/Layout.js';
import { Note } from '/components/Note.js';

const html = htm.bind(h);
const S = (key, params) => t('admin.fed.joinOut.' + key, params);
/** The refusals the form says in the operator's words; any other shows the server's own answer. */
const KNOWN = new Set(['ALREADY_PEER', 'NOT_AIMEAT', 'DISCOVERY_FAILED', 'INVALID_URL', 'INTRODUCTION_FAILED', 'INTRODUCTION_REFUSED', 'NODE_KEY_MISSING',
  'HOME_COMPUTERS_UNSUPPORTED', 'HOME_COMPUTERS_OFF', 'ALREADY_JOINED', 'SELF_NODE_ID']);

/** The sentence an operator gives their own AI to join `url` at `tier`, in the reader's language. */
export function joinPrompt(url, tier) {
  const value = tier || 'contact';
  // The tier in the reader's words, with the value the tool takes beside it.
  return S(value === 'home' ? 'promptHome' : 'prompt', { url: url || 'https://aimeat.io', tier: `${t('dashboard.fedTier_' + value)} (${value})` });
}

/**
 * `result` is { ok: true, data } after a request went out, or { ok: false, code, answer } after a refusal.
 */
export function JoinForm({ busy, result, home, onJoin, onClose }) {
  // `home` is the link AIMEAT Desktop opens: the tier is chosen, and the address is the one most people join.
  const [url, setUrl] = useState(home ? 'https://aimeat.io' : '');
  const [tier, setTier] = useState(home ? 'home' : 'contact');
  const tiers = [
    { value: 'contact', label: t('dashboard.fedTier_contact'), hint: S('tierContact') },
    { value: 'visiting', label: t('dashboard.fedTier_visiting'), hint: S('tierVisiting') },
    { value: 'member', label: t('dashboard.fedTier_member'), hint: S('tierMember') },
    { value: 'home', label: t('dashboard.fedTier_home'), hint: S('tierHome') },
  ];
  const paste = joinPrompt(url.trim(), tier);
  return html`
    <${Space} above="large">
      <${SettingBox} label=${S('label')}>
        ${S(tier === 'home' ? 'bodyHome' : 'body')}
        <${Space} above="medium">
          <${TextField} label=${S('url')} value=${url} onInput=${setUrl} onEnter=${() => url && !busy && onJoin(url.trim(), tier)}
            placeholder="https://aimeat.io" />
        <//>
        <${Space} above="medium">
          <${Choice} label=${S('tier')} boxed cols=${2} value=${tier} onChange=${setTier} options=${tiers} />
        <//>
        <${Space} above="medium"><${Actions}>
          <${Action} small disabled=${busy || !url.trim()} onClick=${() => onJoin(url.trim(), tier)}>${busy ? S('going') : S(tier === 'home' ? 'goHome' : 'go')}<//>
          <${Action} small soft onClick=${onClose}>${S('cancel')}<//>
        <//><//>
        ${result && html`
          <${Space} above="medium">
            ${result.ok
      ? html`<${Note} kind="lead">${result.data.status === 'auto_approved'
        ? S('accepted', { node: result.data.target_node_id })
        : S('sent', { node: result.data.target_node_id, id: result.nodeId })}<//>`
      : html`
              <${Note} kind="message" error>${KNOWN.has(result.code) ? S('err.' + result.code) : S('err.other')}<//>
              ${result.answer ? html`<${Note}>${S('answer')}: ${result.answer}<//>` : null}`}
          <//>`}
        <${Space} above="medium">
          <${Note}>${S('ai')}<//>
          <${Note} mono>${paste}<//>
          <${Actions}><${Action} small soft copy=${paste}>${S('copy')}<//><//>
        <//>
      <//>
    <//>`;
}
