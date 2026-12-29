/**
 * @file public/views/profile/memory-tab/cover.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Memory page in the poster face (design canvas "AIMEAT Muistin sivu", direction A).
 *   The COVER divides the store into what a person owns in four senses: their own key spaces, the
 *   organisms' content they or their agents wrote, the machine's bookkeeping (notices, meters,
 *   receipts: theirs, but rarely for them to read, so a fold), and files. Then what has happened,
 *   what has gone stale (keys nobody changed in 90 days), and who else can read what (public keys,
 *   key-space shares, the federation). A key space and a record are each a PAGE under the same
 *   crumb; the old flat list with its bulk tools, the public discovery, the remote nodes, the
 *   collection and export/import are pages too, reached from the rail. Pure render functions over
 *   the ctx bag memory-tab.js assembles; every write goes through the handlers that already existed.
 *   Every part is a component that gets data (SettingsPage, Rail, Section, List, Folds, Mark,
 *   Action, Note, Box, Field, StoredValue); the file writes no class and no style.
 * @structure SYSTEM_SPACES · classify · recordName · coverLatestRows · renderMemoryView (cover or page) · renderCover · renderSpace ·
 *   renderRecord · renderOther · renderPage · crumb · pageDoors · spaceTable · placeOfFile · fileRows
 * @usage import { renderMemoryView } from './memory-tab/cover.js';
 * @version-history
 *   v1.38.0 -- 2026-12-29 -- The rail has the Deleted page: what can still be restored (memory-tab/deleted.js).
 *   v1.37.4 -- 2026-12-22 -- The new-entry form can open the entry that has the typed name (onOpen).
 *   v1.37.3 -- 2026-12-22 -- Edit opens on the record as it is now (ctx.openEdit), not on the shown value.
 *   v1.37.2 -- 2026-12-13 -- Label fallbacks are common nouns: Activity, Other readers, Owner.
 *   v1.37.1 -- 2026-12-02 -- The choice of whose memory is read stands a section's step above the table
 *     of key spaces: its column heads stood right on the drop-down.
 *   v1.37.0 -- 2026-11-27 -- Usability round 3: Mine stays open; the shared places, files, what has
 *     happened, stale and who else sees are closed rows whose words say their state (ctx.memFolds), and
 *     the rail and the stale figure open a row before they scroll; a section's doors stand inside its
 *     body. The choice of whose memory is read is a labelled field in Mine (agentPick) instead of a bare
 *     drop-down among the head's tags.
 *   v1.36.2 -- 2026-11-27 -- The files list and the who-else-sees list carry a head row (file, size; key,
 *     visibility), as every list of columns on a Settings page does.
 *   v1.36.1 -- 2026-11-27 -- The last change and the change list bend the verb to the writer: Finnish
 *     read "sinä kirjoitti", built from separate words.
 *   v1.36.0 -- 2026-11-27 -- A key space row names its newest record by its title (recordName, read by
 *     memory-tab/space-titles.js for the rows drawn), and so do the strip's last change and "What has
 *     happened"; a key is the name only until the title is read, or when the record has none. A shared
 *     place the person is no longer in is named by a word, its short id under it as evidence. With
 *     nothing stored the page is "Mine" with one line on how memory fills, and the strip is not drawn
 *     (hideZeros); the shared places' part and the system records are drawn when they hold something;
 *     the rail follows. Stale keys, the decision that waits for the person, are the one figure in the
 *     notice tone and a press goes to them. The head's marks no longer repeat the strip's count and
 *     size. "Organisms'" says shared places, the menu's word. The section ids are the same.
 *   v1.35.0 -- 2026-11-26 -- The seven sections are four with their parts: 01 mine (01.1 the organisms' content, 01.2 the system records), 02 files, 03 what has happened (03.1 stale), 04 who else sees. The section ids are the old ones.
 *   v1.34.0 -- 2026-11-10 -- Files counts every file (ctx.filesTotal) and "show N more" reads the next page from the server; the mount carries the first 12 files, not all of them.
 *   v1.33.0 -- 2026-11-10 -- The cover reads the server's summary until the page has the whole list (storeOf, classifySummary): the same words, without every key. A key space without the list shows its keys a page at a time with "show N more", in the server's order; a record finds its row through memory-tab/key-pages.js. Files shows its first 12 files and "show N more" adds 50 (FILES_MORE): every file at once was 25 507 of the cover's 26 121 elements at 1 700 files.
 *   v1.32.0 -- 2026-11-09 -- Sorting by time parses each key's date once (a WeakMap), and classify() reuses its last result for the same list: 1.6 s less main-thread time per render at 20 000 keys. Nothing on screen changes.
 *   v1.31.0 -- 2026-11-08 --The import's choice of what happens to a key that already exists has its
 *     question mark beside it: memory.importMode (components/HelpTip.js).
 *   v1.30.0 -- 2026-10-30 -- A file kept in a named store says which under its name ("in your store
 *     "x"", "in the service's store "x""); a file in the database or the server's own store says nothing
 *     (wish-useampi-tiedostos-il-yksi-oletus-ja-tallentaja-voi-valita-s-).
 *   v1.29.3 -- 2026-10-19 -- "Whose memory" shows each agent's shown name (agentLabel), in alphabetical order.
 *   v1.29.2 -- 2026-10-18 -- A key space's "{n} public" and "{n} for members" tags in the plural form too ("1 julkinen", "1 pública").
 *   v1.29.1 -- 2026-10-18 -- A count of keys is said in the language's plural form (i18n.js tn): "1 key", not "1 keys".
 *   v1.29.0 -- 2026-10-18 -- Who can read a key or a file is the AudienceBadge (Private, "<organism> members", Signed-in, Public), on the key lists, the search, the record page and each file's row, where it was the stored word (plan doc-mvcn6c7e4e5q, V6.4).
 *   v1.28.0 -- 2026-10-16 -- Until the records have loaded the cover says so: a failed load shows the
 *     could-not-load note with Retry in "Mine" and the other parts stay blank, a failed file load the
 *     same in Files; "Nothing here yet" is only said of a list that loaded (QA audit F6-05).
 *   v1.27.0 -- 2026-10-03 -- The page's start (components/PageStart.js: what memory is for, the first prompt with the New entry form as its button, what happens next) and the title's question mark, concept.memory (guidance part B).
 *   v1.26.0 -- 2026-10-02 -- The question marks that explain a share pattern and a record's visibility: memory.key_pattern, memory.visibility (components/HelpTip.js).
 *   v1.25.0 -- 2026-09-26 -- Every part is a component call with data (the page kit, the List, the
 *     Folds, the Mark, the Action, the Note, the Field family, SettingBox, StoredValue); no class is
 *     written here. Put back from main what the previous branch lost: the dim tag (a private key,
 *     the federation, the one agent, a record's tags), and the fold of the machine's bookkeeping
 *     as the Section's fold (page group G3).
 *   v1.24.0 -- 2026-09-26 -- A stored value as written is the Code block (css/components/code-block.css), a unification: Jouni's decision "Code block".
 *   v1.23.0 -- 2026-09-26 -- A way on is the action link's small tone, a soft one its lower-case tone, one at the end of a row its row cut (a unification: Jouni's decision "Action link in Settings").
 *   v1.22.0 -- 2026-09-26 -- A key is the Key (.key-name, css/components/key-name.css): the listings' .mp-key, a key space's key button, and the key in the search's and the history's event rows (a unification: the look most tabs use).
 *   v1.21.0 -- 2026-09-26 -- The agent drop-down among the masthead's tags is the Select field (.select-field), not a select inside a grey chip (a unification: the look most tabs use).
 *   v1.20.0 -- 2026-09-26 -- Every line that says a part is loading is the loading line: the quiet sentence with the blinking Loading mark, LoadingLine in views/profile/shared.js (a unification: the look most tabs use).
 *   v1.19.0 -- 2026-09-25 -- Active and Archived, which choose what the key list shows, are the Tab's fold tone (.poster-tab--fold, the shown one is-on and aria-pressed), a unification: Jouni's decision "Tabs and filters".
 *   v1.18.0 -- 2026-09-25 -- A file's mark (its picture, or the first letters of its kind) is the avatar box (.poster-box--avatar, the small cut); the kind is written in capitals, as it was shown, a unification: the look most tabs use.
 *   v1.17.0 -- 2026-09-25 -- The order of a key space's keys is a row of Tabs (.poster-tab, the chosen one .is-on; the dots between them go), and "show all N" is the action link (.poster-action), a unification: Jouni's decisions "Tabs and filters" and "Action link".
 *   v1.16.0 -- 2026-09-25 -- A record's flat value is the Facts (css/components/facts.css, the wide cut), a unification: the look most tabs use.
 *   v1.15.0 -- 2026-09-25 -- The tables of key spaces, the keys of a space, the files, the stale keys, who else sees and a record's shares are the Listing (css/components/listing.css), a unification: the look most tabs use. A table's head row now sits in the same grid as its rows.
 *   v1.14.0 -- 2026-09-25 -- A search field over a list is the Search line (.search-line with the Text field); a place keeps only its layout (a unification: the look most tabs use).
 *   v1.13.0 -- 2026-09-25 -- Every drop-down is the Select field (.select-field, css/components/select-field.css); a place keeps only its width and margin (a unification: the look most tabs use).
 *   v1.12.0 -- 2026-09-25 -- Every tag is the Tag (.poster-chip and its tones, .poster-chips for a row), a unification: Jouni's decision Tag.
 *   v1.11.0 -- 2026-09-25 -- Every hint is the Hint (poster-hint, components/Hint.js), the look most Settings & Controls tabs draw (UI consolidation phase 5, a unification).
 *   v1.10.0 -- 2026-09-25 -- Every time a thing happened wears .poster-time (Jouni's decision "Timestamp", a unification).
 *   v1.9.0 -- 2026-09-25 -- The row labels (field and key labels, column heads, box labels) wear .poster-label (Jouni's decision "Row label", a unification).
 *   v1.8.0 -- 2026-09-25 -- A delete, revoke or reset link keeps its coral as the action link's danger
 *     tone, .poster-action--danger (Jouni's decision "Action link").
 *   v1.7.0 -- 2026-09-25 -- Every quiet way on is the library's action link, .poster-action, with the
 *     tone its meaning names: more for "show all" and more of a list, back, text for a plain grey
 *     word, quiet (Jouni's decisions "Action link", "Panel action", "Dismiss", "Small link", "Step
 *     button").
 *   v1.6.0 -- 2026-09-25 -- The loud action is the library's dark block, .poster-slab: the control cut
 *     where it sits in a row of controls or waits to be enabled, the danger tone for a delete that
 *     cannot be undone (Jouni's decision "Loud action").
 *   2026-09-25 -- What chooses what a list or a panel shows is the tab (.poster-tab, with its fold and filter tones), a unification: Jouni's decision "Tabs and filters".
 *   2026-09-13 -- Compose shared numeral cuts; normalize extra sizes under brief 10.7.
 *   2026-09-13 -- Compose the shared aside role and its documented cuts.
 *   v1.5.0 -- 2026-09-25 -- The og- page kit is library components: PageSection and FoldSection in /components, the kit's rules in css/components (tab-page, crumb-trail, page-head, figure-strip, page-section, fold-row, setting-box, form-fields, space-table) and css/views/organism-controls.css (UI consolidation phase 5, a move).
 *   v1.4.0 -- 2026-09-13 -- Compose existing top rules from poster.css.
 *   v1.3.0 -- 2026-09-13 -- Compose the record value's top rule from poster.css.
 *   v1.2.0 -- 2026-09-13 -- V2: compose shared page headlines; keep measured sizes on view roots.
 *   v1.1.0 — 2026-09-06 — The public/members chips in a table of spaces move into their own mark
 *     group, pushed to the far end of the name cell so they line up down the table.
 *   v1.0.0 — 2026-08-29 — Initial. Replaces the two tab rows, the tools box, the two search fields
 *     and the 55 000 px flat list as the landing view.
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import { t, tn } from '/js/i18n.js';
import { date as fmtDate, num as fmtNum } from '/js/format.js';
import TagEditor from '/js/components/tag-editor.js';
import AuthImage from '/js/components/auth-image.js';
import { SettingsPage } from '/components/SettingsPage.js';
import { PageStart } from '/components/PageStart.js';
import { scrollToSection, openTab } from '/components/Rail.js';
import { Section } from '/components/Section.js';
import { Folds, FoldRow } from '/components/Folds.js';
import { Tabs, Tab } from '/components/Tabs.js';
import { List, Row as ListRow, Name, Cell, When, Num, Doors, Lead, More, SearchLine } from '/components/List.js';
import { Action, Loud, Actions } from '/components/Action.js';
import { Mark, Marks } from '/components/Mark.js';
import { AudienceBadge } from '/components/AudienceBadge.js';
import { Note } from '/components/Note.js';
import { SettingBox } from '/components/Box.js';
import { Field, Fields, FormActions } from '/components/Field.js';
import { TextField } from '/components/TextField.js';
import { Select } from '/components/Select.js';
import { Choice } from '/components/Choice.js';
import { HelpTip } from '/components/HelpTip.js';
import { FileDrop } from '/components/FileDrop.js';
import { FigureStrip } from '/components/FigureStrip.js';
import { Figure } from '/components/Figure.js';
import { Row, Space, Split } from '/components/Layout.js';
import { StoredValue } from '/components/StoredValue.js';
import { tr } from '/views/profile/organisms/poster-parts.js';
import { formatBytes, formatRelativeTime, shortTok, groupOfKey, displayRemainder, VIS_OPTIONS } from './helpers.js';
import { fileCategory, fileBytesUrl } from './file-helpers.js';
import { MemoryForm, FileUploadForm, CartTray } from './components.js';
import { renderEntries } from './entries-view.js';
import { renderBrowsePanel } from './browse-view.js';
import { DeletedPage } from './deleted.js';
import { LoadFailed } from '/js/load-state.js';
import { agentLabel } from '/js/services/agents.js';
import { storeShort } from '../storage/store-words.js';

/* Key spaces the node and the agents write for their own use. Theirs to own, rarely theirs to read. */
export const SYSTEM_SPACES = new Set(['notif', 'ai-usage', 'commerce', 'agents', 'generator', 'org', 'gate', 'usage']);

