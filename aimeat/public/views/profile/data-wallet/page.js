/**
 * @file public/views/profile/data-wallet/page.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Data Wallet page in the poster face: the mast says what the wallet is, carries
 *   the title's question mark (concept.data_wallet: what the wallet is, how a permission comes to be,
 *   what one's own AI may do) and opens the grant form; the page's start (PageStart: what the page is
 *   for, the prompt that has one's own AI say who reaches the data, and what happens next); the
 *   strip says what you own, how many permissions stand, what was refused this window and what you
 *   revoked; 01 who reaches what (one row per person or agent, turnable by place, the revoked ones);
 *   02 the outside parties (parties.js); 03 what happened (today, yesterday and earlier, each opening
 *   the trail grouped: who tried what, how many times, with the grants and revocations read off the
 *   permissions' own timestamps); 04 the grant
 *   form as a fold; 05 the data export, the parts chosen with their sizes, as ZIP files; 06 classification
 *   (classification.js); 07 what is known about your content (content-classes.js); 08 marked content,
 *   where the person accepts, takes back or releases what may try to steer an AI (content-risk.js). A wallet that
 *   lives on another server shows one box. 01.3 lists the applications on another address the person
 *   allowed (embed-apps.js). Pure render over the ctx bag; the rows are rows.js. How
 *   the page explains itself: .claude/rules/page-guidance.md.
 * @structure renderPage · federated · head · strip · secTargets · secTrail · secGrant · secExport
 * @usage import { renderPage } from './data-wallet/page.js';
 * @version-history
 *   v1.40.0 — 2026-12-26 — In the new view the first part is "The data of your apps" (app-answers.js); the
 *     parts after it are unchanged.
 *   v1.39.1 — 2026-12-26 — The title is the page's name in the view the person uses (focus-menu.js pageName).
 *   v1.40.0 — 2026-12-26 — 01.5 the extensions that keep data about the person or read theirs
 *     (extensions.js), an open part of 01.
 *   v1.39.0 — 2026-12-24 — 07 Delete my account (delete-account.js), a closed row. What stays after an
 *     erasure moved there from the end of 04.
 *   v1.38.0 — 2026-12-24 — 01.4 the person's home computers (home-computers.js), an open part of 01.
 *   v1.37.0 — 2026-12-23 — 04.1 the computers allowed to back up the account (backup-computers.js), an
 *     open part of 04 with its count in the rail.
 *   v1.36.0 — 2026-12-15 — 01.3 the applications you allowed (embed-apps.js): the applications on another
 *     address an app here shows, what each may do, what it stored, and the two ways to end it. An open
 *     part of 01, after the grant form, with its count in the rail.
 *   v1.35.1 — 2026-12-13 — The access list by recipient heads its first column Recipient (form.who); col.who
 *     stays the actor of an event list.
 *   v1.35.0 — 2026-12-05 — 04 ends with what stays if the person erases their account: each shared
 *     place with the workspaces, documents, records and comments of theirs it keeps (data-wallet/stays.js).
 *   v1.34.0 — 2026-12-05 — 05 where your data is (where.js) and 06 the privacy proof for your customer
 *     (proof.js), closed rows as 02 to 04 are (NextGen 2026-12 feature 2).
 *   v1.34.0 — 2026-12-05 — 02 ends with the approvals export (NextGen 2026-12, feature 19): the action
 *     that starts it, its state with the download, the signed checksum and where anyone checks it,
 *     and the exports made before (approvals-export.js). The head has a way to it beside the data export's.
 *   v1.33.0 — 2026-11-27 — Usability round 3: who reaches the data (01 and its parts) stays open; what
 *     happened (02), the classification with its parts (03, 03.1, 03.2) and the export (04) are closed
 *     rows whose words say their state (foldOf, `ctx.folds`); the rail and the export door open a row
 *     before they scroll. The head keeps only the tag the strip does not say (whether a grant ends by
 *     itself), and the line under the grant button that named the form's section went.
 *   v1.32.0 — 2026-11-26 — 04 is the data export as a background job: the parts as check lines with
 *     their size on this account (the account itself always in), the start, and the export's state
 *     with its ZIP files to download and a way to cancel or remove it. The card grid of what one JSON
 *     file held, and its download, left (wish-owner-data-export-as-a-chosen-parts-background-job).
 *   v1.31.0 — 2026-11-26 — The eight sections are four with their parts: 01 who reaches what (01.1 the
 *     outside parties, 01.2 the grant form), 02 what happened, 03 classification (03.1 what is known
 *     about the content, 03.2 marked content), 04 everything as one file. The section ids are the old
 *     ones; the numbers in the description above are the old order's.
 *   v1.30.0 — 2026-11-22 — Section 08, marked content (data-wallet/content-risk.js), the page the content
 *     risk notice links to (wish-riskimerkinn-t-oma-sis-lt-ei-merkitse-ja-ihminen-voi-hyv-ksy).
 *   v1.29.0 — 2026-11-09 — Grouped by who (Jouni's choice "Group by who"): 01 opens on the people
 *     (By who, By place, Shared places, Key areas, Withdrawn), with the agents that reach one place
 *     each folded into one row; 03 lists today, yesterday and earlier, each opening its groups.
 *   v1.28.0 — 2026-11-08 — May do offers Read and write for one person on one workspace (canWriteFor in
 *     frame.js), the shape the server gives write in, and explains itself (question mark
 *     dataWallet.may). An organism's members are never offered with a key area, which had no recipient
 *     and could not be granted.
 *   v1.27.0 — 2026-11-08 — The grant form's To whom, For what and Valid explain themselves (question
 *     marks dataWallet.who, dataWallet.purpose, dataWallet.until), with facts from services/consent-write.ts,
 *     storage/consent-recipient.ts and the form's submitGrant in data-wallet-tab.js.
 *   v1.26.0 — 2026-11-08 — The page explains itself the designed way (.claude/rules/page-guidance.md):
 *     PageStart under the head and the title's question mark, concept.data_wallet. The section "How
 *     your AI uses the data wallet" (dw-roads) and the head's way to it go: its request is the
 *     start's prompt, and what the AI may do is in the concept. It also said the AI reads the trail
 *     of refusals, and no MCP tool reads it. The box "How a permission comes to be" under 01 goes into
 *     the concept as well.
 *   v1.25.0 — 2026-11-01 — Section 02 is the outside parties (data-wallet/parties.js; WP9a, design
 *     canvas "Data ulos", board Tietolompakko), after who reaches what; the rest move one number on.
 *   v1.24.0 — 2026-10-20 — Section 06 is what is known about your content (content classes,
 *     wish-sis-ll-n-purku-luokittelu-ja-owl, data-wallet/content-classes.js), and how your AI uses
 *     the wallet moves to 07.
 *   v1.23.0 — 2026-10-02 — The question marks that explain the grant form: consent.scope, consent.key_area (components/HelpTip.js). The key area's example is portfolio.** (portfolio/contact* matched only a key of that exact name).
 *   v1.22.0 — 2026-09-29 — Section 05 is classification (TARGET-082 V5, data-wallet/classification.js),
 *     and how your AI uses the wallet moves to 06.
 *   v1.21.0 — 2026-09-26 — On the component kit (page group G7): the frame, crumb, head, rail and
 *     strip are SettingsPage and FigureStrip; the sections are Section (a fold for 03); the filters
 *     are Tabs in the filter tone with the one at the end a Filter; the lists are List; the grant
 *     form is Field, Choice, Select and TextField with FormActions; the boxes are Box and SettingBox;
 *     what the export holds is CardGrid; the two roads are Roads; the tags keep main's dim tone
 *     (Mark tone="dim", og-chip--dim on main). The page writes no class.
 *   v1.20.0 -- 2026-09-26 -- The ready-made request is the Code block (css/components/code-block.css), a unification: Jouni's decision "Code block".
 *   v1.19.0 -- 2026-09-26 -- A framed box is the Object box (.poster-box), the one that stands out (an opened row, the way to take first) its raised tone; a page rule keeps only its place (a unification: Jouni's decision "Box").
 *   v1.18.0 -- 2026-09-26 -- A way on is the action link's small tone, a soft one its lower-case tone, one at the end of a row its row cut (a unification: Jouni's decision "Action link in Settings").
 *   v1.17.0 -- 2026-09-26 -- Every line that says a part is loading is the loading line: the quiet sentence with the blinking Loading mark, LoadingLine in views/profile/shared.js (a unification: the look most tabs use).
 *   v1.16.0 -- 2026-09-25 -- The grant form's options (who, what, may, where, until) are a choice: the Tab (.poster-tab, the chosen one .is-on), a unification: Jouni's decision "Choice".
 *   v1.15.0 -- 2026-09-25 -- What the export holds is the Item grid (.item-grid, css/components/item-grid.css), a library part by a move.
 *   v1.14.0 -- 2026-09-25 -- Who reaches what (by target, by person, the revoked) and the trail are the Listing (css/components/listing.css), a unification: the look most tabs use.
 *   v1.13.0 -- 2026-09-25 -- Every drop-down is the Select field (.select-field, css/components/select-field.css); a place keeps only its width and margin (a unification: the look most tabs use).
 *   v1.12.0 -- 2026-09-25 -- A framed box around one thing is the Object box (.poster-box; on a grey ground its copy tone), in the tone its look already was (Jouni's decision "Object box", a unification).
 *   v1.11.0 -- 2026-09-25 -- The paragraph that opens a section is the og-lead, as in most tabs, not the Hint (UI consolidation phase 5, a unification).
 *   v1.10.0 -- 2026-09-25 -- Every tag is the Tag (.poster-chip and its tones, .poster-chips for a row), a unification: Jouni's decision Tag.
 *   v1.9.0 -- 2026-09-25 -- The line a form says after it acted is the Form message; a refusal is its error tone (UI consolidation phase 5, a unification).
 *   v1.8.0 -- 2026-09-25 -- A lead or a paragraph that opens or explains a section is the og-lead; a grey one that explains is the Hint (UI consolidation phase 5, a unification).
 *   v1.7.0 -- 2026-09-25 -- Every hint is the Hint (poster-hint, components/Hint.js), the look most Settings & Controls tabs draw (UI consolidation phase 5, a unification).
 *   v1.6.0 -- 2026-09-25 -- The row labels (field and key labels, column heads, box labels) wear .poster-label (Jouni's decision "Row label", a unification).
 *   v1.5.0 -- 2026-09-25 -- Every quiet way on is the library's action link, .poster-action, with the
 *     tone its meaning names: more for "show all" and more of a list, back, text for a plain grey
 *     word, quiet (Jouni's decisions "Action link", "Panel action", "Dismiss", "Small link", "Step
 *     button").
 *   v1.4.0 -- 2026-09-25 -- The loud action is the library's dark block, .poster-slab: the control cut
 *     where it sits in a row of controls or waits to be enabled, the danger tone for a delete that
 *     cannot be undone (Jouni's decision "Loud action").
 *   2026-09-25 -- The lines that say a list is empty (or has nothing to show yet) are the quiet sentence (.poster-quiet, QuietNote), a unification: Jouni's decision "Empty line".
 *   2026-09-25 -- What chooses what a list or a panel shows is the tab (.poster-tab, with its fold and filter tones), a unification: Jouni's decision "Tabs and filters".
 *   2026-09-13 -- Compose the shared aside role and its documented cuts.
 *   v1.3.0 -- 2026-09-25 -- The og- page kit is library components: PageSection and FoldSection in /components, the kit's rules in css/components (tab-page, crumb-trail, page-head, figure-strip, page-section, fold-row, setting-box, form-fields, space-table) and css/views/organism-controls.css (UI consolidation phase 5, a move).
 *   v1.2.0 -- 2026-09-13 -- V2: compose shared page headlines; keep measured sizes on view roots.
 *   v1.1.0 -- 2026-09-13 -- V2: select shared ink frames for explanations and the export row.
 *   v1.0.0 — 2026-09-04 — Initial (design canvas "AIMEAT Tietolompakko-sivu", direction A).
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { num, date } from '/js/format.js';
import { ContactPicker } from '/components/ContactPicker.js';
import { SettingsPage } from '/components/SettingsPage.js';
import { Section } from '/components/Section.js';
import { PageStart } from '/components/PageStart.js';
import { Tabs } from '/components/Tabs.js';
import { List, Filter, More } from '/components/List.js';
import { FigureStrip } from '/components/FigureStrip.js';
import { Action, Loud, Actions } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { Box, SettingBox } from '/components/Box.js';
import { Row as Line, Touch } from '/components/Layout.js';
import { Field, Fields, FormActions } from '/components/Field.js';
import { Check } from '/components/Check.js';
import { Choice } from '/components/Choice.js';
import { Select } from '/components/Select.js';
import { TextField } from '/components/TextField.js';
import { HelpTip } from '/components/HelpTip.js';
import { x, n, crumb, pageLinks, whoOf, canWriteFor, foldOf } from './frame.js';
import { targetRow, personRow, foldedRow, revokedRow, bucketRow, eventRow, groupId } from './rows.js';
import { secClassification, classificationCount } from './classification.js';
import { secContentClasses, contentCount } from './content-classes.js';
import { secContentRisk, riskCount } from './content-risk.js';
import { secParties, partyCount } from './parties.js';
import { secEmbedApps, embedAppsCount } from './embed-apps.js';
import { secHomeComputers, homeComputersCount } from './home-computers.js';
import { secExtensionData, extensionDataCount } from './extensions.js';
import { secWhere, whereCount } from './where.js';
import { secProof, proofCount } from './proof.js';
import { ApprovalsExportState, EarlierExports, ax } from './approvals-export.js';
import { pageName } from '../focus-menu.js';
import { appAnswersSection, AppAnswers } from './app-answers.js';
import { secDeleteAccount } from './delete-account.js';
import { secBackupComputers, backupComputersCount } from './backup-computers.js';

const msg = (m) => (m ? html`<${Note} kind="message" error=${!!m.error}>${m.text}<//>` : null);

export function renderPage(ctx) {
  if (ctx.federated) return federated(ctx);
  const ov = ctx.ov;
  // The new view opens with the data of the person's apps; it reads its own data, so it stands above
  // the page's own read (app-answers.js).
  const apps = appAnswersSection(ctx.session?.owner);
  const sections = [
    ...(apps ? [apps] : []),
    // Four whole-numbered sections, each with its parts under it: who reaches the data (and the
    // parties and the form that add to it), what happened, what is known about the content, and
    // the export. The ids are the old ones, so a link to one of them still opens it.
    { id: 'dw-targets', num: '01', label: x('secTargets'), count: ov ? String(ctx.active.length) : '' },
    { id: 'dw-parties', num: '01.1', label: t('dataout.party.title'), count: partyCount(ctx.parties) },
    { id: 'dw-grant', num: '01.2', label: x('secGrant'), count: ov ? `${ctx.active.length} / ${ctx.quota}` : '' },
    { id: 'dw-embed', num: '01.3', label: x('embed.title'), count: embedAppsCount(ctx.embedApps) },
    { id: 'dw-homes', num: '01.4', label: x('homes.title'), count: homeComputersCount(ctx.homes) },
    { id: 'dw-extensions', num: '01.5', label: x('extData.title'), count: extensionDataCount(ctx.extData) },
    { id: 'dw-trail', num: '02', label: x('secTrail'), count: ov ? n(ctx.deniedCount) : '' },
    { id: 'dw-class', num: '03', label: x('cls.title'), count: classificationCount(ctx.cls) },
    { id: 'dw-content', num: '03.1', label: x('cc.title'), count: contentCount(ctx.content) },
    { id: 'dw-risk', num: '03.2', label: x('cr.title'), count: riskCount(ctx.risk) },
    { id: 'dw-export', num: '04', label: x('secExport'), count: ctx.exportJob ? x('exportJob.state.' + ctx.exportJob.state) : '' },
    { id: 'dw-computers', num: '04.1', label: x('computers.title'), count: backupComputersCount(ctx.computers) },
    { id: 'dw-where', num: '05', label: x('where.title'), count: whereCount(ctx.where) },
    { id: 'dw-proof', num: '06', label: x('proof.title'), count: proofCount(ctx.proof) },
    { id: 'dw-delete', num: '07', label: x('del.title'), count: '' },
  ].map((s) => (['dw-trail', 'dw-class', 'dw-content', 'dw-risk', 'dw-export', 'dw-where', 'dw-proof', 'dw-delete'].includes(s.id) ? { ...s, open: () => ctx.openFold(s.id) } : s));
  // The start: the page's own list answers the same question, so there is no button and no done.
  const start = html`<${PageStart} id="dataWallet" />`;
  return html`
    <${SettingsPage} name="dw" crumb=${crumb()} ...${head(ctx)} start=${start} strip=${strip(ctx)}
      railTitle=${x('railTitle')} sections=${sections} pagesLabel=${x('pages')} pages=${pageLinks()}
      after=${html`<${ctx.ConfirmUI} />`}>
      ${apps ? html`<${AppAnswers} session=${ctx.session} />` : null}
      ${!ov ? (ctx.failed ? html`<${Note} kind="quiet">${x('loadFailed')}<//>` : html`<${Note} kind="loading">${x('loading')}<//>`) : html`
        ${secTargets(ctx, !apps)}
        ${secParties(ctx, '01.1')}
        ${secGrant(ctx)}
        ${secEmbedApps(ctx, '01.3')}
        ${secHomeComputers(ctx, '01.4')}
        ${secExtensionData(ctx, '01.5')}
        ${secTrail(ctx)}
        ${secClassification(ctx, '03')}
        ${secContentClasses(ctx, '03.1')}
        ${secContentRisk(ctx, '03.2')}
        ${secExport(ctx)}
        ${secBackupComputers(ctx, '04.1')}
        ${secWhere(ctx, '05')}
        ${secProof(ctx, '06')}
        ${secDeleteAccount(ctx, '07')}`}
    <//>`;
}

function federated(ctx) {
  return html`
    <${SettingsPage} name="dw" crumb=${crumb()} title=${pageName('dataWallet', 'profile.tabs.dataWallet')} help="concept.data_wallet" sub=${x('titleSub')} desc=${x('desc')}>
      <${SettingBox} label=${x('federatedLabel')} irreversible>${x('federatedBody', { node: ctx.session?.homeNode || '?' })}<//>
    <//>`;
}

/** The mast as SettingsPage's head props: title, its question mark, the tags, the words, the grant slab and the export. */
function head(ctx) {
  const ov = ctx.ov;
  // The strip says the keys and files, the grants, the refused reads and the revoked ones; the head's
  // tags repeated each of them. What the strip does not say stays: whether any grant ends by itself.
  const marks = !ov ? [] : [
    ctx.expiring ? { label: x('chipExpiring', { n: ctx.expiring }), tone: 'dim' } : { label: x('chipNoExpiry'), tone: 'dim' },
  ];
  // The button's own words say what it does; the line under it that named the form's section went.
  const actions = html`
    <${Loud} onClick=${() => ctx.toggleForm(true)}>${x('grantSlab')}<//>
    <${Actions}>
      <${Action} small onClick=${() => ctx.goToExport()}>${x('exportDoor')}<//>
      <${Action} small onClick=${() => ctx.goToPart('dw-approvals')}>${ax('start.own')}<//>
    <//>`;
  return { title: pageName('dataWallet', 'profile.tabs.dataWallet'), help: 'concept.data_wallet', sub: x('titleSub'), marks, desc: x('desc'), actions };
}

