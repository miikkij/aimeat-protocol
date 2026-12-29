/**
 * @file public/views/agents-hub/agents-page.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Agents page: every agent of the person in one place (canvas "Rakenna agenttisi",
 *   page Joulukuu 4, M1 and M2, accepted 2026-12-12; decision
 *   decision-agentit-sivulla-yksi-lista-ilman-lajiryhmi-rutiinit-ovat-age).
 *
 *   THE WHOLE WINDOW, ONE WORKING AREA. The list stands on the left (views/agents-hub/hub-list.js):
 *   "New agent" at its head, every agent, and the computers at its foot. Everything opens in the one
 *   large area beside it: the overview (hub-overview.js), one agent with its tabs (hub-area.js), the
 *   new-agent form and the computers (views/home/agent-new.js and machines.js, drawn `embedded`).
 *   No button leads to another page; the page uses the window's whole width.
 *
 *   THE ADDRESS is /v1/home?agents=1, the header's Agents link: `&a=<name>` opens one agent and
 *   `&t=<tab>` its tab, `&view=new` the new-agent form, `&view=computers` the computers (`&pc=<id>`
 *   brings one into view, `&pc=add` the way to add one), so a link
 *   and the browser's Back work. The old one-agent address (?agent=<name>) opens the agent here. The
 *   read is GET /v1/home/agents?all=1, the agent list GET /v1/agents?include=credentials and the
 *   home's "Waiting for you" (js/waiting-data.js). Live changes arrive on the node's event
 *   stream; nothing polls.
 *
 *   Composed from library components only; it has no sheet of its own.
 * @structure default AgentsPageView({ navigate })
 * @usage routed at /v1/home?agents=1 by spa.html; the header's Agents link
 * @version-history
 *   2026-12-29 — What came of a press on a waiting row is said in a toast, because the live update takes
 *     the row away (security review portion 90).
 *   v4.2.0 — 2026-12-26 — The new view (js/home-view.js): the first screen starts from a sentence and
 *     shows each agent's newest result (hub-start.js), a worker opens on its result (hub-now.js), and
 *     `&view=settings` holds sign-ins, basic agents and defaults (hub-all.js). `&s=<id>` opens work
 *     this AIMEAT does on a clock with no agent (hub-server-work.js), in both views, because a
 *     notification links there. The current view draws the same as before.
 *   2026-12-27 — Moved from views/home/ (folder boundaries).
 *   v4.1.1 — 2026-12-25 — Signed out, "Sign in" opens the sign-in dialog on this page; it went to the front page.
 *   v4.1.0 — 2026-12-12 — One low head row with the page's question mark (concept.agent); the panes
 *     reach the window's foot, measured as Messages measures them; the overview says how many things
 *     wait and how much was done today.
 *   v4.0.0 — 2026-12-12 — The whole window and one working area (canvas M1): the narrow panel goes
 *     for the agent's tabs; New agent and the computers open in the area; the address names the
 *     tab and the view.
 *   v3.0.0 — 2026-12-12 — One list with no groups, what stops each agent worked out once
 *     (hub-problem.js); the old one-agent address opens the agent here; the home and this page
 *     count agents the same way.
 *   v2.2.0 — 2026-12-12 — On one column the open agent's head opened its panel as a view of its own.
 *   v2.1.0 — 2026-12-12 — The agent list is read with include=credentials.
 *   v2.0.0 — 2026-12-12 — The Agents page as a messenger (wish-agentit-sivu-kanvaksen-mukaan-lista-keskustelu-paneeli-verkk).
 *   v1.0.0 — 2026-10-18 — Initial (Jouni, 2026-10-18: Messages and Agents in the header).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback, useRef } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { apiGet } from '/js/api.js';
import { useSession } from '/js/use-session.js';
import { getSession, openSignIn } from '/js/services/auth.js';
import { relayLiveUpdates } from '/lib/live-updates.js';
import { PageFrame } from '/components/PageFrame.js';
import { PageIntro } from '/components/PageIntro.js';
import { Spinner } from '/components/Spinner.js';
import { ErrorNote } from '/components/ErrorNote.js';
import { Note } from '/components/Note.js';
import { ToastBox, useToastState } from '/components/Toast.js';
import { FormActions } from '/components/Field.js';
import { Loud } from '/components/Action.js';
import { Panes, Pane, PaneHead, PaneScroll } from '/components/ConversationPane.js';
import { useWaiting } from '/js/waiting-data.js';
import { StopAllSection } from '/views/profile/fleet-tab.stop-all.js';
import { HubList } from '/views/agents-hub/hub-list.js';
import { HubOverview, AGENT_WAITS } from '/views/agents-hub/hub-overview.js';
import { HubArea, firstTab } from '/views/agents-hub/hub-area.js';
import { HubStart } from '/views/agents-hub/hub-start.js';
import { HubAll } from '/views/agents-hub/hub-all.js';
import { HubServerWork } from '/views/agents-hub/hub-server-work.js';
import { useHomeView } from '/js/home-view.js';
import { useAgentWork } from '/views/agents-hub/hub-work.js';
import { problemOf } from '/views/agents-hub/hub-problem.js';
import { w } from '/views/agents-hub/hub-words.js';
import { useMobileComposerKeyboard } from '/views/profile/inbox-tab/use-thread-ux.js';
import AgentNewView from '/views/home/agent-new.js';
import MachinesView from '/views/home/machines.js';

const PAGE = '/v1/home?agents=1';
/** The live-update domains that change what this page shows. */
const DOMAINS = ['agents', 'agent-tasks', 'agent-messages', 'open-items', 'scheduler'];

