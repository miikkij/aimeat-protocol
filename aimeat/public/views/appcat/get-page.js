/**
 * @file public/views/appcat/get-page.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One app or package of Get apps on a page of its own (?view=get&entry=<group id>), an
 *   address a person can share (aimeat-apps catalogue/sovelluskatalogi-suunnitelma.md, B3, after
 *   Jouni's reviews of 4.12.2026). It stands over the cards in the App Catalog's layer for one thing
 *   (components/Overlay.js), with the "On this page" rail its app pages have (components/Rail.js,
 *   detail-rail.js), so the reader sees how the page is divided.
 *
 *   ORDER. The name, the summary and category · price · state; the first picture large (served from
 *   this server, GET /v1/package-catalogue/picture), or the app's own sign large when there is none; then
 *   the actions: Install (free, not installed), Update (a newer version out) or Buy (paid; bought from
 *   its seller for now), Try it, and the way to the person's apps once installed, with the questions
 *   an install asks under them. Then the numbered parts: what it is (the presentation, whole), the
 *   specifications, taking it into use, the other pictures, the
 *   apps it holds or the packages it installs (each with its name and summary, a package with the way
 *   to its own page), who it is for and what it needs, what it keeps (get-data.js), your data and the
 *   law (get-data.js), price and version, and, closed, the data maps in full for builders.
 *   Data only: Overlay, Rail, Section, PageHead, Shots, Actions, Loud, Facts, List, Markdown and the
 *   Packages page's part list draw it; no class here.
 * @structure GetAppPage({ get, e, loading, refusal, entries, entry, host, onOpen })
 * @usage html`<${GetAppPage} get=${get} e=${e} entries=${entries} entry=${id} host=${host} onOpen=${openEntry} />`
 * @version-history
 *   2026-12-23 -- The parts of a bundled package are named in the page's language (js/services/seeded-text.js).
 *   2026-12-20 -- The languages rows read languagesRow: a set's are the ones its packages share, and a line says
 *     when the reader's language is not among them (wish-app-catalogue-cards-show-the-app-s-languages).
 *   2026-12-12 -- The note that the updates ended reads the repository's date first (updatesEnd), so it agrees
 *     with state.updates_ended when an operator moved only the repository's grant.
 *   2026-12-12 -- A seller that refused this AIMEAT or did not answer is named with its reason (placeSilence),
 *     where the entry said the package is not on sale.
 *   2026-12-12 -- Automatic renewal (renewalPart): the choice under Buy and Renew, when it charges, and Stop or Turn
 *     on again for the person who paid it or the operator; Renew by hand is not offered while it is on.
 *   2026-12-11 -- A paid repository entry a selling node sells this AIMEAT (`place_sale`): Buy with the
 *     seller's price, who sells it and on what terms; bought, the install, who bought it and until when the
 *     updates come, and Renew; the price row is the seller's (wish-sovelluskatalogi-b5-maksullinen-paketti-ostetaan-get-apps-n-).
 *   2026-12-11 -- Two parts after "What it is": the specifications the node puts together (get-specs.js)
 *     and "Taking it into use", the catalogue's `guide` in the page's language, left out when the author
 *     wrote none (wish-sovelluksen-k-ytt-notto-ohje-ja-speksit-luettelon-sivulle). languageWord moved
 *     to get-state.js unchanged.
 *   2026-12-06 -- A package that makes a shared place (`places`): the part "The install makes" says the
 *     place, its workspaces and their lists with the example rows, and the install's question says the
 *     same and asks the name of the reader's place (profile/packages/places.js).
 *   2026-12-23 -- InstallDialog says who published the package, whether its server's signature was checked,
 *     and what its code and apps can do, read before Install can be pressed.
 *   2026-12-05 -- InstallDialog: the install asks first what it makes and where, what it brings first,
 *     what the apps get, which agents wait, and that it can be removed (Jouni, 2026-12-05).
 *   2026-12-05 -- New packages are got only here (the Packages page redesign): one of this AIMEAT's own
 *     installs directly, one on sale to accounts here is bought (Buy, test money where the node runs it),
 *     someone else's apps can be given their permissions at install, "what it needs" names the packages
 *     it uses, the source is a fact of its own, and an installed package with no app opens its install
 *     on the Packages page instead of an apps view that does not change.
 *   2026-12-05 -- The dialog moved to choice-dialog.js unchanged, so the Packages page asks with it too.
 *   2026-12-05 -- ChoiceDialog: when the package uses a part another package installs and the reader has
 *     that package installed more than once, the install or update asks which install it works with.
 *   2026-12-04 -- A private package the repository serves this AIMEAT: the head line and the Version facts say
 *     where it comes from and until when it gets updates, in place of a price.
 *   v2.0.0 — 2026-12-04 — Jouni's second review: the actions directly under the pictures, Try it among
 *     them; the "On this page" rail and numbered parts with their headings; a package names each of
 *     its apps or packages with its summary; what it keeps in plain words, the whole map only for
 *     builders; "Your data and the law"; the app's sign large when there is no picture.
 *   v1.0.0 — 2026-12-04 — Initial (the opened row of the Packages page's "Apps to install", as a page).
 */
