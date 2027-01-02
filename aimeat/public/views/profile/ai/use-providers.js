/**
 * @file public/views/profile/ai/use-providers.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The state and handlers behind the AI models page's Providers, Models and Model policy
 *   sections: the reads (GET /v1/ai/providers, GET /v1/ai/policy, and the Content Classifier's state
 *   from GET /v1/ai/capabilities, the decision providers from GET /v1/ai/decide/providers) and the
 *   writes (add or change a provider, set or remove its key, test it for one capability, delete it;
 *   the ordered providers per capability, the routing rules and the Content Classifier's model,
 *   which is the owner's classification policy; the model policy and whose calls it covers). Every
 *   write is the owner's and applies at once. The render is ai/providers.js.
 * @structure useProviders() → pv (state + handlers) · CAPS · PROVIDER_TYPES · slug · classifierValue ·
 *   askedFor · testableCapOf · untestedIn
 * @usage const pv = useProviders(); … renderProviders(ctx) reads ctx.pv
 * @version-history
 *   v1.10.0 — 2027-01-02 — saveKeyHeader, and a draft's keyHeader: which HTTP header carries the key of an
 *     openai-compatible provider. Every write of a provider keeps the stored one.
 *   v1.9.3 — 2026-12-29 — pv.power: whether a text call would run now, who pays, and which pocket of the node's key is empty.
 *   v1.9.2 — 2026-12-22 — A settingsUrl that names a provider of the node goes to the button that allows an
 *     agent's held key for it (security review portion 31).
 *   v1.9.1 — 2026-12-22 — A line or a settingsUrl that opens a provider also gives its control the focus: the
 *     key field, the button that allows a held key, or the test's select. A provider with no key opens at
 *     its key and not at a test that cannot run.
 *   v1.9.0 — 2026-12-22 — `reveal`: a settingsUrl, Test now and showKey open the closed sections around
 *     the providers first, since v1.44.0 of the page they did not and the opened provider was not on the
 *     page. showKey opens a provider at its key; keyMsg is what a press on the key did, beside it, and
 *     the keyboard's place stays there (security review portion 31, browser check).
 *   v1.8.2 — 2026-12-22 — A capability that is off because a saved key is held (KEY_HELD) is named above the
 *     providers, as one without a key is (security review portion 31, F-e3659c17ab).
 *   v1.8.1 — 2026-12-22 — A saved model policy keeps the lists for single apps and agents, and a policy
 *     changed meanwhile is not replaced (policy-draft.js; security review portion 31).
 *   v1.8.0 — 2026-12-22 — allowKey: the saved keys of a provider whose address changed are allowed at the
 *     new one (security review portion 31, F-e3659c17ab).
 *   v1.7.3 — 2026-12-03 — A refusal is read by refusalMessage (/js/refusal-words.js): the shared words for its code, else the server's sentence; the page read the envelope's English sentence for an AI first.
 *   v1.7.2 — 2026-12-02 — Test now scrolls the opened provider's test and its message into view
 *     (scrollToTest, shared with the arrival by a settingsUrl): the result landed below the model
 *     list, out of sight, and the button seemed to do nothing.
 *   v1.7.1 — 2026-12-02 — The image test asks before it costs: the refusal code is read with
 *     refusalCode (api.js puts it on err.code), and the question is the page's own words.
 *   v1.7.0 — 2026-11-30 — changedCaps and saveAllCaps: every changed capability editor of a provider
 *     saved in one write, for Save all beside each capability's own Save (Jouni, 2026-11-30).
 *   v1.6.0 — 2026-11-20 — pv.models: the models an opened provider's capability may use (GET
 *     /v1/ai/models with allowed=true, so the operator's list and the owner's policy decide), per
 *     `<type>:<capability>`, for the model picker; CATALOGUED names the types the catalogue lists.
 *   v1.5.0 — 2026-10-02 — untestedIn: the providers of one capability's routing list that "Only tested
 *     providers" skips (an owner's, on, never tested), for the routing row's warning and its Test now.
 *   v1.4.0 — 2026-10-02 — The way to a test (Jouni: the person was not led to it): a settingsUrl
 *     (`?open=ai-provider-<id>&test=<capability>`) opens that provider at its test and scrolls to it;
 *     testNow runs an untested or failing provider's test from its row; `off` lists the capabilities
 *     that are off for a reason the person can fix here, from GET /v1/ai/capabilities, and `failing`
 *     the ones whose provider failed its last test. A failed form message stays until the next one.
 *   v1.3.0 — 2026-09-29 — The Content Classifier's choice in the routing editor (ccDraft, the decision
 *     providers from GET /v1/ai/decide/providers): Save stores it in the owner's classification policy
 *     (the classifier's type and provider) when it changed (Jouni's review, TARGET-082 V5).
 *   v1.2.0 — 2026-09-29 — pv.classifier: the Content Classifier's state (content_classifier of GET
 *     /v1/ai/capabilities), for its row among the capabilities (TARGET-082 V5).
 *   v1.1.0 — 2026-09-28 — A capability's editor holds its model and the settings its kind takes: the
 *     speech voice, the transcription language, OpenRouter's PDF engine, and the default fine-tuning
 *     of text, vision and files (AI roles).
 *   v1.0.0 — 2026-09-28 — Initial (System 2): the page for the providers, the routing and the model
 *     policy the node has had since V2 to V6, on the page's existing components.
 */