function strip(ctx) {
  const ov = ctx.ov;
  if (!ov) return html`<${FigureStrip} loading=${4} />`;
  const ps = ov.permSummary;
  const kinds = ctx.kinds;
  const kindWords = ['person', 'orgMembers', 'company', 'node', 'domain', 'agent', 'all'].filter((k) => kinds[k]).map((k) => x('kindN.' + k, { n: kinds[k] })).join(' · ');
  return html`<${FigureStrip} wrap items=${[
    { n: n(ps.total_memory_keys), label: x('stripKeys'), sub: x('stripKeysSub', { files: n(ps.total_storage_files) }) },
    { n: ctx.active.length, label: x('stripGrants'), sub: kindWords || x('stripNoGrants') },
    ctx.deniedCount
      ? { n: n(ctx.deniedCount), tone: 'notice', label: x('stripDenied', { days: ctx.days }), sub: x('stripDeniedSub', { groups: ctx.deniedGroups }) }
      : { n: '·', tone: 'dim', label: x('stripDenied', { days: ctx.days }), sub: x('stripQuietSub') },
    { n: ctx.revokedList.length, label: x('stripRevoked'), sub: ctx.revokedList.length ? x('stripRevokedSub', { swapped: ctx.swapped, removed: ctx.revokedList.length - ctx.swapped }) : x('stripRevokedNone') },
  ]} />`;
}

