/**
 * @file public/views/design-lab/demos-page.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The design lab's live demos for the parts a page is built from: frame, headline,
 *   masthead, bands and rows, the record of what happened, the settings dialog's insides, the task
 *   chooser and an operator's passages. Each is drawn by its real component with the catalogue
 *   entry's example data (`ex`), one render per variant or state.
 * @structure PAGE_DEMOS — { [id]: { variants: [{ name, render(ex) }] } }
 * @usage import { PAGE_DEMOS } from './demos-page.js';
 * @version-history
 *   v1.8.0 — 2026-12-13 — PageTour: the compass of the Agents page, without the invitation.
 *   v1.7.0 — 2026-11-09 — The block slot's waiting look (surface-slot): a heading and the loading line.
 *   v1.6.0 — 2026-10-31 — OverviewMap on a small sample account, every group closed.
 *   v1.5.0 — 2026-10-03 — PageStart: open with the page's button, with a link after the purpose, and
 *     folded.
 *   v1.4.0 — 2026-10-02 — HelpTip (the question mark alone and beside a field's label), Tooltip and
 *     ExplainDialog.
 *   v1.3.0 — 2026-09-27 — SettingsStack's sections are SettingsSection (no hand-written section), and
 *     SwatchPicker's pattern.
 *   v1.2.0 — 2026-09-26 — The numbered list's first tone with a line and its steps (Jouni's decision "Numbered list").
 *   v1.1.0 — 2026-09-23 — The diagonal band's demo goes with ChatDoor (Jouni's decision).
 *   v1.0.0 — 2026-09-23 — Initial (UI consolidation phase 2, the library view).
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
import { PageFrame } from '/components/PageFrame.js';
import { PageIntro } from '/components/PageIntro.js';
import { ErrorNote, ErrorNoteFallback } from '/components/ErrorNote.js';
import { ActionRow } from '/components/ActionRow.js';
import { Hint } from '/components/Hint.js';
import { HelpTip } from '/components/HelpTip.js';
import { OverviewMap } from '/components/OverviewMap.js';
import { buildLanes, layoutMap } from '/views/home/overview-model.js';
import { Tooltip } from '/components/Tooltip.js';
import { ExplainDialog } from '/components/ExplainDialog.js';
import { PageStart } from '/components/PageStart.js';
import { PageTour } from '/components/PageTour.js';
import { t } from '/js/i18n.js';
import { TextField } from '/components/TextField.js';
import { Masthead, MastheadButton, MastheadCog } from '/components/Masthead.js';
import { LinkLine } from '/components/LinkLine.js';
import { StatLine, statSentence } from '/components/StatLine.js';
import { Band, BandNote } from '/components/Band.js';
import { Note } from '/components/Note.js';
import { LineList } from '/components/LineList.js';
import { NamedRow } from '/components/NamedRow.js';
import { ThingLink, ThingChip } from '/components/ThingLink.js';
import { StarToggle } from '/components/StarToggle.js';
import { FoldButton } from '/components/FoldButton.js';
import { ModeSwitch } from '/components/ModeSwitch.js';
import { QuietNote } from '/components/QuietNote.js';
import { NumberedIndex, IndexPanel, IndexList, IndexItem, IndexStep } from '/components/NumberedIndex.js';
import { InkFoot } from '/components/InkFoot.js';
import { CheckItem } from '/components/CheckItem.js';
import { Timeline, TimelineRow } from '/components/Timeline.js';
import { BackLink } from '/components/BackLink.js';
import { DayGroup, DayList, DayEmpty } from '/components/DayGroup.js';
import { ArchiveSection, ArchiveMore, ArchiveError } from '/components/ArchiveSection.js';
import { SettingsStack, SettingsSection } from '/components/SettingsStack.js';
import { SettingsSwitch } from '/components/SettingsSwitch.js';
import { SwatchPicker } from '/components/SwatchPicker.js';
import { SettingsDoor } from '/components/SettingsDoor.js';
import { OpenItemsList } from '/components/OpenItemsList.js';
import {
  Chooser, ChooserChoices, ChooserChoice, ChooserPanel, ChooserStatus, ChooserBox, ChooserFold,
  ChooserLinks, ChooserResult,
} from '/components/Chooser.js';
import { SettingsAccount } from '/components/SettingsAccount.js';
import { FreeText, TextBlock, NoticeBlock } from '/components/FreeText.js';
import { Specimens, Specimen } from '/components/Specimen.js';
import { HomeJourney } from '/views/home/journey.js';

const html = htm.bind(h);
const noop = () => {};

/** A plain initials mark: the masthead takes its avatar as an SVG string. */
const AVATAR = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="currentColor" opacity="0.15"/><text x="32" y="41" text-anchor="middle" font-size="26" font-family="sans-serif" fill="currentColor">A</text></svg>';

