/**
 * @file public/views/home/agent.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One agent, as the home shows it: whether it is at work, when it works, on which
 *   machine, how far it reaches, a field that gives it a task, and what it last did.
 *
 *   THE SHORT PAGE, AND THE WAY TO THE LONG ONE. Settings & Controls has every control of an agent
 *   (its definition, permissions, schedules, messages, usage). This page is what a person needs on
 *   an ordinary day, and its last line opens the other.
 *
 *   MOVING IT is here because it is the one act the machine a person chose can make necessary: the
 *   machine is away and the work waits. The move itself is POST /v1/agents/v2/agents/:name/move,
 *   which the owner makes in person.
 *
 *   TALKING TO IT is the conversation the agent's Messages tab in Settings & Controls holds
 *   (views/profile/agents/tab-messages.js), drawn here as it is there: one conversation, two
 *   places to reach it. It is shown unless the agent's definition says it does not wake on a
 *   message, because a message nobody reads is a promise the page cannot keep; then the page says
 *   so and the task field is the way to give it work.
 *
 *   Composed from library components only; it has no sheet of its own.
 * @structure default AgentView({ navigate })
 * @usage routed at /v1/home?agent=<name> by spa.html (optional started=running|waiting|made)
 * @version-history
 *   v1.9.3 — 2026-12-25 — Signed out, "Sign in" opens the sign-in dialog on this page; it went to the front page.
 *   v1.9.2 — 2026-12-23 — A basic agent's own description is shown in the page's language (js/services/seeded-text.js).
 *   v1.9.1 — 2026-12-10 — An agent the person connected from their own AI is not shown here, so the
 *     page opens its card in Settings & Controls in place of "No such agent"
 *     (wish-overview-open-opens-a-connected-agent-s-page).
 *   v1.9.0 — 2026-10-31 — "Show in the overview": the Overview page opened on this agent (views/home/overview.js).
 *   v1.8.0 — 2026-10-25 — "Open work it takes": the agent's skills (its tags), which decide the goal
 *     work it may take, with the question mark that explains open work (session cc-jouni-goals).
 *   v1.7.0 — 2026-10-19 — The page's title shows the agent's own picture (components/AgentAvatar.js) before its name, when the agent has set one.
 *   v1.6.0 — 2026-10-18 — "What it can access" says, under the areas, when the agent may invite people
 *     and an invitation can create an account (organism:invite; wish-datakarttaan-ja-agentin-kuvaukseen-tieto-kutsuista-ja-tilien).
 *   v1.5.1 — 2026-10-11 — The page opens the live stream itself (lib/live-updates.js
 *     relayLiveUpdates): it listened for a change and nothing sent one, so a finished task showed
 *     as "working" until a reload.
 *   v1.5.0 — 2026-10-11 — What the agent's work is tied to (agent-ties-parts.js): the offer to make
 *     an app right after the agent is made, the row "Where its work goes" with its one choice, and
 *     the section Apps. A new agent's page says that it does its work once now.
 *   v1.4.0 — 2026-10-11 — "Give it a task", "Talk to it" and "Latest work" each sit under a
 *     small headline band (PageSection `group`) in place of a sub heading, and each shows where
 *     it stops (`ends`), so they read as three groups.
 *   v1.3.0 — 2026-10-11 — A row of "Latest work" opens that work and its result on the home
 *     (agent-work.js); it used to open the agent in Settings & Controls.
 *   v1.2.0 — 2026-10-11 — Stop the agent and start it again, on the "Now" row; the task field and
 *     the conversation say that what is given to a stopped agent waits.
 *   2026-10-11 — The word a person reads for a connector is "computer" (laptop, server, cloud, AIMEAT instance), never "machine" (Jouni, 2026-10-11).
 *   v1.1.0 — 2026-10-10 — "Talk to it": the agent's conversation, from its Messages tab.
 *   v1.0.0 — 2026-10-10 — Initial (wish-agentit-home-ruudusta-kuvaile-tilaa-ja-valitse-kone).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback, useRef } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { apiGet } from '/js/api.js';
import { useSession } from '/js/use-session.js';
import { getSession, openSignIn } from '/js/services/auth.js';
import { relayLiveUpdates } from '/lib/live-updates.js';
import { swallowed } from '/js/swallowed.js';
import { ago, dateTime } from '/js/format.js';
import { basicAgentText } from '/js/services/seeded-text.js';
import { areaLine, invitesPeople, invitesSentence } from '/js/consent-vocab.js';
import { PageFrame } from '/components/PageFrame.js';
import { PageIntro } from '/components/PageIntro.js';
import { BackLink } from '/components/BackLink.js';
import { Spinner } from '/components/Spinner.js';
import { ErrorNote } from '/components/ErrorNote.js';
import { Note } from '/components/Note.js';
import { Fields, FormActions } from '/components/Field.js';
import { TextArea } from '/components/TextField.js';
import { Choice } from '/components/Choice.js';
import { Facts } from '/components/Facts.js';
import { HelpLabel } from '/components/HelpTip.js';
import { Action, Loud } from '/components/Action.js';
import { Mark } from '/components/Mark.js';
import { PageSection } from '/components/PageSection.js';
import { LineList } from '/components/LineList.js';
import { AgentAvatar, avatarOf } from '/components/AgentAvatar.js';
import { listTasks, createTask } from '/js/services/agent-tasks.js';
import { readHomeAgents, moveAgent, setAgentStopped } from '/js/services/agent-draft.js';
import { machineName, whenWords, stateWords } from '/views/home/agents-band.js';
import { AppOffer, AgentApps, WorkplaceEditor, placeWords } from '/views/home/agent-ties-parts.js';
import TabMessages from '/views/profile/agents/tab-messages.js';

const tr = (key, fallback) => { const v = t(key); return v && v !== key ? v : fallback; };
const p = (key, fallback) => tr('home.agentPage.' + key, fallback);

const HOME = '/v1/home';

/** A task's state as a word a person reads. The machine's own status names stay for the rest. */
function taskWord(status) {
  if (status === 'done') return p('taskDone', 'done');
  if (status === 'failed') return p('taskFailed', 'failed');
  if (status === 'declined') return p('taskDeclined', 'declined');
  if (status === 'active') return p('taskActive', 'working');
  return p('taskWaiting', 'waiting');
}

