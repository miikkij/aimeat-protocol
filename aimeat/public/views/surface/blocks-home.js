/**
 * @file public/views/surface/blocks-home.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every block of a member's home, as the engine mounts it. Each one is a thin adapter
 *   around a component that already existed in views/home/: it fetches what that component needs and
 *   nothing else, and subscribes to the domains that can change it.
 *
 *   THE COMPONENTS ARE UNCHANGED. This file is the wiring, not a rewrite. The home's own rules stay
 *   where they were written — a block with nothing to say renders nothing, a busy account's chips
 *   fold rather than spill — because those live inside the components these adapters mount.
 *
 *   WHAT THIS CHANGES IS WHEN THINGS ARE READ. The old home ran eleven requests through one loader
 *   and re-ran all eleven on any SSE event whatsoever. Here a mailbox arriving re-reads the mailbox.
 * @structure NameplateBlock · McpConnectBlock · MatBlock · MailboxBlock · YourTurnBlock · ChatDoorBlock · FleetBlock ·
 *   OverviewBlock · AgentsBlock · ThingsBlock · PlaybooksBlock · AchievementsBlock · FeedBlock · OpenItemsBlock · InstallCtaBlock ·
 *   OwnAimeatBlock · TrustBlock · StepsBlock
 * @usage Reached through views/surface/block-map.js, never imported directly by a view.
 * @version-history
 *   2026-12-29: What came of a press in "Waiting for you" and on an agent's proposal is said in the
 *     page's toast (`ctx.showToast`; security review portion 90).
 *   2026-12-26: The new view's home (`ctx.focusView`): what waits is one list, the feed says each
 *     result's first sentence (home/away-results.js), and the agents band has no proposals, because
 *     the list above it has them.
 *   2026-12-12: The agents band's count is every agent, the connected AIs included, as the Agents page
 *     counts them; it counted the agents the node runs only, so the home said 4 and the page 7.
 *   2026-12-02: What a closed section shows (FoldFacts, views/home/home-fold.js): what waits and
 *     what waits for an answer with their moments, what has gone quiet, the agents at work and the
 *     proposals, how far the setup is (done: it starts closed), and the latest events.
 *   2026-12-02: The AI credit under the name is the buyer's only on a store place (home/place-buyer.js):
 *     an invited person's nameplate shows neither the credit nor its top-up (Solo walk, A1).
 *   2026-12-02: The nameplate shows the account's email under the identity (home/account-email.js).
 *   2026-11-28: ChatDoorBlock's path names no next step of its own while a wish waits: the wish card at
 *     the top of the home is that step (wish-task.js).
 *   2026-11-28: WaitingBlock shows before the first connection too, when something already waits: the
 *     top bar counted the operator's welcome message on Home and the home had no part that listed it
 *     (usability review 2026-11-28). With nothing waiting a new person's home is unchanged.
 *   2026-11-26: WaitingBlock reads under the key and the address of js/waiting-data.js, which
 *     the top bar and the side menu read too: one request for the three. The strings are unchanged.
 *   2026-11-25: WaitingBlock, "Waiting for you" (views/shared/waiting-band.js, GET /v1/home/waiting): one
 *     list of everything that waits for the person, with its count on the contents rail.
 *   2026-11-14: TeamsBlock, "Your teams" (views/home/teams-band.js, GET /v1/teams/status and /v1/teams/waiting).
 *   2026-11-14: AskBlock, "Who knows?" of Ask someone who knows (views/home/ask-band.js, GET /v1/help/inbox);
 *     YourTurnBlock marks a thread a question opened and lists those first (prop helpFirst).
 *   2026-11-14: AgentsBlock and YourTurnBlock give the home's contents rail their count (agents at
 *     work, threads waiting) on a marker with no box of its own (components/ContentsRail.js).
 *   2026-11-10: YourTurnBlock asks for the waiting threads of its window only, the first `max` and
 *     the count of all (GET /v1/messages/conversations?waiting&since&limit&preview); the same rows
 *     and the same "N more are waiting".
 *   2026-11-09: ThingsBlock reads the owner's own apps (GET /v1/apps?own=true) and walks the node's
 *     whole catalogue only when a favourite is another owner's app, whose chip takes its name from
 *     that list: 600 kB and two requests less on a Home at 288 apps on the node.
 *   2026-11-01: The credit plate says no message count, only "Tekoälysaldoa jäljellä X €" (Jouni, 1.11
 *     04.00: no promises about what the credit lasts).
 *   2026-11-01: The credit plate reads "Tekoälysaldoa jäljellä X € – saat vielä noin N viestiä" in the
 *     page's own type (N by the store's price of a message, js/ai-credit.js messagesFor), and "Osta
 *     lisää tekoälyä" is a small button (Jouni's review of v34, A3).
 *   2026-10-31: OverviewBlock, the account at a glance and the way to the Overview page
 *     (views/home/overview-band.js, GET /v1/overview).
 *   2026-10-31: the v32 approval (K26; Jouni) set the line "Tekoälysaldo X € · oma tekoälysi on käytössä · Osta lisää
 *     tekoälyä", and under it "Kertamaksu. Ei uutta tilausta." (home.credit.topupNote).
 *   2026-10-31: Jouni's review of v31 (K26): on a node the store sold the nameplate shows no name
 *     while the only name is the account id; the credit line reads "AI-saldo X € · oma tekoälysi on
 *     valmis käyttöön · Osta lisää saldoa", without "mikä tämä on?".
 *   2026-10-31: The credit line's "Buy more credit" is there at all times, in the page's language,
 *     not only when the credit runs low (v28 #19).
 *   2026-10-31: The credit line ends with "what is this?", a link to the help page's cost section,
 *     so the term is explained where it first appears (Jouni's rule that a term is taught while it is used).
 *   2026-10-31: On a node the store sold, NameplateBlock carries the AI credit in euros under the
 *     name, with whether the AI is ready and the store's top-up link when it runs low; the "this is
 *     a demo" block draws nothing there (Jouni v27 P3, P6).
 *   2026-10-29: NameplateBlock leaves out the full identity on a customer's node: it carries the
 *     node's id, which a buyer never needs to read (UX review 2026-10-29, C).
 *   2026-10-25: YourTurnBlock passes each thread's last message time and the person's window
 *     (home.prefs.turnDays), and writes the window when it is changed.
 *   2026-10-10: AgentsBlock, the band where a person makes an agent from one sentence and sees the
 *     ones at work and their machines (views/home/agents-band.js, GET /v1/home/agents).
 *   2026-10-06: OwnAimeatBlock passes `soon` and the discount code, so its slab gives the code when
 *     pressed (site.store_soon_code).
 *   2026-10-06: OwnAimeatBlock's slab says "Opens soon" and leads nowhere while the store does not
 *     take orders (site.store_status "soon").
 *   2026-09-27: OwnAimeatBlock draws components/OwnAimeat.js, which carries the markup it wrote,
 *     unchanged; the block passes the words and the store (page group G9, a move).
 *   2026-09-23: OwnAimeatBlock's classes named by role, koti-own* to poster-own-aimeat* (UI
 *     consolidation phase 1, a move).
 *   2026-09-23: Composed from the shared parts in css/parts.css and css/parts-steps.css (class names by role, values moved from views/home.css unchanged; UI consolidation slice 1).
 *   2026-09-15: OwnAimeatBlock, a demo site's card that sends a person to the store for their own
 *     AIMEAT. The operator adds it; no built-in home has it.
 *   2026-09-14: YourTurnBlock, which lists the threads whose last word was somebody else's. The
 *     mailbox row had the unread count and nothing said WHICH conversations were waiting; the
 *     conversations list already carries who spoke last, so this needed no new door.
 *   2026-09-09: Home journey starts with a connected AI; useful prompts and account settings are within reach.
 *   v1.1.0 — 2026-08-27 — McpConnectBlock, and the mcp- platform-name shaping it shares with
 *     ChatDoorBlock lifted into one function: useShared caches by key and shapes at read time, so
 *     two blocks on '/v1/chat-instances' with two different shapes would race.
 *   v1.0.0 — 2026-08-26 — Initial.
 */
