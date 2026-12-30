/**
 * @file public/views/home/machines.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person's machines: the places their agents run. Each one with its name, whether
 *   it is connected, how it runs agents, which agents live on it and which wait for it, and on
 *   request what it can do. And the way to add one.
 *
 *   A MACHINE IS A CONNECTOR, said the way a person meets it. The program is `aimeat connect serve`;
 *   what a person has is a computer or a server that their agents run on, with a name they gave it.
 *
 *   WHAT A MACHINE CAN DO IS ASKED, NOT LISTED. The tools and models belong to the runtime on that
 *   machine, so the page asks one of its connected agents when the person wants to see them
 *   (GET /v1/agents/:name/crew/menu). A machine that is not connected cannot be asked, and the page
 *   says so.
 *
 *   AN AGENT CAN ONLY USE WHAT ITS MACHINE CAN DO AND WHAT ITS OWNER ALLOWED. The lede says it,
 *   because it is the one rule that explains every row on this page.
 *
 *   A MACHINE SOMEBODY ELSE RUNS IS ORDERED IN THE STORE. The store is the one place a price
 *   exists (js/site.js storeHref), so the page links there and shows no offer of its own; a node
 *   with no store shows nothing, and a store that does not take orders yet reads "opens soon".
 *
 *   Composed from library components only; it has no sheet of its own.
 * @structure default MachinesView({ navigate }); internal: Machine
 *   THE WORD A PERSON READS IS "COMPUTER" (Jouni, 2026-10-11): computer, laptop, server, cloud,
 *   AIMEAT instance, never "machine". The file, its locale keys and the code keep the older name;
 *   every sentence on the page says computer.
 * @usage routed at /v1/home?computers=1 by spa.html (the older /v1/home?machines=1 opens it too)
 * @version-history
 *   v1.10.0 — 2026-12-30 — After a removal the page names the agents that the removed computer's agents had
 *     made (`made_there`), each a link to its settings, because their keys still work.
 *   v1.9.0 — 2026-12-29 — A computer the operator runs for the account (`hosted`) shows from the order on, with
 *     who keeps it and the operator's text; it has no programs to allow, and the removal question says
 *     that the order goes on. "Add a computer" offers one first when the node sells them
 *     (site.store_computer_url).
 *   v1.8.0 — 2026-12-29 — Removing a computer ends the keys of its agents: the question names them, the
 *     page says afterwards which wait and which sign in again, and a connected computer can be removed.
 *     The desktop app's steps follow AIMEAT Agency 2.3: connect the computer first, then the model.
 *   v1.7.1 — 2026-12-25 — Signed out, "Sign in" opens the sign-in dialog on this page; it went to the front page.
 *   v1.7.0 — 2026-12-12 — Which agent runs on which computer is one table (machines-matrix.js), where
 *     one press moves one agent; moving all of a computer's agents stays only on a computer that is
 *     not on, the case of a computer no longer used. The page and the two commands explain
 *     themselves (concept.computer, computer.commands).
 *   v1.6.0 — 2026-12-12 — `embedded`: drawn inside the Agents page's working area with no frame and
 *     no way back of its own, and without the link to the overview page (canvas M1). `focus`
 *     brings the computer pressed in the Agents page's list into view, or the way to add one.
 *   v1.5.0 — 2026-12-12 — "Add a computer" leads with the desktop app (AIMEAT Agency): download it,
 *     add this AIMEAT's address, approve its code, name the computer. The two commands follow for a
 *     server or a computer the app does not run on. The download is site.desktop_app_url; empty
 *     leaves only the commands (canvas board K4, wish-agentit-sivu-kanvaksen-mukaan-…). An agent's
 *     name opens it on the Agents page (/v1/home?agents=1&a=<name>).
 *   v1.4.1 — 2026-11-28 — The programs prompt copies under PromptCard's default words, common.copyForAi
 *     ("Copy the prompt for your AI"); it read home.machines.programs.copyPrompt.
 *   v1.4.0 — 2026-10-31 — "Show in the overview" on each computer: the Overview page opened on it (views/home/overview.js).
 *   v1.3.0 — 2026-10-31 — Each computer lists the programs it may start for its agents, and the person
 *     allows or stops each one; a copyable prompt does the same from their own AI (./machine-programs.js;
 *     wish-koneen-ohjelmaluettelo-nodeen-sallitut-ja-hyv-ksynt-odottava).
 *   v1.2.0 — 2026-10-14 — A node whose connector tunnel is off (tunnel_enabled false) shows no "Add a
 *     computer" and no commands: it asks the operator to turn computer connections on and restart,
 *     and tells an operator the setting (Jouni, 2026-10-14, after orgnode.example answered 502).
 *   v1.1.1 — 2026-10-11 — The page opens the live stream itself (lib/live-updates.js
 *     relayLiveUpdates), so a computer that connects or goes away shows without a reload.
 *   2026-10-11 — The word a person reads for a connector is "computer" (laptop, server, cloud, AIMEAT instance), never "machine" (Jouni, 2026-10-11).
 *   v1.1.0 — 2026-10-10 — The way to the store for a machine the operator runs.
 *   v1.0.0 — 2026-10-10 — Initial (wish-agentit-home-ruudusta-kuvaile-tilaa-ja-valitse-kone).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback, useRef } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t, getLocale } from '/js/i18n.js';
import { api, apiGet, apiPatch, apiDelete } from '/js/api.js';
import { useSession } from '/js/use-session.js';
import { getSession, openSignIn } from '/js/services/auth.js';
import { relayLiveUpdates } from '/lib/live-updates.js';
import { ago } from '/js/format.js';
import { PageFrame } from '/components/PageFrame.js';
import { PageIntro } from '/components/PageIntro.js';
import { BackLink } from '/components/BackLink.js';
import { Spinner } from '/components/Spinner.js';
import { ErrorNote } from '/components/ErrorNote.js';
import { Note } from '/components/Note.js';
import { Box } from '/components/Box.js';
import { Fields, FormActions } from '/components/Field.js';
import { TextField } from '/components/TextField.js';
import { Choice } from '/components/Choice.js';
import { Facts } from '/components/Facts.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { Mark, Marks } from '/components/Mark.js';
import { SubHeading } from '/components/SubHeading.js';
import { Stack } from '/components/Layout.js';
import { useConfirm } from '/components/Modal.js';
import { HelpLabel } from '/components/HelpTip.js';
import { AgentComputerMatrix } from '/views/home/machines-matrix.js';
import { ConnectorSteps, NoComputersHere } from '/views/profile/agents/agent-guide.js';
import { moveAgent } from '/js/services/agent-draft.js';
import { machineName, settingUp as isSettingUp } from '/views/home/agents-band.js';
import { storeHref, storeOpensSoon, storeOrdersHref, storeComputerHref, siteLink } from '/js/site.js';
import { getNodeUrl } from '/js/services/auth.js';
import { StepList } from '/components/StepList.js';
import { Code } from '/components/Mark.js';
import { PromptCard } from '/components/PromptCard.js';
import { MachinePrograms, programsPrompt } from './machine-programs.js';

const tr = (key, fallback) => { const v = t(key); return v && v !== key ? v : fallback; };
const m = (key, fallback) => tr('home.machines.' + key, fallback);

const HOME = '/v1/home';

/** How a machine runs agents, in the words the proposal page uses. */
function runWords(modes) {
  if (!modes) return m('runUnknown', 'Unknown');
  return modes.includes('resident')
    ? m('runBoth', 'Starts when work arrives, or always on')
    : m('runSpawn', 'Starts when work arrives');
}