/* ── 01 ───────────────────────────────────────────────────────────────────────────────────────── */

function secTargets(ctx, first) {
  const f = ctx.filter;
  // Who first (Jouni's choice "Group by who", 2026-11-09): the question the page answers first is who
  // reaches my data. The places stay one tab away.
  const filters = [['people', 'byWho', ctx.people.length], ['all', 'byPlace', ctx.targets.length], ['orgs', 'orgs', ctx.targets.filter((r) => r.kind === 'org').length], ['keys', 'keys', ctx.targets.filter((r) => r.kind === 'key').length], ['revoked', 'revoked', ctx.revokedList.length]];
  const list = f === 'orgs' ? ctx.targets.filter((r) => r.kind === 'org') : f === 'keys' ? ctx.targets.filter((r) => r.kind === 'key') : ctx.targets;
  const foldedIds = new Set(ctx.personFocus ? [] : ctx.folded.map((p) => p.id));
  const people = ctx.people.filter((p) => !foldedIds.has(p.id));
  const shown = ctx.personFocus && f === 'people' ? people.filter((p) => p.name === ctx.personFocus).concat(people.filter((p) => p.name !== ctx.personFocus)) : people;
  return html`
    <${Section} id="dw-targets" num="01" title=${x('secTargets')} count=${x('secTargetsSub', { n: ctx.active.length, targets: ctx.targets.length })} first=${first}>
      <${Note} kind="lead">${x('targetsIntro')}<//>
      ${ctx.active.length || ctx.revokedList.length ? html`
        <${Tabs} tone="filter" value=${f} onSelect=${(v) => ctx.setFilter(v)}
          items=${filters.map(([id, word, k]) => ({ value: id, label: x('filter.' + word), count: k }))} />` : null}
      ${f === 'revoked' ? html`
        <${List} cols="name-desc-span-doors" keepCols head=${[x('col.target'), x('col.whoWhat'), x('col.span'), '']} empty=${x('noRevoked')}>
          ${ctx.revokedList.map((c) => revokedRow(ctx, c))}
        <//>`
      : f === 'people' ? html`
        <${List} cols="name-desc-since-doors" keepCols head=${[x('form.who'), x('col.reaches'), x('col.since'), '']}
          empty=${html`<${Note} kind="quiet"><b>${x('noGrantsTitle')}</b> ${x('noGrantsBody')}<//>`}>
          ${shown.map((p) => personRow(ctx, p))}
          ${foldedIds.size ? foldedRow(ctx, ctx.folded) : null}
        <//>`
      : html`
        <${List} cols="name-desc-since-doors" keepCols head=${[x('col.target'), x('col.whoWhat'), x('col.since'), '']}
          empty=${html`<${Note} kind="quiet"><b>${x('noGrantsTitle')}</b> ${x('noGrantsBody')}<//>`}>
          ${list.map((r) => targetRow(ctx, r))}
        <//>`}
    <//>`;
}