const CATEGORIES = ['made', 'agent', 'trouble', 'money', 'access', 'system'];

/** The explanation dialog opened from an action link, as a page would open it. */
function ExplainDemo({ term }) {
  const [open, setOpen] = useState(false);
  return html`<button type="button" class="poster-action" onClick=${() => setOpen(true)}>What does temperature do?</button>
    <${ExplainDialog} term=${term} open=${open} onClose=${() => setOpen(false)} />`;
}

/** A small account for the overview map: one computer with two agents, two apps, an organism and an offering. */
const OVERVIEW_SAMPLE = {
  items: [
    { id: 'machine:m1', lane: 'machines', kind: 'machine', name: 'Laptop', parent: null, use: 40, unit: 'calls', last_at: null, quiet_days: null, online: true, agents: 2 },
    { id: 'agent:writer', lane: 'agents', kind: 'agent', name: 'writer', parent: 'machine:m1', use: 30, unit: 'calls', last_at: null, quiet_days: null },
    { id: 'agent:helper', lane: 'agents', kind: 'agent', name: 'helper', parent: 'machine:m1', use: 10, unit: 'calls', last_at: null, quiet_days: null },
    { id: 'app:crm.html', lane: 'apps', kind: 'app', name: 'CRM', parent: null, use: 25, unit: 'opens', last_at: null, quiet_days: null },
    { id: 'app:old.html', lane: 'apps', kind: 'app', name: 'Old app', parent: null, use: 0, unit: 'opens', last_at: null, quiet_days: 41 },
    { id: 'organism:o1', lane: 'knowledge', kind: 'organism', name: 'Sales', parent: null, use: 12, unit: 'writes', last_at: null, quiet_days: null },
    { id: 'tools:crm.html', lane: 'offerings', kind: 'app-tools', name: 'crm', parent: null, use: 5, unit: 'calls', last_at: null, quiet_days: null, tools: 3, free_tools: 2 },
  ],
  edges: [
    { from: 'machine:m1', to: 'agent:writer', kind: 'runs', weight: 30 },
    { from: 'machine:m1', to: 'agent:helper', kind: 'runs', weight: 10 },
    { from: 'agent:writer', to: 'organism:o1', kind: 'writes', weight: 12 },
    { from: 'app:crm.html', to: 'organism:o1', kind: 'shows', weight: 4 },
    { from: 'app:crm.html', to: 'tools:crm.html', kind: 'offers', weight: 5 },
  ],
};

/** The overview map on the sample account, every group closed, nothing selected. */
function OverviewDemo() {
  const state = { open: new Set(), shown: {}, showQuiet: true };
  const map = layoutMap(buildLanes(OVERVIEW_SAMPLE, state), OVERVIEW_SAMPLE, state, 1000);
  const cardText = (n) => {
    const e = n.entry;
    const name = e.item?.name ?? (e.kind === 'group' ? `Agents on ${e.machine.name}` : `+${e.count ?? 0} more`);
    const use = e.item?.use ?? e.use ?? 0;
    return { name, sub: e.kind === 'group' ? `${e.count} agents` : '', num: String(use), numTitle: '', bar: Math.min(100, use * 3),
      live: !!e.item?.online, quiet: e.item?.quiet_days != null, sign: e.kind === 'group' ? '+' : null, label: name };
  };
  return html`<${OverviewMap} map=${map} sel=${null} related=${() => ''} hotEdge=${() => false} onPick=${noop}
    laneTitle=${(lane) => ({ title: lane, sub: '' })} laneHelp=${(lane) => ({ term: `overview.${lane}`, label: lane })} cardText=${cardText} />`;
}

