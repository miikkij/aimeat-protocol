/**
 * @file public/views/admin.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Admin Dashboard SPA view — sidebar layout with data preloading and tab components.
 * @structure Single `loadAll` fetches all dashboard data; tabs render slices of it. SSE
 *            live-updates trigger a debounced, silent background refresh.
 * @version-history
 *   v1.24.0 — 2026-12-10 — The operator menu in ten groups by task, Essentials first (Overview, Config,
 *     Security, Compliance, Front page, Accounts and operators); the old Node group of 23 pages is
 *     gone (wish-operator-menu-grouped-by-task-essentials-first). A group closes on a press of its
 *     name and stays closed on the next visit, and the empty menu find lists every page A to Z.
 *     The page ids, and so every saved `?tab=` link, are unchanged.
 *   v1.23.1 — 2026-12-06 — A link from another page keeps its target's parameter (Config's `q`, Themes'
 *     `view=fonts`); only a press in the menu or the menu find opens a page with its `?tab=` alone.
 *   v1.23.0 — 2026-12-05 — A press on a menu item shows that page at its start, also when it is the
 *     page already open (an opened record stayed open and the press did nothing), and the address
 *     names the page alone.
 *   v1.22.0 — 2026-12-04 — The page "Cultivar parts" (cultivar), under Data after Apps: the parts made
 *     from apps in steady use, their tests, the apps that hold them and the apps worth a reading. A
 *     page's menu entry may name its concept (`help: 'concept.<thing>'`): the page's question mark
 *     then stands after the title words and opens that explanation (page-guidance.md), and the
 *     page start carries the same concept. Cultivar is the first page with one.
 *   v1.21.0 — 2026-12-01 — The page "App addresses" (app-domains): apps on their owners' own domains.
 *   v1.20.1 — 2026-12-01 — A boards list that fails (503 with the extended features off) no longer shows the
 *     page as "you need the operator role"; access is decided on the answer's status and code, not its words.
 *   v1.20.0 — 2026-11-19 — The page "Customer due diligence" (aml, views/admin/aml-tab.js) after
 *     Compliance: the sanctions lists and each obliged organism's customer cards, counted, never named.
 *   v1.19.0 — 2026-11-19 — The contents rail ("On this page") beside every admin page with two or
 *     more sections, read from the sections the page drew (ContentsRail kit mode), as on the Settings &
 *     Controls pages; on a narrow screen the closed row over the page. Config keeps its own index.
 *   v1.19.0 — 2026-11-20 — The `value` page (views/admin/value-tab.js): what the node is used for and
 *     when, what happened to what AI made here, and what data passed through.
 *   v1.18.0 — 2026-11-14 — The `help` page (views/admin/help-tab.js): Ask someone who knows, its
 *     settings, report and status.
 *   v1.17.0 — 2026-11-09 — Every admin page starts with PageStart (`pageStart.admin.<id>.*`: what the
 *     page is for, a prompt for the operator's own AI, what follows, and "Explain this page to me"),
 *     and a head paragraph (`admin.pageHead.<id>`) where the page had no sentence of its own
 *     (guidance audit 2026-11-09).
 *   v1.16.0 — 2026-11-07 — The page "Receivers" (receivers) after Open to the internet: every address an
 *     outside program writes into an owner's data with, the setting that decides who may make one, and
 *     the operator's stop, start and decision (wish-vastaanottimet-receivers-ulkopuolinen-ohjelma-kirjoittaa-yht).
 *   v1.15.0 — 2026-10-29 — The page "File storage" (file-stores) after Database: where stored files
 *     keep their bytes, moving older files out of the database, and people's own storage
 *     (wish-tiedostot-azure-blob-storageen-tai-aws-s3-een-noden-yhteinen).
 *   v1.14.0 — 2026-10-25 — The page "Open to the internet" (internet-openings) after Security: the apps
 *     a closed node opens to everyone, and the requests waiting for an operator.
 *   v1.13.1 — 2026-10-24 — The live stream reaches the tabs: each change is relayed as the window
 *     event 'aimeat-live-update' with its domains, as the profile page does. The tabs that listen for
 *     it never heard one on this page (found with the Compliance records dialog, C7.7).
 *   v1.13.0 — 2026-10-14 — The menu find under the node id (components/MenuFind.js): typing narrows the
 *     operator menu to the pages, the Config settings and the Settings & Controls pages that match; a
 *     chosen setting opens Config searched for it (wish-pikahaku-settings-controls-ja-admin-sivuille).
 *   v1.12.0 — 2026-09-27 — The frame and the side menu are components (OperatorFrame, OperatorMenu):
 *     the menu keeps its look and gains the heading "Operator menu" (Jouni, 2026-09-27); the page
 *     writes no class.
 *   v1.11.0 — 2026-09-24 — Themes & Styles in the Design group (UI consolidation phase 4).
 *   v1.10.0 — 2026-09-23 — A Design group with aimeat-design-lab (the library view).
 *   v1.8.0 -- 2026-09-13 -- Compose the existing page title with poster-page-title.
 *   v1.9.0 — 2026-09-09 — The marketplace stats fetch goes: its route was deleted, and nothing here
 *     ever rendered the value it loaded.
 *   v1.8.0 — 2026-09-05 — The sign-in card's lock emoji goes: no emoji anywhere in the interface.
 *   v1.5.0 — 2026-07-16 — Drop the per-item emoji icons from the sidebar nav and page title
 *     (label-only menu — the icons added visual noise without aiding scanning).
 *   v1.1.0 — 2026-06-18 — Debounce + silence SSE-driven refresh so busy nodes don't flicker "Loading…".
 *   v1.1.1 — 2026-06-19 — JSDoc type annotations for frontend type-checking
 *   v1.2.0 — 2026-06-24 — Add Applications moderation tab (operator hide/restore apps).
 *   v1.3.0 — 2026-07-05 — Add "AI Apps Usage" tab (operator cross-user AI-spend charts).
 *   v1.4.0 — 2026-07-11 — Replace the "AI Apps Usage" nav entry with a unified "Usage" tab
 *     (agent LLM ledger + AI apps spend, two labeled never-summed sections).
 *   v1.6.0 — 2026-08-17 — Metrics tab: the /v1/metrics Prometheus exposition rendered as a page.
 *   v1.7.0 — 2026-08-31 — The poster frame (design canvas "AIMEAT Hallinnan kehys"): the refresh
 *     becomes the quiet underlined word (.adm-refresh), the clock a mono reading (.adm-time),
 *     and the access-denied heading loses its emoji.
 */
