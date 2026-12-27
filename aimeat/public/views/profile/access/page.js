/**
 * @file public/views/profile/access/page.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Access page in the poster face: the mast says what a key is and offers the one
 *   loud action (a passkey while there is none, a new token after that); the strip says how many
 *   apps act in the person's name, how many tokens, whether two-step is on and how many sessions are
 *   open; 01 how you sign in (password, passkeys, two-step, the open sessions grouped, the servers
 *   allowed to verify you, the recovery key); 02 who acts in your name (the apps' keys and the
 *   tokens in one list, in words, with the base package said once, and the token form as a fold);
 *   03 your accounts at other services; 04 the secrets an extension may use without seeing them;
 *   05 sharing groups; 06 your addresses for an AI; 07 how your AI reads this page. Pure render
 *   over the ctx bag; the rows are rows.js. Every part is a component that takes data
 *   (components/SettingsPage, Section, List, Box, Facts, FigureStrip, Roads, the Field family,
 *   Action, Mark, Note); this file writes no class.
 *
 *   SECRETS SIT WITH THE ACCOUNTS, not with the keys. Both sections answer the same question — a
 *   credential of the person's that something else uses without ever holding it — while section 02
 *   answers the opposite one, which is what a key of THIS account may do.
 *
 *   THE KEPT SECTIONS DRAW NO HEADING OF THEIR OWN HERE. The two-step and passkey panels, the
 *   accounts, the MCP servers, the sharing groups and what is shared with you are components of
 *   their own that carry a heading and an intro for when they stand alone. Here the page's section
 *   or the sign-in row above them already says both, so each is given `inRow` and leaves them out
 *   (until 2026-09-26 a page rule, .ac-kept and .ac-panel, hid them after they were drawn).
 * @structure renderPage · foldOf · openAndScroll · mastActions · strip · secretTile · secSignIn · secKeys ·
 *   tokenFold · secAccounts · secMcp · secSecrets · hostAskSwitch · secretFold · secGroups · secAddresses · secRoads
 * @usage import { renderPage } from './access/page.js';
 * @version-history
 *   v1.44.0 -- 2026-12-27 -- Section 02 lists the permissions the person's agents gave, each with the agent's
 *     name and Withdraw, when there are any (security review portion 73, 73-5).
 *   v1.43.0 -- 2026-12-25 -- With connections switched off, the accounts the server still holds are
 *     listed with Disconnect, and the accounts' closed row says how many posts wait for the person's
 *     answer (security review, decisions of portions 53 and 54).
 *   v1.42.0 -- 2026-12-14 -- The row "Your home" (access/home.js): the person's persistent identifier,
 *     their home, the move key and a home move (federation phase 4).
 *   v1.41.0 -- 2026-12-13 -- The row "Your AI on other AIMEAT servers": the servers this one may act on for
 *     the person, each with Remove; shown only when there is one (federation phase 3).
 *   v1.40.0 -- 2026-12-05 -- The token form asks one question first, what the token is for (the node's
 *     presets, choose yourself, everything you can, running the server); "choose yourself" lists every
 *     permission the node allows, by family; one line above the button and one beside the made token
 *     say what it opens (wish-p-syavain-joka-saa-vain-julkaista-paketit).
 *   v1.39.0 -- 2026-12-04 -- The key form's "Only publish packages and apps" choice ticks exactly packages:write and app:write.
 *   v1.38.1 -- 2026-11-28 -- The new key's instruction and the chat road's request copy under
 *     common.copyForAi ("Copy the prompt for your AI"), the one name of a prompt copy.
 *   v1.38.0 -- 2026-11-27 -- Usability round 3: how you sign in stays open; every other section is a
 *     closed row whose words say its state (foldOf, `ctx.folds`), and the doors, the page's start and
 *     the rail open a row before they scroll. Each figure is said once: the head's tags went and the
 *     sign-in section's count with them (the strip says both), except on a store-bought node, whose
 *     strip waits in "Lisätiedot".
 *   v1.37.0 -- 2026-11-26 -- The eight sections are five with their parts: 01 how you sign in, 02 who acts in your name, 03 your accounts in other services (03.1 the attached MCP servers, 03.2 the secrets), 04 share groups, 05 your address for an AI (05.1 how an AI reads this page). The section ids are the old ones.
 *   v1.36.0 -- 2026-11-07 -- Section 02 ends with the line to the Receivers page and how many receivers the account has: a receiver key is a credential an outside program writes into the person's data with (wish-vastaanottimet-receivers-ulkopuolinen-ohjelma-kirjoittaa-yht).
 *   v1.35.0 -- 2026-11-01 -- On a node the store sold with a build queue (site.build_queue_url), the MCP servers section, with its "Connect to aimeat.io", is section 02 before the "Lisätiedot" fold, so the build code card's link reaches it (commercial's crew52 walk).
 *   v1.34.0 -- 2026-11-01 -- On a node the store sold (the review of v33; Jouni, 2026-11-01): the lead "kuka pääsee tiliisi ja miten"; one button at the top, the fingerprint or face sign-in while there is none; no tags and no counters up front; the sign-in rows are the link, the fingerprint or face, two-step and "Olet kirjautuneena N laitteella" with "Kirjaudu ulos muilta laitteilta", without the other servers' row; everything else, counters included, is in one fold, "Lisätiedot".
 *   v1.33.0 -- 2026-11-01 -- On a node the store sold (Jouni's review of the Access page): the sign-in row is the emailed sign-in link, in use; no "set by the store" password, no coral two-step chip, no warning that anyone with the password gets in; the recovery key and the public key rows are left out, and the words come from the `Place` variants (frame.js x), which say permission where the page said key.
 *   v1.32.0 -- 2026-10-29 -- On a customer's node the password reads as the one the store set, which the buyer signing in by email link does not need (UX review 2026-10-29, D).
 *   v1.31.0 -- 2026-10-25 -- Section 05 carries the switch "Ask me before my secret is sent to a new
 *     address for the first time" (secaudit2026oct22, Jouni 2026-10-25).
 *   v1.30.0 -- 2026-10-21 -- The add form takes the address a secret may be sent to (optional).
 *   v1.29.0 -- 2026-10-03 --The page's start (components/PageStart.js: the first prompt asks the person's AI what each key may do, its button opens the keys) and the title's question mark, concept.scope (guidance part B).
 *   v1.28.0 -- 2026-10-02 -- The question mark that explains a key's level: access.scopes on the level Field group (components/HelpTip.js).
 *   v1.27.0 --2026-09-26 -- Every part is a component that takes data, and the file writes no class
 *     (component plan, page group G3): the frame is SettingsPage, the sections Section (the two forms
 *     its fold), the strip FigureStrip, the sign-in rows one List whose rows carry their panel or
 *     block under them (Row below), the keys and the secrets List rows, the filters Tabs in their
 *     filter tone with the count as the tally, the "why" boxes and the recovery key Box (the key a
 *     blurred Code), the forms the Field family, the addresses Facts with the copy beside the value,
 *     the two roads Roads. Put back from main: the tag that counts nothing yet (the sessions tag,
 *     "not on this device") in its dim tone. The kept sections are given `inRow` instead of being
 *     hidden by .ac-kept and .ac-panel.
 *   v1.26.0 -- 2026-09-26 -- The ready-made request and the new token are the Code block (css/components/code-block.css), a unification: Jouni's decision "Code block".
 *   v1.25.0 -- 2026-09-26 -- A framed box is the Object box (.poster-box), the one that stands out (an opened row, the way to take first) its raised tone; a page rule keeps only its place (a unification: Jouni's decision "Box").
 *   v1.24.0 -- 2026-09-26 -- A way on is the action link's small tone, a soft one its lower-case tone, one at the end of a row its row cut (a unification: Jouni's decision "Action link in Settings").
 *   v1.23.0 -- 2026-09-26 -- Every line that says a part is loading is the loading line: the quiet sentence with the blinking Loading mark, LoadingLine in views/profile/shared.js (a unification: the look most tabs use).
 *   v1.22.0 -- 2026-09-25 -- Picking a key's level, rights and expiry is the Tab in its tile tone, a risky choice in its attention tone (a unification: Jouni's decision "Choice").
 *   v1.21.0 -- 2026-09-25 -- The addresses are the Facts (css/components/facts.css), a unification: the look most tabs use. A copy door sits at the end of its value.
 *   v1.20.0 -- 2026-09-25 -- The sign-in rows, the keys and the secrets are the Listing (css/components/listing.css), a unification: the look most tabs use. Each sign-in row is a listing of its own, with its panel or block between the listings.
 *   v1.19.0 -- 2026-09-25 -- A framed box around one thing is the Object box (.poster-box; on a grey ground its copy tone), in the tone its look already was (Jouni's decision "Object box", a unification).
 *   v1.18.0 -- 2026-09-25 -- The paragraph that opens a section is the og-lead, as in most tabs, not the Hint (UI consolidation phase 5, a unification).
 *   v1.17.0 -- 2026-09-25 -- Every word that says a state is the Status (.poster-status fine, attention, danger, off), a unification: Jouni's decision Status.
 *   v1.16.0 -- 2026-09-25 -- Every tag is the Tag (.poster-chip and its tones, .poster-chips for a row), a unification: Jouni's decision Tag.
 *   v1.15.0 -- 2026-09-25 -- The line a form says after it acted is the Form message; a refusal is its error tone (UI consolidation phase 5, a unification).
 *   v1.14.0 -- 2026-09-25 -- Code inside a sentence or a value line is the code-inline cut of the Code block (UI consolidation phase 5, a unification).
 *   v1.13.0 -- 2026-09-25 -- A lead or a paragraph that opens or explains a section is the og-lead; a grey one that explains is the Hint (UI consolidation phase 5, a unification).
 *   v1.12.0 -- 2026-09-25 -- Every hint is the Hint (poster-hint, components/Hint.js), the look most Settings & Controls tabs draw (UI consolidation phase 5, a unification).
 *   v1.11.0 -- 2026-09-25 -- The row labels (field and key labels, column heads, box labels) wear .poster-label (Jouni's decision "Row label", a unification).
 *   v1.10.0 -- 2026-09-25 -- A delete, revoke or reset link keeps its coral as the action link's
 *     danger tone, .poster-action--danger (Jouni's decision "Action link").
 *   v1.9.0 -- 2026-09-25 -- Every quiet way on is the library's action link, .poster-action, with the
 *     tone its meaning names: more for "show all" and more of a list, back, text for a plain grey
 *     word, quiet (Jouni's decisions "Action link", "Panel action", "Dismiss", "Small link", "Step
 *     button").
 *   v1.8.0 -- 2026-09-25 -- The loud action is the library's dark block, .poster-slab: the control cut
 *     where it sits in a row of controls or waits to be enabled, the danger tone for a delete that
 *     cannot be undone (Jouni's decision "Loud action").
 *   2026-09-25 -- The lines that say a list is empty (or has nothing to show yet) are the quiet sentence (.poster-quiet, QuietNote), a unification: Jouni's decision "Empty line".
 *   2026-09-25 -- The filter "unused" is coral again while unused keys exist, as the tab's attention tone.
 *   2026-09-25 -- What chooses what a list or a panel shows is the tab (.poster-tab, with its fold and filter tones), a unification: Jouni's decision "Tabs and filters".
 *   v1.7.0 -- 2026-09-25 -- The og- page kit is library components: PageSection and FoldSection in /components, the kit's rules in css/components (tab-page, crumb-trail, page-head, figure-strip, page-section, fold-row, setting-box, form-fields, space-table) and css/views/organism-controls.css (UI consolidation phase 5, a move).
 *   v1.6.0 -- 2026-09-16 -- MCP servers get section 04 of their own, with a title, a count and an
 *     intro, and the sections after it move one number down (05 secrets to 08 your AI). They had sat
 *     under "Your accounts at other services", where on a server without outside accounts they
 *     appeared directly under "not enabled on this server". An MCP server is tools, not an account.
 *   v1.5.0 -- 2026-09-16 -- Section 03 says the MCP servers list's own title and explanation. The
 *     .ac-kept rule hid them, so the servers showed unlabelled under "not enabled on this server".
 *   2026-09-13 -- Compose shared numeral cuts; normalize extra sizes under brief 10.7.
 *   v1.4.0 -- 2026-09-13 -- Compose the recovery frame from poster.css.
 *   v1.3.0 -- 2026-09-13 -- Compose the existing instruction frame from poster.css.
 *   v1.2.0 -- 2026-09-13 -- V2: compose shared page headlines; keep measured sizes on view roots.
 *   v1.1.0 — 2026-09-06 — Section 04, the secrets: the list with what names each one, the add form
 *     as a fold with a write-only value field, a replace on the row and a delete behind the
 *     confirm. The strip counts them, the rail carries them, and 05 to 07 moved down by one.
 *   v1.0.0 — 2026-09-05 — Initial (design canvas "AIMEAT Pääsy-sivu", direction A).
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { customerNode, siteLink } from '/js/site.js';
import { SettingsPage } from '/components/SettingsPage.js';
import { PageStart } from '/components/PageStart.js';
import { Section } from '/components/Section.js';
import { scrollToSection, openTab } from '/components/Rail.js';
import { Tabs } from '/components/Tabs.js';
import { Space } from '/components/Layout.js';
import { List, Row, Name, Desc, Doors, More } from '/components/List.js';
import { Action, Loud, Actions } from '/components/Action.js';
import { Mark, Label, Code } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { Box } from '/components/Box.js';
import { Facts } from '/components/Facts.js';
import { FigureStrip } from '/components/FigureStrip.js';
import { Figure } from '/components/Figure.js';
import { Roads, Road } from '/components/Roads.js';
import { Field, Fields, FormActions } from '/components/Field.js';
import { TextField } from '/components/TextField.js';
import { Choice } from '/components/Choice.js';
import { Check } from '/components/Check.js';
import { TwoFactorSection } from '../security-tab/two-factor.js';
import { PasskeysSection } from '../security-tab/passkeys.js';
import { ConnectionsSection } from '../access-tab/connections.js';
import { McpServersSection } from '../access-tab/mcp-servers.js';
import { SharingGroupsSection } from '../access-tab/sharing-groups.js';
import { SharesIncomingSection } from '../access-tab/shares-incoming.js';
import { x, n, dateWord, crumb, pageLinks, FILTERS, filterRows, scopeSentence, familyHeading, levelOf, rightsLine } from './frame.js';
import { keyRow, agentConsentsBlock, secretRow, sessionsBlock, federationBlock, actBlock } from './rows.js';
import { homeSub, homeDoors, homeBlock } from './home.js';

/** The line a form says after it acted ({ text, error } or nothing). */
const msg = (m) => (m ? html`<${Note} kind="message" error=${m.error}>${m.text}<//>` : null);

