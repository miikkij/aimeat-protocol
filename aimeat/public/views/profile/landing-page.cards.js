/**
 * @file public/views/profile/landing-page.cards.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Profile home dashboard cards, home sub-components, and the sidebar group model. Extracted from landing-page.js to satisfy max-file-lines.
 * @version-history
 *   2026-12-29 — WaitingForYou says what came of a press in the page's toast, because the row goes
 *     (security review portion 90).
 *   2026-12-27 — The usage card has the agents beside their limit, and the AI amount of the month.
 *   2026-12-26 — "Continue" opens an app with no handle on this page (security review portion 82).
 *   2026-12-22 — AI spending names the row of the apps past a day's 200 names "Other apps".
 *   2026-12-23 — "Rules for your AI" (learned-rules) in Information, after Contexts.
 *   2026-12-23 — "Past conversations" (past-chats) in Activity, after the chat sessions.
 *   2026-12-23 — "Shared matters" (matters) in Activity, before Ask someone who knows.
 *   2026-12-13 — The AI spending group's fallback title is "Spending (30 d)".
 *   2026-12-04 — "My parts" (cultivar) in Build & Share after Libraries.
 *   2026-12-04 — The Packages item is named Packages again: Get apps is now the Apps page's view.
 *   2026-12-02 — The overview's head shows the account's email under the identity, on every node
 *     (home/account-email.js).
 *   2026-11-30 — Every SIDEBAR_GROUPS item and the Messages row name their `mark` (components/MenuMark.js),
 *     drawn while the menu is the narrow column of marks; the words stay the row everywhere else.
 *   2026-11-27 — Continue's kind marks (folder, app, people, note), an agent without an avatar (agent),
 *     the next job (clock) and the promo's dismiss (close) draw Glyph marks instead of emoji.
 *   2026-11-26 — WaitingForYou draws the home's waiting list (views/shared/waiting-band.js WaitingRows)
 *     from the read the top bar and the side menu count from, and keeps no list of its own: the bar
 *     said three while this listed one, because it read the organisms' items alone.
 *   2026-11-26 — "Waiting for you" has no emoji before its title: the contents rail's number stands
 *     there now (components/ContentsRail.js), and an emoji is no part of the interface.
 *   2026-11-20 — The business group lists Reports (report subscriptions) after Usage.
 *   2026-11-19 — The account group lists Knowing the customer (kyc) after the data wallet.
 *   v1.35.0 -- 2026-12-17 -- "Publications" under Account, after Data you share: what the person publishes to partner companies and what they follow (federation phase E).
 *   v1.34.0 -- 2026-11-14 -- "Vault" under Account, after Access: the secrets a person shares and receives (wish-holvi-salaisuuksien-talletus-jako-ja-nouto-ihmisille-ja-agen).
 *   v1.33.0 -- 2026-11-08 -- "Contexts" under Information, after Memory: the things a person keeps working on with their AI, each one record their AI shapes in chat (wish-oma-konteksti-muoto-syntyy-k-yt-ss-n-kym-pyynn-st).
 *   v1.32.0 -- 2026-11-07 -- "Receivers" under Automation, after Workflows: the addresses and keys outside programs write into one place of the person's data with (wish-vastaanottimet-receivers-ulkopuolinen-ohjelma-kirjoittaa-yht).
 *   v1.31.0 -- 2026-11-02 -- "Data you share" under Account, before the Data Wallet, and in the basic menu (WP11).
 *   v1.30.0 -- 2026-10-31 -- On a node the store sold, the usage card's AI line is the AI credit left in euros with no bar (js/ai-credit.js), the number the Home, the chat and the AI page show (v28 finding 9).
 *   v1.29.0 -- 2026-10-29 -- "Your own storage" under Account, after Data Wallet: a person keeps their files in their own S3 bucket or Azure container (wish-tiedostot-azure-blob-storageen-tai-aws-s3-een-noden-yhteinen).
 *   v1.28.0 -- 2026-10-29 -- CUSTOMER_TAB_IDS: the menu on a node the store made for a buyer, the eight Jouni chose (UX review 2026-10-29, C). On such a node the profile card shows no node address, federation state, full identity, presence or pacer balance, and says "Your AI is connected" for MCP connected.
 *   v1.27.0 -- 2026-10-25 -- "Goals" under Automation, after Agents: the agents' goals and their rules.
 *   v1.26.0 -- 2026-10-24 -- "Agreements" under Account, after What others can see: the data processing agreements a person is the counterparty of (plan doc-mvmr4i2wdk0p).
 *   v1.26.0 -- 2026-10-19 -- The Agents card's rows show the agent's own picture (components/AgentAvatar.js) in place of the robot sign, when the agent has set one.
 *   v1.25.0 -- 2026-10-18 -- "What others can see" (the exposure tab) under Account, after Access, and in the basic menu: what of the person's own a stranger can read is a question a newcomer asks before anything goes in (plan doc-mvcn6c7e4e5q, V6.2).
 *   v1.24.0 -- 2026-10-11 -- The Commerce card totals money per currency and the pacing apart ("15,00 € · pacing 10 morsels"), from a checkout session's total / receipt and its pacing (receipt.pacing, pacingMorsels); a 3.x session in currency 'morsel' counts as pacing. A morsel is never a currency.
 *   v1.23.0 -- 2026-10-09 -- Visibility under Business, after Usage.
 *   v1.22.0 -- 2026-10-03 -- The overview's next steps come from the person's path (journey.next first, then the open stages after it; js/journey-steps.js), with no emoji; the extensions promo shows once the apps stage is done or the person has three apps, and its cards lose their emoji marks (guidance A2).
 *   v1.21.0 -- 2026-10-01 -- The Packages page is "Get apps", right under Apps and in the basic menu (decision D8 of the user-journey review).
 *   v1.20.2 -- 2026-09-29 -- The build-an-app step opens /v1/appcat?create=1 instead of /app-catalog.html (Jouni).
 *   v1.20.1 -- 2026-09-28 -- No escHtml() on text preact renders: preact escapes text and attributes itself, so an organism, workspace, agent, recent item or display name with a quote or an ampersand showed as &quot; / &amp;.
 *   v1.20.0 -- 2026-09-26 -- Every part is a kit component (the panels are Card panel with its headline door and note, the rows FoldRow and List, the quota bars Meter, the figures FigureStrip and Card figure doors, the band NumberBand, the tags Mark with its live square, the promo a Box with framed Cards, the waiting box the aside Note with a Group): this file writes no class (page group G8).
 *   v1.19.0 -- 2026-09-26 -- A framed box is the Object box (.poster-box), the one that stands out (an opened row, the way to take first) its raised tone; a page rule keeps only its place (a unification: Jouni's decision "Box").
 *   v1.18.0 -- 2026-09-26 -- A way on is the action link's small tone, a soft one its lower-case tone, one at the end of a row its row cut (a unification: Jouni's decision "Action link in Settings").
 *   v1.17.0 -- 2026-09-26 -- A list of things to do or of steps is the numbered list (components/NumberedIndex.js: IndexList with IndexItem, or IndexStep for a step that opens nothing): the overview's next steps with the line under each name and the first on the sun, the Wallet key steps, a calibration run's proposals, the MCP and Agents connect steps, the basic agents, a server's setup steps (the number said once), the ecosystem steps out of their grey box, the decision rules' order and the notes of your own AI use; a place keeps only its margin (a unification: Jouni's decision "Numbered list").
 *   v1.16.0 -- 2026-09-26 -- The overview's head is the home's head, the Masthead: the picture and the name at the home's sizes, the picture beside the middle of the name block; this AIMEAT's address, the marks, availability, AI chat instructions and Profile stay (a unification: Jouni's decision "Person head").
 *   v1.15.0 -- 2026-09-26 -- The overview's rows that open a recent thing, an agent or the next job are the folded row's event tone (og-fold og-fold--event): the name in bold, the time or the next run at the right; .pf-home-row and its label go (a unification: the look most tabs use).
 *   v1.14.0 -- 2026-09-26 -- The last labels over a field, a meter or a chart are the row label (.poster-label): the Decide editors' field labels, the overview's quota names, the AI budget chart's title; their own looks go (a unification: Jouni's decision Row label).
 *   v1.13.0 -- 2026-09-25 -- The overview's rows under the AI spend (where it went, by model) are the Listing; their row, name, cost, share and meta rules go, the colour mark keeps its size (a unification: the look most tabs use).
 *   v1.12.0 -- 2026-09-25 -- The P&L result and the overview's commerce, AI spend and agent ledger figures are the figure strip (.og-strip); a profit keeps its green as the fine tone and a loss its red as the danger tone (a unification: the look most tabs use).
 *   v1.11.0 -- 2026-09-25 -- The "Waiting for you" rows are the Listing (css/components/listing.css), a unification: the look most tabs use.
 *   v1.10.0 -- 2026-09-25 -- A note that asks you to look or act is the Attention note (.poster-aside, its small cut; solid for an act that cannot be undone, the waiting tone while an agent onboards) (Jouni's decision "Attention note", a unification).
 *   v1.9.0 -- 2026-09-25 -- Every tag is the Tag (.poster-chip and its tones, .poster-chips for a row), a unification: Jouni's decision Tag.
 *   v1.8.0 -- 2026-09-25 -- Every time a thing happened wears .poster-time (Jouni's decision "Timestamp", a unification).
 *   v1.7.0 -- 2026-09-25 -- The headings over lists wear .poster-day-title, grey (--quiet) over a record (Jouni's decision "Group heading", a unification).
 *   v1.6.0 -- 2026-09-25 -- A button that is a mark, not a word (a delete or close mark, a menu's
 *     dots, an arrow), is the library's small icon button, .poster-icon.poster-icon--small (Jouni's
 *     decision "Icon button").
 *   v1.5.0 -- 2026-09-25 -- Every quiet way on is the library's action link, .poster-action, with the
 *     tone its meaning names: more for "show all" and more of a list, back, text for a plain grey
 *     word, quiet (Jouni's decisions "Action link", "Panel action", "Dismiss", "Small link", "Step
 *     button").
 *   2026-09-13 -- Compose shared numeral cuts; normalize extra sizes under brief 10.7.
 *   2026-09-13 — Compose overview B1 headings and row rules from shared poster classes.
 *   2026-09-13 -- V2w: compose remaining profile section top rules from poster.css.
 *   v1.4.0 -- 2026-09-25 -- The Settings & Controls frame and its side menu are library components (SettingsFrame, SideMenu; settings-frame.css, side-menu.css); the old .pf-shell, .pf-side- and .pf-content names are gone (UI consolidation phase 5, a move).
 *   v1.3.0 -- 2026-09-13 -- V2: compose the avatar with the shared poster frame.
 *   2026-09-03 — The AI page's menu item is route id 'ai' (was 'generator'), and the usage card's
 *     own-key door goes there.
 *   2026-09-03 — "Your agents" heads the Automation group, above the Agents tab it feeds into.
 *   2026-08-28 — The poster overview: a stat is icon, numeral and label in three spans, so the
 *     stylesheet can set the numeral big on the band and drop the emoji.
 *   2026-08-24 — Live update listens on 'scheduler'; 'schedules' is emitted by nobody, so the next-job
 *     card never followed a schedule change.
 *   2026-07-19 — Re-add the orphaned OpenRouter Settings item (route id 'generator') to the Build & Share
 *     group — it lost its menu entry when the Generator feature was removed, leaving the AI-provider key
 *     config reachable only by deep link.
 *   2026-07-19 — AppDev tab (KB UI): learned-pitfall + template management surface, start-prompt copy, model badge
 *   v1.2.0 — 2026-07-16 — Drop the per-item emoji icons from SIDEBAR_GROUPS and the Inbox nav
 *     button — the sidebar renders label-only now.
 *   v1.1.0 — 2026-07-16 — Contacts tab in the Activity sidebar group.
 *   v1.0.0 — 2026-07-13 — Extracted from views/profile/landing-page.js (max-file-lines)
 */
