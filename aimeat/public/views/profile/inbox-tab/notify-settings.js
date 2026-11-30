/**
 * @file public/views/profile/inbox-tab/notify-settings.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The message notifications, set where the messages are: a dialog on the Messages page
 *   with the decisions the Notifications page keeps for the messages group (whether a new message
 *   makes a notification at all, whether it is pushed to the person's devices, whether it comes
 *   through quiet hours) and push in this browser. It reads and writes the same settings record as
 *   that page (GET and PUT /v1/notifications/settings), so a choice made in either place shows in
 *   both; the rest of the notification settings stay one press away there.
 * @structure MessageNotifications({ open, onClose, showToast, openAll })
 * @usage html`<${MessageNotifications} open=${o} onClose=${() => setO(false)} showToast=${showToast}
 *          openAll=${() => window.dispatchEvent(new CustomEvent('aimeat-open-tab', { detail: { tabId: 'notifications' } }))} />`
 * @version-history
 *   v1.0.0 — 2026-11-30 — Initial.
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import * as notif from '/js/services/notifications.js';
import { swallowed } from '/js/swallowed.js';
import { Modal } from '/components/Modal.js';
import { Check } from '/components/Check.js';
import { Fields } from '/components/Field.js';
import { Note } from '/components/Note.js';
import { Action } from '/components/Action.js';
import { LoadFailed } from '/js/load-state.js';

const html = htm.bind(h);
const x = (key, vars) => t('inbox.notify.' + key, vars);
const c = (key, vars) => t('notifpage.' + key, vars);

/** A push failure in the reader's words, by the code subscribeThisBrowser throws. */
const pushFailure = (e) => c(e?.code === 'DENIED' ? 'permissionDenied' : e?.code === 'NO_SUPPORT' ? 'noBrowserSupport' : e?.code === 'NOT_CONFIGURED' ? 'notConfigured' : 'subscribeFailed');

/**
 * @param {{ open: boolean, onClose: () => void, showToast?: (msg: string, error?: boolean) => void, openAll: () => void }} props
 */
export function MessageNotifications({ open, onClose, showToast, openAll }) {
  // null while loading, false when the read failed: nothing is saved without the record (pitfalls §84).
  const [settings, setSettings] = useState(/** @type {any} */ (null));
  const [failed, setFailed] = useState(false);
  const [mine, setMine] = useState(false);
  // '' while unknown; else the reason push cannot be turned on here, or 'yes'.
  const [canPush, setCanPush] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setFailed(false); setSettings(null);
    try {
      const [s, sub] = await Promise.all([notif.getSettings(), notif.thisBrowserSubscription({ register: false })]);
      if (!s) throw new Error('no settings');
      setSettings(s);
      setMine(!!sub);
    } catch (err) { swallowed('inbox: notification settings', err); setFailed(true); }
    // The browser must have push and this node must send it (its public key), as on the Notifications page.
    if (!('serviceWorker' in navigator && 'PushManager' in window)) { setCanPush('noBrowserSupport'); return; }
    const key = await notif.vapidKey().catch(err => { swallowed('inbox: push key', err); return null; });
    setCanPush(key ? 'yes' : 'notConfigured');
  }, []);
  useEffect(() => { if (open) load(); }, [open, load]);

  const prefs = settings?.groups?.messages || {};
  const muted = prefs.muted === true;
  const pushed = prefs.push !== false;
  const quiet = settings?.quiet || null;
  const through = !!quiet && (quiet.breakthrough || []).includes('messages');

  /** Save the whole record with one change in it, as the Notifications page does. */
  const save = async (next) => {
    if (!settings) { showToast?.(c('settingsUnavailable'), true); return; }
    setBusy(true);
    try {
      const saved = await notif.putSettings(next);
      if (!saved) throw new Error('not saved');
      setSettings(saved);
      showToast?.(c('saved'));
    } catch (err) { swallowed('inbox: save notification settings', err); showToast?.(c('saveFailed'), true); }
    finally { setBusy(false); }
  };
  const setMessages = (patch) => save({ ...settings, groups: { ...(settings.groups || {}), messages: { ...prefs, ...patch } } });
  const setThrough = (on) => save({ ...settings, quiet: { ...quiet, breakthrough: on
    ? [...new Set([...(quiet.breakthrough || []), 'messages'])]
    : (quiet.breakthrough || []).filter(g => g !== 'messages') } });

  const pushHere = async () => {
    setBusy(true);
    try {
      if (mine) { await notif.unsubscribeThisBrowser(); setMine(false); showToast?.(c('pushTurnedOff')); }
      else { await notif.subscribeThisBrowser(); setMine(true); showToast?.(c('pushTurnedOn')); }
    } catch (err) { swallowed('inbox: push in this browser', err); showToast?.(pushFailure(err), true); }
    finally { setBusy(false); }
  };

  const body = failed ? html`<${LoadFailed} onRetry=${load} />`
    : !settings ? html`<${Note} kind="loading">${t('common.loading')}<//>`
    : html`
      <${Fields}>
        <${Check} checked=${!muted} disabled=${busy} hint=${x('notifyHint')} onChange=${(on) => setMessages({ muted: !on })}>${x('notify')}<//>
        <${Check} checked=${!muted && pushed} disabled=${busy || muted} hint=${x('pushHint')} help="notify.senderPush"
          onChange=${(on) => setMessages({ push: on })}>${x('push')}<//>
        ${quiet ? html`
          <${Check} checked=${through} disabled=${busy || muted || !pushed} help="notify.breakthrough"
            hint=${x('quietHint', { start: quiet.start, end: quiet.end })} onChange=${setThrough}>${x('quiet')}<//>` : null}
      <//>
      <${Note} kind="quiet">${mine ? x('hereOn') : canPush && canPush !== 'yes' ? c(canPush) : x('hereOff')}<//>
      ${mine || canPush === 'yes' ? html`<${Action} small disabled=${busy} onClick=${pushHere}>${mine ? x('hereTurnOff') : x('hereTurnOn')}<//>` : null}`;

  return html`
    <${Modal} open=${open} onClose=${onClose} title=${x('title')} size="sm"
      footerStart=${html`<${Action} small soft onClick=${() => { onClose(); openAll(); }}>${x('all')}<//>`}
      footer=${html`<button type="button" class="poster-slab poster-slab--control" onClick=${onClose}>${t('common.close')}</button>`}>
      <${Note}>${x('lead')}<//>
      ${body}
    <//>`;
}

export default MessageNotifications;