/**
 * A closed row of this page (usability round 3): every section but how you sign in is one row whose
 * words say its state, open while the person opened it (`ctx.folds` by section id, access-tab.js).
 */
const foldOf = (ctx, id) => ({ fold: true, open: !!ctx.folds?.[id], onToggle: () => ctx.toggleFold(id) });
/** Open a closed row, then scroll to it (a door or the page's start that points into one). */
const openAndScroll = (ctx, id) => { ctx.openFold(id); setTimeout(() => scrollToSection(id), 30); };

export function renderPage(ctx) {
  const ov = ctx.ov;
  const rail = [
    ['01', 'ac-signin', x('rail.signIn'), ov ? (ov.sign_in.two_factor.enabled ? x('twoStep.onShort') : x('twoStep.offShort')) : ''],
    ['02', 'ac-keys', x('rail.keys'), ov ? String(ctx.rows.length) : ''],
    // Five whole-numbered sections. What this account uses outside itself is one of them, with its
    // parts: the accounts in other services, the attached MCP servers and the secrets. The address
    // for an AI has the way an AI reads this page as its part. The ids are the old ones.
    ['03', 'ac-accounts', x('rail.elsewhere'), ov ? String(ov.connections?.connections?.length || 0) : ''],
    ['03.1', 'ac-mcp', x('rail.mcp'), ctx.mcpCount == null ? '' : String(ctx.mcpCount)],
    ['03.2', 'ac-secrets', x('rail.secrets'), ctx.secrets ? String(ctx.secrets.length) : ''],
    ['04', 'ac-groups', x('rail.groups'), ov ? String(ov.groups?.groups?.length || 0) : ''],
    ['05', 'ac-addresses', x('rail.addresses'), ''],
    ['05.1', 'ac-roads', x('rail.ai'), ''],
  ];
  // On a node the store sold the page leads with how the buyer signs in; the counters, the keys and
  // everything for agents and developers wait in one fold, "Lisätiedot" (Jouni's review of v33).
  const place = customerNode();
  // On such a node with a build queue ("Rakennamme kanssasi"), the MCP servers section stands before
  // the fold: its "Connect to aimeat.io" is a step the Home's build code card sends the buyer to
  // (commercial's crew52 walk: inside "Lisätiedot" nobody found it).
  const builders = place && !!siteLink('buildQueue');
  const moreNum = builders ? '03' : '02';
  const sections = place
    ? [
      { id: 'ac-signin', num: '01', label: x('rail.signIn'), count: '' },
      ...(builders ? [{ id: 'ac-mcp', num: '02', label: x('rail.mcp'), count: ctx.mcpCount == null ? '' : String(ctx.mcpCount) }] : []),
      { id: 'ac-more', num: moreNum, label: x('morePlace'), count: '' },
    ]
    : rail.map(([num, id, label, count]) => ({ id, num, label, count, open: id === 'ac-signin' ? undefined : () => ctx.openFold(id) }));
  // Built only once the overview is in: every section reads it.
  const rest = () => html`
    ${secKeys(ctx)}
    ${secAccounts(ctx)}
    ${builders ? null : secMcp(ctx)}
    ${secSecrets(ctx)}
    ${secGroups(ctx)}
    ${secAddresses(ctx)}
    ${secRoads(ctx)}`;
  return html`
    <${SettingsPage} name="ac"
      crumb=${crumb()}
      title=${t('profile.tabs.access')} sub=${x('titleSub')} help="concept.scope"
      marks=${/* Each figure is said once, in the strip: the tags said the same counts again. */[]}
      desc=${x('desc')}
      actions=${mastActions(ctx)}
      start=${customerNode()
        ? html`<${PageStart} id="access" purpose=${t('pageStart.access.purposePlace')} next=${t('pageStart.access.nextPlace')}
            action=${{ onClick: () => { ctx.setMoreOpen(true); openAndScroll(ctx, 'ac-keys'); }, label: t('pageStart.access.actionPlace') }} />`
        : html`<${PageStart} id="access" action=${{ onClick: () => openAndScroll(ctx, 'ac-keys') }} />`}
      strip=${place ? null : strip(ctx)}
      railTitle=${x('railTitle')}
      sections=${sections}
      pagesLabel=${x('pages')}
      pages=${pageLinks(ctx.isOperator)}
      after=${html`<${ctx.ConfirmUI} />`}>
      ${!ov ? html`<${Note} kind=${ctx.failed ? 'quiet' : 'loading'}>${ctx.failed ? x('loadFailed') : x('loading')}<//>` : html`
        ${secSignIn(ctx)}
        ${builders ? secMcp(ctx, '02') : null}
        ${place
          ? html`<${Section} fold id="ac-more" num=${moreNum} title=${x('morePlace')} sub=${x('moreSubPlace')}
              open=${ctx.moreOpen} onToggle=${() => ctx.setMoreOpen(!ctx.moreOpen)}>${ctx.moreOpen ? html`${strip(ctx)}${rest()}` : null}<//>`
          : rest()}`}
    <//>`;
}

