/**
 * @file public/views/home/step-agent.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Step 2 of the home path: connect your first agent (aimeat_remake/
 *   02-kayttajapolut.md, branch A). This is where the person turns the AI they already talk to
 *   into something that can reach their home directly, instead of copying text back and forth.
 *
 *   Three things the old path did not do, and this does:
 *     - it says what an "agent" means HERE, in one sentence, before asking for anything;
 *     - the approval is shown right here, using the SAME shared component the profile Agents tab
 *       renders (components/AgentConsent.js) — the first agent arrives while the person is still
 *       in onboarding, and sending them to a settings tab to finish is where the old path lost
 *       them;
 *     - there is a WAITING STATE. Between pasting the prompt and the agent knocking, the ball is
 *       in the person's chat window, and a blank screen does not say so.
 * @structure StepAgent({ state, onChanged }) — the open step 2.
 * @usage import { StepAgent } from './step-agent.js';
 * @version-history
 *   2026-12-21: The name is corrected while it is typed (js/agent-name.js): a space becomes a hyphen
 *     instead of disappearing, a capital lowercase, and a character a name cannot hold is reported
 *     under the field. Save is open only for a name the server accepts, 3 characters or more
 *     (wish-agentin-nimikentt-korjaa-nimen-kirjoittaessa).
 *   2026-11-28: The prompt copies under PromptCard's default words, common.copyForAi ("Copy the prompt
 *     for your AI"); it read home.agent.copy.
 *   2026-11-19: The waiting state reads the pending requests on the live domains `agents` and
 *     `agent-onboarding` only, and no longer every 4 s (feature audit 2026-11-19, 4.6).
 *   2026-10-25: An approval of a new device taking over an existing agent sends end_other_sessions when
 *     the owner chose it on the card (secaudit2026oct22).
 *   2026-09-27: The step writes no class: its buttons are Loud, `quiet` while it is not their turn,
 *     and the prompt's copy is PromptCard `loud`/`quiet`; the markup is the same (page group G9, a
 *     move).
 *   2026-09-24: The name form's wrapper no longer wears the masthead's name class (Jouni's decision
 *     "The agent step's name form").
 *   2026-09-24: A button that is not the next thing to do (no name yet, the prompt copied, started)
 *     is the underlined action link (Jouni's decision "Step button").
 *   2026-09-23: AgentCard deleted (Jouni's decision): no page had drawn it since eaf81e18c
 *     (2026-08-18), when the one-line fleet summary took its place.
 *   2026-09-23: StepAgent is composed from library components (StepCard, StepLede, PasteLabel, Hint,
 *     TextInput, ActionRow, NamedValue, ModeTabs, StepList, WaitingNote), which emit the markup this
 *     file wrote. AgentCard stays as it was: no page mounts it (UI consolidation phase 1, a move).
 *   2026-09-23: Composed from the shared parts in css/parts.css and css/parts-steps.css (class names by role, values moved from views/home.css unchanged; UI consolidation slice 1).
 *   v1.3.0 — 2026-08-24 — The name the person gives is RECORDED (memory key `home.agent-name`,
 *     private), not just embedded in the connect prompt. Until now it lived only in this
 *     component's state, so the OAuth consent page — a different door into the same account —
 *     could not see it, asked for a name again, and a second agent could be born from one
 *     person's one intention. The consent page now prefills and preselects from this record,
 *     so the name is given once and both doors lead to the same agent.
 *   (2026-08-23) Em-dashes swept from the copied and state fallbacks (banned in every surface).
 *   v1.2.0 — 2026-08-16 — The card invites instead of alarming: "It has hit a snag. Shall we take
 *     a look?" and the fleet line stops reading out the damage count — the number of problems
 *     lives one click away, on the page that can act on it. A count of worries is not what
 *     anyone comes home to.
 *   v1.1.0 — 2026-08-09 — The card says what the agent is actually doing, and the dot takes its
 *     colour from that. It printed "Connected and ready." unconditionally next to a dot that
 *     was green in CSS — about an agent the Agents tab could be calling a problem. It also says
 *     how many other agents there are, so one card cannot imply the fleet is one.
 *   v1.0.0 — 2026-08-07 — Initial (remake phase 4).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import { onLiveUpdate } from '/lib/live-updates.js';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { api, apiGet, apiPost } from '/js/api.js';
import { PromptCard } from '/components/PromptCard.js';
import { AgentConsent } from '/components/AgentConsent.js';
import { StepCard, StepLede } from '/components/StepCard.js';
import { PasteLabel } from '/components/PasteBox.js';
import { Hint } from '/components/Hint.js';
import { TextInput } from '/components/TextInput.js';
import { ErrorNote } from '/components/ErrorNote.js';
import { correctAgentNameField, finishedAgentName, isAgentName } from '/js/agent-name.js';
import { ActionRow } from '/components/ActionRow.js';
import { Loud } from '/components/Action.js';
import { NamedValue } from '/components/NamedValue.js';
import { ModeTabs, ModeTab } from '/components/ModeTabs.js';
import { StepList } from '/components/StepList.js';
import { WaitingNote } from '/components/WaitingNote.js';
import { swallowed } from '/js/swallowed.js';
import { useSession } from '/js/use-session.js';

const tr = (key, fallback) => { const v = t(key); return v && v !== key ? v : fallback; };

/**
 * The prompt the person pastes into their AI chat. Node-served (/v1/prompts/agent-connect) so it
 * can be corrected without a browser release — same reason as the welcome-mat prompt.
 */