import { useState, useEffect, useCallback, useRef } from 'preact/hooks';
import { swallowed } from '/js/swallowed.js';
import { apiGet, apiPut, apiPost, apiDelete } from '/js/api.js';
import { refusalCode, refusalMessage } from '/js/refusal-words.js';
import { listingOf } from '/js/services/ai-connection.js';
import { readPolicy, writePolicy } from '/js/services/classification.js';
import { x } from './frame.js';
import { policyBase, policyBody, policyDraftOf, policyModels } from './policy-draft.js';
import { keyControl, providerIdIn, stayAt, waitsForKey } from './held-key.js';

/**
 * The Content Classifier's choice as the routing editor's select holds it: "<type>:<provider id>",
 * the id empty for the default (jev: the owner's default decision provider; llm: the text routing).
 * @param {{ type?: string, provider?: string|null }|null} cc
 * @returns {string|null}
 */
export const classifierValue = (cc) => (cc ? `${cc.type === 'llm' ? 'llm' : 'jev'}:${cc.provider || ''}` : null);

/**
 * Store the owner's Content Classifier choice in their classification policy: the stored layer is
 * read, its classifier gets the type and provider, and the whole layer goes back (the server takes a
 * level whole). What else the layer holds (the switch, labels, rules, kinds judged on write) stays.
 * @param {string} value "<type>:<provider id>"
 */
async function saveClassifierChoice(value) {
  const at = value.indexOf(':');
  const type = value.slice(0, at) === 'llm' ? 'llm' : 'jev';
  const provider = value.slice(at + 1) || null;
  const cur = await readPolicy('owner');
  const stored = { ...(cur?.stored || {}) };
  stored.classifier = { ...(stored.classifier || {}), type, provider };
  await writePolicy('owner', stored);
}

/** The capabilities in the order the page lists them (services/ai/providers.ts ALL_CAPABILITIES). */
export const CAPS = ['text', 'vision', 'files', 'image', 'speech', 'transcription', 'embed'];

/** The types an owner can add, and what each serves (services/ai/providers.ts TYPE_CAPABILITIES). */
export const PROVIDER_TYPES = {
  openrouter: CAPS,
  openai: CAPS,
  anthropic: ['text', 'vision', 'files'],
  mistral: ['text', 'vision', 'files', 'transcription', 'embed'],
  xai: ['text', 'vision', 'image', 'transcription'],
  local: ['text', 'vision', 'image', 'speech', 'transcription', 'embed'],
  'openai-compatible': ['text', 'vision', 'image', 'speech', 'transcription', 'embed'],
  extension: CAPS,
};

/** The provider types whose models the node's catalogue lists (services/ai-catalog/types.ts
 *  CATALOG_TYPES that an owner's provider can have). A local, OpenAI-compatible or extension
 *  provider's models are its own, so its model stays a typed id. */
export const CATALOGUED = ['openrouter', 'openai', 'anthropic', 'mistral', 'xai'];

/** A provider id from a name: lower-case letters, digits and '-', 2 to 63 characters. */
export function slug(title) {
  const s = String(title || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63);
  return s.length >= 2 ? s : '';
}

const EMPTY_DRAFT = { type: 'openrouter', title: '', baseUrl: '', extension: '', apiKey: '', keyHeader: '', caps: { text: true } };
/** A form's message: a success goes after six seconds, a failure stays until the next message, so
 *  the person can read what went wrong (a failed test said why for six seconds only). */
const flashFor = (setter) => (text, error = false) => {
  const m = { text, error };
  setter(m);
  if (!error) setTimeout(() => setter((cur) => (cur === m ? null : cur)), 6000);
};
const errText = (e, fallback) => refusalMessage(e, fallback);