import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t, tn, getLocale } from '/js/i18n.js';
import { useShared } from '/js/shared-read.js';
import { WAITING_MAX, WAITING_DOMAINS, waitingKey, waitingPath } from '/js/waiting-data.js';

/** How much of each waiting thread's last message the band asks for; a row shows one line of it. */
const TURN_PREVIEW = 240;
import { useHomeState } from '/js/home-state.js';
import { useHomePrefs } from '/js/home-prefs.js';
import { FoldFacts } from '/views/home/home-fold.js';
import {
  MailboxRow, YourTurn, FleetLine, Things, FavoriteApps, Playbooks, TrustLine, Achievements, turnWindow,
} from '/views/home/status-parts.js';
import { HomeHeader } from '/views/home/header.js';
import { HomeJourney } from '../home/journey.js';
import { AccountEmailLine } from '../shared/account-email.js';
import { placeBuyer } from '../home/place-buyer.js';
import { useWaitingWish } from '../home/wish-task.js';
import { HomeFeed } from '/views/home/feed.js';
import { AwayResults } from '/views/home/away-results.js';
import { AgentsBand } from '/views/home/agents-band.js';
import { AskBand } from '/views/home/ask-band.js';
import { TeamsBand } from '/views/home/teams-band.js';
import { WaitingBand } from '/views/shared/waiting-band.js';
import { OverviewBand } from '/views/home/overview-band.js';
import { OpenItemsList } from '/components/OpenItemsList.js';
import { InstallCta } from '/components/InstallCta.js';
import { McpQuickConnect } from '/components/McpInstall.js';
import { listApps } from '/js/services/apps.js';
import { swallowed } from '/js/swallowed.js';
import { storeHref, storeOpensSoon, storeSoonCode, customerNode, storeOrdersHref } from '/js/site.js';
import { aiCredit, topupHref } from '/js/ai-credit.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { money } from '/js/format.js';
import { LinkLine } from '/components/LinkLine.js';
import { OwnAimeat } from '/components/OwnAimeat.js';
import { Note } from '/components/Note.js';

