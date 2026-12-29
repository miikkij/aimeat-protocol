/**
 * @file public/views/home/agent-new.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description "This is how it would work": the page between a person's sentence and an agent at
 *   work. It shows the agent before anything exists, and the person changes what they want and
 *   presses once.
 *
 *   THREE WAYS IN, ONE PAGE. From the home's field with a sentence (`say`), which the person's own
 *   model here turns into a draft; from a proposal that waits for them (`proposal`), written by
 *   their AI or an app; or with nothing, where the page asks for the sentence and offers examples
 *   from the node's list of ideas. All three end in the same four choices and the same press.
 *
 *   THE FOUR CHOICES are what the person decides: what it is called and does, when it works, how
 *   far it reaches, and on which machine. A machine is asked only when the person has more than
 *   one. "Always on" can be chosen only for a machine that says it keeps agents running.
 *
 *   WITHOUT A MODEL HERE the sentence is not lost: the page gives the same request as a text to
 *   copy into the person's own AI, which proposes the agent, and the proposal arrives on the home.
 *
 *   Composed from library components only; it has no sheet of its own.
 * @structure default AgentNewView({ navigate })
 * @usage routed at /v1/home?new-agent=1 by spa.html (optional say=<sentence>, proposal=<id>, and from a
 *   goal's proposal tag=<skill>&goal=<id>)
 * @version-history
 *   v1.19.1 — 2026-12-29 — An ordered computer that is being set up says so, and that the agent starts when it is ready.
 *   v1.19.0 — 2026-12-26 — In the new view a draft is first one card with "Change" and "Start"
 *     (agent-draft-card.js), and "Change" opens this form; `say` draws the page under the field that
 *     asked (views/agents-hub/hub-start.js). The current view opens on the form, as before.
 *   v1.18.0 — 2026-12-26 — Approving a proposal makes its schedule on the server; the page no longer
 *     makes one after the approval (services/schedule/proposal-schedule.ts).
 *   v1.17.1 — 2026-12-26 — A sentence in the address alone fills the box; the model writes the draft after
 *     a press (security review portion 81).
 *   v1.17.0 — 2026-12-20 — A waiting proposal whose permissions no crew runtime counted (`scope_check.checked`
 *     false) says so above the form, and names the tool permissions the proposing AI could not give
 *     (`scope_check.left_out`); approving sends the list the page showed (`seen_scopes`).
 *   v1.16.0 — 2026-12-20 — A waiting proposal whose crew definition no crew runtime checked
 *     (`def_check.checked` not true, services/agent/internal/proposal-def-check.ts) says so above the form.
 *   v1.15.1 — 2026-12-20 — A computer whose program runs no crew definitions (`runs_crews: false`)
 *     says so under its name in the computer choice, since nothing there would start the agent
 *     (machineHint; wish-linux-koneen-k-ytt-notto-toimii-ohjeilla-crewaimeat-oikeudet).
 *   v1.15.0 — 2026-12-12 — "Which days" has "Once a week" with its day, and a weekly cron from the
 *     draft or a proposal keeps its day (it read as every day before).
 *   v1.14.0 — 2026-12-12 — `embedded`: drawn inside the Agents page's working area with no frame and
 *     no way back of its own; a made agent opens there (`onDone`) and "Add a computer" stays there
 *     (canvas M1, the Agents page with no other page).
 *   v1.13.0 — 2026-12-02 — A waiting proposal shows what its approval would give (`holds`): on a store
 *     place one sentence for the place's default, what it asks beyond it, and the whole list one press
 *     away (decision-an-agent-proposal-shows-every-permission-the-agent-will-hold; Solo walk, A3).
 *   v1.12.1 — 2026-11-28 — The own-AI prompt copies under PromptCard's default words, common.copyForAi
 *     ("Copy the prompt for your AI"); it read common.copyPrompt.
 *   v1.12.0 — 2026-10-31 — A proposal that names its clock (`schedule`) opens on "On a clock" at that
 *     time, so the one press creates the agent and its schedule (v31 K47).
 *   v1.11.0 — 2026-10-31 — Signed out, "Sign in" opens the dialog on this page, so the person returns
 *     to the proposal the chat sent them to; it went to the front page (v31 K51).
 *   v1.10.0 — 2026-10-25 — From a goal's proposal (goal-new.js): `tag` is given to the new agent so it
 *     takes the goal's open work for that skill, and `goal` returns the person to the goal afterwards.
 *   v1.9.0 — 2026-10-14 — "Not sure what to ask? Start from an example": three examples from the
 *     node's list of ideas under the box and the ideas dialog behind "All ideas, also for apps"
 *     (ideas-dialog.js). An example only fills the box, and says when it works through an app; an
 *     example chosen on the home arrives as ?idea=<id>. The three ready definitions (Researcher,
 *     Writer and editor, Scheduled watch) are gone from this page: the examples cover them (Jouni,
 *     2026-10-14, wish-esimerkit-agenteista-ja-sovelluksista-kotiruudulle-mielikuvi).
 *   v1.8.3 — 2026-10-14 — While the model writes the agent, the page shows the spinner, as the
 *     agent's app page does; the line alone read as a page that had stopped.
 *   v1.8.2 — 2026-10-13 — The permissions shown before approval count the tool the page adds for
 *     a watched workspace whose space is written only through an app's tool (scopesFor is given
 *     the workspace's spaces).
 *   v1.8.1 — 2026-10-13 — An agent that works on a workspace's records joins the organism's agent
 *     list only where the organism admits listed agents alone (joinsAgentList). v1.6.0 listed it in
 *     every organism, and in one that admits every member's agent a listed agent reaches the
 *     shared area and no workspace: on aimeat.io that day such an agent read the record it was
 *     woken for and had every write into the workspace refused. Elsewhere it shows on the
 *     workspace's contracts and on its own Contracts tab, as before.
 *   v1.8.0 — 2026-10-13 — "Which model it uses", before the agent starts: the models the
 *     chosen computer reaches, and the person's pick, which goes with the approval so the first
 *     work already uses it. With no pick the page says the computer uses its own setting and that
 *     this can be a small model (Jouni, 2026-10-13; on aimeat.io
 *     that day a new agent's first work ran on gpt-oss-120b and saved three invented findings).
 *   v1.7.0 — 2026-10-13 — A draft or a proposal whose definition lets a browser open web sites
 *     (`browser_domains`) shows the sites before the person approves, with what the browser does
 *     not do (the October agents plan, P5; Jouni, 2026-10-13).
 *   v1.6.0 — 2026-10-12 — An agent that works on a workspace's records is added to the agents of
 *     that workspace's organism when it is approved (POST /v1/organisms/:id/agents), and the page
 *     says so before the person approves. The organism's Agents section then lists it (Jouni,
 *     2026-10-12), and an organism that
 *     admits only listed agents lets it read the workspace, which it refused before without
 *     anyone seeing why.
 *   v1.5.1 — 2026-10-12 — The names of the watched workspace's spaces go into the agent's tasks
 *     when it is made (services/agent-draft-known.js withSpaceNote). In the production run of
 *     2026-10-12 an agent wrote its answers into the space it watched, because its definition
 *     named no space.
 *   v1.5.0 — 2026-10-12 — Under the watched spaces, the tick "Also work on the records that are
 *     already there" (Jouni, 2026-10-12), offered
 *     when the computer's agent program names `record_backfill`. What a computer's agent program
 *     can do is read from the computer's own row first (`features` of GET /v1/home/agents, which
 *     the connector presents when it connects), so a computer with no agent on it can be chosen
 *     for such an agent; a computer that never said is answered by one of its agents, as before.
 *   v1.4.0 — 2026-10-12 — A fifth answer to "When it works": when something new arrives in a
 *     workspace. The person chooses the workspace and the spaces in it (agent-watch-parts.js); the
 *     definition then names them in `record_spaces` and listens for records, and the agent is
 *     stated on that workspace when it is approved. Offered only when a connected agent on the
 *     chosen computer says its agent program does this (`features` of GET /crew/menu). A stored
 *     proposal whose definition names such spaces shows them and is stated on its workspaces the
 *     same way (wish-sopimuspohjainen-agentti-kodista-luonnos-ehdottaa-sit-ja-koh).
 *   v1.3.0 — 2026-10-12 — Before the person approves, two rows say which of their apps' tools the
 *     agent uses and which of their workspaces it reads or writes: the ones the definition names,
 *     by a tool's sku and a workspace's id (services/agent-draft-known.js). The draft is written
 *     with the person's apps, their tools and their workspaces given to the model. The row "What
 *     it reaches" lists the permissions the agent is proposed with (scopesFor)
 *     (wish-kodin-agenttiluonnos-tuntee-ty-kalujen-kuvaukset-omistajan-s).
 *   v1.2.1 — 2026-10-11 — "Where does its work go?" is WorkplaceChoice (agent-ties-parts.js): a
 *     grouped drop-down on an account with many workspaces, and names decoded for display.
 *   v1.2.0 — 2026-10-11 — The row "What it offers": the offer the agent's definition carries, which
 *     shows on the Offerings page once the agent has started.
 *   v1.1.0 — 2026-10-11 — One choice about the agent's results, "Where does its work go?": its own
 *     memory, or a workspace of an organism the person is in. Shown only when there is a workspace.
 *   2026-10-11 — The word a person reads for a connector is "computer" (laptop, server, cloud, AIMEAT instance), never "machine" (Jouni, 2026-10-11).
 *   v1.0.0 — 2026-10-10 — Initial (wish-agentit-home-ruudusta-kuvaile-tilaa-ja-valitse-kone).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback, useRef } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t, tOr } from '/js/i18n.js';
import { apiGet, apiPost, apiPatch } from '/js/api.js';
import { useSession } from '/js/use-session.js';
import { openSignIn } from '/js/services/auth.js';
import { swallowed } from '/js/swallowed.js';
import { areaLine, scopeSentence } from '/js/consent-vocab.js';
import { ChooserFold } from '/components/Chooser.js';
import { PageFrame } from '/components/PageFrame.js';
import { PageIntro } from '/components/PageIntro.js';
import { BackLink } from '/components/BackLink.js';
import { Spinner } from '/components/Spinner.js';
import { Note } from '/components/Note.js';
import { Fields, FormActions } from '/components/Field.js';
import { TextField, TextArea } from '/components/TextField.js';
import { Choice } from '/components/Choice.js';
import { Select } from '/components/Select.js';
import { Facts, FactLine } from '/components/Facts.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { PromptCard } from '/components/PromptCard.js';
import { Stack } from '/components/Layout.js';
import { SubHeading } from '/components/SubHeading.js';
import { cronWords, timeOfCron } from '/js/cron-words.js';
import { useHomeView } from '/js/home-view.js';
import { AgentDraftCard } from './agent-draft-card.js';
import {
  draftAgent, ownAiRequest, cronFor, daysOfCron, startAgent, approveProposal, runtimeMenu, readHomeAgents, offerShown, scopesFor,
} from '/js/services/agent-draft.js';
import { namedIn, recordSpacesOf, RECORDS_FEATURE, BACKFILL_FEATURE, llmChoiceOf, joinsAgentList } from '/js/services/agent-draft-known.js';
import { decodeEntities } from '/js/utils.js';
import { readTieChoices, setWorkplace } from '/js/services/agent-ties.js';
import { takePressed } from '/js/services/pressed-sentence.js';
import { activateEngagement, attachAgent, getOrganism } from '/js/services/organisms.js';
import { WorkplaceChoice } from '/views/home/agent-ties-parts.js';
import { WatchChoice, WatchedFacts } from '/views/home/agent-watch-parts.js';
import { machineName, settingUp } from '/views/home/agents-band.js';
import { Card, CardGrid } from '/components/Card.js';
import { useHomeIdeas, STRIP_IDEAS } from './ideas-data.js';
import { IdeasDialog } from './ideas-dialog.js';

const tr = (key, fallback) => { const v = t(key); return v && v !== key ? v : fallback; };
const n = (key, fallback) => tr('home.agentNew.' + key, fallback);

/**
 * One computer's line under its name: whether it is connected, and, for a computer whose program
 * runs no crew definitions (`runs_crews` of GET /v1/home/agents), that nothing on it starts this agent.
 */
