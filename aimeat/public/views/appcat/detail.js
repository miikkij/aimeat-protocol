/**
 * @file public/views/appcat/detail.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description appcat's app detail view (features F57–F69, F122–F124): a layer over the whole
 *   window (components/Overlay.js) with the toolbar (close, the app's icon and name, the ✏️ into the
 *   About editor), the body that alone scrolls, and in it the back link, the masthead, the band and
 *   then the sections, each a chapter with its number over its slab ("03 / 19"), beside the
 *   "On this page" rail that lights the section being read (detail-rail.js). Escape closes it when no
 *   dialog and no app viewer is open (F122, F170); closing forgets the open app and any AI proposal.
 *
 *   The sections are files of their own, /views/appcat/sections/<id>.js, each exporting
 *   `meta = { id, title: '<i18n key of its headline>', show: (d) => boolean }` (optional `doors(d)`:
 *   the doors that stand on the slab, as About's Edit) and a default component `({ d })` that draws
 *   the body only. They are loaded by a lazy import in the order of F65 and a section whose file is
 *   not there yet is skipped; one that throws draws nothing and the rest stand (the console says why).
 *
 *   `d`, the context every section receives:
 *   - app (the listing row), manifest (its manifest, {} without), owner (the owner the node's calls
 *     use, F352), rowOwner (the row's own owner), filename, ref ("owner/filename" of the row), me,
 *     isOwn, isOwnPublished, published (a row exists), lang ('en' | 'fi' | 'es'), meta (name,
 *     description, descriptions, icon, tags, category, usesCortex, forkedFrom: the manifest with what
 *     About saved this page session, F316);
 *   - reload() reads the listing again; notice(text, kind); scrollTo(sectionId) brings a section up;
 *     openDialog(name, props); close() closes the detail; html() resolves to the app's bytes as text:
 *     the published bytes, or the saved working copy when there is one (the bytes the old page held);
 *   - version (the newest version number, adopted from the versions list), setVersion(n),
 *     versionsTick (changes after a publish, so the versions list reads again), bumpVersions();
 *   - work: the working-copy state (detail-state.js: hasWork, savedAt, proposal, checkpoints, ckBusy,
 *     ai, b64, bytes), and its acts are imported from /views/appcat/detail-state.js;
 *   - aboutEditing, editAbout(on); launch() (the published app in a new tab), openDraft() (the saved
 *     draft on its real address); shotUrl (the node's screenshot, cache-busted per open);
 *   - legal (the node's legal state of an own published app, null until read) and legalLoaded(data),
 *     which a Legal section calls after its own read or save so the masthead chip follows (F331);
 *   - isFavourite(ref).
 * @structure Detail({ app, onClose }) · SECTION_IDS
 * @usage html`<${Detail} app=${cat.detail} onClose=${closeDetail} />`
 * @version-history
 *   2026-12-26 — In the new view (js/home-view.js) the layer starts with focus-detail.js: the name, who
 *     can open the app, Share, Open, the wish box and one line of links. The page as it was stands
 *     under it, unchanged, once the person presses a link there or the address names a section. The
 *     current view and a visitor see no difference (Jouni, 2026-12-26).
 *   2026-12-20 — The section "Roles in Central services" (sections/msc-roles.js), after Organisation:
 *     what each person may do in the Central services the app calls, for its owner and organism managers.
 *   2026-12-15 — The section "Microservices Central" (sections/msc.js), after "Application data": the
 *     applications the app shows from a Central, read from its data map; no section without them.
 *   2026-12-20 — The section "Errors" (sections/errors.js), where the owner's app's notice of a new
 *     error opens the detail (`?section=errors`).
 *   2026-12-12 — The section "Feedback" (sections/feedback.js), and `?section=<id>` opens the detail at
 *     that section.
 *   2026-12-08 — The sections "Application data" (sections/appdata.js) and "Organisation"
 *     (sections/organism.js), app space phase 4.
 *   2026-12-04 — The section "Parts" (sections/parts.js), after "What it needs" on the owner's own
 *     app: the parts the app holds a copy of, the parts taken out of it, and its sign.
 *   2026-12-02 — The section "What the law asks" (sections/compliance.js) first on the owner's own
 *     app: the detail reads GET .../compliance once, as d.compliance, for the section, the masthead
 *     chip and the rail's marks, and again on the `apps` and `compliance` change events.
 *   2026-12-01 — The section "Own addresses" (domains): the app on a domain its owner holds.
 *   2026-11-28 — On somebody else's app (a visitor, not a builder) the group "What this is" comes
 *     first and the group with the actions after it, so the page opens on what the app is.
 *   2026-11-28 — shotUrl is empty for an app whose listing row says it has no screenshot
 *     (has_screenshot false), so the page no longer asks for a picture that answers 404.
 *   2026-11-27 — The section "Members" (sections/members.js).
 *   2026-11-22 — Under 1100px, where the side rail is hidden, the same rail stands as one closed row
 *     after the band and before the sections (railFold, as on the Settings pages). Before, a narrow
 *     window showed no section menu at all.
 *   2026-11-06 — meta carries the owner's text about the app (manifest.about) for the About section
 *     (TARGET-093).
 *   2026-11-01 — The section "People registered without an account" after the builders (sections/people.js; WP9d).
 *   2026-10-31 — shotUrl takes the listing's screenshot address when it carries a screenshot grant: the
 *     screenshot of an app that opens for fewer people follows who may open it (secaudit2026oct31w2 round 10, W2-12).
 *   v1.8.0 — 2026-10-29 — The section "Structure" after About (sections/structure.js): how many of the
 *     app's steps are done and the way to its structure page.
 *   v1.7.0 — 2026-10-28 — The section "EU AI Act questions" after the AI labels (sections/aiact.js),
 *     where the owner of an app that uses AI answers the node's questions with a reason each.
 *   v1.6.0 — 2026-10-25 — The section "Open to the internet" after Manage (sections/internet.js), on a
 *     node that shows its content to its own accounts only.
 *   v1.5.0 — 2026-10-18 — The pencil into the About editor is the owner's only, and the back link names
 *     the view the app belongs to (Your apps, Building for others, Community): a visitor saw "← Your
 *     apps" and an edit pencil on somebody else's app. The view starts under the site's top bar
 *     (Overlay belowBar), so LOGOUT and SIGN IN stay in reach while it is open.
 *   v1.4.0 — 2026-10-04 — The sections stand in five groups (detail-groups.js): the page follows their
 *     order, the rail names each group, a section's chapter line names its group, a section that
 *     fixes something the app lacks is drawn as a notice in the rail with the reason as its title,
 *     and every group shows all its sections (Jouni: nothing is hidden).
 *     The design spec and the roadmap also show to a person building somebody else's app (d.isBuilder).
 *   v1.3.0 — 2026-10-04 — Three sections from Settings > Apps, so everything about building one app
 *     is on that app's page: the design spec after About, the roadmap after Versions, who else may
 *     build it after Manage (wish-appcatin-sovellussivulle-design-spec-roadmap-rakentajat-ja-l).
 *   v1.2.0 — 2026-09-27 — The sections' files are named literally (SECTION_LOADERS), so the
 *     catalogue's build follows them.
 *   v1.1.0 — 2026-09-27 — Parity pass: the toolbar's icon, pencil and the back link are Overlay options
 *     (glyph, onEdit, back); the layer reads at the browser's line height (normalLeading) with the
 *     catalogue's small words (smallWords); the rail in the ink tone (light in the dark theme, as
 *     .dtl-rail); d.scrollTo puts a section's top on the body's top (the legal chip's scrollIntoView).
 *   v1.0.0 — 2026-09-27 — The detail view (appcat detail builder A): the old catalogue's #detail-view,
 *     renderDetailView's frame and head, and detail-rail.js on the component library.
 *   v0.1.0 — 2026-09-27 — The contract (the detail's builder fills it in).
 */
