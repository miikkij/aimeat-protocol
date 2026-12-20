/**
 * @file agents-tab.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Settings & Controls > Agents, in the poster face: the masthead with its strip of
 *   figures, four numbered sections (the two basic agents, an agent of your own, the connect guide,
 *   the agents as a table that opens into a card), the ink rail, the device-auth approvals, the
 *   scope modal.
 * @version-history
 *   v4.31.3 -- 2026-12-20 -- The first command is agent-guide.js connectorInstallCommand(), and
 *     CrewaimeatNote under the commands says that the agents made here run in crewaimeat.
 *   v4.31.2 -- 2026-12-20 -- The connector's second command is `npx aimeat connect serve --http`: without
 *     --http it is a stdio MCP server, and the computer never connected (seen on a Linux computer).
 *   v4.31.1 -- 2026-12-07 -- An agent opened from an address (?agent=, with section=mandates) is
 *     scrolled to when its card is drawn, after the list loads, and to its open Mandates part: the
 *     fixed half-second wait ran before a long list had loaded, and the card opened out of sight.
 *   v4.31.0 -- 2026-12-02 -- The list no longer switches itself to grouping by tag when an agent has a
 *     tag, and that grouping is gone (groups-render.js v2.21.0): an agent stood once per tag.
 *   v4.30.2 -- 2026-11-28 -- The pasted connect prompt's copy reads common.copyForAi as well.
 *   v4.30.1 -- 2026-11-28 -- The agent instruction and the CrewAI prompt copy under common.copyForAi
 *     ("Copy the prompt for your AI"), the one name of a prompt copy. The connect prompt keeps
 *     common.copyPrompt, which test/playwright/profile-agents.spec.ts finds by name.
 *   v4.30.0 -- 2026-11-27 -- Usability round 3: section 02 (Add an agent, with 02.1-02.4) and 03 (Allow
 *     always) are closed FoldSection rows that state their state (how many proposals wait; how many
 *     permissions are on); the list stays open. The head no longer repeats the strip (the title count and
 *     the agents, ready, waiting and problems tags go; the strip keeps them). The page counts the waiting
 *     proposals itself (GET /v1/agents/v2/agent-proposals), so the count and the aside hold while 02 is
 *     closed; New agent, Connect and the aside open 02 before they scroll. "Needs attention" is
 *     agentNeedsAttention, the fleet page's rule too (the list now asks include=stats,credentials): this
 *     page counted the node's problem verdict and refusals, the fleet only a sign-in that cannot work.
 *   v4.29.2 -- 2026-11-27 -- The platform list's fold draws the Chevron (down while closed, up while
 *     open, as the ▼ ▲ it replaces).
 *   v4.29.1 -- 2026-11-27 -- A refused permission save keeps the dialog open and answers it the refusal in
 *     the reader's language (scopeRefusalWords), where a toast behind the dialog said nothing. An approval an
 *     operator service's rule refuses says that rule's sentence, and the request leaves the list.
 *   v4.29.0 -- 2026-11-26 -- Operator services (agents.operator_services): removing an agent a service
 *     set up asks with words that say this turns the service off for the person and where it is turned
 *     on again; section 01 ends with the services the person turned off, each with Turn on again
 *     (agents/operator-services-off.js).
 *   v4.28.0 -- 2026-11-24 -- The page is ordered by what a person has and then what they add: 01 The
 *     agents, 02 Add an agent with its four parts (02.1 the question, 02.2 the two ready agents, 02.3 an
 *     agent of your own, 02.4 connecting an AI), 03 Allow always. A section no longer moves: what waits
 *     is said in the page's aside with a button to 02.3, so the numbers run in order (Jouni,
 *     2026-11-24; this replaces the move of v31 K49). No control was removed.
 *   v4.27.0 -- 2026-11-24 -- The figures stand over the page's start, as on the AI page: a page's first
 *     line is its state, and the start follows it.
 *   v4.26.0 -- 2026-11-20 -- Section 06, "Allow always, for all my AIs" (agents/allow-always-section.js):
 *     what every AI of the person may do without asking. A permission notice opens it with section=allow-always.
 *   v4.25.0 -- 2026-11-09 -- PageStart gets the page's title and concept, for "Explain this page to me".
 *   v4.24.0 -- 2026-10-31 -- While a proposal waits, its panel (with Approve and Decline) comes first on the page, not third (v31 K49).
 *   v4.23.1 -- 2026-10-28 -- The list no longer names the agents holding all permissions: the node no longer narrows them, so the owner is not asked to; each agent's card offers the narrowing.
 *   v4.23.0 -- 2026-10-25 -- An approval of a new device taking over an existing agent sends the owner's
 *     choice to sign its other sessions out (end_other_sessions; secaudit2026oct22).
 *   v4.22.0 -- 2026-10-25 -- A connection request's Approve and Deny wait while an answer is on its way
 *     (AgentConsent busyCode), so it cannot be answered twice.
 *   v4.21.0 -- 2026-10-16 -- The menu find opens one agent here, also while the page is already open
 *     (useOpenItem, js/open-item.js).
 *   v4.20.0 -- 2026-10-16 -- A failed fleet load shows the could-not-load note with Retry instead of "no
 *     agents yet"; the custom groups move to agents/agent-groups-state.js (max-file-lines), whose save
 *     is refused until the stored groups have loaded (QA audit F6-04, F6-05).
 *   v4.19.1 -- 2026-10-14 -- On a node that takes no computers the developer fold shows NoComputersHere in place of the connector commands, its recommendation and its Node.js help.
 *   v4.19.0 -- 2026-10-03 -- The page's start (components/PageStart.js, New agent as its button) and the title's question mark, concept.agent (guidance part B).
 *   v4.18.0 -- 2026-10-02 -- The agents list names the agents whose `*` holds their tasks until narrowed.
 *   v4.17.0 -- 2026-10-01 -- "What should an agent do?" is section 01 (agents/agent-guide.js); the others
 *     move to 02-05. No agents yet shows three examples that fill the form; the CrewAI fold tells
 *     crewaimeat and aimeat-crewai apart (guided journey P4).
 *   v4.16.0 -- 2026-09-30 -- "With a problem" counts an agent your AIMEAT refused a permission it still
 *     lacks (Jouni: the summary said 0 while concierge could not work).
 *   v4.15.0 -- 2026-09-26 -- Every part is a component that takes data (page group G1a): the frame is
 *     SettingsPage (crumb, head with its tags, the strip, the rail with the four sections and the
 *     three pages), the sections are Section (the connect guide's three developer roads fold again as
 *     on main), the commands are Code blocks with the Loud copy, the platform steps are HowTo under a
 *     Tabs bar, the task runner's name is the TextField. Main's dim tags (og-chip--dim: nothing
 *     waiting, federated, your own tools) are back as the tag's dim tone. The connect guide is
 *     McpSetupGuide with its own classic look (Jouni's decision "MCP guide"): the page's overrides of
 *     its parts go.
 *   v4.14.0 -- 2026-09-26 -- The commands and prompts in Connect are the Code block (css/components/code-block.css), a unification: Jouni's decision "Code block".
 *   v4.13.0 -- 2026-09-26 -- A way on is the action link's small tone, a soft one its lower-case tone, one at the end of a row its row cut (a unification: Jouni's decision "Action link in Settings").
 *   v4.12.0 -- 2026-09-26 -- A list of things to do or of steps is the numbered list (components/NumberedIndex.js: IndexList with IndexItem, or IndexStep for a step that opens nothing): the overview's next steps with the line under each name and the first on the sun, the Wallet key steps, a calibration run's proposals, the MCP and Agents connect steps, the basic agents, a server's setup steps (the number said once), the ecosystem steps out of their grey box, the decision rules' order and the notes of your own AI use; a place keeps only its margin (a unification: Jouni's decision "Numbered list").
 *   v4.11.0 -- 2026-09-26 -- Every line that says a part is loading is the loading line: the quiet sentence with the blinking Loading mark, LoadingLine in views/profile/shared.js (a unification: the look most tabs use).
 *   v4.10.0 -- 2026-09-25 -- The last labels over a field or a group wear .poster-label: the classic AI settings, the presence dialog, the scope groups, the ecosystem's trigger and sample, the scheduler's edit form, P&L's fields, the task runner's name; a place keeps its layout (Jouni's decision "Row label", a unification).
 *   v4.9.0 -- 2026-09-25 -- Every quiet way on is the action link (.poster-action, its quiet tone where it sits among controls), and the one loud action is the dark block (.poster-slab, its control cut), a unification: Jouni's decisions Action link and Loud action.
 *   v4.8.0 -- 2026-09-25 -- The one line a folded section shows is its lead (.og-lead); it keeps only its margin (a unification: the look most tabs use).
 *   v4.7.0 -- 2026-09-25 -- The connect guide's fields are the Facts (css/components/facts.css; the guide takes `facts`), a unification: the look most tabs use.
 *   v4.6.0 -- 2026-09-25 -- Every tag is the Tag (.poster-chip and its tones, .poster-chips for a row), a unification: Jouni's decision Tag.
 *   v4.5.0 -- 2026-09-25 -- A lead or a paragraph that opens or explains a section is the og-lead; a grey one that explains is the Hint (UI consolidation phase 5, a unification).
 *   v4.4.0 -- 2026-09-25 -- Every hint is the Hint (poster-hint, components/Hint.js), the look most Settings & Controls tabs draw (UI consolidation phase 5, a unification).
 *   v4.3.0 -- 2026-09-25 -- Every quiet way on is the library's action link, .poster-action, with the
 *     tone its meaning names: more for "show all" and more of a list, back, text for a plain grey
 *     word, quiet (Jouni's decisions "Action link", "Panel action", "Dismiss", "Small link", "Step
 *     button").
 *   v4.2.0 -- 2026-09-25 -- The loud action is the library's dark block, .poster-slab: the control cut
 *     where it sits in a row of controls or waits to be enabled, the danger tone for a delete that
 *     cannot be undone (Jouni's decision "Loud action").
 *   2026-09-25 -- What chooses what a list or a panel shows is the tab (.poster-tab, with its fold and filter tones), a unification: Jouni's decision "Tabs and filters".
 *   v4.1.0 -- 2026-09-25 -- The og- page kit is library components: PageSection and FoldSection in /components, the kit's rules in css/components (tab-page, crumb-trail, page-head, figure-strip, page-section, fold-row, setting-box, form-fields, space-table) and css/views/organism-controls.css (UI consolidation phase 5, a move).
 *   v4.0.3 -- 2026-09-18 -- The connect prompt's model names come from the node
 *     (GET /v1/ai-tools, model_recommendation); without them it names no model.
 *   v4.0.2 -- 2026-09-18 -- The Hello Integration instruction is fetched from the node
 *     (GET /v1/prompts/hello-integration) instead of built from a hand copy that had drifted.
 *   v4.0.1 -- 2026-09-14 -- The tag filter folds (FilterBar).
 *   v4.0.0 -- 2026-09-14 -- The poster face (design canvas "Your Agents"): crumb, masthead, chips, a
 *     strip of figures, slab-headed sections that fold and stay folded per browser, the agents as a
 *     table (the tile board is gone: it counted what the table already lists), the ink rail. The
 *     tab's own connect panel became section 03 with its three developer roads as folds.
 *   2026-09-13 -- V2w: compose remaining profile section top rules from poster.css.
 *   2026-09-13 -- V2u: compose the tab strip top rule from poster.css.
 *   v3.13.0 -- 2026-09-13 -- Compose list and guide rules from poster.css; retire unused list rules.
 *   2026-09-13 — V1: compose page and B1 section headings from the shared poster classes.
 *   v3.12.0 -- 2026-09-08 -- The new-agent panel below the basic-agents one: an agent of the
 *     person's own, the proposals their agents have made, and the attach control for any agent that
 *     has no key. The proposal routes had shipped six days earlier with no surface at all.
 *   v3.11.0 -- 2026-09-06 -- A search field above the board, matching an agent's name, display
 *     name or GAII, narrowing the board and the list together. Seventy-one agents on one account
 *     and the only way to reach one was to scroll past the other seventy.
 *   v3.4.0 -- 2026-08-17 -- The connect panel leads with the connector guide (McpSetupGuide, the
 *     same component the MCP tab renders), open and first, and the npx CLI road folds into a
 *     "For developers" expander. ai-tool-setup.ts has ranked claude.ai first on purpose since it
 *     was written; this panel led every visitor to a terminal instead.
 *   v3.3.0 -- 2026-07-14 -- Task-runner section: add a "View crewaimeat on GitHub"
 *     link (github.com/miikkij/crewaimeat) with the GitHub Octocat mark.
 *   v3.2.0 -- 2026-07-13 -- Split (max-file-lines): moved scope constants/labels, connect
 *     prompts + platform instructions, per-browser tab helpers, the filter bar / active-tasks
 *     panel / grouped renderer, and the scope modal into ./agents/ sibling modules
 *     (scope-config, connect-prompts, tab-helpers, groups-render, scopes-modal). No behaviour change.
 *   v3.1.0 -- 2026-06-21 -- Perf: loadData() now makes ONE request (GET /v1/agents?include=stats)
 *     instead of 1 + N×5 per-agent fan-out; change badges become has-unseen dots derived from
 *     latest-activity timestamps; device-auth + fleet refresh are push-only (domain-filtered
 *     live updates, no setInterval polling).
 *   v1.0.0 -- 2026-03-17 -- Refactor: replace all inline styles with CSS utility classes
 *   v1.1.0 -- 2026-03-18 -- Rewrite agent prompt to use device-auth flow; remove connectivity key UI
 *   v1.2.0 -- 2026-03-19 -- Replace profile-initiated device auth with inline pending request approval
 *   v1.3.0 -- 2026-05-21 -- Shorten agent prompt to delegate to tier1; add Download/Copy Instructions buttons
 *   v1.x — 2026-06-10 — External deep-link entry: sessionStorage `aimeat.agents.open` (set by the
 *     home dashboard's Agents card) expands that agent's card on mount and scrolls it into view.
 *   v1.4.0 -- 2026-05-21 -- Add sub-tab navigation (Tasks, Directives) in expanded agent detail view
 *   v1.5.0 -- 2026-05-22 -- Add Capabilities sub-tab with technical/domain skill display
 *   v1.6.0 -- 2026-06-02 -- Component unification (#2): scope modal uses the canonical
 *     <Modal> component (className="scope-modal" preserves width; adds Escape/✕ close)
 *   v1.6.0 -- 2026-05-22 -- Add Activity sub-tab with stats, chart, scheduled jobs, event log
 *   v1.7.0 -- 2026-05-22 -- Add Services and Messages sub-tabs
 *   v2.1.0 -- 2026-05-24 -- Fix: scroll-to on board click, agent count badge in header
 *   v2.0.0 -- 2026-05-24 -- Plan 4: Shared Agent Board + expandable cards with Two-Zone Header + 8-tab bar
 *   v2.2.0 -- 2026-05-24 -- Fix M2: compact Connect Agent, C1: load task stats for production cards
 *   v3.0.0 -- 2026-05-27 -- Rewrite: safe connection prompt, CLI-first UI, remove injection-flagged language
 *   v3.0.1 -- 2026-05-28 -- Show the connect command as a single copyable line
 *   v3.0.2 -- 2026-05-28 -- Add paste-ready agent onboarding instruction and clarify agent/runtime wording
 *   v3.0.3 -- 2026-05-28 -- Track copy state per connection button
 *   v3.0.4 -- 2026-05-28 -- Align copied MCP onboarding prompt with Hello Integration auto-start flow
 *   v3.0.5 -- 2026-05-28 -- Include task TODO completion in the MCP onboarding prompt
 *   v3.0.6 -- 2026-05-28 -- Clarify MCP tool names are not terminal commands
 *   v3.0.7 -- 2026-05-28 -- Include required telemetry reporting in the MCP onboarding prompt
 *   v3.0.8 -- 2026-05-28 -- State that Hello Integration is required first-run onboarding
 *   v3.0.9 -- 2026-05-28 -- Explain connector benefits and shared tag memory in agent prompts
 *   v3.1.0 -- 2026-05-28 -- Explain connector and fallback connection options before commands
 *   v3.2.0 -- 2026-05-29 -- Tag filter bar + group-by toggle (none / tag / mode)
 *   v3.3.0 -- 2026-05-29 -- Add "Connect a task-runner" collapsible with CrewAI-shaped paste prompt
 *   v3.4.0 -- 2026-05-31 -- Drag-to-reorder agent bars (per-browser localStorage order, ungrouped/unfiltered list only) + pop-out button opening an agent in its own window (/v1/profile?solo=)
 *   v3.5.0 -- 2026-06-02 -- Component unification: replace 4 bespoke copy-prompt buttons
 *     (connect command, MCP onboarding, manual agent prompt, task-runner prompt) with the
 *     canonical <CopyButton> (className="btn-primary" preserves appearance); removed the
 *     now-dead copiedAction state + markCopied helper.
 *   v3.8.0 -- 2026-06-10 -- "Group by: Tag" becomes the default once any agent carries tags
 *     (never overrides a user-picked grouping); unseen-change tracking drops memory churn and
 *     adds a failed-tasks query so the badge can go red ONLY for unseen failures (tasksFailed);
 *     marking the Tasks tab seen also acknowledges failures. External deep-link entry
 *     (aimeat.agents.open) from the home dashboard retained from earlier same-day round.
 *   v3.7.0 -- 2026-06-09 -- Custom agent groups: new "Custom groups" group-by mode with
 *     user-created, drag-to-assign sections (definitions in AIMEAT memory via
 *     getAgentGroups/saveAgentGroups) and per-browser collapse/expand state
 *     (localStorage). Group-by selector now always shown (was hidden when no tags).
 *   v3.6.0 -- 2026-06-03 -- Fleet "running now" panel between the agent board and
 *     the list: every agent's currently-active tasks in one list (reuses the
 *     active tasks already fetched in loadData, so no extra requests); clicking a
 *     row deep-links into that agent's Tasks tab and auto-opens the task
 *     (expandedAgent + deepLink → AgentCard preSelectedTab/openTaskId).
 *   v3.10.0 -- 2026-08-13 -- `?tab=agents&agent=<name>` expands that agent, so an agent has an
 *     address a chat can hand to the person who asked for it. The parameter is consumed on arrival
 *     (replaceState) — it is a way in, not part of the URL you keep.
 *   v3.9.0 -- 2026-08-08 -- Copy control unified: the bespoke .copy-prompt-btn is the shared .btn-primary, whose
 *       .copied state now lives in theme.css. Copy labels come from the shared common.* keys.
 */
