/**
 * @file public/views/profile/extensions-tab.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Extensions page: the builder's catalogue of the server extensions and cortexes
 *   on this node, what each offers an app and who uses it. This file is the state and the
 *   handlers; the render is extensions/page.js (the page) and extensions/rows.js (a row and what
 *   opens under it). Loads the two lists and the two prompts from the node, a row's detail when it
 *   is opened, the scheduler's jobs once for the last runs, and the dependency map before a delete
 *   so the confirm can name the apps that would break. An opened server extension of the owner's own
 *   also loads what it reads when it runs with nobody present, which only the account holder in
 *   person may read or change.
 * @structure ExtensionsTab
 * @usage <ExtensionsTab session={session} showToast={showToast} />
 * @version-history
 *   v2.3.2 — 2026-12-26 — Every call and every key uses the exact address (js/component-address.js): with
 *     two of one short name, a row showed the other's details and its buttons could reach the other.
 *   v2.3.1 — 2026-12-12 — Removing an extension or a cortex and deleting an instance work: each awaited
 *     useConfirm with its options where the action to run goes, so the dialog had no title and no
 *     danger tone and its yes threw instead of deleting. The action now runs on yes.
 *   v2.3.0 — 2026-12-10 — An own extension's secrets for everyone who uses it: the person's vault is read
 *     when an own extension opens (vault), a picker per extension (sharedPick), and setShared sends the list.
 *   v2.2.1 — 2026-12-03 — A refusal is read by refusalMessage (/js/refusal-words.js): the shared words for its code, else the server's sentence; the page read the envelope's English sentence for an AI first.
 *   v2.2.0 — 2026-11-27 — Usability pass: the cortexes and "A new extension or cortex" are folds
 *     whose open state lives here (cxOpen, newOpen); "Add from files" and the menu find open the fold
 *     they need. A refusal is said by its code in the page's words (refusalText) instead of the
 *     server's English sentence.
 *   v2.1.0 — 2026-10-20 — An opened extension of your own shows who wrote its code and what it reads
 *     when it runs on its own, with the control that changes it (readers, setReader).
 *   2026-10-16 — The menu find opens one extension or cortex here (useOpenItem, js/open-item.js).
 *   v1.x — 2026-02 → 2026-08 — Cards: cortexes with bundled installs and a maturity badge, server
 *     extensions with an inline detail view; a copied prompt built in the browser.
 *   v2.0.0 — 2026-09-03 — Poster face (design canvas "AIMEAT Laajennukset-sivu", third round):
 *     rows with what it does, who uses it (the dependency map), a green dot for active; opened in
 *     place with the actions, a test panel, the pinned address, instances, settings, schedules with
 *     their last runs, kept versions; the cortex's script tag pinned to its version; both prompts
 *     from the node; the delete confirm names the dependents.
 */
import { useState, useEffect, useCallback } from 'preact/hooks';
import { onLiveUpdate } from '/lib/live-updates.js';
import { t } from '/js/i18n.js';
import { useConfirm } from '/components/Modal.js';
import * as cortexService from '/js/services/cortex.js';
import * as v8Ext from '/js/services/extensions.js';
import { apiGet, apiPost } from '/js/api.js';
import { getNodeUrl, getSession } from '/js/services/auth.js';
import { fetchServerExtensionPrompt, fetchCortexPrompt } from './extensions-tab.prompts.js';
import { swallowed } from '/js/swallowed.js';
import { useOpenItem } from '/js/open-item.js';
import { addressOf, findByAddress, sharedNames } from '/js/component-address.js';
import { renderPage } from './extensions/page.js';
import { x, appName, refusalText } from './extensions/frame.js';
import { refusalMessage } from '/js/refusal-words.js';

const emptyForm = () => ({ open: false, kind: 'extension', manifest: '', files: [{ name: '', code: '' }] });