/* ── 02 ───────────────────────────────────────────────────────────────────────────────────────── */

function secTrail(ctx) {
  const ov = ctx.ov;
  const items = ctx.trail;
  const shown = items.slice(0, ctx.shownTrail);
  const events = ctx.trailFilter === 'events';
  return html`
    <${Section} ...${foldOf(ctx, 'dw-trail')} id="dw-trail" num="02" title=${x('secTrail')} sub=${ctx.deniedCount ? x('trailState', { n: n(ctx.deniedCount) }) : x('trailStateNone', { days: ctx.days })}>
      <${Note} kind="lead">${x('trailIntro')}<//>
      <${Tabs} tone="filter" value=${ctx.days} disabled=${ctx.reloading} onSelect=${(d) => ctx.setDays(d)}
        items=${[7, 30, 90].map((d) => ({ value: d, label: x('daysN', { n: d }), count: ctx.days === d ? n(ov.audit.total) : undefined }))}>
        <${Filter} end on=${events} count=${ctx.events.length} onClick=${() => ctx.setTrailFilter(events ? 'all' : 'events')}>${x('filter.eventsOnly')}<//>
      <//>
      <${List} cols="name-desc-count-when-doors" keepCols head=${[events ? x('col.who') : x('col.day'), events ? x('col.what') : x('col.whoTried'), { label: x('col.times'), num: true }, x('col.when'), '']}
        empty=${html`<${Note} kind="quiet"><b>${x('trailEmptyTitle')}</b> ${x('trailEmptyBody')}<//>`}>
        ${shown.map((it) => (it.kind === 'bucket' ? bucketRow(ctx, it.bucket, it.events) : eventRow(ctx, it.event)))}
      <//>
      ${items.length > shown.length ? html`<${More} label=${x('moreRows', { n: items.length - shown.length })} onMore=${() => ctx.showMoreTrail()} />` : null}
      ${ctx.manifestShare >= 0.5 && ctx.deniedCount >= 20 ? html`<${Box}><b>${x('meaningTitle')}</b> ${x('meaningManifest', { n: n(ctx.manifestDenied), total: n(ctx.deniedCount) })}<//>` : null}
      ${approvals(ctx)}
    <//>`;
}

