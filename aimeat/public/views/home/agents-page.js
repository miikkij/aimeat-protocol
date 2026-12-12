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
 *   agent in four groups on the left (views/agents-hub/hub-list.js), opens the overview first (what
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
import { agentNeedsAttention } from '/js/services/agents.js';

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

/** The agent the address opens, or null for the overview. */
const openedName = () => new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '').get('a') || null;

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
  const agentWaits = (waiting.data?.items ?? []).filter((x) => ['agent_proposal', 'agent_sign_in', 'agent_task', 'workflow_input'].includes(x.kind)).length;
  const onComputers = (hub.connectors ?? []).filter((c) => c.online).length;
  // The overview's one note about agents whose sign-in or permission needs the person counts as one wait.
  const stuckWait = records.some((r) => !r.stopped && agentNeedsAttention(r)) ? 1 : 0;

  const panel = item ? html`<${HubPanel} key=${'panel-' + item.name} item=${item} record=${record} tasks=${work.tasks}
      onChanged=${() => { work.reload(); load(); }} />` : null;
  // On one column the open pane covers the whole screen, so the panel is a view of its own there,
  // reached from the agent's head and left by its own way back.
  const pane = item && oneColumn && panelShown
    ? html`
      <${Pane}>
        <${PaneHead} name=${item.display_name || item.name} subject=${w('panelDoor', 'Activity and connections')}>
          <${Action} small onClick=${() => setPanelShown(false)}>↩ ${w('panelBack', 'Back to the conversation')}<//>
        <//>
        <${PaneScroll}>${panel}<//>
      <//>`
    : item
    ? html`<${HubAgent} key=${item.name} item=${item} record=${record} work=${work} onChanged=${load}
        onPanel=${oneColumn ? () => setPanelShown(true) : undefined} />`
    : selected
      ? html`<${Pane}><${Note} kind="quiet">${w('missing', 'You have no agent by that name.')}<//><//>`
      : html`
        <${Pane}>
          <${PaneHead} name=${w('overview.title', 'Overview')} subject=${w('overview.sub', 'What waits for you and what your agents did')} />
          <${PaneScroll}>
            <${HubOverview} data=${hub} waiting=${waiting.data} items=${items} records=${records} navigate=${navigate} onOpen=${open} />
            <${StopAllSection} showToast=${(text, isError) => setToast({ ok: !isError, text })} />
            ${toast ? html`<${Note} kind="message" error=${!toast.ok}>${toast.text}<//>` : null}
          <//>
        <//>`;

  return html`
    <${PageFrame}>
      <${PageIntro} title=${w('title', 'Agents')}
        sub=${w('sub', '{n} agents. {on} of your computers are on.').replace('{n}', String(items.length)).replace('{on}', String(onComputers))} />
      <${FormActions}>
        <${Loud} href="/v1/home?new-agent=1">${w('new', 'New agent')}<//>
        <${Action} href="/v1/home?computers=1">${w('computers', 'Your computers')}<//>
      <//>
      <${Beside} narrow side=${oneColumn ? null : panel}>
        <${Panes} open=${!!selected} backLabel=${w('back', 'All agents')} onBack=${() => open(null)}
          side=${html`<${HubList} items=${items} failing=${hub.failing ?? []} waitingCount=${agentWaits + (hub.failing ?? []).length + stuckWait}
            selected=${selected} onOpen=${open} onOverview=${() => open(null)} />`}>
          ${pane}
        <//>
      <//>
    <//>`;
}