export default function ExtensionsTab({ session, showToast }) {
  const sess = session || getSession();
  const { confirm, ConfirmUI } = useConfirm();
  const [extensions, setExtensions] = useState(null);
  const [cortexes, setCortexes] = useState(null);
  const [extPrompt, setExtPrompt] = useState('');
  const [cortexPrompt, setCortexPrompt] = useState('');
  const [jobs, setJobs] = useState([]);
  const [expanded, setExpanded] = useState(null);
  const [details, setDetails] = useState({});
  const [instances, setInstances] = useState({});
  // Per extension address: the answer of /v1/extensions/:name/unattended-reader, or null while it loads.
  const [readers, setReaders] = useState({});
  // The person's own vault (names and addresses, never a value), read when an own extension opens,
  // and per extension the secret chosen in its "for everyone" picker.
  const [vault, setVault] = useState(null);
  const [sharedPick, setSharedPickState] = useState({});
  const [busy, setBusy] = useState(null);
  const [extFilter, setExtFilterState] = useState({ who: 'mine', state: '', kind: '', instances: false });
  const [cxFilter, setCxFilterState] = useState({ who: 'mine', part: '', pub: false });
  const [extQuery, setExtQuery] = useState('');
  const [cxQuery, setCxQuery] = useState('');
  const [extShown, setExtShown] = useState(20);
  const [cxShown, setCxShown] = useState(20);
  const [test, setTest] = useState(null);
  const [newInstanceId, setNewInstanceId] = useState('');
  const [form, setFormState] = useState(emptyForm());
  const [shown, setShown] = useState(null);
  // The two folds: the cortex list (a fold while the person has none of their own) and the way to a new one.
  const [cxOpen, setCxOpen] = useState(false);
  const [newOpen, setNewOpen] = useState(false);

  const fail = (e, fallback) => showToast?.(refusalText(e, fallback), true);

  const load = useCallback(async () => {
    const [extRes, cxRes] = await Promise.all([
      v8Ext.listV8Extensions().catch((e) => { swallowed('extensions: list', e); return null; }),
      cortexService.listExtensions().catch((e) => { swallowed('extensions: cortex list', e); return null; }),
    ]);
    setExtensions(Array.isArray(extRes) ? extRes : []);
    setCortexes(cxRes?.extensions || []);
  }, []);

  const owner = sess?.owner || '';
  useEffect(() => {
    load();
    fetchServerExtensionPrompt({ owner }).then((p) => setExtPrompt(p || '')).catch((e) => swallowed('extensions: prompt', e));
    fetchCortexPrompt({ owner }).then((p) => setCortexPrompt(p || '')).catch((e) => swallowed('extensions: cortex prompt', e));
    apiGet('/v1/schedules').then((r) => setJobs(r?.data?.extensions || [])).catch((e) => swallowed('extensions: schedules', e));
  }, [load, owner]);
  useEffect(() => onLiveUpdate(null, load), [load]);

  /* ── Opening a row: its detail is fetched once and kept ─────────────────────────────────── */

  const loadExtDetail = async (ext) => {
    try {
      const [r, inst] = await Promise.all([v8Ext.getV8Extension(addressOf(ext)), ext.instances?.supported ? v8Ext.listInstances(addressOf(ext)) : Promise.resolve(null)]);
      const d = r?.data?.extension || r?.data || r;
      setDetails((m) => ({ ...m, ['ext:' + addressOf(ext)]: d && !d.error ? d : { error: d?.error?.message || t('profile.error') } }));
      if (inst) setInstances((m) => ({ ...m, [addressOf(ext)]: Array.isArray(inst) ? inst : [] }));
    } catch (e) { setDetails((m) => ({ ...m, ['ext:' + addressOf(ext)]: { error: e?.message || t('profile.error') } })); }
    // Only the account holder in person reaches this door, and only for an extension they may
    // manage; an agent session, an app grant and somebody else's extension get 403 or 404. The
    // server's own answer decides, so the page asks and leaves the two lines out when it is refused.
    v8Ext.getUnattendedReader(addressOf(ext))
      .then((r) => { if (r) setReaders((m) => ({ ...m, [addressOf(ext)]: r })); })
      .catch((e) => swallowed('extensions: unattended reader', e));
    // The person's own vault, for the secrets an own extension may use for everyone: names and
    // addresses only. Read again with every own detail, so a secret stored a moment ago is offered.
    if (ext.installedBy === sess?.owner) {
      v8Ext.listOwnSecrets().then(setVault).catch((e) => swallowed('extensions: own secrets', e));
    }
  };
  const loadCortexDetail = async (cx) => {
    const d = await cortexService.getExtensionDetail(addressOf(cx));
    setDetails((m) => ({ ...m, ['cx:' + addressOf(cx)]: d || { error: t('profile.error') } }));
  };
  const toggleExt = (ext) => {
    const key = 'ext:' + addressOf(ext);
    if (expanded === key) { setExpanded(null); setTest(null); return; }
    setExpanded(key); setTest(null);
    if (!details[key]) loadExtDetail(ext);
  };
  const toggleCortex = (cx) => {
    const key = 'cx:' + addressOf(cx);
    if (expanded === key) { setExpanded(null); return; }
    setExpanded(key);
    if (!details[key]) loadCortexDetail(cx);
  };
  // The menu find opens one extension ('ext:<address>') or cortex ('cx:<address>') (js/open-item.js);
  // an open one stays open.
  useOpenItem('extensions', (key) => {
    const id = key.slice(key.indexOf(':') + 1);
    if (key.startsWith('ext:')) {
      const ext = findByAddress(extensions, id, (e) => e.installedBy === owner);
      if (ext && expanded !== 'ext:' + addressOf(ext)) toggleExt(ext);
    } else if (key.startsWith('cx:')) {
      const cx = findByAddress(cortexes, id, (c) => c.installed_by === owner);
      if (cx && expanded !== 'cx:' + addressOf(cx)) { setCxOpen(true); toggleCortex(cx); }
    }
  }, extensions !== null && cortexes !== null);

  /* ── Doors on a server extension ─────────────────────────────────────────────────────────── */

  const withBusy = async (key, fn, doneMsg) => {
    setBusy(key);
    try {
      const r = await fn();
      if (r && r.ok === false) { fail(r); return false; }
      if (doneMsg) showToast?.(doneMsg);
      await load();
      return true;
    } catch (e) { fail(e); return false; } finally { setBusy(null); }
  };
  const activateExt = (ext) => withBusy('ext:' + addressOf(ext), () => v8Ext.activateV8Extension(addressOf(ext)), x('toastActivated', { name: ext.name }));
  const deactivateExt = (ext) => withBusy('ext:' + addressOf(ext), () => v8Ext.deactivateV8Extension(addressOf(ext)), x('toastDeactivated', { name: ext.name }));

  /**
   * What the extension reads when it runs with nobody present. The PATCH is followed by a read of the
   * same door, so the lines say what the server holds and not what was asked for.
   */
  const setReader = async (ext, authority) => {
    if (readers[addressOf(ext)]?.authority === authority) return;
    setBusy('reader:' + addressOf(ext));
    try {
      await v8Ext.setUnattendedReader(addressOf(ext), authority);
      const fresh = await v8Ext.getUnattendedReader(addressOf(ext));
      if (fresh) setReaders((m) => ({ ...m, [addressOf(ext)]: fresh }));
      showToast?.(x(authority === 'installer' ? 'toastReaderInstaller' : 'toastReaderOwner', { name: ext.name }));
    } catch (e) { fail(e); } finally { setBusy(null); }
  };

  /**
   * The installer's own secrets this extension uses for everyone who calls it. The whole list is
   * sent; the detail and the vault are read again, so the row says what the server holds.
   */
  const setShared = async (ext, names, secret, on) => {
    setBusy('shared:' + addressOf(ext));
    try {
      await v8Ext.setSharedVaultSecrets(addressOf(ext), names);
      if (on) setSharedPickState((m) => ({ ...m, [addressOf(ext)]: '' }));
      await loadExtDetail(ext);
      showToast?.(x(on ? 'toastSharedOn' : 'toastSharedOff', { name: ext.name, secret }));
    } catch (e) { fail(e); } finally { setBusy(null); }
  };

  /** Who breaks if this goes: the dependency map's answer, so the confirm can say it. */
  const dependentsOf = async (kind, address) => {
    try {
      const r = await apiGet(`/v1/dependencies?${kind}=${encodeURIComponent(address)}`);
      const u = r?.data?.used_by || {};
      const apps = (u.apps || []).map((a) => appName(`${a.owner}/${a.filename}`));
      const hidden = (u.apps_total || 0) - apps.length;
      return [...apps, ...(hidden > 0 ? [x('usedMore', { n: hidden })] : []), ...(u.cortexes || []).map((c) => `${x('cortexWord')} ${c}`)];
    } catch (e) { swallowed('extensions: dependents', e); return []; }
  };
  const removeExt = async (ext) => {
    const deps = await dependentsOf('extension', addressOf(ext));
    const body = deps.length ? x('confirmRemoveDeps', { name: ext.name, list: deps.join(', ') }) : x('confirmRemove', { name: ext.name });
    // useConfirm takes the action to run on yes (components/Modal.js): awaited with its options in
    // that place, the dialog had no title and no danger tone, and its yes removed nothing.
    confirm(body, async () => {
      if (expanded === 'ext:' + addressOf(ext)) setExpanded(null);
      await withBusy('ext:' + addressOf(ext), () => v8Ext.deleteV8Extension(addressOf(ext)), x('toastRemoved', { name: ext.name }));
    }, { title: x('removeExt'), confirmLabel: x('removeExt'), danger: true });
  };
  const createInstance = async (ext) => {
    const id = newInstanceId.trim();
    if (!id) return;
    const ok = await withBusy('ext:' + addressOf(ext), () => v8Ext.createInstance(addressOf(ext), id), x('toastInstanceCreated', { id }));
    if (ok) { setNewInstanceId(''); loadExtDetail(ext); }
  };
  const deleteInstance = (ext, id) => confirm(x('confirmDeleteInstance', { id }), async () => {
    const ok = await withBusy('ext:' + addressOf(ext), () => v8Ext.deleteInstance(addressOf(ext), id), x('toastInstanceDeleted', { id }));
    if (ok) loadExtDetail(ext);
  }, { title: x('deleteInstance', { id }), confirmLabel: x('deleteInstance', { id }), danger: true });

  /* ── The test panel: one action, an input, the answer and the time it took ──────────────── */

  const toggleTest = (ext, action) => {
    if (test && test.ext === addressOf(ext) && test.actionId === action.id) { setTest(null); return; }
    const schema = action.inputSchema || action.input || {};
    const props = schema.properties || {};
    const sample = {};
    for (const [k, v] of Object.entries(props)) sample[k] = v?.type === 'number' || v?.type === 'integer' ? 0 : v?.type === 'boolean' ? false : v?.type === 'array' ? [] : v?.type === 'object' ? {} : '';
    setTest({ ext: addressOf(ext), actionId: action.id, input: JSON.stringify(sample, null, 2), running: false, result: null, elapsed: 0 });
  };
  const setTestInput = (input) => setTest((s) => (s ? { ...s, input } : s));
  const runTest = async (ext) => {
    if (!test) return;
    let input;
    try { input = test.input.trim() ? JSON.parse(test.input) : {}; } catch { showToast?.(x('testBadJson'), true); return; }
    setTest((s) => ({ ...s, running: true, result: null }));
    const t0 = performance.now();
    try {
      const r = await v8Ext.executeAction(addressOf(ext), test.actionId, input);
      const elapsed = Math.round(performance.now() - t0);
      setTest((s) => ({ ...s, running: false, elapsed, result: { ok: r?.ok !== false, text: JSON.stringify(r?.data ?? r?.error ?? r, null, 2) } }));
    } catch (e) {
      setTest((s) => ({ ...s, running: false, elapsed: Math.round(performance.now() - t0), result: { ok: false, text: refusalMessage(e) } }));
    }
  };

  /* ── Doors on a cortex ───────────────────────────────────────────────────────────────────── */

  const activateCortex = (cx) => withBusy('cx:' + addressOf(cx), () => cortexService.activateExtension(addressOf(cx)), x('toastActivated', { name: cx.name }));
  const deactivateCortex = (cx) => withBusy('cx:' + addressOf(cx), () => cortexService.deactivateExtension(addressOf(cx)), x('toastDeactivated', { name: cx.name }));
  const toggleVisibility = (cx) => withBusy('cx:' + addressOf(cx), () => cortexService.toggleVisibility(addressOf(cx), cx.visibility), cx.visibility === 'public' ? x('toastPrivate', { name: cx.name }) : x('toastPublished', { name: cx.name }));
  const removeCortex = async (cx) => {
    const deps = await dependentsOf('cortex', addressOf(cx));
    const body = deps.length ? x('confirmRemoveDeps', { name: cx.name, list: deps.join(', ') }) : x('confirmRemove', { name: cx.name });
    confirm(body, async () => {
      if (expanded === 'cx:' + addressOf(cx)) setExpanded(null);
      await withBusy('cx:' + addressOf(cx), () => cortexService.uninstallExtension(addressOf(cx)), x('toastRemoved', { name: cx.name }));
    }, { title: x('removeCortex'), confirmLabel: x('removeCortex'), danger: true });
  };

  /* ── The install form: a manifest and its files, as an extension or as a cortex ─────────── */

  const setForm = (patch) => setFormState((f) => ({ ...f, ...patch }));
  // The form stands inside the fold "A new extension or cortex": opening the form opens the fold too.
  const setFormOpen = (open) => { setFormState((f) => ({ ...f, open })); if (open) setNewOpen(true); };
  const setFormFile = (i, patch) => setFormState((f) => ({ ...f, files: f.files.map((file, j) => (j === i ? { ...file, ...patch } : file)) }));
  const addFormFile = () => setFormState((f) => ({ ...f, files: [...f.files, { name: '', code: '' }] }));
  const installFromForm = async () => {
    const manifest = form.manifest.trim();
    if (!manifest) { showToast?.(x('formNeedsManifest'), true); return; }
    const files = {};
    for (const f of form.files) if (f.name.trim() && f.code) files[f.name.trim()] = f.code;
    setBusy('install');
    try {
      let r;
      if (form.kind === 'cortex') {
        r = await cortexService.installExtension(manifest, files);
      } else {
        r = await apiPost('/v1/extensions', { manifest, scripts: files });
      }
      if (!r || r.ok === false) { fail(r, x('installFailed')); return; }
      const name = r.data?.extension?.name || r.data?.name || '';
      showToast?.(x('toastInstalled', { name }));
      setFormState(emptyForm());
      await load();
    } catch (e) { fail(e, x('installFailed')); } finally { setBusy(null); }
  };

  const ctx = {
    session: sess, nodeUrl: getNodeUrl(), showToast, ConfirmUI,
    extensions, cortexes, extPrompt, cortexPrompt, jobs,
    sharedExt: sharedNames(extensions), sharedCx: sharedNames(cortexes),
    expanded, details, instances, readers, busy, test, newInstanceId, form, shown, cxOpen, newOpen,
    vault, sharedPick, setSharedPick: (ext, name) => setSharedPickState((m) => ({ ...m, [addressOf(ext)]: name })), setShared,
    toggleCxOpen: () => setCxOpen((o) => !o), toggleNewOpen: () => setNewOpen((o) => !o),
    extFilter, cxFilter, extQuery, cxQuery, extShown, cxShown,
    setExtFilter: (patch) => { setExtFilterState((f) => ({ ...f, ...patch })); setExtShown(20); },
    setCxFilter: (patch) => { setCxFilterState((f) => ({ ...f, ...patch })); setCxShown(20); },
    setExtQuery: (q) => { setExtQuery(q); setExtShown(20); }, setCxQuery: (q) => { setCxQuery(q); setCxShown(20); },
    setExtShown, setCxShown,
    toggleExt, toggleCortex, activateExt, deactivateExt, removeExt, createInstance, deleteInstance, setNewInstanceId, setReader,
    toggleTest, setTestInput, runTest,
    activateCortex, deactivateCortex, toggleVisibility, removeCortex,
    setForm, setFormOpen, setFormFile, addFormFile, installFromForm,
    toggleShow: (which) => setShown((s) => (s === which ? null : which)),
  };
  return renderPage(ctx);
}