import { h } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import htm from 'htm';
import { Overlay } from '/components/Overlay.js';
import { Rail } from '/components/Rail.js';
import { railFold } from '/components/SettingsPage.js';
import { Section } from '/components/Section.js';
import { PageHead } from '/components/PageHead.js';
import { Note } from '/components/Note.js';
import { Facts, FactLine } from '/components/Facts.js';
import { Action, Loud, Actions } from '/components/Action.js';
import { TextField } from '/components/TextField.js';
import { ChoiceDialog } from '/views/profile/packages/choice-dialog.js';
import { Modal } from '/components/Modal.js';
import { FoldButton } from '/components/FoldButton.js';
import { Markdown } from '/components/Markdown.js';
import { Shots } from '/components/Shots.js';
import { List, Row, Name, Desc, Doors, Lead } from '/components/List.js';
import { t } from '/js/i18n.js';
import { x as ax } from '/views/appcat/i18n.js';
import { useDetailRail } from '/views/appcat/detail-rail.js';
import { x, categoryWord, partWord, partTab } from '/views/profile/packages/frame.js';
import { partList } from '/views/profile/packages/rows.js';
import { pick, nameOf, summaryOf, categoryOf, pictureOf, priceLong, stateWord, offerShort, heldWord, updatesWord, appsOf, appSummary, signOf,
  versionWhen, hostOf, isInstalled, answerKey, questionTitle, sourceWord, languagesRow, placeBuyable, placeHeld, placePriceLong, placeSilence,
  renewalWord, placeRenewsAuto, placeMayChangeRenewal } from '/views/profile/packages/get-state.js';
import { getSession } from '/js/services/auth.js';
import { isOperator } from '/views/appcat/dialogs/app-io.js';
import { calendar } from '/js/format.js';
import { packagePart } from '/js/services/seeded-text.js';
import { SpecsPart } from '/views/appcat/get-specs.js';
import { Check } from '/components/Check.js';
import { sheetRows, appApprovalBlock } from '/views/profile/packages/sheet.js';
import { capabilityRows, permissionLines, sourceRow } from '/views/profile/packages/capabilities.js';
import { appsWithMaps, KeepsSection, BuildersPart, LawPart } from '/views/appcat/get-data.js';
import { placesBlock, placeNameField } from '/views/profile/packages/places.js';

const html = htm.bind(h);
const AUDIENCES = ['person', 'team', 'node'];
const KINDS = ['ai', 'own-ai', 'mail', 'api-key', 'oauth', 'service'];
const audienceWord = (a) => (AUDIENCES.includes(a) ? x('cat.audience.' + a) : a);
const kindWord = (k) => (KINDS.includes(k) ? x('cat.kind.' + k) : k);
const two = (n) => String(n).padStart(2, '0');
const DOM_ID = (id) => 'get-sec-' + id;
/**
 * The parts a person gets. A package that makes a shared place carries the list of what it makes as a
 * memory part; that list is said as the place, its workspace and its lists ("The install makes").
 */
const ownParts = (e) => (e.parts ?? []).filter((p) => !(e.places?.length && p.type === 'memory'));
/** Whether an entry carries an app, whether or not its maker described it (appsOf needs the description). */
const hasApps = (e) => (e.parts ?? []).some((p) => p.type === 'app');

/**
 * The actions, in their order: the main one (Install, Update, Buy, the person's apps, or the install of
 * a package with no app on the Packages page), then Try it; under them, for someone else's package with
 * apps, the choice to give the apps their permissions now.
 */
