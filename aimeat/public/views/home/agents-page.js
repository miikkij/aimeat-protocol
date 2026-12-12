/**
 * @file public/views/home/agents-page.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Agents page: every agent of the person in one place, as a messenger (canvas
 *   "Rakenna agenttisi", pages Joulukuu and Joulukuu 2, accepted 2026-12-12; decision
 *   decision-agenttij-rjestelm-nelj-lajia-yksi-agenttisivu-yksi-ty-n-mall).
 *
 *   ONE PAGE IN PLACE OF THREE. The home's Agents page, the Agents page of Settings & Controls and the
 *   Agent status page each listed the agents and each counted something else. This page lists every
 *   agent in one list on the left (views/agents-hub/hub-list.js), opens the overview first (what
 *   waits for the person, what the agents did, the stop for all of them: hub-overview.js), and opens
 *   one agent as a conversation with its panel beside it (hub-agent.js, hub-panel.js).
 *
 *   THE ADDRESS stays /v1/home?agents=1, the header's Agents link; `&a=<name>` opens one agent, so a
 *   link to an agent and the browser's Back work. The read is GET /v1/home/agents?all=1, the agent
 *   list GET /v1/agents (permissions, task start, avatar) and the home's "Waiting for you"
 *   (views/home/waiting-data.js, the same cache the top bar reads). Live changes arrive on the
 *   node's event stream; nothing polls.
 *
 *   Composed from library components only; it has no sheet of its own.
 * @structure default AgentsPageView({ navigate })
 * @usage routed at /v1/home?agents=1 by spa.html; the header's Agents link
 * @version-history
 *   v3.0.0 — 2026-12-12 — One list with no groups, what stops each agent worked out once
 *     (hub-problem.js) and shown in its row, in the overview and over its conversation; the old
 *     one-agent address (?agent=<name>) opens the agent here; the head line counts agents and
 *     computers in words that read right for one and for many
 *     (decision-agentit-sivulla-yksi-lista-ilman-lajiryhmi-rutiinit-ovat-age, canvas Joulukuu 3).
 *   v2.2.0 — 2026-12-12 — On one column (a phone, a narrow window) the open agent's head opens its
 *     panel as a view of its own, with a way back to the conversation; the panel stood under the list
 *     there and the full-screen pane covered it.
 *   v2.1.0 — 2026-12-12 — The agent list is read with include=credentials, so the overview names the
 *     agents whose sign-in ran out (views/agents-hub/hub-overview.js).
 *   v2.0.0 — 2026-12-12 — The Agents page as a messenger: the list in four groups, the overview, one
 *     agent as a conversation with its panel (wish-agentit-sivu-kanvaksen-mukaan-lista-keskustelu-paneeli-verkk).
 *   v1.0.0 — 2026-10-18 — Initial (Jouni, 2026-10-18: Messages and Agents in the header).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback, useRef } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { apiGet } from '/js/api.js';
import { useSession } from '/js/use-session.js';
import { getSession } from '/js/services/auth.js';
import { relayLiveUpdates } from '/lib/live-updates.js';
import { PageFrame } from '/components/PageFrame.js';
import { PageIntro } from '/components/PageIntro.js';
import { Spinner } from '/components/Spinner.js';
import { ErrorNote } from '/components/ErrorNote.js';
import { Note } from '/components/Note.js';
import { FormActions } from '/components/Field.js';
import { Loud, Action } from '/components/Action.js';
import { Panes, Pane, PaneHead, PaneScroll } from '/components/ConversationPane.js';
import { useWaiting } from '/views/home/waiting-data.js';
import { StopAllSection } from '/views/profile/fleet-tab.stop-all.js';
import { HubList } from '/views/agents-hub/hub-list.js';
import { HubOverview } from '/views/agents-hub/hub-overview.js';
import { HubAgent } from '/views/agents-hub/hub-agent.js';
import { HubPanel } from '/views/agents-hub/hub-panel.js';
import { useAgentWork } from '/views/agents-hub/hub-work.js';
import { Beside } from '/components/Layout.js';
import { w } from '/views/agents-hub/hub-words.js';
import { problemOf } from '/views/agents-hub/hub-problem.js';
import { AGENT_WAITS } from '/views/agents-hub/hub-overview.js';

const PAGE = '/v1/home?agents=1';
/** The live-update domains that change what this page shows. */
const DOMAINS = ['agents', 'agent-tasks', 'open-items', 'scheduler'];

/** Under this width Beside is one column and Panes shows one pane over the whole screen (layout.css,
 *  conversation-pane.css), so the panel is reached from the open agent's head instead. */
const ONE_COLUMN = '(max-width: 899px)';

/** Whether the page is one column now, following the window as it is resized. */
function useOneColumn() {
  const queryOf = () => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(ONE_COLUMN) : null);
  const [one, setOne] = useState(() => !!queryOf()?.matches);
  useEffect(() => {
    const query = queryOf();
    if (!query) return undefined;
    const follow = () => setOne(query.matches);
    query.addEventListener('change', follow);
    return () => query.removeEventListener('change', follow);
  }, []);
  return one;
}