import { h } from 'preact';
import { useEffect, useErrorBoundary, useRef, useState } from 'preact/hooks';
import htm from 'htm';
import { Overlay } from '/components/Overlay.js';
import { Rail } from '/components/Rail.js';
import { railFold } from '/components/SettingsPage.js';
import { Section } from '/components/Section.js';
import { apiGet } from '/js/api.js';
import { getSession } from '/js/services/auth.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { x, lang } from '/views/appcat/i18n.js';
import { useCatalog, closeDetail, notice, reloadCatalog, appRef } from '/views/appcat/store.js';
import { openDialog, anyDialogOpen } from '/views/appcat/dialogs/host.js';
import { openPublished, appUrl, sameOwner } from '/views/appcat/dialogs/app-io.js';
import { isViewerOpen } from '/views/appcat/viewer.js';
import { b64ToText } from '/views/appcat/workcopy.js';
import { useDetailState, openApp, serverOwner, whenBytes, sessionEdit, setVersion, bumpVersions, setAboutEditing, discardProposal, openStagingPreview } from '/views/appcat/detail-state.js';
import { useDetailRail } from '/views/appcat/detail-rail.js';
import { DetailHead, DetailBand } from '/views/appcat/detail-head.js';
import { GROUPS, SECTION_IDS as GROUPED_IDS, attentionOf } from '/views/appcat/detail-groups.js';
import { kunto } from '/views/appcat/model.js';
import { useHomeView } from '/js/home-view.js';
import { Stack } from '/components/Layout.js';
import { FocusStart } from './focus-detail.js';