import { h } from 'preact';
import { useState, useEffect, useCallback, useRef } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { OperatorFrame } from '/components/OperatorFrame.js';
import { OperatorMenu } from '/components/OperatorMenu.js';
import { MenuFind } from '/components/MenuFind.js';
import { loadPlaces, placeWords, indexGroups } from '/js/services/places.js';
import { ErrorNote } from '/components/ErrorNote.js';
import { Note } from '/components/Note.js';
import { HelpTip } from '/components/HelpTip.js';
import { PageStart, PageInfo } from '/components/PageStart.js';
import { Rail } from '/components/Rail.js';
import { railFold } from '/components/SettingsPage.js';
import { useRailSections, contentsRail } from '/components/ContentsRail.js';
import { getSession, onAuthChange } from '/js/services/auth.js';
import * as api from '/js/services/admin.js';
import { connect, disconnect, onUpdate, offUpdate } from '/lib/live-updates.js';

// ── Tab components (loaded eagerly — admin pages are lightweight) ──
import OverviewTab     from './admin/overview-tab.js';
import EconomyTab      from './admin/economy-tab.js';
import ConfigTab, { configLabel, configGroupLabel } from './admin/config-tab.js';
import SecurityTab     from './admin/security-tab.js';
import InternetOpeningsTab from './admin/internet-openings-tab.js';
import AppDomainsTab from './admin/app-domains-tab.js';
import CultivarTab from './admin/cultivar-tab.js';
import ReceiversAdminTab from './admin/receivers-tab.js';
import ComplianceTab   from './admin/compliance-tab.js';
import AmlAdminTab     from './admin/aml-tab.js';
import HelpAdminTab    from './admin/help-tab.js';
import CorsTab         from './admin/cors-tab.js';
import MaintenanceTab  from './admin/maintenance-tab.js';
import HooksTab        from './admin/hooks-tab.js';
import PortalTab       from './admin/portal-tab.js';
import DiscoveryTab    from './admin/discovery-tab.js';
import StatsTab        from './admin/stats-tab.js';
import DatabaseTab     from './admin/database-tab.js';
import FileStoresTab   from './admin/file-stores-tab.js';
import MetricsTab      from './admin/metrics-tab.js';
import UsageTab        from './admin/usage-tab.js';
import ValueTab        from './admin/value-tab.js';
import OwnersTab       from './admin/owners-tab.js';
import AgentsTab       from './admin/agents-tab.js';
import GhiiTab         from './admin/ghii-tab.js';
import OrganismOwnershipTab from './admin/organism-ownership-tab.js';
import SsoTab from './admin/sso-tab.js';
import ActionsTab      from './admin/actions-tab.js';
import BoardsTab       from './admin/boards-tab.js';
import ChatInstancesTab from './admin/chat-instances-tab.js';
import RealtimeTab     from './admin/realtime-tab.js';
import WorkTab         from './admin/work-tab.js';
import MessagesAdminTab from './admin/messages-tab.js';
import EmailTab        from './admin/email-tab.js';
import PushTab         from './admin/push-tab.js';
import DirectoryTab    from './admin/directory-tab.js';
import ExtensionsTab   from './admin/extensions-tab.js';
import CortexTab       from './admin/cortex-tab.js';
import CsmTab          from './admin/csm-tab.js';
import MsmTab          from './admin/msm-tab.js';
import FederationTab   from './admin/federation-tab.js';
import GenesisTab      from './admin/genesis-tab.js';
import ConsulTab       from './admin/consul-tab.js';
import SchedulerTab      from './admin/scheduler-tab.js';
import KnowledgeAdminTab from './admin/knowledge-tab.js';
import PromptsTab        from './admin/prompts-tab.js';
import PackagesAdminTab  from './admin/packages-tab.js';
import MemoryAdminTab    from './admin/memory-tab.js';
import CapabilitiesAdminTab from './admin/capabilities-tab.js';
import AgentTasksAdminTab from './admin/agent-tasks-tab.js';
import SharingGroupsAdminTab from './admin/sharing-groups-tab.js';
import AgentIntegrationAdminTab from './admin/agent-integration-tab.js';
import SubdomainsAdminTab from './admin/subdomains-tab.js';
import DesignLabTab from './admin/design-lab-tab.js';
import ThemesTab from './admin/themes-tab.js';
import AppsAdminTab        from './admin/apps-tab.js';
import SkillsAdminTab      from './admin/skills-tab.js';
import { swallowed } from '/js/swallowed.js';

