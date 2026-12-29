/**
 * @file public/views/profile/ai/page.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The AI models page in the poster face: which model answers, on whose key, within what
 *   daily budget. The mast and the strip say who pays and what it has cost; then 01 the connection
 *   (the provider, the key, a real test), 02 the six model roles as rows, 03 the budget and what
 *   spent it (the daily figure in words, the apps that spent most with the cap written on the row,
 *   the 30-day chart), 04 fine-tuning in words, 05 what consumes the key. Pure render over the ctx
 *   bag; the rows are rows.js.
 * @structure renderPage · mast · strip · secConnection · secModels · secBudget · secParams ·
 *   secConsumers
 * @usage import { renderPage } from './ai/page.js';
 * @version-history
 *   v1.48.0 -- 2026-12-29 -- When the money on the node's key is used up, the page says so first, with what to do, and no longer
 *     says "as long as the starter allowance lasts"; an account with a monthly amount reads that amount.
 *   v1.47.0 -- 2026-12-23 -- The budget section shows which apps may use the AI, and changes it
 *     (app-list.js; security review portion 31, decision D3).
 *   v1.46.1 -- 2026-12-22 -- The head and the strip say that the own key waits for the person while it is
 *     held; they said that everything runs on it. The sentences about a stored limit or app list that is
 *     not valid come from limit-problems.js, with a button where no field shows the value.
 *   v1.46.0 -- 2026-12-22 -- The connection says when its saved key is held after a change of address, with
 *     the button that allows it and the one that removes it; its closed row says so too, and says "no
 *     key" for a server of one's own that has none, where it said "key stored" (security review portion 31).
 *     A stored budget, app limit or app list that is not valid is said beside it.
 *   v1.45.0 -- 2026-11-27 -- Usability round 3, the full page: the connection stays open while there is no
 *     key and is a closed row with one; budget (02), what spends (02.1), models (03) and fine-tuning (04,
 *     its four parts inside) are closed rows whose words say their state (`ctx.folds`); the rail and the
 *     roles aside open a row before they scroll. "No own key" is said once, in the head's paragraph (the
 *     tag, the connection's count and its bold lead went), the tags that repeated the strip went, and the
 *     strip says that the server pays instead of naming its host. The simple view is unchanged.
 *   v1.44.1 -- 2026-11-26 -- The page no longer asks for its figures first: the page kit puts them
 *     first on every page (SettingsPage v1.7.0).
 *   v1.44.0 -- 2026-11-24 -- The page is ordered by what a person needs first: the figures over the
 *     page's start, then 01 Connection, 02 Budget and spending with 02.1 What spends your key, 03 Routing,
 *     and 04 Fine-tuning, whose four parts (providers, roles, model policy, the rules for pictures and
 *     videos) are rows that say their state and open in place. App roles that wait for the person are
 *     said in the page's aside. No section lost a control; the simple view is unchanged.
 *   v1.43.0 -- 2026-11-01 -- In the simple view the sections inside "02 Lisäasetukset" are numbered 02.1 to 02.8, so none of them reads 01 under 02 (Grok's first-timer review 1.11 c); the full page keeps 01 to 08.
 *   v1.42.0 -- 2026-11-01 -- No count of messages anywhere: messagesLeft and its 30-day history fallback are gone, and the head explains the credit in Jouni's words, that it is used according to the model and the amount of use (Jouni, 1.11 04.00: no promises about what the credit lasts).
 *   v1.41.0 -- 2026-11-01 -- The simple view says what the credit still buys as a sentence in the head ("Saldosi riittää vielä noin N tavalliseen viestiin."), not in the strip's monospace line, and its crumb names the page Tekoälysaldo (commercial's check of 2c31d1d22).
 *   v1.40.0 -- 2026-11-01 -- The simple view (Jouni's review of v33): the title and menu say "Tekoälysaldo"; no 30-day figure in the strip and no monospace line on the meter; in Lisäasetukset the first and chosen radio is "Tekoälysaldo (oletus, ei avainta)", with "Ilman omaa avainta…" above the choice and the key field only after a service of one's own is picked (K60); "about N messages" by the store's price of one message when it set one (A3).
 *   v1.39.0 -- 2026-11-01 -- The simple view's daily limit is never more than today's use plus the credit left (todayLimit), and the head explains the credit in the help page's words (Jouni, K58).
 *   v1.38.0 -- 2026-11-01 -- Section 06, the rules for AI pictures and videos (gen-rules-section.js), in the full page and under the simple view's fold; budget and consumers move to 07 and 08.
 *   v1.37.0 -- 2026-10-31 -- Jouni's review of v31 (K58, K60): the credit shows once, on its own card, with "riittää noin N tavalliseen viestiin" when this place's 30-day average cost per call can tell (messagesLeft), and no tag; sums under a cent read "alle 1 snt" (creditWords); the daily limit says it protects the credit; under "Buy more credit" it says the same card pays and no new subscription is made; the decision model, transparency and compliance cards sit inside "Lisäasetukset" (ctx.extras); there the key section is "Oma tekoälytili (valinnainen)" and says that no own key is the usual way.
 *   v1.36.0 -- 2026-10-31 -- The simple view (renderSimple) on a node the store sold, for a person with no key of their own: the head says how much AI credit is left and offers only "Buy more credit"; the strip is the credit, today's use against the daily limit and the month, all in euros; section 01 is today's use (secToday); everything else, the key and the budget's edit included, is under one fold, "Lisäasetukset" (v31 K58, K60).
 *   v1.35.0 -- 2026-10-31 -- On a node the store sold, with no key of the person's own, the head's loud action is "Buy more credit" in the store (the top-up address in the page's language), "Get a key" a small link, and OpenRouter's balance page is not offered (v28 #19).
 *   v1.34.0 -- 2026-10-31 -- On a node the store sold, the allowance left is euros of AI credit (js/ai-credit.js creditEur), the number the Home and the chat show (v28 finding 9).
 *   v1.33.0 -- 2026-10-29 -- The head says the AI allowance is running low below a tenth of what was bought (the chat status's allowance_low), and the allowance it shows is the node key's own limit when that is smaller (UX review A1).
 *   v1.32.0 -- 2026-10-03 -- The page's start (components/PageStart.js): it says this is the AI the person's apps and agents use on this server and links the page where their chat AI is connected; its button opens the key field while there is no key. The title's question mark, concept.provider (guidance part B).
 *   v1.31.0 -- 2026-10-02 -- The question marks that explain the daily budget and an app's daily limit: ai.daily_budget on the budget row, ai.app_daily_cap on the spend table's limit column (components/HelpTip.js); the grey line about the app limits under the table goes, the explanation carries it. The budget's line with the live figures stays.
 *   v1.30.0 -- 2026-10-02 -- The crews' row follows own_key.agents: the key pays when every agent's crew thinks through this server; when only some do, the row names them; otherwise none do.
 *   v1.29.0 -- 2026-10-02 -- 07 says what the own key does not reach, from the server's own_key: a row for the agents' crews (they call their model with the key of the machine that runs them), and the chat's line about moving onto this server only while the operator's shared chat key pays for it. The lead and the agents' row no longer say that everything here spends the key.
 *   v1.28.0 -- 2026-09-28 -- AI roles (wish-tekoalyn-roolit): the six fixed model roles (05) and the fine-tuning (07) leave the page, since a capability's model and fine-tuning are set on its provider and what a model is for is a role; 04 is the roles and the apps' roles (ai/roles-section.js), the model policy is 05, the budget 06, the consumers 07. The strip's fourth figure counts the roles and says how many app roles wait for a binding.
 *   v1.27.0 -- 2026-09-28 -- Three sections after the connection: 02 the providers, 03 the routing, 04 the model policy (ai/providers.js, System 2); the sections after them are 05 to 08.
 *   v1.26.0 -- 2026-09-26 -- Every part is a kit component (SettingsPage with its head, strip and rail as data; FigureStrip; Facts with a value left to the model grey; Meter; List; More; Box; Tabs; TextField, Select, Check; Label; Note; Action; Layout): the page passes data and writes no class. The key field stays hidden with no eye, kept out of password managers, as on main (page group G8).
 *   v1.25.0 -- 2026-09-26 -- The provider's radio dots and the retry check box carry the Check line (css/components/check-line.css), a unification: Jouni's decision "Check line".
 *   v1.24.0 -- 2026-09-26 -- The figure on the budget bar is the Meter's figure (.poster-meter-figure), the Wallet meter's look (a unification: the lead's ruling on a figure written on a meter).
 *   v1.23.0 -- 2026-09-26 -- A way on is the action link's small tone, a soft one its lower-case tone, one at the end of a row its row cut (a unification: Jouni's decision "Action link in Settings").
 *   v1.22.0 -- 2026-09-26 -- The last loading line here carries the Loading mark, only while it says loading (a unification: the look most tabs use).
 *   v1.21.0 -- 2026-09-26 -- Every line that says a part is loading is the loading line: the quiet sentence with the blinking Loading mark, LoadingLine in views/profile/shared.js (a unification: the look most tabs use).
 *   v1.20.0 -- 2026-09-26 -- A grey line that explains is the Hint (.poster-hint); the rule that drew it here goes and its place stays (a unification: the look most tabs use).
 *   v1.19.0 -- 2026-09-26 -- A table's cells are the Listing's own: figures the figure cell (.listing-n), words the words cell (.listing-desc), a row of servers the Listing; the rules that drew them here go (a unification: the look most tabs use).
 *   v1.18.0 -- 2026-09-25 -- The budget bar is the quota meter (.poster-box--meter.poster-box--quota, is-full from 90 %), as Memory's storage and the overview draw theirs, a unification.
 *   v1.17.0 -- 2026-09-25 -- The line under a list with its count is the More line (css/components/more-line.css), a unification: the look most tabs use.
 *   v1.16.0 -- 2026-09-25 -- A field and its button in a dashed row are the library's Field row (css/components/field-row.css), moved unchanged under one name (UI consolidation phase 5, a move).
 *   v1.15.0 -- 2026-09-25 -- The connection, the budget, the fine-tuning and the consumers are the Facts (css/components/facts.css), a unification: the look most tabs use.
 *   v1.14.0 -- 2026-09-25 -- The model roles and the spend table are the Listing (css/components/listing.css), a unification: the look most tabs use.
 *   v1.13.0 -- 2026-09-25 -- Every drop-down is the Select field (.select-field, css/components/select-field.css); a place keeps only its width and margin (a unification: the look most tabs use).
 *   v1.12.0 -- 2026-09-25 -- A framed box around one thing is the Object box (.poster-box; on a grey ground its copy tone), in the tone its look already was (Jouni's decision "Object box", a unification).
 *   v1.11.0 -- 2026-09-25 -- Every tag is the Tag (.poster-chip and its tones, .poster-chips for a row), a unification: Jouni's decision Tag.
 *   v1.10.0 -- 2026-09-25 -- The line a form says after it acted is the Form message; a refusal is its error tone (UI consolidation phase 5, a unification).
 *   v1.9.0 -- 2026-09-25 -- A lead or a paragraph that opens or explains a section is the og-lead; a grey one that explains is the Hint (UI consolidation phase 5, a unification).
 *   v1.8.0 -- 2026-09-25 -- Every hint is the Hint (poster-hint, components/Hint.js), the look most Settings & Controls tabs draw (UI consolidation phase 5, a unification).
 *   v1.7.0 -- 2026-09-25 -- The row labels (field and key labels, column heads, box labels) wear .poster-label (Jouni's decision "Row label", a unification).
 *   v1.6.0 -- 2026-09-25 -- A delete, revoke or reset link keeps its coral as the action link's danger
 *     tone, .poster-action--danger (Jouni's decision "Action link").
 *   v1.5.0 -- 2026-09-25 -- Every quiet way on is the library's action link, .poster-action, with the
 *     tone its meaning names: more for "show all" and more of a list, back, text for a plain grey
 *     word, quiet (Jouni's decisions "Action link", "Panel action", "Dismiss", "Small link", "Step
 *     button").
 *   v1.4.0 -- 2026-09-25 -- The loud action is the library's dark block, .poster-slab: the control cut
 *     where it sits in a row of controls or waits to be enabled, the danger tone for a delete that
 *     cannot be undone (Jouni's decision "Loud action").
 *   2026-09-25 -- The lines that say a list is empty (or has nothing to show yet) are the quiet sentence (.poster-quiet, QuietNote), a unification: Jouni's decision "Empty line".
 *   2026-09-25 -- What chooses what a list or a panel shows is the tab (.poster-tab, with its fold and filter tones), a unification: Jouni's decision "Tabs and filters".
 *   v1.3.0 -- 2026-09-25 -- The og- page kit is library components: PageSection and FoldSection in /components, the kit's rules in css/components (tab-page, crumb-trail, page-head, figure-strip, page-section, fold-row, setting-box, form-fields, space-table) and css/views/organism-controls.css (UI consolidation phase 5, a move).
 *   v1.2.0 -- 2026-09-13 -- V2: compose shared page headlines; keep measured sizes on view roots.
 *   v1.1.0 — 2026-09-09 — A reasoning row in the parameters section: model default, off, or an
 *     effort level, beside the retry row whose promise the server now keeps.
 *   v1.0.0 — 2026-09-03 — Initial.
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import { t, getLocale } from '/js/i18n.js';
import { customerNode } from '/js/site.js';
import { PageSection } from '/components/PageSection.js';
import { FoldSection } from '/components/FoldSection.js';
import { Section } from '/components/Section.js';
import { SettingsPage } from '/components/SettingsPage.js';
import { UsageChart, colorForIndex } from '/components/UsageChart.js';
import { FigureStrip } from '/components/FigureStrip.js';
import { Facts, FactLine } from '/components/Facts.js';
import { Meter } from '/components/Figure.js';
import { List, More } from '/components/List.js';
import { Box } from '/components/Box.js';
import { Tabs } from '/components/Tabs.js';
import { TextField } from '/components/TextField.js';
import { Check } from '/components/Check.js';
import { Label } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { Action, Loud, Actions } from '/components/Action.js';
import { Row as Line, Stack } from '/components/Layout.js';
import { x, money, compact, dateWord, crumb, pageLinks } from './frame.js';
import { creditEur, topupHref } from '/js/ai-credit.js';
import { appUsageName } from '/js/services/ai-app-usage.js';
import { money as fmtMoney } from '/js/format.js';

/** The allowance left on the node's key: euros of AI credit on a node the store sold, else dollars. */
const allowanceMoney = (usd) => {
  const eur = creditEur(usd);
  return eur === null ? money(usd) : fmtMoney(eur, 'EUR');
};