const tr = (key, fallback) => { const v = t(key); return v && v !== key ? v : fallback; };
/** A closed section's summary: a count in words, in the person's language (views/home/home-fold.js). */
const counted = (key, fallback, n) => {
  const v = tn(key, n);
  return v && !v.startsWith(key) ? v : fallback.replace('{n}', String(n));
};

/** The session carries the identity either as a string or wrapped; the nameplate wants the string. */
const identityOf = (session) =>
  (typeof session?.ghii === 'string' ? session.ghii : (session?.ghii?.ghii ?? null));

// ── The person ──

/**
 * The AI credit under a buyer's name, in euros, with whether their AI is ready, and where to buy
 * more (Jouni v27 P6). The top-up link is there at all times, not only when the credit runs low:
 * a buyer who wants more before it runs out found no way to buy it (v28 #19). Nothing on a node the
 * store did not sell (ai-credit.js).
 */
/**
 * "Orders and invoices" under the buyer's name, on every visit. It stood only in the welcome, which
 * leaves the home once the person's AI is connected, and then only Settings had it (Solo walk
 * 2026-12-02, B6). The buyer's alone (place-buyer.js); nothing where the store gave no orders address.
 */
function OrdersLine(/** @type {{ buyer: boolean }} */ { buyer }) {
  const orders = buyer ? storeOrdersHref(getLocale()) : '';
  if (!orders) return null;
  return html`<${Actions}><${Action} small soft href=${orders} newTab>${tr('profile.landing.ordersInvoices', 'Orders and invoices')}<//><//>`;
}

function CreditPlate(/** @type {{ buyer: boolean }} */ { buyer }) {
  // The credit and its top-up are the buyer's: a person the buyer invited sees neither (place-buyer.js).
  const customer = customerNode() && buyer;
  const { data } = useShared('chat-status', customer ? '/v1/chat/status' : null, ['chat']);
  // The read is shared under one key, and the welcome fills it for everyone, so not asking is not
  // enough: a person who is not the buyer gets nothing drawn.
  if (!customer) return null;
  const credit = aiCredit(data);
  if (!credit) return null;
  const amount = money(credit.eur, 'EUR');
  const stateText = {
    ready: tr('home.credit.ready', 'your AI is ready'),
    low: tr('home.credit.low', 'running low'),
    empty: tr('home.credit.empty', 'used up'),
    off: tr('home.credit.off', 'the AI is switched off in your AIMEAT'),
  }[credit.state];
  const topup = topupHref(getLocale());
  // The credit in euros in the page's own type, never as a count of messages (Jouni, 1.11 04.00); the
  // state only when it is not the ordinary "ready" (Jouni's review of v34).
  const left = tr('home.credit.left', 'AI credit left {amount}').replace('{amount}', amount);
  return html`
    <${Note} kind="lead">${credit.state === 'ready' ? left : `${left} · ${stateText}`}<//>
    ${topup && html`<${Actions}>
      <${Loud} control href=${topup} newTab>${tr('home.credit.topup', 'Buy more AI')}<//>
      <${Note} kind="meta" inline>${tr('home.credit.topupNote', 'One-off payment. No new subscription.')}<//>
    <//>`}`;
}