export default function AgentView({ navigate }) {
  const session = useSession();
  const query = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '');  const name = query.get('agent') || '';
  const startedAs = query.get('started') || '';
  const scheduleFailed = query.get('schedule') === 'failed';

  const [home, setHome] = useState(null);
  const [record, setRecord] = useState(null);
  const [tasks, setTasks] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [ask, setAsk] = useState('');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState(null);
  const [moving, setMoving] = useState(false);
  const [target, setTarget] = useState('');
  const [placing, setPlacing] = useState(false);

  const load = useCallback(async () => {
    try {
      const [data, list, work] = await Promise.all([
        readHomeAgents(1, name),
        apiGet('/v1/agents'),
        listTasks(name, { per_page: 5 }).catch((err) => { swallowed('agent page: tasks', err); return null; }),
      ]);
      setHome(data);
      setRecord((list?.data?.agents ?? []).find((a) => a.name === name) ?? null);
      setTasks(work?.data?.tasks ?? []);
      setLoadError('');
    } catch (err) { setLoadError(err?.message || String(err)); }
  }, [name]);

  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => { if (session && name) loadRef.current(); }, [session, name]);
  // The live-update contract every server-data page keeps: a task finishing or a machine
  // connecting moves this page too. This page is a route of its own, so it opens the stream itself.
  useEffect(() => (session ? relayLiveUpdates(() => getSession()?.jwt) : undefined), [session]);
  useEffect(() => {
    const handler = () => { if (session && name) loadRef.current(); };
    window.addEventListener('aimeat-live-update', handler);
    return () => window.removeEventListener('aimeat-live-update', handler);
  }, [session, name]);

  // An agent this page does not show (one the person connected from their own AI, which is not a
  // worker of GET /v1/home/agents) has its page in Settings & Controls: a link from anywhere opens
  // that, in place of "No such agent". Replace, so Back does not return here and go on again.
  const connected = !!home && !!record && !(home.workers ?? []).length;
  useEffect(() => {
    if (connected) navigate(`/v1/profile?tab=agents&agent=${encodeURIComponent(name)}`, true);
  }, [connected, name, navigate]);

  const goHome = useCallback((e) => { e?.preventDefault?.(); navigate(HOME); }, [navigate]);
  const back = html`<${BackLink} href=${HOME} onClick=${goHome}>↩ ${tr('home.history.back', 'Back to your home')}<//>`;

  if (!session) {
    return html`
      <${PageFrame} width="narrow">
        <${PageIntro} title=${p('signInTitle', 'Your agent')} sub=${tr('home.signInDesc', 'Sign in to see where you left off.')} />
        <${FormActions}><${Loud} onClick=${() => openSignIn(navigate)}>${tr('home.signIn', 'Sign in')}<//><//>
      <//>`;
  }
  if (loadError && !home) return html`<${PageFrame} width="narrow">${back}<${ErrorNote} text=${loadError} /><//>`;
  if (!home || connected) return html`<${PageFrame} width="narrow" loading=${true}><${Spinner} /><//>`;

  const worker = (home.workers ?? [])[0] ?? null;
  if (!worker || !record) {
    return html`
      <${PageFrame} width="narrow">
        ${back}
        <${PageIntro} title=${p('missingTitle', 'No such agent')}
          sub=${p('missingSub', 'You have no agent by that name. Your agents are on your home.')} />
      <//>`;
  }

  const machines = home.connectors ?? [];
  const others = machines.filter((c) => c.id !== worker.connector?.id);
  const settings = `/v1/profile?tab=agents&agent=${encodeURIComponent(name)}`;
  const tone = worker.stopped ? 'off'
    : !worker.has_key || (worker.connector && !worker.connector.online) ? 'attention' : 'fine';

  // Stop and start are one press each and neither asks first: a stop loses nothing (work in hand
  // finishes, new work waits), and a start is how it is taken back.
  const stopOrStart = async () => {
    if (busy) return;
    const stopping = !worker.stopped;
    setBusy(true);
    setSaid(null);
    try {
      const out = await setAgentStopped(name, stopping);
      const text = stopping
        ? p('stoppedNow', 'Stopped. Work it had started finishes, and new work waits until you start it.')
        : (out?.released ?? 0) > 0
          ? p('startedAgainWork', 'Started. The tasks that waited are running now ({n}).').replace('{n}', String(out.released))
          : p('startedAgain', 'Started. It takes new work again.');
      setSaid({ ok: true, at: 'stop', text });
      await load();
    } catch (err) { setSaid({ ok: false, at: 'stop', text: err?.message || String(err) }); }
    finally { setBusy(false); }
  };

  const give = async () => {
    const text = ask.trim();
    if (!text || busy) return;
    setBusy(true);
    setSaid(null);
    try {
      await createTask(name, { title: text.slice(0, 80), description: text });
      setAsk('');
      setSaid({ ok: true, at: 'task', text: worker.stopped
        ? p('givenWaits', 'The task waits. The agent gets it when you start the agent.')
        : p('given', 'The task is with the agent. Its result appears below.') });
      await load();
    } catch (err) { setSaid({ ok: false, at: 'task', text: err?.message || String(err) }); }
    finally { setBusy(false); }
  };

  const move = async () => {
    if (!target || busy) return;
    setBusy(true);
    setSaid(null);
    try {
      const out = await moveAgent(name, target);
      setMoving(false);
      setTarget('');
      const where = out?.waiting_for_connector
        ? p('movedWaiting', 'It now waits for that computer, and starts when the computer connects.')
        : p('moved', 'It runs on that computer now.');
      // The node changes an always-on agent to one started per job when its new machine keeps none running.
      setSaid({ ok: true, at: 'move', text: out?.run_mode_corrected
        ? `${where} ${p('movedSpawn', 'That computer starts an agent when work arrives, so this agent is no longer always on.')}`
        : where });
      await load();
    } catch (err) { setSaid({ ok: false, at: 'move', text: err?.message || String(err) }); }
    finally { setBusy(false); }
  };

  const startedNote = startedAs === 'running' ? p('startedRunning', 'Started. It has its instructions and its computer has taken it on.')
    : startedAs === 'waiting' ? p('startedWaiting', 'Made. It starts when its computer connects, with nothing for you to press.')
    : startedAs === 'made' ? p('startedMade', 'Made, but its computer did not take it on. Open all its settings to see why.')
    : '';

  const where = worker.connector
    ? html`${machineName(worker.connector)} <${Mark} kind="status" tone=${worker.connector.online ? 'fine' : 'attention'}>
        ${worker.connector.online ? tr('home.agents.connected', 'Connected') : p('notConnected', 'Not connected')}
      <//>`
    : p('noMachineYet', 'The agent has no computer yet.');
  // The agent's picture for the title: /v1/home/agents carries it, GET /v1/agents as well.
  const pic = avatarOf(worker) ?? avatarOf(record);

  return html`
    <${PageFrame} width="narrow">
      ${back}
      <${PageIntro} title=${pic ? html`<${AgentAvatar} avatar=${pic} />${worker.display_name || name}` : (worker.display_name || name)} sub=${basicAgentText(name, worker.description) || ''} />

      ${startedNote && html`<${Note} kind="message">${startedNote}<//>`}
      ${startedAs && startedAs !== 'made' && html`<${Note} kind="quiet">${p('firstRun', 'It does its work once now, so you see that it works. The result comes to Latest work.')}<//>`}
      ${/* Right after an agent is made, the way on is an app that shows its work (agent-ties-parts.js). */''}
      ${startedAs && html`<${AppOffer} name=${name} fresh navigate=${navigate} />`}
      ${scheduleFailed && html`<${Note} kind="message" error>${p('scheduleFailed', 'The agent was made, but its schedule could not be saved. Add it in all its settings.')}<//>`}

      <${Facts} wide rows=${[
        { k: p('now', 'Now'), state: tone, v: stateWords(worker),
          // A stopped agent's next scheduled run is skipped, so the line that promises it is left out.
          sub: worker.stopped
            ? p('stoppedSince', 'Stopped {when}. Tasks and messages wait, and scheduled runs are skipped, until you start it.').replace('{when}', ago(worker.stopped_at))
            : worker.schedule?.next_run_at ? p('next', 'Next job {when}').replace('{when}', dateTime(worker.schedule.next_run_at, { dateStyle: 'medium', timeStyle: 'short' })) : undefined,
          action: html`<${Action} small disabled=${busy} onClick=${stopOrStart}>${worker.stopped ? p('start', 'Start the agent') : p('stop', 'Stop the agent')}<//>` },
        { k: p('when', 'Trigger'), v: whenWords(worker) },
        { k: p('where', 'Where it runs'), v: where,
          action: others.length > 0 && !moving
            ? html`<${Action} small onClick=${() => { setMoving(true); setTarget(others[0].id); }}>${p('move', 'Move to another computer')}<//>`
            : undefined },
        // May it invite people, where an invitation can create an account: the node's answer from
        // its permissions (GET /v1/agents invites_people), so the line is never out of date.
        { k: p('reach', 'What it can access'), v: areaLine(record.default_scopes ?? [], t),
          sub: (record.invites_people ?? invitesPeople(record.default_scopes ?? [])) ? invitesSentence(t) : undefined },
        // Its skills are its tags: the open work of a goal it may take (services/goals/internal/goals-agents.ts).
        { k: html`<${HelpLabel} term="concept.open_work" label=${p('takes', 'Skills')}>${p('takes', 'Skills')}<//>`,
          v: (record.tags ?? []).length ? record.tags.join(', ') : p('takesNone', 'No skills set'),
          sub: p('takesSub', 'A goal\'s open work that asks for one of these skills.'),
          action: html`<${Action} small href=${`/v1/profile?tab=agents&agent=${encodeURIComponent(name)}`}>${p('takesChange', 'Change')}<//>` },
        { k: p('goes', 'Destination'),
          v: worker.work_goes_to ? placeWords(worker.work_goes_to) : p('goesOwn', 'The agent\'s own memory'),
          sub: worker.work_goes_to
            ? p('goesShared', 'The members of that shared place see the finished work.')
            : p('goesOwnSub', 'Only you see it.'),
          action: !placing
            ? html`<${Action} small onClick=${() => { setPlacing(true); setSaid(null); }}>${p('goesChange', 'Change')}<//>`
            : undefined },
      ]} />

      ${(said?.at === 'move' || said?.at === 'stop' || said?.at === 'place') && html`<${Note} kind="message" error=${!said.ok}>${said.text}<//>`}

      ${placing && html`
        <${WorkplaceEditor} name=${name} current=${worker.work_goes_to}
          onCancel=${() => setPlacing(false)}
          onDone=${async (own) => {
            setPlacing(false);
            setSaid({ ok: true, at: 'place', text: own
              ? p('goesSavedOwn', 'Saved. Its work stays in its own memory from now on.')
              : p('goesSaved', 'Saved. Its next finished work is shared with that workspace.') });
            await load();
          }} />`}

      ${moving && html`
        <${Fields}>
          <${Choice} boxed cols=${2} label=${p('moveTo', 'New computer')} value=${target} onChange=${setTarget}
            options=${others.map((c) => ({
              value: c.id, label: machineName(c),
              hint: c.online ? tr('home.agentNew.machineOn', 'Connected.') : p('moveOff', 'Not connected. Only an agent that still waits can be sent here.'),
            }))} />
          <${Note} kind="quiet">${p('moveNote', 'The agent gets a new key on the new computer, and the old computer can no longer act as it. Its instructions, permissions and schedules stay as they are.')}<//>
          <${FormActions}>
            <${Loud} control disabled=${busy || !target} onClick=${move}>${busy ? p('movingNow', 'Moving…') : p('moveDo', 'Move the agent')}<//>
            <${Action} disabled=${busy} onClick=${() => setMoving(false)}>${tr('home.agentNew.cancel', 'Cancel')}<//>
          <//>
        <//>`}

      ${/* Three things a person does here, each under a headline band of its own (PageSection
           `group`, the home band's slab in its small cut) and each showing where it stops (`ends`),
           so the task field, the conversation and the work list read as three groups and not as one
           run of controls (Jouni, 2026-10-11). */''}
      <${PageSection} group ends title=${p('giveTitle', 'New task')}>
        <${Fields}>
          <${TextArea} label=${p('giveLabel', 'What should it do now?')} rows=${2} value=${ask} onInput=${setAsk} onSend=${give}
            placeholder=${p('givePlaceholder', 'Say it as you would say it to a person.')} />
          ${worker.stopped && said?.at !== 'task' && html`<${Note} kind="quiet">${p('giveWaits', 'The agent is stopped. A task you give now waits, and the agent gets it when you start it.')}<//>`}
          ${said?.at === 'task' && html`<${Note} kind="message" error=${!said.ok}>${said.text}<//>`}
          <${FormActions}>
            <${Loud} control disabled=${busy || !ask.trim()} onClick=${give}>${busy ? p('giving', 'Sending…') : p('give', 'Send the task')}<//>
          <//>
        <//>
      <//>

      <${PageSection} group ends title=${p('talkTitle', 'Conversation')}>
        ${worker.hears_messages === false
          ? html`<${Note} kind="quiet">${p('talkDeaf', 'This agent does not read messages. It starts work from a task: give it one above.')}<//>`
          : html`
            ${!worker.has_key && html`<${Note} kind="quiet">${p('talkWaits', 'It reads your message when its computer has taken it on.')}<//>`}
            ${worker.stopped && html`<${Note} kind="quiet">${p('talkStopped', 'The agent is stopped. It reads your message when you start it.')}<//>`}
            ${said?.at === 'talk' && html`<${Note} kind="message" error=${!said.ok}>${said.text}<//>`}
            <${TabMessages} agent=${record} agentName=${name}
              showToast=${(text, isError) => setSaid({ ok: !isError, at: 'talk', text })} />`}
      <//>

      <${PageSection} group ends title=${p('latestTitle', 'Latest work')}>
        ${(tasks ?? []).length === 0
          ? html`<${Note} kind="quiet">${p('latestNone', 'No work yet.')}<//>`
          : html`<${LineList} rows=${tasks.map((task) => ({
              id: task.id,
              name: task.title || task.id,
              text: `${taskWord(task.status)} · ${ago(task.updatedAt || task.createdAt)}`,
              // The work itself, on the home: what was asked and what it produced (views/home/agent-work.js).
              href: `${HOME}?agent=${encodeURIComponent(name)}&work=${encodeURIComponent(task.id)}`,
            }))} />`}
      <//>

      <${AgentApps} name=${name} owner=${record.owner} worker=${worker} navigate=${navigate} onChanged=${load} />

      <${FormActions}>
        <${Action} href=${settings}>${p('all', 'All its settings →')}<//>
        <${Action} href=${`/v1/home?overview=1&focus=${encodeURIComponent(`agent:${name}`)}`}>${tr('home.overview.showIn', 'Show in the overview')}<//>
      <//>
    <//>`;
}
