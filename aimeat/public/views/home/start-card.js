/**
 * @file public/views/home/start-card.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The new view's first page for a new person: one card with two steps. Step 1 connects
 *   the AI they already use, step 2 makes their profile with it. One message does both, because it
 *   checks the connection, acknowledges the welcome and starts the interview
 *   (src/services/welcome/start-message.ts).
 *
 *   The three short steps and the plan line come from the node's own setup table (`mcp.quick` of
 *   GET /v1/ai-tools), so they change with it. The full guide, with the other AIs and what to do
 *   when the sign-in fails, is behind one row. A free AI, or one that cannot connect, takes the
 *   copied message and the pasted answer (PromptRoad, the current home's own part).
 *
 *   Which choice is on: the free road when the person's record says so, else the AI this browser
 *   remembers from the setup guide, else Claude.
 * @structure StartCard({ state, journey }) · internal: ConnectSteps, ProfileStep
 * @usage html`<${StartCard} state=${state} journey=${journey} />` (focus-home.js)
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (the new view, first batch).
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t, getLocale } from '/js/i18n.js';
import { swallowed } from '/js/swallowed.js';
import { useShared } from '/js/shared-read.js';
import { Chooser, ChooserChoices, ChooserChoice, ChooserFold } from '/components/Chooser.js';
import { StepCard, StepLede } from '/components/StepCard.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { StepList } from '/components/StepList.js';
import { McpSetupGuide } from '/views/profile/ai-setup-guide.js';
import { rememberTool, rememberedTool } from '/components/SetupGuide.js';
import { chatStart } from '/js/ai-credit.js';
import { ConnectionAnswer, PromptRoad, refreshHome, saveRoad, useConnectionCheck } from './journey-roads.js';
import { chatLine } from './welcome.js';

/** The AIs the card names, by their id in the setup table; every other AI is the last choice. */
const TOOLS = ['claude-web', 'chatgpt', 'grok'];
const OTHER = 'other';

function firstChoice(journey) {
  if (journey?.road === 'prompt') return OTHER;
  const known = rememberedTool();
  return TOOLS.includes(known) ? known : TOOLS[0];
}

/** The message for the person's AI, in the page's language. */
function useStartMessage() {
  const lang = getLocale();
  const { data } = useShared('home-start-message-' + lang, `/v1/prompts/hello-mcp?start=1&lang=${encodeURIComponent(lang)}`, []);
  return data?.prompt || '';
}

function CopyMessage({ message }) {
  return html`<${Loud} control copy=${message} copiedLabel=${t('common.copied')} disabled=${!message}>${t('homeStart.copyMessage')}<//>`;
}

/** Connecting one of the named AIs: the plan, three steps, the two copies and the check. */
function ConnectSteps({ tool, address, message }) {
  const { answer, check } = useConnectionCheck();
  const quick = tool?.mcp?.quick;
  return html`
    ${quick && html`<${StepLede}>${quick.plan}<//>
      <${StepList} steps=${quick.steps} />`}
    <${Actions}>
      <${Action} control copy=${address} copiedLabel=${t('common.copied')}>${t('homeStart.copyAddress')}<//>
      <${CopyMessage} message=${message} />
      <${Action} control onClick=${check} disabled=${answer === 'busy'}>${t(answer === 'busy' ? 'homeJourney.checking' : 'homeStart.check')}<//>
    <//>
    <${ConnectionAnswer} answer=${answer} noWords=${t('homeStart.checkNo')} />`;
}

/** An AI that cannot connect: the copied message and the pasted answer, or this node's own chat. */
function OtherWays() {
  const { data: chat } = useShared('chat-status', '/v1/chat/status', ['chat']);
  const start = chatStart(chat);
  return html`
    <${StepLede}>${t('homeStart.otherPlan')}<//>
    <${PromptRoad} />
    ${start && start.kind !== 'empty' && html`
      <${Note} kind="hint">${chatLine(start)}<//>
      <${Actions}><${Action} control href="/v1/chat">${t('home.welcomeBand.openChat')}<//><//>`}`;
}

/**
 * The two starting steps. The page shows it until the profile is made (focus-home.js).
 * @param {{ state: any, journey: any }} props
 */
export function StartCard({ state, journey }) {
  const lang = getLocale();
  const { data } = useShared('home-start-tools-' + lang, `/v1/ai-tools?lang=${encodeURIComponent(lang)}`, []);
  const message = useStartMessage();
  const [choice, setChoice] = useState(() => firstChoice(journey));
  const connected = !!state?.connected;

  const pick = (id) => {
    setChoice(id);
    if (id !== OTHER) rememberTool(id);
    const road = id === OTHER ? 'prompt' : 'subscription';
    if (journey?.road !== road) saveRoad(road).then(refreshHome).catch((e) => swallowed('home start: connection choice write', e));
  };
  const toolOf = (id) => data?.tools?.find((x) => x.id === id);
  const nameOf = (id) => toolOf(id)?.mcp?.quick?.name || { 'claude-web': 'Claude', chatgpt: 'ChatGPT', grok: 'Grok' }[id];

  return html`
    <${Chooser} titleId="home-start" title=${t('homeStart.title')} lead=${t('homeStart.lead')}>
      <${StepCard} question num=${connected ? '✓' : '1'} title=${t(connected ? 'homeStart.connectedTitle' : 'homeStart.whichAi')}>
        ${connected
          ? html`<${StepLede}>${t('homeStart.connectedLine')}<//>`
          : html`
            <${ChooserChoices} label=${t('homeStart.whichAi')}>
              ${TOOLS.map((id) => html`<${ChooserChoice} key=${id} on=${choice === id} onClick=${() => pick(id)}>${nameOf(id)}<//>`)}
              <${ChooserChoice} on=${choice === OTHER} onClick=${() => pick(OTHER)}>${t('homeStart.other')}<//>
            <//>
            ${choice === OTHER
              ? html`<${OtherWays} />`
              : html`<${ConnectSteps} tool=${toolOf(choice)} address=${data?.mcp_url || location.origin + '/v1/mcp'} message=${message} />`}
            <${ChooserFold} summary=${t('homeStart.fullGuide')}><${McpSetupGuide} poster /><//>`}
      <//>
      <${StepCard} question num="2" title=${t('homeStart.profileTitle')}>
        <${StepLede}>${t(connected ? 'homeStart.profileContinue' : choice === OTHER ? 'homeStart.profileOther' : 'homeStart.profileLine')}<//>
        ${connected && html`<${Actions}><${CopyMessage} message=${message} /><//>`}
      <//>
    <//>`;
}

export default StartCard;
