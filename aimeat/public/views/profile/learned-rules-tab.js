/**
 * @file public/views/profile/learned-rules-tab.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Profile tab: Rules for your AI. A correction the person gave one AI becomes a rule every
 *   AI they use follows (services/learned-rules/, skill aimeat-learned-rules). The AI proposes the rule
 *   in the chat; here the person says yes, changes the words or says no, sees the rules in force and
 *   how they have been tried, and removes the ones that no longer hold. Every act the AI has through
 *   aimeat_learned_rule is a button here as well. This file is the state and the calls; the render is
 *   learned-rules/view.js, the forms learned-rules/forms.js, the words and the routes frame.js.
 *
 *   ADDRESS: `?open=<id>` opens that rule and brings it into sight (a notification, the home's row;
 *   js/open-item.js).
 *
 *   LIVE: the list is read again on the `learned-rules` domain of the `aimeat-live-update` event, and
 *   on `matters`, because a returned piece of work is listed here. No timer.
 * @structure LearnedRulesTab (default)
 * @usage registered in profile.js TABS as id 'learned-rules'.
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { useState, useEffect, useCallback, useRef } from 'preact/hooks';
import { useConfirm } from '/components/Modal.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { swallowed } from '/js/swallowed.js';
import { useOpenItem, scrollToElementSoon } from '/js/open-item.js';
import { x, api, said } from './learned-rules/frame.js';
import { renderLearnedRulesView } from './learned-rules/view.js';

export default function LearnedRulesTab({ showToast }) {
  const { confirm, ConfirmUI } = useConfirm();
  const [list, setList] = useState(null);
  const [failed, setFailed] = useState(false);
  const [opened, setOpened] = useState(() => new Set());
  const [declinedOpen, setDeclinedOpen] = useState(false);
  // The form on the screen: { what: 'new', matter?, about? }, or { id, what: 'words' | 'decline' | 'look' | 'change' }.
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { setList(await api.list()); setFailed(false); }
    catch (e) { swallowed('learned-rules-tab: list', e); setFailed(true); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const reload = useRef(load);
  reload.current = load;
  useEffect(() => onLiveUpdate(['learned-rules', 'matters'], () => reload.current()), []);

  // The rule the address names (?open=<id>) is opened and comes into sight once the list is read.
  useOpenItem('learned-rules', (id) => {
    const rule = list.rules.find((r) => r.id === id);
    if (!rule) return;
    const declined = rule.state === 'declined';
    if (declined) setDeclinedOpen(true); else setOpened((was) => new Set(was).add(id));
    scrollToElementSoon(declined ? '#lr-declined' : `#lr-${id}`);
  }, !!list);

  /** Run one call and read the list again; true when the node took it. */
  const run = async (call, done) => {
    setBusy(true);
    try {
      await call();
      showToast?.(done);
      return true;
    } catch (e) {
      swallowed('learned-rules-tab: act', e);
      showToast?.(e?.message || x('failed'), true);
      return false;
    } finally {
      // Read again after a refusal too: an AI may have changed the rule meanwhile.
      await load();
      setBusy(false);
    }
  };
  const act = (id, action, body, done) => run(() => api.act(id, action, body), done);
  const actAndClose = async (id, action, body, done) => { if (await act(id, action, body, done)) setForm(null); };
  /** A rule the person writes is in force at once: they are the one who approves. */
  const write = async (body) => {
    if (await run(() => api.propose({ ...body, approve: true, ...(form?.matter ? { matter: form.matter } : {}) }), x('written'))) setForm(null);
  };
  const remove = (r) => confirm(x('removeConfirm', { rule: said(r) }), () => act(r.id, 'remove', {}, x('removed')), { danger: true, confirmLabel: x('remove') });

  const toggle = (id) => setOpened((was) => {
    const next = new Set(was);
    if (!next.delete(id)) next.add(id);
    return next;
  });

  const rules = list?.rules || [];
  return renderLearnedRulesView({
    list, failed, busy, form, opened, declinedOpen, ConfirmUI,
    proposed: rules.filter((r) => r.state === 'proposed'),
    look: rules.filter((r) => r.look_again),
    inForce: rules.filter((r) => r.state === 'approved'),
    declined: rules.filter((r) => r.state === 'declined'),
    reload: load, act, actAndClose, write, remove, setForm, toggle,
    toggleDeclined: () => setDeclinedOpen((o) => !o), copied: () => showToast?.(x('copied')),
  });
}
