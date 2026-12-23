/**
 * @file public/views/home/journey.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where the path ends and where the person is on it, which AI they use, then useful
 *   work for their AI: the profile first (an interview that becomes their business card), then a
 *   shared place, an agent, a schedule or an app, with the result shown at home.
 * @version-history
 *   v1.10.0 — 2026-12-23 — The task "Finish something left unfinished" (past), after the profile: the
 *     person's AI looks through their earlier conversations and finishes one thing with them.
 *   v1.9.1 — 2026-12-03 — RoadChooser gets no chatEnabled: the free road that used it is gone.
 *   v1.9.0 — 2026-11-28 — `nextAbove`: on a new person's home the next step stands at the top of the
 *     page (NextStep or the wish card), so the path here leaves out its own "Next:" line.
 *   v1.8.0 — 2026-11-28 — Usability review of the new person's home: the tasks wait until an AI is
 *     connected (before that the page asks which AI and how to connect it, and "Make your profile"
 *     no longer stands twice); the path's next step is connecting while nothing is connected; the
 *     prompt card shows one sentence and the copy, not the English prompt; the refresh link names the
 *     result it checks (homeJourney.checkResultOf.<task>).
 *   v1.7.1 — 2026-11-28 — The step's prompt copies under PromptCard's default words, common.copyForAi
 *     ("Copy the prompt for your AI"); it read common.copyPrompt.
 *   v1.7.0 — 2026-10-31 — On a node the store sold, the block is the four getting-started steps with
 *     one "Next" button (buyer-steps.js) until the four are done; then it is "Muuta, mitä voit tehdä"
 *     with the tasks as before, without the seven-stage path (Jouni, v31 K27).
 *   v1.6.0 — 2026-10-31 — On a node the store sold, the copy-this-prompt block waits in a fold
 *     (homeJourney.promptFold) instead of filling the Home (Jouni v27 P6).
 *   v1.5.0 — 2026-10-14 — "Make an agent" and "Make an app" open the ideas dialog (ideas-dialog.js).
 *     An agent example goes into the prompt the person copies to their own AI, beside a link that
 *     makes it on the new-agent page instead; an app idea's "Make its agent" moves to "Make an
 *     agent" with that example (wish-esimerkit-agenteista-ja-sovelluksista-kotiruudulle-mielikuvi).
 *   v1.4.0 — 2026-10-03 — The first task is "Make your profile" (Jouni's ruling: a newcomer's first
 *     result is their profile, made in an interview by their AI), with the prompt buildJourneyPrompt
 *     ('profile') and its result the person's page; it is chosen until the path's first result is
 *     ticked, then the shared place. The optional page form hides behind the profile task, which
 *     makes the same page (guidance A2).
 *   v1.3.0 — 2026-10-01 — Jouni's review: the first task is "Create a shared place" (an organism with
 *     a workspace) instead of a note, and its result lists the person's places; the road question
 *     goes once the path's connect stage is ticked, by the same test the tick uses; on the prompt
 *     road the task chooser is hidden, since none of its tasks work without a connection.
 *   v1.2.0 — 2026-10-01 — The block opens with where the path ends and the person's path in seven
 *     stages; before the first connection it asks "Which AI do you use?" with three roads
 *     (journey-roads.js). The connection block moved there unchanged; after a connection it still
 *     opens under "Connect another AI" (guided journey P1 and P2).
 *   2026-09-27: The page writes no class: the action links are the Action component, the prompts'
 *     copy is PromptCard `quiet`, the setup guide takes `poster` (its tabs); the markup is the same
 *     (page group G9, a move).
 *   2026-09-24: The setup guide's tools are tabs (Jouni's decision "Choice").
 *   2026-09-23: Composed from components/Chooser.js and Hint.js, which emit the markup this file
 *     wrote; what the chooser holds stays here (UI consolidation phase 1, a move).
 *   2026-09-23: Composed from the shared parts in css/parts.css and css/parts-steps.css (class names by role, values moved from views/home.css unchanged; UI consolidation slice 1).
 *   2026-09-13: Compose the existing home shapes with shared poster classes.
 *   v1.1.0 — 2026-09-12 — The lines the chosen task governs (hint, connection, prompt, links, result)
 *     sit in one .poster-chooser-panel; the optional webpage stays outside it.
 *   v1.0.1 — 2026-09-09 — Reuse the home's fold choices and underlined actions.
 *   v1.0.0 — 2026-09-09 — Shared journey for new and returning owners; optional personal webpage.
 */