const STALE_DAYS = 90;
const TABLE_ROWS = 12;   // a table shows this many key spaces before asking for the rest
// The files on the cover: the first page the mount read, then this many more a press, read from the
// server (memory-tab.js loadMoreFiles). Every file drawn at once was 25 507 of the cover's 26 121
// elements at 1 700 files (measured 2026-11-10).
const FILES_MORE = 50;
const c = (key, fb) => tr('profile.memory.cover.' + key, fb);
/** "1 key", "12 keys", in the language's plural form; `shown` is the number as written (num()). */
const keysN = (n, shown = n) => tn('profile.memory.cover.keysN', n, { n: shown });
const num = (n) => fmtNum(Number(n || 0));
const day = (iso) => fmtDate(iso);
const agentOf = (gaii) => { const s = String(gaii || ''); return s.includes('#') ? s.split('#')[0] : ''; };
// Each key's time is parsed once. A comparator that built two Dates per call made sorting the 20 000
// keys of a heavy account cost 1.6 s per render (measured 2026-11-09); the order is the same.
const timeCache = new WeakMap();
const timeOf = (m) => {
  let at = timeCache.get(m);
  if (at === undefined) { at = +new Date(m.updated_at || m.created_at || 0); timeCache.set(m, at); }
  return at;
};
const isStale = (m) => { const at = m.updated_at || m.created_at; return !!at && (Date.now() - timeOf(m)) > STALE_DAYS * 864e5; };
const byUpdated = (a, b) => timeOf(b) - timeOf(a);

/* ── The store in four parts ───────────────────────────────────────────────────────────────── */
// The cover, a key space and a record each call classify() in one render; the list is a new array
// whenever it changes (memory-tab.js setMemories), so the last result is reused for the same inputs.
// Callers copy before they sort (renderSpace), so the result is read only.
let lastClassify = null;
export function classify(memories, orgNames) {
  if (lastClassify && lastClassify.memories === memories && lastClassify.orgNames === orgNames) return lastClassify.result;
  const result = classifyNow(memories, orgNames);
  lastClassify = { memories, orgNames, result };
  return result;
}