/** What the address opens: an agent (`a`, or the old page's `agent`), its tab (`t`), work of this AIMEAT (`s`), or a view. */
function readAddress() {
  const q = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '');
  return { name: q.get('a') || q.get('agent') || null, tab: q.get('t') || null, view: q.get('view') || null, pc: q.get('pc') || null, work: q.get('s') || null };
}

/** The recent tasks of one agent from the whole list's `recent`, in the shape problemOf reads. */
const recentOf = (hub, name) => (hub?.recent ?? []).filter((r) => r.agent === name)
  .map((r) => ({ id: r.id, title: r.title, status: r.status, updatedAt: r.updated_at }));

/** What stops each agent, by name (views/agents-hub/hub-problem.js); the open agent reads its own tasks. */
function problemsOf(hub, items, records, openName, openTasks) {
  const byName = new Map((records ?? []).map((r) => [r.name, r]));
  const failing = new Set(hub?.failing ?? []);
  const out = new Map();
  for (const it of items) {
    const tasks = it.name === openName && openTasks ? openTasks : recentOf(hub, it.name);
    const p = problemOf(it, byName.get(it.name), tasks, failing.has(it.name), hub?.connectors);
    if (p) out.set(it.name, p);
  }
  return out;
}

/** The overview's line in the head: how many things wait for the person, and how much was done today. */
function overviewLine(waits, recent) {
  const today = new Date().toDateString();
  const done = (recent ?? []).filter((r) => r.status === 'done' && new Date(r.updated_at).toDateString() === today).length;
  return [
    waits > 0 ? w('overview.waits', 'Waiting for you: {n}').replace('{n}', String(waits)) : w('overview.noWaits', 'Nothing waiting'),
    w('overview.doneToday', 'Done today: {n}').replace('{n}', String(done)),
  ].join(' · ');
}

/** Every agent as one row: the workers with their facts, the connected AIs with their record's picture. */
function itemsOf(hub, records) {
  const byName = new Map((records ?? []).map((r) => [r.name, r]));
  const workers = (hub?.workers ?? []).map((x) => ({ ...x, avatar: x.avatar ?? byName.get(x.name)?.avatar ?? null }));
  const connected = (hub?.connected ?? []).map((c) => {
    const r = byName.get(c.name);
    return { ...c, description: r?.description ?? '', avatar: r?.avatar ?? null };
  });
  return [...workers, ...connected];
}