export function NameplateBlock(/** @type {{ ctx?: any, props?: Record<string, any>, title?: string, text?: string, blockKey?: string }} */ { ctx }) {
  const { state } = useHomeState();
  if (!state) return null;
  // On a node the store sold, a name that is only the account id ("KOEUUSI417276") is not shown as
  // the page's big heading: the nameplate goes without a name until the person gives one; the
  // welcome above already says whose AIMEAT this is (v31 K26).
  const idOnly = customerNode() && (!state.displayName || state.displayName === state.owner);
  return html`<${HomeHeader}
    name=${idOnly ? '' : state.displayName}
    owner=${state.owner}
    identity=${customerNode() ? '' : identityOf(ctx?.session) ?? state.ghii}
    plate=${html`<${AccountEmailLine} /><${CreditPlate} buyer=${placeBuyer(ctx?.session)} /><${OrdersLine} buyer=${placeBuyer(ctx?.session)} />`}
    onOpenSettings=${ctx?.openSettings} />`;
}

// ── What they have ──

export function MatBlock() {
  const { state } = useHomeState();
  const url = state?.mat?.standaloneUrl || state?.mat?.url;
  if (!url) return null;
  return html`
    <${LinkLine} label=${tr('home.webpage', 'Your webpage, made by your AI:')}
      href=${url} text=${url.replace('https://', '').replace('http://', '')} />`;
}

export function MailboxBlock() {
  const { data } = useShared('mail', '/v1/messages/inbox?per_page=1', ['messages'],
    (d) => ({ unread: d?.unread ?? 0 }));
  if (!data) return null;
  return html`<${MailboxRow} mail=${data} />`;
}

/**
 * The handle inside any principal id: 'alice@node' → 'alice', 'bot#alice@node' → 'bot'. A home row
 * needs a word a person recognises, and the conversations list carries the id rather than a name.
 */
function handleOf(id) {
  const beforeAt = String(id ?? '').split('@')[0];
  return beforeAt.includes('#') ? beforeAt.split('#').pop() : beforeAt;
}

/**
 * The threads still waiting on this person, newest first.
 *
 * WHICH THREADS. The conversations list says who spoke last in each (`lastDirection`), so "their
 * turn ended, mine began" is already in the data and no new door was needed for this block.
 * `viaAgent` rows are an agent's own correspondence read from outside, and they are left out: the
 * owner is not the one being waited on there.
 */
export function YourTurnBlock(/** @type {{ ctx?: any, props?: Record<string, any>, title?: string, text?: string, blockKey?: string }} */ { props = {} }) {
  const max = Number.isFinite(props.max) ? props.max : 5;
  const { prefs, writePrefs } = useHomePrefs();
  // The server keeps the waiting threads of the window and hands out the first `max` with the count
  // of all of them (waiting, since, limit, preview): the whole list was 236 kB at a heavy account's
  // size for five rows. The window starts at the minute, so the address stays the same within it.
  const span = turnWindow(prefs?.turnDays);
  const since = span > 0 ? new Date(Math.floor((Date.now() - span * 86400000) / 60000) * 60000).toISOString() : '';
  const path = `/v1/messages/conversations?waiting=true&limit=${max}&preview=${TURN_PREVIEW}${since ? `&since=${encodeURIComponent(since)}` : ''}`;
  const { data } = useShared(`turn|${span}|${max}|${since}`, path, ['messages'],
    (d) => ({
      total: d?.total ?? null,
      anyTime: d?.total_any_time ?? null,
      threads: (d?.conversations ?? [])
        .filter((c) => c.lastDirection === 'inbound' && !c.viaAgent)
        .map((c) => ({
          id: c.conversationId,
          who: c.groupAlias || handleOf(c.peerGhii),
          said: String(c.lastMessage ?? '').trim(),
          at: c.updatedAt,
          // A thread a question of Ask someone who knows opened (services/help/), marked as one.
          question: c.openedKind === 'help-question',
        })),
    }));
  if (!data) return null;
  // Questions first when the operator kept helpFirst on (the default); the order within each group stays.
  const threads = props.helpFirst === false ? data.threads
    : [...data.threads.filter((r) => r.question), ...data.threads.filter((r) => !r.question)];
  // How far back the band looks is the person's choice, kept in home.prefs so it follows them to
  // every device and an AI can read or set it with the memory tools.
  // The count the home's contents rail shows beside this band: every thread waiting in the window.
  const waiting = data.total ?? data.threads.length;
  return html`<div class="rail-mark" data-rail-count=${waiting ? String(waiting) : ''}>
    <${FoldFacts} summary=${waiting ? counted('home.fold.sum.turn', '{n} waiting for your answer', waiting) : tr('home.fold.sum.none', 'nothing waiting')}
      times=${data.threads.map((r) => r.at)} />
    <${YourTurn} threads=${threads} total=${data.total} anyTime=${data.anyTime} max=${max}
      days=${prefs?.turnDays} onDays=${(d) => writePrefs({ turnDays: d })} />
  </div>`;
}