const html = htm.bind(h);

/** The sections in page order: the groups of detail-groups.js, one after another. */
export const SECTION_IDS = GROUPED_IDS;

/**
 * Each section's file, named literally so the catalogue's build (and a reader) can follow it; loaded
 * lazily the first time a detail opens.
 */
const SECTION_LOADERS = {
  work: () => import('/views/appcat/sections/work.js'),
  ai: () => import('/views/appcat/sections/ai.js'),
  about: () => import('/views/appcat/sections/about.js'),
  spec: () => import('/views/appcat/sections/spec.js'),
  structure: () => import('/views/appcat/sections/structure.js'),
  datamap: () => import('/views/appcat/sections/datamap.js'),
  appdata: () => import('/views/appcat/sections/appdata.js'),
  msc: () => import('/views/appcat/sections/msc.js'),
  organism: () => import('/views/appcat/sections/organism.js'),
  mscRoles: () => import('/views/appcat/sections/msc-roles.js'),
  needs: () => import('/views/appcat/sections/needs.js'),
  parts: () => import('/views/appcat/sections/parts.js'),
  history: () => import('/views/appcat/sections/history.js'),
  versions: () => import('/views/appcat/sections/versions.js'),
  roadmap: () => import('/views/appcat/sections/roadmap.js'),
  feedback: () => import('/views/appcat/sections/feedback.js'),
  errors: () => import('/views/appcat/sections/errors.js'),
  visitors: () => import('/views/appcat/sections/visitors.js'),
  manage: () => import('/views/appcat/sections/manage.js'),
  internet: () => import('/views/appcat/sections/internet.js'),
  domains: () => import('/views/appcat/sections/domains.js'),
  compliance: () => import('/views/appcat/sections/compliance.js'),
  builders: () => import('/views/appcat/sections/builders.js'),
  members: () => import('/views/appcat/sections/members.js'),
  people: () => import('/views/appcat/sections/people.js'),
  skills: () => import('/views/appcat/sections/skills.js'),
  search: () => import('/views/appcat/sections/search.js'),
  marks: () => import('/views/appcat/sections/marks.js'),
  aiact: () => import('/views/appcat/sections/aiact.js'),
  legal: () => import('/views/appcat/sections/legal.js'),
  audit: () => import('/views/appcat/sections/audit.js'),
  promote: () => import('/views/appcat/sections/promote.js'),
  odps: () => import('/views/appcat/sections/odps.js'),
  monetize: () => import('/views/appcat/sections/monetize.js'),
  cost: () => import('/views/appcat/sections/cost.js'),
  agents: () => import('/views/appcat/sections/agents.js'),
  actions: () => import('/views/appcat/sections/actions.js'),
};

