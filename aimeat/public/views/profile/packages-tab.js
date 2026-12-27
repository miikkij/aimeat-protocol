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
 *   2026-12-25 -- The return from the card page goes through services/packages.js finishCheckout, as in Get apps
 *     (security review portion 56).
 *   2026-12-23 -- A toast and a question name an install as its row does (packages/rows.js installNameOf).
 *   2026-12-05 -- The installs that made a shared place (`sets` of the one read): the install names the
 *     person's place, the removal asks with what goes and what stays, and the page reads again when a
 *     row is written into such a place (packages/places.js).
 *   2026-12-05 -- An install or update refused with 409 DEPENDENCY_CHOICE_NEEDED asks which install of the
 *     shared package to use, in the dialog Get apps asks it with (views/profile/packages/choice-dialog.js), and the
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
import { removalWords } from './packages/places.js';
import { refusalMessage, refusalCode } from '/js/refusal-words.js';
import { ChoiceDialog, choicesOf } from '/views/profile/packages/choice-dialog.js';
import { packageNameOf, installNameOf, sourceOf } from './packages/rows.js';

const html = htm.bind(h);

export default function PackagesTab({ session, showToast }) {
  const sess = session || getSession();
  const ownerName = sess?.owner || '';
  const isOperator = !!sess?.roles?.includes('operator');
  const { confirm, ConfirmUI } = useConfirm();
  const fileRef = useRef(null);
  const [data, setData] = useState(null);
  const [expanded, setExpanded] = useState(null);
  const [versions, setVersions] = useState({});
  const [updates, setUpdates] = useState({});
  // The name typed on one's own package's row, for an install of it.
  const [installForm, setInstallForm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [compose, setCompose] = useState({ open: false, name: '', picked: [] });
  // The page's two rows that open in place: a new package, and how an agent installs.
  const [folds, setFolds] = useState({ new: false, ai: false, dist: false });
  const [myApps, setMyApps] = useState(null);   // null until the compose road is opened
  // group → the price typed on an own package's row; group → its sales (GET /v1/packages/:group/sales).
  const [priceForm, setPriceForm] = useState({});
  const [sales, setSales] = useState({});

  // { kind: 'install' | 'update', target, name, label, choices, picked }: the installs of a shared
  // package the owner chooses between, open while the dialog asks (views/profile/packages/choice-dialog.js).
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
    } catch (e) { swallowed('packages: tab', e); setData({ instances: { instances: [] }, packages: { packages: [] }, templates: { templates: [] }, available: { packages: [] } }); }
  }, []);
  useEffect(() => { load(); }, [load]);
  // `organisms` too: a row written into a place a package made changes what its installed row says.
  useEffect(() => onLiveUpdate(['packages', 'instances', 'organisms'], load), [load]);

  const instances = data?.instances?.instances ?? [];
  // The installs that made a shared place and a workspace, as they stand now (GET /v1/packages/tab `sets`).
  const sets = data?.sets ?? [];
  // A copy pulled from another server (the app catalogue's install) holds `upstream`: it is not something
  // the owner published, so it is kept apart from their own publications and named by its author.
  const mine = data?.packages?.packages ?? [];
  const own = mine.filter((p) => !p.upstream);
  const pulledByGroup = Object.fromEntries(mine.filter((p) => p.upstream).map((p) => [p.packageGroupId, p]));
  const templates = data?.templates?.templates ?? [];
  // The owner's own package on sale is shown once, among their own, where its sale and sales are.
  const forSale = (data?.forSale?.packages ?? []).filter((p) => p.author !== ownerName);
  // The packages of this node an install can come from: what an installed row names and compares its
  // version with. They are not listed here; new packages are got from Get apps (Jouni, 2026-12-05).
  const offers = data ? joinOffers(data.available?.packages ?? [], templates, [], forSale, data.purchases?.purchases ?? []) : [];
  const selling = data?.selling ?? {};
  const offerByGroup = Object.fromEntries(offers.map((o) => [o.group, o]));
  const ownByGroup = Object.fromEntries(own.map((p) => [p.packageGroupId, p]));
  /** An install by the name its row shows, for a toast or a question. */
  const nameOfInstall = (inst) => installNameOf(sourceOf({ ownByGroup, pulledByGroup, offerByGroup }, inst), inst);
  const listingByGroup = Object.fromEntries(templates.map((l) => [l.packageGroupId, l]));

  const toggle = (key, item) => {
    if (expanded === key) { setExpanded(null); return; }
    setExpanded(key);
    if (key.startsWith('p:') && selling[item.packageGroupId]) loadSales(item.packageGroupId);
    if (key.startsWith('p:') && !versions[item.packageGroupId]) {
      pkgService.getPackageVersions(item.packageGroupId).then((r) => setVersions((m) => ({ ...m, [item.packageGroupId]: r?.data?.versions ?? [] }))).catch((e) => swallowed('packages: versions', e));
    }
    if (key.startsWith('i:') && !updates[item.id]) checkUpdate(item);
  };
  /** One's own package: open its row and scroll to it. */
  const jumpTo = (group) => {
    setExpanded('p:' + group);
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
      // Pressed, the check answers in a toast too: the row's own line may already have said the same,
      // and a press that changes nothing on the screen reads as a press that did nothing.
      const name = nameOfInstall(inst);
      if (fromSource) {
        const fresh = await pkgService.refreshFromSources();
        const mine = (fresh?.data?.outcomes ?? []).find((o) => o.instance_id === inst.id);
        if (mine?.result === 'updates_ended') { setUpdates((m) => ({ ...m, [inst.id]: { ended: true } })); showToast?.(x('updatesEnded')); return; }
        if (mine?.result === 'updated') { setUpdates((m) => ({ ...m, [inst.id]: undefined })); showToast?.(x('updatedToast', { name })); load(); return; }
      }
      const r = await pkgService.checkUpdate(inst.id);
      if (!r?.ok) { setUpdates((m) => ({ ...m, [inst.id]: { error: r?.error?.message || x('updateFailed') } })); return; }
      setUpdates((m) => ({ ...m, [inst.id]: { updateAvailable: !!r.data?.updateAvailable, latestVersion: r.data?.latestVersion } }));
      if (fromSource) showToast?.(r.data?.updateAvailable ? x('checkedNewerToast', { name }) : x('checkedNoneToast', { name }));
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
      if (!r?.ok) { if (!askChoice(r, 'update', inst, nameOfInstall(inst))) fail(r); return; }
      const needs = r.data?.needsYou ?? [];
      const done = r.data?.applied?.updatedComponents?.length ?? 0;
      showToast?.(needs.length
        ? x('updatedSomeToast', { name: nameOfInstall(inst), n: done, kept: needs.length })
        : x('updatedToast', { name: nameOfInstall(inst) }));
      setUpdates((m) => ({ ...m, [inst.id]: undefined }));
      load();
    } catch (e) { if (!askChoice(e, 'update', inst, nameOfInstall(inst))) fail(e); } finally { setBusy(false); }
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
      showToast?.(x(on ? 'autoUpdateToastOn' : 'autoUpdateToastOff', { name: nameOfInstall(inst) }));
      load();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const removeInstance = (inst) => {
    confirm(x('confirmRemove', { name: nameOfInstall(inst), n: (inst.installedComponents || []).length }), async () => {
      try {
        const r = await pkgService.removeInstance(inst.id, true);
        if (!r?.ok) { fail(r); return; }
        showToast?.(x('removedToast', { name: nameOfInstall(inst) }));
        setExpanded(null);
        load();
      } catch (e) { fail(e); }
    }, { title: x('removeInstance'), danger: true });
  };

  // An install that made a shared place: the question says what goes and what stays, from the plan the
  // server made (`removal`), and the answer says what stayed.
  const removeSet = (s) => {
    const words = removalWords(s);
    confirm([x('place.confirmRemove', { name: s.name }), words.goes, words.stays].filter(Boolean).join(' '), async () => {
      setBusy(true);
      try {
        const r = await pkgService.removeSetInstall(s.set_id);
        if (!r?.ok) { fail(r); return; }
        const kept = (r.data?.removal?.kept ?? []).filter((k) => !k.workspace).map((k) => `"${k.place}"`);
        showToast?.(kept.length ? x('place.removedKeptToast', { name: s.install_name || s.name, places: kept.join(', ') }) : x('removedToast', { name: s.install_name || s.name }));
        setExpanded(null);
        load();
      } catch (e) { fail(e); } finally { setBusy(false); }
    }, { title: x('removeInstance'), danger: true });
  };
  // The example rows that are still examples go; a row the person wrote or changed is never among them.
  const clearExamples = (s) => {
    confirm(x('place.clearConfirm', { n: s.examples_left }), async () => {
      setBusy(true);
      try {
        const r = await pkgService.clearSetExamples(s.set_id);
        if (!r?.ok) { fail(r); return; }
        showToast?.(x('place.clearedToast', { n: r.data?.removed ?? 0 }));
        load();
      } catch (e) { fail(e); } finally { setBusy(false); }
    }, { title: x('place.clearBtn') });
  };
  const showSet = (s) => {
    setExpanded('s:' + s.set_id);
    setTimeout(() => document.getElementById('pk-installed')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
  };

  /* ── One's own publications ──────────────────────────────────────────────────────────────── */
  const setInstallLabel = (key, label) => setInstallForm({ key, label });
  // An install of one's own package, under the name typed on its row. Its apps are approved by the
  // node (it is the owner's own); other packages are installed from Get apps.
  const install = async (o, label, extra = {}) => {
    const key = 'p:' + o.group;
    setBusy(key);
    try {
      // A package that makes a shared place: the name typed on the row is the person's name for the
      // place, and the answer says what was made (packages/places.js).
      if (o.places?.length) {
        const name = (label || '').trim();
        const r = await pkgService.installPackage(o.group, { ...(name ? { organism_names: { [o.places[0].key]: name } } : {}), ...extra });
        if (!r?.ok) { if (!askChoice(r, 'install', o, name || o.title, label)) fail(r); return; }
        const made = (r.data?.places ?? []).map((pl) => pl.name).join(', ');
        showToast?.(x('place.installedToast', { name: o.title, place: made || name || o.places[0].name }));
        setInstallForm(null);
        setExpanded(r.data?.set_id ? 's:' + r.data.set_id : null);
        load();
        setTimeout(() => document.getElementById('pk-installed')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 100);
        return;
      }
      const r = await pkgService.installPackage(o.group, { label: (label || '').trim(), ...extra });
      if (!r?.ok) { if (!askChoice(r, 'install', o, (label || '').trim() || o.title, label)) fail(r); return; }
      const n = (r.data?.instance?.installedComponents || r.data?.installedComponents || []).length;
      const agents = (r.data?.agents_proposed ?? []).length;
      showToast?.(x('installedToast', { name: (label || '').trim() || o.title, n })
        + (agents ? ' ' + x('agentsWaitToast', { n: agents }) : ''));
      setInstallForm(null);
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

  /* ── One's own package on sale to accounts here: price, sales, refund ────────────────────── */

  // Buying moved to Get apps (views/profile/packages/get-state.js buy). A card page that a payment started here
  // before the move still comes back to this address, so the return is still finished here.
  // Back from the card page: finish the checkout the payment was for (the webhook does it when nobody comes back).
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    const id = q.get('aimeat_checkout');
    if (!id) return;
    if (q.get('cancelled')) { showToast?.(x('sale.cancelledToast')); pkgService.leaveCardReturn(); return; }
    const stripeSession = q.get('stripe_session');
    if (!stripeSession) { pkgService.leaveCardReturn(); return; }
    pkgService.finishCheckout(id, stripeSession)
      .then((done) => showToast?.(x(done.state === 'completed' ? 'sale.paidToast' : 'sale.completingToast')))
      .catch((e) => fail(e))
      // Read again however it ended: the list says what the person owns.
      .finally(() => load());
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the card page sent the person back
  }, []);
  // `?package=<group id>` (a notice, an app that sends its person to buy): one's own package opens in its
  // row, an install of it opens that install, and any other package opens its page in Get apps, where
  // new packages are got (Jouni, 2026-12-05).
  const [linked, setLinked] = useState(() => new URLSearchParams(location.search).get('package'));
  useEffect(() => {
    if (!data || !linked) return;
    setLinked(null);
    if (ownByGroup[linked]) { jumpTo(linked); return; }
    const inst = instances.find((i) => i.packageGroupId === linked);
    if (inst) {
      toggle('i:' + inst.id, inst);
      setTimeout(() => document.getElementById('pk-installed')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
      return;
    }
    location.replace(`/v1/appcat?view=get&entry=${encodeURIComponent(linked)}`);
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
    const held = instances.find((i) => ids.has(i.id));
    return packageNameOf(held ? sourceOf({ ownByGroup, pulledByGroup, offerByGroup }, held) : null, group);
  };
  const dialog = choosing ? html`<${ChoiceDialog} name=${choosing.name} kind=${choosing.kind} choices=${choosing.choices}
    picked=${choosing.picked} depName=${depName} onCancel=${() => setChoosing(null)} onConfirm=${confirmChoice}
    onChoose=${(g, v) => setChoosing((c) => (c ? { ...c, picked: { ...c.picked, [g]: v } } : c))} />` : null;

  const ctx = {
    nodeUrl: getNodeUrl(), ownerName, isOperator, showToast, confirm, ConfirmUI, fileRef,
    data, instances, sets, removeSet, showSet, clearExamples, own, offers, offerByGroup, ownByGroup, pulledByGroup, listingByGroup,
    expanded, versions, updates, installForm, busy,
    compose, myApps, folds,
    setFold: (k, open) => setFolds((f) => ({ ...f, [k]: open })),
    selling, sales, priceForm,
    setPriceForm: (group, form) => setPriceForm((m) => ({ ...m, [group]: form })),
    setPrice, setSaleState, refund,
    setComposeName: (name) => setCompose((c) => ({ ...c, name })),
    closeCompose: () => setCompose({ open: false, name: '', picked: [] }),
    openCompose, togglePick, doCompose, publishOwn,
    toggle, jumpTo, checkUpdate, applyUpdate, setAutoUpdate, removeInstance, setInstallLabel, install, download, setVisibility, propose, archive,
    copyPrompt, pickZip, importZip,
  };
  return html`${renderPage(ctx)}${dialog}`;
}
