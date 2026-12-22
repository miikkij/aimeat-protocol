/**
 * @file memory-tab.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Profile tab for memory entries and file management — CRUD, search,
 *   visibility cycling, tag editing, sharing rules, and file upload with drag-and-drop.
 * @version-history
 *   v3.8.5 -- 2026-12-22 -- In an agent's view a save, a visibility or tag change, a delete and the bulk acts
 *     name that agent (shownAgent). With the same key at the owner they changed the owner's record.
 *   v3.8.4 -- 2026-12-22 -- "+ New entry" does not replace a stored entry of the same name without a word:
 *     the form asks (memory-tab/entry-exists.js). The new entry goes to the memory that is shown; made in
 *     an agent's view, it went to the owner's own.
 *   v3.8.3 -- 2026-12-22 -- Edit opens on one read of the record (openEdit), and an open record's value is
 *     read again when its version changes (memory-tab/record-values.js). The dialog took the first value
 *     read and the row's newest version, so a second save wrote the old text over the new one, and a
 *     change an agent made while the page was open was lost the same way.
 *   v3.8.2 -- 2026-12-22 -- Every write says a refusal (refusalOf, took). A save, a delete, a visibility or a
 *     tag change the server refused threw past the page: nothing was said, and the console had the error.
 *     The edit dialog stays open with the typed text and shows the refusal itself.
 *   v3.8.1 -- 2026-11-27 -- `memFolds`, `toggleMemFold`, `openMemFold` in the ctx: the cover's closed rows.
 *   v3.8.0 -- 2026-11-27 -- The cover's records are named by title: useSpaceTitles
 *     (memory-tab/space-titles.js) reads the value of each drawn row's newest record once per version
 *     when it is small, and ctx.titleFor gives the cover the title.
 *   v3.7.0 — 2026-11-10 — Files a page at a time from the server: the mount asks for the first 12
 *     (files_limit, the content text files left out), "show more" reads 50 more (loadMoreFiles), and
 *     a change reads again as many as are shown (loadFiles).
 *   v3.6.0 — 2026-11-10 — Key spaces, paged (Jouni's choice): the mount reads the cover's summary
 *     (GET /v1/memory/tab?summary=true), a key space its keys a page at a time and a record its own row
 *     (memory-tab/key-pages.js); the whole list is read once All as keys, Archived, one agent, every
 *     stale key or every value is asked for (fullList, loadFull), and a live update reads only what
 *     is open. 6.4 MB on every mount and every live update at a heavy account's size before.
 *   v3.5.1 — 2026-11-05 — handleQuickVis no longer opens the edit form for 'group': that form has no group
 *     picker since v1.1.0 of memory-tab/components.js, so saving it stored a group record with no group.
 *   v3.5.0 — 2026-10-30 — The upload passes on the store the person picked (wish-useampi-tiedostos-il-yksi-oletus-ja-tallentaja-voi-valita-s-).
 *   v3.4.0 — 2026-10-21 — The Files list and its count leave out contentclass-text/ files (userFiles).
 *   v3.3.0 — 2026-10-16 — A failed load of the records or the files is drawn as one (the could-not-load
 *     note with Retry, through memFailed / filesFailed in the render context), never as "Nothing here
 *     yet"; changing the agent or the archived view starts the list from loading (QA audit F6-05).
 *   v3.2.0 — 2026-09-26 — The federated session's note is the Note component (the attention note, as
 *     the branch drew it) with the space under it; the tab writes no class (page group G3).
 *   v3.1.0 — 2026-09-25 — A note that asks you to look or act is the Attention note (.poster-aside, its small cut; solid for an act that cannot be undone, the waiting tone while an agent onboards) (Jouni's decision "Attention note", a unification).
 *   v3.0.0 — 2026-08-29 — The poster face (design canvas "AIMEAT Muistin sivu", direction A). The render
 *     is one call into memory-tab/cover.js: the cover (the store in four parts, what has happened,
 *     what is stale, who else sees), a key space and a record as pages, and the old list, discovery,
 *     remote nodes, the collection and export/import as pages from the rail. The two tab rows and
 *     the Entries/Files split are gone; every handler and every loader is unchanged.
 *   v2.9.0 — 2026-08-11 — Key-space sharing (./memory-tab/sharing.js): rows show which of them a
 *     group can read and offer "share this key space"; the visibility menus dropped "group".
 *   v2.8.0 — 2026-07-31 — File upload goes through the PRESIGNED path (mint URL, raw PUT) instead of
 *     base64-in-JSON, which capped uploads at ~3.7 MB with a bare 413 regardless of the node's
 *     configured 50 MB. Upload failures now surface their reason instead of "Upload failed".
 *   v2.7.0 — 2026-07-13 — Split into ./memory-tab/ sibling modules (max-file-lines): pure helpers
 *     (helpers.js, file-helpers.js), standalone sub-components (components.js), and the entries /
 *     files / browse render functions (entries-view.js, files-view.js, browse-view.js) which receive
 *     the component's state + handlers via a shared ctx object. Pure extraction — no behavior change.
 *   v2.6.0 — 2026-07-03 — Collection cart: gather memory entries + files (per-row 🛒 toggles, bulk
 *     "add to collection", localStorage-persisted per owner) into a tray that exports three ways —
 *     a copyable/downloadable URL list, a ZIP bundle (POST /v1/memory/bundle), or attaching the items
 *     as pointer Sources on an organism workspace (reusing saveWorkspaceSources).
 *   v2.5.0 — 2026-07-03 — Files discoverability + preview: (1) a name/tag/type search box in the
 *     Files sub-tab (client-side over the loaded list); (2) a universal in-browser preview modal
 *     (image/pdf/video/audio/text) — blob-fetched so PRIVATE files preview too, with an "Open in
 *     new tab" that uses the shareable /v1/pub URL for public files and a transient object URL for
 *     private ones; the image thumbnail is click-to-preview. (3) Thumbnail/preview/download now
 *     fetch via the owner_gaii-aware URL (fileBytesUrl: /v1/pub for public files, auth route for
 *     own files, with a /v1/pub fallback) — the Files list aggregates AGENT-owned files but the
 *     caller-scoped auth route 404s them, so agent-owned (e.g. app-generated) files now load.
 *     Entries: a per-entry "Copy value" button (canonical <CopyButton>) in the expanded detail.
 *   v2.3.0 — 2026-07-03 — 'members' visibility (readable by any logged-in node user)
 *     selectable in all visibility pickers (popover, detail select, bulk bar,
 *     create form, edit modal).
 *   v2.2.0 — 2026-06-13 — Render image memory values inline: a value that IS an image (a /v1/pub URL
 *     string or a { url, mime:image/* } object) shows a thumbnail above its raw JSON, via the shared
 *     ImageDeliverable renderer.
 *   v1.0.0 — 2026-03-17 — Refactor: replace inline styles with CSS utility classes
 *   v1.1.0 — 2026-03-18 — Fix: use AuthImage for thumbnails and authenticated download to avoid 401
 *   v1.2.0 — 2026-05-22 — Add Browse Home / Browse Remote panels for federation memory sync
 *   v1.3.0 — 2026-05-22 — Add timestamps, sort controls, fix group picker rotation bug
 *   v1.4.0 — 2026-06-02 — Component unification (#2): edit modal uses the canonical
 *     <Modal> component (Escape/backdrop close + header ✕).
 *   v1.5.0 — 2026-06-02 — Component unification (#1): "Copy URLs" button uses canonical
 *     <CopyButton> (toast preserved via onCopied).
 *   v2.0.0 — 2026-06-10 — Structural rework: (1) keys render as COLLAPSIBLE GROUPS by first
 *     segment (organism.<uuid> groups resolve the uuid to the organism's name; remainders
 *     shortened with '›' + middle-ellipsis, full key in title + expanded detail); (2) the
 *     per-row click-to-cycle visibility pill is GONE — list shows a static VisibilityPill,
 *     editing happens in the edit modal (entries) / an explicit select (files), and the
 *     "Skip → public" fallback was removed; (3) top-level tabs Mine · Public · Remote nodes
 *     replace the inline browse panels; (4) search is type-to-filter (client-side over
 *     key/tags/value); (5) tag cloud capped at top-10-by-use with "show all"; (6) shield
 *     icon only on rows that actually have sharing rules; rules popover shows localized
 *     visibility from the record's REAL owner (backend fix in permissions.ts); (7) edit
 *     modal: tall JSON editor + parse validation (invalid JSON can't save; valid JSON is
 *     stored parsed, not as a string); (8) "no sharing groups" dead end now offers a
 *     "Create a group →" jump to the Access tab; Delete separated to the row's far right;
 *     discover/pull copy buttons neutralized.
 *   v2.1.0 — 2026-06-10 — Visibility one-click-away again, deliberately: clicking the row's
 *     badge opens a small popover with all options INCLUDING the sharing groups (the Access
 *     group-share brought into Memory; "Create a group →" when none exist). Plus bulk edit:
 *     per-row checkboxes + a bulk bar (change visibility incl. group / delete with confirm /
 *     clear). The detail-row select and edit-modal select remain as alternate paths.
 *   v2.2.1 — 2026-06-19 — JSDoc type annotations for frontend type-checking
 *   v2.3.0 — 2026-06-22 — Scale to thousands of keys: default load is metadata-only (include=meta,
 *     no values) with per-key lazy value fetch on expand + "Load all contents"; server-side content
 *     search (key/value/tags) with per-group scoping; storage-usage bar; value-size column + "largest
 *     first" sort; bulk-delete a whole group; JSON export/import (skip/overwrite/rename).
 *   v2.3.1 — 2026-06-22 — Toolbar layout: data tools (Load all / Export / Import) grouped in their
 *     own bordered .mem-tools-section up top; content-search + filter on one row; sort + "New memory"
 *     moved to a bottom bar (New-memory pushed right).
 *   v2.4.0 — 2026-06-26 — Per-row "Copy URL" button in Files actions (canonical <CopyButton>) so a
 *     single file's URL can be grabbed for embedding without copying all URLs at once. Both the
 *     per-row and the bulk "Copy URLs" buttons now emit the PUBLIC no-auth URL
 *     (/v1/pub/:owner/:key, served when visibility==='public') instead of the authenticated,
 *     owner-scoped /v1/memory/files/:key — so a public file's link actually loads in a browser /
 *     <img>. Requires owner_gaii from the files list (added to GET /v1/memory/files).
 *   v2.5.0 — 2026-07-16 — Mount folds the 6-request fan-out into ONE GET /v1/memory/tab (MemoryTabService;
 *     memory section metadata-only). loadTab seeds all six sections; the agent/archived filter effect
 *     skips its initial run so loadMemories only re-fetches the dynamic memory list on change. Falls back
 *     to the individual loaders if the composite is unavailable. (Phase 4 slice 5 — frontend half.)
 */
