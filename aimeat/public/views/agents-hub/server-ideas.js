/**
 * @file public/views/agents-hub/server-ideas.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The ideas on the first screen of the Agents page in the new view (js/home-view.js), and
 *   the confirmation of one that this AIMEAT does by itself.
 *
 *   TWO KINDS. `source` names a list of the node (services/schedule/source-ids.ts): the node reads it on
 *   a clock, the person's AI key writes the answer, and the answer comes to their notifications. No
 *   computer is needed, so the press makes an `ai` schedule at once. An idea with no source is a
 *   sentence for the field above, and becomes an agent on the person's own computer.
 *
 *   THE INSTRUCTIONS ARE THE PERSON'S. They are in the person's language, the card shows them under
 *   "Change", and what is saved is what the card shows.
 * @structure IDEAS · ideaWords(idea) · openIdeas(serverWork) · useTextAi() · costWords(ai) · needsWords(idea, ai) ·
 *   ServerIdeaCard({ idea, ai, onDone, onCancel, navigate })
 * @usage html`<${ServerIdeaCard} idea=${idea} ai=${ai} onDone=${(id) => open(id)} onCancel=${close} navigate=${navigate} />`
 * @version-history
 *   2026-12-29 — cronOf comes from when-choice.js, where it moved.
 *   v1.0.0 — 2026-12-26 — Initial (the new view's agents page).
 */
import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { apiGet } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { createSchedule } from '/js/services/schedules.js';
import { Box } from '/components/Box.js';
import { Facts } from '/components/Facts.js';
import { Note } from '/components/Note.js';
import { TextArea } from '/components/TextField.js';
import { Fields } from '/components/Field.js';
import { Action, Loud } from '/components/Action.js';
import { Stack } from '/components/Layout.js';
import { WhenFields } from '/views/agents-hub/hub-routines.js';
import { cronOf } from '/views/agents-hub/when-choice.js';
import { w, cadenceWords } from '/views/agents-hub/hub-words.js';

/**
 * The ideas in the order they are shown: first the ones that need no computer. An idea for the person's
 * own computer names only work the runtime has a tool for (DEFAULT_TOOL_MENU, js/services/agent-draft-known.js):
 * workspaces, records, the web. It has none for reading the person's mail.
 */
export const IDEAS = [
  { id: 'teams', source: 'team_waiting' },
  { id: 'late', source: 'late_invoices' },
  { id: 'orders' },
];

const EN = {
  teams: {
    name: 'What waits for me in my teams, every Monday',
    gets: 'On Monday morning you get a list of the decisions, approvals and questions your teams wait for you to answer.',
    say: 'The list has what waits for me in my teams. Begin with one sentence that says how many things wait and in which teams. Then go through them team by team, the oldest first, and say in one line for each what I have to do. Use only what is in the list. If the list is empty, write only: Nothing waits for you in your teams.',
  },
  late: {
    name: 'Late invoices and drafts of the reminders',
    gets: 'On Monday morning you get your unpaid invoices whose due date has passed, and a reminder drafted for each customer. Nothing is sent to customers.',
    say: 'The list has my unpaid invoices whose due date has passed. Begin with one sentence that says how many there are and what they add up to. Then draft a short, polite payment reminder for each customer, with the invoice number, the sum, the due date and the reference number when there is one. Use only what is in the list. If the list is empty, write only: No invoice is late.',
  },
  orders: {
    name: 'Order prices checked against the contract',
    gets: 'The agent compares the new orders in your shared workspace with the contract prices and tells you when a price differs.',
    say: 'Every weekday morning, read the new orders in our shared workspace and compare their prices with the contract prices in the same workspace. Write on each order whether the price matches. Tell me which orders have a price that differs from the contract, and by how much.',
  },
};

/** An idea's name, what the person gets, and its instructions, in the person's language. */
export const ideaWords = (idea) => ({
  name: w(`ideas.${idea.id}.name`, EN[idea.id].name),
  gets: w(`ideas.${idea.id}.gets`, EN[idea.id].gets),
  say: w(`ideas.${idea.id}.say`, EN[idea.id].say),
});

/** The ideas the person has not taken into use: work that reads the same list is the same idea. */
export const openIdeas = (serverWork) => IDEAS.filter((i) => !i.source || !(serverWork ?? []).some((s) => s.sources.includes(i.source)));

/**
 * What writes text for this person here (GET /v1/ai/capabilities `text`: on, keySource, leaves), or
 * null while it is not known.
 */