import { h } from 'preact';
import { useState, useEffect, useRef } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t, tn } from '/js/i18n.js';
import { apiGet, apiPost, apiPatch } from '/js/api.js';
import { listAgents, updateAgentScopes, deleteAgent, agentNeedsAttention } from '/js/services/agents.js';
import { useLoadState, LoadFailed } from '/js/load-state.js';
import { useAgentGroups } from './agents/agent-groups-state.js';
import { timeAgo } from '/js/utils.js';
import { useConfirm } from '/components/Modal.js';
import { AgentConsent } from '/components/AgentConsent.js';
import { McpSetupGuide } from './ai-setup-guide.js';
import { SettingsPage } from '/components/SettingsPage.js';
import { PageStart } from '/components/PageStart.js';
import { Section } from '/components/Section.js';
import { scrollToSection } from '/components/Rail.js';
import { AllowAlwaysFold } from './agents/allow-always-section.js';
import { OperatorServicesOff } from './agents/operator-services-off.js';
import { FigureStrip } from '/components/FigureStrip.js';
import { Action, Actions, Loud, Chevron } from '/components/Action.js';
import { Code } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { SubHeading } from '/components/SubHeading.js';
import { Tabs, TabPanel } from '/components/Tabs.js';
import { TextField } from '/components/TextField.js';
import { Stack, Split } from '/components/Layout.js';
import { HowTo } from '/components/HowTo.js';
import { buildAgentPrompt, buildTaskRunnerPrompt, PLATFORMS, PLATFORM_KEYS, PLATFORM_LABELS } from './agents/connect-prompts.js';
import { loadAgentOrder, saveAgentOrder, loadSeen, saveSeen, markTabSeen, effectiveOrderedNames, matchesAgentQuery, popOutAgent, loadFold, saveFold } from './agents/tab-helpers.js';
import { AgentSearch, FilterBar, ActiveTasksPanel, renderAgentGroups } from './agents/groups-render.js';
import { agentState } from './agents/state-detector.js';
import ScopesModal, { scopeRefusalWords } from './agents/scopes-modal.js';
import BasicAgentsPanel from './agents/basic-agents-panel.js';
import NewAgentPanel from './agents/new-agent-panel.js';
import { AgentGuide, NoAgentsYet, NoComputersHere, useTakesComputers, connectorInstallCommand, CrewaimeatNote } from './agents/agent-guide.js';
import { swallowed } from '/js/swallowed.js';
import { useOpenItem, scrollToElementSoon } from '/js/open-item.js';