/**
 * The desktop app path: the steps a person takes on their own computer, with the download and this
 * node's address to paste. Nothing when the operator set no download.
 */
function DesktopApp() {
  const href = siteLink('desktopApp');
  if (!href) return null;
  const url = getNodeUrl();
  return html`
    <${Box} name=${m('app.title', 'AIMEAT Agency, the desktop app')}
      marks=${storeComputerHref(getLocale()) ? null : html`<${Mark} tone="fine">${m('app.easiest', 'Easiest')}<//>`}>
      <${Stack} gap="small">
        <${Note} kind="lead">${m('app.lead', 'For your own Windows computer. The app runs your agents and shows whether they are healthy. You type no commands.')}<//>
        <${StepList} steps=${[
          m('app.step1', 'Download the app and install it.'),
          m('app.step2', 'Open the app, choose your language and press Begin. The first start downloads the parts the app needs.'),
          html`${m('app.step3', 'Press “Connect this computer” in the app. Check that the address under “Another server” is this one:')} <${Code}>${url}<//>`,
          m('app.step4', 'Your browser opens the approval page. Approve the computer there.'),
          m('app.step5', 'Choose the AI model in the app. If your account has no AI key yet, the app shows you how to get one.'),
          m('app.step6', 'The computer appears on this page. The agents you approve for it start on it by themselves.'),
        ]} />
        <${Actions}>
          <${Loud} href=${href} newTab>${m('app.download', 'Download AIMEAT Agency')}<//>
          <${Action} copy=${url}>${m('app.copyAddress', 'Copy the address')}<//>
        <//>
      <//>
    <//>`;
}