export function useTextAi() {
  const [ai, setAi] = useState(/** @type {any} */ (null));
  useEffect(() => {
    let live = true;
    apiGet('/v1/ai/capabilities')
      .then((r) => { if (live) setAi(r?.data?.capabilities?.text ?? null); })
      .catch((err) => { swallowed('agents hub: ai capabilities', err); });
    return () => { live = false; };
  }, []);
  return ai;
}

/** Who pays for the AI, and whether what it reads leaves this AIMEAT. */
export function costWords(ai) {
  if (!ai?.on) return w('ideas.costKey', 'You pay for the AI with your own key.');
  return [
    ai.keySource === 'node' ? w('ideas.costNode', 'The people who run this AIMEAT pay for the AI.') : w('ideas.costKey', 'You pay for the AI with your own key.'),
    ai.leaves ? w('ideas.leaves', 'What it reads is sent to the AI\'s provider.') : '',
  ].filter(Boolean).join(' ');
}

/** What an idea needs before it works, for its tile. */
export function needsWords(idea, ai) {
  if (!idea.source) return w('start.needsBoth', 'Needs your own computer and an AI key.');
  return ai?.on && ai.keySource === 'node' ? w('ideas.needsNothing', 'Needs no computer of your own.')
    : w('ideas.needsKey', 'Needs no computer of your own. Needs an AI key.');
}

/**
 * @param {{ idea: any, ai: any, onDone: (scheduleId: string) => void, onCancel: () => void, navigate: (p: string) => void }} props
 */
export function ServerIdeaCard({ idea, ai, onDone, onCancel, navigate }) {
  const words = ideaWords(idea);
  const ready = ai ? !!ai.on : null;
  const [changing, setChanging] = useState(false);
  const [say, setSay] = useState(words.say);
  const [often, setOften] = useState('weekly');
  const [at, setAt] = useState('8.00');
  const [day, setDay] = useState('1');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const cron = cronOf(often, at, day);

  const start = async () => {
    if (busy || !say.trim()) return;
    setBusy(true); setProblem('');
    try {
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const out = await createSchedule({
        kind: 'ai', cron, ...(zone ? { timezone: zone } : {}), display_name: words.name, purpose: words.gets,
        prompt: say.trim(), input_sources: [idea.source], deliver: 'owner',
      });
      onDone(out?.data?.schedule?.id);
    } catch (err) { setProblem(err?.message || String(err)); setBusy(false); }
  };

  return html`
    <${Box} name=${words.name}
      doors=${html`
        ${ready === false
          ? html`<${Loud} control onClick=${() => navigate('/v1/profile?tab=ai')}>${w('ideas.addKey', 'Add an AI key')}<//>`
          : html`<${Loud} control disabled=${busy || !say.trim()} onClick=${start}>${busy ? w('ideas.starting', 'Starting…') : w('now.start', 'Start')}<//>`}
        ${changing ? null : html`<${Action} control disabled=${busy} onClick=${() => setChanging(true)}>${w('ideas.change', 'Change')}<//>`}
        <${Action} control disabled=${busy} onClick=${onCancel}>${w('routine.cancel', 'Cancel')}<//>`}>
      <${Stack} gap="medium" below="medium">
        <${Note} kind="lead">${words.gets}<//>
        <${Facts} rows=${[
          { k: w('ideas.when', 'When'), v: cadenceWords(cron) },
          { k: w('ideas.where', 'Where'), v: w('ideas.whereHere', 'In this AIMEAT. Your computer can be off.') },
          { k: w('ideas.reads', 'Reads'), v: w(`ideas.source.${idea.source}`, idea.source) },
          { k: w('ideas.result', 'Result'), v: w('ideas.resultWhere', 'To your notifications, and on this page') },
          { k: w('ideas.cost', 'Cost'), v: costWords(ai) },
        ]} />
        ${changing ? html`
          <${Fields}>
            <${WhenFields} often=${often} setOften=${setOften} at=${at} setAt=${setAt} day=${day} setDay=${setDay} />
            <${TextArea} label=${w('routine.what', 'Instructions')} value=${say} onInput=${setSay} grow />
          <//>` : null}
        ${ready === false ? html`<${Note} kind="message">${w('ideas.noKey', 'This needs an AI key, and you have none in use. Add one first, then come back to this idea.')}<//>` : null}
        ${problem ? html`<${Note} kind="message" error>${problem}<//>` : null}
      <//>
    <//>`;
}

export default ServerIdeaCard;
