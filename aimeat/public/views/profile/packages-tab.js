/**
 * @file packages-tab.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Profile tab: ready-made wholes that install as the owner's own. One read
 *   (GET /v1/packages/tab: installed instances, the owner's own packages, the template listings
 *   every public package, and the other nodes' listings the last federation sync stored); the page joins listings and
 *   packages into one offer per group. This file is the state and the handlers (open a row, install
 *   with a name given on the row, check and apply an update, remove an instance, import and export
 *   a zip, propose to the gallery, change a publication's visibility, archive it, copy the
 *   package-builder request, sync the federation listings); the render is packages/page.js and
 *   packages/rows.js.
 * @structure PackagesTab() — state (data, remote, expanded, versions, updates, installForm, filter) + handlers → renderPage(ctx)
 * @usage registered in profile.js TABS as id 'packages'
 * @version-history
 *   2026-12-05 -- An install or update refused with 409 DEPENDENCY_CHOICE_NEEDED asks which install of the
 *     shared package to use, in the dialog Get apps asks it with (views/appcat/choice-dialog.js), and the
 *     press after the choice sends it as dependency_instances.
 *   2026-12-04 -- The Distribution row's fold, and confirm in the ctx for its removals (packages/distribution.js).
 *   2026-12-03 -- A copy pulled from another server (upstream) is not among the owner's publications; its installed row names its author (app catalogue, B3).
 *   v2.8.1 -- 2026-12-03 -- A refusal is read by refusalMessage (/js/refusal-words.js): the shared words for its code, else the server's sentence; the page read the envelope's English sentence for an AI first.
 *   v2.8.0 -- 2026-11-27 -- The fold state of the page's two rows (a new package, how an agent installs),
 *     which were open sections (usability pass of the Settings pages).
 *   v2.7.0 — 2026-10-31 — A package its author sells to accounts: Buy (a checkout paid on Stripe's card
 *     page, finished when the page comes back, or with test money where the node runs it), and on the
 *     owner's own package the price, pause, end, the sales and a refund (packages/sale.js).
 *   v2.6.0 — 2026-10-16 — The other nodes' listings come from GET /v1/packages/tab (`remote`, what the
 *     last sync stored), not from the peer-signed GET a browser session cannot open; the sync toast
 *     names each server that did not answer (QA audit F1-04).
 *   v2.5.0 — 2026-10-04 — The owner's choice to approve the apps of someone else's package at install
 *     (`grant_apps`), ticked on the opened offer.
 *   v2.4.0 — 2026-10-01 — An opened offer reads the package's "what you get" sheet (GET
 *     /v1/packages/:group `sheet`), the install sends the settings typed on the row as `config`, and
 *     the toast says how many of the package's agents now wait for approval (guided journey P3).
 *   v2.3.0 — 2026-09-30 — The Check button asks the package's source first, and says when the update
 *     service has ended.
 *   v2.2.0 — 2026-09-30 — setAutoUpdate: the owner turns an installed copy's automatic update on or off
 *     here; it was reachable only through an AI or the install set.
 *   v2.1.0 — 2026-09-05 — A third road to a new package: pick your own apps and this node reads what
 *     each one loads. Update calls POST /v1/instances/:id/update instead of mapping every component
 *     to `replace` — the old shape overwrote whatever the owner had edited, and could not have known
 *     better, since the flag it would have had to read is only refreshed by opening the status route.
 *     And a draft can be published from its row, which nothing could do before.
 *   v2.0.0 — 2026-09-03 — Poster face (design canvas "AIMEAT Paketit-sivu", direction A): one page
 *     instead of three sub-views; what is on offer is every author's public package joined with its
 *     gallery listing, not the owner's own; the install name is asked on the row instead of a
 *     browser prompt; the update check answers in words on the opened row; the raw locale key and
 *     the emoji are gone; the Generator, removed in July, is no longer named.
 *   2026-08-25 — The data-map strip removed: the map describes an APP, and a package is an
 *     installer rather than the thing somebody opens to work on.
 *   v1.6.0 — 2026-07-16 — Mount folds the 3 LOCAL reads into ONE GET /v1/packages/tab.
 *   v1.0.0 — 2026-03-15 — initial implementation (Phase 6)
 */