/** A computer that the operator keeps for the person, and where it is bought. Nothing when none is sold here. */
function BuyComputer() {
  const href = storeComputerHref(getLocale());
  if (!href) return null;
  return html`
    <${Box} name=${m('buyTitle', 'An agent computer')} marks=${html`<${Mark} tone="fine">${m('app.easiest', 'Easiest')}<//>`}>
      <${Stack} gap="small">
        <${Note} kind="lead">${m('buyLead', 'A computer for your agents that we keep switched on for you. You install nothing, and it comes to this page by itself after you buy it.')}<//>
        <${Actions}><${Loud} href=${href} newTab>${m('buy', 'See the sizes and prices →')}<//><//>
      <//>
    <//>`;
}

/** One machine: its facts, and the acts that concern it alone. */
function Machine({ c, others, onChanged, onRemoved, confirm, embedded }) {
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState(c.name || '');
  const [menu, setMenu] = useState(null);
  const [asking, setAsking] = useState(false);
  const [moving, setMoving] = useState(false);
  const [target, setTarget] = useState(others[0]?.id || '');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState(null);

  const path = `/v1/agents/v2/connectors/${encodeURIComponent(c.id)}`;
  const everyone = [...c.agents, ...c.waiting];

  const rename = async () => {
    if (busy || !name.trim()) return;
    setBusy(true); setSaid(null);
    try { await apiPatch(path, { name: name.trim() }); setNaming(false); onChanged(); }
    catch (err) { setSaid({ ok: false, text: err?.message || String(err) }); }
    finally { setBusy(false); }
  };

  // The agents whose keys end are named in the question, and a connected computer is removed only after
  // the question said that it is connected (services/agents/remove-computer.ts asks for the same word).
  const forgetQuestion = () => {
    const named = (s) => s.replaceAll('{name}', machineName(c)).replace('{agents}', c.agents.join(', '));
    const ask = c.agents.length
      ? m('forgetAsk', "Remove {name}? The keys of the agents on it stop working at once: {agents}. The agents and their data stay, and they start on the next computer you connect. Files on the computer's own disk stay there.")
      : m('forgetAskNone', 'Remove {name}? No agent runs on it. An agent that was waiting for it goes to the next computer you connect.');
    const before = c.signed_in_before ?? [];
    const goesOn = c.hosted ? ` ${m('hostedForget', 'Removing the computer does not cancel your subscription. Cancel the subscription where you bought the computer.')}` : '';
    const all = before.length ? `${ask} ${m('forgetAskBefore', 'These agents worked on it before and work on another computer now. Their sign-in ends, so they must sign in again: {agents}.').replace('{agents}', before.join(', '))}` : ask;
    return named((c.online ? `${m('forgetAskOn', '{name} is connected right now. Its connection closes when you remove it.')} ${all}` : all) + goesOn);
  };
  const forget = () => confirm(
    forgetQuestion(),
    async () => {
      try { const resp = await apiDelete(c.online ? `${path}?connected=true` : path); onRemoved(machineName(c), resp?.data); onChanged(); }
      catch (err) { setSaid({ ok: false, text: err?.message || String(err) }); }
    },
    { danger: true, confirmLabel: m('forget', 'Remove computer') },
  );

  const ask = async () => {
    if (asking || !c.agents.length) return;
    setAsking(true); setSaid(null);
    try {
      const resp = await api(`/v1/agents/${encodeURIComponent(c.agents[0])}/crew/menu`, { timeoutMs: 30_000, retries: 0 });
      setMenu(resp?.data ?? { tools: [], models: [] });
    } catch (err) { setSaid({ ok: false, text: err?.message || String(err) }); }
    finally { setAsking(false); }
  };

  const moveAll = async () => {
    if (busy || !target) return;
    setBusy(true); setSaid(null);
    let moved = 0; let last = '';
    for (const agent of everyone) {
      try { await moveAgent(agent, target); moved++; }
      catch (err) { last = err?.message || String(err); }
    }
    setBusy(false);
    setMoving(false);
    setSaid(moved === everyone.length
      ? { ok: true, text: m('movedAll', '{n} agents moved.').replace('{n}', String(moved)) }
      : { ok: false, text: m('movedSome', '{n} of {total} agents moved. {why}').replace('{n}', String(moved)).replace('{total}', String(everyone.length)).replace('{why}', last) });
    onChanged();
  };

  const tools = (menu?.tools ?? []).map((x) => x?.id).filter((x) => typeof x === 'string' && !x.includes(':') && !x.startsWith('exchange_'));

  const settingUp = isSettingUp(c);
  const stateWords = () => {
    if (c.online) return tr('home.agents.connected', 'Connected');
    if (!settingUp) return m('lastSeen', 'Not connected, last seen {when}').replace('{when}', ago(c.last_seen));
    return c.hosted.connected_before
      ? m('hostedAgain', 'Being set up again. It connects by itself.')
      : m('hostedWaiting', 'Being set up. It connects by itself, and you get a notification when it is ready.');
  };

  /** @type {Array<Record<string, any>>} */
  const rows = [
    { k: m('state', 'Status'), state: c.online ? 'fine' : 'attention', v: stateWords() },
    ...(c.hosted ? [{ k: m('hosted', 'Maintenance'), v: m('hostedBy', 'The people who run this server keep this computer for you. You install and update nothing on it.') }] : []),
    ...(c.hosted?.notice ? [{ k: m('hostedNotice', 'Message about this computer'), v: c.hosted.notice, warn: true }] : []),
    ...(settingUp && !c.run_modes ? [] : [{ k: m('runs', 'How it runs agents'), v: runWords(c.run_modes) }]),
    { k: m('agents', 'Agents'), v: c.agents.length
      ? html`<${Marks}>${c.agents.map((a) => html`<${Mark} key=${a}><a href=${`${HOME}?agents=1&a=${encodeURIComponent(a)}`}>${a}</a><//>`)}<//>`
      : m('noAgents', 'None yet.'), missing: !c.agents.length },
  ];
  if (c.waiting.length) {
    rows.push({ k: m('waiting', 'Waiting agents'), warn: true,
      v: html`<${Marks}>${c.waiting.map((a) => html`<${Mark} key=${a} tone="need"><a href=${`${HOME}?agents=1&a=${encodeURIComponent(a)}`}>${a}</a><//>`)}<//>` });
  }
  if (menu) {
    // source 'none': the runtime on the machine did not answer, which is not the same as an
    // answer with nothing in it.
    const silent = menu.source === 'none';
    const models = (menu.models ?? []).length;
    rows.push({ k: m('can', 'What it can do'), missing: silent, v: tools.length
      ? html`<${Marks}>${tools.map((id) => html`<${Mark} key=${id}>${id}<//>`)}<//>`
      : silent ? m('canSilent', 'The computer did not answer. The program that runs agents on it may be stopped.')
        : m('canNone', 'No tools reported.'),
      sub: models > 0 ? m('models', '{n} AI models are available to it.').replace('{n}', String(models)) : undefined });
  }
  if (!c.hosted && c.reported_name && c.reported_name !== c.name) rows.push({ k: m('reported', 'Host name'), v: c.reported_name, mono: true });

  return html`
    <${Box} id=${`machine-${c.id}`} name=${machineName(c)}
      marks=${html`<${Mark} kind="status" tone=${c.online ? 'fine' : 'attention'}>
        ${c.online ? tr('home.agents.connected', 'Connected') : settingUp ? m('hostedSetUp', 'Being set up') : tr('home.agentPage.notConnected', 'Not connected')}
      <//>`}>
      <${Stack} gap="small">
        <${Facts} wide rows=${rows} />
        ${!c.hosted && html`<${MachinePrograms} c=${c} onChanged=${onChanged} />`}

        ${naming && html`
          <${Fields}>
            <${TextField} label=${m('nameLabel', 'Name')} value=${name} onInput=${setName} onEnter=${rename}
              maxLength=${60} placeholder=${m('namePlaceholder', 'Home computer')} />
            <${FormActions}>
              <${Loud} control disabled=${busy || !name.trim()} onClick=${rename}>${m('save', 'Save the name')}<//>
              <${Action} disabled=${busy} onClick=${() => setNaming(false)}>${tr('home.agentNew.cancel', 'Cancel')}<//>
            <//>
          <//>`}

        ${moving && html`
          <${Fields}>
            <${Choice} boxed cols=${2} label=${m('moveTo', 'New computer')} value=${target} onChange=${setTarget}
              options=${others.map((o) => ({
                value: o.id, label: machineName(o),
                hint: o.online ? tr('home.agentNew.machineOn', 'Connected.') : tr('home.agentPage.moveOff', 'Not connected. Only an agent that still waits can be sent here.'),
              }))} />
            <${FormActions}>
              <${Loud} control disabled=${busy || !target} onClick=${moveAll}>
                ${busy ? tr('home.agentPage.movingNow', 'Moving…') : m('moveDo', 'Move {n} agents').replace('{n}', String(everyone.length))}
              <//>
              <${Action} disabled=${busy} onClick=${() => setMoving(false)}>${tr('home.agentNew.cancel', 'Cancel')}<//>
            <//>
          <//>`}

        ${said && html`<${Note} kind="message" error=${!said.ok}>${said.text}<//>`}

        <${Actions}>
          ${!naming && html`<${Action} small onClick=${() => { setName(c.name || ''); setNaming(true); }}>${m('rename', 'Rename')}<//>`}
          ${embedded ? null : html`<${Action} small href=${`/v1/home?overview=1&focus=${encodeURIComponent(`machine:${c.id}`)}`}>${tr('home.overview.showIn', 'Show in the overview')}<//>`}
          ${c.online && c.agents.length > 0 && !menu && html`
            <${Action} small disabled=${asking} onClick=${ask}>${asking ? m('asking', 'Loading tools…') : m('ask', 'Show capabilities')}<//>`}
          ${everyone.length > 0 && others.length > 0 && !moving && !c.online && html`
            <${Action} small onClick=${() => setMoving(true)}>${m('move', 'Move agents to another computer')}<//>`}
          ${c.hosted && storeOrdersHref(getLocale()) && html`<${Action} small href=${storeOrdersHref(getLocale())} newTab>${m('hostedOrder', 'Manage the subscription →')}<//>`}
          <${Action} small tone="danger" onClick=${forget}>${m('forget', 'Remove computer')}<//>
        <//>
      <//>
    <//>`;
}

/** The frame of the page when it is drawn inside the Agents page's working area: no column of its own. */
function EmbeddedFrame({ loading, children }) {
  return loading ? html`<${Spinner} />` : html`<${Stack} gap="medium">${children}<//>`;
}

/**
 * @param {{ navigate: (p: string) => void, embedded?: boolean, focus?: string|null }} props
 * `embedded`: drawn inside the Agents page (views/agents-hub/agents-page.js), with no frame and no way back
 * of its own, and an agent's name opens that agent there. `focus`: the id of the computer to bring
 * into view, or `add` for the way to add one.
 */
export default function MachinesView({ navigate, embedded, focus }) {
  const Frame = embedded ? EmbeddedFrame : PageFrame;
  const session = useSession();
  const [machines, setMachines] = useState(null);
  const [accepting, setAccepting] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [removed, setRemoved] = useState('');
  const [madeThere, setMadeThere] = useState([]);
  const { confirm, ConfirmUI } = useConfirm();

  const load = useCallback(async () => {
    try {
      const resp = await apiGet('/v1/agents/v2/connectors');
      setMachines(resp?.data?.connectors ?? []);
      setAccepting(resp?.data?.tunnel_enabled !== false);
      setLoadError('');
    } catch (err) { setLoadError(err?.message || String(err)); }
  }, []);

  /** What happens to the agents of a removed computer, from the removal's own answer. */
  const sayRemoved = (name, data) => {
    const waiting = data?.waiting_for_computer ?? []; const again = data?.sign_in_again ?? [];
    const move = data?.owner_moves ?? []; const kept = data?.not_ended ?? [];
    setRemoved([
      m('removed', '{name} was removed.').replace('{name}', name),
      waiting.length ? m('removedWait', 'These agents wait for your next computer: {agents}.').replace('{agents}', waiting.join(', ')) : '',
      again.length ? m('removedAgain', 'These agents must sign in again: {agents}.').replace('{agents}', again.join(', ')) : '',
      move.length ? m('removedMove', 'Move these agents to another computer yourself on the Agents page: {agents}.').replace('{agents}', move.join(', ')) : '',
      kept.length ? m('removedKept', 'The keys of these agents belong to a service of this server, so they stay as they are: {agents}.').replace('{agents}', kept.join(', ')) : '',
    ].filter(Boolean).join(' '));
    setMadeThere(data?.made_there ?? []);
  };
  // Each name opens the agent's settings, where the person can delete it.
  const madeNote = () => html`
    <${Note} kind="aside">
      <${Stack} gap="small">
        <span>${m('removedMade', 'The agents on the removed computer had made the agents below. Their keys still work, and a key may be on the removed computer. Open each agent and delete it if you do not need it.')}</span>
        <${Marks}>${madeThere.map((a) => html`<${Mark} key=${a} tone="need"><a href=${`/v1/profile?tab=agents&agent=${encodeURIComponent(a)}`}>${a}</a><//>`)}<//>
      <//>
    <//>`;

  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => { if (session) loadRef.current(); }, [session]);
  // A machine connecting or going away is an `agents` change, and this page shows exactly that.
  // The page is a route of its own, so it opens the stream itself.
  useEffect(() => (session ? relayLiveUpdates(() => getSession()?.jwt) : undefined), [session]);
  useEffect(() => {
    const handler = () => { if (session) loadRef.current(); };
    window.addEventListener('aimeat-live-update', handler);
    return () => window.removeEventListener('aimeat-live-update', handler);
  }, [session]);

  // The Agents page names the computer that was pressed (or `add`), and its card is brought into
  // view once the list is drawn and again when the person presses another one.
  const shown = machines !== null;
  useEffect(() => {
    if (!focus || !shown) return;
    const el = document.getElementById(focus === 'add' ? 'machine-add' : `machine-${focus}`);
    // Inside the Agents page only the working area scrolls, so the page head stays where it is.
    const box = el?.closest('.conversation-pane-scroll');
    if (box) box.scrollTo({ top: box.scrollTop + el.getBoundingClientRect().top - box.getBoundingClientRect().top, behavior: 'smooth' });
    else el?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [focus, shown]);

  const goHome = useCallback((e) => { e?.preventDefault?.(); navigate(HOME); }, [navigate]);
  const back = embedded ? null : html`<${BackLink} href=${HOME} onClick=${goHome}>↩ ${tr('home.history.back', 'Back to your home')}<//>`;

  if (!session) {
    return html`
      <${Frame} width="narrow">
        <${PageIntro} title=${m('title', 'Your computers')} sub=${tr('home.signInDesc', 'Sign in to see where you left off.')} />
        <${FormActions}><${Loud} onClick=${() => openSignIn(navigate)}>${tr('home.signIn', 'Sign in')}<//><//>
      <//>`;
  }
  if (loadError && !machines) return html`<${Frame} width="narrow">${back}<${ErrorNote} text=${loadError} /><//>`;
  if (!machines) return html`<${Frame} width="narrow" loading=${true}><${Spinner} /><//>`;

  const have = machines.length === 0
    ? html`<${Note} kind="aside">
        <b>${tr('home.agents.noMachineTitle', 'An agent needs a computer to run on. You have none yet.')}</b>
        ${accepting && html`${' '}${m('noneText', 'Add one below. An agent you already made starts on it by itself.')}`}
      <//>`
    : html`<${Stack} gap="medium">
        ${machines.map((c) => html`
          <${Machine} key=${c.id} c=${c} others=${machines.filter((o) => o.id !== c.id)} onChanged=${load} onRemoved=${sayRemoved} confirm=${confirm} embedded=${embedded} />`)}
        ${machines.length > 1 && html`
          <${SubHeading} level=${2} desc=${m('matrix.desc', 'Press another computer on an agent\'s row to move that agent there.')}>
            ${m('matrix.title', 'Agents by computer')}
          <//>
          <${AgentComputerMatrix} machines=${machines} onChanged=${load} />`}
        ${machines.some((c) => !c.hosted && c.programs?.length) && html`
          <${PromptCard} label=${tr('home.machines.programs.ownAi', 'Prompt for managing the programs')} prompt=${programsPrompt()} />`}
      <//>`;

  return html`
    <${Frame} width="narrow">
      ${back}
      <${PageIntro} title=${m('title', 'Your computers')} help="concept.computer"
        sub=${m('sub', 'A computer is where your agents run: your laptop, a server, a computer in the cloud, or an AIMEAT instance from the store. An agent can use only what its computer can do and what you allowed it.')} />

      ${removed && html`<${Stack} gap="small"><${Note} kind="message">${removed}<//>${madeThere.length > 0 && madeNote()}<//>`}
      ${accepting
        ? html`
          ${have}
          <${SubHeading} level=${2} id="machine-add" desc=${m('addLead', 'Your own laptop, computer or server. Agents run on it and can use the models it can access.')}>
            ${m('addTitle', 'Add a computer')}
          <//>
          <${BuyComputer} />
          <${DesktopApp} />
          <${SubHeading} level=${3} desc=${m('commandsDesc', 'For a server, or a computer the app does not run on. Run these two commands on it, approve the code it shows, and the computer appears on this page, where you give it a name.')}>
            <${HelpLabel} term="computer.commands">${siteLink('desktopApp') ? m('commandsTitle', 'Adding from the command line') : m('commandsOnly', 'Adding from the command line')}<//>
          <//>
          <${ConnectorSteps} session=${session} accepting=${true} />
          <${Note} kind="quiet">${m('addNote', 'The computer does work only while it is switched on.')}<//>`
        : html`<${Stack} gap="medium">${have}<${NoComputersHere} session=${session} /><//>`}

      ${storeHref() && html`
        <${SubHeading} level=${2} desc=${m('hostedDesc', 'Your own AIMEAT in the cloud. We keep it switched on, it runs your agents, and you install nothing. You buy it in the store.')}>
          ${m('hostedTitle', 'An AIMEAT instance')}
        <//>
        ${storeOpensSoon()
          ? html`<${Note} kind="quiet">${m('orderSoon', 'The store opens soon.')}<//>`
          : html`<${FormActions}><${Action} href=${storeHref()} newTab>${m('order', 'Go to the store →')}<//><//>`}`}

      <${ConfirmUI} />
    <//>`;
}