/**
 * The approvals export, at the foot of what happened: what it is, the action that starts it, its
 * state with the download, the checksum and where anyone checks it, and the exports made before.
 * The export's notification leads here (?tab=dataWallet&section=dw-approvals).
 */
function approvals(ctx) {
  const apx = ctx.apx;
  const earlierOpen = !!ctx.folds?.['dw-approvals-earlier'];
  return html`
    <${Touch} id="dw-approvals">
      <${Note} kind="lead"><strong>${x('approvals.title')}</strong> ${x('approvals.intro', { max: n(apx.limits?.max_rows || 10000), days: apx.limits?.keep_days || 7 })}<//>
      <${FormActions}>
        <${Loud} control disabled=${apx.live || apx.busy} onClick=${() => apx.start()}>${apx.busy ? ax('starting') : ax('start.own')}<//>
        ${apx.earlier.length ? html`<${Action} small soft onClick=${() => ctx.toggleFold('dw-approvals-earlier')}>${ax('earlier', { n: apx.earlier.length })}<//>` : null}
        ${msg(apx.msg)}
      <//>
      <${ApprovalsExportState} apx=${apx} />
      ${earlierOpen ? html`<${EarlierExports} apx=${apx} placeName=${(id) => ctx.names?.organisms?.[id] || id} />` : null}
    <//>`;
}