/**
 * Waiting for you: everything that waits for this person in one list (GET /v1/home/waiting, the
 * answer an AI reads with aimeat_home_waiting). One read, read again when an agent, a message, a
 * question, an organism or an open item changes. A finished home only: before the first connection
 * the steps say what comes next. The band stays on a day when nothing waits and says so, so the
 * first content block of the page keeps its place.
 */
export function WaitingBlock(/** @type {{ ctx?: any, props?: Record<string, any>, title?: string, text?: string, blockKey?: string }} */ { ctx, props = {} }) {
  const max = Number.isFinite(props.max) ? props.max : WAITING_MAX;
  const { state } = useHomeState();
  // The key and the address the top bar and the side menu read with (js/waiting-data.js):
  // at the default row count the three share one request.
  // Before the first connection the steps say what comes next, so the band shows only when something
  // already waits (a message from the operator, an invitation): the top bar counts it, and the count
  // has to lead to the place that lists it. The read is the top bar's own, so it costs no request.
  const { data } = useShared(waitingKey(max), state ? waitingPath(max) : '', WAITING_DOMAINS);
  if (!state || !data) return null;
  if (!state.initialized && !(Number(data.total) > 0 || Number(data.by_kind?.unread) > 0)) return null;
  // The count the home's contents rail shows beside this band: everything that waits.
  return html`<div class="rail-mark" data-rail-count=${data.total ? String(data.total) : ''}>
    <${FoldFacts} summary=${Number(data.total) > 0 ? counted('home.fold.sum.waiting', '{n} waiting', Number(data.total)) : tr('home.fold.sum.none', 'nothing waiting')}
      times=${(data.items ?? []).map((it) => it.at)} />
    <${WaitingBand} data=${data} navigate=${ctx?.navigate} showToast=${ctx?.showToast} stacked=${!!ctx?.focusView} />
  </div>`;
}

/**
 * Who knows? (Ask someone who knows): the field, the kept answers and helpers it finds, and where the
 * person's questions stand. One read of GET /v1/help/inbox, re-read when a question changes.
 */
export function AskBlock(/** @type {{ ctx?: any, props?: Record<string, any>, title?: string, text?: string, blockKey?: string }} */ { props = {} }) {
  const { data } = useShared('home-ask', '/v1/help/inbox', ['help']);
  return html`<${AskBand} data=${data} props=${props} />`;
}

/** Your teams (team setup T15): one line per team, from the team status and what waits for the person. */
export function TeamsBlock() {
  const { data: status } = useShared('home-teams', '/v1/teams/status', ['organisms', 'memory']);
  const { data: waiting } = useShared('home-teams-waiting', '/v1/teams/waiting', ['organisms', 'memory']);
  return html`<${TeamsBand} status=${status} waiting=${waiting} />`;
}

export function FleetBlock() {
  const { state } = useHomeState();
  if (!state?.agent) return null;
  return html`<${FleetLine} agent=${state.agent} />`;
}

/**
 * The Overview band: five figures for the account, what has gone quiet, and the way to the Overview
 * page (GET /v1/overview, the totals of the whole account; limit=2 names the busiest of a lane).
 * A finished home only.
 */
export function OverviewBlock(/** @type {{ ctx?: any }} */ { ctx }) {
  const { state } = useHomeState();
  const { data } = useShared('home-overview', state?.initialized ? '/v1/overview?range=7d&limit=2' : '',
    ['agents', 'agent-tasks', 'apps', 'organisms']);
  if (!state?.initialized || !data) return null;
  const quiet = Number(data?.totals?.quiet) || 0;
  return html`
    <${FoldFacts} summary=${quiet ? counted('home.fold.sum.quiet', '{n} gone quiet', quiet) : tr('home.fold.sum.allFine', 'no quiet items')} />
    <${OverviewBand} data=${data} navigate=${ctx?.navigate} />`;
}

/**
 * The agents band: a new agent from one sentence, the proposals that wait, the agents at work and
 * the machines they run on. One read (GET /v1/home/agents), re-read when an agent, a proposal or a
 * schedule changes. A finished home only: a person who has not connected an AI yet has the steps.
 */