/** The one loud action (a passkey while there is none, a new token after that) and the doors under it. */
function mastActions(ctx) {
  const ov = ctx.ov;
  const s = ov?.sign_in;
  const wantPasskey = ov && s.passkeys.available && s.passkeys.count === 0 && ctx.passkeysSupported && !s.managed_by;
  // A buyer gets one button at the top, the fingerprint or face sign-in while there is none; the
  // token and the doors for an AI are in Lisätiedot (Jouni's review of v33).
  if (customerNode()) {
    return wantPasskey
      ? html`<${Loud} control disabled=${ctx.busy === 'passkey'} onClick=${() => ctx.addPasskeyNow()}>${ctx.busy === 'passkey' ? x('working') : x('slabPasskey')}<//>`
      : null;
  }
  return html`
    ${wantPasskey
      ? html`<${Loud} control disabled=${ctx.busy === 'passkey'} onClick=${() => ctx.addPasskeyNow()}>${ctx.busy === 'passkey' ? x('working') : x('slabPasskey')}<//><${Note} kind="hint" slab inline>${x('slabPasskeyHint')}<//>`
      : html`<${Loud} onClick=${() => ctx.toggleForm(true)}>${x('slabToken')}<//><${Note} kind="hint" slab inline>${x('slabTokenHint')}<//>`}
    <${Actions}>
      ${wantPasskey ? html`<${Action} small onClick=${() => ctx.toggleForm(true)}>${x('doorNewToken')}<//>` : null}
      <${Action} small soft onClick=${() => openAndScroll(ctx, 'ac-roads')}>${x('doorToAi')}<//>
    <//>`;
}

