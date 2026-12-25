/**
 * @file data-wallet-tab.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Profile tab: the Data Wallet in the poster face. What you own (memory keys and
 *   files), who reaches it and by which permission (grouped by what the permission opens: an
 *   organism with its workspaces, or a key area), what was refused (the trail grouped by who tried
 *   what), a grant form as a fold, and everything you own as one file; what the wallet is and what
 *   one's own AI may do with it are the title's question mark (concept.data_wallet).
 *   This file holds the reads and the handlers: the composite mount (consents, the grouped trail,
 *   the summary, the names), the trail's window, the rows of one group page by page, a grant (always
 *   POST /v1/consent, with the purpose sentence and an explicit role: read, or write where the server
 *   supports it), a revoke, the export. The render is data-wallet/page.js and data-wallet/rows.js; the classification
 *   section's reads and handlers are data-wallet/classification.js, passed to the render as ctx.cls,
 *   and the content class section's are data-wallet/content-classes.js, passed as ctx.content.
 * @structure DataWalletTab() — state + handlers → renderPage(ctx)
 * @usage registered in profile.js TABS as id 'dataWallet'
 * @version-history
 *   v2.14.0 — 2026-12-26 — The extensions that keep data about the person or read theirs: their state is
 *     useExtensionData (data-wallet/extensions.js), ctx.extData; their permissions are that part's, not rows of 01.
 *   v2.13.0 — 2026-12-24 — Delete my account: its state is useDeleteAccount (data-wallet/delete-account.js),
 *     ctx.del, read when its row opens; an address naming dw-delete opens it.
 *   v2.12.0 — 2026-12-24 — The person's home computers: their state is useHomeComputers
 *     (data-wallet/home-computers.js), ctx.homes.
 *   v2.11.0 — 2026-12-23 — The computers allowed to back up the account: their state is
 *     useBackupComputers (data-wallet/backup-computers.js), ctx.computers.
 *   v2.10.0 — 2026-12-15 — The applications you allowed: their state is useEmbedApps
 *     (data-wallet/embed-apps.js), ctx.embedApps, read again on the `memory` change domain; an address
 *     naming dw-embed scrolls to it.
 *   v2.9.0 — 2026-12-05 — Where your data is and the privacy proof (NextGen 2026-12 feature 2): their state
 *     is usePrivacyFacts (data-wallet/where.js) and usePrivacyProof (data-wallet/proof.js), ctx.where and
 *     ctx.proof; a section named in the address opens its row.
 *   v2.9.0 — 2026-12-05 — The approvals export (NextGen 2026-12, feature 19): its state is
 *     useApprovalsExport (data-wallet/approvals-export.js), ctx.apx. An address that names a part of
 *     the page (?section=dw-approvals from the export's notification, dw-risk, dw-export) opens that
 *     part's row and scrolls to it when the page has drawn.
 *   v2.8.1 — 2026-12-03 — A refusal is read by refusalMessage (/js/refusal-words.js): the shared words for its code, else the server's sentence; the page read the envelope's English sentence for an AI first.
 *   v2.8.0 — 2026-11-27 — `folds`, `openFold`, `toggleFold` for the page's closed rows; goToExport opens
 *     the export's row before it scrolls.
 *   v2.7.0 — 2026-11-26 — The export is a background job of the parts the person chooses (routes/owners/
 *     exports.ts): the parts and their sizes are read once at mount, the export's state again on each
 *     `owner-export` change, and the page starts, cancels and downloads it. The one-file JSON download
 *     left the page: on a large account it could not be built (wish-owner-data-export-as-a-chosen-parts-background-job).
 *   v2.6.0 — 2026-11-22 — Section 08, marked content: its state is useContentRisk (data-wallet/content-risk.js),
 *     ctx.risk (wish-riskimerkinn-t-oma-sis-lt-ei-merkitse-ja-ihminen-voi-hyv-ksy).
 *   v2.5.0 — 2026-11-09 — Grouped by who (look round of the performance work, Jouni's choice "Group by
 *     who"): 01 opens on the people, with how many places each reaches, and agents that reach one
 *     place each fold into one row; 03 reads the trail as today, yesterday and earlier with the totals
 *     per accessor from the server, and a day's groups are read when it opens. The mount sends no
 *     groups (group_limit=0), and the refusal totals come from the server.
 *   v2.4.0 — 2026-11-08 — A grant is always POST /v1/consent with the purpose sentence and an explicit
 *     role (read, or write for a person on a workspace, canWriteFor in data-wallet/frame.js). Read and
 *     write was kept only for a person on a workspace with no end date on this server, and that path
 *     dropped the purpose; every other case filed a read-only permission, and a purpose typed as
 *     `workspace-contributor` gave write. An organism's members cannot be given a key area (empty
 *     recipient): page.js no longer offers the pair.
 *   v2.3.1 — 2026-11-08 — The description says what the page shows now: the section on how one's own
 *     AI uses the wallet left the page for the start and the question mark (data-wallet/page.js v1.26.0).
 *   v2.3.0 — 2026-11-01 — The outside parties (WP9a): their state is useParties (data-wallet/parties.js),
 *     ctx.parties.
 *   v2.2.0 — 2026-10-20 — What is known about your content (wish-sis-ll-n-purku-luokittelu-ja-owl):
 *     its state is useContentClasses (data-wallet/content-classes.js), ctx.content.
 *   v2.1.0 — 2026-09-29 — The classification section (TARGET-082 V5): its state is
 *     useClassification (data-wallet/classification.js), ctx.cls.
 *   v2.0.0 — 2026-09-04 — The poster face (design canvas "AIMEAT Tietolompakko-sivu", direction A):
 *     permissions grouped by target and said in words with names, the trail grouped and the grants
 *     and revocations read off the permissions' own timestamps, the form as a fold whose target is
 *     picked from your organisms, the export with its contents, every word through the locales.
 *   v1.7.0 — 2026-08-18 — Permission rows say what they are, the trail says what it shows.
 *   v1.4.0 — 2026-07-16 — Mount folds the three reads into GET /v1/data-wallet.
 *   v1.0.0 — 2026-03-06 — Initial Data Wallet tab.
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'preact/hooks';
import { t, getLocale } from '/js/i18n.js';
import { useConfirm } from '/components/Modal.js';
import { swallowed } from '/js/swallowed.js';
import { apiGet } from '/js/api.js';
import * as consentService from '/js/services/consent.js';
import { getOrganismsTab } from '/js/services/organisms.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { renderPage } from './data-wallet/page.js';
import { x, targetRows, targetOf, targetWords, whoOf, roleOf, canWriteFor, consentEvents, openTab } from './data-wallet/frame.js';
import { groupId } from './data-wallet/rows.js';
import { useClassification } from './data-wallet/classification.js';
import { useContentClasses } from './data-wallet/content-classes.js';
import { useContentRisk } from './data-wallet/content-risk.js';
import { useParties } from './data-wallet/parties.js';
import { useEmbedApps } from './data-wallet/embed-apps.js';
import { useBackupComputers } from './data-wallet/backup-computers.js';
import { useHomeComputers } from './data-wallet/home-computers.js';
import { useExtensionData } from './data-wallet/extensions.js';
import { useDeleteAccount } from './data-wallet/delete-account.js';
import { usePrivacyFacts } from './data-wallet/where.js';
import { usePrivacyProof } from './data-wallet/proof.js';
import { useApprovalsExport } from './data-wallet/approvals-export.js';
import { refusalMessage } from '/js/refusal-words.js';

const ENTRY_LIMIT = 20;
const ROWS_PAGE = 50;
const FIRST_TRAIL = 12;
const EMPTY_FORM = { open: false, whoKind: 'contact', who: '', what: 'ws', orgId: '', wsId: '', key: '', may: 'read', why: '', scope: 'private', untilKind: 'never', until: '' };
const BUCKET_PAGE = 20;
const FOLD_AT = 3;
/** The reader's own midnights, ISO: the start of today and of yesterday. */
function dayBounds() {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  return { todayFrom: today.toISOString(), yesterdayFrom: yesterday.toISOString() };
}
const flashFor = (setter) => (text, error = false) => { setter({ text, error }); setTimeout(() => setter(null), 7000); };
const errText = (e, fallback) => refusalMessage(e, fallback || t('profile.error'));
/** The parts of the page an address can name, each with the closed row that holds it. */
// dw-embed is an open part of 01 (the App Catalog's Microservices Central section links to it); its entry only scrolls.
const PART_ROW = { 'dw-approvals': 'dw-trail', 'dw-trail': 'dw-trail', 'dw-class': 'dw-class', 'dw-content': 'dw-content', 'dw-risk': 'dw-risk', 'dw-export': 'dw-export', 'dw-embed': 'dw-embed', 'dw-computers': 'dw-computers', 'dw-homes': 'dw-homes', 'dw-extensions': 'dw-extensions','dw-delete': 'dw-delete' };