/* ── 03 ───────────────────────────────────────────────────────────────────────────────────────── */

/** One of the form's choices: a row of answers that sets one field of the form. */
function opt(ctx, field, label, options) {
  return html`<${Choice} ariaLabel=${label} value=${ctx.form[field]} options=${options} onChange=${(v) => ctx.setForm({ [field]: v })} />`;
}

function secGrant(ctx) {
  const f = ctx.form;
  const org = ctx.orgs.find((o) => o.id === f.orgId);
  const wsList = org?.workspaces || [];
  const canWrite = canWriteFor(f);
  const whoIsPicker = f.whoKind === 'contact';
  // An organism's members are the members of the organism chosen under To what, so they take a
  // workspace or a whole organism and never a key area: the pair is not offered, and choosing them
  // while a key area is chosen moves To what to the whole organism.
  const membersOnly = f.whoKind === 'orgMembers';
  const pickWho = (v) => ctx.setForm(v === 'orgMembers' && f.what === 'key' ? { whoKind: v, what: 'org' } : { whoKind: v });
  const ready = (whoIsPicker ? !!f.who.trim() : true) && (f.what === 'key' ? !!f.key.trim() : !!f.orgId && (f.what !== 'ws' || !!f.wsId)) && !!f.why.trim();
  const whoHint = f.whoKind === 'all' ? x('form.whoAllHint') : f.whoKind === 'orgMembers' ? x('form.whoOrgMembersHint') : f.whoKind === 'nodeUsers' ? x('form.whoNodeUsersHint') : x('form.whoHint');
  const whatHint = f.what === 'key' ? undefined : f.what === 'ws' ? x('form.wsHint') : x('form.orgHint');
  return html`
    <${Section} fold id="dw-grant" num="01.2" title=${x('secGrant')} sub=${`${ctx.active.length} / ${ctx.quota}`} open=${f.open} onToggle=${() => ctx.toggleForm()}>
      <${Note} kind="lead">${x('grantIntro')}<//>
      <${Fields}>
        <${Field} label=${x('form.who')} help="dataWallet.who" hint=${whoHint} group>
          <${Choice} ariaLabel=${x('form.who')} value=${f.whoKind} onChange=${pickWho}
            options=${[['contact', x('form.whoContact')], ['orgMembers', x('form.whoOrgMembers')], ['nodeUsers', x('form.whoNodeUsers')], ['all', x('form.whoAll')]]} />
          ${whoIsPicker ? html`<${ContactPicker} value=${f.who} onChange=${(v) => ctx.setForm({ who: v })} valueMode="full" placeholder=${x('form.whoPlaceholder')} />` : null}
        <//>
        <${Field} label=${x('form.what')} hint=${whatHint} group>
          ${opt(ctx, 'what', x('form.what'), [['ws', x('form.whatWs')], ['org', x('form.whatOrg')], membersOnly ? null : ['key', x('form.whatKey')]].filter(Boolean))}
          ${f.what === 'key' ? html`<${Line}><${TextField} ariaLabel=${x('form.whatKey')} value=${f.key} placeholder="portfolio.**" onInput=${(v) => ctx.setForm({ key: v })} /><${HelpTip} term="consent.key_area" label=${x('form.whatKey')} /><//>` : html`
            <${Select} ariaLabel=${x('form.whatOrg')} value=${f.orgId} placeholder=${ctx.orgs.length ? x('form.pickOrg') : x('form.noOrgs')}
              options=${ctx.orgs.map((o) => [o.id, o.name])} onChange=${(v) => ctx.setForm({ orgId: v, wsId: '' })} />
            ${f.what === 'ws' ? html`<${Select} ariaLabel=${x('form.whatWs')} value=${f.wsId} disabled=${!f.orgId}
              placeholder=${!f.orgId ? x('form.pickOrgFirst') : wsList.length ? x('form.pickWs') : x('form.noWs')}
              options=${wsList.map((w) => [w.id, w.name])} onChange=${(v) => ctx.setForm({ wsId: v })} />` : null}`}
        <//>
        <${Choice} label=${x('form.may')} help="dataWallet.may" hint=${x('form.mayHint')} value=${canWrite ? f.may : 'read'} onChange=${(v) => ctx.setForm({ may: v })}
          options=${[['read', x('form.mayRead')], canWrite ? ['write', x('form.mayWrite')] : null].filter(Boolean)} />
        <${TextField} label=${x('form.why')} help="dataWallet.purpose" value=${f.why} placeholder=${x('form.whyPlaceholder')} onInput=${(v) => ctx.setForm({ why: v })} />
        <${Choice} label=${x('form.scope')} help="consent.scope" value=${f.scope} onChange=${(v) => ctx.setForm({ scope: v })}
          options=${[['private', x('form.scopePrivate')], ['federation', x('form.scopeFederation')]]} />
        <${Field} label=${x('form.until')} help="dataWallet.until" group>
          ${opt(ctx, 'untilKind', x('form.until'), [['never', x('form.untilNever')], ['date', x('form.untilDate')]])}
          ${f.untilKind === 'date' ? html`<${TextField} type="date" ariaLabel=${x('form.untilDate')} value=${f.until} onInput=${(v) => ctx.setForm({ until: v })} />` : null}
        <//>
        <${FormActions}>
          <${Loud} control disabled=${!ready || ctx.busy === 'grant'} onClick=${() => ctx.submitGrant()}>${ctx.busy === 'grant' ? x('granting') : x('grantSlab')}<//>
          <${Action} small soft onClick=${() => ctx.toggleForm(false)}>${x('cancel')}<//>
          ${msg(ctx.formMsg)}
        <//>
      <//>
    <//>`;
}

