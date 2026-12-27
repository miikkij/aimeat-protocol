/**
 * @file public/views/home/buyer-steps.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Getting started on a node the store sold: the one path a buyer has, four steps in
 *   doing-words, each ticked from the account's real state in whatever order the person does them
 *   (decision-a-bought-place-s-home-has-one-getting-started-path-ticked-fr, 2026-12-02).
 *
 *   The states come from the journey the server derives (services/situation/journey-state.ts): connect = an
 *   AI of theirs has reached this node; apps = they have an app; agents = an agent they made has
 *   finished work; share = another person is in a shared place of theirs. Nothing is ticked that has
 *   not happened. The connect step carries the connect buttons the welcome had, and the agent step
 *   carries the morning digest's one press (morning-digest.js useMorningDigest) while it is offered.
 *   The first step not done has the loud action; the rest are plain links.
 *
 *   Composed from library components only (Chooser, ChooserFold, IndexList, IndexStep, Action, Loud,
 *   Actions, Note); no sheet of its own.
 * @structure buyerSteps(journey) · BuyerSteps({ journey }) · ConnectStep · AgentStep
 * @usage html`<${BuyerSteps} journey=${journey} />`
 * @version-history
 *   v2.0.0 — 2026-12-02 — The one getting-started path (Solo walk, B5): the steps are AI connected, an
 *     app, an agent and someone invited, ticked in any order; the welcome's "Two steps" and the
 *     morning digest card merged into it, and the profile step and the order lock are gone.
 *   v1.3.0 — 2026-11-02 — A step is ticked only in order: one done before a step it follows keeps its
 *     link without ✓ until the steps before it are done, and the count says the same.
 *   v1.2.0 — 2026-11-01 — While the place's chat answers (ai-credit.js chatWorks), an unconnected
 *     outside AI does not lock step 2, which is done in that chat.
 *   v1.1.0 — 2026-11-01 — A step after the next one is plain quiet text with "Aukeaa, kun edellinen on
 *     tehty", not a link (Jouni's review of v34).
 *   v1.0.0 — 2026-10-31 — Initial (v31 K27).
 */
import { h } from 'preact';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { Chooser, ChooserFold } from '/components/Chooser.js';
import { IndexList, IndexStep } from '/components/NumberedIndex.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { rememberTool } from '/components/SetupGuide.js';
import { useMorningDigest } from './morning-digest.js';

const html = htm.bind(h);
const fill = (s, vars) => Object.entries(vars).reduce((out, [k, v]) => out.split(`{${k}}`).join(String(v)), s);

/** The four steps: the journey stage that ticks each, and where it is done. */
const STEPS = [
  { id: 'connect', stage: 'connect', href: '/v1/profile?tab=mcp' },
  { id: 'app', stage: 'apps', href: '/v1/chat' },
  { id: 'agent', stage: 'agents', href: '/v1/home?new-agent=1' },
  { id: 'invite', stage: 'share', href: '/v1/profile?tab=organisms' },
];

/**
 * The AIs a buyer most likely has, as the connect guide names them (GET /v1/ai-tools ids). Each
 * button opens the connect page's guide on that AI (v31 K26).
 */
const CONNECT_TOOLS = [['chatgpt', 'ChatGPT'], ['claude-web', 'Claude'], ['grok', 'Grok']];

/** The steps with their state, in order. */
export function buyerSteps(journey) {
  const done = new Map((journey?.stages ?? []).map((s) => [s.id, !!s.done]));
  return STEPS.map((s) => ({ ...s, done: !!done.get(s.stage) }));
}

/** @param {{ journey: any }} props */
export function BuyerSteps({ journey }) {
  const digest = useMorningDigest();
  const steps = buyerSteps(journey);
  const count = steps.filter((s) => s.done).length;
  const first = steps.find((s) => !s.done);
  return html`
    <${Chooser} titleId="home-journey-title"
      title=${t('buyerSteps.title', { done: count, total: steps.length })}
      lead=${first ? t('buyerSteps.lead') : t('buyerSteps.allDone')}>
      <${IndexList} steps>
        ${steps.map((s) => html`
          <${IndexStep} key=${s.id} line=${t('buyerSteps.' + s.id + 'Line')} endWord=${s.done ? t('buyerSteps.done') : null}>
            ${s.id === 'connect' && !s.done
              ? html`<${ConnectStep} loud=${s === first} />`
              : s.id === 'agent' && !s.done
                ? html`<${AgentStep} step=${s} loud=${s === first} digest=${digest} />`
                : html`<${StepLink} step=${s} loud=${s === first} />`}
          <//>`)}
      <//>
    <//>`;
}

/** A step's name as its link; the first step not done has a loud button under its name instead. */
function StepLink({ step, loud }) {
  return loud
    ? html`${t('buyerSteps.' + step.id)}<${Actions}><${Loud} href=${step.href}>${t('buyerSteps.' + step.id + 'Short')} →<//><//>`
    : html`<${Action} href=${step.href}>${t('buyerSteps.' + step.id)}<//>`;
}

/** Connect: one button for each AI a buyer most likely has, and one for another AI. */
function ConnectStep({ loud }) {
  const Btn = loud ? Loud : Action;
  return html`
    ${t('buyerSteps.connect')}
    <${Actions}>
      ${CONNECT_TOOLS.map(([id, label]) => html`
        <${Btn} key=${id} href="/v1/profile?tab=mcp" onClick=${() => rememberTool(id)}>${t('homeConnect.button').replace('{ai}', label)}<//>`)}
      <${Action} small soft href="/v1/profile?tab=mcp">${t('homeConnect.other')} →<//>
    <//>
    <${ChooserFold} summary=${t('homeConnect.mcpQ')}>
      <p>${t('homeConnect.mcpWhat')}</p>
    <//>`;
}

/**
 * The agent: while the morning digest is offered, its one press is the step's action, with a link
 * to give an agent some other work; after the press, what happens next.
 */
function AgentStep({ step, loud, digest }) {
  if (!digest.offered) return html`<${StepLink} step=${step} loud=${loud} />`;
  const Btn = loud ? Loud : Action;
  if (digest.phase === 'done') {
    return html`
      ${t('buyerSteps.agent')}
      <${Note} kind="hint" role="status">${t('home.digest.done')}<//>
      ${digest.problem && html`<${Note} kind="hint">${fill(t('home.digest.scheduleProblem'), { reason: digest.problem })}<//>`}
      <${Actions}><${Action} small soft href="/v1/profile?tab=agents">${t('home.digest.agentsLink')} →<//><//>`;
  }
  return html`
    ${t('buyerSteps.agent')}
    <${Note} kind="hint">${t('home.digest.lead')}<//>
    ${digest.work && html`<${Note} kind="hint">${fill(t('home.digest.workLine'), { work: digest.work })}<//>`}
    ${digest.phase === 'error' && html`<${Note} kind="report" tone="err" role="alert">${fill(t('home.digest.failed'), { reason: digest.problem })}<//>`}
    <${Actions}>
      <${Btn} onClick=${digest.start} disabled=${digest.phase === 'busy'}>${digest.phase === 'busy'
        ? t('home.digest.starting')
        : t('home.digest.start')}<//>
      <${Action} small soft href=${step.href}>${t('buyerSteps.agentOther')} →<//>
    <//>`;
}

export default BuyerSteps;
