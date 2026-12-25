/**
 * @file public/views/profile/ecosystem-tab.pending.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a waiting outside-app request asks for, on its row in Profile > Outside apps:
 *   the data areas the app asked for, each with a tick the owner keeps or takes off, and the markers
 *   the server returns for a request that reconnects an app already connected (`reconnect`) or that
 *   carries another key than the connection has (`key_changed`, with both fingerprints).
 *
 *   WHY (secaudit2026oct22, leads 2378 and 2415, the portal part). The approve route grants the app's
 *   own list of data areas when the body names none, and the row neither showed that list nor sent
 *   one, so an owner who picked "Read only" for an app could grant it every shared space they belong
 *   to without seeing it. The row also looked the same for a new app and for a key replacement of a
 *   working connection. Now the row shows both, and the approval sends `data_areas` from the ticks
 *   (ecosystem-tab.helpers.js chosenAreas).
 *
 *   OWN-TICK WORDS (secaudit2026nov08 round 14, older item O5). A word the app asks for that no
 *   access level carries (`own_tick_scopes` of the request: receivers:manage, the read-as-owner
 *   words and the rest) is shown in plain words, unticked; the approval sends only the ones the owner
 *   ticks (ecosystem-tab.helpers.js chosenScopes), the way the agent permission editor treats them.
 *
 *   EARLIER DATA. An app the owner removed left what it stored, and the next app of that name reads it.
 *   The row says so (`earlier_data`) with a tick, off at first, that deletes it with the approval.
 * @structure EcoPendingAccess({ request, ticks, onTick, wordTicks, onWordTick, clearEarlier, onClearEarlier })
 * @usage html`<${EcoPendingAccess} request=${r} ticks=${ticks[r.user_code]} onTick=${(i, on) => ...}
 *   wordTicks=${words[r.user_code]} onWordTick=${(word, on) => ...}
 *   clearEarlier=${clears[r.user_code]} onClearEarlier=${(on) => ...} />`
 * @version-history
 *   2026-12-25 — What a removed app of the same name left is named, with a tick that deletes it (security
 *     review portion 54).
 *   v1.2.0 — 2026-11-08 — The words outside every access level, unticked, one tick each
 *     (secaudit2026nov08 round 14, older item O5).
 *   v1.1.0 — 2026-10-27 — A same-key reconnect that did not prove it holds the pinned key
 *     (`key_proven` false) is marked with the danger tone and a hint (secaudit2026oct26,
 *     token-pickup-without-pinned-key-proof). A question mark beside the mark explains it
 *     (explain.ecosystem.reconnectUnproven; Jouni, 2026-10-27).
 *   v1.0.0 — 2026-10-25 — Initial (secaudit2026oct22).
 */
import { h } from 'preact';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { Check } from '/components/Check.js';
import { Mark, Code } from '/components/Mark.js';
import { Hint } from '/components/Hint.js';
import { HelpTip } from '/components/HelpTip.js';
import { Stack } from '/components/Layout.js';
import { areaSentence, initialTicks } from './ecosystem-tab.helpers.js';
import { permLabel } from './agents/scope-config.js';

const html = htm.bind(h);

/** One own-tick word in plain words: the sentence the agent permission editor shows for it. */
const wordLabel = (word) => { const [domain, perm] = String(word).split(':'); return perm ? permLabel(perm, domain) : word; };

/**
 * The data areas with their ticks, and the reconnect and key-change markers.
 * @param {{ request: any, ticks?: boolean[], onTick: (index: number, on: boolean) => void,
 *   wordTicks?: Record<string, boolean>, onWordTick?: (word: string, on: boolean) => void,
 *   clearEarlier?: boolean, onClearEarlier?: (on: boolean) => void }} props
 */
export function EcoPendingAccess({ request, ticks, onTick, wordTicks, onWordTick, clearEarlier, onClearEarlier }) {
  const earlier = request?.earlier_data;
  const areas = request?.requested_data_areas || [];
  const on = Array.isArray(ticks) ? ticks : initialTicks(request);
  const words = request?.own_tick_scopes || [];
  // A same-key reconnect that did not sign with the pinned key (key_proven false) is marked like a
  // key change, since anyone who knows the public key can send it.
  const unproven = request.reconnect && !request.key_changed && request.key_proven === false;
  const label = request.key_changed ? 'profile.ecosystem.keyChanged'
    : unproven ? 'profile.ecosystem.reconnectUnproven' : 'profile.ecosystem.reconnect';
  return html`
    <${Stack} gap="small" above="small">
      ${request.reconnect && html`
        <span>
          <${Mark} kind="status" tone=${request.key_changed || unproven ? 'danger' : 'attention'}>
            ${t(label)}
          <//>
          ${unproven && html` <${HelpTip} term="ecosystem.reconnectUnproven" label=${t(label)} />`}
        </span>`}
      ${unproven && html`<${Hint}>${t('profile.ecosystem.reconnectUnprovenHint', { app: request.display_name || request.app })}<//>`}
      ${request.key_changed && html`
        <${Hint}>
          ${t('profile.ecosystem.keyChangedHint', { app: request.display_name || request.app })}
          ${' '}<${Code}>${request.pinned_key_fingerprint}<//> → <${Code}>${request.key_fingerprint}<//>
        <//>`}
      ${earlier && html`
        <span><${Mark} kind="status" tone=${earlier.same_key === true ? 'attention' : 'danger'}>${t('profile.ecosystem.earlierMark')}<//></span>
        <${Hint}>
          ${t('profile.ecosystem.earlierHint', { records: earlier.records, files: earlier.files })}
          ${earlier.same_key === undefined ? '' : ` ${t(earlier.same_key ? 'profile.ecosystem.earlierSameKey' : 'profile.ecosystem.earlierOtherKey')}`}
        <//>
        <${Check} checked=${!!clearEarlier} onChange=${(v) => onClearEarlier?.(v)}>${t('profile.ecosystem.earlierDelete')}<//>`}
      ${areas.length > 0
        ? html`
          <div>
            <${Hint}>${t('profile.ecosystem.areasTitle')}<//>
            ${areas.map((a, i) => html`
              <${Check} key=${`${a.area}:${a.pattern}:${i}`} checked=${on[i] !== false} onChange=${(v) => onTick(i, v)}>
                ${areaSentence(a, t)}
              <//>`)}
          </div>`
        : html`<${Hint}>${t('profile.ecosystem.areasNone')}<//>`}
      ${words.length > 0 && html`
        <div>
          <${Hint}>${t('profile.ecosystem.ownTickTitle')}<//>
          ${words.map((w) => html`
            <${Check} key=${w} checked=${(wordTicks || {})[w] === true} onChange=${(v) => onWordTick?.(w, v)}>
              ${wordLabel(w)} (${w})
            <//>`)}
        </div>`}
    <//>`;
}