/** The same in a buyer's words: a sum under a cent reads "alle 1 snt", not 0,0006 € (v31 K58). */
const creditWords = (usd) => {
  const eur = creditEur(usd);
  if (eur !== null && eur > 0 && eur < 0.01) return x('simple.underCent');
  return allowanceMoney(usd);
};

import { heldWords } from './held-key.js';
import { AllowedApps } from './app-list.js';
import { LimitProblems } from './limit-problems.js';
import { appRow } from './rows.js';
import { secProviders, secRouting, secPolicy } from './providers.js';
import { secRoles, roleTitle } from './roles-section.js';
import { GenRulesSection } from './gen-rules-section.js';
import { HelpLabel } from '/components/HelpTip.js';
import { PageStart } from '/components/PageStart.js';
import { scrollToSection, openTab } from '/components/Rail.js';

const SHOWN = 8;
/** The line a form says after it acted; a refusal in its error tone. */
const msg = (m) => (m ? html`<${Note} kind="message" error=${!!m.error}>${m.text}<//>` : null);

/**
 * A buyer on a node the store sold, with no key of their own, reads this page for one thing: how
 * much AI credit is left and how fast it goes. So that is all the page shows up front, in euros, and
 * everything a developer sets (the key, the providers, the routing, the roles, the model policy, the
 * budget's edit, what spends the key) is one fold below, "Lisäasetukset" (v31 K58, K60).
 */