/**
 * Bring a part of the page into view once it is drawn: a panel is drawn only when its data has arrived,
 * so the part is looked for until it is there, for five seconds at most. A control gets the focus as well,
 * so the keyboard goes on from it; in the middle of the window it is clear of the page's fixed header.
 * @param {() => HTMLElement|null} find @param {'center'|'start'} block
 */
function scrollWhenDrawn(find, block) {
  let tries = 0;
  const timer = setInterval(() => {
    const el = find();
    if (el || ++tries > 50) {
      clearInterval(timer);
      el?.scrollIntoView({ block });
      if (el?.matches('input, select, button')) el.focus({ preventScroll: true });
    }
  }, 100);
}
/** The opened provider's test: the capability select, with the test's message right under it. */
const scrollToTest = () => scrollWhenDrawn(() => document.querySelector(`[aria-label="${CSS.escape(x('pv.testCap'))}"]`), 'center');
/** The opened provider's key field, or the button that allows its held key (ai/providers.js draws them). */
const scrollToKey = (id) => scrollWhenDrawn(() => keyControl(id), 'center');
const scrollToProviders = () => scrollWhenDrawn(() => document.getElementById('ai-providers'), 'start');

/** A provider's `auth` in a PUT body: the header is sent with a key only. */
const authOf = (type, header) => ({ type, ...(type === 'key' && header ? { header } : {}) });

/** A provider as the PUT body takes it back: its fields, with the capabilities as the record keeps them. */
function bodyOf(p, capabilities) {
  return {
    title: p.title, type: p.type,
    ...(p.type === 'local' || p.type === 'openai-compatible' ? { baseUrl: p.base_url } : {}),
    ...(p.extension ? { extension: p.extension } : {}),
    auth: authOf(p.auth?.type === 'none' ? 'none' : 'key', p.auth?.header),
    capabilities,
  };
}

/** What the editor holds for one capability: its model and the settings its kind takes, as text. */
function capDraftOf(v) {
  const p = v?.params || {};
  const s = (n) => (n != null ? String(n) : '');
  return {
    model: v?.model || '', voice: v?.voice || '', language: v?.language || '', parser: v?.parser || '',
    temperature: s(p.temperature), top_p: s(p.top_p), max_tokens: s(p.max_tokens), reasoning: p.reasoning || '',
  };
}

/** The patch a capability's editor saves: the model, and the settings of its kind. */
export function capPatchOf(c, d, type) {
  const patch = { model: d.model.trim() };
  if (c === 'speech') patch.voice = d.voice.trim() || undefined;
  if (c === 'transcription') patch.language = d.language || undefined;
  if (c === 'files' && type === 'openrouter') patch.parser = d.parser || undefined;
  if (c === 'text' || c === 'vision' || c === 'files') {
    const num = (v) => (String(v).trim() === '' ? undefined : Number(v));
    const params = { temperature: num(d.temperature), top_p: num(d.top_p), max_tokens: num(d.max_tokens), reasoning: d.reasoning || undefined };
    patch.params = Object.values(params).some((v) => v !== undefined) ? params : undefined;
  }
  return patch;
}

/** The capability config without the view's own additions (model_status, model_retires_at). */
function capsOf(p) {
  const out = {};
  for (const [c, v] of Object.entries(p.capabilities || {})) {
    if (!v) continue;
    const cfg = { ...v };
    delete cfg.model_status;
    delete cfg.model_retires_at;
    out[c] = cfg;
  }
  return out;
}

/**
 * A link that opens one provider at its test, `?open=ai-provider-<id>&test=<capability>`, or the
 * providers section, `?open=ai-providers` (or `#ai-providers` on a cold load). The node gives this
 * address as `settingsUrl` with every AI refusal (services/ai/ai-fix-words.ts). Read once at mount:
 * the profile view rewrites the address to `?tab=ai` right after.
 */
function askedFor() {
  const q = new URLSearchParams(window.location.search);
  const open = q.get('open') || window.location.hash.slice(1);
  const test = q.get('test');
  return {
    open: open === 'ai-providers' || open.startsWith('ai-provider-') ? open : null,
    test: CAPS.includes(test) ? test : null,
  };
}

/** The model drafts an opened provider's capability editors start from. */
const modelDraftsOf = (p) => Object.fromEntries(Object.entries(p?.capabilities || {}).map(([c, v]) => [c, capDraftOf(v)]));