import { h } from 'preact';
import { useState, useEffect, useRef } from 'preact/hooks';
import htm from 'htm';
import { onLiveUpdate } from '/lib/live-updates.js';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import * as memoryService from '/js/services/memory.js';
import { refusalMessage } from '/js/refusal-words.js';
import { createEntry } from './memory-tab/entry-exists.js';
import { apiGet } from '/js/api.js';
import { listAgents } from '/js/services/agents.js';
import { getKeyPermissions, listConsents, grantConsent, revokeConsent } from '/js/services/consent.js';
import { getNodeUrl } from '/js/services/auth.js';
import { listGroups } from '/js/services/sharing-groups.js';
import { useKeySpaceSharing } from './memory-tab/sharing.js';
import { useMemoryBackup } from './memory-tab/backup.js';
import { listOrganisms, currentGhii } from '/js/services/organisms.js';
import { useConfirm } from '/components/Modal.js';
import { Note } from '/components/Note.js';
import { Space } from '/components/Layout.js';
import { shortTok } from './memory-tab/helpers.js';
import { fetchFileBytes, uploadFilesPresigned, userFiles, CONTENT_TEXT_PREFIX } from './memory-tab/file-helpers.js';

/** The files the mount reads, and how many more a press of "show more" adds. */
const FILES_FIRST = 12;
const FILES_MORE = 50;
import { EditMemoryModal, FilePreviewModal } from './memory-tab/components.js';
import { loadBrowseHome, initBrowseRemote, initDiscover, closeBrowse } from './memory-tab/browse-view.js';
import { renderMemoryView, coverLatestRows } from './memory-tab/cover.js';
import { useSpaceTitles } from './memory-tab/space-titles.js';
import { useKeyPages, prefixOf, todayFrom } from './memory-tab/key-pages.js';
import { useRecordValues, editDraft } from './memory-tab/record-values.js';
import { swallowed } from '/js/swallowed.js';
import { useLoadState } from '/js/load-state.js';