const simpleView = (ctx) => customerNode() && !ctx.keyed;

/** The pocket of the node's key that is empty (services/ai/ai-fix-words.ts SpentPocket), or null. */
const spentPocket = (ctx) => (ctx.keyed ? null : ctx.pv.power?.spent || null);
/** Whether the account has a monthly amount on the node's key. */
const hasMonth = (ctx) => Number(ctx.pv.power?.monthlyUsd) > 0 || ctx.pv.power?.spent === 'month-spent';
const SPENT_CHIPS = { 'allowance-spent': 'chipAllowanceSpent', 'month-spent': 'chipMonthSpent' };

/** The first thing on the page when the money is used up: what ended, what to do, and the top-up link when the
 *  node sells credit. The simple view has that link in its head, so it is not drawn twice there. */
function spentNote(ctx) {
  const pocket = spentPocket(ctx);
  if (!pocket || !ctx.pv.power.fix) return null;
  const topup = pocket in SPENT_CHIPS && !simpleView(ctx) ? topupHref(getLocale()) : '';
  return html`<${Note} kind="aside" role="status">${ctx.pv.power.fix}${topup ? html`${' '}<${Action} small href=${topup} newTab>${t('home.credit.topup')}<//>` : null}<//>`;
}

function renderSimple(ctx) {
  const loading = !ctx.settings;
  return html`
    <${SettingsPage} name="ai"
      crumb=${crumb()}
      ...${mast(ctx)}
      strip=${strip(ctx)}
      railTitle=${x('railTitle')}
      sections=${[
        { id: 'ai-today', num: '01', label: x('simple.todayTitle'), count: '' },
        { id: 'ai-advanced', num: '02', label: x('simple.advanced'), count: '' },
      ]}
      pagesLabel=${x('pages')}
      pages=${pageLinks(ctx.navigate)}
      after=${html`<${ctx.ConfirmUI} />`}>
      ${loading ? html`<${Note} kind="loading">${x('loading')}<//>` : html`
        ${spentNote(ctx)}
        ${secToday(ctx)}
        <${FoldSection} id="ai-advanced" num="02" title=${x('simple.advanced')} sub=${x('simple.advancedSub')}
          lead=${x('simple.advancedLead')} open=${ctx.advancedOpen} onToggle=${() => ctx.setAdvancedOpen(!ctx.advancedOpen)}>
          ${secConnection(ctx, '02.1')}
          ${secProviders(ctx, '02.2')}
          ${secRouting(ctx, '02.3')}
          ${secRoles(ctx, '02.4')}
          ${secPolicy(ctx, '02.5')}
          <${GenRulesSection} num="02.6" />
          ${secBudget(ctx, '02.7')}
          ${secConsumers(ctx, '02.8')}
          ${ctx.extras || null}
        <//>`}
    <//>`;
}