function strip(ctx) {
  const ov = ctx.ov;
  if (!ov) return html`<${FigureStrip} loading=${5} />`;
  const s = ov.sign_in;
  const apps = ctx.rows.filter((r) => r.kind === 'app');
  const tokens = ctx.rows.filter((r) => r.kind === 'token');
  const day = apps.filter((r) => r.last && Date.now() - new Date(r.last).getTime() < 86400000).length;
  const unused = apps.filter((r) => r.lastLow).length;
  const tokenSub = tokens.length
    ? [tokens.filter((r) => r.token.grant_operator).length ? x('stripTokensOperator', { n: tokens.filter((r) => r.token.grant_operator).length }) : '', tokens.filter((r) => r.token.grant_owner).length ? x('stripTokensOwner', { n: tokens.filter((r) => r.token.grant_owner).length }) : '', tokens.filter((r) => !r.token.expires_at).length ? x('stripTokensNoExpiry', { n: tokens.filter((r) => !r.token.expires_at).length }) : x('stripTokensAllExpire')].filter(Boolean).join(' · ')
    : x('stripTokensNone');
  return html`<${FigureStrip} wrap items=${[
    { key: 'apps', n: n(ov.appGrants.total), label: x('stripApps'), sub: ov.appGrants.total ? x('stripAppsSub', { day, unused: x('unusedN', { n: unused, days: 30 }), base: ctx.baseHolders }) : x('stripAppsNone') },
    { key: 'tokens', n: n(ov.accessTokens.total), label: x('stripTokens'), sub: tokenSub },
    secretTile(ctx),
    { key: 'twoStep', n: s.two_factor.enabled ? x('twoStep.onWord') : x('twoStep.offWord'), tone: s.two_factor.enabled ? 'fine' : customerNode() ? undefined : 'notice', label: x('stripTwoStep'), sub: x('stripTwoStepSub', { passkeys: s.passkeys.count, password: x('password' + passwordWords(s)) }) },
    { key: 'sessions', n: n(s.sessions.mine.total), label: x('stripSessions'), sub: x('stripSessionsSub', { devices: s.sessions.mine.by_device.length, agents: s.sessions.agents.total }) },
  ]} />`;
}

/**
 * Which password words fit: on a customer's node the store set a password when it made the account,
 * and the buyer, who signs in with an email link, never chose one (UX review 2026-10-29: "salasana
 * käytössä" read as wrong). 'Store', 'Set' or 'None', the suffix of the locale keys.
 */
const passwordWords = (s) => (customerNode() ? 'Store' : !s.has_password ? 'None' : 'Set');

/** The strip's third figure: how many secrets are kept, and how many of them anything names. */
function secretTile(ctx) {
  const list = ctx.secrets || [];
  const used = list.filter((s) => (s.usedBy || []).length).length;
  return { key: 'secrets', n: n(list.length), label: x('stripSecrets'), sub: list.length ? x('stripSecretsSub', { used, spare: list.length - used }) : x('stripSecretsNone') };
}