import { h } from "preact";
import { OpenItemsList } from '/components/OpenItemsList.js';
import { Masthead } from '/components/Masthead.js';
import { AccountEmailLine } from '../shared/account-email.js';
import { IndexList, IndexItem } from '/components/NumberedIndex.js';
import { useState, useEffect, useCallback, useRef } from "preact/hooks";
import htm from "htm";
const html = htm.bind(h);
import { t } from "/js/i18n.js";
import { fmtMoney } from "/js/utils.js";
import { getNodeUrl } from "/js/services/auth.js";
import { customerNode } from "/js/site.js";
import { creditEur } from "/js/ai-credit.js";
import { money } from "/js/format.js";
import { listAgents } from "/js/services/agents.js";
import { listAllSchedules } from "/js/services/schedules.js";
import { onLiveUpdate } from "/lib/live-updates.js";
import { listRecents } from "/js/recents.js";
import { listInbox } from "/js/services/messages.js";
import { apiGet } from "/js/api.js";
import { checkHelloMcp } from "/js/services/hello-mcp.js";
import { InstructionsDialog } from "/views/profile/ai-setup-guide.js";
import { UsageChart, colorForIndex } from "/components/UsageChart.js";
import { minidenticon } from "/lib/minidenticons.min.js";
import { PresencePill } from "./landing-page.modals.js";
import { swallowed } from '/js/swallowed.js';
import { appUsageName } from '/js/services/ai-app-usage.js';
import { SideMenuItem } from '/components/SideMenu.js';
import { Card, CardGrid } from '/components/Card.js';
import { Box } from '/components/Box.js';
import { NumberBand } from '/components/NumberBand.js';
import { FigureStrip } from '/components/FigureStrip.js';
import { Meter, Tinted } from '/components/Figure.js';
import { List, Row, Name, Desc, Num, Cell, Group } from '/components/List.js';
import { Folds, FoldRow } from '/components/Folds.js';
import { Mark, Marks, Label } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { Action, Icon, Glyph } from '/components/Action.js';
import { AgentAvatar, avatarOf } from '/components/AgentAvatar.js';
import { Row as Line, Split, Space } from '/components/Layout.js';
import { useHomeState } from '/js/home-state.js';
import { STEP, openSteps, stepTitle, stepLine, stepHref } from '/js/journey-steps.js';
import { WaitingRows, moreThanShown, moreWords } from '/views/shared/waiting-band.js';
import {
  relTime, fmtClock, openProfileTab, gotoWorkspace, gotoOrganism,
  fmtBytes, fmtUsd, fmtCompact,
} from "./landing-page.helpers.js";