function machineHint(c) {
  if (c.runs_crews === false) return n('machineNoCrews', 'This computer has reported no crew runtime, so the agent does not start on it. Choose a computer that runs crewaimeat.');
  if (settingUp(c)) return n('machineSettingUp', 'Being set up. The agent is made now and starts when this computer is ready.');
  return c.online ? n('machineOn', 'Connected.') : n('machineOff', 'Not connected. The agent is made now and starts when this computer connects again.');
}

/**
 * What a waiting proposal's agent will be able to do, said before the press. On a store place the
 * approval gives the place's default for agents, so the page says that in one sentence, names what the
 * proposal asks beyond it, and lists every permission one press away (Jouni, 2026-12-02,
 * decision-an-agent-proposal-shows-every-permission-the-agent-will-hold). Elsewhere the areas line.
 * @param {{ place_default?: boolean, beyond_place?: string[] }} proposal
 * @param {string[]} scopes what the approval would give (`holds`)
 */
function proposalReach(proposal, scopes) {
  if (!proposal.place_default) return areaLine(scopes, t);
  const beyond = Array.isArray(proposal.beyond_place) ? proposal.beyond_place : [];
  return html`
    <${FactLine}>${n('reachPlace', 'Every tool of this AIMEAT, so its work does not stop at a missing permission. It cannot pay, read your secrets, share your data, change permissions, send in your name or delete anything for good.')}<//>
    ${beyond.length > 0 && html`<${FactLine} subTone="notice" sub=${beyond.map((s) => scopeSentence(s, t)).join(' ')}>${n('reachBeyond', 'Additional permissions in this proposal:')}<//>`}
    <${ChooserFold} summary=${n('reachAll', 'All permissions ({n})').replace('{n}', String(scopes.length))}>
      ${scopes.map((s) => html`<${FactLine} key=${s}>${scopeSentence(s, t)}<//>`)}
    <//>`;
}