/* ── 01 ───────────────────────────────────────────────────────────────────────────────────────── */

function secSignIn(ctx) {
  const ov = ctx.ov;
  const s = ov.sign_in;
  const tf = s.two_factor;
  const sub = [x('password' + passwordWords(s)), tf.enabled ? x('twoStep.onShort') : x('twoStep.offShort'), x('passkeysN', { n: s.passkeys.count })].join(' · ');
  // One list of sign-in rows. A panel or a block that belongs to a row stands under it (Row below),
  // so the row and its panel read as one thing and the rule falls under the panel.
  const row = (key, name, subText, doors, below) => html`
    <${Row} key=${key} below=${below || null}><${Name} meta=${subText}>${name}<//><${Doors}>${doors}<//><//>`;
  // On a store-bought node an option not taken is not an alarm: the buyer's sign-in link is in use.
  const state = (fine, words) => html`<${Mark} kind="status" tone=${fine ? 'fine' : customerNode() ? 'off' : 'attention'}>${words}<//>`;
  return html`
    ${/* The strip says the same figures over the page; on a store-bought node, where the strip waits
          in "Lisätiedot", the section says them. */''}
    <${Section} id="ac-signin" num="01" title=${x('secSignIn')} count=${customerNode() ? sub : null} first=${true}>
      <${Note} kind="lead">${tf.enabled || s.passkeys.count ? x('signInIntroOn') : x('signInIntro')}<//>
      ${s.managed_by ? html`<${Box}><b>${t('profile.security.managedTitle')}</b> ${t('profile.security.managedDesc').replace('{name}', s.managed_by.name)}<//>` : null}
      <${List} cols="name-state">
        ${row('password', x('row.password'), x('row.password' + passwordWords(s)), state(s.has_password || customerNode(), s.has_password || customerNode() ? x('inUse') : x('none')))}
        ${!s.managed_by && s.passkeys.available
          ? row('passkeys', x('row.passkeys'), s.passkeys.count ? x('row.passkeysN', { n: s.passkeys.count }) : x('row.passkeysNone'), state(s.passkeys.count, x('devicesN', { n: s.passkeys.count })),
            html`<${PasskeysSection} inRow showToast=${ctx.showToast} />`)
          : null}
        ${!s.managed_by && tf.available
          ? row('twoStep', x('row.twoStep'), tf.enabled ? x('row.twoStepOn', { n: tf.backup_codes_left }) : tf.pending ? x('row.twoStepPending') : x('row.twoStepOff'), state(tf.enabled, tf.enabled ? x('twoStep.onShort') : x('twoStep.offShort')),
            html`<${TwoFactorSection} inRow twoFactor=${tf} managed=${!!s.managed_by} showToast=${ctx.showToast} onChanged=${() => ctx.load()} />`)
          : null}
        ${customerNode()
          // A buyer reads devices, not sessions, and one way to sign the others out (review of v33).
          ? row('sessions', x('row.sessions'), x('row.sessionsSub', { mine: s.sessions.mine.total, agents: s.sessions.agents.total, devices: s.sessions.mine.by_device.length }),
              s.sessions.mine.by_device.length > 1 ? html`<${Action} small disabled=${ctx.busy === 'sessions'} onClick=${() => ctx.signOutOthers()}>${x('doorSignOutOthers')}<//>` : null)
          : row('sessions', x('row.sessions'), x('row.sessionsSub', { mine: s.sessions.mine.total, agents: s.sessions.agents.total }),
              html`<${Figure} small n=${n(s.sessions.mine.total)} />${s.sessions.mine.total > 1 ? html`<${Action} small disabled=${ctx.busy === 'sessions'} onClick=${() => ctx.signOutOthers()}>${x('doorSignOutOthers')}<//>` : null}`,
              s.sessions.mine.total ? sessionsBlock(ctx) : null)}
        ${customerNode() ? null : row('federation', x('row.federation'), ctx.fed.all ? x('row.federationAll') : ctx.fed.nodes.length ? x('row.federationList', { n: ctx.fed.nodes.length }) : x('row.federationNone'),
          html`<${Mark}>${ctx.fed.all ? x('fed.allChip') : x('fed.listChip', { n: ctx.fed.nodes.length })}<//><${Action} small disabled=${ctx.busy === 'fed'} onClick=${() => ctx.toggleFedAll()}>${ctx.fed.all ? x('fed.restrict') : x('fed.allowAll')}<//>`,
          federationBlock(ctx))}
        ${customerNode() || !ctx.fed.act.length ? null : row('act', x('row.act'), x('row.actList', { n: ctx.fed.act.length }),
          html`<${Mark}>${x('act.chip', { n: ctx.fed.act.length })}<//>`, actBlock(ctx))}
        ${customerNode() || !ctx.home.data ? null : row('home', x('row.home'), homeSub(ctx.home.data), homeDoors(ctx), homeBlock(ctx))}
        ${customerNode() ? null : row('recovery', x('row.recovery'), ctx.ownerKey ? x('row.recoveryHere') : x('row.recoveryNotHere'),
          ctx.ownerKey
            ? html`<${Action} small soft onClick=${() => ctx.setKeyShown(!ctx.keyShown)}>${ctx.keyShown ? x('hide') : x('show')}<//><${Action} small copy=${ctx.ownerKey} onCopied=${() => ctx.showToast(x('keyCopied'))}>${x('copy')}<//>`
            : html`<${Mark} tone="dim">${x('notHere')}<//>`,
          ctx.ownerKey ? html`<${Box}><b>${x('recovery.title')}</b> ${x('recovery.body')}<br /><${Code} blurred=${!ctx.keyShown}>${ctx.ownerKey}<//><//>` : null)}
      <//>
    <//>`;
}

/* ── 02 ───────────────────────────────────────────────────────────────────────────────────────── */