/* ───── Home dashboard cards ───── */

/** The groups of the waiting list the overview draws: what needs a yes, a no or words. */
const WAITING_GROUPS = ['decide', 'answer'];

/* "Waiting for you": the list the home starts with (views/shared/waiting-band.js, GET /v1/home/waiting),
 * from the read the top bar and the side menu count from, so the number there and the rows here are
 * the same things. The counts to open are left out: they are the top bar's own numbers. Draws nothing
 * when nothing waits. Until 2026-11-26 this was a list of its own (GET /v1/organisms/waiting) that
 * held only the organisms' items, so the bar said three while this listed one. */
export function WaitingForYou({ data, showToast }) {
  if (!data || !data.total) return null;
  const more = moreThanShown(data);
  return html`
    <${Note} kind="aside" size="small">
      <${Group} title=${t('profile.landing.waitingTitle') || 'Waiting for you'}>
        <${WaitingRows} data=${data} showToast=${showToast} groups=${WAITING_GROUPS} />
        ${more > 0 ? html`<${Note} kind="quiet">${moreWords(more)}<//>` : null}
      <//>
    <//>
  `;
}

/* "Continue" — the last opened things across types (workspace / app / organism), with real
 * display names. Backed by /js/recents.js (device-local). Renders nothing when empty. */
const RECENT_GLYPHS = { workspace: 'folder', app: 'app', organism: 'people', board: 'note' };
const recentMark = (type) => (RECENT_GLYPHS[type] ? html`<${Glyph} name=${RECENT_GLYPHS[type]} />` : '•');
export function ContinueCard() {
  const [items] = useState(() => listRecents(5));
  if (!items.length) return null;
  const openItem = (it) => {
    if (it.type === 'workspace' && it.data?.orgId) gotoWorkspace(it.data.orgId, it.data.wsId);
    else if (it.type === 'organism' && it.data?.orgId) gotoOrganism(it.data.orgId);
    else if (it.type === 'app' && it.data?.filename) window.open(`/v1/apps/${encodeURIComponent(it.data.owner)}/${encodeURIComponent(it.data.filename)}?mode=inline`, '_blank', 'noopener');
  };
  return html`
    <${Card} tone="panel" title=${t('profile.landing.continueTitle') || 'Continue'}>
      <${Folds}>
        ${items.map((it) => html`
          <${FoldRow} key=${it.type + it.id} num=${recentMark(it.type)} name=${it.label}
            right=${relTime(it.at)} onClick=${() => openItem(it)} />`)}
      <//>
    <//>
  `;
}

/* "Agents" — who has been active today, who is idle, and the next scheduled run. */
export function AgentsCard({ owner, initialAgents }) {
  // The Home /v1/owner/home composite already resolves the owner's agent list (initialAgents) — seed from
  // it and skip the mount /v1/agents fetch (dropping that duplicate). The next-scheduled-job row still
  // needs the schedules call (not in the composite); live-update refreshes both.
  // Excluded from the HOME card (both still live in the Agents tab):
  //   session-*  — per-session scratch identities, never user-facing.
  //   app        — the built-in agent registration creates for in-app calls. Counting it made a
  //                brand-new account read "1 agent active today" when the person had connected
  //                nothing, which is a claim about work that never happened (UX-remake v3, P5).
  const seedAgents = (list) => (Array.isArray(list) ? list : [])
    .filter(a => !String(a.name || '').startsWith('session-') && String(a.name || '') !== 'app')
    .slice().sort((a, b) => String(b.last_seen || '').localeCompare(String(a.last_seen || '')));
  const [agents, setAgents] = useState(initialAgents ? seedAgents(initialAgents) : null);
  const [nextJob, setNextJob] = useState(null);
  const loadAgents = useCallback(async () => {
    try { setAgents(seedAgents(await listAgents(owner))); } catch (err) { swallowed('landing-page.cards', err); setAgents([]); }
  }, [owner]);
  const loadSchedules = useCallback(async () => {
    try {
      const r = await listAllSchedules();
      const all = [...(r?.data?.managed || []), ...(r?.data?.extensions || []), ...(r?.data?.agentInternal || [])]
        .filter(s => s.enabled !== false && s.nextRunAt && new Date(s.nextRunAt).getTime() > Date.now())
        .sort((a, b) => String(a.nextRunAt).localeCompare(String(b.nextRunAt)));
      setNextJob(all[0] || null);
    } catch (err) { swallowed('landing-page.cards: seedAgents', err); }
  }, []);
  const load = useCallback(async () => { await Promise.all([loadAgents(), loadSchedules()]); }, [loadAgents, loadSchedules]);
  useEffect(() => { if (initialAgents) setAgents(seedAgents(initialAgents)); }, [initialAgents]);
  useEffect(() => { loadSchedules(); }, [loadSchedules]);   // schedules aren't in the composite
  const liveRef = useRef(load); liveRef.current = load;
  // 'scheduler' is the domain the emitters send; 'schedules' is emitted by nobody.
  useEffect(() => onLiveUpdate(['agents', 'agent-tasks', 'scheduler'], () => liveRef.current()), []);

  if (!agents || (agents.length === 0 && !nextJob)) return null;
  const todayStr = new Date().toDateString();
  const isToday = (s) => s && new Date(s).toDateString() === todayStr;
  const activeToday = agents.filter(a => isToday(a.last_seen)).length;
  const openAgent = (a) => {
    // eslint-disable-next-line aimeat/no-silent-catch -- a browser refusing sessionStorage here IS the answer: the tab still opens, it just does not preselect this agent
    try { sessionStorage.setItem('aimeat.agents.open', a.name); } catch { /* noop */ }
    openProfileTab('agents');
  };
  // An agent active today says so in the fine colour (main's .pf-ok).
  const seen = (a) => (a.last_seen
    ? (isToday(a.last_seen) ? html`<${Tinted} tone="fine">${t('profile.landing.agentActiveToday') || 'active today'}<//>` : relTime(a.last_seen))
    : '—');
  return html`
    <${Card} tone="panel" title=${t('profile.landing.agentsTitle') || 'Agents'} onOpen=${() => openProfileTab('agents')}
      note=${activeToday > 0 ? (t('profile.landing.activeTodayCount') || '{n} active today').replace('{n}', String(activeToday)) : null}>
      <${Folds}>
        ${agents.slice(0, 3).map(a => html`
          <${FoldRow} key=${a.gaii || a.name} num=${avatarOf(a) ? html`<${AgentAvatar} agent=${a} size="small" />` : html`<${Glyph} name="agent" />`} name=${a.display_name || a.name} right=${seen(a)} onClick=${() => openAgent(a)} />`)}
        ${nextJob ? html`
          <${FoldRow} key="nextjob" num=${html`<${Glyph} name="clock" />`} name=${nextJob.name || nextJob.id || ''}
            right=${(t('profile.landing.nextRunAt') || 'next run {time}').replace('{time}', fmtClock(nextJob.nextRunAt))}
            onClick=${() => openProfileTab('scheduler')} />` : null}
      <//>
    <//>
  `;
}

