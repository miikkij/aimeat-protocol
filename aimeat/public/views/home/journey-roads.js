/**
 * @file public/views/home/journey-roads.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two parts of the home that come before any task: the person's path in seven
 *   stages, and the first question, "Which AI do you use?", with its three roads in (guided
 *   journey P1 and P2, brief doc-mupor242l3cq); two roads since 2026-12-03.
 *
 *   The path is drawn from GET /v1/home/state `journey`, the same answer the person's AI reads at
 *   the end of its handbook. The road a person picks is their own word, so it is written into the
 *   memory record `journey.state` beside what their AI wrote there, never over it.
 *
 *   Composed only from the existing parts: NamedRow and CheckItem (the tried-so-far row), the
 *   Chooser, the setup guide, PromptCard, PasteBox and ErrorNote. Nothing here writes a class of
 *   its own.
 * @structure nextStage(journey) · NextStep · JourneyPath · RoadChooser · useConnectionCheck · ConnectionAnswer ·
 *   ConnectBox (moved from journey.js) · PromptRoad
 * @usage html`<${JourneyPath} journey=${journey} />  <${RoadChooser} journey=${journey} />`
 * @version-history
 *   v1.8.0 — 2026-12-26 — "Check connection now" asks the node and says what it found; it redrew the page
 *     and said nothing. The check message is in the page's language, not always in English. The next
 *     step is the server's `next`, the same one the settings, the help page and the chat show.
 *     PromptRoad and saveRoad are exported for the start card of the new home (start-card.js).
 *   v1.7.0 — 2026-12-03 — The free road (free Claude plan, own OpenRouter credit) is gone: a paid AI is
 *     needed (Jouni, 2026-12-03). ConnectBox takes no claudeNote and RoadChooser no chatEnabled.
 *   v1.6.0 — 2026-11-28 — Usability review of the new person's home: NextStep, the home's one next step
 *     with one loud action (connecting goes to the connect settings as common.connectAiCta); the path's
 *     row is state (no link per stage) in the server's stage order, the path as ruled; `showNext` lets the home
 *     leave out the path's own "Next:" line while the next step stands at the top of the page.
 *   v1.5.0 — 2026-11-28 — Usability review of the new person's home: while nothing is connected the
 *     path's next step is the AI and the connection, not the profile, which runs in a connected AI; a
 *     next step the task chooser already shows is named without a second link; the proof and profile
 *     prompt cards show their one sentence and the copy, with the prompt text behind More.
 *   v1.4.1 — 2026-11-28 — The proof and profile prompts copy under PromptCard's default words,
 *     common.copyForAi ("Copy the prompt for your AI"); they read common.copyPrompt.
 *   v1.4.0 — 2026-10-31 — The path says how many stages are done and which is next, with what it is
 *     in one sentence; each stage says what it is on hover (v31 K27).
 *   v1.3.1 — 2026-10-16 — The road is saved only on top of a strict read of journey.state: a failed read
 *     writes nothing instead of replacing what the person's AI wrote there (QA audit F6-04).
 *   v1.3.0 — 2026-10-03 — The road for an AI that cannot connect makes the profile: it offers the
 *     served welcome-mat interview prompt in the page's language (with its shorter fallback after a
 *     refused paste) and sends the answer to POST /v1/home/welcome-mat, which publishes the card and
 *     keeps the interview answers. The note prompt (buildPastePrompt) is no longer offered here.
 *   v1.2.0 — 2026-10-03 — The first result (the profile) links to the home's own task, not to Memory.
 *   v1.1.0 — 2026-10-01 — Jouni's review: the free road's claude.ai line names the free plan's model
 *     instead of Opus; the road is held by the home (it hides the task chooser on the prompt road);
 *     the prompt road shows the saved note itself, since the task chooser no longer has a note task.
 *   v1.0.0 — 2026-10-01 — Initial. ConnectBox is the connection block journey.js drew, unchanged.
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
import { t, getLocale } from '/js/i18n.js';
import { api } from '/js/api.js';
import { readForWrite } from '/js/load-state.js';
import { useShared, invalidateShared } from '/js/shared-read.js';
import { useHomeState } from '/js/home-state.js';
import { NamedRow } from '/components/NamedRow.js';
import { CheckItem } from '/components/CheckItem.js';
import { PromptCard } from '/components/PromptCard.js';
import { PasteBox } from '/components/PasteBox.js';
import { ErrorNote, ErrorNoteFallback } from '/components/ErrorNote.js';
import { Hint } from '/components/Hint.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { Band, BandNote } from '/components/Band.js';
import { openSteps, stepTitle, stepLine, stepHref } from '/js/journey-steps.js';
import { ChooserChoices, ChooserChoice, ChooserBox, ChooserFold, ChooserLinks, ChooserResult } from '/components/Chooser.js';
import { McpSetupGuide } from '/views/profile/ai-setup-guide.js';
import { StepAgent } from './step-agent.js';
import { FIRST_NOTE_KEY } from './journey-prompts.js';
import { swallowed } from '/js/swallowed.js';

const html = htm.bind(h);
const JOURNEY_KEY = 'journey.state';
// The free road is gone: using AIMEAT through one's own AI needs a paid AI (Jouni, 2026-12-03).
const ROADS = ['subscription', 'prompt'];
const ROAD_LABEL = { subscription: 'roadSubscription', prompt: 'roadPrompt' };

/** Where each stage is looked after, so a stage in the row is a door as well as a mark. */
const STAGE_HREF = {
  ai: '/v1/home#home-roads',
  connect: '/v1/profile?tab=mcp',
  'first-result': '/v1/home#home-journey-title',
  organise: '/v1/profile?tab=organisms',
  apps: '/v1/appcat',
  agents: '/v1/profile?tab=agents',
  share: '/v1/profile?tab=organisms',
};
const stageKey = (id) => 'homeJourney.stage.' + (id === 'first-result' ? 'firstResult' : id);

