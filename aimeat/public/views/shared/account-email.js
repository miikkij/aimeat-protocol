/**
 * @file public/views/shared/account-email.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The account's email address as one line under the identity in a person's head: the
 *   home's nameplate and the Settings overview. A person who has accounts on more than one node can
 *   see which address this one uses, and so where its sign-in links and reset codes go: the reset
 *   mails only a confirmed address (services/owner/recovery-address.ts). An address not confirmed yet, or
 *   none, says so and links to the Email settings, where it is confirmed.
 *
 *   The record is GET /v1/ghii/me (notification_email, email_verified_at). It is read again only when
 *   the account's own record changes (live-update domain `ghii`: the address confirmed or changed).
 * @structure useAccountEmail() · AccountEmailLine()
 * @usage
 *   import { AccountEmailLine } from '../home/account-email.js';
 *   plate=${html`<${AccountEmailLine} />…`}
 * @version-history
 *   2026-12-27 — Moved from views/home/ (folder boundaries).
 *   v1.0.0 — 2026-12-02 — Initial (wish: the email beside the GHII on the home and the profile).
 */
import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { me as readMe } from '/js/services/email.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { swallowed } from '/js/swallowed.js';
import { Note } from '/components/Note.js';
import { Action } from '/components/Action.js';

const html = htm.bind(h);

/** Where the address is added or confirmed. */
const EMAIL_SETTINGS = '/v1/profile?tab=email';

/** The account's own record from GET /v1/ghii/me, or null until it has answered. */
export function useAccountEmail() {
  const [record, setRecord] = useState(/** @type {any} */ (null));
  useEffect(() => {
    let live = true;
    const load = () => readMe()
      .then(d => { if (live) setRecord(d); })
      .catch(err => swallowed('account-email: me', err));
    load();
    const off = onLiveUpdate(['ghii'], load);
    return () => { live = false; off(); };
  }, []);
  return record;
}

/** "Email: alice@example.com", with "not confirmed" or "none yet" and the way to fix it. */
export function AccountEmailLine() {
  const record = useAccountEmail();
  if (!record) return null;
  const address = record.notification_email || '';
  const confirmed = !!record.email_verified_at;
  const label = t('home.accountEmail.label');
  if (!address) {
    return html`<${Note} kind="meta" mono>${label}: ${t('home.accountEmail.none')} · <${Action} tone="link" href=${EMAIL_SETTINGS}>${t('home.accountEmail.add')}<//><//>`;
  }
  return html`<${Note} kind="meta" mono title=${t('home.accountEmail.hint')}>${label}: ${address}${confirmed ? null
    : html` · ${t('home.accountEmail.notConfirmed')} · <${Action} tone="link" href=${EMAIL_SETTINGS}>${t('home.accountEmail.confirm')}<//>`}<//>`;
}