/** The agent the address opens, or null for the overview. `agent=` is the old one-agent page's
 *  address, which spa.html now routes here, so a link or bookmark to it opens the agent on this page. */
const openedName = () => {
  const q = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '');
  return q.get('a') || q.get('agent') || null;
};

/** The recent tasks of one agent from the whole list's `recent`, in the shape problemOf reads. */
const recentOf = (hub, name) => (hub?.recent ?? []).filter((r) => r.agent === name)
  .map((r) => ({ id: r.id, title: r.title, status: r.status, updatedAt: r.updated_at, createdAt: r.created_at }));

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
  const oneColumn = useOneColumn();
  // On one column: whether the open agent shows its panel instead of its conversation.
  const [panelShown, setPanelShown] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [selected, setSelected] = useState(openedName());
  const [toast, setToast] = useState(/** @type {{ ok: boolean, text: string }|null} */ (null));
  const waiting = useWaiting(!!session);
  // The open agent's work, read once for its conversation and its panel (views/agents-hub/hub-work.js).
  const openItem = hub && records && selected ? itemsOf(hub, records).find((it) => it.name === selected) ?? null : null;
  const work = useAgentWork(openItem);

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
  // The page stays mounted when only the query changes; it reads the agent from the address then.
  useEffect(() => {
    const follow = () => { setSelected(openedName()); setPanelShown(false); };
    window.addEventListener('aimeat-navigated', follow);
    window.addEventListener('popstate', follow);
    return () => { window.removeEventListener('aimeat-navigated', follow); window.removeEventListener('popstate', follow); };
  }, []);

  const open = useCallback((name) => { navigate(name ? `${PAGE}&a=${encodeURIComponent(name)}` : PAGE); }, [navigate]);

  if (!session) {
    return html`
      <${PageFrame}>
        <${PageIntro} title=${w('title', 'Agents')} sub=${w('signIn', 'Sign in to see your agents.')} />
        <${FormActions}><${Loud} onClick=${() => navigate('/v1/portal')}>${w('signInDo', 'Sign in')}<//><//>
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
  const reloadAll = () => { work.reload(); load(); };

  const panel = item ? html`<${HubPanel} key=${'panel-' + item.name} item=${item} record=${record} tasks=${work.tasks}
      connectors=${computers} onChanged=${reloadAll} />` : null;
  // On one column the open pane covers the whole screen, so the panel is a view of its own there,
  // reached from the agent's head and left by its own way back.
  const pane = item && oneColumn && panelShown
    ? html`
      <${Pane}>
        <${PaneHead} name=${item.display_name || item.name} subject=${w('panelDoor', 'What it does and what it reaches')}>
          <${Action} small onClick=${() => setPanelShown(false)}>↩ ${w('panelBack', 'Back to the conversation')}<//>
        <//>
        <${PaneScroll}>${panel}<//>
      <//>`
    : item
    ? html`<${HubAgent} key=${item.name} item=${item} record=${record} work=${work} onChanged=${load}
        problem=${problems.get(item.name) ?? null} connectors=${computers}
        onPanel=${oneColumn ? () => setPanelShown(true) : undefined} />`
    : selected
      ? html`<${Pane}><${Note} kind="quiet">${w('missing', 'You have no agent by that name.')}<//><//>`
      : html`
        <${Pane}>
          <${PaneHead} name=${w('overview.title', 'Overview')} subject=${w('overview.sub', 'What waits for you and what your agents did')} />
          <${PaneScroll}>
            <${HubOverview} data=${hub} waiting=${waiting.data} items=${items} problems=${problems} navigate=${navigate} onOpen=${open} />
            <${StopAllSection} showToast=${(text, isError) => setToast({ ok: !isError, text })} />
            ${toast ? html`<${Note} kind="message" error=${!toast.ok}>${toast.text}<//>` : null}
          <//>
        <//>`;

  return html`
    <${PageFrame}>
      <${PageIntro} title=${w('title', 'Agents')}
        sub=${[
          (items.length === 1 ? w('sub.one', '1 agent') : w('sub.many', '{n} agents').replace('{n}', String(items.length))),
          computers.length ? w('sub.computers', 'Computers on: {on} of {all}').replace('{on}', String(onComputers)).replace('{all}', String(computers.length)) : '',
        ].filter(Boolean).join(' · ')} />
      <${FormActions}>
        <${Loud} href="/v1/home?new-agent=1">${w('new', 'New agent')}<//>
        <${Action} href="/v1/home?computers=1">${w('computers', 'Your computers')}<//>
      <//>
      <${Beside} narrow side=${oneColumn ? null : panel}>
        <${Panes} open=${!!selected} backLabel=${w('back', 'All agents')} onBack=${() => open(null)}
          side=${html`<${HubList} items=${items} problems=${problems} waitingCount=${agentWaits + problems.size}
            selected=${selected} onOpen=${open} onOverview=${() => open(null)} />`}>
          ${pane}
        <//>
      <//>
    <//>`;
}
