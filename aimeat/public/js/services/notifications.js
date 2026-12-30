/**
 * @file notifications.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AIMEAT Notifications Service: the owner's inbox (/v1/notifications), what they
 *   decided about it (/settings), who may notify them (/senders), their push devices
 *   (/v1/push/subscriptions) and the browser side of push (subscribe, unsubscribe, test). Also
 *   the words: a notification's title and body in the reader's language when the record carries
 *   an i18n key, and the sender's name and kind. And the one rule for which notification button
 *   the page may run with the owner's session (isRunnableActionEndpoint).
 * @usage import * as notif from '/js/services/notifications.js';
 * @version-history
 *   2026-12-30 — wholeInputOf, readWholeInput, readableInput: the whole input of an extension action that
 *     waits for the person, when the notice shows only its start (security review portion 98).
 *   2026-12-29 — The two longer forms of the notice of an unread delete share its explanation (HELP_ALIAS).
 *   2026-12-25 — This browser's push subscription belongs to the person who turned it on; another person's
 *     page drops it and does not register it to them (security review portion 55).
 *   2026-12-24 — The parts of a profile that the operator cleared are named in the reader's language (readerVars).
 *   2026-12-23 — The question about a handover of a network whose size is not known shares the explanation of the one
 *     whose size is (HELP_ALIAS; security review portion 47).
 *   2026-12-22 — A day and a sum in a notice's words are written as the reader writes them, and a sanctions
 *     list has its name in the reader's language (readerVars).
 *   2026-12-23 — The question about which mail a mail refinery reads (approval_refinery_definition_selection and
 *     _all, each with its _text form) shares the explanation of the refinery's question (HELP_ALIAS).
 *   2026-12-23 — The consent request of a step in a loop (approval_workflow_step_*_rounds) shares the same explanation (HELP_ALIAS).
 *   2026-12-15 — The notice of what keeps working after a password reset, in its two longer forms
 *     (owner_tokens_kept_more, owner_tokens_kept_others), shares the explanation of owner_tokens_kept (HELP_ALIAS).
 *   2026-12-08 — A fan-out step's consent request (approval_workflow_step_*_each) shares the explanation of the
 *     step's consent request (HELP_ALIAS).
 *   2026-11-27 — storedI18n: a join request stored with only its English title is said in the
 *     reader's language (notiftext.join_request*), as a new one is from its i18n.
 *   2026-11-27 — saidNotice: a place the stored notice does not carry says nothing, so a notice stored
 *     before its template gained a variable shows no brace.
 *   2026-11-26 — readerVars says an operator service's `off`, `private_read` and `help` in the reader's language.
 *   2026-11-26 — readerVars quotes `prefix_words` in the reader's quotation marks as `write_prefixes`.
 *   2026-11-26 — bodyOf says `scope_words` and `description` again in the reader's language (readerVars):
 *     an operator service's notice listed its permissions in the sender's language inside a Finnish body.
 *   2026-10-31 — HELP_ALIAS: the question about a welcome page changed outside the editor shares the
 *     explanation of the welcome page question (audit H-9).
 *   v1.4.0 — 2026-10-27 — helpTermOf: a notice whose kind has an explanation gets a question mark that
 *     opens it, on the bell and the page alike (Jouni, 2026-10-27).
 *   v1.3.0 — 2026-10-25 — A decided notice: markAnswered after a button ran, answerTextOf (who decided
 *     what and when) and answerChangeOf (where to change it), read by the bell and the page alike
 *     (secaudit2026oct22; the developer's review of the sandbox).
 *   v1.2.0 — 2026-09-26 — actionTextOf: a button that carries a locale key and variables is said in
 *     the reader's language, the way a title is.
 *   v1.1.0 — 2026-09-25 — isRunnableActionEndpoint: the bell, the Notifications page and a push
 *     click run an `api` button only when it calls a door of this node's own API.
 *   v1.0.0 — 2026-08-30 — Initial (design canvas "AIMEAT Ilmoitusten sivu", direction A).
 */
