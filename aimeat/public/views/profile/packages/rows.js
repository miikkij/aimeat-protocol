/**
 * @file public/views/profile/packages/rows.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The three kinds of row on the Packages page and what opens under each. An installed
 *   package (an instance): its label, version and state, what it brought, where it came from; opened,
 *   every part with its registered name and the door to its own page, the update check in words,
 *   and the doors. A package on offer: what it does for a person, its parts, who made it; opened,
 *   the parts with their labels, the maker, the gallery's counts when there are any, and the install
 *   field. One of the owner's own publications: the same plus visibility, the listing's state and the
 *   doors an author has.
 * @structure packageNameOf · installNameOf · sourceOf · instanceRow · ownRow · loadingRow · partList
 * @usage import { instanceRow, ownRow } from './rows.js';
 * @version-history
 *   2026-12-23 -- A copy pulled from another server names that server on its row, and the opened install
 *     says whether the server's signature was checked.
 *   2026-12-23 -- A bundled package's name, description, parts and default install name are shown in the
 *     page's language (js/services/seeded-text.js); the texts for an AI stay as stored.
 *   2026-12-05 -- The redesign after the cold review (Jouni, 2026-12-05): the offer rows are gone (new
 *     packages are got from Get apps); an installed row names the package by its catalogue name
 *     (packageNameOf) and links to its page in Get apps, a row with a newer version has Update as its
 *     door, the opened install has Update, Check, Copy names and Remove (the app opens from the row),
 *     no registered names on the screen, help on Parts and Automatic update, and the version as a date
 *     and time.
 *   2026-12-03 -- A copy pulled from another server (upstream) is not among the owner's publications; its installed row names its author (app catalogue, B3).
 *   v1.24.2 — 2026-12-03 — partList is exported: an entry's page in Get apps (appcat/get-page.js)
 *     lists its parts with it (app catalogue, B3). A part with no dependencies leaves its cell without an empty text
 *     node, which a live update rewrote in every opened panel. Nothing on this page looks different.
 *   v1.24.1 — 2026-11-28 — An offer's and a package's text for the agent copy under common.copyForAi
 *     ("Copy the prompt for your AI"), the one name of a prompt copy.
 *   v1.24.0 — 2026-10-31 — A package its author sells: the offer row says its price and its door is Buy
 *     until this account owns it, the opened row has the price and Buy (sale.js) in place of the install
 *     field and the download; one of the owner's own has the price they set and its sales, and its
 *     public choice is off while it is on sale.
 *   v1.23.0 — 2026-10-18 — A package you made says who can read it with the AudienceBadge (Private, Signed-in, "<organism> members", Public), where it said private for every level but public (plan doc-mvcn6c7e4e5q, V6.4).
 *   v1.22.0 — 2026-10-04 — An opened offer shows what its apps ask for, with the check that approves
 *     them at install when the package is someone else's (sheet.js appApprovalBlock).
 *   v1.21.0 — 2026-10-01 — An opened offer shows the package's "what you get" sheet and the settings
 *     its install asks (sheet.js), above the install field (guided journey P3). An opened offer row
 *     shows one Close, not two.
 *   v1.20.0 — 2026-09-30 — The Check button asks the source; an ended update service is said in words.
 *   v1.19.0 — 2026-09-30 — The opened install shows its automatic update, on or off, with the switch.
 *   v1.18.0 — 2026-09-26 — On the component kit (page group G7): the rows, their cells and the opened
 *     panel are List (Row, Name with its dot and version tag, Desc keeping four lines with the part
 *     tags under them, Who, Doors, Panel), the part tables dense Lists, the facts Facts, the install
 *     field TextField box, private or public Tabs, "needs from this node" the Box's edge tone; the
 *     doors are Action. Put back from main: the jump to a package and "apply the update" are the
 *     coral word inside the line (main's og-crumb-link), not the more tone. The row's open door says
 *     whether the row is open (aria-expanded). The rows write no class.
 *   v1.17.0 -- 2026-09-26 -- A dashed field box is on the page's ground: Packages' install row is the Field row, the decision rule editor loses its grey (a unification: Jouni's decision "Dashed field box").
 *   v1.16.0 -- 2026-09-26 -- A framed box is the Object box (.poster-box), the one that stands out (an opened row, the way to take first) its raised tone; a page rule keeps only its place (a unification: Jouni's decision "Box").
 *   v1.15.0 -- 2026-09-26 -- A way on is the action link's small tone, a soft one its lower-case tone, one at the end of a row its row cut (a unification: Jouni's decision "Action link in Settings").
 *   v1.14.0 -- 2026-09-26 -- Every line that says a part is loading is the loading line: the quiet sentence with the blinking Loading mark, LoadingLine in views/profile/shared.js (a unification: the look most tabs use).
 *   v1.13.0 -- 2026-09-25 -- What a package deliberately did not carry is the Panel (.poster-panel, a sun bar at the left), a unification: the library part that carries it.
 *   v1.12.0 -- 2026-09-25 -- A package's parts (app, extension, cortex) are the Tag (.poster-chip, plain: it names a kind), a unification: Jouni's decision "Tag".
 *   v1.11.0 -- 2026-09-25 -- Private or public is a choice: the Tab (.poster-tab, the chosen one .is-on), a unification: Jouni's decision "Choice".
 *   v1.10.0 -- 2026-09-25 -- The dot before a package's name is the Status dot (.status-dot, active or inactive), a unification.
 *   v1.9.0 -- 2026-09-25 -- The facts under an opened package are the Facts (facts, facts-k, facts-v), a unification: the look most tabs use.
 *   v1.8.0 -- 2026-09-25 -- The three kinds of row and the part tables are the Listing (listing-row and its name, words, who and doors cells, the open panel), a unification: the look most tabs use.
 *   v1.7.0 -- 2026-09-25 -- Every tag is the Tag (.poster-chip and its tones, .poster-chips for a row), a unification: Jouni's decision Tag.
 *   v1.6.0 -- 2026-09-25 -- A lead or a paragraph that opens or explains a section is the og-lead; a grey one that explains is the Hint (UI consolidation phase 5, a unification).
 *   v1.5.0 -- 2026-09-25 -- The row labels (field and key labels, column heads, box labels) wear .poster-label (Jouni's decision "Row label", a unification).
 *   v1.4.0 -- 2026-09-25 -- A delete, revoke or reset link keeps its coral as the action link's danger
 *     tone, .poster-action--danger (Jouni's decision "Action link").
 *   v1.3.0 -- 2026-09-25 -- Every quiet way on is the library's action link, .poster-action, with the
 *     tone its meaning names: more for "show all" and more of a list, back, text for a plain grey
 *     word, quiet (Jouni's decisions "Action link", "Panel action", "Dismiss", "Small link", "Step
 *     button").
 *   2026-09-25 -- The lines that say a list is empty (or has nothing to show yet) are the quiet sentence (.poster-quiet, QuietNote), a unification: Jouni's decision "Empty line".
 *   v1.2.0 -- 2026-09-13 -- Compose detail frames from poster.css.
 *   v1.1.0 — 2026-09-05 — An offer says what it did NOT carry, so an extension that has to be
 *     installed separately is known before install rather than after. An installed row says how many
 *     parts the owner has edited before the update button rather than after it. A draft of the
 *     owner's own leads with the door that publishes it, since a draft is installable by nobody.
 *   v1.0.0 — 2026-09-03 — Initial.
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { Action } from '/components/Action.js';
import { Code, Label } from '/components/Mark.js';
import { AudienceBadge } from '/components/AudienceBadge.js';
import { Note } from '/components/Note.js';
import { Facts } from '/components/Facts.js';
import { Tabs } from '/components/Tabs.js';
import { TextField } from '/components/TextField.js';
import { List, Row, Name, Desc, Who, Cell, Doors, Panel } from '/components/List.js';
import { HelpLabel } from '/components/HelpTip.js';
import { swallowed } from '/js/swallowed.js';
import { packagePart, packageSummary, packageText } from '/js/services/seeded-text.js';
import { pick, versionWhen } from '/views/profile/packages/get-state.js';
import { x, partWord, partTab, partCounts, categoryWord, listingWord, dateWord, versionDate, agentTextFor, openTab } from './frame.js';
import { ownSaleRows, ownSaleWord } from './sale.js';
import { sourceHost, sourceWords } from './capabilities.js';

/** The kinds of part a package carries, as tags under its description ("app", "extension ×2"). */
const partTags = (list) => partCounts(list).map(([type, n]) => `${partWord(type)}${n > 1 ? ` ×${n}` : ''}`);
const appHref = (ctx, registeredAs) => `/v1/apps/${encodeURIComponent(ctx.ownerName)}/${encodeURIComponent(registeredAs)}?mode=inline`;