const NAME_SHAPE = /^[a-z][a-z0-9-]{1,38}[a-z0-9]$/;
const HOME = '/v1/home';

/** When a stored proposal's agent would work, read from what it carries. A clock (`schedule`) is read where the proposal loads. */
function whenOfProposal(p) {
  if (p?.run_mode === 'resident') return 'always';
  if (recordSpacesOf(p?.crew_def).length > 0) return 'records';
  const hears = p?.crew_def?.listen_for;
  return Array.isArray(hears) && hears.some((x) => x === 'messages' || x === 'dms') ? 'talk' : 'ask';
}

/** A draft-shaped view of a stored proposal, so one form shows both. */
function draftOfProposal(p) {
  return { name: p.name, displayName: p.display_name || p.name, purpose: p.purpose || '', does: [], reach: null, crewDef: p.crew_def ?? null };
}

/** The frame of the page when it is drawn inside the Agents page's working area: no column of its own. */
function EmbeddedFrame({ loading, children }) {
  return loading ? html`<${Spinner} />` : html`<${Stack} gap="medium">${children}<//>`;
}

/** The words over the draft where the sentence's own field is just above: a line, no page heading. */
function UnderField({ sub }) {
  return html`<${Note} kind="hint">${sub}<//>`;
}

/**
 * @param {{ navigate: (p: string) => void, embedded?: boolean, onDone?: (name: string) => void, onBack?: () => void, say?: string }} props
 * `embedded`: drawn inside the Agents page (views/agents-hub/agents-page.js), so it has no frame and no way
 * back of its own, and a made agent opens there (`onDone`).
 * `say`: the sentence, given by the field it stands under (views/agents-hub/hub-start.js), so it draws
 * no heading of its own and leaves asking to that field.
 */