function actions(get, e, onView) {
  const s = e.state || {};
  const busy = get.busy === e.group_id;
  const demo = e.catalog?.demo;
  // A package its author sells to accounts here, not yet this account's: Buy, on the card page or with test money.
  const toBuy = !!e.account_sale && !e.account_sale.owned;
  // A repository's package a selling node sells this AIMEAT (`place_sale`): Buy at the seller; held, it installs.
  const ps = e.place_sale;
  const toBuyHere = placeBuyable(e);
  const held = placeHeld(e) || !!e.distribution;
  const main = isInstalled(e) && s.update_available
    ? html`<${Loud} large disabled=${!!get.busy} onClick=${() => get.update(e)}>${busy ? x('cat.updating') : x('cat.update')}<//>`
    : isInstalled(e) ? (hasApps(e)
      ? html`<${Loud} large onClick=${() => { onView?.('library'); }}>${x('cat.toYourApps')}<//>`
      : html`<${Loud} large href="/v1/profile?tab=packages">${x('cat.toInstall')}<//>`)
    : toBuy ? html`<${Loud} large disabled=${!!get.busy || !e.account_sale.buyable} onClick=${() => get.buy(e)}>${busy ? x('cat.buying') : x('cat.buyFor', { price: offerShort(e) })}<//>`
    : toBuyHere ? html`<${Loud} large disabled=${!!get.busy} onClick=${() => get.buyHere(e)}>${busy ? x('cat.buying') : x('cat.buyFor', { price: offerShort(e) })}<//>`
    : e.price && !held ? html`<${Loud} large disabled title=${placeSilence(e) || x(ps ? 'buy.notNow' : 'cat.buyLater')}>${x('cat.buy')}<//>`
    : html`<${Loud} large disabled=${!!get.busy} onClick=${() => get.askInstall(e)}>${busy ? x('installing') : x('install')}<//>`;
  // `apart`: the row stands off the picture's caption above it and the line under it.
  return html`
    <${Actions} apart>
      ${main}
      ${toBuy && get.read?.testMoney ? html`<${Action} disabled=${!!get.busy} onClick=${() => get.buy(e, 'test')}>${x('sale.buyTest')}<//>` : null}
      ${placeHeld(e) && ps.held.renewable && !placeRenewsAuto(e) ? html`<${Action} disabled=${!!get.busy} onClick=${() => get.renewHere(e)}>${x('buy.renew', { price: renewalWord(ps) })}<//>` : null}
      ${demo ? html`<${Action} href=${demo} newTab title=${hostOf(demo)}>${x('cat.tryNow')}<//>` : null}
    <//>
    ${renewalPart(get, e)}
    ${toBuyHere ? html`<${Note} kind="quiet">${sellerLine(ps)}<//>` : null}
    ${ps && !held && !toBuyHere ? html`<${Note} kind="quiet">${placeSilence(e) || x('buy.notNow')}<//>` : null}
    ${placeHeld(e) && updatesOver(e) ? html`<${Note} kind="quiet">${x('buy.updatesEnded', { date: calendar(updatesEnd(e).slice(0, 10)) })}<//>` : null}
    ${e.price && !toBuy && !ps ? html`<${Note} kind="quiet">${x('cat.buyLater')}<//>` : null}
    ${demo ? html`<${Note} kind="quiet">${x('cat.trySub', { host: hostOf(demo) })}<//>` : null}
    ${!isInstalled(e) && !toBuy && hasApps(e) ? approval(get, e) : null}`;
}

/**
 * The automatic renewal under Buy and Renew. Not yet on: the choice to have the seller keep the card
 * and renew by itself, at the renewal price. On: when it charges, and Stop for the payer or the operator.
 * Off with a card kept: Turn on again, for the same people.
 */
function renewalPart(get, e) {
  const ps = e.place_sale;
  if (!ps?.renewal) return null;
  const me = getSession()?.owner || null;
  const mayChange = placeMayChangeRenewal(e, me, isOperator());
  if (placeRenewsAuto(e)) {
    const date = ps.held.updates_until ? calendar(ps.held.updates_until.slice(0, 10)) : '';
    return html`
      <${Note} kind="quiet">${x('buy.autoOn', { date, price: renewalWord(ps) })}<//>
      ${mayChange ? html`<${Actions}><${Action} disabled=${!!get.busy} onClick=${() => get.setPlaceAutoRenew(e, false)}>${x('buy.autoStop')}<//><//>` : null}`;
  }
  // With a card kept that the reader may use, Turn on is the one control; otherwise the choice rides on Buy or Renew.
  const turnOn = placeHeld(e) && ps.held.card_kept && mayChange;
  const choose = !turnOn && (placeBuyable(e) || (placeHeld(e) && ps.held.renewable));
  return html`
    ${choose ? html`<${Check} checked=${!!get.autoRenew?.[e.group_id]} onChange=${(on) => get.setAutoRenewChoice(e.group_id, on)} hint=${x('buy.autoHint')}>${x('buy.autoCheck', { price: renewalWord(ps) })}<//>` : null}
    ${turnOn ? html`<${Actions}><${Action} disabled=${!!get.busy} onClick=${() => get.setPlaceAutoRenew(e, true)}>${x('buy.autoStart')}<//><//>` : null}`;
}

/**
 * When this AIMEAT's updates end: the repository's date (`distribution`), which decides what it is
 * served and `state.updates_ended`, else the seller's. The two differ only when an operator moved one.
 */
const updatesEnd = (e) => e?.distribution?.updates_until || e?.place_sale?.held?.updates_until || null;
/** This AIMEAT's updates ended. */
const updatesOver = (e) => !!updatesEnd(e) && Date.parse(updatesEnd(e)) <= Date.now();

/**
 * Who sells a package to this AIMEAT and on what terms, next to its Buy button: the company, its
 * business id, and links to its terms and refund terms, as the seller set them (package-seller-profile.ts).
 * The purchase is the whole AIMEAT's: once bought, everybody here can install it.
 */
function sellerLine(ps) {
  const s = ps?.seller;
  if (!s) return null;
  return html`${x('buy.soldBy', { seller: s.business_id ? `${s.legal_name} (${s.business_id})` : s.legal_name })}
    ${' '}${x('buy.forEveryone')}
    ${' '}<${Action} tone="link" href=${s.terms_url} newTab>${x('buy.terms')}<//>
    ${s.refund_terms_url ? html`${' · '}<${Action} tone="link" href=${s.refund_terms_url} newTab>${x('buy.refundTerms')}<//>` : null}`;
}

/** Who bought a package for this AIMEAT and when, in words: the account name, never the whole identity. */
const boughtWord = (b) => x('buy.boughtBy', { who: String(b.by || '').split('@')[0], date: b.at ? calendar(b.at.slice(0, 10)) : '' });

/**
 * The choice to give someone else's apps their permissions at install: with the permissions each app
 * asks for when the sheet of a package of this AIMEAT has been read (sheet.js), the choice alone for a
 * repository's package, whose sheet this server does not have until it is pulled.
 */
function approval(get, e) {
  const sheetCtx = { sheets: get.sheets, grantApps: get.grantApps, setGrantApps: get.setGrantApps };
  const row = appApprovalBlock(sheetCtx, { group: e.group_id }, e.group_id, false);
  if (row) return html`<${Facts} wide rows=${[row]} />`;
  return html`<${Check} checked=${!!get.grantApps[e.group_id]} onChange=${(on) => get.setGrantApps(e.group_id, on)} hint=${x('appsApproveHint')}>${x('appsApproveCheck')}<//>`;
}