/** The field an install is named in, with its door, on the dashed field box. */
function installField(ctx, key, label, onInstall) {
  return html`<${TextField} box value=${label} placeholder=${x('labelPlaceholder')} ariaLabel=${x('installK')}
    onInput=${(v) => ctx.setInstallLabel(key, v)}
    actions=${html`<${Action} small disabled=${ctx.busy} onClick=${onInstall}>${ctx.busy === key ? x('installing') : x('install')}<//>`} />`;
}

/** The parts of the offered or own package `groupId`, as a table in its opened panel (also an entry of the app catalogue). */
export function partList(components, groupId) {
  return html`
    <${Label} block>${x('partsCount', { n: components.length })}<//>
    <${List} cols="kind-name-desc" dense apart>
      ${components.map((c) => html`
        <${Row} key=${c.id}>
          <${Cell}><${Code}>${partWord(c.type)}<//><//>
          <${Name} meta=${c.id}>${packagePart(groupId, c.id, c.label) || c.id}<//>
          <${Desc}>${(c.dependencies || []).length ? x('needs', { list: c.dependencies.join(', ') }) : null}<//>
        <//>`)}
    <//>`;
}

/* ── An installed package ─────────────────────────────────────────────────────────────────────── */

/** The one app of a package's record and that app's name as stored, or `{ id: '', name: '' }`. */
function oneAppOf(source) {
  const apps = (source?.components ?? []).filter((c) => c.type === 'app');
  return apps.length === 1 ? { id: apps[0].id, name: apps[0].meta?.app?.name || apps[0].label || '' } : { id: '', name: '' };
}