/** A key space's bucket and its words: an organism's name, the bookkeeping, or one's own. */
function spaceShape(g, orgNames) {
  const bucket = g.kind === 'organism' ? 'org' : (SYSTEM_SPACES.has(g.id) ? 'sys' : 'own');
  // A shared place the person is no longer in has no name here: it is named by a word, and its short
  // id stays under it as evidence (`evidence`), never as its name.
  const unnamed = g.kind === 'organism' && !orgNames[g.uuid];
  const label = g.kind === 'organism' ? (orgNames[g.uuid] || c('placeUnnamed', 'A shared place you are not in')) : g.kind === 'other' ? (t('profile.memory.groupOther') || 'other') : g.id;
  return { id: g.id, g, bucket, label, evidence: unnamed ? shortTok(g.uuid) : null };
}
const bucketsOf = (spaces, all) => ({ spaces, own: all.filter(s => s.bucket === 'own'), org: all.filter(s => s.bucket === 'org'), sys: all.filter(s => s.bucket === 'sys') });

function classifyNow(memories, orgNames) {
  const spaces = new Map();
  for (const m of memories || []) {
    const g = groupOfKey(m.key);
    let s = spaces.get(g.id);
    if (!s) {
      s = { ...spaceShape(g, orgNames), items: [], bytes: 0, publicN: 0, membersN: 0 };
      spaces.set(g.id, s);
    }
    s.items.push(m);
    s.bytes += Number(m.bytes) || 0;
    if (m.visibility === 'public') s.publicN++;
    if (m.visibility === 'members') s.membersN++;
  }
  const all = [...spaces.values()];
  for (const s of all) { s.items.sort(byUpdated); s.latest = s.items[0] || null; s.count = s.items.length; }
  all.sort((a, b) => (a.latest && b.latest ? byUpdated(a.latest, b.latest) : b.items.length - a.items.length));
  return bucketsOf(spaces, all);
}

/** The same buckets from the server's summary: each space has its count and newest key, no items. */
let lastSummary = null;
function classifySummary(summary, orgNames) {
  if (lastSummary && lastSummary.summary === summary && lastSummary.orgNames === orgNames) return lastSummary.result;
  const spaces = new Map();
  for (const x of summary.spaces || []) {
    const g = { id: x.id, kind: x.kind, uuid: x.uuid };
    spaces.set(x.id, { ...spaceShape(g, orgNames), items: null, count: x.count, bytes: x.bytes, publicN: x.public_n, membersN: x.members_n, latest: x.latest });
  }
  const result = bucketsOf(spaces, [...spaces.values()]);
  lastSummary = { summary, orgNames, result };
  return result;
}

/**
 * What the cover shows, from the whole key list when the page has read it, or from the server's
 * summary (memory-tab/key-pages.js). Both give the same words; the summary carries the eight oldest
 * stale keys, and every stale key is the whole list's.
 */
function storeOf(ctx) {
  const { memories, orgNames, fullList, keyPages } = ctx;
  if (fullList || !keyPages?.summary) {
    const all = memories || [];
    const today = new Date().toDateString();
    const stale = all.filter(isStale).sort((a, b) => -byUpdated(a, b));
    const publicKeys = all.filter(m => m.visibility === 'public');
    const recent = [...all].sort(byUpdated).slice(0, 5);
    return {
      ready: memories !== null && memories !== undefined, failed: ctx.memFailed || (!fullList && !!keyPages?.summaryFailed), cls: classify(memories, orgNames), total: all.length,
      bytes: all.reduce((n, m) => n + (Number(m.bytes) || 0), 0),
      changedToday: all.filter(m => new Date(m.updated_at || m.created_at || 0).toDateString() === today).length,
      recent, stale: { count: stale.length, items: stale },
      publicCount: publicKeys.length, publicSome: publicKeys.slice(0, 3).map(m => m.key),
      membersCount: all.filter(m => m.visibility === 'members').length,
    };
  }
  const s = keyPages.summary;
  return {
    ready: true, failed: false, cls: classifySummary(s, orgNames), total: s.total,
    bytes: (s.spaces || []).reduce((n, x) => n + (Number(x.bytes) || 0), 0),
    changedToday: s.changed_today || 0, recent: s.recent || [], stale: { count: s.stale?.count || 0, items: s.stale?.items || [] },
    publicCount: s.public?.count || 0, publicSome: s.public?.keys || [], membersCount: s.members?.count || 0,
  };
}

/* Who can read a key, in words (components/AudienceBadge.js): public on the sun, private dim, the rest plain. */
const visMark = (v) => html`<${AudienceBadge} value=${v || 'private'} />`;
const nothingYet = () => t('profile.memory.empty') || 'Nothing here yet.';

/* ── The crumb and the page frame ──────────────────────────────────────────────────────────── */
function crumb(ctx, parts) {
  const home = () => ctx.pickView({ kind: 'cover' });
  const memory = t('profile.memory.title') || 'Memory';
  return [
    tr('nav.profile', 'Settings'),
    parts.length ? { label: memory, onClick: home } : memory,
    ...parts.map((p, i) => (i === parts.length - 1 ? { label: p.label, here: true } : { label: p.label, onClick: p.go })),
  ];
}

const PAGES = [
  ['all', 'allKeys', 'All as keys'], ['discover', 'discover', 'Public'], ['remote', 'remote', 'Remote nodes'],
  ['archived', 'archived', 'Archived'], ['deleted', 'deleted', 'Deleted'], ['cart', 'cart', 'Collection'], ['tools', 'tools', 'Export and import'],
];
function pageDoors(ctx, current) {
  return PAGES.map(([id, key, fb]) => ({
    key: id, mark: '·', label: c(key, fb), count: id === 'cart' ? (ctx.cart.length || '→') : '→',
    on: current === id, onClick: () => ctx.pickView({ kind: 'page', id }),
  }));
}

/* A page under the cover: a key space, a record, one of the other pages. `rail` is the page's own
   rail (data), `aside` what stands over it (a record's settings); the memory's rail comes last. */
function renderPage(ctx, { id, crumbs, title, sub = null, doors = null, rail = null, aside = null, children }) {
  const railTitle = c('railTitle', 'In your memory');
  const memoryRail = {
    title: railTitle,
    groups: [
      { label: railTitle, items: [{ back: true, key: 'back', label: c('backToMemory', 'Back to memory'), onClick: () => ctx.pickView({ kind: 'cover' }) }] },
      { items: pageDoors(ctx, id) },
    ],
  };
  return html`<${SettingsPage} name="mp" page crumb=${crumb(ctx, crumbs)} title=${title} sub=${sub} asKey=${id === 'record'}
    actions=${doors ? html`<${Actions}>${doors}<//>` : null} aside=${aside} rail=${[rail, memoryRail]}>${children}<//>`;
}

/* ── A record by its title ─────────────────────────────────────────────────────────────────── */
/**
 * A record as the cover names it: its title when the page has read one (memory-tab/space-titles.js),
 * else the rest of its key after the key space (`g`), or the whole key.
 */
function recordName(ctx, row, g) {
  return ctx.titleFor?.(row) || (g ? displayRemainder(row.key, g) : row.key);
}

/**
 * The records the cover names: the newest of each key space row it draws (the first twelve of a
 * table unless it is opened past them, the system records only while their fold is open), and the
 * newest changes in "What has happened" and the strip. memory-tab.js reads their titles.
 */
export function coverLatestRows(ctx) {
  const store = storeOf(ctx);
  if (!store.ready) return [];
  const { cls } = store;
  const drawn = (list, id) => (ctx.moreOpen.has(id) ? list : list.slice(0, TABLE_ROWS)).map((s) => s.latest).filter(Boolean);
  return [...drawn(cls.own, 'own'), ...drawn(cls.org, 'org'), ...(ctx.sysOpen ? drawn(cls.sys, 'sys') : []), ...(store.recent || [])];
}