import { h } from 'preact';
import htm from 'htm';
import { useState, useEffect, useCallback, useRef } from 'preact/hooks';
import { t } from '/js/i18n.js';
import { useConfirm } from '/components/Modal.js';
import { getNodeUrl, getSession } from '/js/services/auth.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { swallowed } from '/js/swallowed.js';
import { copyToClipboard } from '/js/utils.js';
import { apiGet } from '/js/api.js';
import * as pkgService from '/js/services/packages.js';
import { renderPage } from './packages/page.js';
import { x, joinOffers } from './packages/frame.js';
import { missingAsks } from './packages/sheet.js';
import { refusalMessage, refusalCode } from '/js/refusal-words.js';
import { ChoiceDialog, choicesOf } from '/views/appcat/choice-dialog.js';
import { pick } from '/views/appcat/get-state.js';

const html = htm.bind(h);

export default function PackagesTab({ session, showToast }) {
  const sess = session || getSession();
  const ownerName = sess?.owner || '';
  const isOperator = !!sess?.roles?.includes('operator');
  const { confirm, ConfirmUI } = useConfirm();
  const fileRef = useRef(null);
  const [data, setData] = useState(null);
  const [remote, setRemote] = useState([]);
  const [remoteEnabled, setRemoteEnabled] = useState(false);
  const [expanded, setExpanded] = useState(null);
  const [versions, setVersions] = useState({});
  const [updates, setUpdates] = useState({});
  const [installForm, setInstallForm] = useState(null);
  // group → the package's "what you get" sheet (GET /v1/packages/:group `sheet`), read when its row opens.
  const [sheets, setSheets] = useState({});
  // key → { componentId: { field: value } }: the settings the install asks, typed on the opened row.
  const [installConfig, setInstallConfig] = useState({});
  // The owner's choice per opened offer: approve the apps of someone else's package at install.
  const [grantApps, setGrantApps] = useState({});
  const [filter, setFilterState] = useState({ who: '', cat: '' });
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(20);
  const [busy, setBusy] = useState(false);
  const [compose, setCompose] = useState({ open: false, name: '', picked: [] });
  // The page's two rows that open in place: a new package, and how an agent installs.
  const [folds, setFolds] = useState({ new: false, ai: false, dist: false });
  const [myApps, setMyApps] = useState(null);   // null until the compose road is opened
  // group → the price typed on an own package's row; group → its sales (GET /v1/packages/:group/sales).
  const [priceForm, setPriceForm] = useState({});
  const [sales, setSales] = useState({});

  // { kind: 'install' | 'update', target, name, label, choices, picked }: the installs of a shared
  // package the owner chooses between, open while the dialog asks (views/appcat/choice-dialog.js).
  const [choosing, setChoosing] = useState(null);

  const fail = (e, fallback) => showToast?.(refusalMessage(e, fallback || t('profile.error')), true);
  /**
   * A refusal that asks which install of a shared package to use (409 DEPENDENCY_CHOICE_NEEDED) opens
   * the dialog that asks it; true when it did. `target` is the offer to install or the install to update.
   */
  const askChoice = (err, kind, target, name, label) => {
    const choices = refusalCode(err) === 'DEPENDENCY_CHOICE_NEEDED' ? choicesOf(err) : [];
    if (!choices.length) return false;
    setChoosing({ kind, target, name, label, choices, picked: {} });
    return true;
  };

  const load = useCallback(async () => {
    try {
      const r = await apiGet('/v1/packages/tab');
      setData(r?.data || { instances: { instances: [] }, packages: { packages: [] }, templates: { templates: [] }, available: { packages: [] } });
      // The other nodes' listings, as this node stored them at its last sync (`remote` on the same read).
      setRemote(r?.data?.remote?.templates ?? []);
      setRemoteEnabled(!!r?.data?.remote?.enabled);
    } catch (e) { swallowed('packages: tab', e); setData({ instances: { instances: [] }, packages: { packages: [] }, templates: { templates: [] }, available: { packages: [] } }); }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => onLiveUpdate(['packages'], load), [load]);

  const instances = data?.instances?.instances ?? [];
  // A copy pulled from another server (the app catalogue's install) holds `upstream`: it is not something
  // the owner published, so it is kept apart from their own publications and named by its author.
  const mine = data?.packages?.packages ?? [];
  const own = mine.filter((p) => !p.upstream);
  const pulledByGroup = Object.fromEntries(mine.filter((p) => p.upstream).map((p) => [p.packageGroupId, p]));
  const templates = data?.templates?.templates ?? [];
  // The owner's own package on sale is shown once, among their own, where its sale and sales are.
  const forSale = (data?.forSale?.packages ?? []).filter((p) => p.author !== ownerName);
  const offers = data ? joinOffers(data.available?.packages ?? [], templates, remote, forSale, data.purchases?.purchases ?? []) : [];
  const selling = data?.selling ?? {};
  const offerByGroup = Object.fromEntries(offers.map((o) => [o.group, o]));
  const ownByGroup = Object.fromEntries(own.map((p) => [p.packageGroupId, p]));
  const listingByGroup = Object.fromEntries(templates.map((l) => [l.packageGroupId, l]));

  const toggle = (key, item) => {
    if (expanded === key) { setExpanded(null); return; }
    setExpanded(key);
    if (key.startsWith('p:') && selling[item.packageGroupId]) loadSales(item.packageGroupId);
    if (key.startsWith('p:') && !versions[item.packageGroupId]) {
      pkgService.getPackageVersions(item.packageGroupId).then((r) => setVersions((m) => ({ ...m, [item.packageGroupId]: r?.data?.versions ?? [] }))).catch((e) => swallowed('packages: versions', e));
    }
    if (key.startsWith('i:') && !updates[item.id]) checkUpdate(item);
    if (key.startsWith('o:') && item.group && !item.remote && sheets[item.group] === undefined) {
      setSheets((m) => ({ ...m, [item.group]: null }));
      pkgService.getPackage(item.group)
        .then((r) => setSheets((m) => ({ ...m, [item.group]: r?.data?.sheet ?? false })))
        .catch((e) => { swallowed('packages: sheet', e); setSheets((m) => ({ ...m, [item.group]: false })); });
    }
  };
  const jumpTo = (group) => {
    const key = ownByGroup[group] ? 'p:' + group : 'o:' + group;
    setExpanded(key);
    setTimeout(() => document.getElementById('pk-row-' + group.replace(/[^a-z0-9]/gi, '-'))?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
  };

  /* ── Installed packages ──────────────────────────────────────────────────────────────────── */
  // `fromSource`: the button asks the package's source first (the repository a sold node bought it
  // from), as the daily check does. The comparison below reads only versions already on this node,
  // so without it the button said "no newer version" until the night's check had pulled one
  // (the shop's test, 2026-09-30). Opening a row compares locally and asks nobody.
  const checkUpdate = async (inst, fromSource = false) => {
    setUpdates((m) => ({ ...m, [inst.id]: { checking: true } }));
    try {
      if (fromSource) {
        const fresh = await pkgService.refreshFromSources();
        const mine = (fresh?.data?.outcomes ?? []).find((o) => o.instance_id === inst.id);
        if (mine?.result === 'updates_ended') { setUpdates((m) => ({ ...m, [inst.id]: { ended: true } })); return; }
        if (mine?.result === 'updated') { setUpdates((m) => ({ ...m, [inst.id]: undefined })); load(); return; }
      }
      const r = await pkgService.checkUpdate(inst.id);
      if (!r?.ok) { setUpdates((m) => ({ ...m, [inst.id]: { error: r?.error?.message || x('updateFailed') } })); return; }
      setUpdates((m) => ({ ...m, [inst.id]: { updateAvailable: !!r.data?.updateAvailable, latestVersion: r.data?.latestVersion } }));
    } catch (e) { setUpdates((m) => ({ ...m, [inst.id]: { error: e?.message || x('updateFailed') } })); }
  };
  // ONE DOOR, AND IT DECIDES WHAT IS SAFE. This used to fetch the instance and map every component
  // to `replace` (memory and translations aside), which overwrote whatever the owner had edited —
  // and it could not have known better, because the diff it would have had to read was reporting a
  // customisation flag that is only refreshed when somebody opens the status route. The node decides
  // now: what the owner edited comes back in `needsYou`, untouched.
  // `extra` carries the reader's answer to which install of a shared package to use (ChoiceDialog).
  const doUpdate = async (inst, extra) => {
    setBusy(true);
    try {
      const r = await pkgService.updateInstance(inst.id, extra);
      if (!r?.ok) { if (!askChoice(r, 'update', inst, inst.label || inst.packageGroupId)) fail(r); return; }
      const needs = r.data?.needsYou ?? [];
      const done = r.data?.applied?.updatedComponents?.length ?? 0;
      showToast?.(needs.length
        ? x('updatedSomeToast', { name: inst.label || inst.packageGroupId, n: done, kept: needs.length })
        : x('updatedToast', { name: inst.label || inst.packageGroupId }));
      setUpdates((m) => ({ ...m, [inst.id]: undefined }));
      load();
    } catch (e) { if (!askChoice(e, 'update', inst, inst.label || inst.packageGroupId)) fail(e); } finally { setBusy(false); }
  };
  const applyUpdate = (inst, upd) => {
    confirm(x('confirmUpdate', { version: upd.latestVersion }), () => doUpdate(inst), { title: x('applyUpdate') });
  };
  // The owner's own choice, the same one the install set or aimeat_package_instance_set makes:
  // on, the daily check updates this copy by itself; off, it tells the owner and waits.
  const setAutoUpdate = async (inst, on) => {
    setBusy(true);
    try {
      const r = await pkgService.setInstance(inst.id, { auto_update: on });
      if (!r?.ok) { fail(r); return; }
      showToast?.(x(on ? 'autoUpdateToastOn' : 'autoUpdateToastOff', { name: inst.label || inst.packageGroupId }));
      load();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const removeInstance = (inst) => {
    confirm(x('confirmRemove', { name: inst.label || inst.packageGroupId, n: (inst.installedComponents || []).length }), async () => {
      try {
        const r = await pkgService.removeInstance(inst.id, true);
        if (!r?.ok) { fail(r); return; }
        showToast?.(x('removedToast', { name: inst.label || inst.packageGroupId }));
        setExpanded(null);
        load();
      } catch (e) { fail(e); }
    }, { title: x('removeInstance'), danger: true });
  };

  /* ── Offers and own publications ─────────────────────────────────────────────────────────── */
  const setInstallLabel = (key, label) => setInstallForm({ key, label });
  const install = async (o, label, extra = {}) => {
    const key = ownByGroup[o.group] ? 'p:' + o.group : 'o:' + o.group;
    // A required setting left empty is said on the page, by its name, before anything is sent: the
    // node's refusal is written for an AI ("install again with config: …") and read wrong by a person.
    const missing = missingAsks({ sheets, installConfig }, o, key);
    if (missing.length) { showToast?.(x('asksMissing', { list: missing.join(', ') }), 'error'); return; }
    setBusy(key);
    try {
      // An empty optional field is left out, so the app's own default applies.
      const config = Object.fromEntries(Object.entries(installConfig[key] || {}).map(([c, fields]) =>
        [c, Object.fromEntries(Object.entries(fields).filter(([, v]) => String(v ?? '').trim() !== ''))]));
      // Ticked on someone else's package: approve its apps now. Left out, the node decides: your own
      // package's apps are approved, someone else's ask on their first visit.
      const r = await pkgService.installPackage(o.group, { label: (label || '').trim(), ...(Object.keys(config).length ? { config } : {}), ...(grantApps[key] ? { grant_apps: true } : {}), ...extra });
      if (!r?.ok) { if (!askChoice(r, 'install', o, (label || '').trim() || o.title, label)) fail(r); return; }
      const n = (r.data?.instance?.installedComponents || r.data?.installedComponents || []).length;
      const agents = (r.data?.agents_proposed ?? []).length;
      showToast?.(x('installedToast', { name: (label || '').trim() || o.title, n })
        + (agents ? ' ' + x('agentsWaitToast', { n: agents }) : ''));
      setInstallForm(null);
      setInstallConfig((m) => ({ ...m, [key]: undefined }));
      setGrantApps((m) => ({ ...m, [key]: undefined }));
      setExpanded(null);
      load();
      setTimeout(() => document.getElementById('pk-installed')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 100);
    } catch (e) { if (!askChoice(e, 'install', o, (label || '').trim() || o.title, label)) fail(e); } finally { setBusy(false); }
  };
  const download = async (group, name) => {
    try {
      const blob = await pkgService.exportPackageZip(group);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = `${name}.zip`;
      document.body.appendChild(a); a.click(); a.remove();
      URL.revokeObjectURL(url);
    } catch (e) { fail(e, x('exportFailed')); }
  };
  const setVisibility = async (p, visibility) => {
    setBusy(true);
    try {
      const r = await pkgService.updatePackage(p.packageGroupId, { visibility });
      if (!r?.ok) { fail(r); return; }
      showToast?.(visibility === 'public' ? x('madePublicToast', { name: p.name }) : x('madePrivateToast', { name: p.name }));
      load();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const propose = async (p) => {
    setBusy(true);
    try {
      const r = await pkgService.proposeAsTemplate(p.packageGroupId);
      if (!r?.ok) { fail(r); return; }
      showToast?.(x('proposedToast', { name: p.name }));
      load();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const archive = (p) => {
    confirm(x('confirmArchive', { name: p.name }), async () => {
      try {
        const r = await pkgService.archivePackageGroup(p.packageGroupId);
        if (!r?.ok) { fail(r); return; }
        showToast?.(x('archivedToast', { name: p.name }));
        setExpanded(null);
        load();
      } catch (e) { fail(e); }
    }, { title: x('archive'), danger: true });
  };

  // A package a compose left as a draft, or one an author took down, is made installable again.
  const publishOwn = async (p) => {
    setBusy(true);
    try {
      const r = await pkgService.setPackageStatus(p.packageGroupId, { status: 'published' });
      if (!r?.ok) { fail(r); return; }
      showToast?.(x('publishedToast', { name: p.name }));
      load();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  /* ── A package its author sells to accounts here: buy, price, sales, refund ──────────────── */

  // Buy: a checkout with the listing's line, paid on Stripe's own card page on the author's account
  // (the page comes back here with aimeat_checkout and stripe_session), or with the node's test money
  // where the operator turned it on. The node decides everything; the page only carries the answer.
  const buy = async (o, how) => {
    if (!o.buy) return;
    setBusy('buy:' + o.group);
    try {
      const s = await pkgService.openCheckout({ items: [o.buy], currency: o.buy.currency });
      const id = s?.data?.session?.id;
      if (!s?.ok || !id) { fail(s); return; }
      if (how === 'test') {
        const done = await pkgService.completeCheckout(id, { handler: 'test.money', instrument: 'card-ok' });
        if (!done?.ok) { fail(done); return; }
        showToast?.(x('sale.boughtToast', { name: o.title }));
        // The "what you get" sheet was the listing's (none); read it again now that the package is this account's.
        setSheets((m) => ({ ...m, [o.group]: null }));
        pkgService.getPackage(o.group).then((g) => setSheets((m) => ({ ...m, [o.group]: g?.data?.sheet ?? false })))
          .catch((e) => { swallowed('packages: sheet', e); setSheets((m) => ({ ...m, [o.group]: false })); });
        load();
        return;
      }
      const back = `${location.origin}/v1/profile?tab=packages`;
      const card = await pkgService.cardPage(id, back);
      if (!card?.ok || !card.data?.url) { fail(card); return; }
      location.assign(card.data.url);
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  // Back from the card page: finish the checkout the payment was for (the webhook does it when nobody comes back).
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    const id = q.get('aimeat_checkout');
    if (!id) return;
    const clean = () => { q.delete('aimeat_checkout'); q.delete('stripe_session'); q.delete('cancelled'); history.replaceState(null, '', `${location.pathname}?${q.toString()}`); };
    if (q.get('cancelled')) { showToast?.(x('sale.cancelledToast')); clean(); return; }
    const stripeSession = q.get('stripe_session');
    if (!stripeSession) { clean(); return; }
    pkgService.completeCheckout(id, { handler: 'com.stripe.checkout', instrument: stripeSession })
      .then((r) => { if (r?.ok) showToast?.(x('sale.paidToast')); else fail(r); load(); })
      .catch((e) => fail(e))
      .finally(clean);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the card page sent the person back
  }, []);
  // `?package=<group id>`: an app or a link opens that package's row (an app sends its person here to buy).
  const [linked, setLinked] = useState(() => new URLSearchParams(location.search).get('package'));
  useEffect(() => {
    if (!data || !linked) return;
    setLinked(null);
    // Opened the way its Open button opens it, so its "what you get" sheet is read too, then scrolled to.
    const offer = !ownByGroup[linked] ? offerByGroup[linked] : null;
    if (offer) { toggle('o:' + linked, offer); setTimeout(() => document.getElementById('pk-row-' + linked.replace(/[^a-z0-9]/gi, '-'))?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50); }
    else if (ownByGroup[linked]) jumpTo(linked);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the data the link names has arrived
  }, [data, linked]);
  const loadSales = (group) => {
    pkgService.getSales(group).then((r) => setSales((m) => ({ ...m, [group]: r?.ok ? r.data : { sales: [], totals: {} } }))).catch((e) => swallowed('packages: sales', e));
  };
  const savePrice = async (p, body, toast) => {
    setBusy(true);
    try {
      const r = await pkgService.setPrice(p.packageGroupId, body);
      if (!r?.ok) { fail(r); return; }
      showToast?.(toast);
      setPriceForm((m) => ({ ...m, [p.packageGroupId]: undefined }));
      load();
      loadSales(p.packageGroupId);
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const setPrice = (p, form) => {
    const amount = Number(String(form.amount).replace(',', '.'));
    if (!Number.isFinite(amount) || amount <= 0) { showToast?.(x('sale.amountInvalid'), true); return; }
    savePrice(p, { price: { amount: Math.round(amount * 1e6), currency: form.currency } }, x('sale.priceSavedToast', { name: p.name }));
  };
  const setSaleState = (p, state) => {
    if (state !== 'ended') { savePrice(p, { state }, x('sale.stateToast.' + state, { name: p.name })); return; }
    confirm(x('sale.confirmEnd', { name: p.name }), () => savePrice(p, { price: null }, x('sale.stateToast.ended', { name: p.name })), { title: x('sale.end'), danger: true });
  };
  const refund = (p, s) => {
    confirm(x('sale.confirmRefund', { buyer: s.buyer, name: p.name }), async () => {
      setBusy(true);
      try {
        const r = await pkgService.refundSale(p.packageGroupId, s.order);
        if (!r?.ok) { fail(r); return; }
        showToast?.(x('sale.refundedToast', { buyer: s.buyer }));
        loadSales(p.packageGroupId);
        load();
      } catch (e) { fail(e); } finally { setBusy(false); }
    }, { title: x('sale.refund'), danger: true });
  };

  /* ── A new package: from your own apps, the request, or a zip ────────────────────────────── */

  // The owner's own apps, read once and only when the compose road is opened. `own=true` is what
  // narrows GET /v1/apps to this caller; `requires` on each row is the dependency map, which is what
  // lets the road say what will be packaged and what will not before anything is pressed.
  const openCompose = async () => {
    setCompose({ open: true, name: '', picked: [] });
    if (myApps !== null) return;
    try {
      const r = await apiGet('/v1/apps?own=true&limit=200');
      setMyApps(r?.data?.apps ?? []);
    } catch (e) { swallowed('packages: own apps', e); setMyApps([]); }
  };
  const togglePick = (filename) => setCompose((c) => ({
    ...c,
    picked: c.picked.includes(filename) ? c.picked.filter((f) => f !== filename) : [...c.picked, filename],
  }));
  const doCompose = async () => {
    const name = (compose.name || '').trim();
    if (!name || compose.picked.length === 0) return;
    setBusy('compose');
    try {
      const r = await pkgService.composePackage({ name, apps: compose.picked });
      if (!r?.ok) { fail(r); return; }
      const expects = r.data?.expects || {};
      const named = [...(expects.cortex ?? []), ...(expects.packs ?? []), ...(expects.extensions ?? [])];
      showToast?.(named.length
        ? x('composedExpectsToast', { name, n: compose.picked.length, needs: named.join(', ') })
        : x('composedToast', { name, n: compose.picked.length }));
      setCompose({ open: false, name: '', picked: [] });
      load();
      setTimeout(() => document.getElementById('pk-own')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 100);
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const copyPrompt = async () => {
    setBusy('prompt');
    try {
      const r = await apiGet('/v1/prompts/package-builder');
      const content = r?.data?.content;
      if (!content) { fail(null, x('promptFailed')); return; }
      const ok = await copyToClipboard(content);
      showToast?.(ok === false ? x('copyFailed') : x('promptCopiedToast'), ok === false);
    } catch (e) { fail(e, x('promptFailed')); } finally { setBusy(false); }
  };
  const pickZip = () => fileRef.current?.click();
  const importZip = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    setBusy('import');
    try {
      const r = await pkgService.importPackageZip(file);
      showToast?.(x('importedToast', { name: r?.data?.name || r?.data?.package?.name || file.name }));
      load();
    } catch (err) { fail(err, x('importFailed')); } finally { setBusy(false); }
  };
  const syncRemote = async () => {
    setBusy('sync');
    try {
      const r = await pkgService.syncFederationTemplates();
      if (!r?.ok) { fail(r); return; }
      // Per peer: a server that did not answer is named, so "fetched" is said only of what was stored.
      const results = r.data?.syncResults ?? [];
      const missed = results.filter((s) => !s.stored).map((s) => s.node);
      if (!results.length) showToast?.(x('syncedNone'));
      else if (missed.length) showToast?.(x('syncedPartialToast', { ok: results.length - missed.length, failed: missed.length, names: missed.join(', ') }), true);
      else showToast?.(x('syncedToast'));
      load();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  /** The install or update again, with the installs the owner picked. */
  const confirmChoice = () => {
    const c = choosing;
    if (!c) return;
    setChoosing(null);
    const extra = { dependency_instances: c.picked };
    if (c.kind === 'update') doUpdate(c.target, extra);
    else install(c.target, c.label, extra);
  };
  /**
   * A shared package by the copy the owner holds: its catalogue name in the page's language, else its
   * package name; by its own short name when the page does not hold the copy.
   */
  const depName = (group) => {
    const ids = new Set((choosing?.choices.find((g) => g.group_id === group)?.instances ?? []).map((i) => i.instance_id));
    const held = instances.find((i) => ids.has(i.id))?.packageGroupId;
    const p = held ? (pulledByGroup[held] || ownByGroup[held]) : null;
    let catalogName = null;
    try { catalogName = JSON.parse(p?.manifest || 'null')?.catalog?.name ?? null; } catch (e) { swallowed('packages: catalogue name', e); }
    return pick(catalogName) || p?.name || String(group).split('::')[0];
  };
  const dialog = choosing ? html`<${ChoiceDialog} name=${choosing.name} kind=${choosing.kind} choices=${choosing.choices}
    picked=${choosing.picked} depName=${depName} onCancel=${() => setChoosing(null)} onConfirm=${confirmChoice}
    onChoose=${(g, v) => setChoosing((c) => (c ? { ...c, picked: { ...c.picked, [g]: v } } : c))} />` : null;

  const ctx = {
    nodeUrl: getNodeUrl(), ownerName, isOperator, remoteEnabled, showToast, confirm, ConfirmUI, fileRef,
    data, instances, own, offers, offerByGroup, ownByGroup, pulledByGroup, listingByGroup,
    expanded, versions, updates, installForm, filter, query, shown, busy,
    compose, myApps, sheets, installConfig, grantApps, folds,
    setFold: (k, open) => setFolds((f) => ({ ...f, [k]: open })),
    selling, sales, priceForm, testMoney: !!data?.checkout?.test_money,
    setPriceForm: (group, form) => setPriceForm((m) => ({ ...m, [group]: form })),
    buy, setPrice, setSaleState, refund,
    setGrantApps: (key, on) => setGrantApps((m) => ({ ...m, [key]: on })),
    setConfigValue: (key, componentId, field, value) => setInstallConfig((m) => ({
      ...m, [key]: { ...(m[key] || {}), [componentId]: { ...((m[key] || {})[componentId] || {}), [field]: value } },
    })),
    setComposeName: (name) => setCompose((c) => ({ ...c, name })),
    closeCompose: () => setCompose({ open: false, name: '', picked: [] }),
    openCompose, togglePick, doCompose, publishOwn,
    setFilter: (patch) => { setFilterState((f) => ({ ...f, ...patch })); setShown(20); },
    setQuery: (q) => { setQuery(q); setShown(20); },
    setShown,
    toggle, jumpTo, checkUpdate, applyUpdate, setAutoUpdate, removeInstance, setInstallLabel, install, download, setVisibility, propose, archive,
    copyPrompt, pickZip, importZip, syncRemote,
  };
  return html`${renderPage(ctx)}${dialog}`;
}