/**
 * A package by the name a person knows it by: its catalogue name in the page's language, else its
 * listing title or package name; the group's short name when the page holds no record of it.
 */
export function packageNameOf(source, groupId) {
  let catalogName = null;
  try { catalogName = JSON.parse(source?.manifest || source?.pkg?.manifest || 'null')?.catalog?.name ?? null; } catch (e) { swallowed('packages: catalogue name', e); }
  // The name of its one app, as Get apps names an entry without catalogue fields (get-state.js nameOf).
  const app = oneAppOf(source);
  return pick(catalogName) || packagePart(groupId, app.id, app.name) || packageText(groupId, 'title', source?.title) || source?.name || String(groupId || '').split('::')[0];
}

/**
 * An install's own name. Get apps names an install after the package's one app; an install that still
 * has that name reads in the page's language, and a name the person typed is shown as typed.
 */
export function installNameOf(source, inst) {
  if (!inst.label) return packageNameOf(source, inst.packageGroupId);
  const app = oneAppOf(source);
  return inst.label === app.name ? packagePart(inst.packageGroupId, app.id, inst.label) : inst.label;
}

/** The record an install came from: the owner's own package, a copy pulled from elsewhere, or one on offer here. */
export const sourceOf = (ctx, inst) => ctx.ownByGroup[inst.packageGroupId] || ctx.pulledByGroup?.[inst.packageGroupId] || ctx.offerByGroup[inst.packageGroupId] || null;

/**
 * One installed package: the install's own name, the package it is from by the name a person knows,
 * who made it. `update`: a newer version is out, and the row's main door is Update (the row stands in
 * "Päivityksiä saatavilla", page.js secUpdates).
 */