/**
 * What an entry needs: what its author names (an AI model, a mail account), and the packages it uses a
 * part of, each by its name here and whether the reader has it; "only this AIMEAT" when there is neither.
 */
function needsLine(e, entries) {
  const requires = (e.catalog?.requires ?? []).map((r, i) => html`<${FactLine} key=${'r' + i} sub=${pick(r.why)}>${r.name ? `${kindWord(r.kind)} (${r.name})` : kindWord(r.kind)}<//>`);
  const uses = (e.uses ?? []).map((g) => {
    const o = entries.find((it) => it.group_id === g || it.state?.local_group_id === g);
    const name = o ? nameOf(o) : String(g).split('::')[0];
    return html`<${FactLine} key=${'u' + g} sub=${x('cat.usesSub')}>${x('cat.usesPackage', { name, state: o && isInstalled(o) ? x('cat.stateInstalled') : x('cat.stateNot') })}<//>`;
  });
  return requires.length || uses.length ? html`${requires}${uses}` : x('cat.needsNothing');
}

/**
 * The builder's changelog of a version, closed until opened: it is written by a build script, not for
 * the person, so it stands behind its own line (Jouni's review, 4.12.2026).
 */
function TechLog({ text }) {
  const [open, setOpen] = useState(false);
  return html`<${FoldButton} expanded=${open} onClick=${() => setOpen(!open)}>${open ? x('cat.techLogHide') : x('cat.techLogShow')}<//>
    ${open ? html`<${Note} kind="quiet">${text}<//>` : null}`;
}

/**
 * What changed in this version, as a Facts row: the catalogue's `changes` for a person in the page's
 * language, else the builder's changelog behind its closed line; null when there is neither.
 */
function changesRow(e) {
  const forPerson = pick(e.catalog?.changes);
  if (forPerson) return { k: x('cat.changedK'), v: forPerson };
  const log = String(e.changelog || '').trim();
  return log ? { k: x('cat.techLogK'), v: html`<${TechLog} text=${log} />` } : null;
}

/**
 * The question before an update, one fact per line: the version the reader has, the newest one, what
 * changed, and what happens to the parts they changed. Cancel or Update.
 */
