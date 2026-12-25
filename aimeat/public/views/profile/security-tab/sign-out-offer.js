/**
 * @file sign-out-offer.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The offer to sign out everywhere, shown after a change to how the account is entered: a
 *   passkey was removed (passkeys.js) or two-step sign-in was turned on (two-factor.js). The change ends
 *   no sign-in by itself, so the note says that and leaves the choice to the person (Jouni, 2026-12-25).
 *   The act is the existing DELETE /v1/auth/sessions, which ends this browser's sign-in too: after it
 *   the page signs out here, and the profile page shows its sign-in.
 * @structure SignOutOffer({ showToast, onDismiss })
 * @usage html`${offer && html`<${SignOutOffer} showToast=${showToast} onDismiss=${() => setOffer(false)} />`}`
 * @version-history
 *   v1.0.0 -- 2026-12-25 -- Initial (security review, decisions of portions 53 and 54).
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { revokeAllSessions } from '/js/services/security.js';
import { logout } from '/js/services/auth.js';
import { useConfirm } from '/components/Modal.js';
import { Note } from '/components/Note.js';
import { Action, Actions } from '/components/Action.js';
import { Space } from '/components/Layout.js';

export function SignOutOffer({ showToast, onDismiss }) {
  const { confirm, ConfirmUI } = useConfirm();
  const [busy, setBusy] = useState(false);

  function askSignOut() {
    confirm(t('profile.security.signOutOffer.confirm'), async () => {
      setBusy(true);
      try {
        const answer = await revokeAllSessions();
        if (answer?.ok === false) throw new Error(answer.error?.message || '');
        showToast(t('profile.security.signOutOffer.done'));
        await logout();
      } catch (e) {
        showToast(e?.message || t('profile.security.signOutOffer.failed'), true);
        setBusy(false);
      }
    }, { danger: true, confirmLabel: t('profile.security.signOutOffer.act') });
  }

  return html`
    <${Space} below="large">
      <${Note} kind="aside" size="small">
        <${Space} below="small">${t('profile.security.signOutOffer.body')}<//>
        <${Actions}>
          <${Action} small disabled=${busy} onClick=${askSignOut}>${t('profile.security.signOutOffer.act')}<//>
          <${Action} small soft disabled=${busy} onClick=${onDismiss}>${t('profile.security.signOutOffer.later')}<//>
        <//>
      <//>
    <//>
    <${ConfirmUI} />
  `;
}