/** The enabled capability of an owner's provider that is not tested yet, or failed its last test (a
 *  refused key, say), or null: a test is what the person does next for it. Untested first. */
export function testableCapOf(p) {
  if (p.source !== 'owner') return null;
  const on = CAPS.filter((c) => p.capabilities?.[c]?.enabled);
  const status = (c) => p.health?.[c]?.status || 'untested';
  return on.find((c) => status(c) === 'untested') || on.find((c) => status(c) === 'failing') || null;
}

/**
 * The providers in one capability's routing list that the node skips under "Only tested providers":
 * an owner's provider whose capability is on and has never been tested (services/ai/internal/route-plan.ts
 * rejects exactly those, 'untested'; a failing one is still tried). Empty when the rule is off.
 * @param {any} pv @param {string[]} list provider ids in routing order @param {string} cap @param {boolean} onlyTested
 * @returns {any[]} the providers, in the list's order
 */
export function untestedIn(pv, list, cap, onlyTested) {
  if (!onlyTested) return [];
  return (list || []).map((id) => pv.find(id)).filter((p) => p && p.source === 'owner'
    && p.capabilities?.[cap]?.enabled && (p.health?.[cap]?.status || 'untested') === 'untested');
}

/** Why a capability is off, worth a line above the providers. Text is the AI, so any reason is. For
 *  the others only what the person set up and is not working (a test, a key, a retired model): one
 *  nobody set up is not news, since most people never add speech or pictures. */
const SET_UP_BUT_OFF = ['UNTESTED', 'NO_KEY', 'KEY_HELD', 'RETIRED_MODEL'];
const worthALine = (cap, s) => s && s.on === false && s.reason !== 'APP_NOT_ALLOWED' && (cap === 'text' || SET_UP_BUT_OFF.includes(s.reason));