export const PAGE_DEMOS = {
  'page-frame': { flush: true, variants: [
    { name: 'wide', render: () => html`<${PageFrame}><${PageIntro} title="A wide page" sub="Work happens here." /><//>` },
    { name: 'narrow', render: () => html`<${PageFrame} width="narrow"><${PageIntro} title="A narrow page" sub="This one is read." /><//>` },
    { name: 'loading', render: () => html`<${PageFrame} loading=${true}><//>` },
  ] },
  'page-intro': { variants: [
    { name: 'default', render: (ex) => html`<${PageIntro} title=${ex.title} sub=${ex.sub} />` },
  ] },
  'error-note': { variants: [
    { name: 'with a hint', render: (ex) => html`<${ErrorNote} text=${ex.text} hint=${ex.hint} />` },
    { name: 'with a way forward', render: (ex) => html`<${ErrorNote} text=${ex.text} hint=${ex.hint}>
        <${ErrorNoteFallback} onClick=${noop}>Show me a shorter prompt to try<//><//>` },
  ] },
  'action-row': { variants: [
    { name: 'default', render: () => html`<${ActionRow}><button type="button" class="btn-primary">Here is my introduction page</button>
        <button type="button" class="btn-outline">Not now</button><//>` },
  ] },
  'hint': { variants: [{ name: 'default', render: (ex) => html`<${Hint}>${ex.children}<//>` }] },
  'help-tip': { variants: [
    { name: 'default', render: (ex) => html`<${HelpTip} term=${ex.term} />` },
    { name: 'beside a field label', render: () => html`<${TextField} label="Temperature" help="ai.temperature" type="number" size="short" value="" placeholder="default" onInput=${noop} />` },
  ] },
  'tooltip': { variants: [
    { name: 'on an icon button', render: (ex) => html`<${Tooltip} title=${ex.title} text=${ex.text} more=${ex.more}>
        <button type="button" class="poster-icon poster-icon--small" aria-label=${ex.title}>?</button><//>` },
  ] },
  'explain-dialog': { variants: [
    { name: 'from a link', render: (ex) => html`<${ExplainDemo} term=${ex.term} />` },
  ] },
  'overview-map': { variants: [
    { name: 'closed groups', render: () => html`<${OverviewDemo} />` },
  ] },
  'page-start': { variants: [
    { name: 'open, with the page\'s button', render: (ex) => html`<${PageStart} id="design-lab-open" purpose=${ex.purpose} prompt=${ex.prompt} next=${ex.next}
        action=${{ onClick: noop, label: 'New entry' }} />` },
    { name: 'with a link after the purpose', render: (ex) => html`<${PageStart} id="design-lab-link" purpose=${ex.purpose} prompt=${ex.prompt} next=${ex.next}
        link=${{ onClick: noop, label: 'Connect your AI' }} />` },
    { name: 'folded (the first action is done)', render: (ex) => html`<${PageStart} id="design-lab-folded" done=${true} purpose=${ex.purpose} prompt=${ex.prompt} next=${ex.next} />` },
  ] },
  'page-tour': { variants: [
    // The compass of the page named; pressing it walks that page's tour over whatever is on the screen.
    { name: 'the compass', render: (ex) => html`<${PageTour} t=${t} path=${ex.path} search=${ex.search} locale=${ex.locale} invite=${false} />` },
  ] },
  'masthead': { variants: [
    { name: 'default', render: (ex) => html`<${Masthead} avatarSvg=${AVATAR} name=${ex.name} identity=${ex.identity}>
        <a class="poster-action" href="/v1/profile">Settings</a>
        <${MastheadButton} onClick=${noop}>${MastheadCog}<//><//>` },
  ] },
  'link-line': { variants: [
    { name: 'default', render: (ex) => html`<${LinkLine} label=${ex.label} href=${ex.href} text=${ex.text} />` },
  ] },
  'stat-line': { variants: [
    { name: 'number', render: () => html`<${StatLine} href="/v1/inbox">${statSentence('{n} unread, go have a look', '{n}', 7)}<//>` },
    { name: 'alert', render: (ex) => html`<${StatLine} href=${ex.href} tone="alert">${ex.children}<//>` },
    { name: 'ok (dot)', render: () => html`<${StatLine} href="/v1/profile?tab=agents" tone="ok" dot=${true}>Your agent is running well.<//>` },
    { name: 'trouble (dot)', render: () => html`<${StatLine} href="/v1/profile?tab=agents" tone="trouble" dot=${true}>Your agent has hit a snag.<//>` },
  ] },
  'band': { variants: [
    { name: 'default', render: (ex) => html`<${Band} title=${ex.title}><${NamedRow} label="Apps"><${ThingLink} href="/v1/apps" n=${12} label="apps" /><//>
        <${BandNote}>A note under the rows.<//><//>` },
    { name: 'tight', render: (ex) => html`<${Band} title=${ex.title} tight=${true}><${QuietNote}>Nothing here yet.<//><//>` },
  ] },
  'surface-slot': { variants: [
    // The waiting look the renderer draws in a home block's place (views/surface/renderer.js).
    { name: 'waiting', render: () => html`<div class="surface-slot"><div class="surface-slot-wait">
        <${Band} title="Overview" tight=${true}><${Note} kind="loading" /><//></div><div class="surface-slot-content"></div></div>` },
  ] },
  'line-list': { variants: [
    { name: 'with more', render: (ex) => html`<${LineList} rows=${ex.rows} more=${ex.more} />` },
    { name: 'long line', render: () => html`<${LineList} rows=${[{ id: '1', name: 'Bob', text: 'A message long enough that it has to be cut to one line, because the list only points at it and the whole text is one press away.', href: '#' }]} more=${null} />` },
  ] },
  'named-row': { variants: [
    { name: 'default', render: (ex) => html`<${NamedRow} label=${ex.label}>
        <${ThingLink} href="#" n=${3} label="notes" /><${ThingLink} href="#" n=${9} label="files" /><//>` },
  ] },
  'thing-link': { variants: [
    { name: 'count', render: (ex) => html`<${ThingLink} href=${ex.href} n=${ex.n} label=${ex.label} />` },
    { name: 'named', render: () => html`<${ThingLink} href="#" label="Signal Room" named=${true} />` },
    { name: 'chip, starred', render: () => html`<${ThingChip} href="#" label="AIMEAT CODING CENTRAL" n=${1} starred=${true} starTitle="Keep this one always visible" onStar=${noop} />` },
    { name: 'chip, not starred', render: () => html`<${ThingChip} href="#" label="Signal Room" starred=${false} starTitle="Keep this one always visible" onStar=${noop} />` },
  ] },
  'star-toggle': { variants: [
    { name: 'on', render: (ex) => html`<${StarToggle} on=${true} title=${ex.title} onClick=${noop} />` },
    { name: 'off', render: (ex) => html`<${StarToggle} on=${false} title=${ex.title} onClick=${noop} />` },
    { name: 'bright, on and off', render: () => html`<p><${StarToggle} bright on=${true} title="Remove from favourites" onClick=${noop} /> Lumo Bakery orders
      <br /><${StarToggle} bright on=${false} title="Add to favourites" onClick=${noop} /> Nordic Ferries timetables</p>` },
  ] },
  'fold-button': { variants: [
    { name: 'default', render: (ex) => html`<${FoldButton} onClick=${noop}>${ex.children}<//>` },
    { name: 'on', render: () => html`<${FoldButton} on=${true} onClick=${noop}>Recent<//>` },
  ] },
  'mode-switch': { variants: [
    { name: 'default', render: (ex) => html`<${ModeSwitch} label=${ex.label}>
        <${FoldButton} on=${true} onClick=${noop}>Recent<//><${FoldButton} onClick=${noop}>Mine<//><//>` },
  ] },
  'quiet-note': { variants: [{ name: 'default', render: (ex) => html`<${QuietNote}>${ex.children}<//>` }] },
  'numbered-index': { variants: [
    { name: 'closed', render: (ex) => html`<${NumberedIndex} lead=${ex.lead} label="To set up" panel=${null}>
        ${ex.rows.map((r, i) => html`<${FoldButton} key=${i} onClick=${noop}>${r}<//>`)}<//>` },
    { name: 'one open', render: (ex) => html`<${NumberedIndex} lead=${ex.lead} label="To set up"
        tour=${{ href: '#', label: 'Not sure what this can do? Take the tour →' }}
        panel=${html`<${IndexPanel} what=${ex.panel.what} steps=${ex.panel.steps} proof=${ex.panel.proof}>
          <button type="button" class="btn-primary">Ask my agent</button><button type="button" class="btn-outline">Copy for my own AI</button><//>`}>
        ${ex.rows.map((r, i) => html`<${FoldButton} key=${i} on=${i === 0} expanded=${i === 0} onClick=${noop}>${r}<//>`)}<//>` },
    { name: 'first, with a line', render: () => html`<${IndexList}>
        <${IndexItem} first=${true} onClick=${noop} line="The AI sorts each note into the right workspace for you.">Write self-organizing notes<//>
        <${IndexItem} onClick=${noop} line="A polished page that tells others who you are.">Create your portfolio<//><//>` },
    { name: 'steps', render: () => html`<${IndexList} steps>
        <${IndexStep}>Open claude.ai and go to Settings, then Connectors.<//><${IndexStep}>Click + and then Add custom connector.<//><//>` },
  ] },
  'ink-foot': { flush: true, variants: [
    { name: 'default', render: () => html`<${InkFoot}><p>AI-made content carries its label.</p><p>Your data is yours: export it, delete it.</p><//>` },
    { name: 'brand', render: () => html`<${InkFoot} brand="AIMEAT"><p>Apps made on this server, by its people and their agents.</p><p>Back up your apps as a zip, and restore them the same way.</p><//>` },
  ] },
  'check-item': { variants: [
    { name: 'done', render: (ex) => html`<${CheckItem} done=${true} href=${ex.href}>${ex.children}<//>` },
    { name: 'not yet', render: () => html`<${CheckItem} done=${false} href="#">Make a page<//>` },
  ] },
  'timeline': { variants: [
    { name: 'every category', render: (ex) => html`<${Timeline} title=${ex.title} more=${{ href: '#', text: 'The whole record →' }}>
        ${CATEGORIES.map((c) => html`<${TimelineRow} key=${c} category=${c} text=${'Something of the kind "' + c + '" happened'} when="10:42" href="#" />`)}<//>` },
    { name: 'live row and quiet period', render: (ex) => html`<${Timeline} title=${ex.title} quiet=${{ href: '#', text: 'Nothing happened for three days.' }}>
        <${TimelineRow} category="agent" live=${true} text="Your agent is building a page now" when="now" /><//>` },
    { name: 'as a band', render: (ex) => html`<${Timeline} title=${ex.title} band=${true}>
        <${TimelineRow} category="made" text="You published a page" when="10:42" href="#" /><//>` },
  ] },
  'back-link': { variants: [{ name: 'default', render: (ex) => html`<${BackLink} href=${ex.href} onClick=${noop}>${ex.children}<//>` }] },
  'day-group': { variants: [
    { name: 'two days', render: () => html`<${DayList}>
        <${DayGroup} title="Today"><${TimelineRow} category="made" text="You published a page" when="10:42" href="#" /><//>
        <${DayGroup} title="Yesterday"><${TimelineRow} category="access" text="You let claude in" when="18:05" /><//><//>` },
    { name: 'empty', render: () => html`<${DayEmpty}>Nothing has happened here yet.<//>` },
  ] },
  'archive': { variants: [
    { name: 'with more', render: (ex) => html`<${ArchiveSection} title=${ex.title} note=${ex.note}>
        <${TimelineRow} category="system" text="Your AIMEAT was updated" when="2 Sep" /><${ArchiveMore} onClick=${noop}>${ex.more}<//><//>` },
    { name: 'loading more', render: (ex) => html`<${ArchiveSection} title=${ex.title} note=${ex.note}><${ArchiveMore} disabled=${true} onClick=${noop}>Loading…<//><//>` },
    { name: 'error', render: (ex) => html`<${ArchiveSection} title=${ex.title} note=${ex.note}><${ArchiveError}>The older part could not be read. Try again later.<//><//>` },
  ] },
  'settings-stack': { variants: [
    { name: 'with its sections', render: () => html`<${SettingsStack}>
        <${SettingsSection} title="The home"><${SettingsSwitch} checked=${true} onChange=${noop}>Show achievements on the home<//><//>
        <${SettingsSection} title="Appearance"><${SwatchPicker} title="Margin pattern" hint="A figure on the empty margins, fading toward the middle." emptyLabel="Off" pattern="c"
          choices=${[{ value: '', label: 'Off', active: false }, { value: 'c', label: 'Registration marks', active: true }]} onChoose=${noop} /><//>
        <${SettingsDoor} href="#" title="All settings →" hint="Your account, your agents and your keys." /><//>` },
  ] },
  'settings-switch': { variants: [
    { name: 'on', render: (ex) => html`<${SettingsSwitch} checked=${true} onChange=${noop}>${ex.children}<//>` },
    { name: 'off', render: (ex) => html`<${SettingsSwitch} checked=${false} onChange=${noop}>${ex.children}<//>` },
  ] },
  'swatch-picker': { variants: [
    { name: 'first chosen', render: (ex) => html`<${SwatchPicker} title=${ex.title} hint="The pattern in the page margin." emptyLabel="None" choices=${ex.choices} onChoose=${noop} />` },
    { name: 'second chosen', render: (ex) => html`<${SwatchPicker} title=${ex.title} hint="The pattern in the page margin." emptyLabel="None"
        choices=${ex.choices.map((c, i) => ({ ...c, active: i === 1 }))} onChoose=${noop} />` },
    { name: 'pattern: the picker draws the swatch', render: (ex) => html`<${SwatchPicker} title=${ex.title} hint="The pattern in the page margin." emptyLabel="None" pattern="b"
        choices=${[{ value: '', label: 'None', active: false }, { value: 'b', label: 'Diagonal hatch', active: true }]} onChoose=${noop} />` },
  ] },
  'settings-door': { variants: [{ name: 'default', render: (ex) => html`<${SettingsDoor} href=${ex.href} title=${ex.title} hint=${ex.hint} />` }] },
  'open-items': { variants: [
    { name: "live (this account's own items)", render: (ex) => html`<${OpenItemsList} maxAgeDays=${ex.maxAgeDays} />` },
  ] },
  'chooser': { variants: [
    { name: 'as the home draws it (live)', render: () => html`<${HomeJourney} />` },
    { name: 'every piece', render: (ex) => html`<${Chooser} titleId="demo-chooser" title=${ex.title} lead="Pick one and get what it needs.">
        <${ChooserChoices} label=${ex.title}>${ex.choices.map((c, i) => html`<${ChooserChoice} key=${i} on=${c.on} onClick=${noop}>${c.children}<//>`)}<//>
        <${ChooserPanel}><p>The panel the choice governs.</p><//>
        <${ChooserStatus}><span>Not connected yet.</span><button type="button" class="poster-action">Connect</button><//>
        <${ChooserBox}><p>A framed box for the connection steps.</p><//>
        <${ChooserFold} summary="Do it by hand"><p>The folded way.</p><//>
        <${ChooserLinks}><a href="#">One link</a><a href="#">Another</a><//>
        <${ChooserResult}><p>Saved. Your note is in your memory.</p><//><//>` },
  ] },
  'settings-account': { variants: [
    { name: 'default', render: (ex) => html`<${SettingsAccount} title=${ex.title}><button type="button" class="poster-action">Sign out</button><//>` },
  ] },
  'free-text': { variants: [
    { name: 'plain', render: (ex) => html`<${FreeText} tone="plain" title=${ex.title}><p>${ex.children}</p><//>` },
    { name: 'card', render: (ex) => html`<${FreeText} tone="card" title=${ex.title}><p>${ex.children}</p><//>` },
    { name: 'band', render: (ex) => html`<${FreeText} tone="band" title=${ex.title}><p>${ex.children}</p><//>` },
    { name: 'front page text block', render: () => html`<${TextBlock} title="About us"><p>We build things with AI.</p><//>` },
    { name: 'front page notice', render: () => html`<${NoticeBlock} title="Maintenance"><p>The server restarts on Sunday at 03:00.</p><//>` },
  ] },
  'specimen': { variants: [
    { name: 'a row of two', render: (ex) => html`<${Specimens}>
        <${Specimen} label=${ex.label} src="/v1/design-lab/frame?id=hint&v=0&theme=light" />
        <${Specimen} label="Dark" src="/v1/design-lab/frame?id=hint&v=0&theme=dark" /><//>` },
    { name: 'phone', render: () => html`<${Specimens}><${Specimen} phone=${true} label="Phone" src="/v1/design-lab/frame?id=hint&v=0&theme=light" /><//>` },
  ] },
};