import { apiGet, apiPost, apiPut, apiDelete } from '/js/api.js';
import { getGhii } from '/js/services/auth.js';
import { t } from '/js/i18n.js';
import { swallowed } from '/js/swallowed.js';
import { date as fmtDate, time as fmtTime, money as fmtMoney } from '/js/format.js';

/** The inbox: { notifications, unread, total }. opts: { limit (≤200), unread }. */
export async function list(opts = {}) {
  const p = new URLSearchParams();
  if (opts.limit) p.set('limit', String(opts.limit));
  if (opts.unread) p.set('unread', '1');
  const qs = p.toString();
  const r = await apiGet(`/v1/notifications${qs ? `?${qs}` : ''}`);
  return r?.data ?? { notifications: [], unread: 0, total: 0 };
}
export const markRead = (ids) => apiPost('/v1/notifications/read', ids ? { ids } : { all: true });
export const clear = (ids) => apiDelete('/v1/notifications', ids ? { ids } : {});

/** What the owner decided. */
export async function getSettings() { const r = await apiGet('/v1/notifications/settings'); return r?.data?.settings ?? null; }
export async function putSettings(settings) { const r = await apiPut('/v1/notifications/settings', { settings }); return r?.data?.settings ?? null; }
/** Who may notify the owner: { groups, senders, settings }. */
export async function senders() { const r = await apiGet('/v1/notifications/senders'); return r?.data ?? { groups: [], senders: [], settings: null }; }

/** The owner's push devices: { subscriptions: [{ endpoint, family, created_at, last_used_at }], total }. */
export async function devices() { const r = await apiGet('/v1/push/subscriptions'); return r?.data ?? { subscriptions: [], total: 0 }; }
export const removeDevice = (endpoint) => apiDelete(`/v1/push/subscribe?endpoint=${encodeURIComponent(endpoint)}`);
export const testPush = () => apiPost('/v1/push/test', {});
export async function vapidKey() { const r = await apiGet('/v1/push/vapid-key'); return r?.data?.vapidPublicKey ?? null; }
export const revokeAppGrant = (grantId) => apiDelete(`/v1/app-grants/${encodeURIComponent(grantId)}`);

/**
 * Whose this browser's push subscription is: { endpoint, person }, the record the served library
 * aimeat-push keeps on an app's own origin (src/static/sdk-libs/push/index.js).
 */
const PUSH_HOLDER = 'aimeat.push.holder';
function pushHolder(endpoint) {
  try {
    const row = JSON.parse(localStorage.getItem(PUSH_HOLDER) || 'null');
    return row?.endpoint === endpoint ? row.person : null;
  } catch (err) { swallowed('notifications: push holder', err); return null; }
}
function holdPush(endpoint) {
  try {
    if (endpoint) localStorage.setItem(PUSH_HOLDER, JSON.stringify({ endpoint, person: getGhii() }));
    else localStorage.removeItem(PUSH_HOLDER);
  } catch (err) { swallowed('notifications: push holder', err); }
}

/**
 * The push subscription this browser holds for the signed-in person, if any (and re-registers it so
 * the node keeps it). One that another person turned on is dropped, never registered to this one.
 */
export async function thisBrowserSubscription({ register = true } = {}) {
  if (!('serviceWorker' in navigator)) return null;
  try {
    const reg = await navigator.serviceWorker.getRegistration('/sw.js');
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    const holder = sub ? pushHolder(sub.endpoint) : null;
    if (holder && getGhii() && holder !== getGhii()) {
      if (await sub.unsubscribe()) holdPush(null);
      return null;
    }
    if (sub && !holder && getGhii()) holdPush(sub.endpoint);
    if (sub && register) {
      const j = sub.toJSON();
      await apiPost('/v1/push/subscribe', { endpoint: j.endpoint, keys: { p256dh: j.keys.p256dh, auth: j.keys.auth } });
    }
    return sub;
  } catch (err) { swallowed('notifications: subscription', err); return null; }
}