export default function DataWalletTab({ session, showToast, onAccountDeleted }) {
  const { confirm, ConfirmUI } = useConfirm();
  const [ov, setOv] = useState(null);
  const [failed, setFailed] = useState(false);
  const [days, setDaysState] = useState(30);
  const [reloading, setReloading] = useState(false);
  const [nodeId, setNodeId] = useState('');
  const [filter, setFilterState] = useState('people');
  const [trailFilter, setTrailFilter] = useState('all');
  const [personFocus, setPersonFocus] = useState('');
  const [openTarget, setOpenTarget] = useState(null);
  const [openGroup, setOpenGroup] = useState(null);
  const [groupRows, setGroupRows] = useState({});
  const [openBucket, setOpenBucket] = useState(null);
  const [bucketGroups, setBucketGroups] = useState({});
  const [shownTrail, setShownTrail] = useState(FIRST_TRAIL);
  const [form, setFormState] = useState(EMPTY_FORM);
  const [orgs, setOrgs] = useState([]);
  const [formMsg, setFormMsg] = useState(null);
  const [exportMsg, setExportMsg] = useState(null);
  const [exportPlan, setExportPlan] = useState(null);
  const [exportJob, setExportJob] = useState(null);
  const [exportParts, setExportParts] = useState(null);
  const [busy, setBusy] = useState(false);
  // The closed rows of the page (what happened, classification and its parts, the export), by id.
  // A link that names a section (?section=dw-proof) opens that row as well as scrolling to it.
  const [folds, setFolds] = useState(() => { const s = new URLSearchParams(window.location.search).get('section'); return s ? { [s]: true } : {}; });
  const openFold = (id) => setFolds((f) => ({ ...f, [id]: true }));

  const toast = (m, isErr) => showToast?.(m, !!isErr);
  const federated = !!session?.federated;
  const cls = useClassification({ federated, confirm, toast });
  const content = useContentClasses({ federated, confirm, toast });
  const risk = useContentRisk({ federated, confirm, toast });
  const parties = useParties({ federated, confirm, toast });
  const embedApps = useEmbedApps({ federated, confirm, toast });
  const computers = useBackupComputers({ federated, confirm, toast });
  const homes = useHomeComputers({ federated, confirm, toast });
  const extData = useExtensionData({ federated, confirm, toast });
  const del = useDeleteAccount({ session, federated, open: !!folds['dw-delete'], confirm, toast, onAccountDeleted });
  const where = usePrivacyFacts({ federated });
  const proof = usePrivacyProof({ federated, toast });
  const apx = useApprovalsExport({
    base: session?.owner ? '/v1/owners/' + encodeURIComponent(session.owner) + '/approvals-export' : '',
    enabled: !federated, confirm, toast,
  });

  /* ── Reads ─────────────────────────────────────────────────────────────────────────────────── */

  const load = useCallback(async (d = days) => {
    if (federated) return;
    setReloading(true);
    // The trail comes as three day buckets in the reader's own days; a bucket's groups are read when
    // it opens (bucketGroups), so the mount sends none of them.
    const o = await consentService.getDataWalletOverview(d, ENTRY_LIMIT, { groupLimit: 0, ...dayBounds() });
    setReloading(false);
    if (!o) { setFailed(true); return; }
    setFailed(false);
    setOv(o);
    setBucketGroups({});
    setGroupRows({});
  }, [federated, days]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (federated) return;
    apiGet('/v1/ghii/me').then((r) => { const g = r?.data?.ghii || ''; const at = g.indexOf('@'); if (at > 0) setNodeId(g.slice(at + 1)); else if (r?.node) setNodeId(r.node); }).catch((e) => swallowed('data-wallet: me', e));
  }, [federated]);
  const loadRef = useRef(null);
  loadRef.current = () => load();
  useEffect(() => onLiveUpdate(['consent', 'memory', 'files'], () => loadRef.current()), []);

  /* The export: the parts and their sizes are measured once at mount; the export's state is read
     again each time the node says it changed (the `owner-export` domain), never on a timer. */
  const loadExportJob = useCallback(async () => {
    if (federated || !session?.owner) return;
    try {
      const job = await consentService.getExportCurrent(session.owner);
      setExportJob(job);
      // "It is in the queue" says nothing once the export moved on; the state box says the rest.
      if (job?.state !== 'queued' && job?.state !== 'running') setExportMsg(null);
    } catch (e) { swallowed('data-wallet: export state', e); }
  }, [federated, session?.owner]);
  useEffect(() => {
    if (federated || !session?.owner) return;
    consentService.getExportPlan(session.owner).then((p) => {
      setExportPlan(p);
      setExportJob(p?.current || null);
      setExportParts((cur) => cur || (p?.parts || []).filter((q) => q.default).map((q) => q.id));
    }).catch((e) => swallowed('data-wallet: export plan', e));
  }, [federated, session?.owner]);
  useEffect(() => onLiveUpdate(['owner-export'], () => loadExportJob()), [loadExportJob]);

  /** The owner's organisms with their workspaces, for the form; read once when the form first opens. */
  const loadOrgs = useCallback(async () => {
    if (orgs.length) return;
    const tab = await getOrganismsTab();
    const mine = (tab?.mine || []).map((o) => ({ id: o.id, name: o.name || o.id, workspaces: null }));
    setOrgs(mine);
  }, [orgs.length]);

  const loadWorkspaces = useCallback(async (orgId) => {
    if (!orgId) return;
    const have = orgs.find((o) => o.id === orgId);
    if (!have || have.workspaces) return;
    const r = await apiGet(`/v1/organisms/${encodeURIComponent(orgId)}/workspaces`).catch((e) => { swallowed('data-wallet: workspaces', e); return null; });
    const list = (r?.data?.workspaces || []).filter((w) => !w.archived).map((w) => ({ id: w.id, name: w.name || w.id, access: w.access }));
    setOrgs((cur) => cur.map((o) => (o.id === orgId ? { ...o, workspaces: list } : o)));
  }, [orgs]);
  useEffect(() => { if (form.open && form.orgId) loadWorkspaces(form.orgId); }, [form.open, form.orgId, loadWorkspaces]);

  /* ── What the page reads off the state ─────────────────────────────────────────────────────── */

  // The words inside the rows are in the reader's language, so the names bag carries the locale and a
  // language switch recomputes everything derived from it.
  const locale = getLocale();
  const names = useMemo(() => ({ organisms: ov?.names?.organisms || {}, workspaces: ov?.names?.workspaces || {}, locale }), [ov, locale]);
  // A permission for an extension is a row of its own part (dw-extensions), with its own ways to change it.
  const consents = useMemo(() => (ov?.consents?.consents || []).filter((c) => c.purpose !== 'extension_person_data'), [ov]);
  const active = useMemo(() => consents.filter((c) => c.status === 'active'), [consents]);
  const revokedList = useMemo(() => consents.filter((c) => c.status !== 'active').sort((a, b) => ((a.revoked_at || a.granted_at) < (b.revoked_at || b.granted_at) ? 1 : -1)), [consents]);
  /** The targets somebody reaches now; a target whose every grant is withdrawn lives under the "withdrawn" filter. */
  const targets = useMemo(() => targetRows(consents, names).filter((r) => r.grants.length), [consents, names]);
  const people = useMemo(() => {
    const by = new Map();
    for (const c of active) {
      const w = whoOf(c.recipient, names);
      const slot = by.get(c.recipient) || { id: `p|${c.recipient}`, name: w.name, kind: w.kind, grants: [], since: null };
      slot.grants.push(c);
      if (!slot.since || c.granted_at < slot.since) slot.since = c.granted_at;
      by.set(c.recipient, slot);
    }
    return [...by.values()].map((p) => {
      const tw = p.grants.map((c) => targetWords(c.data_pattern, names));
      const seen = [];
      for (const w of tw) { const s = `${w.title} · ${w.sub}`; if (!seen.includes(s)) seen.push(s); }
      const roles = [...new Set(p.grants.map(roleOf))];
      return { ...p, places: seen.length, roles, words: seen.slice(0, 3).join('; ') + (seen.length > 3 ? ` +${seen.length - 3}` : '') };
    }).sort((a, b) => b.places - a.places || b.grants.length - a.grants.length);
  }, [active, names]);
  /** Agents that reach one place each fold into one row when there are FOLD_AT or more of them. */
  const folded = useMemo(() => {
    const ones = people.filter((p) => p.kind === 'agent' && p.places === 1);
    return ones.length >= FOLD_AT ? ones : [];
  }, [people]);
  const kinds = useMemo(() => { const k = {}; for (const c of active) { const w = whoOf(c.recipient, names).kind; k[w] = (k[w] || 0) + 1; } return k; }, [active, names]);
  // The refusal totals are the server's: the mount no longer carries every group to sum.
  const deniedCount = ov?.audit?.denied_total || 0;
  const deniedGroups = ov?.audit?.denied_groups || 0;
  const manifestDenied = ov?.audit?.manifest_denied || 0;
  const events = useMemo(() => consentEvents(consents, days, names), [consents, days, names]);
  /**
   * The trail by day: today, yesterday, earlier, each with the events that fall in it (the grants and
   * revocations read off the permissions). A bucket with no row and no event is left out. Under the
   * events filter it is the events alone, newest first, as before.
   */
  const trail = useMemo(() => {
    const evs = events.map((e) => ({ kind: 'event', at: e.at, event: e }));
    if (trailFilter === 'events') return evs;
    const inside = (b, at) => (!b.from || at >= b.from) && (!b.to || at < b.to);
    return (ov?.audit?.buckets || [])
      .map((b) => ({ kind: 'bucket', bucket: b, events: events.filter((e) => inside(b, new Date(e.at).toISOString())) }))
      .filter((it) => it.bucket.count || it.events.length);
  }, [ov, events, trailFilter]);
  const swapped = useMemo(() => {
    // A revoke followed within a minute by a grant to the same recipient on the same target is a role swap.
    let k = 0;
    for (const r of revokedList) {
      if (!r.revoked_at) continue;
      const rv = new Date(r.revoked_at).getTime();
      if (consents.some((c) => c.id !== r.id && c.recipient === r.recipient && c.data_pattern === r.data_pattern && Math.abs(new Date(c.granted_at).getTime() - rv) < 60000)) k++;
    }
    return k;
  }, [revokedList, consents]);
  const expiring = useMemo(() => active.filter((c) => c.expires).length, [active]);
  const quota = ov?.permSummary?.consent_quota || 100;

  /* ── Handlers ──────────────────────────────────────────────────────────────────────────────── */

  const setDays = (d) => { setDaysState(d); setOpenGroup(null); setOpenBucket(null); setGroupRows({}); setBucketGroups({}); setShownTrail(FIRST_TRAIL); };
  /** The groups of one day bucket, a page at a time, read when the bucket opens. */
  const loadBucketGroups = async (b, more) => {
    const cur = bucketGroups[b.id] || { groups: [], total: 0 };
    setBucketGroups((s) => ({ ...s, [b.id]: { ...cur, loading: true } }));
    try {
      const r = await consentService.listAuditGroups({ days, from: b.from, to: b.to, limit: BUCKET_PAGE, offset: more ? cur.groups.length : 0 });
      setBucketGroups((s) => ({ ...s, [b.id]: { groups: more ? [...cur.groups, ...r.groups] : r.groups, total: r.total, loading: false } }));
    } catch (e) { swallowed('data-wallet: bucket groups', e); setBucketGroups((s) => ({ ...s, [b.id]: { ...cur, loading: false, failed: true } })); }
  };
  const toggleBucket = (b) => {
    const opening = openBucket !== b.id;
    setOpenBucket(opening ? b.id : null);
    if (opening && !bucketGroups[b.id]) loadBucketGroups(b, false);
  };
  const setFilter = (f) => { setFilterState(f); setOpenTarget(null); if (f !== 'people') setPersonFocus(''); };
  const toggleTarget = (id) => setOpenTarget((cur) => (cur === id ? null : id));
  const toggleGroup = (id) => setOpenGroup((cur) => (cur === id ? null : id));
  const showMoreTrail = () => setShownTrail((k) => k + 20);
  const showPerson = (name) => { setFilterState('people'); setPersonFocus(name); const p = people.find((q) => q.name === name); setOpenTarget(p ? p.id : null); window.setTimeout(() => document.getElementById('dw-targets')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0); };

  /** The rows of one group, a page at a time: the accessor and the key prefix the family shares. */
  const loadGroupRows = async (g, id, more, bucket) => {
    const tg = g.target || {};
    const keyPrefix = tg.kind === 'key' ? tg.key : tg.kind === 'ws' ? `organism.${tg.organism_id}.w.` : `organism.${tg.organism_id}.${tg.rest || ''}`;
    const cur = groupRows[id] || { entries: [], total: 0, offset: 0 };
    setGroupRows((s) => ({ ...s, [id]: { ...cur, loading: true } }));
    try {
      const r = await consentService.listAuditRows({ days, accessor: g.accessor_gaii, keyPrefix, from: bucket?.from || '', to: bucket?.to || '', limit: ROWS_PAGE, offset: more ? cur.offset : 0 });
      const fits = (e) => tg.kind !== 'ws' || targetOf(e.memory_key).rest === tg.rest;
      const rows = r.entries.filter((e) => fits(e) && e.allowed === g.allowed && e.action === g.action);
      setGroupRows((s) => ({ ...s, [id]: { entries: more ? [...cur.entries, ...rows] : rows, total: tg.kind === 'ws' ? g.count : r.total, offset: (more ? cur.offset : 0) + r.entries.length, loading: false } }));
    } catch (e) { swallowed('data-wallet: rows', e); setGroupRows((s) => ({ ...s, [id]: { ...cur, loading: false } })); }
  };

  const setForm = (patch) => setFormState((f) => ({ ...f, ...patch }));
  const toggleForm = (open) => {
    const next = typeof open === 'boolean' ? open : !form.open;
    setForm({ open: next });
    setFormMsg(null);
    if (next) { loadOrgs(); window.setTimeout(() => document.getElementById('dw-grant')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0); }
  };
  /** Open the form with a person, an organism, a workspace or a key already chosen. */
  const prefillGrant = ({ who = '', orgId = '', wsId = '', key = '' } = {}) => {
    const person = who && !who.startsWith('shared#') && who !== 'anonymous' ? who.replace(/^ghii:/, '') : '';
    setFormState((f) => ({ ...f, open: true, whoKind: 'contact', who: person, what: key ? 'key' : wsId ? 'ws' : orgId ? 'org' : f.what, orgId: orgId || f.orgId, wsId: wsId || '', key: key || '', may: 'read' }));
    setFormMsg(null);
    loadOrgs();
    if (orgId) setOrgs((cur) => (cur.some((o) => o.id === orgId) ? cur : [...cur, { id: orgId, name: names.organisms?.[orgId] || orgId, workspaces: null }]));
    window.setTimeout(() => document.getElementById('dw-grant')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0);
  };

  const submitGrant = async () => {
    const f = form;
    const flash = flashFor(setFormMsg);
    const who = f.who.trim();
    let recipient;
    if (f.whoKind === 'all') recipient = '*';
    else if (f.whoKind === 'nodeUsers') recipient = `node:${nodeId}`;
    else if (f.whoKind === 'orgMembers') recipient = f.orgId ? `organism.${f.orgId}` : '';
    else recipient = who.includes('#') ? who : `ghii:${who.includes('@') ? who : `${who}@${nodeId}`}`;
    if (!recipient) { flash(x('form.needWho'), true); return; }
    const pattern = f.what === 'key' ? f.key.trim() : f.what === 'ws' ? `organism.${f.orgId}.w.${f.wsId}.**` : `organism.${f.orgId}.**`;
    const expires = f.untilKind === 'date' && f.until ? new Date(f.until + 'T23:59:59').toISOString() : null;
    // What they may do is its own field, every time: read, or write where the server supports it
    // (canWriteFor). The purpose sentence is saved as typed and decides nothing. A person on a
    // workspace granted by its creator is that person's workspace role, the one the Shared places
    // page lists (services/workspace-roles.ts consentWsRole).
    const role = canWriteFor(f) && f.may === 'write' ? 'write' : 'read';
    setBusy('grant');
    try {
      const r = await consentService.grantConsent({ data_pattern: pattern, recipient, purpose: f.why.trim() || 'general', role, scope: f.scope, expires });
      if (r?.ok === false) throw r;
      const said = x('granted', { who: whoOf(recipient, names).name });
      flash(said);
      toast(said);
      setFormState({ ...EMPTY_FORM, open: false });
      await load();
    } catch (e) { flash(errText(e, x('grantFailed')), true); }
    setBusy(false);
  };

  const revoke = (c) => {
    const who = whoOf(c.recipient, names).name;
    const tw = targetWords(c.data_pattern, names);
    confirm(x('confirmRevoke', { who, target: `${tw.title} · ${tw.sub}`, role: x('role.' + roleOf(c)) }), async () => {
      setBusy(c.id);
      try {
        const r = await consentService.revokeConsent(c.id);
        if (r?.ok === false) throw r;
        toast(x('revoked', { who }));
        await load();
      } catch (e) { toast(errText(e, x('revokeFailed')), true); }
      setBusy(false);
    }, { danger: true });
  };

  const toggleExportPart = (id, on) => setExportParts((cur) => {
    const set = new Set(cur || []);
    if (on) set.add(id); else set.delete(id);
    return [...set];
  });
  /** Queue the export of the chosen parts; the node answers at once and works in the background. */
  const runStart = async () => {
    const flash = flashFor(setExportMsg);
    setBusy('export');
    try {
      const r = await consentService.startExport(session.owner, exportParts || []);
      setExportJob(r?.export || null);
      flash(x('exportJob.started'));
    } catch (e) { flash(errText(e, x('exportFailed')), true); }
    setBusy(false);
  };
  // A new export replaces a ready one and removes its files, so the person is asked first.
  const startExport = () => (exportJob?.state === 'ready' ? confirm(x('exportJob.confirmReplace'), runStart, { danger: true }) : runStart());
  const cancelExport = () => {
    const ready = exportJob?.state === 'ready';
    confirm(ready ? x('exportJob.confirmRemove') : x('exportJob.confirmCancel'), async () => {
      setBusy('export');
      try {
        await consentService.cancelExport(session.owner);
        await loadExportJob();
        toast(ready ? x('exportJob.removed') : x('exportJob.cancelled'));
      } catch (e) { toast(errText(e, x('exportFailed')), true); }
      setBusy(false);
    }, { danger: true });
  };
  // A part of the page lives in a closed row (data-wallet/page.js): open the row, then scroll to the part.
  const goToPart = (id) => {
    if (!PART_ROW[id]) return;
    openFold(PART_ROW[id]);
    window.setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 30);
  };
  const goToExport = () => goToPart('dw-export');
  // An address that names a part (a notification's link: ?tab=dataWallet&section=dw-approvals) opens
  // it once, when the page has drawn. The profile keeps `section` in the address and drops a plain
  // fragment (landing-page.helpers.js syncTabHistory), so the part is named in the query.
  const partRef = useRef(null);
  partRef.current = goToPart;
  const drawn = !!ov;
  useEffect(() => {
    if (!drawn) return;
    const part = new URLSearchParams(window.location.search).get('section');
    if (part) partRef.current(part);
  }, [drawn]);

  const ctx = {
    folds, openFold, toggleFold: (id) => setFolds((f) => ({ ...f, [id]: !f[id] })),
    session, federated, ov, failed, names, consents, active, revokedList, targets, people, folded, kinds, events, trail, shownTrail,
    days, reloading, deniedCount, deniedGroups, manifestDenied, manifestShare: deniedCount ? manifestDenied / deniedCount : 0,
    swapped, expiring, quota, filter, trailFilter, personFocus, openTarget, openGroup, groupRows, openBucket, bucketGroups, form, orgs, formMsg, exportMsg, exportPlan, exportJob, exportParts, busy, ConfirmUI, cls, content, risk, parties, embedApps, computers, homes, extData, where, proof, apx, del,
    setDays, setFilter, setTrailFilter, toggleTarget, toggleGroup, toggleBucket, loadBucketGroups, showMoreTrail, showPerson, loadGroupRows, setForm, toggleForm, prefillGrant, submitGrant, revoke,
    toggleExportPart, startExport, cancelExport, goToExport, goToPart,
    openOrganisms: () => openTab('organisms'),
    openAgents: () => openTab('agents'),
    groupId,
  };
  return renderPage(ctx);
}