export function instanceRow(ctx, inst, update = false) {
  const open = ctx.expanded === 'i:' + inst.id;
  const comps = inst.installedComponents || [];
  const app = comps.find((c) => c.type === 'app');
  const pulled = ctx.pulledByGroup?.[inst.packageGroupId] || null;
  const own = ctx.ownByGroup[inst.packageGroupId] || null;
  const source = sourceOf(ctx, inst);
  const running = inst.status === 'installed';
  // The package's own page: one's own publication opens in its row here, any other in Get apps.
  const toPackage = own ? { onClick: () => ctx.jumpTo(inst.packageGroupId) } : { href: `/v1/appcat?view=get&entry=${encodeURIComponent(pulled?.upstream?.groupId || inst.packageGroupId)}` };
  const toggle = () => ctx.toggle('i:' + inst.id, inst);
  const from = pulled ? x('cap.fromHost', { host: sourceHost(pulled.upstream) }) : '';
  const maker = source ? (own ? x('ownPublication') : pulled ? x('byAuthor', { author: String(pulled.upstream.authorGhii || pulled.upstream.node).split('@')[0] }) : source.system ? x('bySystem') : x('byAuthor', { author: source.author })) : x('packageGone');
  const who = [maker, from].filter(Boolean).join(' · ');
  return html`
    <${Row} key=${inst.id} open=${open}>
      <${Name} dot=${running ? 'active' : 'inactive'} tag=${versionDate(inst.packageVersion)}
        meta=${[running ? x('running') : x('status.' + inst.status), x('partsN', { n: comps.length }), x('installedOn', { date: dateWord(inst.installedAt) })].join(' · ')}>${installNameOf(source, inst)}<//>
      <${Desc} lines=${4} marks=${partTags(comps)}>${packageSummary(inst.packageGroupId, source?.description) || x('instanceDesc')}<//>
      <${Who} sub=${update ? `${who} · ${x('newerOut', { date: versionDate(source?.version) })}` : who}>
        ${x('fromPackage')} <${Action} tone="link" ...${toPackage}>${packageNameOf(source, inst.packageGroupId)}<//>
      <//>
      <${Doors}>
        ${update ? html`<${Action} small row disabled=${!!ctx.busy} onClick=${() => ctx.applyUpdate(inst, { latestVersion: source?.version })}>${x('applyUpdate')}<//>` : null}
        <${Action} small row soft=${update} expanded=${open} onClick=${toggle}>${open ? x('close') : x('open')}<//>
        ${app && !update ? html`<${Action} small row soft href=${appHref(ctx, app.registeredAs)} newTab>${x('openApp')}<//>` : null}
      <//>
      ${open ? instanceOpen(ctx, inst, comps, app, source) : null}
    <//>`;
}