/**
 * Today's limit as a buyer can actually spend it: the daily limit, but never more than today's use
 * plus the credit left, so the page does not promise more than the credit pays (Jouni, K58).
 */
function todayLimit(ctx) {
  const budget = Number(ctx.usage?.daily_budget_usd) || 0;
  if (!ctx.chat) return budget;
  const left = Math.max(0, Number(ctx.chat.allowance_remaining_usd) || 0);
  return Math.min(budget, (Number(ctx.usage?.spent_today_usd) || 0) + left);
}

/** Today's use against the daily limit, and this month's, in euros of AI credit (v31 K60). */
function secToday(ctx) {
  const u = ctx.usage;
  const r = ctx.roll;
  if (!u) return html`<${PageSection} id="ai-today" num="01" title=${x('simple.todayTitle')} count=${null} first=${true}><${Note} kind="loading">${x('loading')}<//><//>`;
  const budget = todayLimit(ctx);
  const spent = Number(u.spent_today_usd) || 0;
  const pct = budget > 0 ? Math.min(100, Math.round((spent / budget) * 100)) : 0;
  return html`
    <${PageSection} id="ai-today" num="01" title=${x('simple.todayTitle')} count=${null} first=${true}>
      <${Facts} rows=${[
        { key: 'today', k: x('simple.todayLabel'), v: html`
          <${FactLine} sub=${x('simple.limitNote', { budget: creditWords(budget) })}>${x('simple.todayLine', { spent: creditWords(spent), budget: creditWords(budget) })}<//>
          <${Meter} quota pct=${pct} />` },
        { key: 'month', k: x('monthLabel'), v: r && r.days ? x('simple.monthLine', { cost: creditWords(r.cost) }) : x('monthNone') },
      ]} />
    <//>`;
}