// ── Sidebar nav structure ──
/** Old tab words that still have to work in a saved link, mapped to the page they became. */
const TAB_ALIASES = { services: 'extensions' };
// The address parameters a link from another page sets for its target page, which reads them at its
// start: Config opens searched on `q`, Themes & Styles on its fonts tab with `view=fonts`.
const LINK_TARGETS = { config: ['q'], themes: ['view'] };

// The groups follow what the operator came to do, the pages opened most first (Jouni, 2026-12-10):
// Essentials at the top, then people, reach from the internet, communication, knowledge and work,
// apps and extensions, observing, operating the machine, federation and the look. A page's `id` is
// its `?tab=` word and never changes with its group, so a saved link still opens it.
const NAV_GROUPS = [
  { key: 'dashboard.navEssentials', items: [
    { id: 'overview',     key: 'dashboard.overview',   component: OverviewTab },
    { id: 'config',       key: 'dashboard.config',     component: ConfigTab },
    { id: 'security',     key: 'admin.security.title',  component: SecurityTab },
    { id: 'compliance',   key: 'admin.compliance.title', component: ComplianceTab },
    { id: 'portal',       key: 'dashboard.portal',     component: PortalTab },
    { id: 'owners',       key: 'dashboard.owners',     component: OwnersTab,  count: 'owners' },
  ]},
  { key: 'dashboard.navPeople', items: [
    { id: 'agents',  key: 'dashboard.agents',  component: AgentsTab,  count: 'agents' },
    { id: 'ghii',    key: 'dashboard.ghii',    component: GhiiTab,    count: 'ghii' },
    { id: 'agent-integration', key: 'admin.tabs.agentIntegration', component: AgentIntegrationAdminTab },
    { id: 'sso', key: 'dashboard.ssoTab', component: SsoTab },
    { id: 'org-ownership', key: 'admin.tabs.orgOwnership', component: OrganismOwnershipTab },
    { id: 'sharing-groups', key: 'dashboard.sharingGroupsTab', component: SharingGroupsAdminTab },
    { id: 'aml',          key: 'admin.aml.title',       component: AmlAdminTab },
  ]},
  { key: 'dashboard.navReach', items: [
    { id: 'internet-openings', key: 'admin.internetOpenings.title', component: InternetOpeningsTab },
    { id: 'app-domains',  key: 'admin.appDomains.title', component: AppDomainsTab },
    { id: 'subdomains',   key: 'admin.subdomains.title', component: SubdomainsAdminTab },
    { id: 'cors',         key: 'dashboard.cors',       component: CorsTab },
    { id: 'discovery',    key: 'dashboard.seo.tab',    component: DiscoveryTab },
    { id: 'receivers',    key: 'receivers.admin.title', component: ReceiversAdminTab },
  ]},
  { key: 'dashboard.navCommunication', items: [
    { id: 'email',  key: 'dashboard.email',  component: EmailTab },
    { id: 'push',   key: 'dashboard.push',   component: PushTab },
    { id: 'messages',      key: 'admin.messages.title',    component: MessagesAdminTab },
    { id: 'help',         key: 'admin.help.title',      component: HelpAdminTab },
    { id: 'chatInstances', key: 'dashboard.chatInstances', component: ChatInstancesTab,  count: 'chatInstances' },
    { id: 'boards',        key: 'dashboard.boards',        component: BoardsTab,         count: 'boards' },
    { id: 'realtime',      key: 'dashboard.realtime',      component: RealtimeTab,       count: 'rooms' },
  ]},
  { key: 'dashboard.navKnowledge', items: [
    { id: 'memory-admin',  key: 'dashboard.memoryAdmin',   component: MemoryAdminTab },
    { id: 'knowledge',   key: 'knowledge.operator.tabLabel', component: KnowledgeAdminTab },
    { id: 'work',          key: 'dashboard.work',          component: WorkTab,           count: 'work' },
    { id: 'agent-tasks',  key: 'dashboard.agentTasksTab', component: AgentTasksAdminTab },
    { id: 'actions',       key: 'dashboard.actions',       component: ActionsTab,        count: 'actions' },
    { id: 'capabilities', key: 'capabilities.adminTitle', component: CapabilitiesAdminTab },
  ]},
  { key: 'dashboard.navApps', items: [
    { id: 'apps',         key: 'admin.apps.title',        component: AppsAdminTab },
    { id: 'packages',    key: 'dashboard.packagesTab',      component: PackagesAdminTab },
    { id: 'skills',      key: 'dashboard.skills.tabLabel',  component: SkillsAdminTab },
    { id: 'extensions',  key: 'dashboard.extensionsTab',  component: ExtensionsTab },
    { id: 'cortex',      key: 'dashboard.cortexTab',      component: CortexTab },
    { id: 'cultivar',     key: 'admin.cultivar.title',    component: CultivarTab, help: 'concept.cultivar' },
    { id: 'csm',         key: 'dashboard.csmManagement',  component: CsmTab },
    { id: 'msm', key: 'dashboard.msmManagement', component: MsmTab, count: 'msm' },
    { id: 'prompts',      key: 'dashboard.promptsTab', component: PromptsTab },
  ]},
  { key: 'dashboard.navObserve', items: [
    { id: 'stats',        key: 'dashboard.stats',      component: StatsTab },
    { id: 'usage',        key: 'dashboard.usage',      component: UsageTab },
    { id: 'value',        key: 'dashboard.valueTab',   component: ValueTab },
    { id: 'economy',      key: 'dashboard.economy',    component: EconomyTab },
    { id: 'metrics',      key: 'dashboard.metrics',    component: MetricsTab },
  ]},
  { key: 'dashboard.navOperations', items: [
    { id: 'maintenance',  key: 'dashboard.maintenance',component: MaintenanceTab },
    { id: 'database',     key: 'dashboard.database',   component: DatabaseTab },
    { id: 'file-stores',  key: 'admin.fileStores.title', component: FileStoresTab },
    { id: 'scheduler', key: 'dashboard.scheduler', component: SchedulerTab },
    { id: 'hooks',        key: 'dashboard.hooks',      component: HooksTab },
    { id: 'consul',    key: 'dashboard.consul',    component: ConsulTab },
  ]},
  { key: 'dashboard.navFederation', items: [
    { id: 'federation', key: 'dashboard.federation', component: FederationTab, count: 'peers' },
    { id: 'genesis',    key: 'dashboard.genesis',    component: GenesisTab,    count: 'genesis' },
    { id: 'directory',   key: 'dashboard.directory',      component: DirectoryTab },
  ]},
  // The look of the node's own interface: the design lab shows and decides the parts' looks, Themes &
  // Styles manages the themes the pages wear (two views, Jouni 2026-09-23).
  { key: 'dashboard.navDesign', items: [
    { id: 'design-lab', key: 'dashboard.designLab', component: DesignLabTab },
    { id: 'themes', key: 'dashboard.themes', component: ThemesTab },
  ]},
];