/** Ask the browser for push and register the device. Throws with a `code` the page can word. */
export async function subscribeThisBrowser() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) throw Object.assign(new Error('no support'), { code: 'NO_SUPPORT' });
  if (typeof Notification !== 'undefined' && Notification.permission === 'denied') throw Object.assign(new Error('denied'), { code: 'DENIED' });
  const key = await vapidKey();
  if (!key) throw Object.assign(new Error('not configured'), { code: 'NOT_CONFIGURED' });
  const reg = await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;
  const raw = atob(key.replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
  const j = sub.toJSON();
  const r = await apiPost('/v1/push/subscribe', { endpoint: j.endpoint, keys: { p256dh: j.keys.p256dh, auth: j.keys.auth } });
  if (r?.ok === false) throw Object.assign(new Error(r.error?.message || 'subscribe failed'), { code: 'FAILED' });
  holdPush(sub.endpoint);
  return sub;
}

export async function unsubscribeThisBrowser() {
  let endpoint = null;
  try {
    const reg = await navigator.serviceWorker.getRegistration('/sw.js');
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    if (sub) { endpoint = sub.endpoint; await sub.unsubscribe(); holdPush(null); }
  } catch (err) { swallowed('notifications: unsubscribe', err); }
  return endpoint ? removeDevice(endpoint) : apiDelete('/v1/push/subscribe');
}

/* ── The buttons ───────────────────────────────────────────────────────────────────────────── */
/**
 * May the page run this `api` button with the owner's session? Only when its endpoint is a door of
 * this node's own API: a path of this node (one leading slash, no backslash, no control character),
 * at most 500 characters, under /v1/, and still on this origin and under /v1/ once the browser has
 * resolved it ('/v1/../spa.html' is a page, not the API). The node applies the same rule before it
 * stores or serves a button (src/services/notify.ts isSafeNotifActionEndpoint); this is the page's
 * half, asked by the bell, the Notifications page and a push click before each one runs.
 * @param {unknown} endpoint
 * @returns {boolean}
 */
export function isRunnableActionEndpoint(endpoint) {
  if (typeof endpoint !== 'string' || endpoint.length > 500 || !endpoint.startsWith('/v1/')) return false;
  for (let i = 0; i < endpoint.length; i++) {
    const c = endpoint.charCodeAt(i);
    // 0x5C is the backslash; below 0x20, and 0x7F, are the control characters.
    if (c === 0x5c || c < 0x20 || c === 0x7f) return false;
  }
  const url = new URL(endpoint, window.location.href);
  return url.origin === window.location.origin && url.pathname.startsWith('/v1/');
}

/* ── A question that was answered ──────────────────────────────────────────────────────────── */
/**
 * After a button's own call answered, tell the node, so the notice shows the answer and offers no
 * button again, in the bell and on the Notifications page alike (POST /v1/notifications/:id/answered).
 * `already`: the call said the question was decided before. Best-effort: the list reloads either way.
 */
export async function markAnswered(n, a, already = false) {
  try { await apiPost(`/v1/notifications/${encodeURIComponent(n.id)}/answered`, { action: a.id, ...(already ? { already: true } : {}) }); }
  catch (err) { swallowed('notifications: answered', err); }
}
/** Did a button's call answer that its question was decided already (409 ALREADY_DECIDED, 404 APPROVAL_NOT_FOUND, 410 EXPIRED)? */
export const alreadyDecided = (r) => ['ALREADY_DECIDED', 'APPROVAL_NOT_FOUND', 'EXPIRED', 'OUTDATED'].includes(r?.error?.code);
/** Who answered, as a person reads it: an agent by its name, an account by its name. */
function answererName(by) {
  if (!by) return '';
  const s = String(by);
  if (s.includes('#')) return s.slice(0, s.indexOf('#'));
  return s.includes('@') ? s.slice(0, s.lastIndexOf('@')) : s;
}
/**
 * The answer of a decided notice in one plain sentence in the reader's language: what was decided,
 * by whom and when ("You allowed this on 25.10. at 18.31."). Null while the question still waits.
 */