/* "Usage" — quota usage bars (memory / storage) + resource counts. Backed by the
 * cached GET /v1/owner/usage endpoint (60s server-side TTL), so it's cheap to refetch on each
 * live-update. Surfaces the same kind of quota bar the Memory tab shows, for the whole account. */

export function UsageCard({ switchTab, initialUsage }) {
  // The Home landing is the only place this renders, and its /v1/owner/home composite already carries the
  // usage summary — so we seed from initialUsage and never mount-fetch /v1/owner/usage (dropping that
  // duplicate). We still refresh on live-update for freshness after a real change.
  const [u, setU] = useState(initialUsage ?? null);
  const load = useCallback(async () => {
    try { const r = await apiGet('/v1/owner/usage'); setU(r?.data || null); } catch (err) { swallowed('landing-page.cards', err); setU(null); }
  }, []);
  useEffect(() => { if (initialUsage) setU(initialUsage); }, [initialUsage]);
  const liveRef = useRef(load); liveRef.current = load;
  useEffect(() => onLiveUpdate(['memory', 'files', 'agents', 'apps', 'organisms'], () => liveRef.current()), []);

  if (!u) return null;

  /** One line of the card: the name and what is used, then (for a quota) the bar, then what follows. */
  const line = (key, label, usedText, q, after) => html`
    <${Row} key=${key}>
      <${Cell}>
        <${Line} justify="between" wrap below="small">
          <${Label}>${label}<//>
          <${Note} kind="meta" mono inline>${usedText}<//>
        <//>
        ${q ? html`<${Meter} quota pct=${q.percent >= 0 ? q.percent : 0} />` : null}
        ${after}
      <//>
    <//>`;

  /**
   * The AI limit, which is a limit like the others and was the only one a person could not see.
   *
   * Two different facts, so two different shapes. Own key: there is no house limit, and a bar
   * would imply one. Node key: a bar, because it fills once and never refills — the grant is
   * granted a single time per person and nothing renews it.
   */
  const aiLine = (ai) => {
    if (!ai) return null;
    if (ai.own_key) return line('ai', t('profile.landing.usageAi'), t('profile.landing.usageAiOwnKey'));
    if (!(ai.granted_usd > 0) && !(ai.monthly_usd > 0)) return line('ai', t('profile.landing.usageAi'), t('profile.landing.usageAiNoGrant'));
    const spent = (ai.remaining_usd ?? 0) <= 0;
    // An amount per calendar month is used before the grant and is full again on the first.
    const monthly = ai.monthly_usd > 0;
    const grantLeft = Math.max(0, (ai.granted_usd ?? 0) - (ai.spent_usd ?? 0));
    const limit = monthly ? ai.monthly_usd + grantLeft : ai.granted_usd ?? 0;
    // A bar at zero states a fact and leaves the person there. The grant is once per person and
    // nothing renews it, so "used up" is permanent unless they do one of two things — and both
    // of them are cheaper than they assume, which is exactly what an empty bar does not say.
    const exhausted = spent ? html`
      <${Line} wrap gap="tight" above="tight">
        <${Note} kind="meta" inline>${t(monthly ? 'profile.landing.usageAiMonthSpent' : 'profile.landing.usageAiSpent')}<//>
        <${Action} small onClick=${() => switchTab('ai')}>${t('profile.landing.usageAiOwnKeyCta')}<//>
        <${Action} small onClick=${() => switchTab('agents')}>${t('profile.landing.usageAiConnectCta')}<//>
      <//>` : null;
    // On a node the store sold the credit is euros, as on the Home and in the chat, and there is no
    // bar: the node's own allowance is set high on purpose and the key's limit is the real one, so a
    // share of the allowance would be a share of nothing (js/ai-credit.js, v28 finding 9).
    const eur = creditEur(ai.remaining_usd ?? 0);
    if (eur !== null) {
      return line('ai', t('profile.landing.usageAi'),
        t('home.credit.chatLine').replace('{amount}', money(eur, 'EUR')), null, exhausted);
    }
    return line('ai', t('profile.landing.usageAi'),
      `$${(ai.remaining_usd ?? 0).toFixed(2)} ${t(monthly && !grantLeft ? 'profile.landing.usageAiLeftOfMonth' : 'profile.landing.usageAiLeftOf')} $${limit.toFixed(2)}`, ai, exhausted);
  };

  const figure = (label, value, tab) => html`<${Card} tone="figure" key=${label} figure=${value} name=${label} onOpen=${tab ? () => switchTab(tab) : undefined} />`;

  const c = u.counts;
  return html`
    <${Card} tone="panel" rule wide title=${t('profile.landing.usageTitle') || 'Usage & quotas'}>
      <${List} cols="name">
        ${line('memory', t('profile.landing.usageMemory') || 'Memory',
          `${u.memory.used_keys}/${u.memory.max_keys} ${t('profile.memory.keysWord') || 'keys'} · ${fmtBytes(u.memory.used_bytes)} / ${fmtBytes(u.memory.max_bytes)}`, u.memory)}
        ${line('storage', t('profile.landing.usageStorage') || 'Files',
          `${u.storage.used_files} ${t('profile.landing.usageFilesWord') || 'files'} · ${fmtBytes(u.storage.used_bytes)} / ${fmtBytes(u.storage.max_bytes)}`, u.storage)}
        ${u.limits?.agents?.max ? line('agents', t('profile.landing.usageAgents'), `${u.limits.agents.used}/${u.limits.agents.max}`,
    { percent: Math.min(100, Math.round((u.limits.agents.used / u.limits.agents.max) * 100)) }) : null}
        ${aiLine(u.ai)}
      <//>
      <${Space} above="large">
        <${CardGrid} cols="figures">
          ${figure(t('profile.landing.usageAgents') || 'Agents', c.agents, 'agents')}
          ${figure(t('profile.landing.usageOrganisms') || 'Organisms', c.organisms, 'organisms')}
          ${figure(t('profile.landing.usageApps') || 'Apps', `${c.apps.used}/${c.apps.max}`, 'apps')}
          ${figure(t('profile.landing.usageEcoApps') || 'Connected apps', c.ecosystem_apps, 'ecosystem')}
          ${figure(t('profile.landing.usageExtensions') || 'Extensions', `${c.extensions.used}/${c.extensions.max}`, 'extensions')}
          ${figure(t('profile.landing.usageCortexes') || 'Cortexes', c.cortexes, 'extensions')}
          ${figure(t('profile.landing.usageServices') || 'Services', `${c.services.used}/${c.services.max}`, 'offers')}
        <//>
      <//>
    <//>
  `;
}