import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import htm from 'htm';
import { t, tOr } from '/js/i18n.js';
import { IdeasDialog } from './ideas-dialog.js';
import { useSession } from '/js/use-session.js';
import { useShared, invalidateShared } from '/views/surface/shared-read.js';
import { useHomeState } from '/views/surface/home-state.js';
import { PromptCard } from '/components/PromptCard.js';
import { Hint } from '/components/Hint.js';
import { Action } from '/components/Action.js';
import {
  Chooser, ChooserChoices, ChooserChoice, ChooserPanel, ChooserStatus, ChooserFold,
  ChooserLinks, ChooserResult,
} from '/components/Chooser.js';
import { StepMat } from './step-mat.js';
import { swallowed } from '/js/swallowed.js';
import { customerNode } from '/js/site.js';
import { buildJourneyPrompt } from './journey-prompts.js';
import { JourneyPath, RoadChooser, ConnectBox, refreshHome as refresh } from './journey-roads.js';
import { BuyerSteps, buyerSteps } from './buyer-steps.js';

const html = htm.bind(h);
const actions = ['profile', 'past', 'place', 'agent', 'schedule', 'app'];
const targets = { profile: 'portfolio', past: 'past-chats', place: 'organisms', agent: 'agents', schedule: 'scheduler', app: 'apps' };
/** The profile's line is the path's own line for that stage, so the two cannot say different things. */
const hintKey = (id) => (id === 'profile' ? 'homeJourney.stepFirstResultDesc' : 'homeJourney.' + id + 'Hint');
/** The same read and key the home's shared-spaces row uses (surface/blocks-home.js), so it is one read. */
const organismsPath = (owner) => (owner ? `/v1/organisms?member=${encodeURIComponent(owner)}&include=counts` : '');
const pickOrganisms = (d) => (d?.organisms ?? d?.items ?? []).map((o) => ({
  id: o.id, name: o.name || o.id, workspace_count: o.workspace_count, updatedAt: o.updated_at || o.updatedAt,
}));

/** @param {{ nextAbove?: boolean }} props `nextAbove`: the page draws the next step at its top
 *  (NextStep or the wish card), so the path leaves out its own "Next:" line. */