export function renderPage(ctx) {
  if (simpleView(ctx)) return renderSimple(ctx);
  const s = ctx.settings;
  const loading = !s;
  // The state of each part of 04, as its row says it while the part is shut.
  const pvCount = ctx.pv.view ? x('pv.count', { own: ctx.pv.owned.length, all: ctx.pv.providers.length }) : '';
  const rlCount = ctx.rl.view ? x('rl.count', { n: ctx.rl.roles.length, waiting: ctx.rl.waiting }) : '';
  const polCount = ctx.pv.policy ? x('pol.mode.' + (ctx.pv.policy.policy?.mode || 'open')) : '';
  const part = (id, num, title, sub, body) => html`
    <${FoldSection} id=${id} num=${num} title=${title} sub=${sub} open=${!!ctx.folds[id]} onToggle=${() => ctx.toggleFold(id)}>${body}<//>`;
  // A part of 04 opens 04 too: the parts are drawn only inside it.
  const PARAM_PARTS = ['ai-providers', 'ai-roles', 'ai-policy', 'ai-gen-rules'];
  const opens = (id) => () => { if (PARAM_PARTS.includes(id)) ctx.openFold('ai-params'); ctx.openFold(id); };
  // A closed row of the full page (usability round 3): the connection stays open while there is no
  // key (it is the first thing to do); budget, consumers, models and fine-tuning are rows that say
  // their state, opened by the person (ctx.folds, the same store as 04's parts).
  const row = (id) => ({ open: !!ctx.folds[id], onToggle: () => ctx.toggleFold(id) });
  return html`
    <${SettingsPage} name="ai"
      crumb=${crumb()}
      ...${mast(ctx)}
      strip=${strip(ctx)}
      start=${html`<${PageStart} id="ai" done=${loading ? null : !!ctx.keyed} link=${{ onClick: () => openTab('mcp') }}
        action=${ctx.keyed ? null : { onClick: () => scrollToSection('ai-connection') }} />`}
      railTitle=${x('railTitle')}
      sections=${[
        { id: 'ai-connection', num: '01', label: x('secConnection'), count: '', open: ctx.keyed ? opens('ai-connection') : undefined },
        { id: 'ai-budget', num: '02', label: x('secBudget'), count: ctx.usage ? x('perDayShort', { n: money(ctx.usage.daily_budget_usd) }) : '', open: opens('ai-budget') },
        { id: 'ai-consumers', num: '02.1', label: x('secConsumers'), count: '', open: opens('ai-consumers') },
        { id: 'ai-routing', num: '03', label: x('rt.title'), count: '', open: opens('ai-routing') },
        { id: 'ai-params', num: '04', label: x('secParams'), count: '', open: opens('ai-params') },
        { id: 'ai-providers', num: '04.1', label: x('pv.title'), count: ctx.pv.view ? String(ctx.pv.providers.length) : '', open: opens('ai-providers') },
        { id: 'ai-roles', num: '04.2', label: x('rl.title'), count: ctx.rl.view ? String(ctx.rl.roles.length) : '', open: opens('ai-roles') },
        { id: 'ai-policy', num: '04.3', label: x('pol.title'), count: polCount, open: opens('ai-policy') },
        { id: 'ai-gen-rules', num: '04.4', label: x('gr.title'), count: '', open: opens('ai-gen-rules') },
      ]}
      pagesLabel=${x('pages')}
      pages=${pageLinks(ctx.navigate)}
      after=${html`<${ctx.ConfirmUI} />`}>
      ${loading ? html`<${Note} kind="loading">${x('loading')}<//>` : html`
        ${spentNote(ctx)}
        ${ctx.rl.view && ctx.rl.waiting ? html`<${Note} kind="aside">${x('rl.stripWaiting', { n: ctx.rl.waiting })}${' '}
          <${Action} small onClick=${() => { opens('ai-roles')(); setTimeout(() => scrollToSection('ai-roles'), 30); }}>${x('rl.title')} →<//><//>` : null}
        ${secConnection(ctx, '01', ctx.keyed ? row('ai-connection') : null)}
        ${secBudget(ctx, '02', row('ai-budget'))}
        ${secConsumers(ctx, '02.1', row('ai-consumers'))}
        ${secRouting(ctx, '03', row('ai-routing'))}
        <${FoldSection} id="ai-params" num="04" title=${x('secParams')} sub=${[pvCount, rlCount].filter(Boolean).join(' · ')}
          open=${!!ctx.folds['ai-params']} onToggle=${() => ctx.toggleFold('ai-params')}>
          <${Note} kind="lead">${x('paramsLead')}<//>
          ${part('ai-providers', '04.1', x('pv.title'), pvCount, secProviders(ctx, '04.1', true))}
          ${part('ai-roles', '04.2', x('rl.title'), rlCount, secRoles(ctx, '04.2', true))}
          ${ctx.pv.policy ? part('ai-policy', '04.3', x('pol.title'), polCount, secPolicy(ctx, '04.3', true)) : null}
          ${part('ai-gen-rules', '04.4', x('gr.title'), '', html`<${GenRulesSection} num="04.4" plain />`)}
        <//>`}
    <//>
    ${ctx.extras || null}`;
}

/** Whether the owner's own key is saved and not sent, because the address of its provider changed. */
const ownKeyHeld = (s) => !!s?.keyHeld?.own && !s.hasApiKey;

/** The head: the title, its tags and line, the loud action and the doors, as SettingsPage props. */
function mast(ctx) {
  const s = ctx.settings;
  const keyed = ctx.keyed;
  // The simple view's only tag is the low-credit warning: the credit itself is on its one card, and
  // "no key" read as a fault (v31 K58).
  const spent = spentPocket(ctx);
  const creditMark = SPENT_CHIPS[spent] ? { label: x(SPENT_CHIPS[spent]), tone: 'coral' }
    : !spent && ctx.chat?.allowance_low ? { label: x('chipAllowanceLow'), tone: 'coral' } : null;
  const marks = !s ? [] : simpleView(ctx)
    ? [creditMark]
    // A tag says only what the strip and the head's paragraph do not: the strip has the payer, the
    // allowance and the day's budget, and the paragraph says there is no own key (round 3).
    : ownKeyHeld(s)
    ? [{ label: x('provider.' + (s.provider || 'openrouter')) }]
    : keyed
    ? [{ label: s.provider === 'openrouter' ? x('chipOwnKey') : x('chipOwnProvider'), tone: 'sun' }, { label: x('provider.' + (s.provider || 'openrouter')) }]
    : [
      // The warning before the allowance runs out (A1, 2026-10-29): below a tenth of what was bought.
      creditMark, { label: x('provider.openrouter') }];
  // On a customer's node the allowance is what the buyer paid for, not a starter gift (UX review C).
  const bought = customerNode();
  const desc = !s ? '' : ownKeyHeld(s) ? x('descKeyHeld') : keyed ? x('desc', { host: ctx.host }) : spent ? '' : x(hasMonth(ctx) ? 'descNoKeyMonth' : bought ? 'descNoKeyBought' : 'descNoKey', { host: ctx.host, n: allowanceMoney(ctx.chat?.allowance_remaining_usd || 0) });
  // A buyer on the node's key buys more credit in the store, so that is the loud action, there at all
  // times (v28 #19). The key, OpenRouter's pages and the rest are in Lisäasetukset (v31 K58).
  if (simpleView(ctx)) {
    const topup = topupHref(getLocale());
    return {
      title: t('profile.generator.openrouter.titlePlace'), sub: x('simple.titleSub'), help: 'concept.provider', marks,
      desc: !s ? '' : x('simple.desc'),
      actions: topup ? html`<${Loud} href=${topup} newTab>${t('home.credit.topup')}<//><${Note} kind="meta">${x('simple.topupNote')}<//>` : null,
    };
  }
  const loud = keyed
    ? html`<${Loud} control disabled=${ctx.busy === 'test'} onClick=${() => ctx.testConnection()}>${ctx.busy === 'test' ? x('testing') : x('testConnection')}<//>`
    : html`<${Loud} href="https://openrouter.ai/keys" newTab>${x('getKey')}<//>`;
  return {
    title: t('profile.generator.openrouter.title'), sub: x('titleSub'), help: 'concept.provider', marks, desc,
    actions: html`${loud}<${Actions}>
      ${keyed ? html`<${Action} small href="https://openrouter.ai/keys" newTab>${x('getKeyShort')}<//>` : null}
      <${Action} small soft href="https://openrouter.ai/credits" newTab>${x('credits')}<//>
    <//>`,
  };
}