export const refreshHome = () => {
  invalidateShared('home-state', '/v1/home/state');
  invalidateShared('home-first-note', `/v1/memory/${FIRST_NOTE_KEY}?soft=1`);
};

/**
 * The seven stages, done or open, each a link to where it is looked after, with how many are done
 * and the next one in words: "Käyttöönottosi: 3/7 tehty. Seuraavaksi: Yhdistä tekoälysi →" (v31
 * K27; the bare tiles read as a riddle). Each stage says what it is in one sentence on hover, and
 * the next one says it out loud.
 */
/**
 * The next stage, or null when the path is walked: the server's `next`, the one every page reads
 * (services/journey-state.ts deriveJourney).
 */
export function nextStage(journey) {
  return journey?.stages?.find((s) => s.id === journey.next) ?? null;
}


/**
 * The home's one next step, at the top of a new person's home: what it is in one sentence and one
 * loud action. Connecting goes to the person's connect settings under the one name for that action
 * (common.connectAiCta); any other stage goes where it is done (journey-steps.js). Nothing when the
 * path is walked.
 * @param {{ journey: any }} props
 */
export function NextStep({ journey }) {
  const id = openSteps(journey)?.[0];
  if (!id) return null;
  return html`
    <${Band} title=${t('homeJourney.nextTitle')}>
      <${BandNote}><strong>${stepTitle(id)}</strong>. ${stepLine(id)}<//>
      <${Actions}>
        <${Loud} href=${stepHref(id)}>${id === 'connect' ? t('common.connectAiCta') : stepTitle(id) + ' →'}<//>
      <//>
    <//>`;
}