export function HomeJourney({ nextAbove = false } = {}) {
  const session = useSession();
  const { state, journey } = useHomeState();
  const choiceKey = 'aimeat.home-task.' + session?.owner;
  // What the person picked in this tab; until they pick, the profile while the first result is open.
  const [picked, setAction] = useState(() => {
    try { const stored = sessionStorage.getItem(choiceKey); return actions.includes(stored) ? stored : null; }
    catch (e) { swallowed('home journey: choice read', e); return null; }
  });
  const firstResultDone = !!journey?.stages?.find(s => s.id === 'first-result')?.done;
  const action = picked ?? (firstResultDone ? 'place' : 'profile');
  const [road, setRoad] = useState(null);
  const [connecting, setConnecting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [message, setMessage] = useState('');
  const [ideasOpen, setIdeasOpen] = useState(false);
  const [idea, setIdea] = useState(null);
  const { data: orgs, ready } = useShared('organisms', organismsPath(session?.owner), ['organisms'], pickOrganisms);
  const { data: chat } = useShared('chat-status', '/v1/chat/status', ['chat']);
  const { data: connection } = useShared('home-connection-proof', '/v1/memory/onboarding.hello_mcp?soft=1', ['memory']);
  const hasProof = !!connection && connection.exists !== false;
  useEffect(() => { if (hasProof) invalidateShared('home-state', '/v1/home/state'); }, [hasProof]);
  if (!state || !session) return null;
  // A buyer gets four steps and one button until the four are done; the tasks, the prompt and the
  // links wait until then, so the first visit has one thing to do (Jouni, v31 K27).
  const buyerDone = customerNode() && buyerSteps(journey).every((s) => s.done);
  if (customerNode() && !buyerDone) return html`<${BuyerSteps} journey=${journey} />`;
  // Connected means the same thing as the path's tick: any AI of theirs has reached this node.
  const connected = state.initialized || !!journey?.stages?.find(s => s.id === 'connect')?.done;
  const chosenRoad = road ?? journey?.road ?? null;
  // An example chosen in the ideas dialog goes into the prompt the person copies to their own AI.
  const withIdea = idea && action === 'agent';
  const prompt = buildJourneyPrompt(action, window.location.origin, session.owner)
    + (withIdea ? '\n\n' + tOr('home.ideas.promptLead', 'What I want the agent to do:') + ' ' + idea.say : '');
  // The newest five: the list grows with the account, and "Open shared places" holds all of them.
  const places = (Array.isArray(orgs) ? [...orgs] : [])
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))).slice(0, 5);
  return html`
    <${Chooser} titleId="home-journey-title" title=${customerNode() ? t('buyerSteps.more') : t('homeJourney.destinationTitle')}
      lead=${t(connected ? 'homeJourney.returning' : 'homeJourney.destinationLead')}>
      ${customerNode() ? null : html`<${JourneyPath} journey=${journey} connected=${connected} taskShown=${connected ? action : null} showNext=${!nextAbove} />`}
      ${!connected && html`<${RoadChooser} road=${chosenRoad} onRoad=${setRoad} onMessage=${setMessage} />`}
      ${/* Every task below runs in a connected AI, so before the first connection the page asks only
            which AI the person uses and how to connect it; the road for an AI that cannot connect
            carries the one task it can (the profile). Showing the tasks as well put "Make your profile"
            on the screen twice and nine controls on the card (usability review 2026-11-28). */''}
      ${connected && html`
      <h3>${t('homeJourney.title')}</h3>
      <${ChooserChoices} label=${t('homeJourney.title')}>
        ${actions.map(id => html`<${ChooserChoice} key=${id} on=${action === id} onClick=${() => {
            setAction(id); setCopied(false);
            try { sessionStorage.setItem(choiceKey, id); }
            catch (e) { swallowed('home journey: choice write', e); }
          }}>
          ${t('homeJourney.' + id)}
        <//>`)}
      <//>
      <${ChooserPanel}>
      <${Hint}>${t(hintKey(action))}<//>
      ${(action === 'agent' || action === 'app') && html`<${ChooserLinks}>
        <${Action} onClick=${() => setIdeasOpen(true)}>${tOr(action === 'agent' ? 'home.ideas.homeAgents' : 'home.ideas.homeApps',
          action === 'agent' ? 'Ideas: agents that were made and run' : 'Ideas: apps and the agents that use them')} →<//>
        ${idea && action === 'agent' && html`<${Action} href=${'/v1/home?new-agent=1&idea=' + idea.id}>${tOr('home.ideas.makeHere', 'Or create on this page')} →<//>`}
      <//>`}
      ${withIdea && html`<${Hint}>${tOr('home.ideas.inPrompt', 'The example is in the prompt below:')} ${idea.name}.<//>`}
      <${IdeasDialog} open=${ideasOpen} onClose=${() => setIdeasOpen(false)} tab=${action === 'app' ? 'apps' : 'agents'}
        onPick=${(i) => { setIdea(i); if (action === 'app') setAction('agent'); setCopied(false); }} />
      <${ChooserStatus}>
        <span>${t(connected ? 'homeJourney.connected' : 'homeJourney.notConnected')}</span>
        ${connected && html`<${Action} expanded=${connecting} onClick=${() => setConnecting(v => !v)}>
          ${t(connecting ? 'homeJourney.hideConnection' : 'homeJourney.anotherAi')}
        <//>`}
      <//>
      ${connected && connecting && html`<${ConnectBox} onMessage=${setMessage} />`}
      <div>
        ${/* The prompt is written in English for any AI to read. A buyer of a store-sold node has the
              AI here and paid for its credit, so the copy-to-another-AI prompt waits in a fold
              there rather than filling the Home (Jouni v27 P6). */''}
        ${customerNode()
          ? html`<${ChooserFold} summary=${tOr('homeJourney.promptFold', 'Advanced: a ready prompt for an AI you use elsewhere')}>
              <p>${t('homeJourney.copyHint')}</p>
              <${PromptCard} key=${action} label=${t('homeJourney.' + action)} prompt=${prompt}
                quiet showPrompt=${false}
                copiedLabel=${t('common.copied')}
                onCopied=${() => setCopied(true)} />
            <//>`
          : html`
            <p>${t('homeJourney.copyHint')}</p>
            ${/* The prompt is English, written for an AI: the page says in one sentence what it does
                  (copyHint) and offers the copy; the text itself is behind the card's More menu. */''}
            <${PromptCard} key=${action} label=${t('homeJourney.' + action)} prompt=${prompt}
              quiet showPrompt=${false}
              copiedLabel=${t('common.copied')}
              onCopied=${() => setCopied(true)} />`}
        ${copied && html`<p role="status">${t('homeJourney.copied')}</p>`}
        <${ChooserLinks}>
          <${Action} onClick=${refresh}>${tOr('homeJourney.checkResultOf.' + action, t('homeJourney.checkResult'))}<//>
          <${Action} href=${'/v1/profile?tab=' + targets[action]}>${t('homeJourney.open' + action)} →<//>
          ${chat?.enabled && html`<${Action} href="/v1/chat">${t('homeJourney.localChat')} →<//>`}
        <//>
        ${action === 'place' && ready && places.length > 0 && html`<${ChooserResult}>
          <h3>${t('homeJourney.placesSaved')}</h3>
          ${places.map(o => html`<p key=${o.id}><${Action} href=${'/v1/profile?tab=organisms&org=' + encodeURIComponent(o.id)}>${o.name} →<//></p>`)}
          <${Hint}>${t('homeJourney.placeLifecycle')}<//>
        <//>`}
        ${copied && action === 'place' && ready && places.length === 0 && html`<p>${t('homeJourney.placeWaiting')}</p>`}
        ${action === 'profile' && state.mat.done && html`<${ChooserResult}>
          <h3>${t('homeJourney.profileSaved')}</h3>
          <p><${Action} href=${state.mat.standaloneUrl || state.mat.url}>${t('home.mat.view')} →<//></p>
        <//>`}
        ${copied && action === 'profile' && !state.mat.done && html`<p>${t('homeJourney.profileWaiting')}</p>`}
      </div>
      <//>`}
      ${/* The profile task makes this same page with an interview, so the form waits behind the other tasks. */''}
      ${action !== 'profile' && html`<${ChooserFold} summary=${t('homeJourney.optionalPage')}>
        <p>${t('homeJourney.optionalPageHint')}</p>
        ${state.mat.done
          ? html`<${Action} href=${state.mat.standaloneUrl || state.mat.url}>${t('home.mat.view')} →<//>`
          : html`<${StepMat} onDone=${refresh} />`}
      <//>`}
      ${message && html`<p role="alert">${message}</p>`}
    <//>`;
}