export default function AgentNewView({ navigate, embedded, onDone, onBack, say }) {
  const Frame = embedded ? EmbeddedFrame : PageFrame;
  const Intro = say ? UnderField : PageIntro;
  const session = useSession();
  const query = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '');
  const proposalId = say ? '' : query.get('proposal') || '';
  const said = say || query.get('say') || '';
  // The new view shows a drafted agent as one card first; "Change" opens the form with the same draft.
  // A proposal opens on the form, which lists every permission it would give.
  const asCard = useHomeView(session?.owner) === 'focus' && !proposalId;
  const [whole, setWhole] = useState(false);
  // An example chosen on the home arrives as ?idea=<id> and fills the box, nothing more.
  const ideaId = query.get('idea') || '';
  // From a goal's proposal (goal-new.js): the skill tag the goal's open work asks for, given to the
  // agent when it is made so it takes that work, and the goal to return to.
  const goalTag = (query.get('tag') || '').trim().toLowerCase().slice(0, 64);
  const goalId = query.get('goal') || '';
  const ideas = useHomeIdeas();

  const [home, setHome] = useState(null);
  const [proposal, setProposal] = useState(null);
  const [draft, setDraft] = useState(null);
  const [sentence, setSentence] = useState(said);
  const [ideasOpen, setIdeasOpen] = useState(false);
  const [picked, setPicked] = useState(null);
  const takeIdea = (idea) => { setSentence(idea.say); setPicked(idea); };
  // The example named in the address, once the node's list has been read; never over a sentence.
  useEffect(() => {
    const idea = ideaId && ideas?.agents.find((i) => i.id === ideaId);
    if (idea && !said) takeIdea(idea);
  }, [ideas, ideaId, said]);
  // ask: the sentence or a ready definition · drafting: the model writes · form: the choices ·
  // ownAi: no model here, the request to copy · gone: the proposal is not waiting any more
  // The draft uses the person's AI allowance, so an address with a sentence only fills the box.
  const [pressed] = useState(() => !!said && takePressed(said));
  const [phase, setPhase] = useState(proposalId ? 'loading' : pressed ? 'drafting' : 'ask');
  const [problem, setProblem] = useState('');
  const [when, setWhen] = useState('ask');
  const [days, setDays] = useState('weekdays');
  const [day, setDay] = useState('1');
  const [clock, setClock] = useState('07:00');
  /** Days and, for a weekly cron, its day, from a cron the draft or the proposal carries. */
  const takeDays = (cron) => { const d = daysOfCron(cron); setDays(d.days); setDay(d.day); };
  const [machine, setMachine] = useState('');
  const [places, setPlaces] = useState([]);
  const [place, setPlace] = useState('own');
  const [busy, setBusy] = useState(false);
  // The person's apps with their tools, and their workspaces: given to the model that writes the
  // draft, and read against the definition for the two rows that name what the agent uses.
  const [known, setKnown] = useState({ apps: [], places: [] });
  const knownRead = useRef(null);
  // What the chosen computer's agent program offers: its tools, and what it says it honours beyond
  // them. Asked from a connected agent on that computer; nobody to ask means no feature.
  const [features, setFeatures] = useState([]);
  const menuRead = useRef(null);
  // The models the chosen computer reaches, as an agent on it says, and the person's pick among
  // them ('model:<label>', or '' for none: the computer then uses the model in its own settings).
  const [llm, setLlm] = useState({ profiles: [], models: [] });
  const [model, setModel] = useState('');
  // For an agent that works when something new arrives in a workspace: the workspace it watches
  // ('<organism id>/<workspace id>') and the namespaces of the spaces the person ticked.
  const [watchPlace, setWatchPlace] = useState('');
  const [watched, setWatched] = useState([]);
  // The record spaces of that workspace, by name: written into the agent's tasks, so it knows
  // which space it watches and where a result can go.
  const [watchSpaces, setWatchSpaces] = useState([]);
  // Whether it also works on the records that are already in those spaces. Off unless the person ticks it.
  const [backfill, setBackfill] = useState(false);

  const goHome = useCallback((e) => { e?.preventDefault?.(); if (embedded && onBack) onBack(); else navigate(HOME); }, [navigate, embedded, onBack]);

  // The machines, and with them the default choice: the proposal's own, else the only one, else
  // the first that is connected.
  useEffect(() => {
    if (!session) return;
    readHomeAgents(20).then((data) => {
      setHome(data);
      const list = data?.connectors ?? [];
      setMachine((cur) => cur || (list.length === 1 ? list[0].id : (list.find((c) => c.online)?.id ?? '')));
    }).catch((err) => { swallowed('agent-new: machines', err); setHome({ connectors: [], workers: [] }); });
    // The workspaces the agent's work could be shared with, and the person's apps with their
    // tools. None read means the choice is not shown and the draft is written without them.
    knownRead.current = readTieChoices({ tools: true })
      .then((c) => { setPlaces(c.places ?? []); setKnown(c); return c; })
      .catch((err) => { swallowed('agent-new: places and apps', err); return { apps: [], places: [] }; });
  }, [session]);

  // A proposal that waits: read it whole, because the home's list carries only its name and purpose.
  useEffect(() => {
    if (!session || !proposalId) return;
    apiGet('/v1/agents/v2/agent-proposals').then((resp) => {
      const p = (resp?.data?.proposals ?? []).find((x) => x.id === proposalId && x.state === 'proposed');
      if (!p) { setPhase('gone'); return; }
      setProposal(p);
      setDraft(draftOfProposal(p));
      setWhen(whenOfProposal(p));
      // A proposal that names its clock opens on it, so one press starts the agent on that clock
      // (v31 K47: the chat asked the buyer to come back and say "continue" for the schedule).
      const at = p.schedule ? timeOfCron(p.schedule) : null;
      if (at) {
        setWhen('clock');
        setClock(at);
        takeDays(p.schedule);
      }
      if (p.install_id) setMachine(p.install_id);
      setPhase('form');
    }).catch((err) => { setProblem(err?.message || String(err)); setPhase('gone'); });
  }, [session, proposalId]);

  // The runtime's menu, read again when the person chooses another computer: an agent on the
  // chosen computer answers first, because that computer's agent program is the one that will run
  // the new agent. With no connected agent there, any connected agent of the person gives the tool
  // list, and no feature is taken from it.
  //
  // WHAT THE COMPUTER SAID ITSELF COMES FIRST. A computer whose agent program names its features
  // when it connects carries them on its own row (`features` of GET /v1/home/agents), also while it
  // is away and when it has no agent yet. Only a computer that never said is answered by one of
  // its agents.
  useEffect(() => {
    if (!home) return;
    const online = (home.workers ?? []).filter((x) => x.has_key && x.connector?.online);
    const here = online.filter((x) => x.connector?.id === machine).map((x) => x.name);
    const names = here.length ? here : online.map((x) => x.name);
    const said = (home.connectors ?? []).find((c) => c.id === machine)?.features;
    let live = true;
    menuRead.current = runtimeMenu(names).then((menu) => {
      const offered = Array.isArray(said) ? said : here.length ? menu.features : [];
      if (live) {
        setFeatures(offered);
        // Only an agent on the chosen computer can say which models that computer reaches.
        setLlm(here.length ? menu.llm : { profiles: [], models: [] });
      }
      return { tools: menu.tools, features: offered };
    });
    return () => { live = false; };
  }, [home, machine]);

  // A pick belongs to the computer it was made for: another computer reaches other models.
  useEffect(() => { setModel(''); }, [machine]);

  const takeDraft = useCallback((d) => {
    setDraft(d);
    setWhen(d.when || 'ask');
    if (d.watch) setWatchPlace(`${d.watch.organism_id}/${d.watch.workspace_id}`);
    const at = timeOfCron(d.cron);
    if (at) setClock(at);
    if (d.cron) takeDays(d.cron);
    setPhase('form');
  }, []);

  const write = useCallback(async (text) => {
    const wanted = String(text || '').trim();
    if (wanted.length < 10) { setProblem(n('tooShort', 'Say a little more: what should the agent do, and with what?')); return; }
    setProblem('');
    setPhase('drafting');
    try {
      const [menu, about] = await Promise.all([menuRead.current ?? runtimeMenu([]), knownRead.current ?? Promise.resolve(undefined)]);
      takeDraft(await draftAgent(wanted, { tools: menu.tools, known: about, features: menu.features }));
    } catch (err) {
      // The model answered with something that is not an agent: the person can say it another way.
      if (err?.code === 'NO_JSON' || err?.code === 'BAD_DRAFT') {
        setProblem(n('badDraft', 'The model did not return an agent that could run. Try again, say it another way, or start from a ready one.'));
        setPhase('ask');
      } else {
        // No model here, its budget is spent, or its provider did not answer: the person's own AI
        // can do the same from the request. A provider's error text says nothing a person can act on.
        swallowed('agent-new: draft', err);
        setPhase('ownAi');
      }
    }
  }, [takeDraft]);

  // Arriving from a press with a sentence: write the draft once the machines are known (the tool list
  // is read from one of the person's connected agents).
  const [started, setStarted] = useState(false);
  useEffect(() => {
    if (!pressed || started || !home || proposalId) return;
    setStarted(true);
    write(said);
  }, [said, pressed, started, home, proposalId, write]);

  const machines = home?.connectors ?? [];
  const chosen = machines.find((c) => c.id === machine) ?? null;
  const residentHere = !!chosen && (chosen.run_modes ?? []).includes('resident');
  // A workspace's records can start the new agent when the chosen computer's agent program says
  // so. A stored proposal is approved as written: it works on records when its definition names
  // the spaces, and the page cannot add them to it.
  const proposalWatches = recordSpacesOf(proposal?.crew_def);
  const canWatch = proposal ? proposalWatches.length > 0 : features.includes(RECORDS_FEATURE) && places.length > 0;
  const canBackfill = !proposal && canWatch && features.includes(BACKFILL_FEATURE);
  const set = (key) => (value) => setDraft((d) => ({ ...d, [key]: value }));

  const start = async () => {
    if (!draft || busy) return;
    const name = String(draft.name || '').trim();
    if (!NAME_SHAPE.test(name)) { setProblem(n('badName', 'The short name is 3 to 40 lowercase letters, digits and hyphens, and starts with a letter.')); return; }
    if (String(draft.purpose || '').trim().length < 10) { setProblem(n('badPurpose', 'Say in one sentence what the agent is for.')); return; }
    const cron = when === 'clock' ? cronFor(days, clock, day) : '';
    if (when === 'clock' && !cron) { setProblem(n('badTime', 'Give the time as hours and minutes, for example 07:00.')); return; }
    // What an agent that works on a workspace's records watches. A proposal names it in its own
    // definition; for a draft it is the workspace and the spaces the person chose here.
    const slashAt = watchPlace.indexOf('/');
    const watch = when === 'records' && !proposal
      ? {
        organism_id: watchPlace.slice(0, Math.max(slashAt, 0)), workspace_id: watchPlace.slice(slashAt + 1), spaces: watched, backfill: backfill && canBackfill,
        workspace_name: decodeEntities(places.find((pl) => `${pl.organism_id}/${pl.workspace_id}` === watchPlace)?.workspace_name ?? ''), all: watchSpaces,
      }
      : null;
    if (watch && !canWatch) { setProblem(n('badWatchComputer', 'The computer you chose cannot start an agent from a workspace. Choose another computer, or another answer to "Trigger".')); return; }
    if (watch && (!watch.organism_id || !watch.workspace_id)) { setProblem(n('badWatchPlace', 'Choose the workspace the agent watches.')); return; }
    if (watch && watch.spaces.length === 0) { setProblem(n('badWatchSpaces', 'Choose at least one space of the workspace for the agent to watch.')); return; }
    setProblem('');
    setBusy(true);
    try {
      const choice = { when, cron, connector: machine || undefined, watch, llm: llmChoiceOf(model, llm) || undefined };
      const made = { ...draft, name, purpose: draft.purpose.trim(), displayName: String(draft.displayName || '').trim() || name };
      // The list this page showed goes with the press, so a word the proposal gained since is refused, not given.
      const out = proposal
        ? await approveProposal(proposal.id, { ...choice, seenScopes: proposal.holds ?? proposal.scopes ?? [] })
        : await startAgent(made, choice);
      const state = out?.attached ? 'running' : out?.waiting_for_connector ? 'waiting' : 'made';
      // Where its work goes, when the person named a workspace. The agent is made either way: a
      // place that could not be saved is logged, and the agent's page shows the place it has.
      if (place !== 'own') {
        const slash = place.indexOf('/');
        await setWorkplace(name, place.slice(0, slash), place.slice(slash + 1))
          .catch((err) => swallowed('agent-new: workplace', err));
      }
      // An agent that works on a workspace's records is stated on that workspace, once per
      // workspace: it then shows among the workspace's agents and on its own Contracts tab, where
      // it can be taken off. The agent is made either way, and its runtime works on a workspace
      // that has no such statement, so one that could not be saved is logged.
      if (when === 'records') {
        const spaces = watch
          ? [{ organism_id: watch.organism_id, ws: watch.workspace_id }]
          : recordSpacesOf(proposal?.crew_def);
        const seen = new Set();
        for (const s of spaces) {
          const key = `${s.organism_id}/${s.ws}`;
          if (seen.has(key)) continue;
          seen.add(key);
          await activateEngagement(s.organism_id, s.ws, name).catch((err) => swallowed('agent-new: engagement', err));
        }
        // Where the organism admits only the agents on its list, the agent joins that list: the
        // node would otherwise send it no record and say nothing, and the agent would never work.
        // The person approving in person is who may add their own agent, and one that is already
        // there answers 409, which is the state wanted. In an organism that admits every member's
        // agent it must stay OFF the list: a listed agent there reaches the shared area and no
        // workspace, so it could not write into the workspace it watches (joinsAgentList).
        const gaii = out?.agent?.gaii;
        for (const organismId of new Set(spaces.map((s) => s.organism_id))) {
          if (!gaii) continue;
          const organism = await getOrganism(organismId).then((r) => r?.data?.organism ?? null)
            .catch((err) => { swallowed('agent-new: read the organism', err); return null; });
          if (joinsAgentList(organism)) await attachAgent(organismId, gaii).catch((err) => swallowed('agent-new: attach to the organism', err));
        }
      }
      if (goalTag) {
        // The goal's open work asks for this skill; with the tag the new agent may take it.
        await apiPatch(`/v1/agents/${encodeURIComponent(name)}/tags`, { tags: [goalTag] })
          .catch((err) => swallowed('agent-new: the goal\'s tag', err));
      }
      if (goalId) { navigate(`${HOME}?goal=${encodeURIComponent(goalId)}`); return; }
      if (embedded && onDone) { onDone(name); return; }
      navigate(`${HOME}?agent=${encodeURIComponent(name)}&started=${state}${out?.schedule_problem ? '&schedule=failed' : ''}`);
    } catch (err) {
      setProblem(err?.message || String(err));
      setBusy(false);
    }
  };

  const decline = async () => {
    if (!proposal || busy) return;
    setBusy(true);
    try {
      await apiPost(`/v1/agents/v2/agent-proposals/${encodeURIComponent(proposal.id)}/decline`, {});
      if (embedded && onBack) onBack(); else navigate(HOME);
    } catch (err) { setProblem(err?.message || String(err)); setBusy(false); }
  };

  if (!session) {
    return html`
      <${Frame} width="narrow">
        <${PageIntro} title=${n('title', 'This is how it would work')} sub=${tr('home.signInDesc', 'Sign in to see where you left off.')} />
        ${/* The dialog opens on this page, so the person comes back to the proposal they were sent to
              (v31 K51); the front page lost it. Without the auth library, the front page still. */''}
        <${FormActions}><${Loud} onClick=${() => openSignIn(navigate)}>${tr('home.signIn', 'Sign in')}<//><//>
      <//>`;
  }

  const back = embedded ? null : html`<${BackLink} href=${HOME} onClick=${goHome}>↩ ${tr('home.history.back', 'Back to your home')}<//>`;

  if (phase === 'loading' || (phase !== 'gone' && !home)) {
    return html`<${Frame} width="narrow" loading=${true}><${Spinner} /><//>`;
  }

  if (phase === 'gone') {
    return html`
      <${Frame} width="narrow">
        ${back}
        <${PageIntro} title=${n('goneTitle', 'Proposal already handled')}
          sub=${problem || n('goneSub', 'It was approved or declined already. Your agents are on your home.')} />
      <//>`;
  }

  if (phase === 'drafting') {
    return html`
      <${Frame} width="narrow">
        ${back}
        ${say ? null : html`<${PageIntro} title=${n('title', 'This is how it would work')}
          sub=${n('asked', 'You asked: "{sentence}"').replace('{sentence}', sentence.trim())} />`}
        <${Spinner} text=${n('writing', 'Your AI model is writing the agent. This takes a moment.')} />
      <//>`;
  }

  if (phase === 'ownAi') {
    return html`
      <${Frame} width="narrow">
        ${back}
        <${Intro} title=${n('ownAiTitle', 'Create the agent with your own AI')}
          sub=${n('ownAiSub', 'No AI model answers on this AIMEAT right now, so the agent is written by the AI you already use. Copy this to it. Its proposal arrives on your home, and you approve it there.')} />
        <${PromptCard} label=${n('ownAiLabel', 'What to say to your AI')} prompt=${ownAiRequest(sentence.trim(), chosen && machines.length > 1 ? machineName(chosen) : '')}
          loud copiedLabel=${tr('common.copied', 'Copied')} />
        <${FormActions}>
          <${Action} onClick=${() => setPhase('ask')}>${tOr('home.ideas.startExample', 'Examples')}<//>
        <//>
      <//>`;
  }

  // The field above asks again; here stands only why the sentence gave no agent.
  if (phase === 'ask' && say) return html`<${Note} kind="message" error>${problem}<//>`;

  if (phase === 'ask') {
    return html`
      <${Frame} width="narrow">
        ${back}
        <${PageIntro} title=${n('askTitle', 'A new agent')}
          sub=${n('askSub', 'Say in one sentence what you want it to do. You see the agent before anything is made.')} />
        <${Fields}>
          <${TextArea} label=${tr('home.agents.askLabel', 'What should the agent do?')} rows=${3}
            placeholder=${tr('home.agents.askPlaceholder', 'For example: gather the industry news every weekday morning and write a summary')}
            value=${sentence} onInput=${setSentence} onSend=${() => write(sentence)} />
          ${picked?.app && html`<${Note} kind="message">${tOr('home.ideas.needsApp', 'This example works through the app')} ${picked.app}. ${tOr('home.ideas.needsAppTail', 'Open the app once first, so the agent finds its workspace.')}<//>`}
          ${problem && html`<${Note} kind="message" error>${problem}<//>`}
          <${FormActions}>
            <${Loud} control onClick=${() => write(sentence)}>${n('show', 'Show the agent')}<//>
          <//>
        <//>
        <${SubHeading} level=${2} desc=${tOr('home.ideas.stripDesc', 'Agents other people made from one sentence. Choose one, change the words, and see the agent before anything is made.')}>
          ${tOr('home.ideas.stripTitle', 'Examples')}
        <//>
        ${!ideas ? html`<${Spinner} />` : html`<${CardGrid} cols="three">
          ${ideas.agents.filter((i) => STRIP_IDEAS.includes(i.id)).map((idea) => html`<${Card} key=${idea.id} tone="framed"
            kicker=${idea.app ? tOr('home.ideas.uses', 'Uses') + ' ' + idea.app : tOr('home.ideas.noApp', 'Needs no app')}
            name=${idea.name} text=${idea.gets} clamp
            onOpen=${() => takeIdea(idea)}
            openLabel=${tOr('home.ideas.useThis', 'Use')} />`)}
        <//>`}
        <${Actions} apart>
          <${Action} onClick=${() => setIdeasOpen(true)}>${tOr('home.ideas.all', 'All ideas, also for apps')} →<//>
        <//>
        <${IdeasDialog} open=${ideasOpen} onClose=${() => setIdeasOpen(false)} tab="agents" onPick=${takeIdea} />
      <//>`;
  }

  // ── The form: the agent, and the person's four choices ──
  // The spaces of the watched workspace go in as well: a space written only through an app's
  // tool gives the agent that tool, and the tool asks a permission the person must see here.
  // A waiting proposal says what its approval would give (`holds`, the place's default included), not
  // only what the proposer asked: the Solo walk's buyer read three things and started an agent holding
  // about 25 (decision of 2026-12-02). A node without the field shows the asked list, as before.
  const scopes = proposal ? (proposal.holds ?? proposal.scopes ?? []) : scopesFor(draft, { when, watch: { all: watchSpaces } });
  // The offer in the definition: the draft's own, or the one the proposer wrote.
  const offered = offerShown(draft.crewDef ?? proposal?.crew_def);
  // The person's apps and workspaces the definition names, for a draft and a proposal alike.
  const definition = draft.crewDef ?? proposal?.crew_def;
  const named = namedIn(definition, known);
  // The hostnames the definition lets its browser open; a definition without a browser names none.
  const browserSites = (Array.isArray(definition?.browser_domains) ? definition.browser_domains : []).filter((h) => typeof h === 'string' && h);
  const writes = (proposal ? scopes.some((s) => s === '*' || s === 'organism:write' || s === 'organism:*') : draft.reach !== 'readonly')
    && (definition?.agents ?? []).some((m) => Array.isArray(m?.tools) && m.tools.includes('workspace_write'));
  const whenOptions = [
    { value: 'ask', label: tr('home.agents.when.ask', 'On request'), hint: n('whenAskHint', 'You give it a task when you need one. Otherwise it does nothing.') },
    { value: 'clock', label: tr('home.agents.when.clock', 'On a schedule'), hint: n('whenClockHint', 'It gets the same task at the times you set.') },
    { value: 'talk', label: tr('home.agents.when.talk', 'On a new message'), hint: n('whenTalkHint', 'It answers a message within seconds, at any hour.') },
    {
      value: 'always', label: tr('home.agents.when.always', 'Always on'), disabled: !residentHere,
      hint: residentHere
        ? n('whenAlwaysHint', 'It stays running the whole time. For an agent that follows something without a break.')
        : n('whenAlwaysOff', 'This computer starts an agent when work arrives and does not keep one running.'),
    },
    {
      value: 'records', label: tr('home.agents.when.records', 'When something new arrives in a workspace'), disabled: !canWatch,
      hint: canWatch
        ? (proposal
          ? n('whenRecordsHintProposal', 'It gets a task each time a record is published in the workspace spaces that the proposal names.')
          : n('whenRecordsHint', 'It gets a task each time a record is published in the spaces of a workspace that you choose.'))
        : proposal
          ? n('whenRecordsOffProposal', 'This proposal names no workspace space to watch.')
          : places.length === 0
            ? n('whenRecordsOffPlaces', 'You are not in a shared place that has a workspace yet.')
            : n('whenRecordsOff', 'The agent program on this computer does not do this yet, or no agent on this computer is connected to say that it does.'),
    },
  ];
  // Every choice a stored proposal carries, its clock included since 2026-10-31, is shown as it was
  // proposed; the person's sentence is shown only for a draft written from one.
  const fromSentence = !proposal && !draft.template;

  // The card, when the draft leaves the person nothing to choose first: a workspace to watch, an hour
  // that cannot be read, "always on" where the computer cannot, or several computers and none picked.
  const cron = when === 'clock' ? cronFor(days, clock, day) : '';
  const settled = when !== 'records' && (when !== 'clock' || !!cron) && (when !== 'always' || residentHere) && (!!chosen || machines.length === 0);
  if (asCard && !whole && settled) {
    const whenLabel = whenOptions.find((o) => o.value === when)?.label ?? '';
    return html`
      <${Frame} width="narrow">
        ${back}
        ${say ? null : html`<${PageIntro} title=${n('title', 'This is how it would work')}
          sub=${sentence.trim() ? n('asked', 'You asked: "{sentence}"').replace('{sentence}', sentence.trim()) : undefined} />`}
        <${AgentDraftCard} draft=${draft} when=${cron ? cronWords(cron) : whenLabel} busy=${busy} problem=${problem}
          place=${chosen ? { v: machineName(chosen), sub: machineHint(chosen) } : { v: tr('agentsHub.panel.noComputer', 'No computer yet'), sub: n('noMachine', 'You can start it now: it is made, and it begins working when a computer is connected.') }}
          reach=${areaLine(scopes, t)}
          uses=${[...named.apps.map((a) => decodeEntities(a.name)), ...named.places.map((pl) => decodeEntities(pl.workspace_name))]}
          sites=${browserSites} model=${n('modelComputer', 'The computer\'s default model')}
          notes=${machines.length === 0 ? html`<${Action} tone="more" href="/v1/home?agents=1&view=computers&pc=add">${tr('home.agents.noMachineDoor', 'Add a computer →')}<//>` : null}
          onChange=${() => setWhole(true)} onStart=${start} onCancel=${goHome} />
      <//>`;
  }

  return html`
    <${Frame} width="narrow">
      ${back}
      <${Intro} title=${n('title', 'This is how it would work')}
        sub=${proposal
          ? n('fromProposal', 'Nothing has been made yet. Read the proposal, choose, and start it.')
          : n('fromDraft', 'The agent has not been created yet. Read the proposal, change it if you need to, and start the agent.')} />

      ${/* A definition no agent program checked is not a clean one: said before the press, so the
            person does not approve an agent whose first run refuses it (crewfive recommendation 07). */''}
      ${proposal?.crew_def && proposal.def_check?.checked !== true && html`
        <${Note} kind="state" tone="attention">${proposal.def_check?.reason === 'runtime_failed'
          ? n('defNoAnswer', 'The crew runtime asked to check this proposal\'s crew definition did not answer, so nothing checked it, and its first run may fail. To have it checked, make sure crewaimeat runs on that computer and ask your AI to propose this agent again.')
          : n('defNotChecked', 'No crew runtime on your computers checked this proposal\'s crew definition, so its first run may fail. To have it checked, start crewaimeat on one of your computers and ask your AI to propose this agent again.')}<//>`}

      ${/* The permissions this agent's tools need come from the crew runtime that counted them (crewfive
            recommendation 05). Not counted, the list holds only what every crew agent needs; counted, a
            word the proposing AI could not give is named, for the person to give after approving. */''}
      ${proposal?.crew_def && proposal.scope_check?.checked === false && html`
        <${Note} kind="state" tone="attention">${n('scopesNotCounted', 'No crew runtime on your computers counted which permissions this agent\'s tools need, so the list below holds only what every crew agent needs, and a tool may be refused when it runs. To have them counted, start an up-to-date crewaimeat on one of your computers and ask your AI to propose this agent again.')}<//>`}
      ${proposal?.scope_check?.left_out?.length > 0 && html`
        <${Note} kind="state" tone="attention">${n('scopesLeftOut', 'This agent\'s tools also need these permissions, which the AI that proposed it could not give: {areas}. You can give them on the agent\'s page after you approve it.')
          .replace('{areas}', areaLine(proposal.scope_check.left_out, t))}<//>`}

      ${fromSentence && sentence.trim() && html`
        <${Note} kind="lead">${n('asked', 'You asked: "{sentence}"').replace('{sentence}', sentence.trim())}<//>`}

      <${Fields}>
        <${TextField} label=${n('displayName', 'Name')} value=${draft.displayName} onInput=${set('displayName')}
          placeholder=${n('displayNamePlaceholder', 'Morning news')} disabled=${!!proposal} />
        <${TextField} code label=${n('name', 'Short name')} hint=${n('nameHint', 'Lowercase letters, digits and hyphens. It is the agent\'s address and cannot be changed later.')}
          value=${draft.name} onInput=${(v) => set('name')(String(v).toLowerCase())} placeholder="morning-news" disabled=${!!proposal} />
        <${TextArea} label=${n('purpose', 'What it is for')} rows=${3} value=${draft.purpose} onInput=${set('purpose')}
          placeholder=${n('purposePlaceholder', 'One sentence: what it does, and with what.')} disabled=${!!proposal} />

        ${(draft.does ?? []).length > 0 && html`
          <${Facts} wide rows=${[{ k: n('does', 'What it does'), v: draft.does.map((line, i) => html`<${FactLine} key=${i}>${line}<//>`) }]} />`}

        <${Choice} boxed cols=${2} label=${n('when', 'Trigger')} value=${when} onChange=${setWhen} options=${whenOptions} />
        ${when === 'clock' && html`
          <${Choice} label=${n('days', 'Which days')} value=${days} onChange=${setDays}
            options=${[['weekdays', n('weekdays', 'Weekdays')], ['daily', n('daily', 'Every day')], ['weekly', n('weekly', 'Once a week')]]} />
          ${days === 'weekly' && html`<${Select} label=${n('day', 'Day')} value=${day} onChange=${setDay}
            options=${['1', '2', '3', '4', '5', '6', '0'].map((d) => [d, tr(`agentsHub.cadence.day${d}`, d)])} />`}
          <${TextField} type="time" label=${n('time', 'At what time')} value=${clock} onInput=${setClock} />`}
        ${when === 'records' && !proposal && canWatch && html`
          <${WatchChoice} places=${places} place=${watchPlace} onPlace=${setWatchPlace} watched=${watched} onWatched=${setWatched} onSpaces=${setWatchSpaces}
            canBackfill=${canBackfill} backfill=${backfill} onBackfill=${setBackfill} />`}
        ${when === 'records' && proposal && proposalWatches.length > 0 && html`
          <${WatchedFacts} spaces=${proposalWatches} places=${places} />`}

        ${proposal
          ? html`<${Facts} wide rows=${[{ k: n('reach', 'What it can access'), v: proposalReach(proposal, scopes) }]} />`
          : html`<${Choice} label=${n('reach', 'What it can access')} hint=${areaLine(scopes, t)}
              value=${draft.reach} onChange=${set('reach')}
              options=${[['readonly', n('reachRead', 'Read only')], ['standard', n('reachWrite', 'Read and write')]]} />`}

        ${/* What of the person's own the agent's instructions name: an app by the sku of a tool, a
             workspace by its id. Shown only when the definition names one. */''}
        ${(named.apps.length > 0 || named.places.length > 0) && html`
          <${Facts} wide rows=${[
            named.apps.length > 0 && {
              k: n('usesApps', 'App tools'),
              v: named.apps.map((a) => html`<${FactLine} key=${a.filename} sub=${a.tools.map((x) => x.name).join(', ')}>${decodeEntities(a.name)}<//>`),
            },
            named.places.length > 0 && {
              k: writes ? n('writesPlaces', 'Write access') : n('readsPlaces', 'Read access'),
              v: named.places.map((pl) => html`
                <${FactLine} key=${`${pl.organism_id}/${pl.workspace_id}`}
                  sub=${n('inOrganism', 'In the shared place {organism}').replace('{organism}', decodeEntities(pl.organism_name))}>
                  ${decodeEntities(pl.workspace_name)}
                <//>`),
            },
          ]} />`}

        ${/* The web sites the agent's browser may open (the definition's browser_domains), shown
             before the person approves: the list they approve is the whole list. */''}
        ${browserSites.length > 0 && html`
          <${Facts} wide rows=${[{
            k: n('browserSites', 'Allowed websites'),
            v: browserSites.map((host) => html`<${FactLine} key=${host}>${host}<//>`),
            sub: n('browserLimit', 'It opens these sites and no other, on the computer it runs on. It never sends a form: it stops at the button that would send it, and you send it yourself.'),
          }]} />`}

        ${machines.length > 1 && html`
          <${Choice} boxed cols=${2} label=${n('machine', 'On which computer')} value=${machine} onChange=${setMachine}
            options=${machines.map((c) => ({
              value: c.id, label: machineName(c), hint: machineHint(c),
            }))} />`}
        ${machines.length === 1 && html`
          <${Facts} wide rows=${[{
            k: n('machine', 'On which computer'), v: machineName(machines[0]), sub: machineHint(machines[0]),
          }]} />`}
        ${machines.length === 0 && html`
          <${Note} kind="aside" size="small">
            <b>${tr('home.agents.noMachineTitle', 'An agent needs a computer to run on. You have none yet.')}</b>
            ${' '}${n('noMachine', 'You can start it now: it is made, and it begins working when a computer is connected.')}
            ${' '}<${Action} tone="more" href=${embedded ? '/v1/home?agents=1&view=computers&pc=add' : '/v1/home?computers=1'}>${tr('home.agents.noMachineDoor', 'Add a computer →')}<//>
          <//>`}

        ${/* Which model the agent thinks with, shown before it starts (Jouni, 2026-10-13).
             The list is the chosen computer's own; with no pick the
             computer uses the model in its own settings, and the page says what that can mean. */''}
        ${machines.length > 0 && (llm.models.length > 0
          ? html`<${Select} label=${n('model', 'Which model it uses')} help="crew.agent_model" value=${model} onChange=${setModel}
              placeholder=${n('modelUnset', 'Not chosen: the computer\'s default model')}
              hint=${model
                ? n('modelHintSet', 'The agent uses this model from its first work. It is paid with the key that is on the computer. You can change it later on the agent\'s page.')
                : n('modelHintUnset', 'With no choice, the computer uses the model in its own settings. That can be a small, cheap model whose work you need to check. Choose a model here when the work needs a strong one.')}
              options=${llm.models.map((m) => ({ value: `model:${m.label}`, label: m.label }))} />`
          : html`<${Facts} wide rows=${[{
              k: n('model', 'Which model it uses'), v: n('modelComputer', 'The computer\'s default model'),
              sub: n('modelNoList', 'No agent on this computer is connected to say which models it can use, so the computer uses the model in its own settings. You can choose a model on the agent\'s page after it has started.'),
            }]} />`)}

        ${/* What the agent offers, as it will read on the Offerings page once the agent has started.
             The node writes one from the name and the purpose when the definition has none. */''}
        <${Facts} wide rows=${[{
          k: n('offer', 'What it offers'),
          v: offered?.title || String(draft.displayName || draft.name || ''),
          sub: `${offered?.ask || String(draft.purpose || '')} ${n('offerHint', 'This shows on your "Agent offers" page once the agent has started. It has no price and is not on EXCHANGE.')}`.trim(),
        }]} />

        ${/* The one choice about the agent's results (Jouni, 2026-10-11): its own memory unless the
             person names a workspace. It is offered only when there is a workspace to name. */''}
        ${places.length > 0 && html`<${WorkplaceChoice} places=${places} value=${place} onChange=${setPlace} />`}

        ${problem && html`<${Note} kind="message" error>${problem}<//>`}

        <${FormActions}>
          <${Loud} control disabled=${busy} onClick=${start}>
            ${busy ? n('starting', 'Starting…') : n('start', 'Start the agent')}
          <//>
          ${proposal
            ? html`<${Action} tone="danger" disabled=${busy} onClick=${decline}>${n('decline', 'Decline')}<//>`
            : html`<${Action} disabled=${busy} onClick=${goHome}>${n('cancel', 'Cancel')}<//>`}
        <//>
        <${Stack} gap="tight">
          <${Note} kind="quiet">${n('after', 'You can change or remove the agent at any time.')}<//>
        <//>
      <//>
    <//>`;
}