/** id → the section's module, or null once its file was not there. Loaded once per page. */
const modules = {};
let loading = null;
function loadSections() {
  if (!loading) {
    loading = Promise.all(SECTION_IDS.map((id) => SECTION_LOADERS[id]().then(
      (mod) => { modules[id] = mod && mod.meta && mod.default ? mod : null; },
      (err) => { modules[id] = null; console.warn(`[appcat] detail section "${id}" is not there yet`, err); },
    )));
  }
  return loading;
}

const DOM_ID = (id) => 'appcat-sec-' + id;
/** Where the full page starts under the new view's start; a place to scroll to, never a section's id. */
const FULL = 'full-page';
const two = (n) => (n < 10 ? '0' : '') + n;

/** A section that throws draws nothing; the rest of the detail stands. */
function Guard({ id, children }) {
  const [error] = useErrorBoundary((err) => console.warn(`[appcat] detail section "${id}" failed`, err));
  return error ? null : children;
}

/** Whether a section shows for this app; a `show` that throws counts as no. */
function shows(mod, d) {
  try { return !!mod.meta.show(d); } catch (err) { console.warn(`[appcat] detail section "${mod.meta.id}" show()`, err); return false; }
}

/** The detail view, drawn while an app is open. */
export function Detail({ app, onClose }) {
  const cat = useCatalog();
  const given = app || cat.detail;
  if (!given) return null;
  return html`<${DetailView} given=${given} onClose=${onClose || closeDetail} />`;
}

/** The section a link opens the detail at (`?section=feedback`), or null. */
const namedSection = () => (typeof location !== 'undefined' ? new URLSearchParams(location.search).get('section') : null);

/** The working-copy state before an app's own has been opened (one render, while openApp runs). */
const BLANK = { ref: '', owner: '', b64: null, bytes: 'loading', hasWork: false, savedAt: null, proposal: null, proposalNote: '',
  checkpoints: null, ckBusy: false, ai: null, aboutEditing: false, versionsTick: 0, shotAt: 0, version: 0 };