function UpdateDialog({ get, e }) {
  const have = e.state?.local_source_version;
  const footer = html`
    <${Action} soft onClick=${() => get.cancelUpdate()}>${t('common.cancel')}<//>
    <${Loud} control onClick=${() => get.confirmUpdate(e)}>${x('cat.update')}<//>`;
  return html`<${Modal} open size="sm" title=${x('cat.upd.title', { name: nameOf(e) })} onClose=${() => get.cancelUpdate()} footer=${footer}>
    <${Facts} rows=${[
      have && have !== e.version && { k: x('cat.upd.haveK'), v: versionWhen(have) },
      { k: x('cat.upd.nowK'), v: versionWhen(e.version) },
      changesRow(e),
    ]} />
    <${Note} kind="quiet">${x('cat.upd.keep')}<//>
  <//>`;
}

/**
 * Which install of a shared package this one works with (choice-dialog.js), asked when the install or
 * update was refused with 409 DEPENDENCY_CHOICE_NEEDED.
 */
function choiceDialog(get, e, entries) {
  const c = get.choosing;
  // The shared package by its catalogue name when the list holds it, else by its own short name.
  const depName = (g) => {
    const o = entries.find((it) => it.group_id === g || it.state?.local_group_id === g);
    return o ? nameOf(o) : String(g).split('::')[0];
  };
  return html`<${ChoiceDialog} name=${nameOf(e)} kind=${c.kind} choices=${c.choices} picked=${c.picked} depName=${depName}
    onChoose=${(g, v) => get.choose(g, v)} onCancel=${() => get.cancelChoice()} onConfirm=${() => get.confirmChoice(e)} />`;
}

/**
 * The question before an install (Jouni, 2026-12-05): what it makes for the person and on which page,
 * the packages it brings first, what its apps get, the agents that wait for approval, and that it can
 * be removed. Cancel or Install.
 *
 * Who made it and what it can do come from the node's dry run (get-state.js loadPreview), and Install
 * waits for that answer: nobody approves code they were not told about.
 */
function InstallDialog({ get, e, entries }) {
  const name = nameOf(e);
  const nameOfGroup = (g) => { const o = entries.find((it) => it.group_id === g || it.state?.local_group_id === g); return o ? nameOf(o) : String(g).split('::')[0]; };
  const lines = (items) => html`${items.map((s, i) => html`<div key=${i}>${s}</div>`)}`;
  const parts = ownParts(e).map((p) => `${partWord(p.type)}: ${packagePart(e.group_id, p.id, p.app?.name || p.label) || p.id} · ${x('partOn.' + partTab(p.type))}`);
  const first = (e.uses ?? []).filter((g) => { const o = entries.find((it) => it.group_id === g || it.state?.local_group_id === g); return !o || !isInstalled(o); });
  const agents = get.sheets?.[e.group_id]?.agents ?? [];
  // A package that makes a shared place: what it makes, and the name the reader gives the place.
  const place = e.places?.[0];
  const p = get.previews?.[e.group_id] ?? { loading: true };
  const read = !!p.caps;
  const perms = read ? permissionLines(p.caps) : null;
  const when = get.grantApps[e.group_id] ? x('cat.ins.permsNow') : x('cat.ins.permsLater');
  const footer = html`
    <${Action} soft onClick=${() => get.cancelInstall()}>${t('common.cancel')}<//>
    <${Loud} control disabled=${!read} onClick=${() => get.confirmInstall(e)}>${x('install')}<//>`;
  return html`<${Modal} open size="md" title=${x('cat.ins.title', { name })} onClose=${() => get.cancelInstall()} footer=${footer}>
    ${p.loading ? html`<${Note} kind="loading">${x('cap.reading')}<//>` : null}
    ${p.error ? html`<${Note} kind="message" error>${x('cap.failed', { reason: p.error })}<//><${Actions}><${Action} small onClick=${() => get.loadPreview(e)}>${x('cap.again')}<//><//>` : null}
    <${Facts} rows=${[
      read && sourceRow(p.source),
      ...(read ? capabilityRows(p.caps) : []),
      read && p.unread.length && { k: x('cap.unreadK'), v: p.unread.join(', '), sub: x('cap.unreadSub') },
      ...placesBlock(e.places),
      place && { k: x('place.nameK'), v: placeNameField(place, get.placeNames?.[e.group_id] ?? '', (v) => get.setPlaceName(e.group_id, v)), sub: x('place.installSub', { name: place.name }) },
      (e.includes ?? []).length
        ? { k: x('cat.ins.setK'), v: lines(e.includes.map(nameOfGroup)), sub: x('cat.ins.setSub') }
        : parts.length && { k: x('cat.ins.partsK'), v: lines(parts), sub: x('cat.ins.partsSub') },
      first.length && { k: x('cat.ins.firstK'), v: lines(first.map(nameOfGroup)), sub: x('cat.ins.firstSub') },
      (perms || hasApps(e)) && { k: x('cat.ins.permsK'), v: perms || when, sub: perms ? when : undefined },
      agents.length && { k: x('cat.ins.agentsK'), v: lines(agents.map((a) => a.name)), sub: x('cat.ins.agentsSub') },
    ]} />
    <${Note} kind="quiet">${x('cat.ins.undo')}<//>
  <//>`;
}

