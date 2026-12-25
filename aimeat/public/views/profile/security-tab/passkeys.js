/**
 * @file passkeys.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The passkey section of the profile Security tab: the devices that can sign in as
 *   you, adding this one, renaming them and taking one away.
 *
 *   THE CEREMONY IS NOT HERE. Adding a device goes through /js/services/auth.js, the same code
 *   the sign-in modal uses for the other half of the flow, so the browser plumbing has one home
 *   (src/static/sdk-libs/auth/passkey.js) and the two surfaces cannot disagree about it.
 *
 *   A PASSKEY REPLACES NOTHING. Adding one does not remove the password and does not switch off
 *   two-step sign-in; it is another way in, and the section says so, because a person who thinks
 *   their password is gone will not understand what happened when they are asked for it.
 *
 *   IN A ROW. The Access page shows this section inside its own sign-in row, which already names it:
 *   `inRow` leaves out the heading and the first line, and the card takes a row's air.
 *
 * @structure PasskeysSection({ showToast, inRow })
 * @usage html`<${PasskeysSection} showToast=${showToast} inRow />`
 * @version-history
 *   v1.13.0 -- 2026-12-25 -- After a removal the section offers to sign out everywhere (sign-out-offer.js): the removal signs nobody out (security review, decisions of portions 53 and 54).
 *   v1.12.0 -- 2026-11-01 -- On a node the store sold, the note under "add this device" names the sign-in link, not a password (stillHavePasswordPlace; Jouni's review of the Access page).
 *   v1.11.1 -- 2026-09-28 -- No escHtml() on text preact renders: preact escapes text and attributes
 *     itself, so a passkey name with a quote or an ampersand showed as &quot; / &amp;.
 *   v1.11.0 -- 2026-09-26 -- Every part is a component that takes data (Card section, List rows with
 *     the typewriter meta line and the doors at the end, Note, Action/Loud, TextField, SubHeading,
 *     Layout); the section writes no class. The devices are list rows (the majority look for rows
 *     of things) instead of a framed box each; nothing they said or did goes. `inRow` replaces the
 *     Access page's CSS that hid the heading and the first line.
 *   v1.10.0 -- 2026-09-26 -- The line under a passkey's name is the Listing's typewriter line (.listing-meta), a unification: Jouni's decision "Meta line".
 *   v1.9.0 -- 2026-09-26 -- A small heading over a group of fields, a card or a note is the Sub-heading (.sub-heading: small ink headline letters); the coral small capitals, the bold ink words and the coral headline letters go (a unification: Jouni's decision "Sub-heading").
 *   v1.8.0 -- 2026-09-26 -- A framed box is the Object box (.poster-box), the one that stands out (an opened row, the way to take first) its raised tone; a page rule keeps only its place (a unification: Jouni's decision "Box").
 *   v1.7.0 -- 2026-09-26 -- A way on is the action link's small tone, a soft one its lower-case tone, one at the end of a row its row cut (a unification: Jouni's decision "Action link in Settings").
 *   v1.6.0 -- 2026-09-25 -- Every one-line field is the Text field (.og-input); a place keeps only its layout (a unification: the look most tabs use).
 *   v1.5.0 -- 2026-09-25 -- Every hint is the Hint (poster-hint, components/Hint.js), the look most Settings & Controls tabs draw (UI consolidation phase 5, a unification).
 *   v1.4.0 -- 2026-09-25 -- The row labels (field and key labels, column heads, box labels) wear .poster-label (Jouni's decision "Row label", a unification).
 *   v1.3.0 — 2026-09-25 — A delete, revoke or reset link keeps its coral as the action link's danger
 *     tone, .poster-action--danger (Jouni's decision "Action link").
 *   v1.2.0 — 2026-09-25 — Every quiet way on is the library's action link, .poster-action, with the
 *     tone its meaning names: more for "show all" and more of a list, back, text for a plain grey
 *     word, quiet (Jouni's decisions "Action link", "Panel action", "Dismiss", "Small link", "Step
 *     button").
 *   v1.1.0 — 2026-09-25 — The loud action is the library's dark block, .poster-slab: the control cut
 *     where it sits in a row of controls or waits to be enabled, the danger tone for a delete that
 *     cannot be undone (Jouni's decision "Loud action").
 *   2026-09-25 -- The lines that say a list is empty (or has nothing to show yet) are the quiet sentence (.poster-quiet, QuietNote), a unification: Jouni's decision "Empty line".
 *   2026-09-13 -- V2t: compose card and section top rules from poster.css.
 *   v1.0.0 — 2026-09-04 — Initial.
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { customerNode } from '/js/site.js';
import { useConfirm } from '/components/Modal.js';
import * as securityService from '/js/services/security.js';
import { passkeySupported, addPasskey } from '/js/services/auth.js';
import { swallowed } from '/js/swallowed.js';
import { date as fmtDate } from '/js/format.js';
import { Card } from '/components/Card.js';
import { Note } from '/components/Note.js';
import { Action, Loud } from '/components/Action.js';
import { TextField } from '/components/TextField.js';
import { SubHeading } from '/components/SubHeading.js';
import { Space } from '/components/Layout.js';
import { List, Row, Name, Doors } from '/components/List.js';
import { SignOutOffer } from './sign-out-offer.js';

/** What the device is, in the person's words rather than the protocol's. */
function whereItLives(p) {
  if (p.backed_up) return t('profile.security.passkeys.synced');
  if ((p.transports || []).includes('internal')) return t('profile.security.passkeys.thisDevice');
  return t('profile.security.passkeys.securityKey');
}