/* ── One table of key spaces ───────────────────────────────────────────────────────────────── */
function spaceTable(ctx, list, { head: head0 = true, id = '' } = {}) {
  const open = !id || ctx.moreOpen.has(id);
  const shown = open ? list : list.slice(0, TABLE_ROWS);
  const head = head0 ? ['', c('colSpace', 'Key space'), c('colSize', 'Size'), c('colLatest', 'Latest'), ''] : null;
  return html`
    <${List} cols="n-name-meta-latest-doors" keepCols head=${head}>
      ${shown.map(s => html`
        <${ListRow} key=${s.id}>
          <${Num}><${Figure} small end n=${s.count} /><//>
          <${Name} onOpen=${() => ctx.pickView({ kind: 'space', id: s.id })} meta=${s.evidence}
            end=${s.publicN || s.membersN ? html`<${Marks}>
              ${s.publicN ? html`<${Mark} tone="sun">${tn('profile.memory.cover.publicN', s.publicN)}<//>` : null}
              ${s.membersN ? html`<${Mark}>${tn('profile.memory.cover.membersN', s.membersN)}<//>` : null}
            <//>` : null}>${s.label}<//>
          <${Cell} meta>${formatBytes(s.bytes)}<//>
          ${s.latest
            ? html`<${Cell} meta clip><${Action} tone="text" onClick=${() => ctx.pickView({ kind: 'record', key: s.latest.key })}>${recordName(ctx, s.latest, s.g)} · ${formatRelativeTime(s.latest.updated_at || s.latest.created_at)}<//><//>`
            : html`<${Cell} faint>·<//>`}
          <${Doors}><${Action} small row onClick=${() => ctx.pickView({ kind: 'space', id: s.id })}>${c('open', 'Open')}<//><//>
        <//>`)}
    <//>
    ${list.length > TABLE_ROWS && !open ? html`<${More} label=${c('showAll', 'show all {n}').replace('{n}', String(list.length))} onMore=${() => ctx.toggleMore(id)} />` : null}`;
}

/**
 * Where a file's bytes are, when the person chose it or it is in a store with a name: one of their own
 * stores, or a store of this service. A file in the database or in the store the server keeps every
 * file in says nothing, so a person who never uses stores sees no change.
 */
function placeOfFile(f) {
  return storeShort(f.store);
}

function fileRows(ctx, files) {
  const { NODE_URL, setPreviewFile, handleDownloadFile, handleDeleteFile, showToast } = ctx;
  return html`<${List} cols="mark-name-meta-doors" keepCols head=${files.length ? ['', c('colFile', 'File'), c('colSize', 'Size'), ''] : null} empty=${t('profile.files.empty') || 'No files yet.'}>${files.map(f => {
    const key = f.key || f.name;
    const cat = fileCategory(f.mime_type, key);
    const isImage = String(f.mime_type || '').startsWith('image');
    const kind = String(cat || 'file').slice(0, 4).toUpperCase();
    const url = f.owner_gaii ? `${NODE_URL}/v1/pub/${encodeURIComponent(f.owner_gaii)}/${String(key).split('/').map(encodeURIComponent).join('/')}` : `${NODE_URL}/v1/memory/files/${encodeURIComponent(key)}`;
    return html`
      <${ListRow} key=${key}>
        ${isImage
          ? html`<${Lead} size="large" picture=${html`<${AuthImage} src=${fileBytesUrl(f, NODE_URL)} alt=${key} />`} />`
          : html`<${Lead} size="large" text=${kind} label=${kind} />`}
        <${Name} tag=${html`<${AudienceBadge} value=${f.visibility || 'private'} />`} desc=${placeOfFile(f) || undefined}>${key}<//>
        <${Cell} meta>${f.size ? formatBytes(f.size) : ''}<//>
        <${Doors}>
          <${Action} small row soft onClick=${() => setPreviewFile(f)}>${t('profile.files.preview') || 'Preview'}<//>
          <${Action} small row soft copy=${url} onCopied=${() => showToast(t('profile.files.urlCopied') || 'URL copied')}>${t('common.copyUrl') || 'Copy URL'}<//>
          <${Action} small row soft onClick=${() => handleDownloadFile(f)}>${t('profile.files.download') || 'Download'}<//>
          <${Action} small row soft tone="danger" onClick=${() => handleDeleteFile(key)}>${t('profile.files.delete') || 'Delete'}<//>
        <//>
      <//>`;
  })}<//>`;
}

/* ── The cover ─────────────────────────────────────────────────────────────────────────────── */
function renderCover(ctx) {
  const {
    files, memQuota, agents, selectedAgent, setSelectedAgent, fedConsents, shares, groups,
    sysOpen, setSysOpen, showSearch, setShowSearch, staleAll, setStaleAll, searchInput, setSearchInput, runServerSearch,
    searchResults, searchLoading, clearServerSearch, showMemForm, setShowMemForm, handleCreateMemory, showFileForm,
    setShowFileForm, handleUploadFiles, handleDeleteMemory, pickView,
  } = ctx;
  // The whole list or the server's summary, in the same words (storeOf).
  const store = storeOf(ctx);
  const { cls, bytes, changedToday, recent, stale } = store;
  // "Nothing here yet" is said only of a list that loaded. Before that, "Mine" carries the loading
  // line or, after a failed load, the could-not-load note with Retry; the other parts stay blank.
  const memReady = store.ready;
  const memPending = store.failed ? html`<${LoadFailed} onRetry=${ctx.loadMemories} />` : html`<${Note} kind="loading" />`;
  const none = () => (memReady ? html`<${Note} kind="quiet">${nothingYet()}<//>` : null);
  const fedKeys = Object.keys(fedConsents || {});
  const last = recent[0] || null;
  const agentName = selectedAgent ? (agents.find(a => a.gaii === selectedAgent)?.name || selectedAgent) : (t('profile.memory.defaultAgent') || 'Default agent');
  const sysCount = cls.sys.reduce((n, s) => n + s.count, 0);
  const sysBytes = cls.sys.reduce((n, s) => n + s.bytes, 0);
  const seenRows = [];
  const publicSome = store.publicSome.join(' · ') + (store.publicCount > 3 ? ' …' : '');
  if (store.publicCount) seenRows.push(html`<${ListRow} key="pub"><${Name} meta=${publicSome}>${tn('profile.memory.cover.publicKeys', store.publicCount)}<//><${Cell} line>${visMark('public')}<//><${Doors} /><//>`);
  if (store.membersCount) seenRows.push(html`<${ListRow} key="mem"><${Name}>${tn('profile.memory.cover.membersKeys', store.membersCount)}<//><${Cell} line>${visMark('members')}<//><${Doors} /><//>`);
  for (const sh of shares || []) {
    const to = ' → ' + (groups.find(g => g.id === sh.group_id)?.name || sh.group_id);
    seenRows.push(html`<${ListRow} key=${'sh' + sh.id}>
      <${Name} asKey meta=${to}>${sh.key_pattern}<//>
      <${Cell} line><${Mark}>${c('share', 'key-space share')}<//><//>
      <${Doors}><${Action} small row soft onClick=${() => ctx.revokeCoveringShare(sh)}>${t('profile.memory.shRevoke') || 'Stop sharing'}<//><//>
    <//>`);
  }
  if (fedKeys.length) seenRows.push(html`<${ListRow} key="fed"><${Name} meta=${fedKeys.slice(0, 3).join(' · ')}>${tn('profile.memory.cover.fedKeys', fedKeys.length)}<//><${Cell} line><${Mark} tone="dim">${c('federation', 'federation')}<//><//><${Doors} /><//>`);

  // Four whole-numbered sections with their parts: what is in the memory (mine, with the organisms'
  // content and the system records as its parts), the files, what has happened (with what has gone
  // stale as its part), and who else sees. `part` numbers a section under the one before it (01.1).
  // A section is drawn when it has something to say: with nothing stored (no key, no file) the page
  // is "Mine" with its one line on how memory fills; the organisms' content and the system records
  // are drawn when there are any. The rail and the numbers follow what is drawn.
  let counter = 0; let parts = 0;
  const next = () => { parts = 0; return String(++counter).padStart(2, '0'); };
  const nextPart = () => `${String(counter).padStart(2, '0')}.${++parts}`;
  const sections = [];
  const sec = (id, label, count, open, part) => { const n = part ? nextPart() : next(); sections.push({ id, num: n, label, count, href: '#' + id, open }); return n; };
  const ownCount = cls.own.reduce((n, s) => n + s.count, 0);
  const orgCount = cls.org.reduce((n, s) => n + s.count, 0);
  // Every file, of which the page has read the first pages (memory-tab.js loadMoreFiles).
  const filesCount = ctx.filesTotal ?? (files || []).length;
  const hasAny = store.total > 0 || filesCount > 0;
  const draws = { org: memReady && cls.org.length > 0, sys: memReady && cls.sys.length > 0, rest: memReady && hasAny };
  // Mine stays open; every other section is one closed row whose words say its state (usability
  // round 3), opened by the person (ctx.memFolds, memory-tab.js) or by the rail and a door that point in.
  const fold = (id) => ({ fold: true, open: !!ctx.memFolds?.[id], onToggle: () => ctx.toggleMemFold(id) });
  const opens = (id) => () => ctx.openMemFold(id);
  const nOwn = sec('mp-own', c('own', 'Mine'), ownCount);
  const nOrg = draws.org ? sec('mp-org', c('orgs', 'Shared places'), orgCount, opens('mp-org'), true) : null;
  const nSys = draws.sys ? sec('mp-sys', c('sys', 'System records'), sysCount, () => setSysOpen(true), true) : null;
  const nFiles = draws.rest ? sec('mp-files', c('files', 'Files'), filesCount, opens('mp-files')) : null;
  const nHist = draws.rest ? sec('mp-history', c('happened', 'Activity'), '→', opens('mp-history')) : null;
  const nStale = draws.rest ? sec('mp-stale', c('stale', 'Stale'), stale.count, opens('mp-stale'), true) : null;
  const nSeen = draws.rest ? sec('mp-seen', c('seen', 'Other readers'), seenRows.length, opens('mp-seen')) : null;

  const search = () => runServerSearch(searchInput, ctx.searchScopePrefix);
  const searchRow = (showSearch || searchResults !== null) ? html`
    <${SearchLine} text autofocus placeholder=${t('profile.memory.searchContents') || 'Search content or key…'} value=${searchInput}
      onInput=${e => setSearchInput(e.target.value)} onEnter=${search}>
      <${Action} small disabled=${searchLoading} onClick=${search}>${searchLoading ? '…' : (t('profile.memory.searchBtn') || 'Search')}<//>
      <${Action} small soft onClick=${() => { clearServerSearch(); setShowSearch(false); }}>${t('search.clear') || 'Clear'}<//>
    <//>` : null;

  const resultRows = searchResults !== null ? html`
    <${Section} id="mp-results" num="·" first=${true} title=${c('searchResults', '{n} matches').replace('{n}', String(searchResults.length))} count=${null}>
      ${searchResults.length === 0 ? html`<${Note} kind="quiet">${t('profile.memory.searchEmpty') || 'No matches'}<//>` : html`<${Folds}>${searchResults.map(m => html`
        <${FoldRow} key=${m.key} num=${formatRelativeTime(m.updated_at || m.created_at)} name=${m.key} isKey right=${visMark(m.visibility)} onClick=${() => pickView({ kind: 'record', key: m.key })} />`)}<//>`}
    <//>` : null;

  // The count of keys and their size are the strip's first two figures; the head's marks no longer
  // repeat them.
  // One agent: its name, dim (it chooses nothing). Several: the choice of whose memory is read is a
  // labelled field in Mine, the section it narrows (agentPick), not a bare drop-down in the head.
  const marks = [
    changedToday ? { label: c('changedToday', '{n} changed today').replace('{n}', String(changedToday)), tone: 'sun' } : null,
    agents.length > 1 ? null : { label: agentName, tone: 'dim' },
  ];
  // The field stands a section's step above the table it narrows: right on it, the table's column
  // heads read as part of the drop-down.
  const agentPick = agents.length > 1
    ? html`<${Space} below="section"><${Select} label=${c('whoseMemory', 'Owner')} value=${selectedAgent} onChange=${(v) => setSelectedAgent(v)}
        placeholder=${c('everyone', 'You and all your agents')} options=${agents.map(a => [a.gaii, agentLabel(a)])} /><//>`
    : null;
  const actions = html`
    <${Loud} onClick=${() => setShowSearch(true)}>${c('searchSlab', 'Search memory')}<//>
    <${Actions}>
      <${Action} small onClick=${() => { setShowFileForm(false); setShowMemForm(s => !s); }}>${c('newEntry', '+ New entry')}<//>
      <${Action} small onClick=${() => { setShowMemForm(false); setShowFileForm(s => !s); }}>${c('upload', 'Upload a file')}<//>
    <//>`;
  const strip = html`
    ${!memReady && !store.failed ? html`<${FigureStrip} loading=${4} />` : html`<${FigureStrip} hideZeros items=${[
      { key: 'keys', n: num(store.total), label: c('figKeys', 'keys'), sub: `${memQuota?.max_keys ? c('figOf', 'of {n}').replace('{n}', num(memQuota.max_keys)) + ' · ' : ''}${tn('profile.memory.cover.figSpaces', cls.spaces.size)}` },
      // With nothing stored the size is no figure either, so hideZeros leaves the strip out.
      { key: 'bytes', n: store.total ? formatBytes(memQuota?.used_bytes ?? bytes) : 0, label: '', sub: memQuota?.max_bytes ? c('figOf', 'of {n}').replace('{n}', formatBytes(memQuota.max_bytes)) : '' },
      // Stale keys wait for the person's decision (keep or delete): the one figure in the notice tone,
      // and a press goes to them.
      { key: 'stale', n: stale.count, tone: stale.count ? 'notice' : undefined, label: c('figStale', 'stale'), sub: c('figStaleSub', 'not changed in 90 days'),
        onClick: stale.count && draws.rest ? () => { ctx.openMemFold('mp-stale'); setTimeout(() => scrollToSection('mp-stale'), 30); } : undefined },
      { key: 'last', n: last ? formatRelativeTime(last.updated_at || last.created_at) : '·', tone: last ? 'coral' : undefined, label: c('figLast', 'last change'),
        // One sentence per writer, so each language can bend the verb ("sinä kirjoitti" was wrong in Finnish).
        sub: last ? (agentOf(last.owner_gaii)
          ? c('lastByAgent', '{who} wrote {title}').replace('{who}', agentOf(last.owner_gaii)).replace('{title}', recordName(ctx, last, null))
          : c('lastByYou', 'You wrote {title}').replace('{title}', recordName(ctx, last, null))) : undefined },
    ]} />`}
    ${searchRow}
    ${showMemForm ? html`<${SettingBox} label=${c('newEntry', '+ New entry')} irreversible><${MemoryForm} onSave=${handleCreateMemory} onOpen=${ctx.openEdit} onCancel=${() => setShowMemForm(false)} groups=${groups} /><//>` : null}
    ${showFileForm ? html`<${SettingBox} label=${c('upload', 'Upload a file')} irreversible><${FileUploadForm} onUpload=${handleUploadFiles} onCancel=${() => setShowFileForm(false)} /><//>` : null}`;
  const railTitle = c('railTitle', 'In your memory');
  const shownStale = staleAll ? stale.items : stale.items.slice(0, 8);

  // The start (guidance part B): what memory is for, the first prompt, and the page's own form for it.
  const start = html`<${PageStart} id="memory" done=${memReady ? cls.own.length > 0 : null}
    action=${{ onClick: () => { setShowFileForm(false); setShowMemForm(true); } }} />`;

  return html`
    <${SettingsPage} name="mp" crumb=${crumb(ctx, [])} title=${t('profile.memory.title') || 'Memory'} help="concept.memory" marks=${marks}
      desc=${c('desc', 'The information you and your agents have written: notes, settings, research and what you wrote in shared places (a shared place is a group of people who share workspaces). It is yours, and you decide about it.')}
      actions=${actions} start=${start} strip=${strip} railTitle=${railTitle} sections=${sections} pages=${pageDoors(ctx, null)}>
      ${resultRows}
      <${Section} id="mp-own" num=${nOwn} first=${searchResults === null} title=${c('own', 'Mine')} count=${ownCount}
        doors=${html`<${Action} small soft onClick=${() => pickView({ kind: 'page', id: 'all' })}>${c('allKeys', 'All as keys')}<//>`}>
        ${agentPick}
        ${!memReady ? memPending : cls.own.length ? spaceTable(ctx, cls.own, { id: 'own' }) : html`<${Note} kind="quiet">${c('emptyOwn', 'Nothing of your own is stored yet. Your AI writes here when you ask it to remember something, or you write the first entry yourself with + New entry above.')}<//>`}
        ${cls.own.length ? html`<${Note} kind="hint">${c('spaceHint', 'A key space is the first part of a key: document/pitch-2026 belongs to document. It is the unit that is shared, exported and cleaned.')}<//>` : null}
      <//>

      ${draws.org ? html`<${Section} ...${fold('mp-org')} id="mp-org" num=${nOrg} title=${c('orgs', 'Shared places')} sub=${keysN(orgCount)}>
        <${Actions}><${Action} small soft onClick=${() => openTab('organisms')}>${t('organisms.title') || 'Shared places'} →<//><//>
        ${spaceTable(ctx, cls.org, { id: 'org' })}
        <${Note} kind="hint">${c('orgHint', 'What you or your agents wrote in a shared place is stored in your memory. It is managed on the shared place’s page; here it shows so you know what you own and how much it takes.')}<//>
      <//>` : null}

      ${draws.sys ? html`<${Section} fold id="mp-sys" num=${nSys} title=${c('sys', 'System records')} sub=${`${keysN(sysCount)} · ${formatBytes(sysBytes)}`} open=${sysOpen} onToggle=${() => setSysOpen(o => !o)}>
        <${Note} kind="hint">${c('sysHint', 'Records the system and your agents write for their own use: notices, meters, receipts. They are yours too, but you rarely need to read them.')}<//>
        ${spaceTable(ctx, cls.sys, { head: false, id: 'sys' })}
      <//>` : null}

      ${draws.rest ? html`<${Section} ...${fold('mp-files')} id="mp-files" num=${nFiles} title=${c('files', 'Files')} sub=${tn('profile.memory.cover.filesN', filesCount)}>
        <${Actions}><${Action} small onClick=${() => { setShowMemForm(false); setShowFileForm(s => !s); setTimeout(() => scrollToSection('mp-files'), 30); }}>${c('upload', 'Upload a file')}<//><//>
        ${files ? fileRows(ctx, files) : (ctx.filesFailed ? html`<${LoadFailed} onRetry=${ctx.loadFiles} />` : html`<${Note} kind="loading" />`)}
        ${files && files.length < filesCount ? html`<${More} disabled=${ctx.filesMoreLoading}
          label=${ctx.filesMoreLoading ? (t('common.loading') || 'Loading…') : c('showMoreFiles', 'show {n} more').replace('{n}', String(Math.min(FILES_MORE, filesCount - files.length)))}
          onMore=${() => ctx.loadMoreFiles()} />` : null}
      <//>` : null}

      ${draws.rest ? html`<${Section} ...${fold('mp-history')} id="mp-history" num=${nHist} title=${c('happened', 'Activity')}
        sub=${changedToday ? c('changedToday', '{n} changed today').replace('{n}', String(changedToday)) : last ? c('lastChange', 'last change {when}').replace('{when}', formatRelativeTime(last.updated_at || last.created_at)) : null}>
        <${Actions}><${Action} small soft onClick=${() => pickView({ kind: 'page', id: 'all' })}>${c('allKeys', 'All as keys')} →<//><//>
        ${recent.length ? html`<${Folds}>${recent.map(m => {
          // The record by its title when the page has read one; its key is the name only until then.
          const title = ctx.titleFor?.(m);
          return html`
          <${FoldRow} key=${m.key} num=${formatRelativeTime(m.updated_at || m.created_at)} who=${agentOf(m.owner_gaii) || c('you', 'you')} verb=${agentOf(m.owner_gaii) ? c('wrote', 'wrote') : c('wroteYou', 'wrote')}
            name=${title || m.key} isKey=${!title} onClick=${() => pickView({ kind: 'record', key: m.key })} />`;
        })}<//>` : none()}
      <//>` : null}

      ${draws.rest ? html`<${Section} ...${fold('mp-stale')} id="mp-stale" num=${nStale} title=${c('stale', 'Stale')} sub=${keysN(stale.count)}>
        <${Note} kind="hint">${c('staleHint', 'Keys nobody has changed in 90 days. Open one to decide; delete what no longer matters.')}<//>
        <${List} cols="key-doors" keepCols empty=${memReady ? c('noStale', 'No stale keys.') : null}>${shownStale.map(m => html`
          <${ListRow} key=${m.key}>
            <${Name} asKey meta=${`${formatBytes(m.bytes)} · ${formatRelativeTime(m.updated_at || m.created_at)}`}>${m.key}<//>
            <${Doors}>
              <${Action} small row soft onClick=${() => pickView({ kind: 'record', key: m.key })}>${c('open', 'Open')}<//>
              <${Action} small row soft tone="danger" onClick=${() => handleDeleteMemory(m.key)}>${t('profile.memory.deleteBtn') || 'Delete'}<//>
            <//>
          <//>`)}<//>
        ${stale.count > 8 && !staleAll ? html`<${More} label=${c('showAll', 'show all {n}').replace('{n}', String(stale.count))} onMore=${() => setStaleAll(true)} />` : null}
      <//>` : null}

      ${draws.rest ? html`<${Section} ...${fold('mp-seen')} id="mp-seen" num=${nSeen} title=${c('seen', 'Other readers')}
        sub=${seenRows.length ? [
          store.publicCount ? tn('profile.memory.cover.publicKeys', store.publicCount) : null,
          store.membersCount ? tn('profile.memory.cover.membersKeys', store.membersCount) : null,
          (shares || []).length ? tn('profile.memory.cover.sharesN', shares.length) : null,
          fedKeys.length ? tn('profile.memory.cover.fedKeys', fedKeys.length) : null,
        ].filter(Boolean).join(' · ') : c('seenNone', 'only you and your agents')}>
        <${Actions}><${Action} small soft onClick=${() => openTab('access')}>${t('profile.tabs.access') || 'Access'} →<//><//>
        <${List} cols="name-kind-doors" keepCols head=${seenRows.length ? [c('colKey', 'Key'), c('colVisibility', 'Visibility'), ''] : null} empty=${c('none', 'No other readers.')}>${seenRows}<//>
      <//>` : null}
    <//>`;
}

/* ── A key space as a page ─────────────────────────────────────────────────────────────────── */
function renderSpace(ctx, id) {
  const { spaceSort, setSpaceSort, pickView, handleExport, addCartItems, memCartItem, deleteGroup, openSharePanel, sharePanelFor, setSharePanelFor, sharePattern, setSharePattern, shareGroupId, setShareGroupId, submitShare, groups, showMemForm, setShowMemForm, handleCreateMemory, setShowSearch, setSearchScopePrefix, sharedWith, keyPages } = ctx;
  const store = storeOf(ctx);
  const s = store.cls.spaces.get(id);
  if (!s) return renderPage(ctx, { id: 'space', crumbs: [{ label: id }], title: id, children: store.ready ? html`<${Note} kind="quiet">${t('profile.memory.empty') || 'Nothing here.'}<//>` : html`<${Note} kind="loading" />` });
  const prefix = s.g.kind === 'organism' ? 'organism.' + s.g.uuid + '.' : s.g.kind === 'plain' ? s.id + '.' : '';
  // The whole list carries the space's keys; the summary reads them a page at a time, in the
  // server's order (memory-tab/key-pages.js). The order names stay the page's own.
  const page = s.items ? null : keyPages.spacePages[id];
  const items = s.items ? [...s.items] : (page?.rows || []);
  if (s.items && spaceSort === 'alpha') items.sort((a, b) => a.key.localeCompare(b.key));
  else if (s.items && spaceSort === 'size') items.sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0));
  const pageMore = page && items.length < page.total
    ? html`<${More} disabled=${page.loading} label=${page.loading ? (t('common.loading') || 'Loading…') : c('showMoreKeys', 'show {n} more').replace('{n}', String(Math.min(100, page.total - items.length)))}
        onMore=${() => keyPages.loadSpacePage(s, spaceSort, true)} />`
    : null;
  const pageState = !s.items && (!page || (page.loading && !items.length)) ? html`<${Note} kind="loading" />`
    : page?.failed ? html`<${LoadFailed} onRetry=${() => keyPages.loadSpacePage(s, spaceSort)} />` : null;
  const kind = s.bucket === 'org' ? c('kindOrg', 'organism') : s.bucket === 'sys' ? c('kindSys', 'bookkeeping') : c('kindOwn', 'your key space');
  const sub = html`<span>${kind}</span><span>${keysN(s.count)}</span><span>${formatBytes(s.bytes)}</span>${s.publicN ? html`<${Mark} tone="sun">${tn('profile.memory.cover.publicN', s.publicN)}<//>` : null}`;
  const doors = html`
    ${prefix ? html`<${Action} small soft onClick=${() => { setSearchScopePrefix(prefix); setShowSearch(true); pickView({ kind: 'cover' }); }}>${c('searchHere', 'Search this space')}<//>` : null}
    <${Action} small onClick=${() => setShowMemForm(v => !v)}>${c('newEntry', '+ New entry')}<//>`;
  const rail = {
    groups: [
      { label: c('thisSpace', 'This key space'), items: [
        prefix ? { key: 'share', mark: '·', label: c('shareGroup', 'Share with a group'), count: '→', onClick: () => openSharePanel((s.items ? s.items[0] : s.latest)?.key || prefix) } : null,
        prefix ? { key: 'export', mark: '·', label: c('exportSpace', 'Export this space'), count: '→', onClick: () => handleExport(prefix) } : null,
        { key: 'cart', mark: '·', label: c('toCart', 'Add to collection'), count: `+${s.count}`,
          onClick: () => (s.items ? addCartItems(s.items.map(memCartItem)) : keyPages.addSpaceToCart(s, addCartItems, memCartItem)) },
      ] },
      prefix ? { items: [{ key: 'delete', mark: '·', label: c('deleteSpace', 'Delete the space'), count: '…', onClick: () => deleteGroup(s.g, s.count) }] } : null,
    ],
  };
  const sorts = [['updated', c('sortUpdated', 'by change')], ['alpha', c('sortAlpha', 'alphabetical')], ['size', c('sortSize', 'largest first')]];
  return renderPage(ctx, { id: 'space', crumbs: [{ label: s.label }], title: s.label, sub, doors, rail, children: html`
    ${showMemForm ? html`<${SettingBox} label=${c('newEntry', '+ New entry')} irreversible><${MemoryForm} onSave=${handleCreateMemory} onOpen=${ctx.openEdit} onCancel=${() => setShowMemForm(false)} groups=${groups} /><//>` : null}
    ${sharePanelFor ? html`<${SettingBox} label=${c('shareGroup', 'Share with a group')}>
      ${groups.length === 0 ? html`<${Note} kind="hint">${t('profile.memory.shNoGroups') || 'No sharing groups yet.'}<//>` : html`
        <${Fields}>
          <${TextField} label=${t('profile.access.shPattern') || 'Pattern'} help="memory.key_pattern" value=${sharePattern} onInput=${setSharePattern} />
          <${Select} label=${t('profile.memory.shPickGroup') || 'Group'} value=${shareGroupId} onChange=${setShareGroupId} options=${groups.map(g => [g.id, g.name])} />
          <${FormActions}>
            <${Loud} onClick=${submitShare}>${t('profile.access.shCreate') || 'Share'}<//>
            <${Action} small soft onClick=${() => setSharePanelFor(null)}>${t('profile.access.shCancel') || 'Cancel'}<//>
          <//>
        <//>`}
    <//>` : null}
    <${List} cols="name-size-when-mark-doors" keepCols head=${[c('colKey', 'Key'), c('colSize', 'Size'), c('colChanged', 'Changed'), c('colVisibility', 'Visibility'), '']}>
      ${items.map(m => html`
        <${ListRow} key=${m.key}>
          <${Name} asKey onOpen=${() => pickView({ kind: 'record', key: m.key })} tag=${sharedWith(m.key).length ? (t('profile.memory.shSharedBadge') || 'shared') : null}>${displayRemainder(m.key, s.g)}<//>
          <${Cell} meta>${formatBytes(m.bytes)}<//>
          <${When}>${formatRelativeTime(m.updated_at || m.created_at)}<//>
          <${Cell} line>${visMark(m.visibility)}<//>
          <${Doors}><${Action} small row onClick=${() => pickView({ kind: 'record', key: m.key })}>${c('open', 'Open')}<//><//>
        <//>`)}
    <//>
    ${pageState}
    ${pageMore}
    <${Space} above="medium"><${Tabs} value=${spaceSort} onSelect=${(k) => setSpaceSort(k)} items=${sorts.map(([value, label]) => ({ value, label }))} /><//>` });
}

/* ── A record as a page ────────────────────────────────────────────────────────────────────── */
function renderRecord(ctx, key) {
  const { memories, showRaw, setShowRaw, valueCopyText, valueOf, openEdit, handleQuickVis, editingMemTags, setEditingMemTags, handleUpdateMemoryTags, sharesCovering, revokeCoveringShare, openSharePanel, inCart, memCartItem, toggleCartItem, fedConsents, handleShareToFederation, handleStopSharing, togglingFed, session, doPull, doPush, handleDeleteMemory, showToast, NODE_URL, pickView, fullList, keyPages } = ctx;
  // The record's row: from the whole list, the search, or what the pages have read (key-pages.js),
  // which reads it by its key when nothing else had it.
  const known = fullList ? null : keyPages?.knownRow(key);
  const m = (memories || []).find(x => x.key === key) || (ctx.searchResults || []).find(x => x.key === key) || (known && !known.missing ? known : null);
  const g = groupOfKey(key);
  const space = storeOf(ctx).cls.spaces.get(g.id);
  const crumbs = [{ label: space ? space.label : g.id, go: () => pickView({ kind: 'space', id: g.id }) }, { label: displayRemainder(key, g) }];
  if (!m && !fullList && !known) return renderPage(ctx, { id: 'record', crumbs, title: key, children: html`<${Note} kind="loading" />` });
  if (!m) return renderPage(ctx, { id: 'record', crumbs, title: key, children: html`<${Note} kind="quiet">${t('profile.memory.empty') || 'Not found.'}<//>` });
  const v = valueOf(m);
  const owner = m.owner_gaii || ctx.currentGhii();
  const url = `${NODE_URL}/v1/memory/${encodeURIComponent(owner)}/${encodeURIComponent(key)}`;
  const covering = sharesCovering(key);
  const doors = html`
    ${v !== undefined ? html`<${Action} small soft copy=${valueCopyText(m)} onCopied=${() => showToast(t('profile.memory.valueCopied') || 'Value copied')}>${t('profile.memory.copyValue') || 'Copy value'}<//>` : null}
    <${Action} small soft copy=${url} onCopied=${() => showToast(t('profile.files.urlCopied') || 'URL copied')}>${t('common.copyUrl') || 'Copy URL'}<//>
    <${Action} small onClick=${() => openEdit(key)}>${t('profile.memory.editBtn') || 'Edit'}<//>`;
  // The record's own settings stand in the side column, over its rail.
  const aside = html`
    <${Choice} label=${c('visibility', 'Visibility')} help="memory.visibility"
      value=${m.visibility || 'private'} onChange=${(x) => handleQuickVis(m, x)}
      options=${VIS_OPTIONS.filter(x => x !== 'group').map(x => [x, t('knowledge.visibility.' + x) || x])} />
    <${Field} label=${c('tags', 'Tags')} group>
      ${editingMemTags === key ? html`<${TagEditor} tags=${m.tags || []} onSave=${(tags) => { handleUpdateMemoryTags(key, tags, m.version); setEditingMemTags(null); }} />`
        : html`<${Row} wrap above="tight">
            ${(m.tags || []).map(tag => html`<${Mark} key=${tag} tone="dim">${tag}<//>`)}
            <${Action} small soft onClick=${() => setEditingMemTags(key)}>${t('tags.editTags') || 'Edit tags'}<//>
          <//>`}
    <//>
    ${covering.length ? html`<${Field} label=${c('share', 'key-space share')} group>
      <${List} cols="key-doors" keepCols>${covering.map(sh => html`
        <${ListRow} key=${sh.id}>
          <${Name} asKey meta=${' → ' + (sh.group?.name || sh.group_id)}>${sh.key_pattern}<//>
          <${Doors}><${Action} small row soft onClick=${() => revokeCoveringShare(sh)}>${t('profile.memory.shRevoke') || 'Stop sharing'}<//><//>
        <//>`)}<//>
    <//>` : null}`;
  const inIt = inCart(memCartItem(m));
  const rail = {
    groups: [
      { label: c('thisRecord', 'This record'), items: [{ back: true, key: 'space', label: space ? space.label : g.id, onClick: () => pickView({ kind: 'space', id: g.id }) }] },
      { items: [
        { key: 'cart', mark: '·', label: inIt ? (t('profile.memory.cartRemove') || 'Remove from collection') : c('toCart', 'Add to collection'), count: inIt ? '✓' : '+', onClick: () => toggleCartItem(memCartItem(m)) },
        { key: 'share', mark: '·', label: c('shareGroup', 'Share with a group'), count: '→', onClick: () => { openSharePanel(key); pickView({ kind: 'space', id: g.id }); } },
        fedConsents[key]
          ? { key: 'fed', mark: '·', label: t('profile.memory.stopSharing') || 'Stop federation sharing', count: '→', disabled: togglingFed === key, onClick: () => handleStopSharing(key) }
          : { key: 'fed', mark: '·', label: c('federate', 'Share to the federation'), count: '→', disabled: togglingFed === key, onClick: () => handleShareToFederation(key) },
        session?.federated ? { key: 'pull', mark: '↓', label: t('profile.memory.pullFromHome'), onClick: () => doPull(key) } : null,
        session?.federated ? { key: 'push', mark: '↑', label: t('profile.memory.pushToHome'), onClick: () => doPush(key) } : null,
      ] },
      { items: [{ key: 'delete', mark: '·', label: t('profile.memory.deleteBtn') || 'Delete', count: '…', onClick: () => handleDeleteMemory(key) }] },
    ],
  };
  return renderPage(ctx, { id: 'record', crumbs, title: key, doors, rail, aside, children: html`
    <${Row} gap="large" wrap above="small">
      ${m.created_at ? html`<${Note} kind="meta" inline mono>${c('created', 'created')} ${day(m.created_at)}<//>` : null}
      ${m.updated_at ? html`<${Note} kind="meta" inline mono>${c('changed', 'changed')} ${formatRelativeTime(m.updated_at)}${agentOf(m.owner_gaii) ? ' · ' + agentOf(m.owner_gaii) : ''}<//>` : null}
      ${m.version != null ? html`<${Note} kind="meta" inline mono>${c('version', 'version {n}').replace('{n}', String(m.version))}<//>` : null}
      ${typeof m.bytes === 'number' ? html`<${Note} kind="meta" inline mono>${formatBytes(m.bytes)}<//>` : null}
      ${visMark(m.visibility)}
    <//>
    <${Split} heavy above="large" pad="large">
      <${StoredValue} value=${ctx.valueOf(m)} name=${m.key} raw=${showRaw} loadingLabel=${t('profile.memory.loadingValue') || 'Loading value…'} />
      ${v !== undefined ? html`<${FormActions}><${Action} small soft onClick=${() => setShowRaw(r => !r)}>${showRaw ? c('showPretty', 'Show readable') : c('showRaw', 'Show raw')}<//><//>` : null}
    <//>` });
}

/* ── The other pages: the old list, discovery, remote nodes, the collection, export/import ── */
function renderOther(ctx, id) {
  const { cart, cartOrgs, removeCartItem, clearCart, NODE_URL, showToast, memArchived, setMemArchived, fullLoaded, loadFullContents, handleExport, importing, triggerImport, importMode, setImportMode, importFileRef, handleImportFile } = ctx;
  const page = PAGES.find(p => p[0] === id) || PAGES[0];
  const title = c(page[1], page[2]);
  let body = null, doors = null;
  if (id === 'all' || id === 'archived') {
    // Active and Archived choose what the key list shows: two fold tabs, the shown one pressed.
    doors = html`
      <${Tab} tone="fold" on=${!memArchived} pressed=${!memArchived} onClick=${() => setMemArchived(false)}>${t('profile.memory.viewActive') || 'Active'}<//>
      <${Tab} tone="fold" on=${memArchived} pressed=${memArchived} onClick=${() => setMemArchived(true)}>${t('profile.memory.viewArchived') || 'Archived'}<//>`;
    body = renderEntries(ctx);
  } else if (id === 'discover' || id === 'remote') {
    body = renderBrowsePanel(ctx);
  } else if (id === 'deleted') {
    body = html`<${DeletedPage} agents=${ctx.agents} systemSpaces=${[...SYSTEM_SPACES]} onRestore=${ctx.restoreDeleted} />`;
  } else if (id === 'cart') {
    body = cart.length ? html`<${CartTray} cart=${cart} nodeUrl=${NODE_URL} orgs=${cartOrgs} onRemove=${removeCartItem} onClear=${clearCart} showToast=${showToast} />` : html`<${Note} kind="hint">${c('cartEmpty', 'The collection is empty. Add records and files to it from their pages, then export them as a list, a ZIP or a workspace source.')}<//>`;
  } else if (id === 'tools') {
    body = html`
      <${Fields}>
        <${SettingBox} label=${t('profile.memory.exportBtn') || 'Export'} irreversible>
          <${Note} kind="hint">${c('exportHint', 'A JSON backup of every key in this memory (the selected agent’s, if one is chosen). A key space can be exported alone from its own page.')}<//>
          <${FormActions}><${Loud} onClick=${() => handleExport()}>${t('profile.memory.exportBtn') || 'Export'}<//><//>
        <//>
        <${SettingBox} label=${t('profile.memory.importBtn') || 'Import'} irreversible>
          <${Note} kind="hint">${c('importHint', 'A JSON backup made here or by an agent. Choose first what happens when a key already exists.')}<//>
          <${FormActions}>
            <${Choice} value=${importMode} onChange=${setImportMode} options=${['skip', 'overwrite', 'rename'].map(mode => [mode, t('profile.memory.importMode.' + mode) || mode])} />
            <${HelpTip} term="memory.importMode" label=${t('profile.memory.importModeLabel')} />
            <${Loud} control disabled=${importing} onClick=${triggerImport}>${importing ? '…' : (t('profile.memory.importBtn') || 'Import')}<//>
          <//>
          <${FileDrop} hidden accept="application/json,.json" inputRef=${importFileRef} onChange=${handleImportFile} />
        <//>
        ${!fullLoaded ? html`<${SettingBox} label=${t('profile.memory.loadContents') || 'Load all contents'}>
          <${Note} kind="hint">${c('loadAllHint', 'The list contains only keys and sizes; loading every value lets the filter on the All-as-keys page search inside them. Costs one large read.')}<//>
          <${FormActions}><${Action} small onClick=${loadFullContents}>${t('profile.memory.loadContents') || 'Load all contents'}<//><//>
        <//>` : null}
      <//>`;
  }
  return renderPage(ctx, { id, crumbs: [{ label: title }], title, doors, children: body });
}

export function renderMemoryView(ctx) {
  const { view } = ctx;
  if (view.kind === 'space') return renderSpace(ctx, view.id);
  if (view.kind === 'record') return renderRecord(ctx, view.key);
  if (view.kind === 'page') return renderOther(ctx, view.id);
  return renderCover(ctx);
}