/* ── 04 ───────────────────────────────────────────────────────────────────────────────────────── */

/** Bytes in the reader's numbers: kB under a megabyte (one decimal, 0 for nothing), MB under a gigabyte, GB from there. */
function size(bytes) {
  const b = Number(bytes) || 0;
  if (b >= 1e9) return x('bytes.gb', { n: fmtDec(b / 1e9) });
  if (b >= 1e6) return x('bytes.mb', { n: fmtDec(b / 1e6) });
  return x('bytes.kb', { n: fmtDec(b / 1e3) });
}
/** One decimal, in the reader's own number format. */
const fmtDec = (v) => num(Math.round(v * 10) / 10);

/** The export now: waiting, being written, ready with its files, or how it ended. */
function exportState(ctx) {
  const job = ctx.exportJob;
  if (!job) return null;
  const busy = ctx.busy === 'export';
  // The day is enough: the files go some time on that day, at the hourly sweep.
  const when = (iso) => (iso ? date(iso) : '');
  if (job.state === 'queued' || job.state === 'running') {
    const line = job.state === 'queued'
      ? x('exportJob.queued', { place: job.place_in_queue || 1 })
      : x('exportJob.running', { part: x('exportPart.' + (job.progress?.part || 'account') + '.name'), size: size(job.progress?.bytes || 0) });
    return html`
      <${Box}>
        <${Line} gap="large" wrap>
          <span>${line}</span>
          <${Action} small soft disabled=${busy} onClick=${() => ctx.cancelExport()}>${x('exportJob.cancel')}<//>
        <//>
      <//>`;
  }
  if (job.state === 'ready') {
    const total = (job.files || []).reduce((s, f) => s + f.bytes, 0);
    return html`
      <${Box}>
        <${Note} kind="lead">${x((job.files || []).length === 1 ? 'exportJob.readyOne' : 'exportJob.readyMany', { files: (job.files || []).length, size: size(total), until: when(job.expires_at) })}<//>
        <${Actions}>
          ${(job.files || []).map((f, i, all) => {
            // The file's own name is long; the browser saves it under that name (Content-Disposition),
            // so the action says which part it is and how large, and fits a phone's width.
            const label = all.length === 1 ? x('exportJob.downloadOne', { size: size(f.bytes) }) : x('exportJob.downloadPart', { n: f.n, of: all.length, size: size(f.bytes) });
            return f.url
              ? html`<${Action} key=${f.n} href=${f.url} download=${f.file} title=${f.file}>${label}<//>`
              : html`<span key=${f.n}>${label}</span>`;
          })}
        <//>
        <${Note} kind="hint">${x('exportJob.readyHint')}<//>
        <${Actions}>
          <${Action} small soft disabled=${busy} onClick=${() => ctx.cancelExport()}>${x('exportJob.remove')}<//>
        <//>
      <//>`;
  }
  const ended = job.state === 'failed' ? x('exportJob.failed', { reason: job.error || '' })
    : job.state === 'expired' ? x('exportJob.expired') : x('exportJob.cancelledNote');
  return html`<${Note} kind=${job.state === 'failed' ? 'message' : 'quiet'} error=${job.state === 'failed'}>${ended}<//>`;
}