export function JourneyPath({ journey, taskShown = null, showNext = true }) {
  if (!journey?.stages?.length) return null;
  const stages = journey.stages;
  const done = stages.filter((s) => s.done).length;
  const next = nextStage(journey);
  // The task chooser below already shows this step with its own button: name it, without a second link.
  const shownBelow = next && next.id === 'first-result' && taskShown === 'profile';
  // The row is state, not seven more links: where each stage is done is one press away from the next
  // step (here or at the top of the home) and from Settings & Controls (usability review 2026-11-28).
  return html`
    <${NamedRow} label=${t('homeJourney.pathCount', { done, total: stages.length })}>
      ${stages.map((s) => html`
        <${CheckItem} key=${s.id} done=${s.done} title=${t(stageKey(s.id) + 'What')}>${t(stageKey(s.id))}<//>`)}
    <//>
    ${showNext && next && html`<${Hint}>${t('homeJourney.pathNext')} ${shownBelow
      ? t(stageKey(next.id))
      : html`<${Action} href=${STAGE_HREF[next.id]}>${t(stageKey(next.id))} →<//>`} ${t(stageKey(next.id) + 'What')}<//>`}`;
}

/** Write the chosen road into the person's record, keeping whatever their AI wrote there. The read is
 *  strict: a failed read throws and nothing is written, because a write built on {} would replace
 *  what their AI wrote with the road alone. A record that does not exist yet reads as {} (soft=1). */
export async function saveRoad(road) {
  let current = {};
  const got = await readForWrite(() => api(`/v1/memory/${JOURNEY_KEY}?soft=1`));
  const value = got?.data?.value;
  if (value && typeof value === 'object') current = value;
  await api('/v1/memory', { method: 'POST', body: JSON.stringify({ key: JOURNEY_KEY, value: { ...current, road }, visibility: 'private' }) });
}

/**
 * Ask the node whether this person's AI has connected, and say the answer. `state.connected` is the
 * home's own rule (services/home/state.ts): an AI of theirs called this node over MCP, or the check
 * message wrote its record. The home itself is refreshed after a yes.
 * @returns {{ answer: '' | 'busy' | 'yes' | 'no' | 'failed', check: () => Promise<void> }}
 */
export function useConnectionCheck() {
  const [answer, setAnswer] = useState('');
  const check = async () => {
    setAnswer('busy');
    try {
      const r = await api('/v1/home/state');
      const yes = !!r?.data?.state?.connected;
      setAnswer(yes ? 'yes' : 'no');
      if (yes) refreshHome();
    } catch (e) {
      swallowed('home journey: connection check', e);
      setAnswer('failed');
    }
  };
  return { answer, check };
}

/**
 * What the check found, in one sentence that a screen reader hears too. `noWords` is the sentence for
 * "no connection yet" on a page that calls its text something else than a prompt.
 */
export function ConnectionAnswer({ answer, noWords = '' }) {
  if (!answer || answer === 'busy') return null;
  const key = { yes: 'checkYes', no: 'checkNo', failed: 'checkFailed' }[answer];
  return html`<p role="status">${(answer === 'no' && noWords) || t('homeJourney.' + key)}</p>`;
}

/** How to connect an AI and prove it: the block journey.js drew under "Connect my AI". */
export function ConnectBox({ onMessage }) {
  const lang = getLocale();
  const { data: proof } = useShared('home-proof-prompt-' + lang, `/v1/prompts/hello-mcp?lang=${encodeURIComponent(lang)}`, []);
  const { answer, check } = useConnectionCheck();
  return html`<${ChooserBox}>
    <p>${t('homeJourney.consent')}</p>
    <${McpSetupGuide} poster />
    <h3>${t('homeJourney.prove')}</h3>
    <p>${t('homeJourney.proveHint')}</p>
    <${PromptCard} label=${t('homeJourney.prove')} prompt=${proof?.prompt || ''} quiet showPrompt=${false}
      copiedLabel=${t('common.copied')} />
    <${Action} onClick=${check} disabled=${answer === 'busy'}>${t(answer === 'busy' ? 'homeJourney.checking' : 'homeJourney.check')}<//>
    <${ConnectionAnswer} answer=${answer} />
    <${ChooserFold} summary=${t('homeJourney.deviceFlow')}>
      <${StepAgent} onChanged=${refreshHome} showToast=${onMessage} />
    <//>
  <//>`;
}

/** A refused paste in words, from the reason POST /v1/home/welcome-mat gives. */
function pasteRefusal(reason) {
  if (reason === 'empty') return t('home.mat.errEmpty');
  if (reason === 'empty_page') return t('home.mat.errEmptyPage');
  return t('home.mat.errGeneric');
}

/**
 * The road for an AI that cannot connect: the profile interview. The prompt is the served
 * GET /v1/prompts/welcome-mat in the page's language; the AI's answer (the card, with the private
 * answers block) is pasted back to POST /v1/home/welcome-mat, which publishes the card and keeps
 * the answers in `journey.state`. A refused paste keeps the text in the box.
 */
export function PromptRoad() {
  const lang = getLocale();
  const { data: served } = useShared('home-profile-prompt-' + lang, `/v1/prompts/welcome-mat?lang=${encodeURIComponent(lang)}`, []);
  const { state } = useHomeState();
  const [text, setText] = useState('');
  const [status, setStatus] = useState('');
  const [refusal, setRefusal] = useState('');
  const [shorter, setShorter] = useState(false);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!text.trim()) { setStatus(t('homeJourney.pasteEmpty')); return; }
    setBusy(true); setStatus(''); setRefusal('');
    try {
      const r = await api('/v1/home/welcome-mat', { method: 'POST', body: JSON.stringify({ paste: text }) });
      setText('');
      const answers = Array.isArray(r?.data?.profile_saved) && r.data.profile_saved.length > 0;
      setStatus(t('homeJourney.profilePasteSaved') + (answers ? ' ' + t('homeJourney.profileAnswersSaved') : ''));
      refreshHome();
    } catch (e) {
      // The text stays in the box: the person's AI may not write the same answer twice.
      setRefusal(pasteRefusal(e?.response?.error?.details?.reason));
    } finally {
      setBusy(false);
    }
  };
  const prompt = (shorter && served?.fallback_prompt) || served?.prompt || '';
  const mat = state?.mat;
  return html`<${ChooserBox}>
    <p>${t('homeJourney.profilePromptIntro')}</p>
    <${PromptCard} label=${t('homeJourney.profile')} prompt=${prompt} quiet showPrompt=${false}
      copiedLabel=${t('common.copied')} />
    <${PasteBox} id="home-paste-profile" label=${t('homeJourney.pasteLabel')} rows="4" value=${text}
      placeholder=${t('home.mat.pastePlaceholder')}
      onInput=${(e) => setText(e.currentTarget.value)} />
    ${refusal && html`<${ErrorNote} text=${refusal} hint=${t('home.mat.errKept')}>
      ${served?.fallback_prompt && !shorter && html`<${ErrorNoteFallback} onClick=${() => setShorter(true)}>
        ${t('home.mat.tryShorter')}
      <//>`}
    <//>`}
    <${ChooserLinks}>
      <${Action} onClick=${save} disabled=${busy}>${busy ? t('home.mat.sending') : t('homeJourney.profilePasteSave')}<//>
    <//>
    ${status && html`<p role="status">${status}</p>`}
    ${mat?.done && html`<${ChooserResult}>
      <h3>${t('homeJourney.profileSaved')}</h3>
      <p><${Action} href=${mat.standaloneUrl || mat.url}>${t('home.mat.view')} →<//></p>
    <//>`}
    <${Hint}>${t('homeJourney.promptOther')}<//>
  <//>`;
}

/** "Which AI do you use?" and the road each answer opens. */
export function RoadChooser({ road, onRoad, onMessage }) {
  const pick = (id) => {
    onRoad(id);
    saveRoad(id).then(refreshHome).catch(e => swallowed('home journey: road write', e));
  };
  return html`
    <div id="home-roads">
      <h3>${t('homeJourney.roadsTitle')}</h3>
      <${ChooserChoices} label=${t('homeJourney.roadsTitle')}>
        ${ROADS.map(id => html`<${ChooserChoice} key=${id} on=${road === id} onClick=${() => pick(id)}>
          ${t('homeJourney.' + ROAD_LABEL[id])}
        <//>`)}
      <//>
      ${road === 'subscription' && html`
        <${Hint}>${t('homeJourney.roadSubscriptionHint')}<//>
        <${ConnectBox} onMessage=${onMessage} />`}
      ${road === 'prompt' && html`
        <${Hint}>${t('homeJourney.roadPromptHint')}<//>
        <${PromptRoad} />`}
    </div>`;
}
