/**
 * @file capabilities-tab.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Profile tab: the agent's view of this node. Everything an agent can find here by name
 *   and call or commission, from GET /v1/capabilities, grouped by whoever provides it: an extension
 *   with its actions, an app with its tools, an agent with its offers, a hand-added webhook. This
 *   file is the state and the handlers (open a provider, try an action through the invoke proxy,
 *   copy the agent's text, vouch, hide from agents, add or remove a hand-added one); the render is
 *   capabilities/page.js and capabilities/rows.js. The bodies of the add and show calls are
 *   capabilities/publish.js: "Visible to agents" ticked publishes the entry.
 * @structure CapabilitiesTab() — state (caps, policy, details, filters, queries, expanded, tech, test, form) + handlers → renderPage(ctx)
 * @usage registered in profile.js TABS as id 'capabilities'.
 * @version-history
 *   v3.5.1 -- 2026-12-23 -- A toast and a question name a shipped AI function as its row does (shownName).
 *   v3.5.0 -- 2026-12-12 -- One entry opens from elsewhere (useOpenItem, also ?tab=capabilities&open=<id>
 *     in a new tab): its row opens and the page scrolls to it.
 *   v3.4.0 -- 2026-12-12 -- An opened AI function that a workflow does also reads that workflow
 *     (GET /v1/workflows/:id, the owner's side only), so its diagram shows the workflow's own steps.
 *   v3.3.2 -- 2026-12-12 -- Remove asks in the danger dialog with its title and a "Remove" button, and a
 *     yes removes: useConfirm takes the action to run, and the old call passed its options there.
 *   v3.3.1 -- 2026-12-12 -- The registry is read with view=list (no schemas or usage in the list rows;
 *     an opened row reads them from its detail).
 *   v3.3.0 -- 2026-12-12 -- A row opens and closes from a press on it, and several stay open at once
 *     (`expanded` is a map by group key); each opened row keeps its technical details folded until
 *     the person opens them (`tech`). The AI functions shelf has its own filters, search and count.
 *   v3.2.1 -- 2026-12-03 -- A refusal is read by refusalMessage (/js/refusal-words.js): the shared words for its code, else the server's sentence; the page read the envelope's English sentence for an AI first.
 *   v3.2.0 -- 2026-11-27 -- Usability pass: the open state of the two folds ("Hand-added and other"
 *     while empty, and the rule for one's AI) lives here, and a refusal is said by its code in the
 *     page's words (refusalText) instead of the server's sentence, which was written for an AI.
 *   v3.1.0 -- 2026-11-08 -- "Visible to agents" ticked publishes the entry: the form sent no status,
 *     so a ticked entry was stored as a public draft that no other account could open or call and
 *     nothing on the page made active. The add body asks for status 'active' when ticked (draft when
 *     not), and "Show to agents" publishes a draft too (capabilities/publish.js). On a moderated node
 *     the toast says the entry waits for the operator's review. The form opens unticked, as its
 *     explanation (capabilities.public) says.
 *   v3.0.0 — 2026-09-03 — Poster face (design canvas "AIMEAT Kyvykkyydet-sivu", direction A):
 *     rows grouped by provider instead of one flat list of every action; app tools and agent offers
 *     now in the registry; cortexes left to the Libraries page; the try, vouch, hide and remove doors
 *     the API had and the page lacked; the policy said in sentences; the agent's rule copied.
 *   v2.1.0 — 2026-07-17 — Replace the native alert()/confirm() with the themed useToast +
 *     useConfirm (delete now a proper danger dialog, errors a toast).
 *   v2.0.0 — 2026-05-02 — Redesigned: node capabilities listing, policy display, source filter
 *   v1.0.0 — 2026-05-02 — Initial capability tab (CRUD form)
 */
import { useState, useEffect, useCallback } from 'preact/hooks';
import { useConfirm } from '/components/Modal.js';
import { apiGet, apiPost, apiPut, apiDelete } from '/js/api.js';
import { getNodeUrl, getNodeId, getSession } from '/js/services/auth.js';
import { copyToClipboard } from '/js/utils.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { swallowed } from '/js/swallowed.js';
import { renderPage } from './capabilities/page.js';
import { x, shownName, groupCapabilities, agentTextFor, schemaProps, refusalText, rowAnchor } from './capabilities/frame.js';
import { manualCreateBody, visibilityPatch, waitsForReview } from './capabilities/publish.js';
import { refusalMessage } from '/js/refusal-words.js';
import { useOpenItem, scrollToElementSoon } from '/js/open-item.js';

const emptyFilter = () => ({ who: '', use: '', priced: false, vouched: false });
// Unticked when the form opens: ticked publishes at once (capabilities/publish.js), so it is a choice
// the person makes, never a default.
const emptyForm = () => ({ open: false, name: '', summary: '', webhookUrl: '', tags: '', visibility: 'private' });