export function answerTextOf(n) {
  const a = n?.answered;
  if (!a || !a.outcome) return null;
  const vars = { who: answererName(a.by), date: fmtDate(a.at), time: fmtTime(a.at, { hour: '2-digit', minute: '2-digit' }) };
  const timed = ['allowed', 'declined', 'done'].includes(a.outcome);
  const key = timed ? `notiftext.answered.${a.outcome}_${a.by_you ? 'you' : 'other'}` : `notiftext.answered.${a.outcome}`;
  return said(key, vars) || said('notiftext.answered.done_you', vars);
}
/** Where the person changes it later, when the notice names a place: { link, label }, or null. */
export function answerChangeOf(n) {
  const c = n?.answered?.change;
  if (!c || typeof c.link !== 'string' || !c.link.startsWith('/v1/')) return null;
  return { link: c.link, label: said(`notiftext.${c.key}`, {}) || said('notiftext.approval_change.default', {}) || c.link };
}

/* ── The words ─────────────────────────────────────────────────────────────────────────────── */
const said = (key, vars) => { const s = t(key, vars); return s && s !== key ? s : null; };
/**
 * A notice template filled from the variables its record carries. A place the record does not carry
 * says nothing: a notice stored before its template gained a variable never shows a brace.
 */
export function saidNotice(key, vars) {
  const tpl = t(key);
  if (!tpl || tpl === key) return null;
  const all = { ...(vars || {}) };
  for (const [, name] of String(tpl).matchAll(/\{(\w+)\}/g)) if (!(name in all)) all[name] = '';
  return said(key, all);
}
/**
 * How to say a notice stored before its sender wrote `i18n`: a join request kept only its English
 * title ('alice@node requested to join "Org"', services/organism-join-requests/requests.ts until
 * 2026-11-27), so the reader's words are read back from it. Null for every other notice.
 */
function storedI18n(n) {
  if (n?.i18n?.key || n?.type !== 'organism_join_request') return n?.i18n || null;
  const m = /^(.+?) requested to join "(.*)"$/.exec(String(n.title || ''));
  if (!m) return null;
  const who = m[1].includes('@') ? m[1].slice(0, m[1].lastIndexOf('@')) : m[1];
  return { key: n.body ? 'join_request_message' : 'join_request', vars: { who, organism: m[2], message: n.body || '' } };
}
/** The title in the reader's language when the record says how; else what the sender wrote. */
export function titleOf(n) { const i = storedI18n(n); return (i?.key && saidNotice(`notiftext.${i.key}.title`, i.vars || {})) || n?.title || ''; }
export function bodyOf(n) { const i = storedI18n(n); return (i?.key && saidNotice(`notiftext.${i.key}.body`, readerVars(i.key, i.vars || {}))) || n?.body || ''; }

/**
 * Variables the sender filled in its own words, said again in the reader's language: `scope_words`
 * (permission words, comma-joined) becomes `permissions`, each word's sentence from the agent page
 * (profile.agents.scopeUi.scopeText.*); `description` (the operator's own text, kept as written)
 * becomes `about`, a sentence of its own with a lead-in, or nothing. A word with no sentence stays as
 * it is; a notice without these variables is untouched.
 */