function instanceOpen(ctx, inst, comps, app, source) {
  const upd = ctx.updates[inst.id];
  const customized = comps.filter((c) => c.customized).length;
  // Newer at the source, known from the read the page made, or from the check the owner pressed.
  const newer = !!(source?.version && source.version !== inst.packageVersion) || !!upd?.updateAvailable;
  const apply = () => ctx.applyUpdate(inst, upd?.updateAvailable ? upd : { latestVersion: source?.version });
  // Open the app is on the row itself; the panel has the acts on the install. The registered names
  // are for the owner's AI, behind their copy door, not on the screen.
  const doors = html`
    ${newer ? html`<${Action} small disabled=${!!ctx.busy} onClick=${apply}>${x('applyUpdate')}<//>` : null}
    <${Action} small soft disabled=${!!ctx.busy} onClick=${() => ctx.checkUpdate(inst, true)}>${x('checkUpdate')}<//>
    <${Action} small soft copy=${comps.map((c) => `${c.type} ${c.registeredAs}`).join('\n')} copiedLabel=${x('copied')}>${x('copyNames')}<//>
    <${Action} small soft tone="danger" onClick=${() => ctx.removeInstance(inst)}>${x('removeInstance')}<//>`;
  return html`
    <${Panel} doors=${doors}>
      <${Note} kind="lead">${x('instanceLead', { date: dateWord(inst.installedAt), name: packageNameOf(source, inst.packageGroupId), version: versionWhen(inst.packageVersion) })} ${customized ? x('instanceCustomized', { n: customized }) : x('instanceUntouched', { n: comps.length })}<//>
      <${Label} block><${HelpLabel} term="packages.parts">${x('partsLabel')}<//><//>
      <${List} cols="kind-name-who-doors" dense apart>
        ${comps.map((c) => html`
          <${Row} key=${c.componentId}>
            <${Cell}><${Code}>${partWord(c.type)}<//><//>
            <${Name}>${c.componentId}<//>
            <${Who} warn=${!!c.customized} sub=${c.customized ? x('partCustomized', { date: dateWord(c.customizedAt) }) : x('partUntouched')}>${x('partOn.' + partTab(c.type))}<//>
            <${Doors}>${c.type === 'app'
              ? html`<${Action} small row soft href=${appHref(ctx, c.registeredAs)} newTab>${x('open')}<//>`
              : html`<${Action} small row soft onClick=${() => openTab(partTab(c.type))}>${partTab(c.type) === 'memory' ? x('inspect') : x('manage')}<//>`}<//>
          <//>`)}
      <//>
      <${Facts} rows=${[
        source?.upstream && { k: x('cap.sourceK'), v: sourceHost(source.upstream), sub: sourceWords(source.upstream) },
        {
          k: x('updateK'),
          v: upd?.checking ? x('updateChecking') : upd?.ended ? x('updatesEnded') : upd?.error ? upd.error
            : newer ? x('updateAvailable', { version: versionWhen(upd?.latestVersion || source?.version) }) : x('updateNone'),
          // Said before the button rather than after: a part this owner has edited is NOT updated,
          // and knowing that beforehand is the difference between pressing a button and being
          // surprised by it.
          sub: customized ? x('updateKeepsYours', { n: customized }) : x('updateSub'),
        },
        {
          // The update service's promise, in the owner's hands: updates arrive by themselves, or wait for them.
          k: html`<${HelpLabel} term="packages.autoUpdate">${x('autoUpdateK')}<//>`,
          v: inst.autoUpdate ? x('autoUpdateOn') : x('autoUpdateOff'),
          sub: html`${x('autoUpdateSub')} <${Action} tone="link" disabled=${!!ctx.busy} onClick=${() => ctx.setAutoUpdate(inst, !inst.autoUpdate)}>${inst.autoUpdate ? x('autoUpdateTurnOff') : x('autoUpdateTurnOn')}<//>`,
        },
      ]} />
    <//>`;
}

/* ── One of the owner's own publications ──────────────────────────────────────────────────────── */

export function ownRow(ctx, p) {
  const key = 'p:' + p.packageGroupId;
  const open = ctx.expanded === key;
  const installed = ctx.instances.filter((i) => i.packageGroupId === p.packageGroupId).length;
  const listing = ctx.listingByGroup[p.packageGroupId];
  const state = p.templateStatus || listing?.status;
  const toggle = () => ctx.toggle(key, p);
  return html`
    <${Row} key=${key} open=${open} id=${'pk-row-' + p.packageGroupId.replace(/[^a-z0-9]/gi, '-')}>
      <${Name} tag=${versionDate(p.version)} meta=${[x('partsN', { n: (p.components || []).length }), categoryWord(p.category), dateWord(p.updatedAt || p.createdAt)].filter(Boolean).join(' · ')}>${p.name}<//>
      <${Desc} lines=${4} marks=${partTags(p.components)}>${packageSummary(p.packageGroupId, p.description) || ''}<//>
      <${Who} sub=${[
        p.status === 'published' ? '' : x('statusWord.' + p.status),
        ownSaleWord(ctx, p) || (state ? listingWord(state) : x('notInGallery')),
        installed ? (installed === 1 ? x('installedOnce') : x('installedN', { n: installed })) : '',
      ].filter(Boolean).join(' · ')}><${AudienceBadge} value=${p.visibility} /><//>
      <${Doors}>
        ${p.status === 'published' ? null
          // A draft cannot be installed by anybody, including its author, so the door that changes
          // that leads the row and the usual open door steps back to quiet.
          : html`<${Action} small row disabled=${!!ctx.busy} onClick=${() => ctx.publishOwn(p)}>${x('publishIt')}<//>`}
        <${Action} small row soft=${p.status !== 'published'} expanded=${open} onClick=${toggle}>${open ? x('close') : x('open')}<//>
        <${Action} small row soft onClick=${() => ctx.download(p.packageGroupId, p.name)}>${x('downloadZip')}<//>
      <//>
      ${open ? ownOpen(ctx, p, key, listing, state, installed) : null}
    <//>`;
}