/* "AI spend" — token/cost analytics for the owner's AI apps over the last 24h / 7d / 30d,
 * plus a per-app stacked bar of the last 30 days. Backed by GET /v1/ai/usage/history (reads the
 * retained per-day ai-usage records). Hidden until there is any spend, so it never shows an empty
 * chart to users who don't run AI apps. */

/* "Commerce" — the owner's marketplace status: purchases (checkout sessions), sales received,
 * and morsels moved, from /v1/commerce. Hidden when commerce is disabled on the node (503). */
export function CommerceCard() {
  const [stats, setStats] = useState(null);
  const load = useCallback(async () => {
    try {
      const [s, o] = await Promise.all([
        apiGet('/v1/commerce/checkout-sessions?limit=100'),
        apiGet('/v1/commerce/orders?limit=100'),
      ]);
      const sessions = s?.data?.sessions ?? [];
      const orders = o?.data?.orders ?? [];
      const completed = sessions.filter((x) => x.status === 'completed');
      // Money totals per currency (micro-units); morsels are pacing and never a currency, so they
      // total on their own. A 3.x session in currency 'morsel' counts as pacing.
      const isMorselRow = (x) => !x.currency || /^morsels?$/i.test(String(x.currency));
      const moneyBy = (list, pick) => {
        const by = {};
        for (const x of list) {
          if (isMorselRow(x)) continue;
          by[x.currency] = (by[x.currency] || 0) + (pick(x) || 0);
        }
        return by;
      };
      const pacingSum = (list, pick, legacy) => list.reduce((n, x) => n + (Number(pick(x) ?? (isMorselRow(x) ? legacy(x) : 0)) || 0), 0);
      setStats({
        bought: completed.length,
        open: sessions.filter((x) => x.status === 'open').length,
        spentBy: moneyBy(completed, (x) => (x.receipt && x.receipt.charged) ?? x.total),
        spentPacing: pacingSum(completed, (x) => x.receipt?.pacing?.morsels ?? x.pacingMorsels, (x) => x.receipt && x.receipt.charged),
        sold: orders.length,
        earnedBy: moneyBy(orders, (x) => x.receipt && x.receipt.earned),
        earnedPacing: pacingSum(orders, (x) => x.receipt?.pacing?.providerEarned, (x) => x.receipt && x.receipt.earned),
      });
    } catch (err) { swallowed('landing-page.cards', err); setStats(null); /* commerce disabled or unreachable — render nothing */ }
  }, []);
  useEffect(() => { load(); }, [load]);
  const liveRef = useRef(load); liveRef.current = load;
  useEffect(() => onLiveUpdate(['agent-tasks', 'memory'], () => liveRef.current()), []);

  if (!stats) return null;
  // "15.00 EUR · pacing 10 morsels": money in micro-units per currency, the pacing apart from it.
  const fmtTotals = (by, pacing) => [
    ...Object.entries(by).filter(([, n]) => n > 0).map(([cur, n]) => fmtMoney(n, cur)),
    pacing > 0 ? t('pacing.amount', { n: pacing }) : '',
  ].filter(Boolean).join(' · ') || t('pacing.free');
  return html`
    <${Card} tone="panel" title=${t('profile.landing.commerceTitle') || 'Commerce'}>
      <${FigureStrip} items=${[
        { key: 'bought', n: String(stats.bought), label: t('profile.landing.commerceBought') || 'Purchases', sub: fmtTotals(stats.spentBy, stats.spentPacing) },
        { key: 'sold', n: String(stats.sold), label: t('profile.landing.commerceSold') || 'Sales', sub: fmtTotals(stats.earnedBy, stats.earnedPacing) },
        { key: 'open', n: String(stats.open), label: t('profile.landing.commerceOpen') || 'Open carts', sub: t('profile.landing.commerceOpenSub') || 'checkout sessions' },
      ]} />
    <//>`;
}

/** An app's colour in the stacked chart, as a small square before its name. */
const appDot = (color) => html`<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><rect width="14" height="14" fill=${color} /></svg>`;