function readerVars(key, vars) {
  const out = { ...vars };
  // A day the sender named as YYYY-MM-DD, as the reader writes a date (the day itself, in no time zone).
  for (const [name, v] of Object.entries(out)) if (/^\d{4}-\d{2}-\d{2}$/.test(String(v))) out[name] = fmtDate(v, { timeZone: 'UTC' });
  // A sum the sender wrote as "500.00 EUR", as the reader writes money.
  for (const [name, v] of Object.entries(out)) {
    const sum = /^(-?\d+\.\d{2,6}) ([A-Z]{3})$/.exec(String(v));
    if (sum) out[name] = fmtMoney(Number(sum[1]), sum[2]);
  }
  // `list_ids` (sanctions lists, comma-joined) become `lists`, each by its name in the reader's language.
  if (typeof vars.list_ids === 'string' && vars.list_ids) {
    out.lists = vars.list_ids.split(',').map((id) => said(`admin.aml.source.${id}`, {}) || id).join(', ');
  }
  // `part_ids` (parts of a profile, comma-joined) become `parts`, each by its name in the reader's language.
  if (typeof vars.part_ids === 'string' && vars.part_ids) {
    out.parts = vars.part_ids.split(',').map((id) => said(`notiftext.profile_cleared.part.${id}`, {}) || id).join(', ');
  }
  // A service notice stored before it carried `contact` still names whom to ask: it is always the operators.
  if (String(key).startsWith('operator_service') && !out.contact) out.contact = 'support@operators';
  if (typeof vars.scope_words === 'string' && vars.scope_words) {
    // Each sentence named in the language's quotation marks, separated by semicolons.
    const base = String(key).replace(/_fenced$/, '');
    out.permissions = vars.scope_words.split(',').filter(Boolean).map((w) => {
      const [d, a] = w.split(':');
      const text = (said(`profile.agents.scopeUi.scopeText.${d}.${a}`, {}) || w).replace(/\.$/, '');
      return said(`notiftext.${base}.quoted`, { text }) || `"${text}"`;
    }).join('; ');
  }
  // `prefix_words` (key prefixes, comma-joined) become `write_prefixes`, each in the quotation marks.
  if (typeof vars.prefix_words === 'string' && vars.prefix_words) {
    const base = String(key).replace(/_fenced$/, '');
    out.write_prefixes = vars.prefix_words.split(',').filter(Boolean)
      .map((p) => said(`notiftext.${base}.quoted`, { text: p }) || `"${p}"`).join(', ');
  }
  // The operator-service sentences in the reader's language from their raw values: whether the person
  // may turn it off (`required`), the private read with the operator's reason, and how to help.
  if ('required' in vars) {
    const base = 'operator_service_on';
    const ends = (s) => { const x = String(s || '').trim(); return x && !/[.!?]$/.test(x) ? `${x}.` : x; };
    out.off = said(`notiftext.${base}.${vars.required === 'true' ? 'off_required' : 'off_self'}`, {}) || vars.off || '';
    const reason = ends(vars.private_read_reason);
    out.private_read = reason ? `${said(`notiftext.${base}.private_read`, { reason }) || vars.private_read || ''} ` : '';
    const help = ends(vars.how_to_help);
    out.help = help ? `${said(`notiftext.${base}.how_to_help`, { how_to_help: help }) || vars.help || ''} ` : '';
  }
  if ('description' in vars) {
    const text = typeof vars.description === 'string' ? vars.description.trim() : '';
    // Ends as a sentence, once: the operator's text may or may not carry its own full stop.
    const words = text && !/[.!?]$/.test(text) ? `${text}.` : text;
    // Every operator-service notice (on, fenced, required) shares the one lead-in.
    const aboutKey = String(key).startsWith('operator_service') ? 'operator_service_on' : String(key).replace(/_fenced$/, '');
    out.about = words ? `${said(`notiftext.${aboutKey}.about`, { description: words }) || words} ` : '';
  }
  return out;
}
/** A button's words in the reader's language when the button says how (a key under `notiftext.`); else null. */
export function actionTextOf(a) { return (a?.i18n?.key && said(`notiftext.${a.i18n.key}`, a.i18n.vars || {})) || null; }