function useConnectPrompt(agentName) {
  const [prompt, setPrompt] = useState('');
  const [steps, setSteps] = useState([]);
  useEffect(() => {
    let alive = true;
    const q = agentName ? `?agent_name=${encodeURIComponent(agentName)}` : '';
    apiGet(`/v1/prompts/agent-connect${q}`)
      .then((r) => { if (alive) { setPrompt(r?.data?.prompt || ''); setSteps(r?.data?.steps || []); } })
      .catch((e) => swallowed('home/step-agent: prompt', e));
    return () => { alive = false; };
  }, [agentName]);
  return { prompt, steps };
}

export function StepAgent({ onChanged, showToast }) {
  const session = useSession();
  const [agentName, setAgentName] = useState('');
  const [nameDropped, setNameDropped] = useState(false);
  const [named, setNamed] = useState(false);
  const [mode, setMode] = useState('prompt');       // 'prompt' | 'steps'
  const [pending, setPending] = useState([]);
  const [busyCode, setBusyCode] = useState(null);
  const [waiting, setWaiting] = useState(false);
  const { prompt, steps } = useConnectPrompt(named ? agentName : '');

  const loadPending = useCallback(async () => {
    try {
      const r = await apiGet('/v1/agents/device-authorize/pending');
      setPending(r?.data?.requests ?? []);
    } catch (e) { swallowed('home/step-agent: pending', e); }
  }, []);

  // Read once when the person starts waiting for a knock. The knock itself arrives as an event: an
  // agent's device authorization request is the live domain `agents` (routes/agents/device-auth.ts),
  // and an approval or a denial elsewhere `agents` or `agent-onboarding`; the home shell relays them
  // as the window event, so the card appears while the person is still in their chat window.
  useEffect(() => {
    if (waiting) loadPending();
  }, [waiting, loadPending]);

  useEffect(() => onLiveUpdate(['agents', 'agent-onboarding'], () => loadPending()), [loadPending]);

  const approve = useCallback(async (userCode, scopes, opts) => {
    setBusyCode(userCode);
    try {
      // owner_token in the BODY, not just the Authorization header: /v1/agents/verify is reachable
      // from the standalone consent page too, so it verifies the approver's JWT itself rather than
      // trusting the session middleware.
      const resp = await apiPost('/v1/agents/verify', {
        user_code: userCode, action: 'approve', scopes, owner_token: session?.jwt,
        ...(opts?.endOtherSessions ? { end_other_sessions: true } : {}),
      });
      if (resp?.ok === false) throw new Error(resp?.error?.message || 'approve failed');
      setPending(prev => prev.filter(r => r.user_code !== userCode));
      // Tell the node its owner just let their FIRST agent in — the funnel's first_agent_connected.
      await api('/v1/home/first-agent', { method: 'POST', body: JSON.stringify({ user_code: userCode }) })
        .catch(e => swallowed('home/step-agent: first-agent marker', e));
      onChanged();
    } catch (e) {
      showToast?.(e.message || String(e), true);
    } finally {
      setBusyCode(null);
    }
  }, [onChanged, showToast, session]);

  const deny = useCallback(async (userCode) => {
    setBusyCode(userCode);
    try {
      await apiPost('/v1/agents/verify', { user_code: userCode, action: 'deny', owner_token: session?.jwt });
      setPending(prev => prev.filter(r => r.user_code !== userCode));
    } catch (e) {
      showToast?.(e.message || String(e), true);
    } finally { setBusyCode(null); }
  }, [showToast, session]);

  const cleanName = finishedAgentName(agentName);
  const nameOk = isAgentName(cleanName);
  const nameNote = nameDropped ? t('agentName.dropped')
    : cleanName.length > 0 && cleanName.length < 3 ? t('agentName.short') : '';

  return html`
    <${StepCard} num="2" title=${tr('home.agent.title', 'Connect your first agent')}>

      <${StepLede}>
        ${tr('home.agent.lede', 'An agent here is simply the AI you already talk to, given access to your home. Once it is connected it can read and write things for you directly, instead of you copying text back and forth. You decide what it may do, and you can take it back at any time.')}
      <//>

      ${!named ? html`
        ${/* The wrapper wore the masthead's name class until 2026-09-24, which set the label, the
              hint, the field and the button in the headline letters; Jouni's decision "The agent
              step's name form" removed it, so they read in the body letters. */''}
        <div>
          <${PasteLabel} htmlFor="koti-agent-name">
            ${tr('home.agent.nameLabel', 'Agent name')}
          <//>
          <${Hint}>${tr('home.agent.nameHint', 'Whatever you will recognise it by. Lower-case letters, numbers and dashes.')}<//>
          <${TextInput}
            id="koti-agent-name"
            maxLength="40"
            placeholder=${tr('home.agent.namePlaceholder', 'claude')}
            value=${agentName}
            onInput=${(e) => { const { value, dropped } = correctAgentNameField(e.target); setNameDropped(dropped); setAgentName(value); }} />
          ${nameNote ? html`<${ErrorNote} text=${nameNote} />` : ''}
          <${ActionRow}>
            <${Loud} quiet=${!nameOk}
              disabled=${!nameOk}
              onClick=${() => {
                setAgentName(cleanName); setNamed(true);
                // Record the name where OTHER doors can see it: the OAuth consent page (a
                // connector arriving before this prompt is ever pasted) prefills from this key,
                // so one intention cannot become two agents. Overwritten on rename; the agent
                // itself is still only ever created through an approval.
                api('/v1/memory', { method: 'POST', body: JSON.stringify({
                  key: 'home.agent-name',
                  value: { name: cleanName, recordedAt: new Date().toISOString(), source: 'home-step-agent' },
                  visibility: 'private',
                }) }).catch((e) => swallowed('home/step-agent: name record', e));
              }}>
              ${tr('home.agent.nameSubmit', 'Save name')}
            <//>
          <//>
        </div>
      ` : html`
        <${NamedValue} label=${tr('home.agent.named', 'Your agent is called')} value=${agentName}
          renameLabel=${tr('home.agent.rename', 'Change it')}
          onRename=${() => { setNamed(false); setWaiting(false); }} />

        <${ModeTabs}>
          <${ModeTab} on=${mode === 'prompt'} onClick=${() => setMode('prompt')}>
            ${tr('home.agent.modePrompt', 'Give it a prompt')}
          <//>
          <${ModeTab} on=${mode === 'steps'} onClick=${() => setMode('steps')}>
            ${tr('home.agent.modeSteps', 'Do it step by step')}
          <//>
        <//>

        ${mode === 'prompt' ? html`
          <${PromptCard}
            label=${tr('home.agent.promptLabel', 'The prompt')}
            prompt=${prompt}
            loud=${!waiting} quiet=${waiting}
            copiedLabel=${tr('home.agent.copied', 'Copied. Paste it in your AI chat')}
            onCopied=${() => setWaiting(true)} />
        ` : html`
          <${StepList} steps=${steps} />
          <${ActionRow}>
            <${Loud} quiet=${waiting} onClick=${() => setWaiting(true)}>
              ${tr('home.agent.doneManual', 'I have started it')}
            <//>
          <//>`}

        ${waiting && pending.length === 0 && html`
          <${WaitingNote} title=${tr('home.agent.waitTitle', 'Waiting for your agent to connect.')}>
            ${tr('home.agent.waitBody', 'The next step is in your AI chat: it has to run the prompt and show you a code. When it does, its request appears here and you approve it.')}
          <//>`}

        ${/* The SAME component the profile Agents tab renders — one source, two places. */''}
        <${AgentConsent} requests=${pending} onApprove=${approve} onDeny=${deny}
          busyCode=${busyCode} variant="step" />
      `}
    <//>`;
}