function strip(ctx) {
  const s = ctx.settings;
  const u = ctx.usage;
  const r = ctx.roll;
  if (!s) return html`<${FigureStrip} loading=${simpleView(ctx) ? 2 : 4} />`;
  if (simpleView(ctx)) {
    // The credit once, on its own card; what it still buys is a sentence in the head, in the page's
    // own type, not the strip's small monospace line (review of v33, K58).
    return html`<${FigureStrip} items=${[
      { key: 'credit', n: ctx.chat ? creditWords(ctx.chat.allowance_remaining_usd || 0) : '…', tone: 'coral', label: x('simple.stripCredit') },
      { key: 'today', n: u ? creditWords(u.spent_today_usd) : '…', label: x('stripToday'), sub: u ? x('simple.stripLimit', { n: creditWords(todayLimit(ctx)) }) : '' },
    ]} />`;
  }
  const rl = ctx.rl;
  // Who pays, in words a person reads: "the server" rather than its host name (localhost said nothing).
  const held = ownKeyHeld(s);
  const payer = held ? x('stripKeyHeld') : ctx.keyed ? x('stripOwnKey') : x('stripServerPays');
  return html`<${FigureStrip} items=${[
    { key: 'pays', n: payer, tone: 'coral', label: held ? x('keyLabel') : x('stripPays'),
      sub: held ? x('stripKeyHeldSub') : ctx.keyed ? x('stripPaysSub', { provider: x('provider.' + (s.provider || 'openrouter')), host: ctx.host }) : (ctx.chat && spentPocket(ctx) !== 'service-key-spent' ? x(hasMonth(ctx) ? 'stripMonthLeft' : customerNode() ? 'stripAllowanceBought' : 'stripAllowance', { n: allowanceMoney(ctx.chat.allowance_remaining_usd || 0) }) : '') },
    { key: 'today', n: u ? money(u.spent_today_usd) : '…', label: x('stripToday'), sub: u ? x('stripTodaySub', { n: money(u.daily_budget_usd) }) : '' },
    { key: 'month', n: r ? money(r.cost) : '…', label: x('stripMonth'), sub: r ? x('stripMonthSub', { calls: r.calls, apps: r.apps.length }) : '' },
    { key: 'roles', n: rl.view ? String(rl.roles.length) : '…', label: x('rl.title'), tone: rl.waiting ? 'coral' : undefined,
      sub: rl.view ? (rl.waiting ? x('rl.stripWaiting', { n: rl.waiting }) : rl.roles.map(roleTitle).join(' · ')) : '' },
  ]} />`;
}

/* ── 01 ───────────────────────────────────────────────────────────────────────────────────────── */

function secConnection(ctx, num = '01', fold = null) {
  const s = ctx.settings;
  // In the simple view this section sits in Lisäasetukset and is "Oma tekoälytili (valinnainen)",
  // with no "ei avainta" count: having no key is the ordinary case there (v31 K58).
  const simple = simpleView(ctx);
  const d = ctx.conn;   // the draft: provider, baseUrl, apiKey
  const isOr = d.provider === 'openrouter';
  // The section's closed row: the provider, and whether its key is used, held after a change of address,
  // or not there (a server of one's own that needs none).
  const held = s.keyHeld;
  const keyState = held?.own ? x('pv.keyHeld') : x('secConnectionNone');
  const providerName = x('provider.' + (s.provider || 'openrouter'));
  const count = !ctx.keyed ? x('secConnectionNone')
    : s.hasApiKey ? x('secConnectionSub', { provider: providerName }) : `${providerName} · ${keyState}`;
  // A buyer with no key of their own: the AI credit is the first choice and the one chosen, and the
  // key field shows only after they pick a service of their own (Jouni's review of v33, K60).
  const creditFirst = simple && !ctx.keyed;
  const own = !creditFirst || ctx.ownAi;
  const providers = html`
    ${creditFirst ? html`<${Check} radio inline name="ai-provider" key="credit" checked=${!own} onChange=${() => ctx.setOwnAi(false)}>${x('simple.creditChoice')}<//>` : null}
    ${['openrouter', 'lmstudio', 'custom'].map((p) => html`<${Check} radio inline name="ai-provider" key=${p} checked=${own && d.provider === p} onChange=${() => { if (creditFirst) ctx.setOwnAi(true); ctx.setProvider(p); }}>${x('providerChoice.' + p)}<//>`)}
    ${own && !isOr ? html`<${TextField} box type="url" value=${d.baseUrl} placeholder="https://…/v1" ariaLabel=${x('baseUrl')} onInput=${(v) => ctx.setConn({ baseUrl: v })} />` : null}`;
  const keyDoors = ctx.keyed ? html`
    ${held ? html`<${Action} small disabled=${ctx.busy === 'conn'} onClick=${() => ctx.allowKey()}>${x('pv.allowKey')}<//>` : null}
    <${Action} small soft disabled=${ctx.busy === 'test'} onClick=${() => ctx.testConnection()}>${ctx.busy === 'test' ? x('testing') : x('testConnection')}<//>
    ${s.hasApiKey || held?.own ? html`<${Action} small soft tone="danger" onClick=${() => ctx.removeKey()}>${x('removeKey')}<//>` : null}` : null;
  const key = html`<${Stack} gap="none" id="ai-conn-key" focusLabel=${x('keyLabel')}>
    <${TextField} box unmanaged value=${d.apiKey} placeholder=${s.hasApiKey ? x('keyMasked') : 'sk-or-v1-…'} ariaLabel=${x('keyLabel')}
      onInput=${(v) => ctx.setConn({ apiKey: v })}
      actions=${html`<${Action} small disabled=${ctx.busy === 'conn'} onClick=${() => ctx.saveConnection()}>${x('save')}<//>`} />
    ${msg(ctx.connMsg)}
  <//>`;
  return html`
    ${/* "No own key" is said once on the page, in the head's paragraph: the section's count and the
          bold lead under it said it again. With a key the section is a closed row (fold). */''}
    <${Section} fold=${!!fold} open=${fold?.open} onToggle=${fold?.onToggle} sub=${count}
      id="ai-connection" num=${num} title=${simple ? x('simple.connTitle') : x('secConnection')} count=${simple || !ctx.keyed ? null : count} first=${true}>
      ${creditFirst ? html`<${Note} kind="lead">${x('simple.noKey')}<//>` : null}
      <${Facts} rows=${[
        { k: x('providerLabel'), v: providers, sub: creditFirst ? null : x('providerHint') },
        own ? { k: x('keyLabel'), v: key, ...(held ? { state: 'attention' } : {}),
          sub: heldWords(held) || (s.hasApiKey ? x('keyStoredHint') : x('keyHint')), actions: keyDoors } : null,
      ].filter(Boolean)} />
      ${!ctx.keyed && !simple && !spentPocket(ctx) ? html`<${Note} kind="quiet">${x(hasMonth(ctx) ? 'noKeyBodyMonth' : 'noKeyBody', { host: ctx.host })}<//>` : null}
    <//>`;
}