/** The questions an install asks, as fields; what is typed goes with the next press as `config`. */
function asks(get, e) {
  const a = get.asks[e.group_id];
  if (!a || !a.questions.length) return null;
  const values = get.answers[e.group_id] || {};
  const many = new Set(a.questions.map((q) => `${q.package}|${q.component}`)).size > 1;
  return html`<${Facts} wide rows=${[{
    k: x('sheetAsksK'), sub: x('sheetAsksSub'),
    v: html`${a.questions.map((q) => html`
      <${TextField} key=${answerKey(q)} secret=${q.secret}
        label=${`${many ? q.component + ': ' : ''}${questionTitle(q)}${q.required ? ' *' : ''}`}
        hint=${q.schema?.description || (q.schema?.default !== undefined ? x('sheetAsksDefault', { value: String(q.schema.default) }) : '')}
        value=${values[answerKey(q)] ?? ''}
        placeholder=${q.schema?.default !== undefined ? String(q.schema.default) : ''}
        onInput=${(v) => get.setAnswer(e.group_id, q, v)} />`)}`,
  }]} />`;
}

/** The packages a package installs, or the apps a package holds, each with its name and summary. */
function contents(e, inside, onOpen) {
  if (inside.length) {
    return html`<${List} cols="mark-name-desc-doors">
      ${inside.map((o) => html`
        <${Row} key=${o.group_id}>
          <${Lead} text=${signOf(o)} />
          <${Name} onOpen=${() => onOpen(o.group_id)} meta=${categoryWord(categoryOf(o))}>${nameOf(o)}<//>
          <${Desc}>${summaryOf(o)}<//>
          <${Doors}><${Action} small soft row onClick=${() => onOpen(o.group_id)}>${x('cat.apps.open')}<//><//>
        <//>`)}
    <//>`;
  }
  return html`<${List} cols="mark-name-desc-doors">
    ${appsOf(e).map((p) => html`
      <${Row} key=${p.id}>
        <${Lead} text=${p.app.icon || (p.app.name || p.id).slice(0, 1)} />
        <${Name} meta=${p.app.version ? 'v' + p.app.version : p.id}>${packagePart(e.group_id, p.id, p.app.name || p.label) || p.id}<//>
        <${Desc}>${appSummary(p.app)}<//>
        <${Doors} />
      <//>`)}
  <//>`;
}

/** The pictures from `from` to `to` as the large row's items, each with its own number. */
function shotItems(e, from, to) {
  return (e.catalog?.screenshots ?? []).slice(from, to).map((p, j) => {
    const i = from + j;
    // The words under a picture are its alt text too: the picture is a link, and a link needs a name.
    const caption = pick(p.alt) || x(p.form === 'phone' ? 'cat.shotPhone' : 'cat.shotDesktop', { n: i + 1 });
    return { key: p.src, src: pictureOf(e, i), alt: caption, wide: p.form === 'desktop', none: x('cat.noPicture'), caption };
  });
}