function ownOpen(ctx, p, key, listing, state, installed) {
  const inst = ctx.installForm && ctx.installForm.key === key ? ctx.installForm : { label: '' };
  const versions = ctx.versions[p.packageGroupId];
  const busy = !!ctx.busy;
  const close = () => ctx.toggle(key, p);
  const doors = html`
    <${Action} small soft onClick=${() => ctx.download(p.packageGroupId, p.name)}>${x('downloadZip')}<//>
    <${Action} small soft copy=${agentTextFor({ title: p.name, group: p.packageGroupId, description: p.description || '', components: p.components || [] })} copiedLabel=${x('copied')}>${x('copyThis')}<//>
    <${Action} small soft tone="danger" onClick=${() => ctx.archive(p)}>${x('archive')}<//>
    <${Action} small soft onClick=${close}>${x('close')}<//>`;
  // Private or public: the chosen one is on and cannot be pressed again, as main's doors were.
  const visibility = html`
    <${Tabs} label=${x('vis.k')} value=${p.visibility} onSelect=${(v) => ctx.setVisibility(p, v)}
      items=${[
        { value: 'private', label: x('vis.private'), disabled: busy || p.visibility === 'private' },
        // A package on sale stays private: the node refuses public (PACKAGE_PRICED), so the page does not offer it.
        { value: 'public', label: x('vis.public'), disabled: busy || p.visibility === 'public' || (ctx.selling?.[p.packageGroupId]?.state ?? 'ended') !== 'ended' },
      ]} />
    ${p.status === 'published' && !state ? html`<${Action} small soft disabled=${busy} onClick=${() => ctx.propose(p)}>${x('propose')}<//>` : null}`;
  return html`
    <${Panel} doors=${doors}>
      <${Note} kind="lead">${packageSummary(p.packageGroupId, p.description) || ''}<//>
      ${partList(p.components || [], p.packageGroupId)}
      <${Facts} rows=${[
        { k: x('versionsK'), v: versions ? x('versionsLine', { n: versions.length, latest: versionDate(p.version) }) : x('versionsLoading'), sub: x('versionsSub') },
        {
          k: x('vis.k'),
          // On sale, private means its buyers too, and public waits until the sale ends.
          v: p.visibility === 'public' ? x('vis.publicLong') : ownSaleWord(ctx, p) ? x('sale.privateSold') : x('vis.privateLong'),
          sub: html`${ownSaleWord(ctx, p) ? x('sale.publicOff') : state ? listingWord(state) : x('notInGalleryLong')}${p.rejectionReason || listing?.rejectionReason ? html` · ${x('rejectedBecause', { reason: p.rejectionReason || listing.rejectionReason })}` : null}`,
          actions: visibility,
        },
        ...ownSaleRows(ctx, p),
        { k: x('installK'), v: installField(ctx, key, inst.label, () => ctx.install({ group: p.packageGroupId, title: p.name }, inst.label)), sub: `${installed ? (installed === 1 ? x('installedOnce') : x('installedN', { n: installed })) + ' · ' : ''}${x('installOwnSub')}` },
      ]} />
    <//>`;
}

export const loadingRow = () => html`<${List} loading=${t('common.loading')} />`;
