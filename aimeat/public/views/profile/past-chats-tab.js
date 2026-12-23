/**
 * @file public/views/profile/past-chats-tab.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Profile tab: Past conversations. A person who has used ChatGPT, Claude or Copilot
 *   elsewhere has things they started there and never finished. Their AI finds them, finishes one with
 *   the person at once, and the rest wait on the person's open items (skill aimeat-past-conversations).
 *
 *   THREE WAYS IN, because the AIs differ. An AI that can search its own past conversations is given a
 *   prompt and reads them where they are. A file the person downloaded from their AI is read in the
 *   browser (past-chats/parse.js); only the conversations the person leaves ticked, a few lines of
 *   each, are sent to the node, and they expire by themselves. An AI that cannot connect gets a prompt
 *   whose answer is pasted back.
 *
 *   This file is the state and the calls; the render is past-chats/view.js.
 *
 *   LIVE: what was found and what is kept are read again on the `memory` and `open-items` domains of
 *   the `aimeat-live-update` event, so what the person's AI writes shows without a reload. No timer.
 * @structure PastChatsTab (default)
 * @usage registered in profile.js TABS as id 'past-chats'.
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { useState, useEffect, useCallback } from 'preact/hooks';
import { useSession } from '/js/use-session.js';
import { useConfirm } from '/components/Modal.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { swallowed } from '/js/swallowed.js';
import { bulkDeleteMemory } from '/js/services/memory.js';
import { x, api } from './past-chats/frame.js';
import { since, materialParts, parseFindings, MATERIAL_PREFIX } from './past-chats/material.js';
import { readExport, ReadError } from './past-chats/parse.js';
import { renderPastChatsView } from './past-chats/view.js';

const NO_FILE = { state: 'none', app: '', conversations: [], error: '' };

export default function PastChatsTab({ showToast }) {
  const session = useSession();
  const { confirm, ConfirmUI } = useConfirm();
  const [found, setFound] = useState(null);
  const [finished, setFinished] = useState([]);
  const [material, setMaterial] = useState(null);
  const [failed, setFailed] = useState(false);
  const [way, setWay] = useState('search');
  const [file, setFile] = useState(NO_FILE);
  const [days, setDays] = useState(90);
  // The conversations the person has taken the tick off, by their place in the file's list.
  const [skipped, setSkipped] = useState(() => new Set());
  const [answer, setAnswer] = useState('');
  const [listed, setListed] = useState(null);
  const [unticked, setUnticked] = useState(() => new Set());
  const [open, setOpen] = useState({ choose: false, finished: false });
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [f, d, m] = await Promise.all([api.found(), api.finished(), api.material()]);
      setFound(f); setFinished(d); setMaterial(m); setFailed(false);
    } catch (e) { swallowed('past-chats-tab: load', e); setFailed(true); }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => onLiveUpdate(['memory', 'open-items'], () => load()), [load]);

  /** Run one call; true when it went through. A failure is said, and the page shows what is there. */
  const took = async (call, said) => {
    setBusy(true);
    try {
      await call();
      if (said) showToast?.(said);
      return true;
    } catch (e) {
      swallowed('past-chats-tab: act', e);
      showToast?.(e?.message || x('failed'), true);
      return false;
    } finally { await load(); setBusy(false); }
  };

  const readFile = async ([chosen]) => {
    setFile({ ...NO_FILE, state: 'reading' });
    setSkipped(new Set());
    try { setFile({ ...NO_FILE, state: 'read', ...await readExport(chosen) }); }
    catch (e) {
      swallowed('past-chats-tab: file', e);
      setFile({ ...NO_FILE, state: 'failed', error: e instanceof ReadError ? e.code : 'not-readable' });
    }
  };
  const inRange = since(file.conversations, days);
  const chosen = inRange.filter((c) => !skipped.has(c));
  const plan = materialParts({ app: file.app, conversations: chosen, at: new Date().toISOString() });
  const keep = async () => {
    const kept = await took(async () => { await bulkDeleteMemory({ prefix: MATERIAL_PREFIX }); await api.keep(plan.parts); }, x('kept'));
    if (kept) setFile(NO_FILE);
  };

  const toggle = (set) => (item) => set((old) => {
    const next = new Set(old);
    if (!next.delete(item)) next.add(item);
    return next;
  });
  const readAnswer = () => { setUnticked(new Set()); setListed(parseFindings(answer) || []); };
  const addListed = async () => {
    const items = (listed || []).filter((i) => !unticked.has(i));
    const done = await took(async () => { for (const i of items) await api.add(i); }, x('added'));
    if (done) { setListed(null); setAnswer(''); }
  };
  const forget = () => confirm(x('forgetConfirm'), () => took(() => bulkDeleteMemory({ prefix: MATERIAL_PREFIX }), x('forgotten')), { danger: true, confirmLabel: x('forget') });

  return renderPastChatsView({
    session, found, finished, material, failed, way, file, days, inRange, chosen, plan, skipped, answer, listed, unticked,
    open, busy, ConfirmUI,
    reload: load, setWay, readFile, setDays, keep, toggleSkipped: toggle(setSkipped),
    setAnswer: (v) => { setAnswer(v); setListed(null); }, readAnswer, addListed, toggleListed: toggle(setUnticked),
    off: (item) => took(() => api.off(item.id), x('takenOff')), forget,
    toggleOpen: (key) => setOpen((o) => ({ ...o, [key]: !o[key] })),
    copied: () => showToast?.(x('copied')),
  });
}