/* ── 06 ───────────────────────────────────────────────────────────────────────────────────────── */

function secBudget(ctx, num = '07', fold = null) {
  const u = ctx.usage;
  const r = ctx.roll;
  // With `fold` the section is a closed row whose words are the day's budget and today's spend.
  const f = { fold: !!fold, open: fold?.open, onToggle: fold?.onToggle };
  if (!u) return html`<${Section} ...${f} id="ai-budget" num=${num} title=${x('secBudget')} count=${null}><${Note} kind="loading">${x('loading')}<//><//>`;
  const budget = Number(u.daily_budget_usd) || 0;
  const spent = Number(u.spent_today_usd) || 0;
  const pct = budget > 0 ? Math.min(100, Math.round((spent / budget) * 100)) : 0;
  const perDay = r && r.days ? r.cost / Math.max(1, r.days) : 0;
  const rows = r ? r.apps : [];
  const shown = ctx.showAllApps ? rows : rows.slice(0, SHOWN);
  const editing = ctx.capsEditing;
  const history = ctx.history;
  const budgetDoors = ctx.budgetEditing
    ? html`<${TextField} box type="number" size="short" min="0" max="1000" step="0.10" value=${ctx.budgetDraft} ariaLabel=${x('dailyBudget')}
        onInput=${(v) => ctx.setBudgetDraft(v)}
        actions=${html`<${Action} small disabled=${ctx.busy === 'budget'} onClick=${() => ctx.saveBudget()}>${x('save')}<//><${Action} small soft onClick=${() => ctx.setBudgetEditing(false)}>${x('cancel')}<//>`} />`
    : html`<${Actions}><${Action} small soft onClick=${() => ctx.setBudgetEditing(true)}>${x('changeBudget')}<//><//>`;
  const budgetValue = html`
    <${FactLine} sub=${x('dailyBudgetSub', { def: money(ctx.aiSettings?.defaults?.daily_budget_usd ?? 1), month: r ? money(r.cost) : money(0), perDay: money(perDay) })}>${x('dailyBudgetBody', { n: money(budget), today: money(spent) })}<//>
    <${Meter} quota pct=${pct} figure=${`${money(spent)} / ${money(budget)} · ${pct} %`} />
    <${LimitProblems} settings=${ctx.aiSettings} fields=${['daily_budget_usd']} />
    ${budgetDoors}
    ${msg(ctx.budgetMsg)}`;
  const capDoors = editing
    ? html`<${Loud} control disabled=${ctx.busy === 'caps'} onClick=${() => ctx.saveCaps()}>${x('saveCaps')}<//><${Action} small soft onClick=${() => ctx.setCapsEditing(false)}>${x('cancel')}<//>`
    : html`<${Action} small soft onClick=${() => ctx.setCapsEditing(true)}>${x('setCaps')}<//>`;
  return html`
    <${Section} ...${f} sub=${x('secBudgetSub', { n: money(budget), today: money(spent) })}
      id="ai-budget" num=${num} title=${x('secBudget')} count=${x('secBudgetSub', { n: money(budget), today: money(spent) })}>
      <${Facts} rows=${[
        { key: 'budget', k: html`<${HelpLabel} term="ai.daily_budget" label=${x('dailyBudget')}>${x('dailyBudget')}<//>`, v: budgetValue },
        { key: 'apps', k: html`<${HelpLabel} term="ai.app_allowlist" label=${x('appList.label')}>${x('appList.label')}<//>`,
          v: html`<${AllowedApps} settings=${ctx.aiSettings} usedApps=${rows.map((a) => a.app)} onSaved=${ctx.loadUsage} />` },
        { k: x('monthLabel'), v: r && r.days ? x('monthBody', { cost: money(r.cost), calls: r.calls, tokens: compact(r.tokens), apps: r.apps.length, big: r.apps.filter((a) => a.cost >= 0.1).length }) : x('monthNone'), sub: x('monthSub') },
      ]} />
      <${LimitProblems} settings=${ctx.aiSettings} fields=${['app_quotas', 'app_allowlist']} onFixed=${ctx.loadUsage} />
      ${rows.length ? html`
        <${Label} block>${x('whatSpent', { shown: shown.length, total: rows.length })}<//>
        <${List} cols="name-n-n-cap-n" keepCols apart head=${[x('colApp'), { label: x('colMonth'), num: true }, { label: x('colToday'), num: true }, { label: html`<${HelpLabel} term="ai.app_daily_cap" label=${x('colCap')}>${x('colCap')}<//>`, num: true }, { label: x('colCalls'), num: true }]}>
          ${shown.map((row) => appRow(ctx, row, editing))}
        <//>
        <${More} wrap label=${ctx.showAllApps ? x('showFewer') : x('showAllApps', { n: rows.length })} onMore=${rows.length > SHOWN ? () => ctx.setShowAllApps(!ctx.showAllApps) : null}>
          ${capDoors}
          <small>${editing ? x('capsEditingHint') : x('capsHint')}</small>
        <//>
        ${msg(ctx.capsMsg)}` : html`<${Note} kind="quiet">${x('noSpend')}<//>`}
      ${history && Array.isArray(history.days) && history.days.length ? chart(ctx, history, r) : null}
    <//>`;
}