export default function CapabilitiesTab({ session, showToast }) {
  const sess = session || getSession();
  const { confirm, ConfirmUI } = useConfirm();
  const [caps, setCaps] = useState(null);
  const [policy, setPolicy] = useState(null);
  const [details, setDetails] = useState({});
  // The opened rows, by group key: a press on a row opens it and a second press closes it, and any
  // number stay open at once. `tech`: the opened rows whose technical details are shown.
  const [expanded, setExpanded] = useState({});
  const [tech, setTech] = useState({});
  const [test, setTest] = useState(null);
  const [vouched, setVouched] = useState({});
  const [busy, setBusy] = useState(null);
  const [filters, setFilters] = useState({ fn: emptyFilter(), ext: emptyFilter(), app: emptyFilter(), agent: emptyFilter() });
  const [queries, setQueries] = useState({ fn: '', ext: '', app: '', agent: '' });
  const [shown, setShownState] = useState({ fn: 20, ext: 20, agent: 20, app: 20 });
  const [form, setFormState] = useState(emptyForm());
  // The two folds: "Hand-added and other" while nothing is in it, and the rule for one's AI.
  const [otherOpen, setOtherOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);

  const fail = (e, fallback) => showToast?.(refusalText(e, fallback), true);
  // The session's own GHII, or the owner name on this node's id when the session carries none.
  const ownerGhii = sess?.ghii || (sess?.owner ? `${sess.owner}@${getNodeId()}` : '');

  const load = useCallback(async () => {
    try {
      // Every page at once, since the grouping by provider needs all of them to count right; view=list
      // leaves out the schemas and usage an opened row reads from its detail (2206 rows on one node
      // were 4.9 MB in full).
      const first = await apiGet('/v1/capabilities?per_page=500&view=list');
      let rows = first?.data?.capabilities || [];
      const total = first?.data?.total || rows.length;
      for (let page = 2; rows.length < total && page < 20; page++) {
        const more = await apiGet(`/v1/capabilities?per_page=500&view=list&page=${page}`);
        const batch = more?.data?.capabilities || [];
        if (!batch.length) break;
        rows = rows.concat(batch);
      }
      setCaps(rows);
      if (first?.data?.policy) setPolicy(first.data.policy);
    } catch (e) { swallowed('capabilities: list', e); setCaps([]); }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => onLiveUpdate(null, load), [load]);

  const loadDetail = async (c) => {
    try {
      const r = await apiGet(`/v1/capabilities/${encodeURIComponent(c.id)}`);
      const d = r?.data;
      // An AI function a workflow does: its steps, for the diagram of how it works. Only its owner's
      // side reads the workflow; anyone else sees the one step "runs a workflow".
      const body = d?.function?.definition?.body;
      if (body?.kind === 'workflow' && body.workflow) {
        try {
          const wf = await apiGet(`/v1/workflows/${encodeURIComponent(body.workflow)}`);
          if (wf?.data?.steps) d.workflow = wf.data;
        } catch (e) { swallowed('capabilities: function workflow', e); }
      }
      if (d) setDetails((m) => ({ ...m, [c.id]: d }));
      return d || null;
    } catch (e) { swallowed('capabilities: detail', e); return null; }
  };
  const toggle = (g) => {
    if (expanded[g.key]) {
      setExpanded((m) => { const n = { ...m }; delete n[g.key]; return n; });
      if (test && test.key === g.key) setTest(null);
      return;
    }
    setExpanded((m) => ({ ...m, [g.key]: true }));
    for (const c of g.members) if (!details[c.id]) loadDetail(c);
  };
  const toggleTech = (g) => setTech((m) => ({ ...m, [g.key]: !m[g.key] }));

  /* ── The try panel: one member through the invoke proxy, in the owner's own name ─────────── */
  const toggleTest = (g, c) => {
    if (test && test.id === c.id) { setTest(null); return; }
    const { props } = schemaProps(details[c.id]?.inputSchema || c.inputSchema);
    const sample = {};
    for (const [k, v] of Object.entries(props)) sample[k] = v?.type === 'number' || v?.type === 'integer' ? 0 : v?.type === 'boolean' ? false : v?.type === 'array' ? [] : v?.type === 'object' ? {} : '';
    setTest({ key: g.key, id: c.id, input: JSON.stringify(sample, null, 2), running: false, result: null, elapsed: 0 });
  };
  const setTestInput = (input) => setTest((s) => (s ? { ...s, input } : s));
  const runTest = async () => {
    if (!test) return;
    let input;
    try { input = test.input.trim() ? JSON.parse(test.input) : {}; } catch { showToast?.(x('tryBadJson'), true); return; }
    setTest((s) => ({ ...s, running: true, result: null }));
    const t0 = performance.now();
    try {
      const r = await apiPost(`/v1/capabilities/${encodeURIComponent(test.id)}/invoke`, { input });
      setTest((s) => ({ ...s, running: false, elapsed: Math.round(performance.now() - t0), result: { ok: r?.ok !== false, text: JSON.stringify(r?.data ?? r?.error ?? r, null, 2) } }));
      load();
    } catch (e) {
      setTest((s) => ({ ...s, running: false, elapsed: Math.round(performance.now() - t0), result: { ok: false, text: refusalMessage(e) } }));
    }
  };

  /* ── Doors ───────────────────────────────────────────────────────────────────────────────── */
  const copyForAgent = async (g) => {
    for (const c of g.members) if (!details[c.id]) await loadDetail(c);
    const ok = await copyToClipboard(agentTextFor(g, details));
    showToast?.(ok === false ? x('copyFailed') : x('copiedToast', { name: shownName(g) }), ok === false);
  };
  const vouch = async (g) => {
    const already = g.members.some((c) => vouched[c.id]);
    setBusy(g.key);
    try {
      for (const c of g.members) {
        const r = already ? await apiDelete(`/v1/capabilities/${encodeURIComponent(c.id)}/vouch`) : await apiPost(`/v1/capabilities/${encodeURIComponent(c.id)}/vouch`, {});
        if (r && r.ok === false) { fail(r); return; }
        setVouched((m) => ({ ...m, [c.id]: !already }));
      }
      showToast?.(already ? x('unvouchedToast', { name: shownName(g) }) : x('vouchedToast', { name: shownName(g) }));
      load();
    } catch (e) { fail(e); } finally { setBusy(null); }
  };
  const setVisibility = async (g, visibility) => {
    setBusy(g.key);
    try {
      let pending = false;
      const published = g.members.some((c) => c.status === 'draft');
      for (const c of g.members) {
        const r = await apiPut(`/v1/capabilities/${encodeURIComponent(c.id)}`, visibilityPatch(c, visibility));
        if (r && r.ok === false) { fail(r); return; }
        if (waitsForReview(r?.data)) pending = true;
      }
      const toast = visibility !== 'public' ? 'hiddenToast' : pending ? 'pendingToast' : published ? 'publishedToast' : 'shownToast';
      showToast?.(x(toast, { name: shownName(g) }));
      load();
    } catch (e) { fail(e); } finally { setBusy(null); }
  };
  // The confirm takes the action to run on yes (components/Modal.js useConfirm): the call that awaited
  // it passed its options as that action, so the dialog had no title and no danger tone, and its
  // Confirm removed nothing.
  const remove = (g) => confirm(x('confirmRemove', { name: shownName(g) }), () => removeNow(g),
    { title: x('confirmRemoveTitle', { name: shownName(g) }), confirmLabel: x('remove'), danger: true });
  const removeNow = async (g) => {
    setBusy(g.key);
    try {
      for (const c of g.members) {
        const r = await apiDelete(`/v1/capabilities/${encodeURIComponent(c.id)}`);
        if (r && r.ok === false) { fail(r); return; }
      }
      setExpanded((m) => { const n = { ...m }; delete n[g.key]; return n; });
      showToast?.(x('removedToast', { name: shownName(g) }));
      load();
    } catch (e) { fail(e); } finally { setBusy(null); }
  };
  const setForm = (patch) => setFormState((f) => ({ ...f, ...patch }));
  const createManual = async () => {
    setBusy('create');
    try {
      const r = await apiPost('/v1/capabilities', manualCreateBody(form));
      if (r && r.ok === false) { fail(r); return; }
      showToast?.(x(waitsForReview(r?.data) ? 'pendingToast' : 'createdToast', { name: form.name.trim() }));
      setFormState(emptyForm());
      load();
    } catch (e) { fail(e); } finally { setBusy(null); }
  };

  const groups = caps ? groupCapabilities(caps, ownerGhii) : null;
  // One entry asked for from elsewhere (a step of a function's diagram, in a new tab): its row opens,
  // its shelf shows every row so it is drawn, and the page scrolls to it.
  useOpenItem('capabilities', (id) => {
    const g = (groups || []).find((x) => x.key === id || x.members.some((m) => m.id === id));
    if (!g) { showToast?.(x('refusal.NOT_FOUND'), true); return; }
    setShownState((s) => ({ ...s, [g.shelf]: Math.max(s[g.shelf] || 0, 1000) }));
    if (!expanded[g.key]) toggle(g);
    scrollToElementSoon(`#${rowAnchor(g.key)}`);
  }, !!groups);
  const ctx = {
    nodeUrl: getNodeUrl(), showToast, ConfirmUI,
    groups, policy, details, expanded, tech, toggleTech, test, vouched, busy, filters, queries, shown, form, otherOpen, aiOpen,
    toggleOtherOpen: () => setOtherOpen((o) => !o), toggleAiOpen: () => setAiOpen((o) => !o),
    setFilter: (key, patch) => { setFilters((f) => ({ ...f, [key]: { ...f[key], ...patch } })); setShownState((s) => ({ ...s, [key]: 20 })); },
    setQuery: (key, q) => { setQueries((m) => ({ ...m, [key]: q })); setShownState((s) => ({ ...s, [key]: 20 })); },
    setShown: (key, n) => setShownState((s) => ({ ...s, [key]: n })),
    toggle, toggleTest, setTestInput, runTest, copyForAgent, vouch, setVisibility, remove, setForm, createManual,
  };
  return renderPage(ctx);
}
