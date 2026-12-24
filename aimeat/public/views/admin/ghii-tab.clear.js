/**
 * @file public/views/admin/ghii-tab.clear.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The dialog in which the operator clears content of a person's profile, on the Admin GHII
 *   page: the display name, the bio and the avatar, each with what it shows now, and an optional reason
 *   the person reads. A part that holds nothing cannot be chosen, and the button stays off until one is.
 *   The dialog reads GET /v1/admin/ghii/:ghii/profile when it opens, because the page's list holds the
 *   name only.
 *
 * @structure ClearProfileDialog({ user, name, onClose, onClear }) — the dialog, open while `user` is set
 * @usage html`<${ClearProfileDialog} key=${user?.ghii} user=${user} name=${nameOf(user)} onClose=${close} onClear=${clear} />`
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review, item 45.1).
 */
import { h } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { getGhiiProfile } from '/js/services/admin.js';
import { Modal } from '/components/Modal.js';
import { Action, Loud } from '/components/Action.js';
import { Check } from '/components/Check.js';
import { Note } from '/components/Note.js';
import { TextField } from '/components/TextField.js';
import { Stack } from '/components/Layout.js';

const G = (key, params) => t('dashboard.ghiiPage.' + key, params);

/** The parts, by the names the route gives them. */
const PARTS = [
  { id: 'display_name', label: 'clearName' },
  { id: 'bio', label: 'clearBio' },
  { id: 'avatar', label: 'clearAvatar' },
];

/** What a part shows now. The account card may show another name than the profile does. */
function shows(profile, id) {
  if (id !== 'display_name') return profile[id] || G('clearEmpty');
  const card = profile.registered_name ? G('clearRegistered', { name: profile.registered_name }) : '';
  return [profile.display_name, card].filter(Boolean).join(' · ') || G('clearEmpty');
}

/** Choose, then clear. `onClear(parts, reason)` returns a promise; the dialog closes when it settles. */
export function ClearProfileDialog({ user, name, onClose, onClear }) {
  const [profile, setProfile] = useState(null);
  const [failed, setFailed] = useState('');
  const [picked, setPicked] = useState([]);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const ghii = user?.ghii;
  useEffect(() => {
    if (!ghii) return undefined;
    let open = true;
    getGhiiProfile(ghii)
      .then((r) => { if (open) setProfile(r.data); })
      .catch((e) => { if (open) setFailed(e.message); });
    return () => { open = false; };
  }, [ghii]);
  if (!user) return null;

  const pick = (id, on) => setPicked((now) => (on ? [...now, id] : now.filter((p) => p !== id)));
  async function clear() {
    setBusy(true);
    try { await onClear(PARTS.map((p) => p.id).filter((id) => picked.includes(id)), reason.trim()); } finally { setBusy(false); onClose(); }
  }

  const parts = profile?.parts || [];
  let body = html`<${Note} kind="loading" />`;
  if (failed) body = html`<${Note} kind="message" error>${failed}<//>`;
  else if (profile && !parts.length) body = html`<${Note} kind="quiet">${G('clearNothing')}<//>`;
  else if (profile) {
    body = html`
      <${Stack}>
        ${PARTS.map((p) => html`
          <${Check} key=${p.id} checked=${picked.includes(p.id)} disabled=${!parts.includes(p.id)}
            onChange=${(on) => pick(p.id, on)} hint=${shows(profile, p.id)}>${G(p.label)}<//>`)}
      <//>
      <${TextField} label=${G('clearReason')} hint=${G('clearReasonHint')} value=${reason}
        maxLength=${500} onInput=${setReason} />`;
  }

  return html`
    <${Modal} open=${true} onClose=${onClose} title=${G('clearTitle', { name })}
      footer=${html`
        <${Action} onClick=${onClose}>${t('common.cancel')}<//>
        <${Loud} control danger disabled=${busy || !picked.length} onClick=${clear}>${G('clearBtn')}<//>`}>
      <${Stack}>
        <${Note}>${G('clearLead')}<//>
        ${body}
      <//>
    <//>`;
}