/**
 * The start of every admin page (page-guidance.md): the head paragraph where the page has no
 * sentence of its own (`admin.pageHead.<id>`), and PageStart under `pageStart.admin.<id>.*`.
 */
function AdminStart({ id, title, help }) {
  const headKey = `admin.pageHead.${id}`;
  const head = t(headKey);
  const desc = head && head !== headKey ? head : '';
  return html`
    <${PageInfo.Provider} value=${{ title, desc, help: help || '' }}>
      ${desc ? html`<${Note} kind="lead">${desc}<//>` : null}
      <${PageStart} id=${`admin.${id}`} />
    <//>`;
}

// The pages that draw an index of their own and get no contents rail: Config lists its groups in
// its own left index, a special case (Jouni, 2026-11-19).
const OWN_INDEX = new Set(['config']);

// Page title lookup
const PAGE_TITLES = {};
NAV_GROUPS.forEach(g => g.items.forEach(i => {
  PAGE_TITLES[i.id] = { key: i.key };
}));

export default function Admin({ navigate, locale }) {
  const [session, setSession] = useState(null);
  const [activePage, setActivePage] = useState('overview');
  const [data, setData] = useState(null);
  const [counts, setCounts] = useState({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [accessDenied, setAccessDenied] = useState(false);
  const [lastUpdate, setLastUpdate] = useState(null);
  const mountRef = useRef(true);
  const retriedRef = useRef(false);
  const reloadTimerRef = useRef(null);
  // The menu find: the index of places (public/data/places.json) for the Settings & Controls pages,
  // and the words a chosen Config setting puts into that page's search.
  const [placesIndex, setPlacesIndex] = useState(null);
  const [configFind, setConfigFind] = useState(null);
  useEffect(() => { loadPlaces().then(setPlacesIndex); }, []);
  // The contents rail beside the page ("On this page"): the page's own numbered sections, read from
  // what it drew (components/ContentsRail.js, kit mode). Config keeps its own index of groups.
  const [railRoot, setRailRoot] = useState(null);
  const ownIndex = OWN_INDEX.has(activePage);
  const railSections = useRailSections(ownIndex ? null : railRoot, { kit: true });

  // Auth listener
  useEffect(() => {
    const s = getSession();
    if (s) setSession(s);
    return onAuthChange(() => {
      const fresh = getSession();
      setSession(fresh);
      // Reset retry flag so loadAll can attempt token refresh again
      retriedRef.current = false;
    });
  }, []);

  // URL tab param. A renamed tab keeps its old word here, so a link somebody saved or wrote into a
  // note still lands on the page: ?tab=services is the Extensions page.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const asked = params.get('tab');
    const tab = TAB_ALIASES[asked] || asked;
    if (tab) {
      const flat = NAV_GROUPS.flatMap(g => g.items);
      if (flat.some(i => i.id === tab)) setActivePage(tab);
    }
  }, []);

  // Cleanup
  useEffect(() => { mountRef.current = true; return () => { mountRef.current = false; }; }, []);

  // Load all data — server-side auth is the source of truth.
  // `silent` skips the loading spinner so SSE-driven background refreshes don't
  // flicker the "Loading…" button on busy nodes (only manual refresh shows it).
  const loadAll = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    setAccessDenied(false);
    try {
      // Phase 1: critical data — getDashboard is the auth gate, and the only one. The boards list
      // answers 503 when the operator turned the extended features off, and its message names the
      // operator; in the same Promise.all it failed the whole page as "you need the operator role".
      // A list that is not there leaves its tab empty and the page standing.
      const [dash, agents, actions, boards] = await Promise.all([
        api.getDashboard(), api.getAdminAgents(), api.getActions(),
        api.getBoards().catch(err => { swallowed('admin: boards', err); return { data: null }; }),
      ]);
      if (!mountRef.current) return;

      // If the dashboard call failed (403/auth), show access denied
      if (!dash.ok) {
        const code = dash.error?.code || '';
        if (code === 'FORBIDDEN' || code === 'AUTH_REQUIRED' || code === 'OPERATOR_REQUIRED' || code === 'ACCESS_DENIED') {
          // Try token refresh once — the stored JWT may be stale (missing operator role)
          const s = getSession();
          if (s?.refresh && !retriedRef.current) {
            retriedRef.current = true;
            try {
              await s.refresh();
              // Retry dashboard call with refreshed token (don't dispatch event to avoid loop)
              const dashRetry = await api.getDashboard();
              if (dashRetry.ok) {
                // Refresh worked — restart loadAll with fresh session
                setSession(getSession());
                setLoading(false);
                return;
              }
            } catch (err) {
              // Refresh failed
              swallowed('admin: Admin', err);
            }
          }
          setAccessDenied(true);
        } else {
          setError(dash.error?.message || 'Failed to load dashboard');
        }
        setLoading(false);
        return;
      }

      const d = {
        dash: dash.data, agents: agents.data, actions: actions.data, boards: boards.data,
      };

      // Update counts from dash
      const c = dash.data?.counts || {};
      const newCounts = {
        owners: c.owners || 0, agents: c.agents || 0,
        actions: c.actions || 0, boards: c.boards || 0,
        chatInstances: c.chat_instances || 0,
      };

      // Phase 2: extras
      // The hooks are not read here any more: the Hooks tab makes its own one read (it needs the
      // whole page, not the bound lists), and nothing else on the shell used them.
      const extras = await Promise.allSettled([
        api.getMaintenance(), api.getAdminWork(), api.getFederation(),
        api.getChatInstances(), api.getRealtime(),
        api.getFederationPeers(),
      ]);
      if (!mountRef.current) return;

      d.maintenance    = extras[0].status === 'fulfilled' ? extras[0].value.data : null;
      d.workItems      = extras[1].status === 'fulfilled' ? (extras[1].value.data.work || []) : [];
      d.federation     = extras[2].status === 'fulfilled' ? (extras[2].value.data.peers || []) : [];
      d.chatInstances  = extras[3].status === 'fulfilled' ? (extras[3].value.data.chat_instances || []) : [];
      d.realtime       = extras[4].status === 'fulfilled' ? extras[4].value.data : null;
      d.livePeers      = extras[5].status === 'fulfilled' ? (extras[5].value.data?.peers || []) : [];

      // Phase 3: features
      const features = await Promise.allSettled([
        api.getGhiiUsers(), api.getEmailStatus(), api.getDirectoryStats(),
        api.getPushStats(),
        api.getCsmTemplates(), api.getMsmIntegrations(), api.getGenesisPeers(),
        api.getConfig(),
        api.getConsulStatus().catch(() => ({ data: null })),
        api.getSchedulerJobs().catch(() => ({ data: null })),
        api.getExtensions().catch(() => ({ data: null })),
        api.getSystemPrompts().catch(() => ({ data: null })),
      ]);
      if (!mountRef.current) return;

      d.ghiiUsers       = features[0].status === 'fulfilled' ? (features[0].value.data.ghii_users || []) : [];
      d.email           = features[1].status === 'fulfilled' ? features[1].value.data : null;
      d.directoryStats  = features[2].status === 'fulfilled' ? features[2].value.data : null;
      d.push            = features[3].status === 'fulfilled' ? features[3].value.data : null;
      d.csmTemplates    = features[4].status === 'fulfilled' ? features[4].value.data : null;
      d.msmIntegrations = features[5].status === 'fulfilled' ? features[5].value.data : null;
      d.genesis         = features[6].status === 'fulfilled' ? features[6].value.data : null;
      d.configSchema    = features[7].status === 'fulfilled' ? features[7].value.data : null;
      d.consul          = features[8].status === 'fulfilled' ? features[8].value.data : null;
      d.schedulerJobs   = features[9].status === 'fulfilled' ? features[9].value.data : null;
      d.extensions      = features[10].status === 'fulfilled' ? features[10].value.data : null;
      d.systemPrompts   = features[11].status === 'fulfilled' ? features[11].value?.data : null;

      // Scheduler execution log (non-blocking)
      d.schedulerLog = await api.fetchSchedulerExecutionLog({ limit: 50 }).catch(() => ({ entries: [], total: 0 }));

      // Phase 4: portal + stats + owners
      try {
        const [portalMeta, portalTemplate, portalChangelog] = await Promise.all([
          api.getSiteMeta().catch(() => ({ data: null })),
          api.getSiteTemplate().catch(() => ({ data: null })),
          api.getSiteChangelog().catch(() => ({ data: null })),
        ]);
        d.portal = { meta: portalMeta.data, template: portalTemplate.data, changelog: portalChangelog.data };
      } catch (err) { swallowed('admin', err); d.portal = null; }

      try { const sr = await api.getStats(); if (sr.data) d.stats = sr.data; } catch (err) { swallowed('admin', err); d.stats = null; }

      // Load owners from dedicated admin endpoint (includes roles)
      try {
        const ownersResp = await api.getAdminOwners();
        d.owners = ownersResp.data?.owners || [];
      } catch (err) { swallowed('admin', err); d.owners = []; }

      // Final counts
      newCounts.owners = d.owners.length;
      newCounts.work = d.workItems.length;
      newCounts.peers = d.livePeers.length;
      newCounts.rooms = d.realtime?.stats?.rooms || 0;
      newCounts.ghii = d.ghiiUsers.length;
      newCounts.genesis = d.genesis?.peers?.length || 0;
      newCounts.msm = d.msmIntegrations?.total || 0;

      if (mountRef.current) {
        setData(d);
        setCounts(newCounts);
        // The MOMENT, not a formatted string: the clock is formatted where it is drawn, so a
        // language switch re-reads it. Stored formatted, it kept the old language's shape beside a
        // button that had already changed, until the next fetch.
        setLastUpdate(Date.now());
      }
    } catch (e) {
      if (!mountRef.current) return;
      // Not signed in or not the operator: decided on the answer's status and code, never on words in
      // its message, which named the operator in a 503 that had nothing to do with the role.
      if (e.status === 401 || e.status === 403 || ['FORBIDDEN', 'AUTH_REQUIRED', 'OPERATOR_REQUIRED', 'ACCESS_DENIED'].includes(e.code)) {
        setAccessDenied(true);
      } else {
        setError(e.message);
      }
    }
    if (mountRef.current) setLoading(false);
  }, []);

  // Load on mount when session is ready — server decides if user is authorized
  useEffect(() => {
    if (session) loadAll();
  }, [session, loadAll]);

  // SSE live updates — auto-reload on server-side data changes.
  // Debounced + silent: busy nodes emit many events per second; without this the
  // whole dashboard re-fetches (and flickers "Loading…") on every single event.
  useEffect(() => {
    if (!session) return;
    connect(() => getSession()?.jwt);
    const debouncedReload = () => {
      if (reloadTimerRef.current) clearTimeout(reloadTimerRef.current);
      reloadTimerRef.current = setTimeout(() => {
        reloadTimerRef.current = null;
        if (mountRef.current) loadAll(true);
      }, 1500);
    };
    onUpdate(debouncedReload);
    // The tabs listen for the window event with the domains that changed, as on the profile page
    // (frontend rule: every tab showing server data re-fetches on 'aimeat-live-update'); the admin
    // page re-read its own data and told no tab, so a tab's list stayed as it was until a reload.
    const notifyTabs = (domains) => {
      window.dispatchEvent(new CustomEvent('aimeat-live-update', { detail: { domains } }));
    };
    onUpdate(notifyTabs);
    return () => {
      offUpdate(debouncedReload);
      offUpdate(notifyTabs);
      if (reloadTimerRef.current) clearTimeout(reloadTimerRef.current);
      disconnect();
    };
  }, [session, loadAll]);

  // A press on a menu item, and a link from one page to another: the page at its start, in one
  // press, whatever was open (Jouni, 2026-12-05). `visit` is part of the page's key, so a press on
  // the page that is already open draws it again from its start (an opened record closes); it did
  // nothing before. The address names the page alone: a section or an item the address still named
  // would open again on a reload.
  // A link from another page may carry its target in the address first (Config's `?q=` searched on
  // one setting, Themes' `?view=fonts`): a link keeps that parameter for the page that reads it. A
  // press in the menu or the menu find (`fromMenu`) opens the page with nothing but its `?tab=`.
  const [visit, setVisit] = useState(0);
  function switchPage(id, { fromMenu = false } = {}) {
    setActivePage(id);
    setVisit((v) => v + 1);
    const url = new URL(window.location.href);
    const keep = fromMenu ? [] : (LINK_TARGETS[id] || []).filter((k) => url.searchParams.has(k)).map((k) => [k, url.searchParams.get(k)]);
    url.search = `?tab=${encodeURIComponent(id)}`;
    for (const [k, v] of keep) url.searchParams.set(k, v);
    url.hash = '';
    history.replaceState(null, '', url);
    requestAnimationFrame(() => document.querySelector('.operator-frame-main')?.scrollIntoView({ block: 'start' }));
  }

  // ── Not logged in ──
  if (!session) {
    return html`<${OperatorFrame} shut=${{
      title: t('dashboard.loginTitle'),
      text: t('dashboard.loginDesc'),
      note: t('dashboard.loginNeedOperator') || 'You need to sign in with an operator account from the header.',
    }} />`;
  }

  // ── Access denied (server returned 403) ──
  if (accessDenied) {
    return html`<${OperatorFrame} shut=${{
      title: t('dashboard.accessDenied') || 'Access Denied',
      text: t('dashboard.operatorRequired') || 'You need the operator role to access the admin dashboard.',
    }} />`;
  }

  // Find active component
  const allItems = NAV_GROUPS.flatMap(g => g.items);
  const activeItem = allItems.find(i => i.id === activePage) || allItems[0];
  const ActiveComponent = activeItem.component;
  const pageInfo = PAGE_TITLES[activePage] || { key: '' };
  // A page of one section has nothing to find on it, so the rail stands from two sections up.
  const rail = !ownIndex && railSections.length > 1 ? contentsRail({ title: t('dashboard.railTitle'), sections: railSections }) : null;

  const tabProps = { data, reload: loadAll, session, navigate, locale, switchPage, configFind };

  // The operator menu: every group with its items, and a count beside the items that carry one.
  const menuGroups = NAV_GROUPS.map(group => ({
    key: group.key,
    title: t(group.key),
    items: group.items.map(item => ({
      id: item.id,
      label: t(item.key),
      count: item.count != null && counts[item.count] != null ? counts[item.count] : null,
    })),
  }));

  // The menu find (components/MenuFind.js): every page by its name and other words, the Config
  // page's settings under it by name and key, and the Settings & Controls pages last.
  const schema = data?.configSchema?.schema || {};
  // A setting is found by its name, its key and its group's name; the narrow menu shows the name only.
  const configSettings = Object.keys(schema).map(path => ({
    id: path, label: configLabel(path), words: [path, configGroupLabel(path.split('.')[0])],
  }));
  const findGroups = NAV_GROUPS.map(group => ({
    key: group.key,
    title: t(group.key),
    items: group.items.map(item => ({
      id: item.id, label: t(item.key), words: placeWords('admin', item.id, item.key),
      sections: item.id === 'config' ? configSettings : [],
    })),
  }));
  const findOther = placesIndex
    ? indexGroups(placesIndex, 'settings').map(g => ({ ...g, items: g.items.map(it => ({ ...it, tail: t('menuFind.tailSettings') })) }))
    : [];
  const openFound = (row, words) => {
    if (row.place.data?.side === 'settings') { window.location.assign(`/v1/profile?tab=${encodeURIComponent(row.place.id)}`); return; }
    if (row.place.id === 'config' && row.kind !== 'place') setConfigFind({ q: row.section ? row.section.id : words, n: Date.now() });
    switchPage(row.place.id, { fromMenu: true });
  };
  const find = (items) => html`
    <${MenuFind} tone="operator" label=${t('menuFind.labelAdmin')} placeholder=${t('menuFind.placeholderAdmin')}
      alphabet=${t('menuFind.azTitle')}
      groups=${findGroups} other=${findOther} otherTitle=${t('menuFind.otherSettings')} onOpen=${openFound}
      onContentSearch=${(words) => window.dispatchEvent(new CustomEvent('aimeat-command-palette', { detail: { q: words } }))}>
      ${items}
    <//>`;

  return html`
    <${OperatorFrame}
      menu=${html`<${OperatorMenu} title=${t('dashboard.operatorMenu')} nodeId=${data?.dash?.node_id || ''}
        groups=${menuGroups} active=${activePage} onPick=${(id) => switchPage(id, { fromMenu: true })} find=${find}
        closable="aimeat.admin.menu.closed" />`}
      title=${activeItem.help
        ? html`${t(pageInfo.key)} <${HelpTip} term=${activeItem.help} label=${t(pageInfo.key)} />`
        : t(pageInfo.key)}
      onRefresh=${loadAll} refreshing=${loading}
      refreshLabel=${t('dashboard.refresh')} busyLabel=${t('dashboard.loading')}
      time=${lastUpdate}>
      ${error && html`<${ErrorNote} text=${t('dashboard.failedToLoad')} hint=${error} />`}
      ${!data && !error && html`<${Note} kind="loading">${t('dashboard.loading')}<//>`}
      ${data && html`<${AdminStart} key=${activeItem.id} id=${activeItem.id} title=${t(pageInfo.key)} help=${activeItem.help} />`}
      ${data && rail ? railFold([rail]) : null}
      ${data && html`
        <div class=${rail ? 'og-grid' : undefined}>
          <div class="og-main og-main--flow" ref=${setRailRoot}><${ActiveComponent} key=${`${activeItem.id}:${visit}`} ...${tabProps} /></div>
          ${rail ? html`<${Rail} ...${rail} />` : null}
        </div>`}
    <//>
  `;
}
