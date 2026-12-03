/**
 * @file notifications-tab.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Profile › Notifications: what happened, who may notify you, where notifications
 *   arrive. Loads the inbox, the senders with the owner's decisions, the devices and the settings;
 *   holds the handlers the cover calls (mark read, clear, an inline action, a sender's push or mute,
 *   revoking an app's grant, this browser's push, removing a device, the email digest, quiet hours);
 *   renders the poster face (notifications/cover.js).
 * @structure NotificationsTab (default) — state, loads, handlers, the ctx bag, render
 * @usage Registered in views/profile.js TABS as id 'notifications'.
 * @version-history
 *   v2.5.1 -- 2026-12-03 -- A refusal is read by refusalMessage (/js/refusal-words.js): the shared words for its code, else the server's sentence; the page read the envelope's English sentence for an AI first.
 *   v2.5.0 -- 2026-11-27 -- The fold state covers the senders and the devices, which the cover now draws
 *     as rows that say their state (usability pass of the Settings pages); `how` is gone, its fold was
 *     removed on 2026-11-08.
 *   v2.4.0 — 2026-10-25 — An answered button marks its notice answered (notif.markAnswered), so the row
 *     shows who decided what and when instead of its buttons (secaudit2026oct22).
 *   v2.3.0 — 2026-10-16 — A failed load of the inbox is drawn as one (itemsFailed: the could-not-load note
 *     with Retry), never as an empty inbox (QA audit F6-05, E7-04).
 *   v2.2.0 — 2026-09-25 — An inline action runs only when its button calls a door of this node's own
 *     API (isRunnableActionEndpoint); any other says why it was not used, and nothing is sent.
 *   v2.1.0 — 2026-09-13 — Nothing is saved while the owner's settings are not loaded. The page saves
 *     the whole record, and a save built from defaults after a failed load erased the owner's muted
 *     senders and quiet hours (docs/pitfalls.md §84).
 *   v2.0.0 — 2026-08-30 — The poster face (design canvas "AIMEAT Ilmoitusten sivu", direction A).
 *     The page shows the notifications themselves with their senders, says who may notify the
 *     owner and lets them decide per sender, lists every device, and replaces three email choices
 *     nothing read with a digest of what stayed unread.
 *   v1.1.0 — 2026-07-02 — Distinguish a browser-level permission denial from generic subscribe failures.
 *   v1.0.0 — 2026-03-17 — Push toggle and email preferences.
 */
import { useState, useEffect, useCallback, useRef } from 'preact/hooks';
import { t } from '/js/i18n.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { useConfirm } from '/components/Modal.js';
import { openNotificationLink } from '/components/NotificationBell.js';
import { apiGet, api } from '/js/api.js';
import { getNodeId } from '/js/services/auth.js';
import * as notif from '/js/services/notifications.js';
import { swallowed } from '/js/swallowed.js';
import { useLoadState } from '/js/load-state.js';
import { c } from './notifications/frame.js';
import { renderCover } from './notifications/cover.js';
import { refusalMessage } from '/js/refusal-words.js';

const openTabEvent = (tabId) => window.dispatchEvent(new CustomEvent('aimeat-open-tab', { detail: { tabId } }));
const senderKeyOf = (r) => (r.kind === 'aimeat' ? null : r.key);