export default function AgentsPageView({ navigate }) {
  const session = useSession();
  const [hub, setHub] = useState(null);
  const [records, setRecords] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [address, setAddress] = useState(readAddress());
  const [toast, setToast] = useState(/** @type {{ ok: boolean, text: string }|null} */ (null));
  // What came of a press on a waiting row: a toast is in sight wherever the pane is scrolled, and the
  // `toast` note above is drawn at the end of the pane.
  const [decided, sayDecided] = useToastState({ hold: true });
  const waiting = useWaiting(!!session);
  // The view the person uses (js/home-view.js): in the new one the first screen is hub-start.js, a
  // worker opens on its newest result, and view=settings holds what is about all agents.
  const focus = useHomeView(session?.owner) === 'focus';
  const showToast = (text, isError) => setToast({ ok: !isError, text });
  const selected = address.view ? null : address.name;
  // The open agent's work, read once for its tabs (views/agents-hub/hub-work.js).
  const openItem = hub && records && selected ? itemsOf(hub, records).find((it) => it.name === selected) ?? null : null;
  const work = useAgentWork(openItem);
  // The panes reach from their top to the window's foot, measured as Messages measures them, and
  // again when the list loads or another thing opens; on a phone the open pane keeps to the
  // visible area above the keyboard.
  useMobileComposerKeyboard(`${hub ? 1 : 0}:${selected ?? ''}:${address.view ?? ''}:${address.work ?? ''}`);

  const load = useCallback(async () => {
    try {
      const [data, list] = await Promise.all([apiGet('/v1/home/agents?all=1'), apiGet('/v1/agents?include=credentials')]);
      setHub(data?.data ?? null);
      setRecords(list?.data?.agents ?? []);
      setLoadError('');
    } catch (err) { setLoadError(err?.message || String(err)); }
  }, []);

  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => { if (session) loadRef.current(); }, [session]);
  // The page is a route of its own, so it opens the live stream itself (lib/live-updates.js).
  useEffect(() => (session ? relayLiveUpdates(() => getSession()?.jwt) : undefined), [session]);
  useEffect(() => {
    const handler = (e) => {
      const domains = e?.detail?.domains;
      if (session && (!domains || [...domains].some((d) => DOMAINS.includes(d)))) loadRef.current();
    };
    window.addEventListener('aimeat-live-update', handler);
    return () => window.removeEventListener('aimeat-live-update', handler);
  }, [session]);
  // The page stays mounted when only the query changes; it reads the address again then.
  useEffect(() => {
    const follow = () => setAddress(readAddress());
    window.addEventListener('aimeat-navigated', follow);
    window.addEventListener('popstate', follow);
    return () => { window.removeEventListener('aimeat-navigated', follow); window.removeEventListener('popstate', follow); };
  }, []);

  const go = useCallback((query) => navigate(query ? `${PAGE}&${query}` : PAGE), [navigate]);
  const open = useCallback((name) => go(name ? `a=${encodeURIComponent(name)}` : ''), [go]);
  const openTab = (tab) => go(`a=${encodeURIComponent(selected)}${tab && tab !== firstTab(openItem, focus) ? `&t=${tab}` : ''}`);
  const openWork = useCallback((id) => go(id ? `s=${encodeURIComponent(id)}` : ''), [go]);
  const openNew = () => go('view=new');
  const openComputers = (pc) => go(`view=computers${pc ? `&pc=${encodeURIComponent(pc)}` : ''}`);

  if (!session) {
    return html`
      <${PageFrame}>
        <${PageIntro} title=${w('title', 'Agents')} sub=${w('signIn', 'Sign in to see your agents.')} />
        <${FormActions}><${Loud} onClick=${() => openSignIn(navigate)}>${w('signInDo', 'Sign in')}<//><//>
      <//>`;
  }
  if (loadError && !hub) return html`<${PageFrame}><${ErrorNote} text=${loadError} /><//>`;
  if (!hub || !records) return html`<${PageFrame} loading=${true}><${Spinner} /><//>`;

  const items = itemsOf(hub, records);
  const item = selected ? items.find((it) => it.name === selected) ?? null : null;
  const record = item ? records.find((r) => r.name === item.name) ?? null : null;
  const agentWaits = (waiting.data?.items ?? []).filter((x) => AGENT_WAITS.has(x.kind)).length;
  const computers = hub.connectors ?? [];
  const onComputers = computers.filter((c) => c.online).length;
  const problems = problemsOf(hub, items, records, item?.name, work.tasks);

  let area;
  if (address.view === 'new') {
    area = html`<${Pane}><${PaneScroll}>
      <${AgentNewView} navigate=${navigate} embedded onDone=${(name) => { load(); open(name); }} onBack=${() => open(null)} />
    <//><//>`;
  } else if (address.view === 'computers') {
    area = html`<${Pane}><${PaneScroll}><${MachinesView} navigate=${navigate} embedded focus=${address.pc} /><//><//>`;
  } else if (address.view === 'settings') {
    area = html`<${HubAll} session=${session} computers=${computers} onComputers=${() => openComputers('add')} onOpen=${open} showToast=${showToast} />
      ${toast ? html`<${Note} kind="message" error=${!toast.ok}>${toast.text}<//>` : null}`;
  } else if (item) {
    area = html`<${HubArea} key=${item.name} item=${item} record=${record} work=${work} problem=${problems.get(item.name) ?? null}
      connectors=${computers} tab=${address.tab} onTab=${openTab} onChanged=${load} onAddComputer=${() => openComputers('add')} focus=${focus} navigate=${navigate} />`;
  } else if (selected) {
    area = html`<${Pane}><${Note} kind="quiet">${w('missing', 'You have no agent by that name.')}<//><//>`;
  } else if (address.work) {
    const job = (hub.server_work ?? []).find((s) => s.id === address.work);
    area = job ? html`<${HubServerWork} key=${job.id} work=${job} onChanged=${load} onGone=${() => openWork(null)} />`
      : html`<${Pane}><${Note} kind="quiet">${w('server.missing', 'This work has been removed.')}<//><//>`;
  } else {
    area = html`
      <${Pane}>
        <${PaneHead} name=${w('overview.title', 'Overview')} subject=${overviewLine(agentWaits + problems.size, hub.recent)} />
        <${PaneScroll}>
          ${focus
            ? html`<${HubStart} data=${hub} waiting=${waiting.data} items=${items} problems=${problems} computers=${computers}
                navigate=${navigate} sayDecided=${sayDecided} onOpen=${open} onOpenServer=${openWork} onDone=${(name) => { load(); open(name); }}
                onServerDone=${async (id) => { await load(); openWork(id); }} onSettings=${() => go('view=settings')} />`
            : html`<${HubOverview} data=${hub} waiting=${waiting.data} items=${items} problems=${problems} navigate=${navigate} sayDecided=${sayDecided} onOpen=${open} />`}
          <${StopAllSection} showToast=${showToast} />
          ${toast ? html`<${Note} kind="message" error=${!toast.ok}>${toast.text}<//>` : null}
        <//>
      <//>`;
  }

  return html`
    <${PageFrame} width="full">
      <${PageIntro} compact help="concept.agent" title=${w('title', 'Agents')}
        sub=${[
          (items.length === 1 ? w('sub.one', '1 agent') : w('sub.many', '{n} agents').replace('{n}', String(items.length))),
          computers.length ? w('sub.computers', 'Computers on: {on} of {all}').replace('{on}', String(onComputers)).replace('{all}', String(computers.length)) : '',
        ].filter(Boolean).join(' · ')} />
      <${Panes} open=${!!selected || !!address.view || !!address.work}backLabel=${w('back', 'All agents')} onBack=${() => open(null)}
        side=${html`<${HubList} items=${items} problems=${problems} waitingCount=${agentWaits + problems.size}
          selected=${selected} view=${address.view} pc=${address.pc} computers=${computers} results=${focus}
          serverWork=${focus ? hub.server_work : undefined} work=${address.work} onOpenServer=${openWork}
          onOpen=${open} onOverview=${() => open(null)} onNew=${openNew} onComputers=${openComputers} />`}>
        ${area}
      <//>
      <${ToastBox} toast=${decided} hold />
    <//>`;
}