export function PasskeysSection({ showToast, inRow }) {
  const { confirm, ConfirmUI } = useConfirm();
  const [state, setState] = useState(null);
  const [busy, setBusy] = useState(false);
  const [renaming, setRenaming] = useState(null);
  const [renameValue, setRenameValue] = useState('');
  // A device was removed here: the offer to sign out everywhere stands until it is taken or put away.
  const [offerSignOut, setOfferSignOut] = useState(false);

  const load = useCallback(async () => {
    try { setState(await securityService.listPasskeys()); }
    catch (err) { swallowed('passkeys: list', err); setState({ passkeys: [], count: 0, available: false }); }
  }, []);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const handler = () => load();
    window.addEventListener('aimeat-live-update', handler);
    return () => window.removeEventListener('aimeat-live-update', handler);
  }, [load]);

  // Nothing to show while the node's answer is still on its way, and nothing at all on a node that
  // has passkeys switched off or in a browser that cannot do them.
  if (!state) return null;
  const supported = passkeySupported();
  if (!state.available) return null;

  async function addThisDevice() {
    setBusy(true);
    try {
      await addPasskey(t('profile.security.passkeys.defaultLabel'));
      showToast(t('profile.security.passkeys.added'));
      await load();
    } catch (e) {
      // Closing the device prompt is the person changing their mind, not a failure.
      if (e?.code !== 'PASSKEY_CANCELLED') showToast(e.message || t('profile.error'), true);
    }
    setBusy(false);
  }

  async function saveName(id) {
    const label = renameValue.trim();
    if (!label) return;
    try {
      await securityService.renamePasskey(id, label);
      setRenaming(null);
      await load();
    } catch (e) { showToast(e.message || t('profile.error'), true); }
  }

  function removeDevice(p) {
    const last = state.count === 1;
    const question = last
      ? t('profile.security.passkeys.removeLastConfirm').replace('{name}', p.label)
      : t('profile.security.passkeys.removeConfirm').replace('{name}', p.label);
    confirm(question, async () => {
      try {
        await securityService.deletePasskey(p.id);
        showToast(t('profile.security.passkeys.removed'));
        setOfferSignOut(true);
        await load();
      } catch (e) { showToast(e.message || t('profile.error'), true); }
    }, { danger: true });
  }

  // One device: its name (or the field that renames it), what it is and when it was last used (the
  // typewriter meta line), and its two ways on at the end of the row.
  const device = (p) => html`
    <${Row} key=${p.id}>
      <${Name} meta=${html`${whereItLives(p)}${' · '}${p.last_used_at
          ? t('profile.security.passkeys.lastUsed').replace('{when}', fmtDate(p.last_used_at))
          : t('profile.security.passkeys.neverUsed')}`}>
        ${renaming === p.id
          ? html`<${TextField} maxLength=${80} value=${renameValue} autoFocus
              onInput=${setRenameValue} onEnter=${() => saveName(p.id)}
              actions=${html`
                <${Loud} control onClick=${() => saveName(p.id)}>${t('profile.security.save')}<//>
                <${Action} small onClick=${() => setRenaming(null)}>${t('profile.cancel')}<//>`} />`
          : p.label}
      <//>
      <${Doors}>${renaming !== p.id && html`
        <${Action} small row onClick=${() => { setRenaming(p.id); setRenameValue(p.label); }}>
          ${t('profile.security.passkeys.rename')}
        <//>
        <${Action} small row tone="danger" onClick=${() => removeDevice(p)}>
          ${t('profile.security.passkeys.remove')}
        <//>
      `}<//>
    <//>`;

  return html`
    ${inRow ? null : html`
      <${Space} above="section"><${SubHeading} level=${3}>${t('profile.security.passkeys.title')}<//><//>
      <${Space} below="large"><${Note}>${t('profile.security.passkeys.desc')}<//><//>`}
    <${Card} tone="section" inRow=${inRow}>
      ${offerSignOut && html`<${SignOutOffer} showToast=${showToast} onDismiss=${() => setOfferSignOut(false)} />`}
      ${state.count === 0
        ? html`<${Space} below="small"><${Note} kind="quiet">${t('profile.security.passkeys.none')}<//><//>`
        : html`<${Space} below="large"><${List} cols="name-doors">${state.passkeys.map(device)}<//><//>`}

      ${supported
        ? html`
          <${Loud} control disabled=${busy} onClick=${addThisDevice}>
            ${busy ? t('profile.security.twoFactor.working') : t('profile.security.passkeys.addThisDevice')}
          <//>
          <${Space} above="tight"><${Note}>${t(customerNode() ? 'profile.security.passkeys.stillHavePasswordPlace' : 'profile.security.passkeys.stillHavePassword')}<//><//>
        `
        : html`<${Note}>${t('profile.security.passkeys.unsupported')}<//>`}
    <//>
    <${ConfirmUI} />
  `;
}
