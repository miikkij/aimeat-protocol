/**
 * @file public/views/profile/matters-tab.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Profile tab: Shared matters. One thing the person settles with another person of this
 *   server, each through their own AI (services/matters/, skill aimeat-shared-matter). The chat is
 *   where a matter is worked on; this page shows what has been said, what waits for the person and what
 *   was agreed, and every act the AI has through aimeat_matter is a button here as well. This file is
 *   the state and the calls; the render is matters/view.js, the forms matters/forms.js, work handed over
 *   matters/work.js, the words and the routes matters/frame.js.
 *
 *   ADDRESS: `?matter=<id>` opens that matter (a notification, the home's row, a link an AI hands the
 *   person); `?start=<name>` opens the form of a new one with that name (the Past conversations page).
 *   Either word is taken off the address once read, so a reload does not reopen it.
 *
 *   LIVE: the list and the open matter are read again on the `matters` domain of the
 *   `aimeat-live-update` event, so the other side's words show without a reload. No timer.
 * @structure takeAddressWord · MattersTab (default)
 * @usage registered in profile.js TABS as id 'matters'.
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { useState, useEffect, useCallback, useRef } from 'preact/hooks';
import { useConfirm } from '/components/Modal.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { swallowed } from '/js/swallowed.js';
import { x, api } from './matters/frame.js';
import { renderMattersView } from './matters/view.js';

/**
 * What this tab was opened on, taken off the address after reading: a matter (`?matter=<id>`), or a
 * new one with its name given by another page (`?start=<name>`, the Past conversations page).
 */
function takeAddressWord() {
  const url = new URL(window.location.href);
  const id = url.searchParams.get('matter');
  const start = url.searchParams.get('start');
  if (id !== null || start !== null) {
    url.searchParams.delete('matter');
    url.searchParams.delete('start');
    history.replaceState(null, '', url);
  }
  return { id: id && /^mt_[a-z2-7]{20}$/.test(id) ? id : null, start: (start || '').trim().slice(0, 200) };
}

export default function MattersTab({ showToast }) {
  const { confirm, ConfirmUI } = useConfirm();
  const [asked] = useState(takeAddressWord);
  const [list, setList] = useState(null);
  const [failed, setFailed] = useState(false);
  const [picked, setPicked] = useState(asked.id);
  const [matter, setMatter] = useState(null);
  const [earlier, setEarlier] = useState([]);
  const [closedOpen, setClosedOpen] = useState(false);
  // The form in place of the list: true for a new matter, 'hand' for work handed over, false for none.
  const [starting, setStarting] = useState(!!asked.start);
  // Which form of the open matter is on the screen: 'propose' (also a corrected work), 'return' or ''.
  const [form, setForm] = useState('');
  const [noteOpen, setNoteOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const rows = list?.matters || [];
  const active = rows.filter((m) => m.state !== 'done' && m.state !== 'ended');
  const closed = rows.filter((m) => m.state === 'done' || m.state === 'ended');
  // The chosen one, else the first that waits, else the newest (the node sorts them so).
  const currentId = picked || active[0]?.id || closed[0]?.id || null;

  const loadList = useCallback(async () => {
    try { setList(await api.list()); setFailed(false); }
    catch (e) { swallowed('matters-tab: list', e); setFailed(true); }
  }, []);
  useEffect(() => { loadList(); }, [loadList]);

  // The answer that arrives last is not always the one asked last: only the matter still open is kept.
  const openRef = useRef(null);
  openRef.current = currentId;
  // The entries read before the newest ones stay only while they end where the newest begin: a new
  // entry can move that place, and a gap between the two would hide what was said there.
  const show = useCallback((m) => {
    setMatter(m);
    setEarlier((pages) => (pages.length && pages[pages.length - 1].end !== (m.earlier_points || 0) ? [] : pages));
  }, []);
  const loadMatter = useCallback(async (id) => {
    if (!id) { setMatter(null); return; }
    try {
      const m = await api.read(id);
      if (openRef.current === id) show(m);
    } catch (e) {
      swallowed('matters-tab: read', e);
      // The matter is gone, or the person said no to it: the list says what there is.
      if (openRef.current === id) { setMatter(null); setPicked(null); }
    }
  }, [show]);
  useEffect(() => { setEarlier([]); setForm(''); setNoteOpen(false); loadMatter(currentId); }, [currentId, loadMatter]);

  const reload = useRef(() => {});
  reload.current = () => { loadList(); loadMatter(openRef.current); };
  useEffect(() => onLiveUpdate(['matters'], () => reload.current()), []);

  /** Run one call and show what it answered; true when the node took it. */
  const run = async (call, said) => {
    setBusy(true);
    try {
      const m = await call();
      if (said) showToast?.(said);
      if (m?.points && m.id === openRef.current) show(m);
      await loadList();
      return m || true;
    } catch (e) {
      swallowed('matters-tab: act', e);
      showToast?.(e?.message || x('failed'), true);
      // The other side may have changed it meanwhile: the page shows what is there now.
      await loadMatter(openRef.current);
      return false;
    } finally { setBusy(false); }
  };
  const act = (action, body, said) => run(() => api.act(currentId, action, body), said);
  const actAndClose = async (action, body, said) => { if (await act(action, body, said)) setForm(''); };

  const start = async (body) => {
    const m = await run(() => api.start(body), x(body.work ? 'handSent' : 'started'));
    if (m) { setStarting(false); setPicked(m.id); }
  };
  /** End the matter: as the invited person, for both, or a draft only this person has seen. */
  const LEAVE = {
    invited: ['declineConfirm', 'declined', 'decline'],
    both: ['leaveConfirm', 'left', 'leave'],
    draft: ['draftDeleteConfirm', 'draftDeleted', 'draftDelete'],
  };
  const leave = (as) => {
    const [ask, said, label] = LEAVE[as];
    confirm(x(ask), async () => {
      if (await act('leave', {}, x(said))) { setPicked(null); setMatter(null); }
    }, { danger: true, confirmLabel: x(label) });
  };

  const showEarlier = async () => {
    const before = earlier.length ? earlier[0].before : matter?.earlier_points;
    if (!before) return;
    try {
      const page = await api.read(currentId, before);
      if (openRef.current === page.id) setEarlier((e) => [{ before: page.earlier_points || 0, end: before, points: page.points }, ...e]);
    } catch (e) { swallowed('matters-tab: earlier', e); showToast?.(e?.message || x('failed'), true); }
  };

  // On a narrow screen the matter stands under the list: bring it into sight once it has been read,
  // because before that the page is too short to scroll to it.
  const [toShow, setToShow] = useState(null);
  const shownId = matter?.id === currentId ? currentId : null;
  useEffect(() => {
    if (!toShow || toShow !== shownId) return;
    setToShow(null);
    if (window.matchMedia?.('(max-width: 1100px)').matches) document.getElementById('mt-detail')?.scrollIntoView({ block: 'start' });
  }, [toShow, shownId]);
  const select = (id) => { setStarting(false); setPicked(id); setToShow(id); };

  return renderMattersView({
    list, failed, active, closed, currentId, matter: matter?.id === currentId ? matter : null, earlier, busy, form, noteOpen,
    starting, startNamed: asked.start, closedOpen, ConfirmUI,
    reload: () => reload.current(), select, start, leave, act, actAndClose, showEarlier,
    setStarting, setForm, toggleClosed: () => setClosedOpen((o) => !o), toggleNote: () => setNoteOpen((o) => !o),
    copied: () => showToast?.(x('copied')),
  });
}