export function AgentsBlock(/** @type {{ ctx?: any, props?: Record<string, any>, title?: string, text?: string, blockKey?: string }} */ { ctx, props = {} }) {
  const max = Number.isFinite(props.max) ? props.max : 5;
  const { state } = useHomeState();
  const { data } = useShared('home-agents', state?.initialized ? `/v1/home/agents?limit=${max}` : '',
    ['agents', 'open-items', 'scheduler']);
  if (!state?.initialized || !data) return null;
  // The count the home's contents rail shows beside this band: every agent, the AIs connected over MCP
  // as well as the agents the node runs, the count the Agents page heads its list with.
  const total = (data.worker_total ?? (data.workers ?? []).length) + (data.connected_total ?? (data.connected ?? []).length);
  const proposed = (data.proposals ?? []).length;
  const summary = [
    counted('home.fold.sum.agents', '{n} agents', total),
    proposed ? counted('home.fold.sum.proposals', '{n} proposals wait', proposed) : '',
  ].filter(Boolean).join(' · ');
  return html`<div class="rail-mark" data-rail-count=${total ? String(total) : ''}>
    <${FoldFacts} summary=${summary} />
    ${/* The new home lists every proposal under "Waiting for you" at its top, so not here again. */''}
    <${AgentsBand} data=${ctx?.focusView ? { ...data, proposals: [] } : data} navigate=${ctx?.navigate} showToast=${ctx?.showToast} />
  </div>`;
}

/**
 * Which AIs have ever opened an MCP session here, by the name of the app they run in.
 *
 * ONE function, shared by the two blocks that ask, because useShared caches by KEY and applies the
 * shaping at read time: two blocks on one key with two different shapes would hand whichever
 * mounted second the other's answer.
 */
const mcpPlatformNames = (d) => [...new Set((d?.chat_instances ?? [])
  .filter((i) => String(i.id || '').startsWith('mcp-'))
  .map((i) => String(i.platform || '').replace(/^mcp-/, '')).filter(Boolean)
  .map((p) => p.charAt(0).toUpperCase() + p.slice(1)))];

/**
 * The two endpoints TWO blocks each read, with one path and one pick apiece.
 *
 * They were written out at both call sites, one pair with a pick and one without, and the shared
 * cache stored whichever shape the block that mounted FIRST produced. Naming them is what makes two
 * readers of one endpoint unable to disagree; see shared-read.js for why the cache holds the raw
 * envelope now. Review item 7.3.
 */
const ORGANISMS_PATH = (owner) => (owner ? `/v1/organisms?member=${encodeURIComponent(owner)}&include=counts` : '');
const KNOWLEDGE_PATH = '/v1/knowledge/tab';
const pickOrganisms = (d) => (d?.organisms ?? d?.items ?? []).map((o) => ({
  id: o.id, name: o.name || o.id, workspace_count: o.workspace_count,
  updatedAt: o.updated_at || o.updatedAt,
}));
const pickPackages = (d) => (d?.packages ?? []).filter((p) => String(p.key || '').endsWith('/manifest'))
  .map((p) => ({ key: p.key, name: p.value?.name || p.value?.title || p.key.split('/')[1], updatedAt: p.updated_at }));

export function ChatDoorBlock() {
  const { state, journey } = useHomeState();
  // While a wish waits, its card at the top of the home is the next step, so the path names none.
  const [wish] = useWaitingWish();
  // The onboarding layout already mounts this through home.steps.
  if (!state?.initialized) return null;
  // Closed, the section says how far the setup is; with every stage done it starts closed.
  const stages = journey?.stages ?? [];
  const done = stages.filter((s) => s.done).length;
  return html`
    ${stages.length > 0 && html`<${FoldFacts} done=${done === stages.length}
      summary=${t('home.fold.sum.setup', { done, total: stages.length })} />`}
    <${HomeJourney} nextAbove=${!!wish} />`;
}

/**
 * The short way into an MCP connection, on the home of an account that has none.
 *
 * The gate is the connection record itself, not a step anybody ticked: the moment any AI opens a
 * session here the card is gone, and it cannot linger claiming work that is already done. While the
 * read is still out (`ready` false) it draws nothing, so a connected account never sees this flash
 * up and vanish on every page load.
 */