function DetailView({ given, onClose }) {
  const cat = useCatalog();
  const state = useDetailState();
  const me = cat.me || getSession()?.owner || null;
  // The row as the listing has it now (a reload after a save brings new words), else the one given.
  const ref = appRef(given);
  const row = (cat.all || []).find((r) => appRef(r) === ref) || given;
  const opened = state.ref === ref;
  const work = opened ? state : BLANK;
  const [, setLoaded] = useState(0);
  const [legal, setLegal] = useState(null);
  const bodyRef = useRef(null);
  const scrollRef = useRef(null);
  // The new view starts with a page of its own (focus-detail.js), and the full page stands under it
  // for the app named here: once the person opens it, or when the address names a section.
  const focus = useHomeView(me) === 'focus';
  const [fullFor, setFullFor] = useState(() => (namedSection() ? ref : ''));
  const full = !focus || fullFor === ref;

  useEffect(() => { loadSections().then(() => setLoaded((n) => n + 1)); }, []);
  // Opening an app: its bytes, working copy, checkpoints and AI key, and the listing read again (F115).
  // Keyed on the app and the person, not on the row object: a listing read again brings a new row
  // for the same app, and that must not reload its bytes or drop a proposal.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { openApp(row, me); }, [ref, me]);
  useEffect(() => { reloadCatalog(); }, [ref]);
  // Closing forgets the app and any AI proposal (F122).
  useEffect(() => () => { discardProposal(); openApp(null, null); }, []);

  const isOwn = sameOwner(row.owner, me);
  const isOwnPublished = !!(isOwn && me && row);
  const owner = opened ? work.owner : serverOwner(row.owner, me);

  // The legal state of an own published app, for the masthead chip (F61, F331).
  const filename = row.filename;
  useEffect(() => {
    setLegal(null);
    if (!isOwnPublished) return undefined;
    let live = true;
    apiGet(appUrl(owner, filename, 'legal'))
      .then((j) => { if (live) setLegal((j && j.data) || null); })
      .catch((err) => { console.warn('[appcat] the legal state could not be read', err); });
    return () => { live = false; };
  }, [owner, filename, isOwnPublished]);

  // What the law still asks of an own published app: the first section, the masthead chip and the
  // rail's marks read it. Read again when the app, its legal pages, its data map or a compliance
  // document changes.
  const [compliance, setCompliance] = useState(null);
  const [complianceError, setComplianceError] = useState('');
  useEffect(() => {
    setCompliance(null);
    setComplianceError('');
    if (!isOwnPublished) return undefined;
    let live = true;
    const load = () => apiGet(appUrl(owner, filename, 'compliance'))
      .then((j) => { if (live) { setCompliance((j && j.data) || null); setComplianceError(''); } })
      .catch((err) => {
        console.warn('[appcat] what the law asks of the app could not be read', err);
        if (live) setComplianceError(x('compliance.failed'));
      });
    load();
    const off = onLiveUpdate(['apps', 'compliance'], load);
    return () => { live = false; off(); };
  }, [owner, filename, isOwnPublished]);

  // Escape closes the detail when nothing above it is open (F122, F170).
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented || anyDialogOpen() || isViewerOpen()) return;
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const manifest = row.manifest || {};
  const edits = sessionEdit(ref) || {};
  const meta = {
    name: edits.name ?? manifest.name ?? row.filename.replace(/\.html?$/i, ''),
    description: edits.description ?? manifest.description ?? '',
    descriptions: edits.descriptions ?? manifest.descriptions ?? null,
    icon: edits.icon || manifest.icon || '📝',
    tags: edits.tags ?? manifest.tags ?? [],
    category: manifest.category || 'utility',
    usesCortex: manifest.usesCortex || [],
    forkedFrom: manifest.forkedFrom || null,
    about: manifest.about || null,
  };

  const ids = [];
  // A person holding a development right on somebody else's app. The listed row of such an app is the
  // community's and carries no rung, so the building listing decides, not the row shown.
  const isBuilder = !isOwn && (given.dev_level != null || (cat.building || []).some((r) => appRef(r) === ref));
  const d = {
    app: row, manifest, owner, rowOwner: row.owner, filename: row.filename, ref, me, isOwn, isOwnPublished, isBuilder,
    published: true, lang: lang(), meta,
    reload: () => reloadCatalog(),
    notice: (text, kind) => notice(text, kind),
    // The section's top on the body's top, as the old legal chip's scrollIntoView (F331).
    scrollTo: (id) => scrollRef.current?.(DOM_ID(id), 0),
    openDialog,
    close: onClose,
    html: () => whenBytes().then((b64) => (b64 ? b64ToText(b64) : '')),
    version: opened ? work.version : (row.version_number || 1),
    setVersion, versionsTick: work.versionsTick, bumpVersions,
    work,
    aboutEditing: work.aboutEditing,
    editAbout: (on) => setAboutEditing(on),
    launch: () => openPublished(appUrl(row.owner, row.filename) + '?mode=inline', row),
    openDraft: () => openStagingPreview(owner, row.filename),
    // An app that opens for fewer people: the listing's address carries the screenshot grant (?shot=).
    // An app the listing says has no screenshot asks for none: the request answered 404 and left an
    // error in the console, and the masthead shows the app's icon either way.
    shotUrl: opened && owner && row.filename && row.has_screenshot !== false
      ? (String(row.screenshot_url || '').includes('?shot=') ? row.screenshot_url + '&t=' : appUrl(owner, row.filename, 'screenshot') + '?t=') + work.shotAt
      : '',
    legal,
    legalLoaded: (data) => setLegal(data || null),
    compliance,
    complianceError,
    isFavourite: (r) => !!(cat.favourites && cat.favourites.has && cat.favourites.has(r)),
  };
  // The groups with the sections that show for this app. For somebody else's app the first group holds
  // only the versions and the actions anybody may take, so it is named after the app, not after editing.
  const groupTitle = (g) => (g.id === 'edit' && !isOwn ? 'detail.groupApp' : g.title);
  const att = attentionOf(d, isOwn ? kunto(row, cat.skillsBound || new Set()) : null);
  // A visitor reads what the app is first: the first group holds only the source and the prompt
  // (Actions), which on another person's app come after the facts about it.
  const order = isOwn || isBuilder ? GROUPS : [...GROUPS.filter((g) => g.id === 'what'), ...GROUPS.filter((g) => g.id !== 'what')];
  const groups = order.map((g) => ({ ...g, mods: g.ids.map((id) => modules[id]).filter((mod) => mod && shows(mod, d)) }))
    .filter((g) => g.mods.length);
  const visible = groups.flatMap((g) => g.mods.map((mod) => ({ mod, group: g })));
  if (full) visible.forEach(({ mod }) => ids.push(DOM_ID(mod.meta.id)));
  const rail = useDetailRail(bodyRef, ids, ref);
  scrollRef.current = rail.scrollToId;
  // A link may open the detail at one section, `?section=feedback` (services/app/feedback-notice.ts):
  // brought up once it shows, and taken off the address so a reload does not jump again.
  const wantedSection = useRef(namedSection());
  useEffect(() => {
    const id = wantedSection.current;
    if (!id || !visible.some(({ mod }) => mod.meta.id === id)) return;
    wantedSection.current = null;
    // Brought up again as the sections above it load their own content and grow.
    for (const ms of [0, 700, 1600]) setTimeout(() => d.scrollTo(id), ms);
    const url = new URL(location.href);
    url.searchParams.delete('section');
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
  });
  const total = two(visible.length);
  // From the new view's start: `id` opens the full page at that section, '' opens and closes it.
  const openFull = (id) => {
    if (!id && full) { setFullFor(''); return; }
    setFullFor(ref);
    // Brought up again as the sections above it load their own content and grow.
    for (const ms of [0, 700, 1600]) setTimeout(() => d.scrollTo(id || FULL), ms);
  };

  let n = 0;
  const railGroups = groups.map((g) => ({
    label: x(groupTitle(g)),
    items: g.mods.map((mod) => {
      const i = n++;
      const why = att[mod.meta.id];
      return { key: mod.meta.id, mark: two(i + 1), label: x(mod.meta.title), notice: !!why, title: why ? why.join(' · ') : undefined,
        on: rail.current === i, onClick: () => rail.goTo(i) };
    }),
  }));
  const railData = { title: x('detail.railTitle'), tone: 'ink', groups: railGroups, count: visible.length };
  const railNode = html`<${Rail} ...${railData} />`;

  // The toolbar (F57, F124): the icon, the name, and the pencil into the About editor while it is shut.
  // The rail's column stays while the full page is closed, so opening it moves nothing under the reader.
  // In the new view an address that names no list has the first page under this layer (appcat.js).
  const fromStart = focus && !/[?&](view|q|filter)=/.test(location.search);
  return html`<${Overlay} normalLeading smallWords belowBar label=${meta.name} glyph=${meta.icon} title=${meta.name}
      onEdit=${work.aboutEditing || !isOwn ? null : () => { setAboutEditing(true); if (focus) openFull('about'); }} editLabel=${x('detail.editDetails')}
      back=${{ label: '← ' + x(fromStart ? 'focus.view' : isOwn ? 'view.library' : isBuilder ? 'view.building' : 'view.community'), onClick: onClose }} onClose=${onClose}
      closeLabel=${x('common.close')} rail=${full ? railNode : html`<${Stack} />`} bodyRef=${bodyRef}>
    ${focus ? html`<${FocusStart} key=${ref} d=${d} shown=${visible.map(({ mod }) => mod.meta.id)} open=${full} onOpen=${openFull} />` : null}
    ${focus && full ? html`<${Stack} id=${DOM_ID(FULL)} above="section" />` : null}
    ${full ? html`<${DetailHead} d=${d} /><${DetailBand} d=${d} />` : null}
    ${full && visible.length ? railFold([railData]) : null}
    ${full && visible.map(({ mod, group }, i) => {
      const Body = mod.default;
      const doors = typeof mod.meta.doors === 'function' ? mod.meta.doors(d) : null;
      return html`<${Section} key=${ref + ':' + mod.meta.id} id=${DOM_ID(mod.meta.id)} first=${i === 0}
          chapter=${x(groupTitle(group)) + ' · ' + two(i + 1) + ' / ' + total} title=${x(mod.meta.title)} doors=${doors}>
        <${Guard} id=${mod.meta.id}><${Body} d=${d} /><//>
      <//>`;
    })}
  <//>`;
}

export default Detail;