function secKeys(ctx) {
  const ov = ctx.ov;
  const all = ctx.rows;
  const list = filterRows(all, ctx.filter);
  const shown = list.slice(0, ctx.shownKeys);
  const counts = Object.fromEntries(FILTERS.map((f) => [f, filterRows(all, f).length]));
  const unused = counts.unused;
  const more = list.length > shown.length;
  return html`
    <${Section} ...${foldOf(ctx, 'ac-keys')} id="ac-keys" num="02" title=${x('secKeys')} sub=${x('secKeysSub', { apps: ov.appGrants.total, tokens: ov.accessTokens.total })}>
      <${Note} kind="lead">${x('keysIntro')}<//>
      ${all.length ? html`
        <${Tabs} tone="filter" value=${ctx.filter} onSelect=${(f) => ctx.setFilter(f)}
          items=${FILTERS.map((f) => ({ value: f, label: x('filter.' + f, { days: 30 }), count: counts[f], attention: f === 'unused' && counts[f] > 0 && ctx.filter !== f }))} />
        <${List} cols="name-desc-when-doors" head=${[x('col.who'), x('col.may'), x('col.last'), '']}>
          ${shown.map((r) => keyRow(ctx, r))}
        <//>
        ${more || unused ? html`
          <${More} label=${x('moreKeys', { n: list.length - shown.length })} onMore=${more ? () => ctx.showMoreKeys() : null}>
            ${unused ? html`<${Action} small soft tone="danger" disabled=${ctx.busy === 'unused'} onClick=${() => ctx.revokeUnused()}>${x('revokeUnused', { n: unused, days: 30 })}<//>` : null}
          <//>` : null}
        ${ctx.baseHolders ? html`<${Box}><b>${x('whyBaseTitle')}</b> ${x('whyBase', { n: ctx.baseHolders, total: ov.appGrants.total })} ${ov.base_package.map(scopeSentence).join('; ')}.<//>` : null}`
      : html`<${Note} kind="quiet"><b>${x('keysEmptyTitle')}</b> ${x('keysEmptyBody')}<//>`}
      ${ctx.agentConsents.length ? html`
        <${Space} above="large">
          <${Note}>${x('agentConsentsHint')}<//>
          ${agentConsentsBlock(ctx)}
        <//>` : null}
      ${receiversLine(ctx)}
      <${Space} above="large">${tokenFold(ctx)}<//>
    <//>`;
}

/**
 * The line that leads to the Receivers page: a receiver key is a credential an outside program
 * writes into the person's data with, so it belongs with what acts in their name. Left out when the
 * count could not be read.
 */
function receiversLine(ctx) {
  const r = ctx.receivers;
  if (!r) return null;
  const go = () => openTab('receivers');
  return html`
    <${Space} above="large">
      <${List} cols="name-desc-doors" dense>
        <${Row}>
          <${Name} onOpen=${go} meta=${t('receivers.access.meta')}>${t('profile.tabs.receivers')}<//>
          <${Desc}>${r.total ? t('receivers.access.count', { n: n(r.total), active: n(r.active), waiting: n(r.waiting) }) : t('receivers.access.none')}<//>
          <${Doors}><${Action} small row onClick=${go}>${t('receivers.access.open')}<//><//>
        <//>
      <//>
    <//>`;
}

/** One answer of the token form's tile rows; a risky one (acting as the owner, never expiring) in the attention tone. */
const opt = (value, label, attention) => ({ value, label, attention: !!attention });

/**
 * The token form (wish-p-syavain-joka-saa-vain-julkaista-paketit). One question first, what the token
 * is for: the node's presets, "choose yourself", "everything you can" and, for an operator, running the
 * server. A preset names the token and sets its lifetime; "choose yourself" lists every permission the
 * node allows, by family. Above the button, one line says what the token will open.
 */
function tokenFold(ctx) {
  const f = ctx.form;
  const level = levelOf(f.choice);
  const presets = ctx.ov?.token_presets || [];
  const chosen = Object.keys(f.scopes).filter((s) => f.scopes[s]);
  const ready = !!f.label.trim() && !!f.choice && (level !== 'scoped' || chosen.length > 0);
  const isPreset = presets.some((p) => p.id === f.choice);
  const created = ctx.created;
  const choices = [
    ...presets.map((p) => opt(p.id, x('preset.' + p.id + '.name'))),
    opt('custom', x('choice.custom')),
    opt('owner', x('level.ownerOpt'), true),
    ctx.isOperator ? opt('operator', x('level.operatorOpt'), true) : null,
  ].filter(Boolean);
  const line = f.choice ? rightsLine({ level, scopes: chosen, presets }) : null;
  return html`
    <${Section} fold id="ac-token" num="" title=${x('form.title')} sub=${created ? x('form.subCreated') : ''} open=${f.open} onToggle=${() => ctx.toggleForm()}>
      ${created ? createdBlock(ctx, created, presets) : null}
      <${Note} kind="lead">${x('form.intro')}<//>
      <${Fields}>
        <${Field} group label=${x('form.for')} help="access.scopes" hint=${x('form.forHint')}>
          <${Tabs} tone="tile" label=${x('form.for')} value=${f.choice} onSelect=${(v) => ctx.choose(v)} items=${choices} />
          ${isPreset ? html`<${Actions}><${Action} small soft onClick=${() => ctx.choose('custom')}>${x('choice.change')}<//><//>` : null}
        <//>
        ${f.choice === 'custom' ? scopeFamilies(ctx, chosen) : null}
        <${TextField} label=${x('form.name')} hint=${x('form.nameHint')} maxLength=${120} value=${f.label} placeholder=${x('form.namePlaceholder')} onInput=${(v) => ctx.setForm({ label: v, autoLabel: false })} />
        <${Choice} tone="tile" label=${x('form.expiry')} hint=${x('form.expiryHint')} value=${f.expiry} onChange=${(v) => ctx.setForm({ expiry: v })}
          options=${[opt('86400', x('expiry.day')), opt('604800', x('expiry.week')), opt('2592000', x('expiry.month')), opt('', x('expiry.never'), true)]} />
        ${line ? html`<${Note} kind="state" tone=${line.risky ? 'danger' : undefined}><b>${x('rights.title')}</b> ${line.text}<//>` : null}
        <${FormActions}>
          <${Loud} control disabled=${!ready || ctx.busy === 'token'} onClick=${() => ctx.createToken()}>${ctx.busy === 'token' ? x('form.making') : x('form.make')}<//>
          <${Action} small soft onClick=${() => ctx.toggleForm(false)}>${x('cancel')}<//>
          ${msg(ctx.formMsg)}
        <//>
      <//>
    <//>`;
}

/**
 * "Choose yourself": every permission the node allows a token, one group per family, in the
 * vocabulary's order (ov.token_scopes). A permission no wildcard carries is in the attention tone: it
 * is given only on its own.
 */
function scopeFamilies(ctx, chosen) {
  const families = ctx.ov?.token_scopes || [];
  return html`${families.map((fam) => html`
    <${Field} group key=${fam.family} label=${familyHeading(fam.family)}>
      <${Tabs} tone="tile" kind="toggle" label=${familyHeading(fam.family)} value=${chosen} onSelect=${(s) => ctx.toggleScope(s)}
        items=${fam.words.map((w) => ({ value: w.word, label: scopeSentence(w.word), attention: w.on_its_own }))} />
    <//>`)}`;
}

/** The made token: the token once, what it opens and until when, and the instruction for the agent. */
function createdBlock(ctx, created, presets) {
  const row = created.token_row || {};
  const line = rightsLine({ level: row.grant_operator ? 'operator' : row.grant_owner ? 'owner' : 'scoped', scopes: row.scopes || [], presets });
  return html`
    <${Space} below="large">
      <${Label} block>${x('created.title')}<//>
      <${Note} kind="lead">${x('created.once')}<//>
      <${Code} block>${created.token}<//>
      <${Actions}><${Action} small copy=${created.token} onCopied=${() => ctx.showToast(x('created.copied'))}>${x('copy')}<//><//>
      <${Note} kind="state" tone=${line.risky ? 'danger' : undefined}><b>${x('rights.titleMade')}</b> ${line.text} ${row.expires_at ? x('rights.until', { date: dateWord(row.expires_at) }) : x('rights.never')}<//>
      <${List} cols="name-state">
        <${Row}><${Name} meta=${x('created.promptSub')}>${x('created.prompt')}<//><${Doors}><${Action} small row copy=${created.prompt} onCopied=${() => ctx.showToast(x('created.promptCopied'))}>${t('common.copyForAi')}<//><//><//>
      <//>
      <${Actions}><${Action} small soft onClick=${() => ctx.clearCreated()}>${x('created.done')}<//><//>
    <//>`;
}

/* ── 03, 04 and 06: the sections that keep their components ──────────────────────────────────── */

function secAccounts(ctx) {
  const c = ctx.ov.connections;
  const count = c?.connections?.length || 0;
  const state = c?.enabled ? x('secAccountsSub', { n: count, providers: c.providers.length }) : x('secAccountsOff');
  // The closed row says that something waits, before how many accounts there are.
  const sub = c?.waiting_posts ? `${x('secAccountsWaiting', { n: c.waiting_posts })} · ${state}` : state;
  return html`
    <${Section} ...${foldOf(ctx, 'ac-accounts')} id="ac-accounts" num="03" title=${x('secAccounts')} sub=${sub}>
      <${Note} kind="lead">${x('accountsIntro')}<//>
      ${c?.enabled ? null : html`<${Note} kind="quiet">${x('accountsOffBody')}<//>`}
      ${c && html`<${ConnectionsSection} inRow isOperator=${ctx.isOperator} showToast=${ctx.showToast} />`}
    <//>`;
}

/* ── 04: the MCP servers ─────────────────────────────────────────────────────────────────────── */

/**
 * The MCP servers this person attached, in a section of their own. They sat under "Your accounts at
 * other services" until 2026-09-16, which on a server without outside accounts put them directly
 * under "not enabled on this server", and the kept-component rule hid their own title. An MCP server
 * is a set of tools, not an account, and it does not follow the accounts switch, so it gets its own
 * number, title and count. The section supplies the title and intro; `inRow` leaves out the panel's own.
 */
function secMcp(ctx, num = '03.1') {
  return html`
    ${/* Standing before "Lisätiedot" on a store-bought node with a build queue (num 02), it stays open:
          the Home's build code card sends the buyer to its "Connect to aimeat.io". */''}
    <${Section} ...${num === '02' ? {} : foldOf(ctx, 'ac-mcp')} id="ac-mcp" num=${num} title=${x('secMcp')}
      sub=${ctx.mcpCount == null ? '' : x('secMcpSub', { n: ctx.mcpCount })} count=${ctx.mcpCount == null ? '' : x('secMcpSub', { n: ctx.mcpCount })}>
      <${Note} kind="lead">${x('mcpIntro')}<//>
      <${McpServersSection} inRow showToast=${ctx.showToast} />
    <//>`;
}

/* ── 05: the vault ────────────────────────────────────────────────────────────────────────────── */

/**
 * The secrets, and the one thing this section can never do: show a value. The list carries the
 * name, when it was set, when it was last replaced and what names it; the value goes in once and
 * is not read back by this page, by an app or by an agent.
 */
function secSecrets(ctx) {
  const list = ctx.secrets || [];
  return html`
    <${Section} ...${foldOf(ctx, 'ac-secrets')} id="ac-secrets" num="03.2" title=${x('secSecrets')} sub=${x('secSecretsSub', { n: list.length })}>
      <${Note} kind="lead">${x('secretsIntro')}<//>
      ${ctx.secretsFailed ? html`<${Note} kind="quiet">${x('secrets.loadFailed')}<//>` : null}
      ${list.length ? html`
        <${List} cols="name-who-when-doors" head=${[x('secrets.colName'), x('secrets.colUsedBy'), x('secrets.colSet'), '']}>
          ${list.map((s) => secretRow(ctx, s))}
        <//>`
      : (!ctx.secretsFailed ? html`<${Note} kind="quiet"><b>${x('secrets.emptyTitle')}</b> ${x('secrets.emptyBody')}<//>` : null)}
      <${Box}><b>${x('secrets.whoTitle')}</b> ${x('secretsWho')}<//>
      ${hostAskSwitch(ctx)}
      <${Space} above="large">${secretFold(ctx)}<//>
    <//>`;
}

/**
 * "Ask me before my secret is sent to a new address for the first time": the one place an owner's
 * agents do not act with the owner's full rights (services/secret-host-ask-setting.ts). The hint says
 * what the node does either way, and whether this is the node's default or the person's own choice.
 */
function hostAskSwitch(ctx) {
  const s = ctx.hostAsk;
  if (!s) return null;
  const hint = `${x(s.on ? 'secrets.hostAskHintOn' : 'secrets.hostAskHintOff')} ${x(s.defaulted ? 'secrets.hostAskDefaulted' : 'secrets.hostAskChosen')}`;
  return html`
    <${Space} above="large">
      <${Check} checked=${s.on} hint=${hint} disabled=${ctx.busy === 'hostAsk'} onChange=${(on) => ctx.setHostAsk(on)}>${x('secrets.hostAskLabel')}<//>
    <//>`;
}

/** The add form: a name and a write-only value, and nothing that reads one back. */
function secretFold(ctx) {
  const f = ctx.secretForm;
  const ready = !!f.name.trim() && !!f.value;
  const busy = ctx.busy === 'secret:' + f.name.trim();
  return html`
    <${Section} fold id="ac-secret-add" num="" title=${x('secrets.addTitle')} open=${f.open} onToggle=${() => ctx.toggleSecretForm()}>
      <${Fields}>
        <${TextField} label=${x('secrets.name')} hint=${x('secrets.nameHint')} maxLength=${64} autoComplete="off" spellCheck=${false}
          value=${f.name} placeholder=${x('secrets.namePlaceholder')} onInput=${(v) => ctx.setSecretForm({ name: v })} />
        <${TextField} label=${x('secrets.value')} hint=${x('secrets.valueHint')} type="password" autoComplete="new-password" spellCheck=${false}
          value=${f.value} placeholder=${x('secrets.valuePlaceholder')} onInput=${(v) => ctx.setSecretForm({ value: v })} />
        <${TextField} label=${x('secrets.host')} hint=${x('secrets.hostHint')} maxLength=${253} autoComplete="off" spellCheck=${false}
          value=${f.host} placeholder=${x('secrets.hostPlaceholder')} onInput=${(v) => ctx.setSecretForm({ host: v })} />
        <${FormActions}>
          <${Loud} control disabled=${!ready || busy} onClick=${() => ctx.writeSecret(f.name.trim(), f.value, false, f.host)}>${busy ? x('secrets.saving') : x('secrets.save')}<//>
          <${Action} small soft onClick=${() => ctx.toggleSecretForm(false)}>${x('cancel')}<//>
          ${msg(ctx.secretMsg)}
        <//>
      <//>
    <//>`;
}

/* ── 06 ───────────────────────────────────────────────────────────────────────────────────────── */

function secGroups(ctx) {
  const groups = ctx.ov.groups?.groups || [];
  return html`
    <${Section} ...${foldOf(ctx, 'ac-groups')} id="ac-groups" num="04" title=${x('secGroups')} sub=${x('secGroupsSub', { n: groups.length })}>
      <${Note} kind="lead">${x('groupsIntro')}<//>
      <${SharingGroupsSection} inRow showToast=${ctx.showToast} initial=${ctx.ov.groups} />
      <${SharesIncomingSection} inRow />
    <//>`;
}

/* ── 07 ───────────────────────────────────────────────────────────────────────────────────────── */

function secAddresses(ctx) {
  const ov = ctx.ov;
  const cur = ov.sign_in.sessions.mine.current;
  const days = cur ? Math.round((new Date(cur.expires_at).getTime() - new Date(cur.issued_at).getTime()) / 86400000) : null;
  const rows = [
    ['ghii', ctx.ghii, x('addr.ghiiSub', { node: ctx.nodeId })],
    ['node', ctx.nodeUrl, x('addr.nodeSub')],
    ['mcp', ctx.nodeUrl + '/v1/mcp', x('addr.mcpSub')],
    // A store buyer never needs the account's public key (Jouni 2026-11-01: no "key" words there).
    customerNode() ? null : ['key', ov.publicKey || '', ov.publicKey ? x('addr.keySub', { n: ov.publicKey.length }) : x('addr.keyNone')],
  ].filter(Boolean);
  return html`
    <${Section} ...${foldOf(ctx, 'ac-addresses')} id="ac-addresses" num="05" title=${x('secAddresses')} sub=${x('secAddressesSub')}>
      <${Note} kind="lead">${x('addressesIntro')}<//>
      <${Facts} rows=${[
        ...rows.map(([k, v, sub]) => ({
          key: k, k: x('addr.' + k), v, mono: true, sub,
          action: v ? html`<${Action} small copy=${v} onCopied=${() => ctx.showToast(x('copied'))}>${x('copy')}<//>` : null,
        })),
        { key: 'session', k: x('addr.session'), v: cur ? x('addr.sessionValue', { date: dateWord(cur.expires_at), days: days ?? '' }) : x('addr.sessionNone'), sub: x('addr.sessionSub') },
      ]} />
    <//>`;
}

/* ── 08 ───────────────────────────────────────────────────────────────────────────────────────── */

function secRoads(ctx) {
  const ask = x('roadAskPrompt');
  return html`
    <${Section} ...${foldOf(ctx, 'ac-roads')} id="ac-roads" num="05.1" title=${x('secRoads')} sub=${x('secRoadsSub')}>
      <${Roads} wide>
        <${Road} lead name=${x('roadAskTitle')} text=${x('roadAskBody')} code=${ask}
          doors=${html`<${Action} small soft copy=${ask}>${t('common.copyForAi')}<//>`} />
        <${Road} name=${x('roadAgentTitle')} text=${x('roadAgentBody')}
          meta=${`aimeat_access_list · aimeat_connection_list · aimeat_group_list · aimeat_consent_list · ${x('roadAgentScope')}`} />
      <//>
    <//>`;
}