/** The parts of the page, in their order; a part with nothing to say is left out. */
function sectionsOf(get, e, entries, host, onOpen, builders) {
  const c = e.catalog || {};
  const s = e.state || {};
  const about = pick(c.about);
  const gives = sheetRows({ sheets: get.sheets }, { group: e.group_id });
  const inside = (e.includes ?? []).map((g) => entries.find((o) => o.group_id === g)).filter(Boolean);
  const sets = entries.filter((o) => o.group_id !== e.group_id && (o.includes ?? []).includes(e.group_id));
  const apps = appsWithMaps(e, entries);
  const links = (list) => list.map((o) => html`<${FactLine} key=${o.group_id}><${Action} tone="link" onClick=${() => onOpen(o.group_id)}>${nameOf(o)}<//><//>`);
  const guide = pick(c.guide);
  return [
    about && { id: 'about', title: x('cat.aboutTitle'), body: html`<${Markdown} text=${about} />` },
    // The specifications, put together by the node (get-specs.js), then how to take it into use: the
    // steps the author wrote (catalogue `guide`), which the person's own AI reads too.
    { id: 'specs', title: x('cat.sec.specs'), body: html`<${SpecsPart} e=${e} apps=${apps} entries=${entries} />` },
    guide && { id: 'guide', title: x('cat.sec.guide'), body: html`<${Markdown} text=${guide} />` },
    // The first picture stands at the top, over the actions; the others have a part of their own.
    (c.screenshots ?? []).length > 1 && { id: 'shots', title: x('cat.sec.shots'), body: html`<${Shots} large items=${shotItems(e, 1)} />` },
    // A package that makes a shared place: the place, its workspaces and their lists with the example rows.
    (e.places ?? []).length && { id: 'makes', title: x('place.makesK'), body: html`<${Facts} wide rows=${placesBlock(e.places)} />` },
    inside.length && { id: 'installs', title: x('cat.sec.installs'), body: contents(e, inside, onOpen) },
    !inside.length && appsOf(e).length && { id: 'apps', title: x('cat.sec.apps'), body: contents(e, [], onOpen) },
    // A package of this AIMEAT: the agents it brings, the tools, what runs on its own (sheet.js).
    gives.length && { id: 'gives', title: x('cat.sec.gives'), body: html`<${Facts} wide rows=${gives} />` },
    {
      id: 'needs', title: x('cat.sec.needs'),
      body: html`<${Facts} wide rows=${[
        { k: x('cat.forK'), v: (c.audience ?? []).length ? c.audience.map(audienceWord).join(' · ') : x('cat.law.notStated') },
        { k: x('cat.needsK'), v: needsLine(e, entries) },
        languagesRow(e, entries, null),
        sets.length && { k: x('cat.partOfK'), v: links(sets) },
      ]} />`,
    },
    (apps.length || pick(c.stores)) && { id: 'keeps', title: x('cat.sec.keeps'), body: html`<${KeepsSection} e=${e} apps=${apps} />` },
    { id: 'law', title: x('cat.sec.law'), body: html`<${LawPart} e=${e} apps=${apps} host=${host} />` },
    {
      id: 'version', title: x('cat.sec.version'),
      body: html`
        <${Facts} wide rows=${[
          // A private package distributed to or bought for this AIMEAT: where it comes from and until when it
          // gets updates, in place of a price. Never a group or another AIMEAT.
          e.distribution ? { k: x('cat.sourceK'), v: heldWord(e), sub: updatesWord(e) } : { k: x('cat.sourceK'), v: sourceWord(e, host) },
          // A package its author sells to accounts here: its price once, or that this account bought it.
          !e.distribution && (e.account_sale
            ? { k: x('cat.priceK'), v: e.account_sale.owned ? x('cat.bought') : x('cat.priceOnce', { price: offerShort(e) }),
              sub: e.account_sale.owned ? x('sale.ownedSub') : e.account_sale.buyable ? x('sale.buySub', { author: e.author }) : x('sale.pausedSub') }
            // A selling node's offer to this AIMEAT: its own price, which the card page charges.
            : e.place_sale ? { k: x('cat.priceK'), v: placePriceLong(e.place_sale), sub: e.place_sale.seller ? sellerLine(e.place_sale) : undefined }
            : { k: x('cat.priceK'), v: priceLong(e.price) }),
          // Bought for this AIMEAT: by whom and when; the row above says until when the updates come,
          // and this one says it only when the repository's listing has not said it yet.
          e.place_sale?.bought && { k: x('buy.boughtK'), v: boughtWord(e.place_sale.bought),
            sub: !e.distribution && e.place_sale.held?.updates_until ? updatesWord({ distribution: { updates_until: e.place_sale.held.updates_until } }) : undefined },
          pick(c.setup) && { k: x('cat.setupK'), v: pick(c.setup) },
          pick(c.support) && { k: x('cat.supportK'), v: pick(c.support) },
          // The same for every entry, and the same sentence on the Packages page: an update replaces the parts
          // the person did not change and keeps the ones they did (package-migrate.ts; Jouni, 2026-12-05).
          { k: x('cat.editK'), v: x('cat.editLine') },
          { k: x('cat.versionK'), v: versionWhen(e.version) },
          changesRow(e),
          {
            k: x('cat.hereK'),
            // The version the reader runs is the repository version their copy was pulled at.
            v: isInstalled(e) && s.update_available
              ? (s.local_source_version && s.local_source_version !== e.version
                ? x('cat.hereNewerAt', { have: versionWhen(s.local_source_version), now: versionWhen(e.version) }) : x('cat.hereNewer'))
              : isInstalled(e) ? (s.local_source_version ? x('cat.hereInstalledAt', { have: versionWhen(s.local_source_version) }) : x('cat.hereInstalled'))
              : x('cat.hereNot'),
            sub: isInstalled(e) ? undefined : e.price && !placeHeld(e) && !e.distribution ? x('cat.hereNotPaid') : x('cat.hereNotSub'),
          },
          s.instance_id && {
            // The same choice an installed package's row makes: updates come by themselves, or wait for you.
            k: x('autoUpdateK'),
            v: s.auto_update ? x('autoUpdateOn') : x('autoUpdateOff'),
            sub: html`${x('autoUpdateSub')} <${Action} tone="link" disabled=${!!get.busy} onClick=${() => get.setAutoUpdate(e, !s.auto_update)}>${s.auto_update ? x('autoUpdateTurnOff') : x('autoUpdateTurnOn')}<//>`,
          },
        ]} />
        ${ownParts(e).length ? partList(ownParts(e), e.group_id) : null}`,
    },
    apps.some((a) => a.map) && { id: 'builders', title: x('cat.sec.builders'), fold: builders, body: html`<${BuildersPart} apps=${apps} />` },
  ].filter(Boolean);
}

export function GetAppPage({ get, e, loading, refusal, entries, entry, host, onOpen, onView }) {
  const bodyRef = useRef(null);
  const [buildersOpen, setBuildersOpen] = useState(false);
  const close = () => onOpen(null);
  // Escape closes the page, as it closes an app's page in the App Catalog; never while a dialog is open.
  useEffect(() => {
    const onKey = (ev) => { if (ev.key === 'Escape' && !document.querySelector('dialog[open]')) onOpen(null); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onOpen]);
  // A package of this AIMEAT: its "what you get" sheet is read once, when its page opens.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once per entry: `get` and `e` are new objects on every render
  useEffect(() => { if (e) get.loadSheet(e); }, [e?.group_id]);
  const sections = e ? sectionsOf(get, e, entries, host, onOpen, { open: buildersOpen, toggle: () => setBuildersOpen((o) => !o) }) : [];
  const rail = useDetailRail(bodyRef, sections.map((s) => DOM_ID(s.id)), entry);
  const back = { label: '← ' + x('cat.back'), onClick: close };
  const frame = (title, body, railNode) => html`<${Overlay} normalLeading smallWords belowBar label=${title} title=${title}
      glyph=${e ? signOf(e) : null} back=${back} onClose=${close} closeLabel=${ax('common.close')} rail=${railNode} bodyRef=${bodyRef}>
    ${body}
  <//>`;
  if (!e) {
    return frame(x('cat.view'), html`<${Note} kind="quiet">${loading ? x('cat.loading') : refusal ? refusal.message : x('cat.notFound', { id: entry })}<//>`, null);
  }
  const shots = e.catalog?.screenshots ?? [];
  const name = nameOf(e);
  const railData = {
    title: ax('detail.railTitle'), tone: 'ink', count: sections.length,
    groups: [{ label: name, items: sections.map((s, i) => ({ key: s.id, mark: two(i + 1), label: s.title, on: rail.current === i, onClick: () => rail.goTo(i) })) }],
  };
  return frame(name, html`
    <${PageHead} thing title=${name} line=${[categoryWord(categoryOf(e)), offerShort(e), stateWord(e)].filter(Boolean).join(' · ')}
      desc=${summaryOf(e)} picture=${shots.length ? null : { glyph: signOf(e) }} />
    ${shots.length ? html`<${Shots} large items=${shotItems(e, 0, 1)} />` : null}
    ${actions(get, e, (v) => { onOpen(null); onView?.(v); })}
    ${asks(get, e)}
    ${get.asking === e.group_id ? html`<${UpdateDialog} get=${get} e=${e} />` : null}
    ${get.confirming === e.group_id ? html`<${InstallDialog} get=${get} e=${e} entries=${entries} />` : null}
    ${get.choosing?.group === e.group_id ? choiceDialog(get, e, entries) : null}
    ${railFold([railData])}
    ${sections.map((s, i) => (s.fold
      ? html`<${Section} fold key=${s.id} id=${DOM_ID(s.id)} num=${two(i + 1)} title=${s.title} open=${s.fold.open} onToggle=${s.fold.toggle}>${s.body}<//>`
      : html`<${Section} key=${s.id} id=${DOM_ID(s.id)} num=${two(i + 1)} title=${s.title}>${s.body}<//>`))}
  `, html`<${Rail} ...${railData} />`);
}