/** `reveal` opens the closed sections around the providers, so a panel this hook opens is on the page. */
export function useProviders({ confirm, toast, reveal = () => {} }) {
  const [asked] = useState(askedFor);
  const landed = useRef(false);
  const [view, setView] = useState(null);
  const [policy, setPolicy] = useState(null);
  const [classifier, setClassifier] = useState(null);
  const [caps, setCaps] = useState(null);
  const [power, setPower] = useState(null);
  const [decideProviders, setDecideProviders] = useState([]);
  const [ccDraft, setCcDraft] = useState(null);
  const [error, setError] = useState(null);
  const [openId, setOpenId] = useState(null);
  const [adding, setAdding] = useState(false);
  const [draft, setDraftState] = useState(EMPTY_DRAFT);
  const [keyDraft, setKeyDraft] = useState('');
  const [modelDraft, setModelDraft] = useState({});
  const [testCap, setTestCap] = useState('text');
  const [routeDraft, setRouteDraft] = useState(null);
  const [rulesDraft, setRulesDraft] = useState(null);
  const [policyDraft, setPolicyDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [keyMsg, setKeyMsg] = useState(null);
  const [addMsg, setAddMsg] = useState(null);
  const [routeMsg, setRouteMsg] = useState(null);
  const [policyMsg, setPolicyMsg] = useState(null);

  const load = useCallback(async () => {
    // The Content Classifier's state is read on its own, so the providers never wait for it.
    apiGet('/v1/ai/capabilities')
      .then((c) => {
        if (!c || c.ok === false || !c.data) return;
        if (c.data.content_classifier) setClassifier(c.data.content_classifier);
        if (c.data.capabilities) setCaps(c.data.capabilities);
        if (c.data.power) setPower(c.data.power);
      })
      .catch((e) => swallowed('ai: capabilities', e));
    // The decision providers name the classifier's choices; none listed (the decision model off, or
    // no access) leaves the default decision model as its one decision choice.
    apiGet('/v1/ai/decide/providers')
      .then((d) => { if (d && d.ok !== false && Array.isArray(d.data?.providers)) setDecideProviders(d.data.providers); })
      .catch((e) => swallowed('ai: decide providers', e));
    const [v, p] = await Promise.all([
      apiGet('/v1/ai/providers').catch((e) => ({ ok: false, error: { message: e?.message } })),
      apiGet('/v1/ai/policy').catch((e) => { swallowed('ai: policy', e); return null; }),
    ]);
    if (v && v.ok !== false && v.data) { setView(v.data); setError(null); } else setError(errText(v, x('pv.loadFailed')));
    if (!p || p.ok === false || !p.data) return null;
    setPolicy(p.data);
    return p.data;
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const handler = () => load();
    window.addEventListener('aimeat-live-update', handler);
    return () => window.removeEventListener('aimeat-live-update', handler);
  }, [load]);

  const providers = view?.providers || [];
  const owned = providers.filter((p) => p.source === 'owner');
  const find = (id) => providers.find((p) => p.id === id);

  // The models an opened provider's capability may use (GET /v1/ai/models ... allowed=true: the
  // operator's list and the owner's policy, on a provider that serves it), per `<type>:<capability>`,
  // for the model picker. Fetched once per key while the page is open; a saved policy drops them.
  const [models, setModels] = useState({});
  const asking = useRef(new Set());
  useEffect(() => {
    const p = openId ? (view?.providers || []).find((x) => x.id === openId) : null;
    if (!p || !CATALOGUED.includes(p.type)) return;
    for (const c of CAPS) {
      const key = `${p.type}:${c}`;
      if (!p.capabilities?.[c]?.enabled || models[key] || asking.current.has(key)) continue;
      asking.current.add(key);
      apiGet(`/v1/ai/models?type=${encodeURIComponent(p.type)}&capability=${encodeURIComponent(c)}&allowed=true`)
        .then((r) => setModels((m) => ({ ...m, [key]: Array.isArray(r?.data?.models) ? r.data.models.map(listingOf) : [] })))
        .catch((e) => { swallowed('ai: models', e); setModels((m) => ({ ...m, [key]: [] })); })
        .finally(() => asking.current.delete(key));
    }
  }, [openId, view, models]);

  const toggle = (id) => {
    setOpenId((cur) => (cur === id ? null : id));
    setKeyDraft('');
    setKeyMsg(null);
    setModelDraft(modelDraftsOf(find(id)));
  };
  /** Open one provider's panel (never close it), with its test set to a capability. */
  const openAt = (p, cap) => {
    if (openId !== p.id) toggle(p.id);
    if (cap) setTestCap(cap);
  };
  /** Open one provider at its key, from the line that says its saved key is not used. */
  const showKey = (p) => { reveal(); openAt(p); scrollToKey(p.id); };

  // Arriving by a settingsUrl lands ON the provider, open at its test, or on the providers section.
  // Once, when the providers first arrive: a later reload must not pull the page back.
  useEffect(() => {
    if (landed.current || !view || !asked.open) return;
    landed.current = true;
    const id = providerIdIn('?open=' + encodeURIComponent(asked.open));
    // The sections around the providers are closed until the person opens them, so they open first.
    reveal();
    const named = id ? (view.providers || []).find((x) => x.id === id) : null;
    const p = named?.source === 'owner' ? named : null;
    if (p) {
      setOpenId(p.id);
      setKeyDraft('');
      setModelDraft(modelDraftsOf(p));
      const cap = asked.test || testableCapOf(p);
      if (cap) setTestCap(cap);
    }
    // The page draws its sections only once its own settings have arrived as well, so the target is
    // looked for until it is there, for five seconds at most. With a provider the target is its test
    // (the capability select), at the foot of the opened panel, the only one open, or its key when the
    // key is held or missing, since that is what stopped the call; else the providers section.
    // A provider of the node has no panel: its row has the button that allows an agent's held key.
    if (!p && named?.auth?.key_held) scrollToKey(named.id);
    else if (!p) scrollToProviders();
    else if (waitsForKey(p) && !asked.test) scrollToKey(p.id);
    else scrollToTest();
  }, [view, asked, reveal]);

  /** What is off and worth a line above the providers, in the capabilities' order. */
  const off = caps ? CAPS.filter((c) => worthALine(c, caps[c])).map((c) => ({ cap: c, ...caps[c] })) : [];
  /** An owner's provider whose capability failed its last test (a refused key): the node still tries
   *  it when nothing else is left, so the capability reads as on, and only this line says it is not
   *  working. One line per capability, after the ones above. */
  const failing = (view?.providers || []).flatMap((p) => (p.source !== 'owner' ? [] : CAPS
    .filter((c) => p.capabilities?.[c]?.enabled && p.health?.[c]?.status === 'failing' && !off.some((o) => o.cap === c))
    .map((c) => ({ cap: c, provider: p }))))
    .filter((f, i, all) => all.findIndex((g) => g.cap === f.cap) === i);

  const setDraft = (patch) => setDraftState((d) => {
    const next = { ...d, ...patch };
    // A type change keeps only the capabilities the new type serves.
    if (patch.type) next.caps = Object.fromEntries(Object.entries(next.caps).filter(([c]) => PROVIDER_TYPES[patch.type].includes(c)));
    if (patch.type === 'local' && !d.baseUrl) next.baseUrl = 'http://127.0.0.1:1234/v1';
    return next;
  });
  const toggleDraftCap = (c, on) => setDraftState((d) => ({ ...d, caps: { ...d.caps, [c]: on } }));

  const add = async () => {
    const flash = flashFor(setAddMsg);
    const id = slug(draft.title || (draft.type === 'extension' ? draft.extension : draft.type));
    if (!id) { flash(x('pv.nameNeeded'), true); return; }
    if (find(id)) { flash(x('pv.nameTaken', { id }), true); return; }
    const capabilities = Object.fromEntries(Object.entries(draft.caps).filter(([, on]) => on).map(([c]) => [c, { enabled: true }]));
    if (!Object.keys(capabilities).length) { flash(x('pv.capNeeded'), true); return; }
    setBusy('add');
    try {
      const body = {
        title: draft.title.trim() || id, type: draft.type, capabilities,
        ...(draft.type === 'local' || draft.type === 'openai-compatible' ? { baseUrl: draft.baseUrl.trim() } : {}),
        ...(draft.type === 'extension' ? { extension: draft.extension.trim() } : {}),
        auth: authOf(draft.type === 'local' || (draft.type === 'openai-compatible' && !draft.apiKey) ? 'none' : 'key',
          draft.type === 'openai-compatible' ? draft.keyHeader : ''),
      };
      const r = await apiPut(`/v1/ai/providers/${id}`, body);
      if (r?.ok === false) throw r;
      if (draft.apiKey && body.auth.type === 'key') {
        const k = await apiPut(`/v1/ai/providers/${id}/key`, { api_key: draft.apiKey });
        if (k?.ok === false) throw k;
      }
      setAdding(false);
      setDraftState(EMPTY_DRAFT);
      toast(x('pv.added', { name: body.title }));
      await load();
      setOpenId(id);
    } catch (e) { flash(errText(e, x('saveFailed')), true); }
    setBusy(false);
  };

  const saveKey = async (id) => {
    const flash = flashFor(setKeyMsg);
    if (!keyDraft.trim()) { flash(x('pv.keyEmpty'), true); return; }
    setBusy('key');
    try {
      const r = await apiPut(`/v1/ai/providers/${id}/key`, { api_key: keyDraft.trim() });
      if (r?.ok === false) throw r;
      setKeyDraft('');
      flash(x('keySaved'));
      await load();
    } catch (e) { flash(errText(e, x('saveFailed')), true); }
    setBusy(false);
  };

  /** Let the keys saved for another address go to `hosts`, the ones the page showed (auth.key_held). */
  const allowKey = async (id, hosts) => {
    // Beside the key in an opened provider; a provider of the node has no panel, so there it is a toast.
    const flash = openId === id ? flashFor(setKeyMsg) : toast;
    setBusy('key');
    try {
      const r = await apiPut(`/v1/ai/providers/${id}/key`, { confirm_hosts: hosts });
      if (r?.ok === false) throw r;
      flash(x('pv.keyAllowed'));
    } catch (e) { flash(errText(e, x('saveFailed')), true); }
    // Read again after a refusal too: the address may have changed once more since the page was read.
    await load();
    setBusy(false);
    // The pressed button is gone once the key is allowed.
    stayAt('ai-key-' + id);
  };

  const removeKey = (id) => {
    confirm(x('pv.confirmRemoveKey'), async () => {
      try {
        const r = await apiDelete(`/v1/ai/providers/${id}/key`);
        if (r?.ok === false) throw r;
        toast(x('removedToast'));
        await load();
      } catch (e) { toast(errText(e, x('saveFailed')), true); }
    }, { danger: true });
  };

  /** Which header carries the key ('' for Authorization: Bearer), stored at once. The key stays. */
  const saveKeyHeader = async (p, header) => {
    const flash = flashFor(setKeyMsg);
    setBusy('key');
    try {
      const r = await apiPut(`/v1/ai/providers/${p.id}`, bodyOf({ ...p, auth: { ...p.auth, header } }, capsOf(p)));
      if (r?.ok === false) throw r;
      flash(x('providerSaved'));
      await load();
    } catch (e) { flash(errText(e, x('saveFailed')), true); }
    setBusy(false);
  };

  /** Turn one capability on or off, or give it a model, and store the provider at once. */
  const saveCap = async (p, c, patch) => {
    const flash = flashFor(setMsg);
    const caps = capsOf(p);
    const cur = caps[c] || { enabled: false };
    const next = { ...cur, ...patch };
    // A capability with a model joins the owner's pool, so routing can pick it by capability alone
    // (services/ai/internal/route-plan.ts inPool); the server refuses a pool entry with no model.
    if (next.model) next.pool = true;
    else { delete next.model; next.pool = false; }
    for (const k of ['voice', 'language', 'parser', 'params']) if (next[k] === undefined) delete next[k];
    caps[c] = next;
    setBusy('cap');
    try {
      const r = await apiPut(`/v1/ai/providers/${p.id}`, bodyOf(p, caps));
      if (r?.ok === false) throw r;
      flash(r?.data?.warnings?.length ? r.data.warnings.join(' ') : x('pv.capSaved', { cap: x('cap.' + c) }), !!r?.data?.warnings?.length);
      await load();
    } catch (e) { flash(errText(e, x('saveFailed')), true); }
    setBusy(false);
  };

  /** The enabled capabilities of a provider whose editor holds something other than what is stored. */
  const changedCaps = (p) => CAPS.filter((c) => {
    const cfg = p?.capabilities?.[c];
    if (!cfg?.enabled || !modelDraft[c]) return false;
    return JSON.stringify(capPatchOf(c, modelDraft[c], p.type)) !== JSON.stringify(capPatchOf(c, capDraftOf(cfg), p.type));
  });

  /** Save every changed capability editor of one provider in one write (Save all beside each Save). */
  const saveAllCaps = async (p) => {
    const flash = flashFor(setMsg);
    const changed = changedCaps(p);
    if (!changed.length) return;
    const caps = capsOf(p);
    for (const c of changed) {
      const next = { ...caps[c], ...capPatchOf(c, modelDraft[c], p.type) };
      if (next.model) next.pool = true;
      else { delete next.model; next.pool = false; }
      for (const k of ['voice', 'language', 'parser', 'params']) if (next[k] === undefined) delete next[k];
      caps[c] = next;
    }
    setBusy('cap');
    try {
      const r = await apiPut(`/v1/ai/providers/${p.id}`, bodyOf(p, caps));
      if (r?.ok === false) throw r;
      flash(r?.data?.warnings?.length ? r.data.warnings.join(' ') : x('pv.capsSaved', { caps: changed.map((c) => x('cap.' + c)).join(', ') }), !!r?.data?.warnings?.length);
      await load();
    } catch (e) { flash(errText(e, x('saveFailed')), true); }
    setBusy(false);
  };

  const test = async (p, acceptCost = false, cap = testCap) => {
    const flash = flashFor(setMsg);
    setBusy('test');
    try {
      const r = await apiPost(`/v1/ai/providers/${p.id}/test`, { capability: cap, accept_cost: acceptCost });
      if (r?.ok === false) throw r;
      const d = r.data || {};
      flash(x('pv.testOk', { cap: x('cap.' + cap), model: d.model || '', ms: d.latency_ms ?? 0, cost: d.cost_usd != null ? `$${Number(d.cost_usd).toFixed(4)}` : '–' }));
      await load();
    } catch (e) {
      // api.js throws the refusal with its code on err.code, so refusalCode reads it there (the
      // check read err.error.code, never matched, and the server's sentence for an AI showed).
      if (refusalCode(e) === 'AI_TEST_COSTS_MONEY') {
        setBusy(false);
        confirm(`${x('pv.testCostImage')} ${x('pv.testCostAsk')}`, () => test(p, true, cap));
        return;
      }
      flash(`${x('testFail')}: ${errText(e, '')}`, true);
      await load();
    }
    setBusy(false);
  };

  const remove = (p) => {
    confirm(x('pv.confirmDelete', { name: p.title }), async () => {
      try {
        const r = await apiDelete(`/v1/ai/providers/${p.id}`);
        if (r?.ok === false) throw r;
        setOpenId(null);
        toast(x('pv.deleted', { name: p.title }));
        await load();
      } catch (e) { toast(errText(e, x('saveFailed')), true); }
    }, { danger: true });
  };

  /* ── Routing ── */
  const editRouting = (on) => {
    if (!on) { setRouteDraft(null); setRulesDraft(null); setCcDraft(null); return; }
    setRouteDraft(Object.fromEntries(CAPS.map((c) => [c, [...(view?.routing?.defaults?.[c] || [])]])));
    setRulesDraft({ ...(view?.routing?.rules || {}) });
    setCcDraft(classifierValue(classifier));
  };
  /** Put a provider at a place in one capability's order ('' at a place drops that place and those after it). */
  const setRoute = (c, i, id) => setRouteDraft((d) => {
    const list = [...(d[c] || [])].slice(0, id ? undefined : i);
    if (id) { const at = list.indexOf(id); if (at >= 0) list.splice(at, 1); list.splice(Math.min(i, list.length), 0, id); }
    return { ...d, [c]: list.slice(0, 3) };
  });
  const setRule = (patch) => setRulesDraft((r) => ({ ...r, ...patch }));
  const saveRouting = async () => {
    const flash = flashFor(setRouteMsg);
    const max = Number(rulesDraft.maxAttempts);
    const cost = String(rulesDraft.maxCostPerCallUsd ?? '').trim();
    if (!Number.isInteger(max) || max < 1 || max > 5) { flash(x('rt.attemptsRange'), true); return; }
    if (cost !== '' && !(Number(cost) >= 0)) { flash(x('rt.costRange'), true); return; }
    setBusy('routing');
    try {
      // Every capability, an empty list included: the server merges the change into what is stored
      // (services/ai/routing.ts), so a capability left out would keep its old order.
      const defaults = Object.fromEntries(CAPS.map((c) => [c, routeDraft[c] || []]));
      const rules = { ...rulesDraft, maxAttempts: max, maxCostPerCallUsd: cost === '' ? null : Number(cost) };
      const r = await apiPut('/v1/ai/routing', { routing: { defaults, rules } });
      if (r?.ok === false) throw r;
      // The Content Classifier's choice lives in the owner's classification policy, written only when
      // it changed.
      if (ccDraft && ccDraft !== classifierValue(classifier)) await saveClassifierChoice(ccDraft);
      editRouting(false);
      flash(x('rt.saved'));
      await load();
    } catch (e) { flash(errText(e, x('saveFailed')), true); }
    setBusy(false);
  };

  /* ── Model policy ── */
  const editPolicy = (on) => {
    if (!on) { setPolicyDraft(null); return; }
    setPolicyDraft(policyDraftOf(policy?.policy));
  };
  const setPolicyField = (patch) => setPolicyDraft((d) => ({ ...d, ...patch }));
  const savePolicy = async () => {
    const flash = flashFor(setPolicyMsg);
    if (policyDraft.mode === 'custom' && !policyModels(policyDraft).length) { flash(x('pol.allowNeeded'), true); return; }
    setBusy('policy');
    try {
      const r = await apiPut('/v1/ai/policy', policyBody(policyDraft));
      if (r?.ok === false) throw r;
      editPolicy(false);
      // The models each capability may use follow the policy: the pickers ask again.
      setModels({});
      flash(x('pol.saved'));
      await load();
    } catch (e) {
      flash(errText(e, x('saveFailed')), true);
      // Changed meanwhile, in a chat or another window: what the person chose stays in the editor, on
      // the policy as it is now, so pressing Save again saves it.
      if (refusalCode(e) === 'VERSION_CONFLICT') {
        const now = await load();
        if (now) setPolicyDraft((d) => (d ? { ...d, base: policyBase(now.policy) } : d));
      }
    }
    setBusy(false);
  };

  /** Test now: the provider opens at that capability's test, which runs, so its answer shows there. */
  // The panel opens at its foot, below the model list: the test and its message are scrolled into
  // view, or the result lands out of sight and the button seems to do nothing.
  const testNow = (p, cap) => { reveal(); openAt(p, cap); scrollToTest(); test(p, false, cap).then(() => scrollToTest()); };

  return {
    view, policy, classifier, power, decideProviders, ccDraft, setCcDraft, error, providers, owned, openId, adding, draft, keyDraft, modelDraft, testCap, models,
    routeDraft, rulesDraft, policyDraft, busy, msg, keyMsg, addMsg, routeMsg, policyMsg, off, failing,
    load, toggle, showKey, setAdding, setDraft, toggleDraftCap, add, setKeyDraft, saveKey, saveKeyHeader, allowKey, removeKey,
    setModelDraft: (c, patch) => setModelDraft((d) => ({ ...d, [c]: { ...(d[c] || capDraftOf(null)), ...patch } })), saveCap, changedCaps, saveAllCaps, setTestCap, test, testNow, remove, find,
    editRouting, setRoute, setRule, saveRouting, editPolicy, setPolicyField, savePolicy,
  };
}