export function McpConnectBlock() {
  const { data: mcpNames, ready } = useShared('chat-instances', '/v1/chat-instances', ['instances'], mcpPlatformNames);
  if (!ready || (mcpNames ?? []).length) return null;
  return html`<${McpQuickConnect}
    title=${tr('mcpInstall.homeTitle', 'No AI is connected here yet')}
    lead=${tr('mcpInstall.homeLead', 'You can use AIMEAT from the chat you already use. With one link or one file, your AI can read and write your knowledge.')} />`;
}

/**
 * The inventory band. It keeps the apps row as its CHILD rather than splitting into four blocks:
 * every row goes through one label-left frame, and that alignment is what makes the band read as a
 * list. Four independent blocks at one weight is the wall of noise the bands were introduced to fix.
 */
export function ThingsBlock(/** @type {{ ctx?: any, props?: Record<string, any>, title?: string, text?: string, blockKey?: string }} */ { props = {} }) {
  const rows = Array.isArray(props.rows) && props.rows.length
    ? props.rows
    : ['assets', 'organisms', 'knowledge', 'apps'];

  const { state } = useHomeState();
  const owner = state?.owner ?? '';

  const { data: usage } = useShared('usage', '/v1/owner/usage', ['memory', 'files', 'apps']);
  const { data: orgs } = useShared('organisms', ORGANISMS_PATH(owner), ['organisms'], pickOrganisms);
  const { data: packages } = useShared('knowledge', KNOWLEDGE_PATH, ['knowledge', 'memory'], pickPackages);
  const { prefs, toggleStar, setAppsMode } = useHomePrefs();
  const { data: favorites, ready: favoritesReady } = useShared('app-favorites', '/v1/memory/app-catalog.favorites?soft=1', ['memory'],
    (d) => (d?.exists === false ? { refs: [] } : (d?.value ?? { refs: [] })));

  const showApps = rows.includes('apps');

  // The complete list, paginated: one 200-row page once paged a busy node's owner out of their own
  // apps entirely. Not through useShared because listApps walks pages rather than being one GET.
  const [ownApps, setOwnApps] = useState([]);
  // A favourite may be another owner's app, and its chip takes that app's name from the list, so
  // the whole catalogue is read only then; otherwise the owner's own apps (GET /v1/apps?own=true).
  // Undefined while the favourites are still loading; a failed read counts as no favourites.
  const needCatalogue = favoritesReady
    ? (favorites?.refs ?? []).some((ref) => String(ref).split('/')[0] !== owner)
    : undefined;
  useEffect(() => {
    if (!owner || !showApps || needCatalogue === undefined) return undefined;
    let live = true;
    // listApps walks EVERY page: one 200-row page once let a busy node page the owner's own apps out
    // of the row entirely. FavoriteApps picks this person's out of whichever list it gets.
    listApps({ own: !needCatalogue })
      .then((list) => { if (live) setOwnApps(Array.isArray(list) ? list : []); })
      .catch((err) => { swallowed('surface: own apps', err); });
    return () => { live = false; };
  }, [owner, showApps, needCatalogue]);

  return html`
    <${Things}
      usage=${rows.includes('assets') ? usage : null}
      orgs=${rows.includes('organisms') ? (orgs ?? []) : []}
      packages=${rows.includes('knowledge') ? (packages ?? []) : []}
      prefs=${prefs ?? {}} onStar=${toggleStar}>
      ${showApps ? html`<${FavoriteApps}
        apps=${ownApps ?? []} favorites=${favorites ?? { refs: [] }}
        owner=${owner} prefs=${prefs ?? {}} onMode=${setAppsMode} />` : ''}
    <//>`;
}

// ── What they could set up ──

export function PlaybooksBlock(/** @type {{ ctx?: any, props?: Record<string, any>, title?: string, text?: string, blockKey?: string }} */ { props = {} }) {
  const { playbooks } = useHomeState();
  if (!playbooks?.length) return null;
  const tour = typeof props.tourUrl === 'string' && props.tourUrl ? props.tourUrl : '';
  return html`<${Playbooks} playbooks=${playbooks} tour=${tour} />`;
}