const p = (key, vars) => t('profile.agents.page.' + key, vars);

// The familiar GitHub "Octocat" mark. fill=currentColor so it inherits the link's themed color.
const GhMark = html`<svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"></path></svg>`;

/** The other pages the rail points at, opened the way the sidebar opens them (Rail's `tab` item). */
const RAIL_PAGES = [['scheduler', 'profile.tabs.scheduler'], ['access', 'profile.tabs.access'], ['offers', 'profile.tabs.offers']];

export default function AgentsTab({ session, showToast, onStats }) {
  const { confirm, ConfirmUI } = useConfirm();
  const [agents, setAgents] = useState(null);
  const [onboardings, setOnboardings] = useState({});
  const [platExpand, setPlatExpand] = useState(false);
  const [activePlat, setActivePlat] = useState('windows');
  const [scopesModal, setScopesModal] = useState(null);
  const [expandedAgent, setExpandedAgent] = useState(null);
  const [pendingRequests, setPendingRequests] = useState([]);
  /** The device code whose answer is on its way, so its card's buttons wait. */
  const [consentBusy, setConsentBusy] = useState(null);
  // Section 03 stands open or closed the way this browser last left it; a new account sees it
  // open, because connecting an AI is the first thing to do here.
  const [connectOpen, setConnectOpen] = useState(() => loadFold(session?.owner, 'connect', true));
  const [newOpen, setNewOpen] = useState(false);
  // Section 02 (the ways to add an agent) is one closed row that says what waits there.
  const [addOpen, setAddOpen] = useState(false);
  // Section 03 (Allow always) likewise; a permission notice opens it (allow-always-section.js).
  const [alwaysOpen, setAlwaysOpen] = useState(false);
  const [newDraft, setNewDraft] = useState(null);
  const [waitingCount, setWaitingCount] = useState(0);
  const [cliExpanded, setCliExpanded] = useState(false);
  const takesComputers = useTakesComputers();
  const [pasteExpanded, setPasteExpanded] = useState(false);
  const [taskRunnerExpanded, setTaskRunnerExpanded] = useState(false);
  const [taskRunnerName, setTaskRunnerName] = useState('');
  // The Hello Integration instruction, from the node. It is the text `aimeat connect` prints, served
  // by GET /v1/prompts/hello-integration, so this page and the CLI cannot say different things. A
  // hand copy stood here until 2026-09-18 and had fallen two versions behind the CLI's.
  const [helloPrompt, setHelloPrompt] = useState('');
  const [helloFailed, setHelloFailed] = useState(false);
  const [modelRec, setModelRec] = useState(null);
  const [taskStatsMap, setTaskStatsMap] = useState({});
  // Currently-active tasks per agent { name: Task[] } — powers the fleet
  // "running now" panel. Reuses the active list already fetched in loadData().
  const [activeTasksMap, setActiveTasksMap] = useState({});
  // Deep-link request from the running-now panel: { agent, taskId, nonce }.
  // The nonce makes a repeat click re-fire the open even for the same task.
  // Read during the first RENDER, not in an effect: the profile shell replaces the URL with a bare
  // `/v1/profile?tab=<id>` on its own first-mount effect, so anything still living in the query
  // string by then is gone. Captured here, consumed by the deep-link effect below.
  const [urlAgent] = useState(() => {
    try { return new URLSearchParams(window.location.search).get('agent'); }
    // eslint-disable-next-line aimeat/no-silent-catch -- no query string, no deep link
    catch { return null; }
  });
  const [deepLink, setDeepLink] = useState(null);
  const deepLinkNonce = useRef(0);
  /** The agent a deep link opened, to scroll to once its card is drawn. */
  const scrollToAgent = useRef(null);
  // The card part the address asked for (`section`), read at first render like `agent`.
  const [urlSection] = useState(() => new URLSearchParams(window.location.search).get('section'));
  // Per-agent unseen-change counts { name: { tasks, messages, memory } } driving
  // the collapsed mini-badge + per-tab number badges. Computed in loadData()
  // from the localStorage "last seen per tab" baseline (see loadSeen + loadData badge logic).
  const [changesMap, setChangesMap] = useState({});
  const [tagFilter, setTagFilter] = useState(new Set());
  // The fleet search. One string, matched against name, display name and GAII, narrowing the list
  // (see matchesAgentQuery). Deliberately not persisted: a filter that is still on when you come
  // back tomorrow is a fleet that looks like it lost agents.
  const [query, setQuery] = useState('');
  // 'none' | 'mode' | 'custom'. The list opens with no grouping; there is no grouping by tag, which
  // drew an agent once per tag (Jouni, 2026-12-02). The tag filter narrows the list instead.
  const [groupBy, setGroupBy] = useState('none');
  // Per-browser drag-to-reorder of the agent bars (localStorage-backed).
  const [agentOrder, setAgentOrder] = useState(() => loadAgentOrder(session?.owner));
  const [draggingName, setDraggingName] = useState(null);
  const draggedName = useRef(null);
  // Custom groups (definitions in memory `agents.groups`, collapse state per browser): agents/agent-groups-state.js.
  const {
    agentGroups, collapsedGroups, editingGroup, setEditingGroup, addGroup, renameGroup, removeGroup, toggleGroupCollapsed, groupDnd,
  } = useAgentGroups({ session, showToast, confirm });
  const fleetLoad = useLoadState();

  useEffect(() => {
    // A failure is shown as one: an empty box that says "Loading" for ever would read as a
    // page that is still working.
    fetch('/v1/prompts/hello-integration?format=txt')
      .then(r => { if (!r.ok) throw new Error(`hello-integration answered ${r.status}`); return r.text(); })
      .then(setHelloPrompt)
      .catch((err) => { console.warn('Hello Integration instruction not loaded', err); setHelloFailed(true); });
    // Which model the connect prompt names. Without it the prompt asks for "your strongest
    // reasoning model" and names none, which is a complete sentence, so a failure needs no notice.
    fetch('/v1/ai-tools')
      .then(r => { if (!r.ok) throw new Error(`ai-tools answered ${r.status}`); return r.json(); })
      .then(body => setModelRec(body?.data?.model_recommendation || null))
      .catch((err) => { console.warn('Model recommendation not loaded; the connect prompt names no model', err); });
  }, []);

  useEffect(() => {
    if (session) setConnectOpen(loadFold(session.owner, 'connect', true));
  }, [session]);

  function reorderAgents(fromName, toName) {
    if (!fromName || !toName || fromName === toName || !session || !agents) return;
    const names = effectiveOrderedNames(agents, agentOrder);
    const arr = names.filter(n => n !== fromName);
    const insertAt = arr.indexOf(toName);
    if (insertAt < 0) return;
    arr.splice(insertAt, 0, fromName); // drop BEFORE the target row
    saveAgentOrder(session.owner, arr);
    setAgentOrder(arr);
  }

  // Reordering only makes sense in the flat, unfiltered list — a drop between two rows that a
  // search happens to have put next to each other would save an order nobody meant.
  const dnd = {
    reorderable: groupBy === 'none' && tagFilter.size === 0 && query.trim() === '',
    draggingName,
    onDragStart: (name, e) => {
      draggedName.current = name;
      setDraggingName(name);
      if (e?.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        try { e.dataTransfer.setData('text/plain', name); } catch (err) { swallowed('agents-tab: onDragStart', err); }
      }
    },
    onDragOver: (e) => { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'; },
    onDrop: (targetName) => { reorderAgents(draggedName.current, targetName); draggedName.current = null; setDraggingName(null); },
    onDragEnd: () => { draggedName.current = null; setDraggingName(null); },
  };

  // Owner opened a tab on an agent → stamp it seen and clear that badge now.
  // The next loadData() recomputes from the same baseline, keeping it at 0
  // until a new change actually arrives.
  const handleTabSeen = (agentName, tab) => {
    if (!session) return;
    markTabSeen(session.owner, agentName, tab);
    setChangesMap(prev => {
      const cur = prev[agentName];
      if (!cur || !cur[tab]) return prev;
      const next = { ...cur, [tab]: 0 };
      if (tab === 'tasks') next.tasksFailed = 0;   // seen = acknowledged, incl. failures
      return { ...prev, [agentName]: next };
    });
  };

  useEffect(() => {
    if (session) { loadData(); loadPending(); }
    // Fetch the fleet once the session is available. loadData/loadPending close over
    // session and stable setters/refs; keyed on session intentionally (the live-update
    // listener below handles subsequent refreshes).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session]);

  // Pending device-auth requests — fetched once on mount and refreshed via the live-update
  // handler below (device-authorize / approve / deny all emit on the 'agents' domain), so no
  // steady-state polling. Loaded together with the live listener effect.
  async function loadPending() {
    try {
      const resp = await apiGet('/v1/agents/device-authorize/pending');
      if (resp?.data?.requests) setPendingRequests(resp.data.requests);
    } catch (err) { swallowed('agents-tab: loadPending', err); }
    // The proposals that wait, counted here as well as in the panel (new-agent-panel.js), because the
    // panel is not drawn while section 02 is closed and the strip and the row still say how many wait.
    try {
      const resp = await apiGet('/v1/agents/v2/agent-proposals');
      setWaitingCount((resp?.data?.proposals ?? []).filter(x => x.state === 'proposed').length);
    } catch (err) { swallowed('agents-tab: loadProposals', err); }
  }

  async function loadData() {
    try {
      // ONE request for the whole fleet: agents + per-agent stats (task/message counts, latest
      // activity timestamps, active-task list, onboarding) via ?include=stats. Replaces the old
      // 1 + N×5 per-agent fan-out (~185 requests for 46 agents).
      // credentials: whether each agent can still sign in, half of agentNeedsAttention (the fleet's rule too).
      const list = await listAgents(session.owner, { include: 'stats,credentials' });
      setAgents(list);
      fleetLoad.ok();
      onStats?.({ agents: list.length });

      const obMap = {};
      const tsMap = {};
      const atsMap = {};
      const chMap = {};
      const seen = loadSeen(session.owner);
      let seenSeeded = false;
      const nowIso = new Date().toISOString();

      for (const a of list) {
        const st = a.stats || {};
        const tasks = st.tasks || {};
        obMap[a.name] = st.onboarding || null;
        tsMap[a.name] = {
          done: tasks.doneToday || 0,    // completed today (live state-count)
          active: tasks.active || 0,
          failed: tasks.failed || 0,
          queued: tasks.queued || 0,
        };
        atsMap[a.name] = st.active_tasks || [];

        // Has-unseen badge (a dot, not an exact count): compare the agent's latest activity
        // timestamp against the per-tab `seen` baseline. First observation seeds the baseline to
        // "now" so an agent's whole history is never dumped as "new". Red = unseen FAILED task.
        const agentSeen = seen[a.name] || (seen[a.name] = {});
        const lastTaskAt = tasks.lastTaskUpdateAt || null;
        const lastMsgAt = (st.messages && st.messages.lastMessageAt) || null;
        const lastFailedAt = tasks.lastFailedAt || null;
        const ch = {};
        for (const [tab, latest] of [['tasks', lastTaskAt], ['messages', lastMsgAt]]) {
          if (agentSeen[tab] === undefined) { agentSeen[tab] = nowIso; seenSeeded = true; ch[tab] = 0; }
          else ch[tab] = (latest && latest > agentSeen[tab]) ? 1 : 0;
        }
        ch.tasksFailed = (agentSeen.tasks !== nowIso && lastFailedAt && lastFailedAt > agentSeen.tasks) ? 1 : 0;
        chMap[a.name] = ch;
      }

      setOnboardings(obMap);
      setTaskStatsMap(tsMap);
      setActiveTasksMap(atsMap);
      // Persist any freshly-seeded baselines. Merge against the latest storage so a tab the user
      // opened mid-fetch (markTabSeen) is not overwritten.
      if (seenSeeded) {
        const fresh = loadSeen(session.owner);
        for (const name of Object.keys(seen)) {
          const merged = fresh[name] || (fresh[name] = {});
          for (const tab of Object.keys(seen[name])) {
            if (merged[tab] === undefined) merged[tab] = seen[name][tab];
          }
        }
        saveSeen(session.owner, fresh);
      }
      setChangesMap(chMap);
    } catch (err) { swallowed('agents-tab', err); fleetLoad.fail(err); }
  }

  // Live updates (push-only, no steady-state polling): refetch the fleet only when a relevant
  // domain actually changed. Hidden tabs are already gated upstream (live-updates.js), so a
  // background tab does nothing here.
  const loadRef = useRef(loadData);
  loadRef.current = loadData;
  const pendingRef = useRef(loadPending);
  pendingRef.current = loadPending;
  useEffect(() => {
    const FLEET_DOMAINS = ['agents', 'agent-tasks', 'agent-messages', 'agent-onboarding'];
    const handler = (e) => {
      const d = e.detail?.domains;           // Set<string> | null (null = everything changed)
      // device-auth requests ride the 'agents' domain; a proposal also rides 'open-items'
      if (!d || d.has('agents') || d.has('open-items')) pendingRef.current();
      if (d && !FLEET_DOMAINS.some(x => d.has(x))) return;
      loadRef.current();
    };
    window.addEventListener('aimeat-live-update', handler);
    return () => window.removeEventListener('aimeat-live-update', handler);
  }, []);

  function toggleAgent(name) {
    setExpandedAgent(prev => prev === name ? null : name);
  }

  // External deep-link, two ways in:
  //   • ?tab=agents&agent=<name> — an ADDRESS, so a chat that just created an agent can hand the
  //     person a link straight to it. The parameter is stripped once used, so Back does not
  //     re-expand and the URL the person keeps is the plain tab.
  //   • sessionStorage `aimeat.agents.open` — the home dashboard's Agents card, which primes a name
  //     before switching tab (in-app, no URL to write).
  useEffect(() => {
    try {
      if (urlAgent) {
        const url = new URL(window.location.href);
        url.searchParams.delete('agent');
        window.history.replaceState({}, '', url.pathname + url.search + url.hash);
      }
      const name = urlAgent || sessionStorage.getItem('aimeat.agents.open');
      if (!name) return;
      sessionStorage.removeItem('aimeat.agents.open');
      setExpandedAgent(name);
      // Scrolled to once the list is loaded and the card is drawn (the effect below): a long list
      // loads after any fixed wait, and the card then opened out of sight.
      scrollToAgent.current = name;
    // eslint-disable-next-line aimeat/no-silent-catch -- noop
    } catch { /* noop */ }
    // urlAgent is captured once at first render and never changes; the empty-deps intent is
    // "on mount", and re-running this would re-expand an agent the person had since collapsed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The agent an address or the home card asked for is scrolled into view when its card exists,
  // which is after the list has loaded; its open Mandates part, when the address asked for it.
  // The card and its part draw after their own reads, so the page watches for them (at most 20 s)
  // instead of guessing a wait: the card first, then the part the address named.
  useEffect(() => {
    const name = scrollToAgent.current;
    if (!name) return undefined;
    scrollToAgent.current = null;
    let scrolledToCard = false;
    const look = () => {
      const card = document.querySelector(`[data-agent-name="${CSS.escape(name)}"]`);
      if (!card) return false;
      const part = urlSection ? card.querySelector(`[data-part="${CSS.escape(urlSection)}"]`) : null;
      if (part) { part.scrollIntoView({ behavior: 'smooth', block: 'start' }); return true; }
      if (!scrolledToCard) { card.scrollIntoView({ behavior: 'smooth', block: 'start' }); scrolledToCard = true; }
      return !urlSection;
    };
    if (look()) return undefined;
    const watch = new MutationObserver(() => { if (look()) stop(); });
    const timer = setTimeout(() => stop(), 20000);
    function stop() { watch.disconnect(); clearTimeout(timer); }
    watch.observe(document.body, { childList: true, subtree: true });
    return stop;
    // Runs once, from the deep link captured at first render (the effect above).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The menu find opens one agent, also while this page is already open (js/open-item.js).
  useOpenItem('agents', (name) => {
    setExpandedAgent(name);
    scrollToElementSoon(`[data-agent-name="${CSS.escape(name)}"]`);
  }, agents !== null);

  // Running-now panel → open a specific agent's Tasks tab on a specific task.
  // Expand the agent, record the deep-link (nonce bump re-fires repeat clicks),
  // and scroll the agent's card into view.
  function openAgentTask(name, taskId) {
    setExpandedAgent(name);
    deepLinkNonce.current += 1;
    setDeepLink({ agent: name, taskId, nonce: deepLinkNonce.current });
    requestAnimationFrame(() => {
      const el = document.querySelector(`[data-agent-name="${name}"]`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  // The dialog stays open on a refusal and says it (scopes-modal.js): { ok: false, message } in the
  // reader's language. The operator-service codes come worded from api.js; the others the page words.
  async function handleSaveScopes(agentName, newScopes) {
    try {
      const resp = await updateAgentScopes(agentName, newScopes);
      if (resp.ok !== false) {
        showToast(t('profile.agents.scopeUi.saved'));
        setScopesModal(null);
        loadData();
        return { ok: true };
      }
      return { ok: false, message: scopeRefusalWords(resp?.error?.code, resp?.error?.message) };
    } catch (err) {
      swallowed('agents-tab: handleSaveScopes', err);
      return { ok: false, message: scopeRefusalWords(err?.code, err?.message) };
    }
  }

  // Scopes come from the shared consent panel, which owns the preset choice — this stays the
  // approve action so the tab keeps its own toast, list update and reload.
  async function handleApprove(userCode, scopes, opts) {
    // One answer at a time per request: the card's buttons wait (AgentConsent busyCode).
    if (consentBusy) return;
    setConsentBusy(userCode);
    try {
      const resp = await apiPost('/v1/agents/verify', {
        user_code: userCode,
        action: 'approve',
        scopes,
        // A new device taking over an existing agent: the owner chose whether its other sessions end.
        ...(opts?.endOtherSessions ? { end_other_sessions: true } : {}),
        owner_token: session.jwt,
      });
      if (resp?.ok !== false) {
        showToast(t('profile.agents.pendingRequests.approved'));
        setPendingRequests(prev => prev.filter(r => r.user_code !== userCode));
        loadData();
      } else {
        showToast(resp?.error?.message || t('profile.agents.pendingRequests.approveError'), true);
      }
    } catch (err) {
      swallowed('agents-tab: handleApprove', err);
      // An operator service's refusal arrives worded by api.js; the request it refused is gone, so it leaves the list.
      const service = typeof err?.code === 'string' && err.code.startsWith('OPERATOR_SERVICE');
      if (service) setPendingRequests(prev => prev.filter(r => r.user_code !== userCode));
      showToast(service ? err.message : t('profile.agents.pendingRequests.approveError'), true);
    }
    setConsentBusy(null);
  }

  function handleDeleteAgent(name) {
    // An agent an operator service set up: removing it turns the service off for this person, and the
    // confirmation says so and where it is turned on again (services/operator-services/agent-removed.ts).
    const by = (agents || []).find(a => a.name === name)?.set_by_operator;
    const words = by
      ? { message: t('profile.agents.operatorService.removeConfirm', { service: by.display_name }),
          opts: { danger: true, title: t('profile.agents.operatorService.removeTitle', { service: by.display_name }), confirmLabel: t('profile.agents.operatorService.removeLabel') },
          done: t('profile.agents.operatorService.turnedOff', { service: by.display_name }) }
      : { message: t('profile.agents.deleteConfirm') + ': ' + name + '?', opts: undefined, done: t('profile.agents.deleted') };
    confirm(words.message, async () => {
      try {
        await deleteAgent(name);
        showToast(words.done);
        loadData();
      } catch (err) { swallowed('agents-tab', err); showToast(t('profile.unknownError'), true); }
    }, words.opts);
  }

  async function handleDeny(userCode) {
    if (consentBusy) return;
    setConsentBusy(userCode);
    try {
      await apiPost('/v1/agents/verify', {
        user_code: userCode,
        action: 'deny',
        owner_token: session.jwt,
      });
      showToast(t('profile.agents.pendingRequests.denied'));
      setPendingRequests(prev => prev.filter(r => r.user_code !== userCode));
      loadData();
    } catch (e) {
      showToast(e.message || 'Deny failed', true);
    }
    setConsentBusy(null);
  }

  async function toggleFederate(agent) {
    try {
      await apiPatch(`/v1/agents/${encodeURIComponent(agent.name)}/federate`, { federate: !agent.federate });
      loadData();
    } catch (e) { showToast(e.message || t('profile.unknownError'), true); }
  }

  // A failed load is drawn as one, never as "no agents yet" (QA audit F6-05).
  if (!agents) return fleetLoad.failed ? html`<${LoadFailed} onRetry=${loadData} />` : html`<${Note} kind="loading">${t('profile.agents.loadingAgents')}<//>`;

  // The figures. Ready and never-connected read the server's health verdict, the same one the
  // rows show, so the strip and the table cannot disagree.
  const ready = agents.filter(a => ['production', 'idle'].includes(agentState(a))).length;
  const never = agents.filter(a => !a.last_seen).length;
  // One rule with the fleet page (agentNeedsAttention): a sign-in that cannot work, the node's problem
  // verdict, or a refused permission (an agent that looks connected and whose work does not get done).
  const problems = agents.filter(agentNeedsAttention);
  const federated = agents.filter(a => a.federate).length;
  const tools = agents.filter(a => a.mode === 'workstation').length;
  const waiting = pendingRequests.length + waitingCount;
  const latest = agents.reduce((best, a) => (a.last_seen && (!best || a.last_seen > best.last_seen)) ? a : best, null);
  const running = Object.values(activeTasksMap).reduce((n, list) => n + (list?.length || 0), 0);

  // Each of these opens section 02 first, because its parts are drawn only while it is open.
  const openAdd = (id) => { setAddOpen(true); requestAnimationFrame(() => requestAnimationFrame(() => scrollToSection(id))); };
  const openNew = () => { setNewOpen(true); openAdd('agp-new'); };
  const openConnect = () => { setConnectOpen(true); saveFold(session?.owner, 'connect', true); openAdd('agp-connect'); };
  const toggleConnect = () => { const next = !connectOpen; setConnectOpen(next); saveFold(session?.owner, 'connect', next); };
  const connectDoor = html`<${Action} small soft onClick=${toggleConnect}>${connectOpen ? p('close') : p('open')}<//>`;

  // The strip says how many agents there are, how many are ready, wait and have a problem; the head's
  // tags say only what the strip does not (federated agents, tool connections).
  const marks = [
    federated > 0 ? { label: p('chipFederated', { n: federated }), tone: 'dim' } : null,
    tools > 0 ? { label: p('chipTools', { n: tools }), tone: 'dim' } : null,
  ];
  // Section 02's closed row says what waits there, or how many ways it offers.
  const addSub = waitingCount > 0 ? tn('profile.agents.page.addSubWaiting', waitingCount) : p('addSub');
  const strip = [
    { key: 'agents', n: agents.length, label: p('stripAgents'), sub: p('stripAgentsSub', { ready, never }) },
    { key: 'waiting', n: waiting, label: p('stripWaiting'), sub: p('stripWaitingSub') },
    latest
      ? { key: 'seen', n: timeAgo(latest.last_seen), tone: 'coral', label: p('stripSeen'), sub: `${latest.display_name || latest.name} · ${t('profile.agents.mode.' + (latest.mode || 'interactive'))}` }
      : { key: 'seen', n: '·', label: p('stripSeen'), sub: p('stripSeenNone') },
    { key: 'problems', n: problems.length, label: p('stripProblems'), sub: problems.length ? problems.slice(0, 3).map(a => a.display_name || a.name).join(' · ') : p('stripProblemsSub') },
  ];
  const pickExample = (draft) => { setNewDraft(draft); openNew(); };
  const showAdd = () => setAddOpen(true);
  const sections = [
    { id: 'agp-list', num: '01', label: p('secAgents'), count: agents.length },
    { id: 'agp-add', num: '02', label: p('secAdd'), count: null },
    { id: 'agp-guide', num: '02.1', label: t('profile.agents.guide.title'), count: null, open: showAdd },
    { id: 'agp-basic', num: '02.2', label: t('profile.agents.basic.title'), count: null, open: showAdd },
    { id: 'agp-new', num: '02.3', label: t('profile.agents.new.title'), count: waitingCount || null, open: showAdd },
    { id: 'agp-connect', num: '02.4', label: p('secConnect'), count: null, open: showAdd },
    { id: 'agp-always', num: '03', label: t('profile.agents.always.title'), count: null, open: () => setAlwaysOpen(true) },
  ];

  // One panel element, placed first while a proposal waits and third otherwise (v31 K49). The same
  // key in both places keeps the panel mounted when it moves, so an open form keeps what was typed.
  const newAgentPanel = html`<${NewAgentPanel} key="agp-new" session=${session} showToast=${showToast} onCreated=${loadData} agents=${agents}
    open=${newOpen} setOpen=${setNewOpen} onWaiting=${setWaitingCount} draft=${newDraft} num="02.3" />`;

  return html`
    <${SettingsPage} name="agp"
      crumb=${[t('nav.profile'), t('profile.tabs.agents')]}
      title=${t('profile.agents.title')} help="concept.agent"
      marks=${marks}
      desc=${p('lede')}
      actions=${html`
        <${Loud} onClick=${openNew}>${t('profile.agents.new.button')}<//>
        <${Actions}><${Action} small onClick=${openConnect}>${p('connectDoor')}<//><//>`}
      strip=${html`
        ${/* The approval panel is a SHARED component (components/AgentConsent.js): the remake's home
              shows the same panel for the person's FIRST agent, and a copy here would drift from it.
              Behaviour is unchanged — same requests, same scope presets, same verify calls. */''}
        <${AgentConsent} requests=${pendingRequests} onApprove=${handleApprove} onDeny=${handleDeny} busyCode=${consentBusy} />
        <${FigureStrip} items=${strip} />
        <${PageStart} id="agents" done=${agents.length > 0} action=${{ onClick: openNew }}
          title=${t('profile.agents.title')} concept="concept.agent" />`}
      railTitle=${p('railTitle')}
      sections=${sections}
      pagesLabel=${p('pages')}
      pages=${RAIL_PAGES.map(([id, key]) => ({ tab: id, label: t(key), key: id }))}
      after=${html`
        ${scopesModal && html`<${ScopesModal}
          agent=${scopesModal}
          session=${session}
          onSave=${handleSaveScopes}
          onCancel=${() => setScopesModal(null)} />`}
        <${ConfirmUI} />`}>
          ${/* What waits for the person is said first, with the button that goes to it. The section
                keeps its place, so the numbers on the page run in order (Jouni, 2026-11-24). */''}
          ${waitingCount > 0 ? html`<${Note} kind="aside">${tn('profile.agents.page.waitingAside', waitingCount)}${' '}
            <${Action} small onClick=${() => openAdd('agp-new')}>${p('waitingShow')} →<//><//>` : null}

          <${Section} id="agp-list" num="01" first=${true} title=${p('secAgents')} count=${agents.length}>
            ${agents.length === 0
              ? html`<${NoAgentsYet} onPick=${pickExample} />`
              : html`
                <${AgentSearch}
                  query=${query}
                  setQuery=${setQuery}
                  shown=${agents.filter(a => matchesAgentQuery(a, query)).length}
                  total=${agents.length}
                />
                <${FilterBar} agents=${agents} tagFilter=${tagFilter} setTagFilter=${setTagFilter} groupBy=${groupBy} setGroupBy=${setGroupBy} />
                ${running > 0 ? html`<${ActiveTasksPanel}
                  activeTasksMap=${activeTasksMap}
                  agents=${agents}
                  onOpen=${openAgentTask}
                />` : null}
                ${renderAgentGroups({
                  agents,
                  tagFilter,
                  query,
                  groupBy,
                  onboardings,
                  taskStatsMap,
                  activeTasksMap,
                  changesMap,
                  onTabSeen: handleTabSeen,
                  expandedAgent,
                  toggleAgent,
                  session,
                  showToast,
                  setScopesModal,
                  handleDeleteAgent,
                  toggleFederate,
                  onPopOut: popOutAgent,
                  dnd,
                  agentOrder,
                  deepLink,
                  agentGroups,
                  collapsedGroups,
                  editingGroup,
                  setEditingGroup,
                  addGroup,
                  renameGroup,
                  removeGroup,
                  toggleGroupCollapsed,
                  groupDnd,
                })}
              `}
            ${/* The services the operator switched on that this person turned off, each with Turn on again. */''}
            <${OperatorServicesOff} showToast=${showToast} />
          <//>

          ${/* The ways to get an agent, as the parts of one section: the question, the two ready agents,
                an agent of the person's own (with what waits for approval) and connecting an AI. */''}
          <${Section} fold id="agp-add" num="02" title=${p('secAdd')} sub=${addSub} open=${addOpen} onToggle=${() => setAddOpen(v => !v)}>
          <${Note} kind="lead">${p('addLede')}<//>
          <${AgentGuide} session=${session} onConnect=${openConnect} onNew=${openNew} num="02.1" />
          <${BasicAgentsPanel} session=${session} showToast=${showToast} onCreated=${loadData} num="02.2" />
          ${newAgentPanel}

          <${Section} id="agp-connect" num="02.4" title=${p('secConnect')} count=${p('secConnectSub')} doors=${connectDoor}>
            ${!connectOpen ? html`<${Note} kind="lead">${p('connectLede')}<//>` : html`
              <${Note} kind="lead">${p('connectLede')}<//>
              ${/* The recommended road comes first and OPEN: the tool the person already pays for,
                    connected through their own app's connector settings. ai-tool-setup.ts has ranked
                    claude.ai first for months while this panel led with a terminal command; the panel
                    now agrees with its own data. */''}
              <${McpSetupGuide} poster facts stepRows />

              <${Split} heavy above="section" pad="none">
                <${Section} fold inner id="agp-connect-cli" num="" title=${t('profile.agents.connectDeveloperTitle')} open=${cliExpanded} onToggle=${() => setCliExpanded(v => !v)}>
                  <${Stack} gap="small">
                    ${takesComputers !== false && html`<${Note}><strong>${t('profile.agents.connectOptionConnectorTitle')}</strong> ${t('profile.agents.connectOptionConnectorDesc')}<//>`}
                    <${Note}><strong>${t('profile.agents.connectOptionFallbackTitle')}</strong> ${t('profile.agents.connectOptionFallbackDesc')}<//>

                    ${takesComputers === false ? html`<${NoComputersHere} session=${session} />` : html`
                    <${SubHeading}>${t('profile.agents.cliInstall')}<//>
                    <${Code} block>${connectorInstallCommand(session)}<//>
                    <${Actions}><${Loud} copy=${connectorInstallCommand(session)}>${t('profile.agents.copyCommand')}<//><//>

                    <${SubHeading}>${t('profile.agents.cliServe')}<//>
                    <${Code} block>npx aimeat connect serve --http<//>

                    <${Note}>${t('profile.agents.cliDesc')}<//>
                    <${CrewaimeatNote} />`}

                    <${SubHeading}>${t('profile.agents.agentInstructionTitle')}<//>
                    <${Note}>${t('profile.agents.agentInstructionDesc')}<//>
                    <${Code} block>${helloPrompt || (helloFailed ? t('profile.agents.agentInstructionLoadFailed') : t('common.loading'))}<//>
                    <${Actions}><${Loud} copy=${helloPrompt}>${t('common.copyForAi')}<//><//>
                  <//>

                  ${takesComputers !== false && html`<${Split} above="large" pad="large">
                    <${Action} small expanded=${platExpand} onClick=${() => setPlatExpand(!platExpand)}>
                      ${t('profile.agents.noNodejs')} <${Chevron} small up=${platExpand} down=${!platExpand} />
                    <//>
                    ${platExpand && html`
                      <${Tabs} bar kind="view" label=${t('profile.agents.noNodejs')} value=${activePlat} onSelect=${setActivePlat}
                        items=${PLATFORM_KEYS.map(k => ({ value: k, key: k, label: t(PLATFORM_LABELS[k]) }))} />
                      ${/* SAFE: PLATFORMS is hardcoded developer constant, not user input */''}
                      <${TabPanel} value=${activePlat}><${HowTo} html=${PLATFORMS[activePlat]} /><//>
                    `}
                  <//>`}
                <//>

                <${Section} fold inner id="agp-connect-paste" num="" title=${t('profile.agents.pasteAlt')} open=${pasteExpanded} onToggle=${() => setPasteExpanded(v => !v)}>
                  <${Stack} gap="small">
                    <${Note}>${t('profile.agents.pasteDesc')}<//>
                    <${Code} block>${buildAgentPrompt(session, modelRec)}<//>
                    <${Actions}><${Loud} copy=${buildAgentPrompt(session, modelRec)}>${t('common.copyForAi')}<//><//>
                  <//>
                <//>

                <${Section} fold inner id="agp-connect-crew" num="" title=${t('profile.agents.taskRunner.title')} open=${taskRunnerExpanded} onToggle=${() => setTaskRunnerExpanded(v => !v)}>
                  <${Stack} gap="small">
                    <${Note}>${t('profile.agents.taskRunner.names')}<//>
                    <${Note}>${t('profile.agents.taskRunner.whatIs')}<//>
                    <${Note}>${t('profile.agents.taskRunner.whenToUse')}<//>
                    <${Actions}>
                      <${Action} small href="https://github.com/miikkij/crewaimeat" newTab>
                        ${GhMark}${t('profile.agents.taskRunner.repoLink')}
                      <//>
                    <//>
                    <${Note}><strong>${t('profile.agents.taskRunner.exampleLabel')}</strong> ${t('profile.agents.taskRunner.exampleDesc')}<//>
                    <${TextField} id="pf-task-runner-name" label=${t('profile.agents.taskRunner.nameLabel')}
                      size="medium" placeholder="marketing-crew" value=${taskRunnerName} onInput=${setTaskRunnerName} />
                    <${Code} block>${buildTaskRunnerPrompt(session, taskRunnerName)}<//>
                    <${Actions}><${Loud} copy=${buildTaskRunnerPrompt(session, taskRunnerName)}>${t('common.copyForAi')}<//><//>
                  <//>
                <//>
              <//>
            `}
          <//>
          <//>

          ${/* What every AI of the person may do without asking (agents/allow-always-section.js). A
                permission notice links here with section=allow-always. */''}
          <${AllowAlwaysFold} showToast=${showToast} num="03" open=${alwaysOpen} setOpen=${setAlwaysOpen} />
    <//>
  `;
}