export default function MemoryTab({ session, showToast, onStats }) {
  const { confirm, ConfirmUI } = useConfirm();
  const NODE_URL = getNodeUrl();
  const [memories, setMemories] = useState(null);
  const [files, setFiles] = useState(null);
  // A failed load leaves the list as it was (null before the first load) and is drawn as one.
  const memLoad = useLoadState();
  const filesLoad = useLoadState();
  const [fileSizeLimitMb, setFileSizeLimitMb] = useState(null);   // what the NODE accepts, not a constant
  const [showMemForm, setShowMemForm] = useState(false);
  const [showFileForm, setShowFileForm] = useState(false);
  const [expandedMem, setExpandedMem] = useState(null);
  const [editModal, setEditModal] = useState(null);
  const [keyRulesPopover, setKeyRulesPopover] = useState(null);
  const [memTagFilter, setMemTagFilter] = useState(new Set());
  const [editingMemTags, setEditingMemTags] = useState(null);
  const [editingFileTags, setEditingFileTags] = useState(null);
  const [agents, setAgents] = useState([]);
  const [selectedAgent, setSelectedAgent] = useState('');
  // Whose record every write of the page names: the picked agent's. Without a pick the node finds it, the
  // owner's own record first, as the list shows it.
  const shownAgent = selectedAgent || undefined;
  const [fedConsents, setFedConsents] = useState({});   // { memoryKey: consentId }
  const [allConsents, setAllConsents] = useState([]);   // every active consent — drives the per-row shield
  const [togglingFed, setTogglingFed] = useState(null);
  const [groups, setGroups] = useState([]);
  // Top-level view: own list / public discovery / remote nodes (home node when federated).
  const [mainTab, setMainTab] = useState('own'); // 'own' | 'discover' | 'remote'
  const [browseMode, setBrowseMode] = useState(null); // 'home' | 'remote' | 'discover' | null
  const [filterText, setFilterText] = useState('');
  const [memArchived, setMemArchived] = useState(false); // false = active working set, true = archived-only view
  const [orgNames, setOrgNames] = useState({});         // organism uuid → display name
  // Collection "cart": gather memory entries + files across sub-tabs, then export (URL list / ZIP /
  // send to a workspace's Sources). Persisted in localStorage per owner so it survives reloads.
  const cartStoreKey = `aimeat.mem.cart.${session?.owner || 'anon'}`;
  const [cart, setCart] = useState(() => {
    // eslint-disable-next-line aimeat/no-silent-catch -- a browser API refusing here IS the answer
    try { const raw = localStorage.getItem(`aimeat.mem.cart.${session?.owner || 'anon'}`); const a = raw ? JSON.parse(raw) : []; return Array.isArray(a) ? a : []; } catch { return []; }
  });
  const [cartOrgs, setCartOrgs] = useState([]);         // organisms the user can send a collection into
  const [collapsedGroups, setCollapsedGroups] = useState(() => {
    try { return new Set(JSON.parse(sessionStorage.getItem('aimeat.mem.groups.collapsed') || '[]')); } catch { return new Set(); }
  });
  const [remoteEntries, setRemoteEntries] = useState(null);
  const [remotePeers, setRemotePeers] = useState([]);
  const [selectedPeer, setSelectedPeer] = useState('');
  const [browseLoading, setBrowseLoading] = useState(false);
  const [browseError, setBrowseError] = useState(null);
  const [pullingKeys, setPullingKeys] = useState(new Set());
  const [sortBy, setSortBy] = useState('updated');
  // Scalable Memory tab (v2.3): the list loads metadata-only by default (no values) so thousands of
  // keys open fast; values are fetched per-key on expand. memQuota drives the storage-usage bar.
  const [memQuota, setMemQuota] = useState(null);
  // The cover and a key space read the server's summary and pages (memory-tab/key-pages.js); the
  // whole key list is read only once a part of the page needs every key (fullList, loadFull).
  const pages = useKeyPages({ onStats, setMemQuota });
  // The cover names a key space's newest record by its title (memory-tab/space-titles.js).
  const spaceTitles = useSpaceTitles();
  const [fullList, setFullList] = useState(false);
  const [fullLoaded, setFullLoaded] = useState(false);   // true once "Load all contents" pulls values
  // Server-side content search (matches key + value + tags) — separate from the instant client filter.
  const [searchInput, setSearchInput] = useState('');
  const [searchResults, setSearchResults] = useState(null);  // null = not searching; array = results
  const [searchScopePrefix, setSearchScopePrefix] = useState('');  // optional namespace/group scope
  const [searchLoading, setSearchLoading] = useState(false);
  const searched = useRef(null);                                   // { q, prefix } of the results on the page
  const [discoverEntries, setDiscoverEntries] = useState(null);
  const [discoverLoading, setDiscoverLoading] = useState(false);
  const [discoverError, setDiscoverError] = useState(null);
  const [discoverSearch, setDiscoverSearch] = useState('');
  const [copyingKeys, setCopyingKeys] = useState(new Set());
  const [expandedDiscover, setExpandedDiscover] = useState(null);
  // The poster face (memory-tab/cover.js): the cover, or one page under it. { kind: 'cover' } |
  // { kind: 'space', id } | { kind: 'record', key } | { kind: 'page', id }. Not persisted: opening
  // the tab shows the cover.
  const [view, setView] = useState({ kind: 'cover' });
  const [spaceSort, setSpaceSort] = useState('updated');   // a key space page's order
  const [showRaw, setShowRaw] = useState(false);            // a record page: raw JSON instead of the readable form
  const [sysOpen, setSysOpen] = useState(false);            // the bookkeeping fold on the cover
  const [memFolds, setMemFolds] = useState({});             // the cover's closed rows, by section id
  const [showSearch, setShowSearch] = useState(false);      // the search row under the masthead
  const [staleAll, setStaleAll] = useState(false);          // the stale section past its first eight
  const [moreOpen, setMoreOpen] = useState(new Set());      // the cover tables opened past their first twelve rows
  const toggleMore = (id) => setMoreOpen(prev => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });

  useEffect(() => {
    if (session) loadTab();   // ONE composite call seeds all six sections (loadMemories owns later filter changes)
    // The loaders are plain functions re-created every render and closing over component state; this
    // effect intentionally runs them only when the session changes — including them would re-run on
    // every render (infinite loop).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session]);

  // Resolve organism UUIDs to display names for the grouped key list — nobody
  // recognizes e97781a5… but everyone recognizes "Ultima-V Remake".
  async function loadOrgNames() {
    try {
      const resp = await listOrganisms({ member: session.owner });
      const orgs = resp?.data?.organisms || [];
      const map = {};
      for (const o of orgs) map[o.id] = o.name;
      setOrgNames(map);
      setCartOrgs(orgs.map(o => ({ id: o.id, name: o.name })));
    } catch (err) { swallowed('memory-tab: loadOrgNames', err); }
  }

  // ── Collection cart ───────────────────────────────────────────────────────
  // Persist on every change so the cart survives reloads (and cross-tab within the same owner).
  useEffect(() => {
    try { localStorage.setItem(cartStoreKey, JSON.stringify(cart)); } catch { /* quota/private mode — cart is best-effort */ }   // eslint-disable-line aimeat/no-silent-catch -- quota/private mode — cart is best-effort
  }, [cart, cartStoreKey]);

  const cartIdOf = (it) => `${it.kind}:${it.ownerGaii || ''}:${it.key}`;
  const inCart = (it) => cart.some(c => cartIdOf(c) === cartIdOf(it));
  const toggleCartItem = (it) => setCart(prev => prev.some(c => cartIdOf(c) === cartIdOf(it))
    ? prev.filter(c => cartIdOf(c) !== cartIdOf(it))
    : [...prev, it]);
  const addCartItems = (items) => setCart(prev => {
    const have = new Set(prev.map(cartIdOf));
    const fresh = items.filter(it => !have.has(cartIdOf(it)));
    return fresh.length ? [...prev, ...fresh] : prev;
  });
  const removeCartItem = (id) => setCart(prev => prev.filter(c => cartIdOf(c) !== id));
  const clearCart = () => setCart([]);

  // Cart item builders: memory entries carry the owner GAII (list value, selected agent, or GHII)
  // so the bundle/URL/source export can address each key in the right keyspace.
  const memCartItem = (m) => ({ kind: 'memory', key: m.key, ownerGaii: m.owner_gaii || selectedAgent || currentGhii(), label: m.key });
  const fileCartItem = (f) => ({ kind: 'file', key: f.key || f.name, ownerGaii: f.owner_gaii || currentGhii(), label: f.key || f.name, mime: f.mime_type });

  function toggleGroupCollapsed(id) {
    setCollapsedGroups(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      try { sessionStorage.setItem('aimeat.mem.groups.collapsed', JSON.stringify([...next])); } catch { /* noop */ }   // eslint-disable-line aimeat/no-silent-catch -- noop
      return next;
    });
  }

  const memFilterMounted = useRef(false);
  useEffect(() => {
    // Skip the initial run — loadTab() already seeded the default memory view from the composite. Only
    // an actual agent-selection / archived-toggle change re-fetches the (dynamic) memory list.
    if (!memFilterMounted.current) { memFilterMounted.current = true; return; }
    // Another agent's list (or the archived set) is a different list: start it from "loading", so a
    // failed read shows as one instead of leaving the previous list under the new choice.
    if (session) { setFullList(true); setMemories(null); memLoad.reset(); loadFull(); searchAgain(); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedAgent, memArchived]);

  async function loadFedConsents() {
    try {
      const consents = await listConsents();
      const map = {};
      for (const c of consents) {
        if (c.scope === 'federation') {
          const pat = c.data_pattern || c.pattern || '';
          // Direct key match (no wildcard) or exact pattern
          if (pat && !pat.includes('*')) {
            map[pat] = c.id || c.consent_id;
          }
        }
      }
      setFedConsents(map);
      setAllConsents(consents.filter(c => !c.status || c.status === 'active'));
    } catch (err) { swallowed('memory-tab: loadFedConsents', err); }
  }

  // Does any active consent pattern cover this key? Drives the per-row shield:
  // shown only when rules exist, so its presence carries information.
  function keyHasRules(key) {
    return allConsents.some(c => {
      const pat = c.data_pattern || c.pattern || '';
      if (!pat) return false;
      if (pat === '*' || pat === key) return true;
      if (pat.endsWith('*')) return key.startsWith(pat.slice(0, -1));
      return false;
    });
  }

  async function handleShareToFederation(key) {
    setTogglingFed(key);
    try {
      await grantConsent({
        data_pattern: key,
        recipient: '*',
        scope: 'federation',
        purpose: 'federation_sharing',
      });
      showToast(t('profile.memory.shareSuccess'));
      await loadFedConsents();
    } catch (e) {
      showToast(e.message || t('profile.error'), true);
    } finally { setTogglingFed(null); }
  }

  async function handleStopSharing(key) {
    const consentId = fedConsents[key];
    if (!consentId) return;
    setTogglingFed(key);
    try {
      await revokeConsent(consentId);
      showToast(t('profile.memory.unshareSuccess'));
      await loadFedConsents();
    } catch (e) {
      showToast(e.message || t('profile.error'), true);
    } finally { setTogglingFed(null); }
  }

  // Live update listener — refresh both memories and files
  const liveRef = useRef(() => { loadMemories(); loadFiles(); loadFedConsents(); });
  liveRef.current = () => { loadMemories(); loadFiles(); loadFedConsents(); };
  useEffect(() => onLiveUpdate(['memory', 'files', 'federation'], () => liveRef.current()), []);

  async function loadAgents() {
    try {
      const list = await listAgents();
      setAgents(Array.isArray(list) ? list : []);
    } catch (err) { swallowed('memory-tab', err); setAgents([]); }
  }

  async function loadGroups() {
    try {
      const resp = await listGroups();
      if (resp?.data?.groups) setGroups(resp.data.groups);
      else if (Array.isArray(resp?.data)) setGroups(resp.data);
    } catch (err) { swallowed('memory-tab: loadGroups', err); }
  }

  // Mount composite: ONE GET /v1/memory/tab seeds all six sections — agents + owner-scope memory
  // (metadata-only) + files + consent + sharing-groups + organism names. loadMemories owns later
  // (dynamic) memory re-fetches on agent/archived change; on failure we fall back to the six loaders.
  async function loadTab() {
    const ov = await apiGet(`/v1/memory/tab?summary=true&today_from=${encodeURIComponent(todayFrom())}&files_limit=${FILES_FIRST}&files_exclude_prefix=${encodeURIComponent(CONTENT_TEXT_PREFIX)}`).then(r => r?.data).catch(err => { swallowed('memory-tab: loadTab', err); return null; });
    if (!ov) { loadAgents(); loadMemories(); loadFiles(); loadFedConsents(); loadGroups(); loadShares(); loadOrgNames(); return; }
    setAgents(Array.isArray(ov.agents) ? ov.agents : []);
    // memory: the cover's summary, not every key (memory-tab/key-pages.js)
    if (ov.memory?.summary) pages.applySummary(ov.memory);
    else pages.loadSummary();
    clearValues();
    // files: the first FILES_FIRST and the count of all of them; "show more" reads the next pages
    const fileList = userFiles(ov.files?.files);
    setFiles(fileList);
    setFilesTotal(ov.files?.total ?? fileList.length);
    filesLoad.ok();
    onStats?.({ files: ov.files?.total ?? fileList.length });
    const limitBytes = Number(ov.files?.max_file_size_bytes);
    if (Number.isFinite(limitBytes) && limitBytes > 0) setFileSizeLimitMb(Math.round(limitBytes / 1048576));
    // federation consents + the active-consent set (mirrors loadFedConsents)
    const consents = ov.consents?.consents || [];
    const fedMap = {};
    for (const c of consents) {
      if (c.scope === 'federation') { const pat = c.data_pattern || c.pattern || ''; if (pat && !pat.includes('*')) fedMap[pat] = c.id || c.consent_id; }
    }
    setFedConsents(fedMap);
    setAllConsents(consents.filter(c => !c.status || c.status === 'active'));
    // sharing groups
    setGroups(ov.groups?.groups || []);
    // Key-space shares are not in the composite (it predates them), so they cost one extra request
    // rather than a stale "shared" badge on every row.
    loadShares();
    // organism names (mirrors loadOrgNames)
    const orgs = ov.organisms?.organisms || [];
    const nameMap = {};
    for (const o of orgs) nameMap[o.id] = o.name;
    setOrgNames(nameMap);
    setCartOrgs(orgs.map(o => ({ id: o.id, name: o.name })));
  }

  // Refresh what the page shows: the summary and the open key space or record, or the whole list
  // once a part of the page needed every key.
  async function loadMemories() {
    searchAgain();
    if (!fullList) { pages.refreshOpen(view, spaceOfId); return; }
    return loadFull();
  }

  /** A key space of the summary as the pages read it: { id, g }. */
  function spaceOfId(id) {
    const s = (pages.summary?.spaces || []).find(x => x.id === id);
    return s ? { id: s.id, g: { id: s.id, kind: s.kind, uuid: s.uuid } } : null;
  }

  /** The whole key list from now on: All as keys, Archived, one agent, every stale key, every value. */
  function goFull() {
    if (fullList) return;
    setFullList(true);
    loadFull();
  }

  // The whole list in whatever mode is active: metadata-only by default (fast for thousands of
  // keys), or full values once the user pressed "Load all contents".
  async function loadFull() {
    try {
      const agentGaii = selectedAgent || undefined;
      const memOpts = memArchived ? { archived: 'only' } : undefined;
      if (fullLoaded) {
        const list = await memoryService.listMemories(agentGaii, memOpts);
        setMemories(Array.isArray(list) ? list : []);
        memLoad.ok();
        // Don't report the archived-only count as the headline memory stat (it's a filtered view).
        if (!memArchived) onStats?.({ memory: Array.isArray(list) ? list.length : 0 });
      } else {
        const { items, quota } = await memoryService.listMemoriesMeta(agentGaii, memOpts);
        setMemories(items);
        memLoad.ok();
        setMemQuota(quota);
        clearValues();
        if (!memArchived) onStats?.({ memory: items.length });
      }
    } catch (err) {
      // Never an empty list: "Nothing here yet" over a store that only failed to answer reads as
      // data loss. A list already on the page stays; the first load shows the could-not-load note.
      swallowed('memory-tab', err);
      memLoad.fail(err);
    }
  }

  // "Load all contents" — pull every entry's value so the instant client filter can search values too.
  async function loadFullContents() {
    setFullLoaded(true);
    setFullList(true);
    try {
      const list = await memoryService.listMemories(selectedAgent || undefined);
      setMemories(Array.isArray(list) ? list : []);
    } catch (err) { swallowed('memory-tab: loadFullContents', err); }
  }

  // The record that is open (a record page or an opened row) and its value (memory-tab/record-values.js):
  // the value is read again when the row's version changes, whoever changed the record.
  const openKey = view.kind === 'record' ? view.key : expandedMem;
  const rowOf = (key) => (memories || []).find(m => m.key === key) || (searchResults || []).find(m => m.key === key) || pages.knownRow(key);
  const { valueOf, keepValues, clearValues, readRecord, loadingValueKeys } = useRecordValues({
    openKey, openVersion: openKey ? rowOf(openKey)?.version : undefined, fullLoaded, selectedAgent,
  });

  /** Open the edit dialog on the record as it is now: its text and its version come from one read. */
  async function openEdit(key) {
    try {
      const record = await readRecord(key);
      if (record?.exists) setEditModal(editDraft(record));
      else { showToast(t('profile.memory.gone'), true); loadMemories(); }
    } catch (e) { showToast(refusalMessage(e, t('profile.error')), true); }
  }

  // Clipboard text for a single entry's value: pretty JSON for objects, the raw string otherwise.
  // Empty string when the value isn't loaded yet (the Copy-value button is hidden in that case).
  const valueCopyText = (m) => {
    const v = valueOf(m);
    if (v === undefined) return '';
    return (typeof v === 'object' && v !== null) ? JSON.stringify(v, null, 2) : String(v ?? '');
  };

  // Server-side content search (key + value + tags), optionally scoped to a namespace/group prefix.
  async function runServerSearch(query, prefix) {
    const q = (query ?? searchInput).trim();
    setSearchScopePrefix(prefix || '');
    searched.current = q ? { q, prefix: prefix || undefined } : null;
    if (!q) { setSearchResults(null); return; }
    setSearchLoading(true);
    try {
      const results = await memoryService.searchMemory(q, selectedAgent || undefined, prefix || undefined);
      const list = Array.isArray(results) ? results : [];
      setSearchResults(list);
      // Search results carry their values — cache them so expanding a result shows the value at once.
      keepValues(list);
    } catch (e) {
      showToast(e.message || t('profile.error'), true);
      setSearchResults([]);
    } finally { setSearchLoading(false); }
  }

  /** The search on the page again after a change: its rows carry the versions a write names. */
  async function searchAgain() {
    const last = searched.current;
    if (!last) return;
    try {
      const list = await memoryService.searchMemory(last.q, selectedAgent || undefined, last.prefix);
      if (searched.current !== last) return;   // cleared, or another search, meanwhile
      setSearchResults(list);
      keepValues(list);
    } catch (err) { swallowed('memory-tab: searchAgain', err); }
  }

  function clearServerSearch() {
    searched.current = null;
    setSearchInput('');
    setSearchResults(null);
    setSearchScopePrefix('');
  }

  // Export all (or a prefix) of the caller's memory as a downloaded JSON backup.
  // Backup export/import lives in ./memory-tab/backup.js (max-file-lines). Same behaviour, and
  // it needs loadMemories, so it is created after that function exists.
  const backup = useMemoryBackup({ selectedAgent, showToast, confirm, loadMemories });

  // Delete a whole namespace/group at once (server-side bulk-delete by prefix).
  function deleteGroup(g, count) {
    const prefix = g.kind === 'organism' ? 'organism.' + g.uuid + '.'
      : g.kind === 'plain' ? g.id + '.'
        : null;
    if (!prefix) { showToast(t('profile.memory.deleteGroupUnsupported') || 'This group cannot be bulk-deleted', true); return; }
    confirm(
      (t('profile.memory.deleteGroupConfirm') || 'Delete all {n} entries under "{g}"? This cannot be undone.')
        .replace('{n}', String(count)).replace('{g}', groupLabel(g)),
      async () => {
        try {
          const resp = await memoryService.bulkDeleteMemory({ prefix, agentGaii: selectedAgent || undefined });
          if (resp.ok === false) { showToast(resp.error?.message || t('profile.error'), true); return; }
          showToast((t('profile.memory.bulkDeleted') || '{n} deleted').replace('{n}', String(resp.data?.deleted ?? 0)));
          setExpandedMem(null);
          loadMemories();
        } catch (e) { showToast(e.message || t('profile.error'), true); }
      },
      { danger: true },
    );
  }

  // The files read again after a change: as many as the page shows, at least the first page.
  async function loadFiles() {
    try {
      const { files: list, total } = await memoryService.listFilesPage({ limit: Math.max(FILES_FIRST, files?.length || 0), excludePrefix: CONTENT_TEXT_PREFIX });
      setFiles(userFiles(list));
      setFilesTotal(total);
      filesLoad.ok();
      onStats?.({ files: total });
      // The form used to state a hardcoded "Max 10MB per file". Ask the node instead: an operator who
      // raises quota.storage_max_file_size_mb should see the new number, not be told a smaller lie.
      const mb = await memoryService.fileSizeLimitMb();
      if (mb) setFileSizeLimitMb(mb);
    } catch (err) { swallowed('memory-tab: loadFiles', err); filesLoad.fail(err); }
  }

  /** The next FILES_MORE files after those shown. */
  async function loadMoreFiles() {
    setFilesMoreLoading(true);
    try {
      const { files: more, total } = await memoryService.listFilesPage({ limit: FILES_MORE, offset: files?.length || 0, excludePrefix: CONTENT_TEXT_PREFIX });
      setFiles(prev => [...(prev || []), ...userFiles(more)]);
      setFilesTotal(total);
    } catch (err) { swallowed('memory-tab: loadMoreFiles', err); }
    setFilesMoreLoading(false);
  }

  /**
   * Store the new entry in the memory that is shown (the owner's, or the picked agent's). Answers the
   * version of an entry already stored under the name, which the form then asks about; null otherwise.
   */
  async function handleCreateMemory(entry, version) {
    try {
      const there = await createEntry({ ...entry, agent: shownAgent }, version);
      if (there !== null) return there;
      showToast(t('profile.memory.saved'));
      setShowMemForm(false);
      await loadMemories();
    } catch (e) {
      showToast(e.message || t('profile.memory.saveFailed'), true);
    }
    return null;
  }

  /**
   * One write of the page: '' when the server took it, else its refusal in the reader's language. Every
   * write below goes through it, because the services throw on a refusal (js/api.js).
   */
  async function refusalOf(write) {
    try {
      const resp = await write();
      return resp?.ok === false ? refusalMessage(resp, t('profile.error')) : '';
    } catch (e) { return refusalMessage(e, t('profile.error')); }
  }
  /** The same with the refusal in the toast: true when the server took the write. */
  async function took(write) {
    const refused = await refusalOf(write);
    if (refused) showToast(refused, true);
    return !refused;
  }

  async function handleDeleteMemory(key) {
    confirm(t('profile.memory.deleteConfirm') + ': ' + key + '?', async () => {
      if (!await took(() => memoryService.deleteMemory(key, shownAgent))) return;
      showToast(t('profile.memory.deleted'));
      setExpandedMem(null);
      loadMemories();
    }, { danger: true });
  }

  /** Save the edit dialog. Answers the refusal, which the dialog shows and stays open with; '' when saved. */
  async function handleSaveEdit(key, value, visibility, version, groupId) {
    // The editor works on text; a value that parses as JSON is stored as the parsed
    // object (not a string of JSON) so readers get back what the writer stored.
    let v = value;
    const s = String(value || '').trim();
    if (/^[[{]/.test(s)) { try { v = JSON.parse(s); } catch { /* modal validates; keep raw as fallback */ } }   // eslint-disable-line aimeat/no-silent-catch -- modal validates; keep raw as fallback
    const body = { value: v, visibility, version };
    if (visibility === 'group' && groupId) body.group_id = groupId;
    const refused = await refusalOf(() => memoryService.updateMemoryFull(key, body, shownAgent));
    if (refused) return refused;
    showToast(t('profile.memory.updated'));
    setEditModal(null);
    loadMemories();
    return '';
  }

  async function handleUploadFiles(fileItems, visibility, tags, store) {
    const { ok, failures } = await uploadFilesPresigned(fileItems, visibility, tags, store);
    if (ok > 0) showToast(ok === 1 ? t('profile.files.uploaded') : `${ok} ${t('profile.files.filesUploaded')}`);
    for (const message of failures) showToast(message || t('profile.files.uploadFailed'), true);
    if (ok > 0) { setShowFileForm(false); loadFiles(); }
  }

  // Download works on the owner_gaii-aware URL (with a /v1/pub fallback) so agent-owned files —
  // which the list aggregates but the caller-scoped auth route 404s — download too.
  async function handleDownloadFile(f) {
    const key = typeof f === 'string' ? f : (f.key || f.name);
    const fileObj = typeof f === 'string' ? { key } : f;
    try {
      const blob = await fetchFileBytes(fileObj, NODE_URL);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = key;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      showToast(e.message || t('profile.error'), true);
    }
  }

  async function handleDeleteFile(key) {
    confirm(t('profile.files.deleteConfirm'), async () => {
      if (!await took(() => memoryService.deleteFile(key))) return;
      showToast(t('profile.files.deleted'));
      loadFiles();
    }, { danger: true });
  }

  async function loadKeyPerms(key) {
    try {
      const result = await getKeyPermissions(key);
      // The rules are the person's for the key; the visibility is the shown record's, not its namesake's.
      setKeyRulesPopover({ key, rules: result.rules, visibility: rowOf(key)?.visibility || result.visibility });
    } catch (err) { swallowed('memory-tab', err); setKeyRulesPopover(null); }
  }

  // Quick visibility change from the expanded detail. The menus offer no move to 'group': a group is
  // picked in the row's share panel, which is where a group gets its reach.
  async function handleQuickVis(m, newVis) {
    if (newVis === (m.visibility || 'private')) return;
    await took(() => memoryService.updateMemoryVisibility(m.key, newVis, m.version, undefined, shownAgent));
    loadMemories();
  }

  // Badge-click popover: pick a visibility (incl. a sharing group) right in the row.
  // Deliberate two clicks — open, then choose — so a stray click can't publish anything.
  const [visPopoverFor, setVisPopoverFor] = useState(null);
  async function applyVis(m, newVis, groupId) {
    setVisPopoverFor(null);
    if (newVis === (m.visibility || 'private') && !groupId) return;
    await took(() => memoryService.updateMemoryVisibility(m.key, newVis, m.version, groupId, shownAgent));
    loadMemories();
  }

  // Key-space sharing: the share list, the row badge lookup and the per-row panel, in one hook
  // (./memory-tab/sharing.js). A group is an audience; a share is what it reaches.
  const sharing = useKeySpaceSharing({ groups, showToast });
  const { loadShares } = sharing;

  // Bulk edit: checkbox-select rows, then change visibility (or delete) for all at once.
  const [selectedKeys, setSelectedKeys] = useState(new Set());
  const [bulkVis, setBulkVis] = useState('private');
  // Another agent's memory is another list: neither a ticked key nor a search result stays for the next.
  const pickAgent = (gaii) => { setSelectedKeys(new Set()); setKeyRulesPopover(null); setSearchResults(null); setSelectedAgent(gaii); };
  const toggleSelected = (key) => setSelectedKeys(prev => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  async function applyBulkVis() {
    const targets = (memories || []).filter(m => selectedKeys.has(m.key));
    const groupId = bulkVis.startsWith('group:') ? bulkVis.slice(6) : undefined;
    const vis = groupId ? 'group' : bulkVis;
    let ok = 0, fail = 0;
    for (const m of targets) {
      try {
        const resp = await memoryService.updateMemoryVisibility(m.key, vis, m.version, groupId, shownAgent);
        if (resp.ok === false) fail++; else ok++;
      } catch (err) { swallowed('memory-tab', err); fail++; }
    }
    showToast((t('profile.memory.bulkDone') || '{n} updated').replace('{n}', String(ok)) + (fail ? ` · ${fail} ${t('profile.error') || 'failed'}` : ''), fail > 0);
    setSelectedKeys(new Set());
    loadMemories();
  }

  function bulkDelete() {
    const n = selectedKeys.size;
    confirm((t('profile.memory.bulkDeleteConfirm') || 'Delete {n} memory entries? This cannot be undone.').replace('{n}', String(n)), async () => {
      let ok = 0;
      for (const key of selectedKeys) {
        try { const r = await memoryService.deleteMemory(key, shownAgent); if (r.ok !== false) ok++; } catch (err) { swallowed('memory-tab: bulkDelete', err); }
      }
      showToast((t('profile.memory.bulkDeleted') || '{n} deleted').replace('{n}', String(ok)));
      setSelectedKeys(new Set());
      setExpandedMem(null);
      loadMemories();
    }, { danger: true });
  }

  async function handleUpdateMemoryTags(key, tags, version) {
    await took(() => memoryService.updateMemoryTags(key, tags, version, shownAgent));
    loadMemories();   // also after a refusal: a record changed meanwhile is then shown as it is
  }

  async function handleUpdateFileTags(key, tags) {
    if (await took(() => memoryService.updateFileTags(key, tags))) loadFiles();
  }

  async function handleUpdateFileVisibility(key, newVis) {
    // Optimistic update
    setFiles(prev => prev?.map(f => (f.key || f.name) === key ? { ...f, visibility: newVis } : f));
    if (!await took(() => memoryService.updateFileVisibility(key, newVis))) loadFiles(); // Revert on error
  }

  function groupLabel(g) {
    if (g.kind === 'organism') return 'organism: ' + (orgNames[g.uuid] || shortTok(g.uuid));
    if (g.kind === 'other') return t('profile.memory.groupOther');
    return g.id;
  }

  const [fileTagFilter, setFileTagFilter] = useState(new Set());
  const [fileFilterText, setFileFilterText] = useState('');
  const [filesTotal, setFilesTotal] = useState(null);   // every file, of which `files` holds the pages read
  const [filesMoreLoading, setFilesMoreLoading] = useState(false);
  const [previewFile, setPreviewFile] = useState(null);   // file being previewed in the lightbox modal

  async function doPull(key) {
    try {
      await memoryService.pullFromHome(key);
      showToast(t('profile.memory.pullSuccess'));
      loadMemories();
    } catch (e) { showToast(e.message, true); }
  }

  async function doPush(key) {
    try {
      await memoryService.pushToHome(key);
      showToast(t('profile.memory.pushSuccess'));
    } catch (e) { showToast(e.message, true); }
  }

  // The public discovery and the remote-node browse keep their own loaders; a page that shows one
  // of them starts it, and leaving the page closes it.
  const pickMainTab = (id) => {
    setMainTab(id);
    if (id === 'discover') initDiscover(ctx);
    else if (id === 'remote') { if (session.federated) loadBrowseHome(ctx); else initBrowseRemote(ctx); }
    else closeBrowse(ctx);
  };
  const pickView = (v) => {
    setView(v);
    setShowRaw(false);
    if (v.kind === 'page' && (v.id === 'discover' || v.id === 'remote')) pickMainTab(v.id);
    else if (mainTab !== 'own') pickMainTab('own');
    if (v.kind === 'page' && v.id === 'archived') setMemArchived(true);
    else if (v.kind !== 'page' && memArchived) setMemArchived(false);
    if (v.kind === 'page' && v.id === 'all') goFull();
    // Its row is read again also when a page already had it: that row may be from before a change.
    if (v.kind === 'record' && !fullList) pages.ensureRecord(v.key, true);
    if (v.kind === 'space' && !fullList) {
      const space = spaceOfId(v.id);
      if (space && !prefixOf(space.g)) goFull();
      else if (space && pages.spacePages[v.id]?.sort !== spaceSort) pages.loadSpacePage(space, spaceSort);
    }
  };
  // A key space's order is the server's in summary mode, so a new order reads the page again.
  const pickSpaceSort = (k) => {
    setSpaceSort(k);
    const space = view.kind === 'space' && !fullList ? spaceOfId(view.id) : null;
    if (space) pages.loadSpacePage(space, k);
  };
  // Every stale key is the whole list's to show.
  const showAllStale = (on) => { setStaleAll(on); if (on) goFull(); };

  // Shared render context — the entries / files / browse render functions and browse handlers live
  // in ./memory-tab/ sibling modules; they read the component's state + handlers through this bag.
  const ctx = {
    // shared
    session, showToast, confirm, NODE_URL, loadMemories, currentGhii,
    memFailed: memLoad.failed, filesFailed: filesLoad.failed, loadFiles,
    // the poster face
    view, pickView, titleFor: spaceTitles.titleFor, spaceSort, setSpaceSort: pickSpaceSort, showRaw, setShowRaw, sysOpen, setSysOpen, showSearch, setShowSearch,
    memFolds, toggleMemFold: (id) => setMemFolds(f => ({ ...f, [id]: !f[id] })), openMemFold: (id) => setMemFolds(f => ({ ...f, [id]: true })),
    staleAll, setStaleAll: showAllStale, moreOpen, fullList, keyPages: pages, toggleMore, agents, selectedAgent, setSelectedAgent: pickAgent, cart, cartOrgs, removeCartItem, clearCart, mainTab,
    // entries
    memories, valueOf, valueCopyText, sortBy, setSortBy, memTagFilter, setMemTagFilter, filterText, setFilterText,
    expandedMem, setExpandedMem, selectedKeys, toggleSelected, setSelectedKeys, visPopoverFor,
    setVisPopoverFor, keyHasRules, loadKeyPerms, fedConsents, inCart, memCartItem, fileCartItem, toggleCartItem,
    addCartItems, applyVis, groups, handleQuickVis, fullLoaded, loadingValueKeys, editingMemTags, setEditingMemTags,
    ...sharing,
    keyRulesPopover, setKeyRulesPopover, handleUpdateMemoryTags, openEdit, togglingFed, handleStopSharing,
    handleShareToFederation, doPull, doPush, handleDeleteMemory, memQuota, loadFullContents,
    ...backup, searchInput, setSearchInput,
    runServerSearch, searchScopePrefix, setSearchScopePrefix, searchLoading, searchResults, clearServerSearch,
    memArchived, setMemArchived, showMemForm, setShowMemForm, handleCreateMemory, bulkVis, setBulkVis, applyBulkVis,
    bulkDelete, collapsedGroups, toggleGroupCollapsed, groupLabel, orgNames, deleteGroup,
    // files
    files, filesTotal, loadMoreFiles, filesMoreLoading, showFileForm, setShowFileForm, handleUploadFiles, fileFilterText, setFileFilterText, fileTagFilter,
    setFileTagFilter, editingFileTags, setEditingFileTags, handleUpdateFileTags, handleUpdateFileVisibility,
    setPreviewFile, handleDownloadFile, handleDeleteFile, fileSizeLimitMb,
    // browse
    setBrowseMode, setBrowseLoading, setBrowseError, setRemoteEntries, setSelectedPeer, setRemotePeers,
    setPullingKeys, setDiscoverLoading, setDiscoverError, setDiscoverEntries, setExpandedDiscover, setCopyingKeys,
    setDiscoverSearch, selectedPeer, remoteEntries, browseMode, discoverSearch, discoverLoading, discoverError,
    discoverEntries, expandedDiscover, copyingKeys, remotePeers, browseLoading, browseError, pullingKeys,
  };

  // The titles of the records the cover draws; want() reads each once per version, so every render may ask.
  useEffect(() => { if (view.kind === 'cover') spaceTitles.want(coverLatestRows(ctx)); });

  return html`
    ${session.federated ? html`
      <${Space} below="small">
        <${Note} kind="aside" size="small" tone="irreversible">${t('profile.memory.federatedSession')}<//>
      <//>
    ` : null}

    ${renderMemoryView(ctx)}

    ${editModal && html`<${EditMemoryModal}
      memKey=${editModal.key}
      initialValue=${editModal.value}
      initialVisibility=${editModal.visibility}
      initialVersion=${editModal.version}
      isJson=${editModal.isJson}
      groups=${groups}
      onSave=${(v, vis, ver, gId) => handleSaveEdit(editModal.key, v, vis, ver, gId)}
      onCancel=${() => setEditModal(null)} />`}
    ${previewFile && html`<${FilePreviewModal}
      file=${previewFile}
      nodeUrl=${NODE_URL}
      onClose=${() => setPreviewFile(null)}
      onDownload=${handleDownloadFile}
      showToast=${showToast} />`}
    <${ConfirmUI} />
  `;
}