/* ── An input the notice shows only the start of ───────────────────────────────────────────── */
/**
 * Does this notice show only the start of the input its buttons approve? Then where the whole of it is:
 * `{ id, chars }`, the approval request and how long the input is ('' on a notice stored before the
 * notice said it). Null for every other notice (src/services/extension/internal/person-decision.ts).
 */
export function wholeInputOf(n) {
  const key = n?.i18n?.key, vars = n?.i18n?.vars || {};
  const cut = key === 'approval_extension_decision_long' || (key === 'approval_extension_decision' && String(vars.input ?? '').endsWith('…'));
  const id = /^publish-request:([0-9a-f-]{36})$/.exec(String(n?.ref ?? ''))?.[1];
  return cut && id ? { id, chars: String(vars.chars ?? '') } : null;
}
/** The whole input of an approval request, as the node will run it: GET /v1/publish-requests/:id. */
export async function readWholeInput(id) {
  const r = await apiGet(`/v1/publish-requests/${encodeURIComponent(id)}`);
  const input = r?.data?.request?.target?.input;
  if (typeof input !== 'string') throw new Error(r?.error?.message || 'no input');
  return readableInput(input);
}
/** How deep an input may nest and still be written one field to a line: the indent grows with the depth. */
const INDENT_LEVELS = 8;
const deeperThan = (v, levels) => !!v && typeof v === 'object' && (levels <= 0 || Object.values(v).some((x) => deeperThan(x, levels - 1)));
/** A JSON input one field to a line; a deeply nested one, and a text that is no JSON, as it was sent. */
export function readableInput(text) {
  try {
    const v = JSON.parse(text);
    return deeperThan(v, INDENT_LEVELS) ? text : JSON.stringify(v, null, 2);
  } catch (err) { swallowed('notifications: input', err); return text; }
}

/** Notices that share one explanation with another key. */
const HELP_ALIAS = { approval_extension_decision_long: 'approval_extension_decision', agent_mode_set_by_agent: 'agent_mode_self_set', approval_refinery_definition_text: 'approval_refinery_definition', approval_refinery_definition_selection: 'approval_refinery_definition', approval_refinery_definition_selection_text: 'approval_refinery_definition', approval_refinery_definition_all: 'approval_refinery_definition', approval_refinery_definition_all_text: 'approval_refinery_definition', approval_portfolio_memory_read_changed: 'approval_portfolio_memory_read', approval_workflow_step_agent_each: 'approval_workflow_step_agent', approval_workflow_step_ai_each: 'approval_workflow_step_ai', approval_workflow_step_agent_rounds: 'approval_workflow_step_agent', approval_workflow_step_ai_rounds: 'approval_workflow_step_ai', owner_tokens_kept_more: 'owner_tokens_kept', owner_tokens_kept_others: 'owner_tokens_kept', network_handover_ask_open: 'network_handover_ask', unread_delete_held: 'unread_delete', unread_delete_final: 'unread_delete' };
/**
 * The explanation term of a notice (`explain.notice.<key>.*`, components/ExplainDialog.js), or null
 * when its kind has none. The bell and the Notifications page draw a question mark for it.
 */
export function helpTermOf(n) {
  const key = n?.i18n?.key;
  if (!key) return null;
  const term = `notice.${HELP_ALIAS[key] || key}`;
  const probe = `explain.${term}.what`;
  return t(probe) !== probe ? term : null;
}
/** The sender as a person reads it: the node's own name, or the app's, extension's, agent's name. */
export function sourceName(n) { const s = n?.source; if (!s || s.kind === 'aimeat') return 'AIMEAT'; if (s.kind === 'owner') return t('notifpage.kind.owner'); return s.name || s.id || ''; }
export function kindWord(kind) { return t('notifpage.kind.' + (kind || 'aimeat')); }
export function groupWord(group) { return t('notifpage.group.' + (group || 'other')); }