export function AiSpendCard() {
  const [data, setData] = useState(null);
  const load = useCallback(async () => {
    try { const r = await apiGet('/v1/ai/usage/history?days=30'); setData(r?.data || null); }
    catch (err) { swallowed('landing-page.cards', err); setData(null); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const liveRef = useRef(load); liveRef.current = load;
  useEffect(() => onLiveUpdate(['apps', 'memory'], () => liveRef.current()), []);

  if (!data || !Array.isArray(data.days) || data.days.length === 0) return null;

  const { days, apps = [], windows } = data;
  const labels = days.map((d) => d.date.slice(5));
  const datasets = apps.map((app, i) => ({
    label: appUsageName(app),
    data: days.map((d) => (d.per_app && d.per_app[app] ? d.per_app[app].cost_usd : 0) || 0),
    backgroundColor: colorForIndex(i),
  }));

  const d30 = (windows && windows.d30) || { cost_usd: 0, per_app: {} };
  const totalCost = d30.cost_usd || 0;
  const topApps = Object.entries(d30.per_app || {})
    .sort((a, b) => b[1].cost_usd - a[1].cost_usd).slice(0, 5);

  const win = (key, label, w) => ({ key, n: fmtUsd(w && w.cost_usd), label, sub: `${fmtCompact(w && w.tokens)} ${t('profile.landing.aiTokensWord') || 'tokens'}` });

  return html`
    <${Card} tone="panel" wide title=${t('profile.landing.aiSpendTitle') || 'App AI spending'}>
      <${FigureStrip} items=${[
        win('d1', t('profile.landing.aiWin24h') || 'Today', windows && windows.d1),
        win('d7', t('profile.landing.aiWin7d') || '7 days', windows && windows.d7),
        win('d30', t('profile.landing.aiWin30d') || '30 days', windows && windows.d30),
      ]} />
      ${datasets.length > 0 && html`
        <${Split} heavy above="small" below="large">
          <${UsageChart} stacked labels=${labels} datasets=${datasets} height=${180}
            legend=${false} yFormat=${fmtUsd} />
        <//>`}
      ${topApps.length > 0 && html`
        <${Group} title=${t('profile.landing.aiWhereMoney') || 'Spending (30 d)'}>
          <${List} cols="name-n-n" keepCols>
          ${topApps.map(([app, m]) => {
            const pct = totalCost > 0 ? Math.round((m.cost_usd / totalCost) * 100) : 0;
            return html`
              <${Row} key=${app}>
                <${Name} before=${appDot(colorForIndex(apps.indexOf(app)))}>${appUsageName(app)}<//>
                <${Num}>${fmtUsd(m.cost_usd)}<//>
                <${Num} quiet>${pct}%<//>
              <//>`;
          })}
          <//>
        <//>`}
    <//>`;
}

/* "Agent LLM usage" — the owner's own agent LLM ledger (priced per-call usage of the owner's
 * agents), grouped by model. A DIFFERENT system from AiSpendCard (which shows AI-apps spend) — the
 * two are never summed. Backed by the owner-scoped GET /v1/ledger/usage?group_by=model. Hidden
 * until there is any agent LLM spend, so users who don't run agents never see an empty card. */
export function AgentLedgerCard() {
  const [data, setData] = useState(null);
  const load = useCallback(async () => {
    try { const r = await apiGet('/v1/ledger/usage?group_by=model'); setData(r?.data || null); }
    catch (err) { swallowed('landing-page.cards', err); setData(null); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const liveRef = useRef(load); liveRef.current = load;
  useEffect(() => onLiveUpdate(['agents', 'agent-tasks'], () => liveRef.current()), []);

  if (!data || !data.totals || data.totals.calls === 0) return null;

  const { totals, groups = [] } = data;
  const topModels = [...groups].sort((a, b) => (b.cost_usd || 0) - (a.cost_usd || 0)).slice(0, 5);

  return html`
    <${Card} tone="panel" wide title=${t('profile.landing.agentLedgerTitle') || 'Agent LLM usage'}>
      <${FigureStrip} items=${[
        { key: 'cost', n: fmtUsd(totals.cost_usd), label: t('profile.landing.agentLedgerCost') || 'Cost' },
        { key: 'tokens', n: fmtCompact(totals.total_tokens), label: t('profile.landing.agentLedgerTokens') || 'Tokens' },
        { key: 'calls', n: fmtCompact(totals.calls), label: t('profile.landing.agentLedgerCalls') || 'LLM calls' },
      ]} />
      ${topModels.length > 0 && html`
        <${Group} title=${t('profile.landing.agentLedgerByModel') || 'By model'}>
          <${List} cols="name-desc-doors" keepCols>
          ${topModels.map((g) => html`
            <${Row} key=${g.key}>
              <${Name}>${g.key}<//>
              <${Desc}>${(g.providers && g.providers.length) ? g.providers.join(', ') + ' · ' : ''}${fmtCompact(g.total_tokens)} ${t('profile.landing.aiTokensWord') || 'tokens'} · ${fmtCompact(g.calls)}<//>
              <${Num}>${fmtUsd(g.cost_usd)}<//>
            <//>`)}
          <//>
        <//>`}
    <//>`;
}

/* ───── Sub-components ───── */

/* The MCP-connected mark. DERIVED from the Hello MCP proof key on every read, never stored and
 * never settable by the user: only their AI can produce it, by writing through the connection.
 * Renders nothing at all until the read resolves, and nothing when unproven — an unproven state
 * belongs in the next-steps list as an action, not in the identity card as a complaint. */
function McpConnectedBadge() {
  const [proven, setProven] = useState(undefined);
  useEffect(() => {
    let cancelled = false;
    checkHelloMcp()
      .then(r => { if (!cancelled) setProven(r.passed); })
      .catch((err) => { swallowed('landing-page.cards: McpConnectedBadge', err); });
    return () => { cancelled = true; };
  }, []);
  if (!proven) return null;
  // A buyer never met the protocol's name: the same fact in their words (UX review 2026-10-29, C).
  return html`<${Mark} tone="sun" live>${customerNode() ? t('profile.aiConnected') : (t('profile.mcpConnected') || 'MCP connected')}<//>`;
}

export function ProfileCard({ tier, stats, session, onEditProfile, switchTab }) {
  const NODE_URL = getNodeUrl();
  const [instrOpen, setInstrOpen] = useState(false);
  const isNew = tier === 'new';
  const isExperienced = tier === 'experienced';
  const avatarSvg = minidenticon(typeof session.owner === 'string' && session.owner ? session.owner : 'user');

  // Stats are NAVIGATION, not decoration — each one opens its own section.
  const stat = (icon, val, labelKey, tabId, fine) => ({ key: labelKey, icon, n: val, label: t(labelKey), onOpen: () => switchTab?.(tabId), fine });
  // On a customer's node the card speaks the buyer's words (UX review 2026-10-29, C): no node address,
  // no federation state, no full identity with the node's id, no presence and no pacer balance.
  const customer = customerNode();
  const hasMorsels = !customer && stats.balance != null && stats.balance !== '-' && stats.balance > 0;
  const band = isNew ? [
    stats.memory > 0 && stat('\u{1F9E0}', stats.memory, 'profile.stats.memories', 'memory'),
    hasMorsels && stat('\u{1F48E}', stats.balance, 'profile.stats.morsels', 'wallet', true),
  ] : [
    stats.apps > 0 && stat('\u{1F4F1}', stats.apps, 'profile.stats.apps', 'apps'),
    stats.memory > 0 && stat('\u{1F9E0}', stats.memory, 'profile.stats.memories', 'memory'),
    hasMorsels && stat('\u{1F48E}', stats.balance, 'profile.stats.morsels', 'wallet', true),
    stats.services > 0 && stat('\u{1F50C}', stats.services, 'profile.stats.services', 'actions'),
    isExperienced && stats.agents > 0 && stat('\u{1F916}', stats.agents, 'profile.stats.agents', 'agents'),
  ];
  const federated = typeof stats.nodes === 'number' && stats.nodes > 0;

  return html`
    <${Masthead} avatarSvg=${avatarSvg} name=${session.displayName || session.owner}
      identity=${customer ? '' : session.ghii || ''}
      identityTitle=${t('home.identityHint')}
      onAvatar=${() => onEditProfile?.()} avatarTitle=${t('profile.landing.editProfile')}
      plate=${html`
        ${!customer && html`<${Note} kind="meta" mono>${t('profile.node')}: ${NODE_URL}<//>`}
        <${AccountEmailLine} />
        <${Space} above="small"><${Marks}>
          <${McpConnectedBadge} />
          ${customer ? null : federated
            ? html`<${Mark} live>${t('profile.federation.statusConnected').replace('{count}', String(stats.nodes))}<//>`
            : html`<${Mark}>${t('profile.federation.statusStandalone')}<//>`}
        <//><//>`}>
      ${!customer && html`<${PresencePill} />`}
      <${Action} onClick=${() => setInstrOpen(true)}
        title=${t('setup.instrBtnHint') || 'The block to paste into your AI chat’s instructions, and where it goes in your tool'}>
        ${t('setup.instrBtn') || 'AI chat instructions'}<//>
      <${Action} onClick=${() => onEditProfile?.()}>${t('profile.landing.profileBtn') || 'Profile'}<//>
    <//>
    <${NumberBand} items=${band} />
    <${InstructionsDialog} open=${instrOpen} onClose=${() => setInstrOpen(false)} />
  `;
}

/* "Your next steps": the person's path from GET /v1/home/state `journey` (services/situation/journey-state.ts),
 * the next open stage first and the open ones after it, the same steps the home, the help page and
 * the chat's starters show (js/journey-steps.js). The card waits for the journey, so a step
 * never shows and then leaves; with the path walked only the open items stay. A step that lives
 * in Settings switches the tab, any other one opens its page. */
export function NextSteps({ switchTab }) {
  const { journey } = useHomeState();
  const steps = openSteps(journey);
  if (steps === null) return null;
  const go = (id) => (STEP[id].tab ? switchTab(STEP[id].tab) : window.location.assign(stepHref(id)));

  return html`
    <${Space} above="section">
      <${Card} tone="panel" title=${t('profile.landing.nextTitle')}>
        ${steps.length > 0 && html`<${IndexList}>
          ${steps.map((id, i) => html`
            <${IndexItem} key=${id} first=${i === 0} onClick=${() => go(id)}
              line=${stepLine(id)}>${stepTitle(id)}<//>
          `)}
        <//>`}
        <${OpenItemsList} />
      <//>
    <//>
  `;
}

/* The extensions promo: shown once the path's apps stage is done (an app or an installed package)
 * or the person has three apps, because charts and a canvas are the step after a first app, not
 * before it. Dismissable for good; the same content lives on the Extensions page. */
export function CortexSection({ switchTab, onDismiss, appCount = 0 }) {
  const { journey } = useHomeState();
  const appsDone = !!journey?.stages?.find((s) => s.id === 'apps')?.done;
  if (!appsDone && appCount < 3) return null;
  const dismiss = html`<${Icon} small label=${t('profile.landing.promoDismiss') || 'Hide'}
    onClick=${(e) => { e.stopPropagation(); onDismiss?.(); }}><${Glyph} name="close" /><//>`;
  return html`
    <${Box} marks=${html`<${Label}>${t('profile.landing.cortexSectionTitle')}<//>`} end=${dismiss}>
      <${CardGrid} cols="two">
        <${Card} tone="framed" name=${t('profile.landing.cortexCharts')} text=${t('profile.landing.cortexChartsDesc')} onOpen=${() => switchTab('extensions')} />
        <${Card} tone="framed" name=${t('profile.landing.cortexCanvas')} text=${t('profile.landing.cortexCanvasDesc')} onOpen=${() => switchTab('extensions')} />
      <//>
    <//>
  `;
}

/* (AppStrip removed — the cross-type "Continue" card replaced it: raw filenames in a horizontal
 * scroller duplicated the Apps tab and read as a file listing.) */

/* ───── Inbox nav button — fixed under Home (non-movable), with an unread badge ───── */

export function InboxNavButton({ active, onClick }) {
  const [unread, setUnread] = useState(0);
  const load = useCallback(async () => {
    try { const d = await listInbox(); setUnread(d?.unread || 0); } catch (err) { swallowed('landing-page.cards: InboxNavButton', err); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const ref = useRef(load); ref.current = load;
  useEffect(() => onLiveUpdate(['messages'], () => ref.current()), []);
  return html`<${SideMenuItem} active=${active} onClick=${onClick} count=${unread} mark="mail">${t('profile.tabs.inbox')}<//>`;
}

/* ───── Persistent sidebar groups (replaces the tier-adaptive menu) ─────
 * Every tab is always present and grouped into stable sections — no activity-based
 * hiding, so humans and agentic developers can predict where each tab lives.
 * Group titles reuse existing i18n keys; tab labels reuse profile.tabs.* / *.tabLabel. */
/* Grouping follows the information-refinement pipeline and usage frequency, not an
 * abstract taxonomy (the old Daily/Personal/Technical groups are gone). Badges remain
 * reserved for action-required counts only — never static totals. */
export const SIDEBAR_GROUPS = [
  { titleKey: 'profile.landing.menuInformation', items: [   // find-anything → raw → curated → governed
    { id: 'discover', labelKey: 'discover.tabLabel', mark: 'compass' },
    { id: 'organisms', labelKey: 'profile.tabs.organisms', mark: 'people' },
    { id: 'memory', labelKey: 'profile.tabs.memory', mark: 'database' },
    /* A person's contexts: one memory record each, kept and shaped by their AI in chat; the page
     * shows them and holds who can read each one, archive and delete. */
    { id: 'contexts', labelKey: 'profile.tabs.contexts', mark: 'layers' },
    /* What the person corrected once and every AI of theirs follows from then on (2026-12-23). */
    { id: 'learned-rules', labelKey: 'profile.tabs.learnedRules', mark: 'checklist' },
    { id: 'notebook', labelKey: 'profile.tabs.notebook', mark: 'note' },
    { id: 'living', labelKey: 'profile.tabs.living', mark: 'file' },
    { id: 'knowledge', labelKey: 'knowledge.tabLabel', mark: 'book' },
    { id: 'boards', labelKey: 'profile.tabs.boards', mark: 'board' },
  ] },
  { titleKey: 'profile.landing.menuAutomation', items: [    // agents + their infrastructure
    { id: 'fleet', labelKey: 'profile.tabs.fleet', mark: 'pulse' },
    { id: 'agents', labelKey: 'profile.tabs.agents', mark: 'agent' },
    { id: 'goals', labelKey: 'profile.tabs.goals', mark: 'target' },
    { id: 'ecosystem', labelKey: 'profile.tabs.ecosystem', mark: 'external' },
    { id: 'offers', labelKey: 'profile.tabs.offers', mark: 'send' },
    { id: 'scheduler', labelKey: 'profile.tabs.scheduler', mark: 'clock' },
    { id: 'workflows', labelKey: 'profile.tabs.workflows', mark: 'flow' },
    /* An address and a key an outside program writes into one place of the person's data with
     * (design canvas "Vastaanottimet", 2026-11-07). */
    { id: 'receivers', labelKey: 'profile.tabs.receivers', mark: 'download' },
    { id: 'actions', labelKey: 'profile.tabs.services', mark: 'bolt' },
    { id: 'mcp', labelKey: 'profile.tabs.mcp', mark: 'plug' },
  ] },
  { titleKey: 'profile.landing.menuActivity', items: [      // communication + events
    { id: 'contacts', labelKey: 'contacts.tabLabel', mark: 'person' },
    /* One thing settled with another person, each through their own AI (2026-12-23). */
    { id: 'matters', labelKey: 'profile.tabs.matters', mark: 'person-check' },
    /* Ask someone who knows: questions between members of this node (design canvas "Apu-sivu",
     * 2026-11-14). */
    { id: 'help', labelKey: 'profile.tabs.help', mark: 'question' },
    { id: 'notifications', labelKey: 'profile.tabs.notifications', mark: 'bell' },
    { id: 'email', labelKey: 'profile.tabs.email', mark: 'at' },
    { id: 'chatsessions', labelKey: 'profile.tabs.chatSessions', mark: 'chat' },
    /* What the person left unfinished with an AI elsewhere, found and brought here (2026-12-23). */
    { id: 'past-chats', labelKey: 'profile.tabs.pastChats', mark: 'checklist' },
  ] },
  { titleKey: 'profile.landing.menuBusiness', items: [     // the company and its money
    { id: 'companies', labelKey: 'profile.tabs.companies', mark: 'building' },
    { id: 'pnl', labelKey: 'profile.tabs.pnl', mark: 'chart' },
    { id: 'usage', labelKey: 'profile.tabs.usage', mark: 'gauge' },
    /* Report subscriptions: what AI made and what passed through, sent on a rhythm the person chose
     * (services/reports/subscriptions.ts). */
    { id: 'reports', labelKey: 'profile.tabs.reports', mark: 'report' },
    { id: 'visibility', labelKey: 'profile.tabs.visibility', mark: 'globe' },
  ] },
  { titleKey: 'profile.landing.menuBuildShare', items: [
    { id: 'apps', labelKey: 'profile.tabs.apps', mark: 'app' },
    /* The Packages page, placed under Apps (Jouni's decision D8, 2026-10-01). It was named Get apps
     * until that name went to the Apps page's view that installs from the package repository; since
     * 4.12.2026 it carries its own name, Packages: the installed packages and the ones you make. */
    { id: 'packages', labelKey: 'profile.tabs.packages', mark: 'cart' },
    { id: 'appdev', labelKey: 'profile.tabs.appDev', mark: 'bulb' },
    /* foundry removed from the menu 2026-06-10 (owner: not in use). The tab module and
     * its route id still exist — restore by re-adding this item. */
    { id: 'extensions', labelKey: 'profile.tabs.extensions', mark: 'puzzle' },
    { id: 'libraries', labelKey: 'librariesTab.tabLabel', mark: 'books' },
    /* The Cultivar parts the person made from their apps, who may take them, and who uses them. */
    { id: 'cultivar', labelKey: 'myParts.title', mark: 'layers' },
    { id: 'capabilities', labelKey: 'capabilities.tabLabel', mark: 'spark' },
    { id: 'skills', labelKey: 'skills.tabLabel', mark: 'cap' },
    { id: 'portfolio', labelKey: 'portfolio.tabLabel', mark: 'case' },
    /* The AI models page: which model answers, on whose key, within what daily budget. Route id 'ai'
     * since 2026-09-03; 'generator' (the tab it grew out of) still resolves through profile.js. */
    { id: 'ai', labelKey: 'profile.generator.openrouter.title', mark: 'chip' },
    { id: 'calibrator', labelKey: 'profile.calibrator.tabLabel', mark: 'sliders' },
    /* TODO(owner 2026-06-10): "work" placement is undecided — parked at the bottom of
     * Build & Share until re-evaluated. */
    { id: 'work', labelKey: 'profile.tabs.work', mark: 'checklist' },
  ] },
  { titleKey: 'profile.landing.menuAccount', items: [
    { id: 'wallet', labelKey: 'profile.tabs.wallet', mark: 'wallet' },
    /* Every data package the person shares, who reads it, and the data products that build them
     * (WP11, board Jakamasi-data), beside the Data Wallet and What others can see. */
    { id: 'sharedData', labelKey: 'profile.tabs.sharedData', mark: 'share' },
    /* What the person publishes to partner companies with a signed use right, and what they follow
     * on other servers (federation phase E). */
    { id: 'publications', labelKey: 'profile.tabs.publications', mark: 'send' },
    { id: 'dataWallet', labelKey: 'profile.tabs.dataWallet', mark: 'idcard' },
    { id: 'kyc', labelKey: 'profile.tabs.kyc', mark: 'person-check' },
    { id: 'storage', labelKey: 'profile.tabs.storage', mark: 'drive' },
    { id: 'access', labelKey: 'profile.tabs.access', mark: 'lock' },
    /* Secrets a person shares and receives: keys, passwords, configurations and files (design
     * canvas "Holvi", 2026-11-14). */
    { id: 'vault', labelKey: 'profile.tabs.vault', mark: 'vault' },
    { id: 'exposure', labelKey: 'profile.tabs.exposure', mark: 'eye' },
    { id: 'agreements', labelKey: 'profile.tabs.agreements', mark: 'sign' },
  ] },
  /* Operator-only: the group AND its routes are gated on the operator role (open()
   * refuses these ids for non-operators; the underlying APIs enforce server-side).
   * nodeStats left the menu — it lives as a tab on the Nodes page now. */
  { titleKey: 'profile.landing.menuInfra', adminOnly: true, items: [
    { id: 'federation', labelKey: 'profile.tabs.federation', mark: 'network' },
    { id: 'nodes', labelKey: 'profile.tabs.nodes', mark: 'server' },
    { id: 'security', labelKey: 'profile.tabs.security', mark: 'shield' },
  ] },
];

/**
 * The BASIC menu: what a person needs before they have built anything on the node. 38 items in
 * one flat list was a measured wall for a non-technical newcomer (UX-remake v3, K5), and the
 * chat-first model says the profile's deeper surfaces are for technical users. Everything else
 * is one "Show all tools" toggle away, and the toggle state is remembered — nothing is removed.
 * Operator-only groups are never in the basic set (they are role-gated anyway).
 */
export const BASIC_TAB_IDS = new Set([
  'companies',                                  // your company: address, legal identity, sender
  'organisms', 'memory', 'notebook',            // where the work and knowledge live
  'agents', 'mcp',                              // the chat/agent connection
  'notifications', 'contacts',                  // what happened, who with
  'apps', 'packages', 'portfolio',              // what you made, and the apps you get
  'wallet', 'access', 'exposure', 'sharedData', // account; what you share as data (WP11)
]);

/**
 * The menu on a customer's node (one the store made for a buyer, site.js customerNode()): seven
 * places plus Orders and invoices, which the menu adds as a link to the store. Jouni chose it on
 * 2026-10-29 from the UX review of the first purchase ("Karsittu, 8 kohtaa"): the shared spaces,
 * memory, agents, connecting their AI, the AI and its allowance, apps, and access. Everything else
 * is one "Show all tools" toggle away, as in the basic menu.
 */
export const CUSTOMER_TAB_IDS = new Set(['organisms', 'memory', 'agents', 'mcp', 'ai', 'apps', 'access']);

// Flat item lookup (pinned section renders items by id).
export const SIDEBAR_ITEM_BY_ID = Object.fromEntries(SIDEBAR_GROUPS.flatMap(g => g.items.map(it => [it.id, it])));
export const INFRA_TAB_IDS = new Set(['federation', 'nodes', 'nodeStats', 'security']);
// Defaults stay inside BASIC_TAB_IDS: a default pin to a tool the basic menu hides (scheduler,
// until 2026-08-07) contradicted the two-level menu the moment it shipped.
export const DEFAULT_PINS = ['organisms', 'agents', 'memory', 'mcp'];