function chart(ctx, history, r) {
  const labels = history.days.map((d) => dateWord(d.date));
  const apps = history.apps || [];
  const metric = ctx.metric;
  const pick = (m) => (metric === 'tokens' ? m.tokens : metric === 'seconds' ? m.audio_seconds : m.cost_usd) || 0;
  const datasets = apps.map((app, i) => ({ label: appUsageName(app), data: history.days.map((d) => pick((d.per_app && d.per_app[app]) || {})), backgroundColor: colorForIndex(i) }));
  const yFormat = metric === 'tokens' ? ((v) => compact(v)) : metric === 'seconds' ? ((v) => `${Math.round(v)} s`) : ((v) => money(v));
  return html`
    <${Box}>
      <${Line} justify="between" wrap gap="large" below="small">
        <${Note} inline>${x('chartTitle', { n: history.days.length, first: dateWord(r.first), last: dateWord(r.last) })}${r.maxDay ? ` · ${x('chartMax', { n: money(r.maxDay.cost), date: dateWord(r.maxDay.date) })}` : ''}<//>
        <${Tabs} tone="filter" value=${metric} onSelect=${(k) => ctx.setMetric(k)} items=${['cost', 'tokens', 'seconds'].map((k) => ({ value: k, label: x('metric.' + k) }))} />
      <//>
      <${UsageChart} stacked labels=${labels} datasets=${datasets} height=${200} legend=${false} yFormat=${yFormat} />
    <//>`;
}

/* ── 07 ───────────────────────────────────────────────────────────────────────────────────────── */

function secConsumers(ctx, num = '08', fold = null) {
  const top = (ctx.roll?.apps || []).filter((a) => !a.app.includes(':')).slice(0, 3).map((a) => appUsageName(a.app));
  const chat = ctx.chat;
  // What the own key never reaches here, as the server says it (own_key.not_covered, services/
  // ai/own-key-coverage.ts). Without the server's answer the crews' row is still shown: no runtime takes
  // the key from the node today, whatever the node's configuration.
  const gaps = (chat?.own_key?.not_covered || []).map((g) => g.part);
  const chatMissed = gaps.includes('chat');
  const crewsMissed = !chat?.own_key || gaps.includes('agent_runtimes');
  // The agents whose runtime said their crew thinks through this server, so the key reaches them.
  const onNode = (chat?.own_key?.agents || []).filter((a) => a.llm === 'node').map((a) => a.agent);
  const crewsRow = {
    k: x('consumer.crews'),
    v: !crewsMissed ? x('consumerCrewsNodeBody') : onNode.length ? x('consumerCrewsMixed', { agents: onNode.join(', ') }) : x('consumerCrewsBody'),
  };
  return html`
    <${Section} fold=${!!fold} open=${fold?.open} onToggle=${fold?.onToggle}
      sub=${top.length ? x('consumersState', { apps: top.join(', ') }) : x('consumersStateNone')}
      id="ai-consumers" num=${num} title=${x('secConsumers')} count=${null}>
      <${Note} kind="lead">${x('consumersIntro')}<//>
      <${Facts} rows=${[
        { k: x('consumer.apps'), v: `${x('consumerAppsBody')}${top.length ? ` ${x('consumerAppsTop', { apps: top.join(', ') })}` : ''}` },
        { k: x('consumer.agents'), v: x('consumerAgentsBody') },
        { k: x('consumer.media'), v: x('consumerMediaBody') },
        { k: x('consumer.chat'), v: chat
          ? (chat.pays === 'node' ? x('consumerChatNode', { host: ctx.host, model: chat.model || '' }) : chat.pays === 'own' ? x('consumerChatOwn') : spentPocket(ctx) ? ctx.pv.power.fix : x(hasMonth(ctx) ? 'consumerChatMonth' : 'consumerChatAllowance', { n: allowanceMoney(chat.allowance_remaining_usd || 0) }))
          : x('consumerChatUnknown'), ...(chatMissed ? { sub: x('consumerChatSub') } : {}) },
        crewsRow,
        { k: x('consumer.agentRule'), v: x('consumerAgentRuleBody') },
      ]} />
    <//>`;
}