function secExport(ctx) {
  const plan = ctx.exportPlan;
  const job = ctx.exportJob;
  const chosen = new Set(ctx.exportParts || []);
  const live = job && (job.state === 'queued' || job.state === 'running');
  const parts = plan?.parts || [];
  const total = parts.filter((p) => chosen.has(p.id)).reduce((s, p) => s + p.bytes, 0);
  const count = (p) => (p.id === 'memories' || p.id === 'ai_provenance' ? x('exportPart.records', { n: n(p.count) }) : p.id === 'app_code' ? x('exportPart.versions', { n: n(p.count) }) : x('exportPart.files', { n: n(p.count) }));
  return html`
    <${Section} ...${foldOf(ctx, 'dw-export')} id="dw-export" num="04" title=${x('secExport')}
      sub=${job ? x('exportJob.state.' + job.state) : plan ? x('exportJob.sub', { size: size(total) }) : ''}>
      <${Note} kind="lead">${x('exportJob.intro', { size: size((plan?.file_mb || 1024) * 1e6), days: plan?.keep_days || 7 })}<//>
      ${exportState(ctx)}
      ${!plan ? html`<${Note} kind="loading">${x('loading')}<//>` : html`
        <${Note} kind="lead"><strong>${x('exportJob.alwaysTitle')}</strong> ${x('exportPart.account.what')}<//>
        <${Field} label=${x('exportJob.what')} group>
          ${parts.map((p) => html`
            <${Check} key=${p.id} checked=${chosen.has(p.id)} disabled=${live} onChange=${(on) => ctx.toggleExportPart(p.id, on)}
              hint=${x('exportPart.' + p.id + '.what')}><strong>${x('exportPart.' + p.id + '.name')}</strong> · ${count(p)} · ${size(p.bytes)}<//>`)}
        <//>
        <${FormActions}>
          <${Loud} control disabled=${live || ctx.busy === 'export'} onClick=${() => ctx.startExport()}>${ctx.busy === 'export' ? x('exportJob.starting') : x('exportJob.start')}<//>
          ${msg(ctx.exportMsg)}
        <//>
        `}
    <//>`;
}

/* 06, the classification, is data-wallet/classification.js; 07, what is known about your content,
   is data-wallet/content-classes.js. */

export { whoOf, groupId };
