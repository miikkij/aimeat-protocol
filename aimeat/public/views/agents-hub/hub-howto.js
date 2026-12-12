/**
 * @file public/views/agents-hub/hub-howto.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description "How it works": one choice in place of four switches (canvas J3, decision
 *   decision-agenttij-rjestelm-nelj-lajia-yksi-agenttisivu-yksi-ty-n-mall, 2026-12-12). The stored
 *   fields stay as they are; this maps the person's one choice onto them:
 *
 *   - Works by itself: the agent runs, and a task starts without asking (task-start `automatic`).
 *   - Asks first: every task waits for the person's OK in "Waits for you" (task-start `confirm`).
 *   - Stopped: the agent finishes what it has and starts nothing new (POST /v1/agents/:name/stop).
 *   - Talks with you: an AI the person connected; it is not changed here, because it works only
 *     while the person talks to it in its own program.
 *
 *   The answer of the agent list says what holds now (`task_start_effective`, `stopped`), so the
 *   choice shown is the node's word, never a guess.
 * @structure howItWorks(item, record) · HowItWorks({ item, record, onChanged })
 * @usage html`<${HowItWorks} item=${worker} record=${rec} onChanged=${reload} />`
 * @version-history
 *   v1.1.0 — 2026-12-12 — The choice asks "Does it start by itself" in the words of canvas L3.
 *   v1.0.0 — 2026-12-12 — Initial (wish-agentit-sivu-kanvaksen-mukaan-lista-keskustelu-paneeli-verkk).
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { apiPatch } from '/js/api.js';
import { Choice } from '/components/Choice.js';
import { Note } from '/components/Note.js';
import { setAgentStopped } from '/js/services/agent-draft.js';
import { w, isTalkAi } from '/views/agents-hub/hub-words.js';

/** The choice that holds now: talk, self, ask or stopped. */
export function howItWorks(item, record) {
  if (isTalkAi(item)) return 'talk';
  if (item.stopped || record?.stopped) return 'stopped';
  return record?.task_start_effective === 'confirm' ? 'ask' : 'self';
}

/** @param {{ item: any, record: any, onChanged: () => void }} props */
export function HowItWorks({ item, record, onChanged }) {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState(/** @type {{ ok: boolean, text: string }|null} */ (null));
  const now = howItWorks(item, record);

  if (now === 'talk') {
    return html`<${Note} kind="quiet">${w('how.talk', 'Talks with you: it works while you talk to it in its own program.')}<//>`;
  }

  const choose = async (next) => {
    if (busy || next === now) return;
    setBusy(true);
    setSaid(null);
    try {
      if (next === 'stopped') await setAgentStopped(item.name, true);
      else {
        if (now === 'stopped') await setAgentStopped(item.name, false);
        await apiPatch(`/v1/agents/${encodeURIComponent(item.name)}/task-start`, { task_start: next === 'ask' ? 'confirm' : 'automatic' });
      }
      setSaid({ ok: true, text: w('how.saved', 'Saved.') });
      onChanged?.();
    } catch (err) { setSaid({ ok: false, text: err?.message || String(err) }); }
    finally { setBusy(false); }
  };

  return html`
    <${Choice} boxed cols=${1} ariaLabel=${w('how.label', 'Does it start by itself')} value=${now} onChange=${choose} disabled=${busy}
      options=${[
        { value: 'self', label: w('how.self', 'Starts as soon as it gets a task'), hint: w('how.selfHint', 'A task or a routine starts right away. The result comes to Done and in progress.') },
        { value: 'ask', label: w('how.ask', 'Asks you first'), hint: w('how.askHint', 'Every task waits for your yes in Waits for you. You or your AI presses Start.') },
        { value: 'stopped', label: w('how.stopped', 'Stopped'), hint: w('how.stoppedHint', 'Finishes the work it has and starts nothing new. Routines are skipped. Its key and permissions stay.') },
      ]} />
    ${(record?.task_start_held_by ?? []).length
      ? html`<${Note} kind="quiet">${w('how.held', 'A task that uses one of these permissions still waits for you: {words}.').replace('{words}', record.task_start_held_by.join(', '))}<//>`
      : null}
    ${said ? html`<${Note} kind="message" error=${!said.ok}>${said.text}<//>` : null}`;
}

export default HowItWorks;