export default function NotificationsTab({ session, showToast }) {
  const { confirm, ConfirmUI } = useConfirm();
  const [items, setItems] = useState([]);
  // A failed first load is drawn as one, never as an empty inbox (items stays [] until a load works).
  const inboxLoad = useLoadState();
  const { ok: inboxLoadOk, fail: inboxLoadFail } = inboxLoad;
  const [loading, setLoading] = useState(true);
  const [groups, setGroups] = useState([]);
  const [senders, setSenders] = useState([]);
  const [settings, setSettings] = useState(null);
  const [devices, setDevices] = useState([]);
  const [pushSupport, setPushSupport] = useState(null);
  const [vapid, setVapid] = useState(null);
  const [emailVerified, setEmailVerified] = useState(null);
  const [busy, setBusy] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [results, setResults] = useState({});
  const [filter, setFilter] = useState('all');
  const [showAll, setShowAll] = useState(false);
  const [groupsOpen, setGroupsOpen] = useState(false);
  const [folds, setFolds] = useState({ senders: false, devices: false, quiet: false });
  const [quietForm, setQuietForm] = useState({ enabled: false, start: '22:00', end: '07:00', tz: (Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'), breakthrough: ['organisms', 'messages'], throttleMinutes: 10 });

  const fail = (e, fallback) => showToast?.(refusalMessage(e, fallback || t('profile.error')), true);

  const load = useCallback(async ({ showSpinner = true } = {}) => {
    if (showSpinner) setLoading(true);
    try {
      const [inbox, who, dev, mine] = await Promise.all([
        notif.list({ limit: 200 }),
        notif.senders().catch(err => { swallowed('notifications-tab: senders', err); return { groups: [], senders: [], settings: null }; }),
        notif.devices().catch(err => { swallowed('notifications-tab: devices', err); return { subscriptions: [] }; }),
        notif.thisBrowserSubscription(),
      ]);
      setItems(inbox.notifications || []);
      setGroups(who.groups || []);
      setSenders(who.senders || []);
      if (who.settings) {
        setSettings(who.settings);
        const q = who.settings.quiet;
        setQuietForm(f => ({ ...f, enabled: !!q, ...(q ? { start: q.start, end: q.end, tz: q.tz, breakthrough: q.breakthrough } : {}), throttleMinutes: who.settings.throttleMinutes }));
      }
      const mineEndpoint = mine?.endpoint || null;
      setDevices((dev.subscriptions || []).map(d => ({ ...d, thisBrowser: d.endpoint === mineEndpoint })));
      inboxLoadOk();
    } catch (err) { swallowed('notifications-tab', err); inboxLoadFail(err); }
    finally { setLoading(false); }
  }, [inboxLoadOk, inboxLoadFail]);

  useEffect(() => {
    load();
    setPushSupport('serviceWorker' in navigator && 'PushManager' in window);
    notif.vapidKey().then(k => setVapid(!!k)).catch(err => { swallowed('notifications-tab: vapid', err); setVapid(false); });
    (async () => {
      try {
        const ghii = session?.ghii || `${session?.owner}@${getNodeId()}`;
        const r = await apiGet(`/v1/ghii/${encodeURIComponent(ghii)}`);
        setEmailVerified((r?.data?.verification_level ?? 0) >= 1);
      } catch (err) { swallowed('notifications-tab: email', err); setEmailVerified(false); }
    })();
  }, [load, session]);
  const liveRef = useRef(null);
  liveRef.current = () => load({ showSpinner: false });
  useEffect(() => onLiveUpdate(['notifications', 'push', 'agent-messages', 'workspace-access'], () => liveRef.current()), []);

  const setFold = (k, open) => setFolds(f => ({ ...f, [k]: open }));
  const openTab = (tabId) => openTabEvent(tabId);

  /* ── the inbox ── */
  const open = async (n) => {
    if (!n.read) { setItems(its => its.map(x => (x.id === n.id ? { ...x, read: true } : x))); notif.markRead([n.id]).catch(err => swallowed('notifications-tab: read', err)); }
    openNotificationLink(n.link, (path) => { window.location.assign(path); });
  };
  async function markAllRead() {
    setBusy(true);
    try { const r = await notif.markRead(); if (r?.ok === false) throw r; setItems(its => its.map(x => ({ ...x, read: true }))); }
    catch (e) { fail(e); } finally { setBusy(false); }
  }
  function clearAll() {
    confirm(c('clearConfirm'), async () => {
      setBusy(true);
      try { const r = await notif.clear(); if (r?.ok === false) throw r; setItems([]); showToast?.(c('cleared')); }
      catch (e) { fail(e); } finally { setBusy(false); }
    }, { danger: true });
  }
  async function runAction(n, a) {
    // The button runs with the owner's session, so only one that calls a door of this node's own API
    // runs at all: the same rule the bell and a push click ask (notif.isRunnableActionEndpoint).
    if (!notif.isRunnableActionEndpoint(a.endpoint)) {
      setResults(s => ({ ...s, [n.id]: { ok: false, msg: c('action.refused') } }));
      return;
    }
    if (a.confirm && !window.confirm(c('action.confirm'))) return;
    setBusyId(n.id);
    try {
      const r = await api(a.endpoint, { method: a.method || 'POST', body: a.body ? JSON.stringify(a.body) : undefined });
      const ok = !!(r && r.ok);
      // A decided question shows its answer and no button again (notif.markAnswered), also when the
      // call says it was decided before; the live event then reloads every open list.
      if (ok || notif.alreadyDecided(r)) {
        await notif.markAnswered(n, a, !ok);
        setResults(s => ({ ...s, [n.id]: undefined }));
      } else {
        setResults(s => ({ ...s, [n.id]: { ok, msg: r?.error?.message || c('action.failed') } }));
      }
      await load({ showSpinner: false });
    } catch (e) { setResults(s => ({ ...s, [n.id]: { ok: false, msg: e?.message || c('action.failed') } })); }
    finally { setBusyId(null); }
  }

  /* ── settings ── */
  async function saveSettings(next) {
    // The page saves the WHOLE record. Without the owner's record loaded, `next` was built from
    // defaults, and saving it would erase every muted sender and the quiet hours they had set.
    if (!settings) { showToast?.(c('settingsUnavailable'), true); return; }
    setBusy(true);
    try {
      const saved = await notif.putSettings(next);
      if (!saved) throw new Error(c('saveFailed'));
      setSettings(saved);
      showToast?.(c('saved'));
      await load({ showSpinner: false });
    } catch (e) { fail(e, c('saveFailed')); }
    finally { setBusy(false); }
  }
  const setPref = (r, patch) => {
    if (!settings) { showToast?.(c('settingsUnavailable'), true); return null; }
    const s = settings;
    if (r.kind === 'aimeat' && r.group) return saveSettings({ ...s, groups: { ...(s.groups || {}), [r.group]: { ...((s.groups || {})[r.group] || {}), ...patch } } });
    const key = senderKeyOf(r);
    if (!key) return null;
    return saveSettings({ ...s, senders: { ...(s.senders || {}), [key]: { ...((s.senders || {})[key] || {}), ...patch } } });
  };
  function revokeApp(r) {
    confirm(c('revokeConfirm', { name: r.name }), async () => {
      setBusy(true);
      try { const res = await notif.revokeAppGrant(r.grant_id); if (res?.ok === false) throw res; showToast?.(c('revoked', { name: r.name })); await load({ showSpinner: false }); }
      catch (e) { fail(e); } finally { setBusy(false); }
    }, { danger: true });
  }

  /* ── devices ── */
  async function subscribe() {
    setBusy(true);
    try { await notif.subscribeThisBrowser(); showToast?.(c('pushTurnedOn')); await load({ showSpinner: false }); }
    catch (e) { fail(e, c(e?.code === 'DENIED' ? 'permissionDenied' : e?.code === 'NO_SUPPORT' ? 'noBrowserSupport' : e?.code === 'NOT_CONFIGURED' ? 'notConfigured' : 'subscribeFailed')); }
    finally { setBusy(false); }
  }
  async function unsubscribe() {
    setBusy(true);
    try { await notif.unsubscribeThisBrowser(); showToast?.(c('pushTurnedOff')); await load({ showSpinner: false }); }
    catch (e) { fail(e); } finally { setBusy(false); }
  }
  function removeDevice(d) {
    confirm(c('removeDeviceConfirm', { name: c('family.' + d.family) }), async () => {
      setBusy(true);
      try { const r = await notif.removeDevice(d.endpoint); if (r?.ok === false) throw r; await load({ showSpinner: false }); }
      catch (e) { fail(e); } finally { setBusy(false); }
    }, { danger: true });
  }
  async function testPush() {
    setBusy(true);
    try { const r = await notif.testPush(); if (r?.ok === false) throw r; showToast?.(c('testSent')); }
    catch (e) { fail(e, c('testFailed')); } finally { setBusy(false); }
  }

  const ctx = {
    items, itemsFailed: inboxLoad.failed, reload: () => load(), loading, groups, senders, settings, devices, pushSupport, vapid, emailVerified, busy, busyId, results, filter, showAll, groupsOpen, folds, quietForm, ConfirmUI,
    setFilter, setShowAll, setGroupsOpen, setFold, setQuietForm, openTab,
    open, markAllRead, clearAll, runAction, saveSettings, setPref, revokeApp, subscribe, unsubscribe, removeDevice, testPush,
  };
  return renderCover(ctx);
}