export function AchievementsBlock() {
  const { state } = useHomeState();
  const { data: usage } = useShared('usage', '/v1/owner/usage', ['memory', 'files', 'apps']);
  const { data: markers } = useShared('onboarding-markers', '/v1/memory?prefix=onboarding.', ['memory'],
    (d) => new Set((d?.items ?? d?.entries ?? []).map((m) => m.key)));
  const { data: chatStatus } = useShared('chat-status', '/v1/chat/status', ['chat']);
  const owner = state?.owner ?? '';
  // THE SAME PICK AS THE BLOCK ABOVE, named rather than repeated. These two reads had none, and
  // read `.length` off what came back: it worked only because `home.things` sits earlier in the
  // layout the node serves, mounts first, and its pick shaped the shared cache into the arrays this
  // block wanted. Operator-editable ordering decided that, and the raw cache (2026-09-06, review
  // item 7.3) removed the luck -- so this block received the envelope and both achievements could
  // never come up done. Found in a browser, not by a test.
  const { data: orgs } = useShared('organisms', ORGANISMS_PATH(owner), ['organisms'], pickOrganisms);
  const { data: packages } = useShared('knowledge', KNOWLEDGE_PATH, ['knowledge', 'memory'], pickPackages);
  const { prefs, markTried } = useHomePrefs();

  if (!state || prefs?.hideAchievements) return null;
  return html`<${Achievements}
    state=${state} usage=${usage} markers=${markers} chatStatus=${chatStatus}
    orgs=${orgs ?? []} packages=${packages ?? []} prefs=${prefs ?? {}} onTried=${markTried} />`;
}

// ── What has happened ──

/** The latest events; on the new view's home the finished work with what each result says (away-results.js). */
export function FeedBlock(/** @type {{ ctx?: any, props?: Record<string, any>, title?: string, text?: string, blockKey?: string }} */ { ctx, props = {} }) {
  return ctx?.focusView ? html`<${AwayResults} navigate=${ctx.navigate} />` : html`<${LatestEvents} props=${props} />`;
}

function LatestEvents({ props }) {
  const limit = Number.isFinite(props.limit) ? props.limit : 6;
  const { data } = useShared('home-feed', '/v1/home/feed', ['home'], (d) => d?.items ?? []);
  if (!data?.length) return null;
  const items = data.slice(0, limit);
  return html`
    <${FoldFacts} summary=${counted('home.fold.sum.events', '{n} latest events', items.length)}
      times=${data.map((it) => it.at)} />
    <${HomeFeed} items=${items} band=${true} />`;
}

export function OpenItemsBlock(/** @type {{ ctx?: any, props?: Record<string, any>, title?: string, text?: string, blockKey?: string }} */ { props = {} }) {
  const maxAgeDays = Number.isFinite(props.maxAgeDays) ? props.maxAgeDays : 7;
  return html`<${OpenItemsList} maxAgeDays=${maxAgeDays} />`;
}

// ── Chrome that is not chrome any more ──

export function InstallCtaBlock() {
  const { state, journey } = useHomeState();
  // On a node the store sold the card waits until the first step, connecting the AI, is done, so it
  // does not compete with it (Jouni's review of v34).
  const connected = !!state?.initialized || !!journey?.stages?.find((s) => s.id === 'connect')?.done;
  if (customerNode() && !connected) return null;
  return html`<${InstallCta} />`;
}

/**
 * A demo site's one prompt to buy: this is the showroom, and your own AIMEAT is in the store. The
 * node offers the block only when it has a store, and the operator has to add it, so it never turns
 * up on a real installation. The store address is read again here and an empty one draws nothing:
 * a stored layout can outlive the store setting it was made under.
 */
export function OwnAimeatBlock() {
  const store = storeHref();
  // A node the store sold IS the buyer's own AIMEAT: telling them it is a demo is wrong there (v27 P3).
  if (!store || customerNode()) return null;
  return html`
    <${OwnAimeat} href=${store}
      label=${tr('home.ownAimeat.label', 'Demo')}
      title=${tr('home.ownAimeat.title', 'This is a demo. Get your own AIMEAT.')}
      text=${tr('home.ownAimeat.text', 'Many people share this demo to try things out. Your own AIMEAT is the same whole system, at an address with your name on it. We keep it running and up to date for a monthly fee, and everything in it belongs to you.')}
      cta=${tr('home.ownAimeat.cta', 'Go to the store →')}
      soon=${storeOpensSoon()} code=${storeSoonCode()} />`;
}

export function TrustBlock() {
  return html`<${TrustLine} />`;
}

/**
 * The setup path a new person walks. ONE block, and its inside is not arrangeable: the branch logic
 * moves the agent step from second to third, the dimmed steps are numbered by position, and the
 * write-once funnel markers are set inside those components. An operator may drop it or put their
 * own words around it; reordering its insides is not something the schema can express.
 */
export function StepsBlock(/** @type {{ ctx?: any, props?: Record<string, any>, title?: string, text?: string, blockKey?: string }} */ { ctx }) {
  const render = ctx?.renderSteps;
  return typeof render === 'function' ? render() : null;
}
