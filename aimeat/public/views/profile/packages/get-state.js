/**
 * @file public/views/profile/packages/get-state.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The state and the calls of Get apps (?view=get): the apps and packages of the package
 *   repository this AIMEAT's settings name, and one entry's own page (?view=get&entry=<group id>)
 *   (aimeat-apps catalogue/sovelluskatalogi-suunnitelma.md, B3 and B4). One read,
 *   GET /v1/package-catalogue (`?fresh=true` on Refresh), re-read on the `packages` live update,
 *   never on a timer, and only while the view is open.
 *
 *   INSTALL is the two calls the backend names: POST /v1/federation/packages/pull with
 *   { group_id, repository: true } makes the reader's own copy (201, or 200 `applied: false` when the
 *   copy is current), then POST /v1/packages/{local group}/install installs that copy as the Packages
 *   page's own install does. Before the install the copy's questions are read (GET
 *   /v1/packages/{local group}/config-needs): with no required question the one press installs; with
 *   one, the page shows the fields and the next press sends them as `config` (per part, or per package
 *   group for a package that carries an install bundle). UPDATE pulls again and then runs
 *   POST /v1/instances/{id}/update; AUTO-UPDATE is PATCH /v1/instances/{id} { auto_update }.
 *   BUY (app catalogue B5): a repository entry a selling node sells this AIMEAT carries `place_sale`
 *   (the seller's price, renewal and details, and who here bought it). The press is POST
 *   /v1/package-catalogue/buy: the answer is the seller's card page, and the person comes back to the
 *   entry with `aimeat_checkout` (`pp_…`) and `stripe_session`, which POST /v1/package-catalogue/buy/complete
 *   finishes (the seller's webhook does it when nobody comes back). A seller that runs test money (a
 *   test node) is paid with it at once. Paid, the install's own dialog opens by itself (`installNext`),
 *   with the package's questions as for a free install. RENEW is the same press with act renew.
 *   A package that uses a part another package installs, when the reader has that package installed
 *   more than once, is refused with 409 DEPENDENCY_CHOICE_NEEDED and its `choices`; the page asks which
 *   install (get-page.js ChoiceDialog) and sends the answer as `dependency_instances`.
 *
 *   PICTURES come from this server: GET /v1/package-catalogue/picture?group_id=&n= fetches the
 *   address the catalogue names and serves it from this origin, which the page's img-src allows.
 * @structure useGetApps({ active, me, say }) → the bag the views read · pick(texts) · languageWord(tag)
 *   · languagesOf(e, entries) · inReaderLanguage(tags) · languagesWord(tags, short) · languagesRow(e, entries, none) · nameOf · storedNameOf · summaryOf
 *   · categoryOf · appsOf · appSummary · signOf · pictureOf(e, n) · priceShort(p) · priceLong(p) · stateWord(e) · answerKey · questionTitle
 * @usage const get = useGetApps({ active: view === 'get', me: cat.me, say: notice });
 * @version-history
 *   2026-12-27 — Moved from views/appcat/ (folder boundaries).
 *   2026-12-25 -- A purchase the node completed before the page came back is said as paid, one that is being
 *     completed as such, and the list is read again however it ended (services/packages.js finishCheckout;
 *     security review portion 56).
 *   2026-12-23 -- nameOf and summaryOf show a bundled package in the page's language (seeded-text.js), its title
 *     instead of its identifier;
 *     storedNameOf is the name an install is given, as before.
 *   2026-12-21 -- pictureOf sends a private entry's `picture_key` as `k`: the picture route answers a
 *     private entry only with it (security review portion 29, F-3e097f08ec).
 *   2026-12-20 -- languagesOf, inReaderLanguage, languagesWord, languagesRow: the languages of an entry's own
 *     screens on its card and its page, a set's the ones its packages share, and a line when the reader's
 *     language is not among them (wish-app-catalogue-cards-show-the-app-s-languages).
 *   2026-12-23 -- The install's question reads first what the package can do and who made it (preview,
 *     loadPreview: the pull, then a dry run), and the install takes the version that was read.
 *   2026-12-12 -- placeSilence: the seller refused this AIMEAT or did not answer, and why.
 *   2026-12-12 -- Automatic renewal: Buy and Renew send the reader's choice (autoRenew, setAutoRenewChoice), and
 *     setPlaceAutoRenew stops it or turns it on again (POST /v1/package-catalogue/auto-renew); placeRenewsAuto,
 *     placeMayChangeRenewal (the payer or the operator).
 *   2026-12-11 -- Buy a paid repository entry for this AIMEAT from its seller (buyHere, renewHere,
 *     placeSale, placeBuyable, placeHeld, placeShort, placePriceLong, renewalWord); after the payment the
 *     install's dialog opens by itself (wish-sovelluskatalogi-b5-maksullinen-paketti-ostetaan-get-apps-n-).
 *   2026-12-11 -- languageWord moved here from get-page.js unchanged, for get-specs.js too.
 *   2026-12-06 -- A package that makes a shared place (`places` on the entry): the install sends the name
 *     the reader typed in its question as `organism_names`, and the answer names the place it made
 *     (placeNames, setPlaceName; profile/packages/places.js).
 *   2026-12-05 -- The install asks first (askInstall, confirmInstall, cancelInstall; get-page.js InstallDialog).
 *   2026-12-05 -- This AIMEAT's own packages (source "here") install without a pull; buy (a package on
 *     sale to accounts here, on the card page or with test money, and the return from the card page),
 *     grantApps (`grant_apps` at install), saleShort and sourceWord; a repository refusal is
 *     `repositoryError` beside the entries.
 *   2026-12-05 -- choicesOf moved to choice-dialog.js unchanged, beside the dialog both pages use.
 *   2026-12-05 -- choicesOf, `choosing`: an install or update refused with 409 DEPENDENCY_CHOICE_NEEDED
 *     opens the question which install of the shared package to use; the answer goes with the next
 *     press as dependency_instances (choose, cancelChoice, confirmChoice).
 *   2026-12-04 -- heldWord, updatesWord, offerShort: a private package the repository serves this AIMEAT
 *     (`distribution`) says where it comes from and until when it gets updates.
 *   v1.0.0 — 2026-12-04 — Initial: moved from views/profile/packages/catalogue.js when Get apps left
 *     Settings & Controls for the Apps page, each entry with a page of its own (Jouni's review of B3).
 */
import { useState, useEffect, useCallback, useRef } from 'preact/hooks';
import { getLocale } from '/js/i18n.js';
import { money as fmtMoney, date as fmtDate, calendar } from '/js/format.js';
import { api, apiGet, apiPost } from '/js/api.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { swallowed } from '/js/swallowed.js';
import { refusalCode, refusalMessage } from '/js/refusal-words.js';
import * as pkgService from '/js/services/packages.js';
import { packageName, packagePart, packageSummary } from '/js/services/seeded-text.js';
import { x } from '/views/profile/packages/frame.js';
import { choicesOf } from '/views/profile/packages/choice-dialog.js';
import { previewOf } from '/views/profile/packages/capabilities.js';

/** A catalogue text in the page's language, else English. */
export function pick(texts) {
  if (!texts || typeof texts !== 'object') return '';
  const lang = String(getLocale() || 'en').slice(0, 2);
  return texts[lang] || texts.en || '';
}

/** A language tag as the catalogue takes it (package-catalog.ts LANG_TAG): "fi", "en", "pt-BR". */
const LANG_TAG = /^[a-z]{2,3}(-[A-Z][a-z]{3})?(-([A-Z]{2}|\d{3}))?$/;
/** A language tag's name in the page's language ("fi" → "suomi"), or the tag as written. */
export function languageWord(tag) {
  // Only a well-formed tag reaches Intl, which throws on any other; another is shown as written.
  if (!LANG_TAG.test(String(tag))) return String(tag);
  return new Intl.DisplayNames([String(getLocale() || 'en').slice(0, 2)], { type: 'language' }).of(tag) || tag;
}
/** The primary subtag of a language tag: "pt-BR" → "pt". */
const primaryOf = (tag) => String(tag).split('-')[0].toLowerCase();
/**
 * The languages of an entry's own screens, as tags: what its catalogue fields say, else, for a set that
 * installs other packages and says none itself, the languages every one of them has. A set with a
 * package that is not in the list, or that names no languages, has none: the node cannot say then.
 */
export function languagesOf(e, entries = []) {
  const own = e?.catalog?.languages ?? [];
  if (own.length || !(e?.includes ?? []).length) return own;
  const inside = e.includes.map((g) => entries.find((o) => o.group_id === g));
  if (inside.some((o) => !(o?.catalog?.languages ?? []).length)) return [];
  return inside.reduce((acc, o) => acc.filter((tag) => o.catalog.languages.some((l) => primaryOf(l) === primaryOf(tag))), inside[0].catalog.languages);
}
/** Whether the reader's own language is among the tags. */
export const inReaderLanguage = (tags) => tags.some((tag) => primaryOf(tag) === primaryOf(getLocale() || 'en'));
/**
 * The languages as a person reads them, the reader's own first: "English, Finnish". With `short`, more
 * than three read as their tags ("EN, FI, ES, DE"), so a card's line stays short.
 */
export function languagesWord(tags, short = false) {
  const mine = primaryOf(getLocale() || 'en');
  const sorted = [...tags.filter((t) => primaryOf(t) === mine), ...tags.filter((t) => primaryOf(t) !== mine)];
  return short && sorted.length > 3 ? sorted.map((t) => String(t).toUpperCase()).join(', ') : sorted.map(languageWord).join(', ');
}
/**
 * The facts row of an entry's languages: their names, and when the reader's language is not among
 * them, a line that says so. `none` is the value when no source names a language (null leaves the row out).
 */
export function languagesRow(e, entries, none) {
  const tags = languagesOf(e, entries);
  if (!tags.length) return none === null ? null : { k: x('cat.languagesK'), v: none };
  return { k: x('cat.languagesK'), v: languagesWord(tags),
    ...(inReaderLanguage(tags) ? {} : { sub: x('cat.notInMyLanguage'), subTone: 'notice' }) };
}

/** The app of an entry that carries exactly one, else null. */
const oneAppOf = (e) => { const apps = (e.parts ?? []).filter((p) => p.type === 'app'); return apps.length === 1 ? apps[0] : null; };
/**
 * An entry by the name a person knows: its catalogue name, else the name of its one app (a package of
 * this AIMEAT often has no catalogue fields), else the package's own name. A bundled package's name is
 * in the page's language.
 */
export function nameOf(e) {
  const app = oneAppOf(e);
  return pick(e.catalog?.name) || packagePart(e.group_id, app?.id, app?.app?.name || app?.label) || packageName(e.group_id, e.name);
}
/** The same name as the package stores it: what an install is named. */
export function storedNameOf(e) {
  const app = oneAppOf(e);
  return pick(e.catalog?.name) || app?.app?.name || app?.label || e.name;
}
export const summaryOf = (e) => pick(e.catalog?.summary) || packageSummary(e.group_id, e.description) || '';
export const categoryOf = (e) => e.catalog?.category || e.category || '';
/**
 * The host of an address ("lattice-ai-sheets.apps.aimeat.io"); an address without one is shown as
 * written. Read by pattern, not URL.canParse, which Safari has only from 17 (the floor is 15.4).
 */
export const hostOf = (url) => /^[a-z][a-z0-9+.-]*:\/\/([^/?#]+)/i.exec(String(url || ''))?.[1] ?? String(url || '');

/** The apps an entry carries, as its parts name them. */
export const appsOf = (e) => (e.parts ?? []).filter((p) => p.type === 'app' && p.app);
/** An app's description in the page's language, else its own description. */
export const appSummary = (app) => pick(app?.descriptions) || app?.description || '';
/** An entry's own sign: the icon its first app's maker chose, else the first letter of its name. */
export const signOf = (e) => appsOf(e).find((p) => p.app.icon)?.app.icon || nameOf(e).slice(0, 1).toUpperCase();
/**
 * The address of an entry's `n`th picture, on this server. The version is in it because the route
 * lets a browser keep a picture an hour: a new version whose pictures changed gets a new address.
 */
export const pictureOf = (e, n) => `/v1/package-catalogue/picture?group_id=${encodeURIComponent(e.group_id)}&n=${n}&v=${encodeURIComponent(e.version || '')}${e.picture_key ? `&k=${encodeURIComponent(e.picture_key)}` : ''}`;

/** The reader's own copy of an entry: the one the catalogue names, or the group the pull makes. */
const localOf = (e, owner) => e.state?.local_group_id || `${String(e.group_id).split('::')[0]}::${owner}`;

/** The key one answer is kept under. */
export const answerKey = (q) => `${q.package}|${q.component}|${q.field}`;
/** The words of a question: its schema's title, else the field's own name. */
export const questionTitle = (q) => String(q.schema?.title || q.field);

/** The answers as the install's `config`: per part, or per package group when the package is a bundle. */
function configOf(asks, answers) {
  const out = {};
  for (const q of asks.questions) {
    const v = String((answers || {})[answerKey(q)] ?? '').trim();
    if (!v) continue;   // an empty field is left out, so the part's own default applies
    const at = asks.bundle ? ((out[q.package] ||= {})[q.component] ||= {}) : (out[q.component] ||= {});
    at[q.field] = v;
  }
  return out;
}

/** One money amount from micro-units, in the page's language ("1 090,00 €"). */
const moneyWord = (m) => (m ? fmtMoney(m.amount / 1e6, m.currency) : '');
/** How often a renewal is paid, in words: a month, a year, or a number of days. */
function periodWord(days) {
  if (days >= 28 && days <= 31) return x('cat.perMonth');
  if (days >= 365 && days <= 366) return x('cat.perYear');
  return x('cat.perDays', { n: days });
}
/** The price in a few words: free, the one-time price, or the renewal. */
export function priceShort(p) {
  if (!p) return x('cat.free');
  if (p.once) return moneyWord(p.once);
  if (p.renewal) return `${moneyWord(p.renewal)} ${periodWord(p.renewal.period_days)}`;
  return x('cat.paid');
}
/** The price in full: what is paid once, how long updates come, and what keeps them coming. */
/**
 * Where a private package comes from, for an entry the repository serves this AIMEAT
 * (`distribution`, GET /v1/package-catalogue): bought, or distributed to this AIMEAT. Never a group
 * or another AIMEAT: the server does not say. Null for a public entry.
 */
export function heldWord(e) {
  if (!e.distribution) return null;
  return e.distribution.source === 'bought' ? x('cat.bought') : x('cat.distributed');
}
/** Until when a private package gets new versions here, in words. */
export function updatesWord(e) {
  const until = e.distribution?.updates_until;
  if (!until) return x('cat.updatesContinue');
  return Date.parse(until) <= Date.now()
    ? x('cat.updatesEnded', { date: calendar(until.slice(0, 10)) })
    : x('cat.updatesUntil', { date: calendar(until.slice(0, 10)) });
}
/** The price of a package its author sells to accounts here, or "Ostettu" once this account owns it. */
export function saleShort(e) {
  const s = e.account_sale;
  if (!s) return null;
  if (s.owned) return x('cat.bought');
  return s.price ? moneyWord(s.price) : x('cat.paid');
}
/** The seller's offer to this AIMEAT for a paid repository entry (`place_sale`, app catalogue B5), or null. */
export const placeSale = (e) => e?.place_sale || null;
/** This AIMEAT holds the package it bought (the seller says until when the updates come). */
export const placeHeld = (e) => !!e?.place_sale?.held;
/** It can be bought here now: on sale, not held yet, and the seller has said who it is. */
export const placeBuyable = (e) => {
  const p = e?.place_sale;
  return !!p && p.state === 'on_sale' && !p.held && !!p.seller;
};
/**
 * The seller refused this AIMEAT or did not answer it (`state: 'unanswered'`): why, in words with the
 * seller's address and its own reason, or null when it answered.
 */
export function placeSilence(e) {
  const p = e?.place_sale;
  if (p?.state !== 'unanswered') return null;
  return x('buy.sellerSilent', { seller: hostOf(e.sellers?.[0]?.url) || p.seller_node || '', reason: p.seller_error?.message || p.seller_error?.code || '' });
}
/** The seller renews this AIMEAT's updates by itself with a kept card. */
export const placeRenewsAuto = (e) => !!e?.place_sale?.held?.auto_renew;
/**
 * Whether the reader may stop the automatic renewal or turn it on again: the card is the payer's
 * as the seller names them (`held.renews_by`), so only they or the operator (place-buy.ts setAutoRenewAt).
 */
export const placeMayChangeRenewal = (e, me, operator) => {
  const by = e?.place_sale?.held?.renews_by;
  return !!operator || (!!me && typeof by === 'string' && by.startsWith(`${me}@`));
};
/** What renewing the updates costs, in words: "6,00 € a month". */
export const renewalWord = (p) => (p?.renewal ? `${moneyWord(p.renewal)} ${periodWord(p.renewal.period_days)}` : '');
/** The seller's price in a few words, or "Bought" once this AIMEAT holds it. */
export function placeShort(e) {
  const p = e?.place_sale;
  if (!p) return null;
  if (p.held) return x('cat.bought');
  return p.price ? moneyWord(p.price) : null;
}
/** The seller's price in full: once, the updates that come with it, and what keeps them coming. */
export const placePriceLong = (p) => priceLong({ once: p.price, updates_days: p.updates_included_days || 0, renewal: p.renewal });
/** The short line under a name: the price of a public entry, where a private one comes from. */
export const offerShort = (e) => heldWord(e) || saleShort(e) || placeShort(e) || priceShort(e.price);
/**
 * Where an entry comes from, in a few words: this AIMEAT's own (as it came with it, or its author's
 * name) or the server this AIMEAT gets its apps from.
 */
export function sourceWord(e, host) {
  if (e.source === 'here') return e.author === 'system' ? x('cat.fromSystem') : x('cat.fromAuthor', { author: e.author });
  return host ? x('cat.fromHost', { host }) : '';
}

export function priceLong(p) {
  if (!p) return x('cat.freeLong');
  return [
    p.once ? x('cat.priceOnce', { price: moneyWord(p.once) }) : '',
    p.updates_days ? x('cat.priceUpdates', { n: p.updates_days }) : '',
    p.renewal ? x('cat.priceRenewal', { price: moneyWord(p.renewal), period: periodWord(p.renewal.period_days) }) : '',
  ].filter(Boolean).join(' ');
}
/**
 * A version as a person reads it: its day and time. A version is stamped `v2026-12-04-0158` from the
 * repository's own clock, so the time is shown as stamped.
 */
export function versionWhen(v) {
  const m = String(v || '').match(/^v(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})/);
  if (!m) return String(v || '');
  return fmtDate(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00`, { day: 'numeric', month: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/** Whether the reader has the entry installed: its install, or for a set, the set's own record. */
export const isInstalled = (e) => !!(e.state?.instance_id || e.state?.set_installed);

/** Where the reader stands with an entry, in a few words. */
export function stateWord(e) {
  const s = e.state || {};
  if (isInstalled(e) && s.update_available) return x('cat.stateNewer');
  if (isInstalled(e)) return x('cat.stateInstalled');
  return x('cat.stateNot');
}

/** @param {{ active: boolean, me: string|null, say: (text: string, kind?: string) => void }} p */
export function useGetApps({ active, me, say }) {
  // null while loading; { repository, entries } read; { code, message } refused.
  const [read, setRead] = useState(null);
  const [busy, setBusy] = useState(null);
  const [asking, setAsking] = useState(null);
  // group → { local, bundle, questions }: the questions an install asks, read after the pull.
  const [asks, setAsks] = useState({});
  // group → { 'package|component|field': value }: what was typed into them.
  const [answers, setAnswers] = useState({});
  // { group, kind: 'install' | 'update', choices, picked }: the installs of a shared package the
  // reader chooses between, open while the dialog asks (get-page.js ChoiceDialog).
  const [choosing, setChoosing] = useState(null);
  // group → true: the reader approves the apps of someone else's package at install (`grant_apps`).
  const [grantApps, setGrantApps] = useState({});
  // group → the name the reader gives the shared place a package makes (`organism_names`), typed in
  // the install's question; empty keeps the package's own name (profile/packages/places.js).
  const [placeNames, setPlaceNames] = useState({});
  // group → true: the reader asks the seller to keep the card and renew the updates by itself.
  const [autoRenew, setAutoRenewChoices] = useState({});
  // group → the "what you get" sheet of a package of this AIMEAT (GET /v1/packages/:group `sheet`):
  // undefined unread, null reading, false none.
  const [sheets, setSheets] = useState({});
  /** Read the sheet of a package of this AIMEAT once, when its page opens; the repository's have none here. */
  const loadSheet = useCallback((e) => {
    if (!e || e.source !== 'here') return;
    setSheets((m) => {
      if (m[e.group_id] !== undefined) return m;
      pkgService.getPackage(e.group_id)
        .then((r) => setSheets((n) => ({ ...n, [e.group_id]: r?.data?.sheet ?? false })))
        .catch((err) => { swallowed('get apps: sheet', err); setSheets((n) => ({ ...n, [e.group_id]: false })); });
      return { ...m, [e.group_id]: null };
    });
  }, []);
  const [query, setQuery] = useState('');
  const [category, setCategoryState] = useState('');
  // The group whose install dialog opens by itself once the catalogue is read again after its purchase.
  const [installNext, setInstallNext] = useState(null);

  const fail = (e, fallback) => say(refusalMessage(e, fallback || x('cat.failed')), 'error');
  /**
   * A refusal that asks which install of a shared package to use (409 DEPENDENCY_CHOICE_NEEDED) opens
   * the dialog that asks it; true when it did. The next press sends the answer as dependency_instances.
   */
  const askChoice = (err, e, kind) => {
    const choices = refusalCode(err) === 'DEPENDENCY_CHOICE_NEEDED' ? choicesOf(err) : [];
    if (!choices.length) return false;
    setChoosing({ group: e.group_id, kind, choices, picked: {} });
    return true;
  };

  const load = useCallback(async (fresh = false) => {
    try {
      // No retry: a 502 here is the server's own answer after it waited for the repository, and the
      // same answer three times over only makes the person wait longer. Refresh asks again.
      const r = await api('/v1/package-catalogue' + (fresh ? '?fresh=true' : ''), { method: 'GET', retries: 0 });
      // This node's own packages are listed whatever the repository answered; its refusal stands beside them.
      setRead({
        repository: r?.data?.repository || null, entries: r?.data?.packages ?? [],
        repositoryError: r?.data?.repository_error || null, testMoney: !!r?.data?.checkout?.test_money,
      });
    } catch (e) {
      setRead({ code: refusalCode(e), message: refusalMessage(e, x('cat.failed')) });
    }
  }, []);
  // Read when the view opens for a signed-in person, and again on a sign-in as somebody else.
  useEffect(() => { if (active && me) load(); }, [active, me, load]);
  useEffect(() => (active && me ? onLiveUpdate(['packages'], () => load()) : undefined), [active, me, load]);

  const refresh = async () => {
    setBusy('refresh');
    try { await load(true); } finally { setBusy(null); }
  };

  /** The pull: the reader's own copy of the entry, current with the repository. One of this node's is installed as it is. */
  const pull = async (e) => {
    if (e.source === 'here') return e.group_id;
    // The reader publishes a package of this name here themselves (409 OWN_PACKAGE): nothing is pulled
    // over it, and their own package is the one to install.
    const own = (err) => refusalCode(err) === 'OWN_PACKAGE';
    let r;
    try { r = await pkgService.pullPackage({ group_id: e.group_id, repository: true }); }
    catch (err) { if (own(err)) return localOf(e, me); throw err; }
    if (!r?.ok) { if (own(r)) return localOf(e, me); throw r; }
    return r.data?.package?.packageGroupId || localOf(e, me);
  };

  const install = async (e, extra = {}) => {
    const name = nameOf(e);
    setBusy(e.group_id);
    try {
      let a = asks[e.group_id];
      if (!a) {
        const local = previews[e.group_id]?.local || await pull(e);
        const needs = await apiGet(`/v1/packages/${encodeURIComponent(local)}/config-needs`);
        a = { local, bundle: !!needs?.data?.bundle, questions: needs?.data?.questions ?? [] };
        // Asked only when the install cannot do without an answer; otherwise each part keeps its default.
        if (a.questions.some((q) => q.required)) {
          setAsks((m) => ({ ...m, [e.group_id]: a }));
          say(x('cat.asksFirstToast', { name }));
          return;
        }
      } else {
        const missing = a.questions.filter((q) => q.required && !String((answers[e.group_id] || {})[answerKey(q)] ?? '').trim());
        if (missing.length) { say(x('asksMissing', { list: missing.map(questionTitle).join(', ') }), 'error'); return; }
      }
      const config = configOf(a, answers[e.group_id]);
      // Ticked: approve the apps of someone else's package now. Left out, each app asks on its first visit.
      // The install is named as the person knows the package; without a name the node writes "<package> instance".
      // A package that makes a shared place: the name typed in the question is the reader's name for it.
      const place = e.places?.[0];
      const placeName = place ? String(placeNames[e.group_id] ?? '').trim() : '';
      const r = await pkgService.installPackage(a.local, { label: storedNameOf(e), ...(Object.keys(config).length ? { config } : {}), ...(grantApps[e.group_id] ? { grant_apps: true } : {}),
        ...(placeName ? { organism_names: { [place.key]: placeName } } : {}),
        ...(previews[e.group_id]?.version ? { version: previews[e.group_id].version } : {}), ...extra });
      if (!r?.ok) { if (!askChoice(r, e, 'install')) fail(r); return; }
      const d = r.data || {};
      const agents = (d.agents_proposed ?? []).length;
      const waits = d.status === 'awaiting_owner' || !!d.request;
      // What a place package made is named in the answer, so the reader knows where to find it.
      const made = (d.places ?? []).map((pl) => pl.name).join(', ');
      say((waits ? x('cat.waitsToast', { name })
        : place ? x('place.installedToast', { name, place: made || placeName || place.name })
        : x('cat.installedToast', { name }))
        + (agents ? ' ' + x('agentsWaitToast', { n: agents }) : ''));
      setAsks((m) => ({ ...m, [e.group_id]: undefined }));
      setAnswers((m) => ({ ...m, [e.group_id]: undefined }));
      setPlaceNames((m) => ({ ...m, [e.group_id]: undefined }));
      load();
    } catch (err) { if (!askChoice(err, e, 'install')) fail(err); } finally { setBusy(null); }
  };

  // The install asks first in its own dialog (get-page.js InstallDialog): what it makes and where, what
  // it brings first, what the apps get, and that it can be removed, so the press is a decision and not
  // a leap (Jouni, 2026-12-05). `confirming` is the group whose dialog is open. A second press after
  // the install's questions were shown was confirmed already, so it installs.
  const [confirming, setConfirming] = useState(null);
  // group → { loading } | { error } | { local, version, source, caps, unread }: what the dialog shows of
  // the package itself. Read at every opening, because a newer version may be out.
  const [previews, setPreviews] = useState({});
  const previewRun = useRef(0);
  /**
   * Read what the package can do before the person decides: fetch it (nothing is installed by that), then
   * a dry run. A package it brings with it that is still on the repository is fetched too and asked
   * again, because the shared part is often where the code is.
   */
  const loadPreview = async (e) => {
    const run = ++previewRun.current;
    const put = (p) => { if (run === previewRun.current) setPreviews((m) => ({ ...m, [e.group_id]: p })); };
    put({ loading: true });
    try {
      const local = await pull(e);
      const fetched = new Set();
      for (;;) {
        const r = await pkgService.installPackage(local, { dry_run: true });
        if (!r?.ok) throw r;
        const p = previewOf(r.data);
        const more = e.source === 'here' ? [] : p.toPull.filter((g) => !fetched.has(g));
        if (!more.length) { put({ local, ...p }); return; }
        for (const g of more) {
          fetched.add(g);
          // One that cannot be fetched stays in `unread`, by its name.
          try { await pkgService.pullPackage({ group_id: g, repository: true }); } catch (err) { swallowed('get apps: preview of a used package', err); }
        }
      }
    } catch (err) { put({ error: refusalMessage(err, x('cat.failed')) }); }
  };
  const askInstall = (e) => { if (asks[e.group_id]) { install(e); return; } setConfirming(e.group_id); loadPreview(e); };
  const cancelInstall = () => { previewRun.current++; setConfirming(null); };
  const confirmInstall = (e) => { setConfirming(null); install(e); };

  // The update asks first in its own dialog (get-page.js UpdateDialog): which version the reader has,
  // which one is out and what changed, each on its own line, so the press is a decision and not a
  // guess (Jouni's reviews, 4.12.2026). `asking` is the group whose dialog is open.
  const update = (e) => setAsking(e.group_id);
  const cancelUpdate = () => setAsking(null);
  const confirmUpdate = async (e, extra = {}) => {
    const name = nameOf(e);
    setAsking(null);
    setBusy(e.group_id);
    try {
      const local = await pull(e);
      if (!e.state.instance_id) {
        // A set has no instance of its own: installing its newer copy again adds what the new version
        // brings (a package, a workspace) and makes nothing twice; each package updates on its own entry.
        const again = await pkgService.installPackage(local, extra);
        if (!again?.ok) { if (!askChoice(again, e, 'update')) fail(again); return; }
        say(x('updatedToast', { name }));
        load();
        return;
      }
      const r = await pkgService.updateInstance(e.state.instance_id, extra);
      if (!r?.ok) { if (!askChoice(r, e, 'update')) fail(r); return; }
      const needs = r.data?.needsYou ?? [];
      const done = r.data?.applied?.updatedComponents?.length ?? 0;
      // `applied: null` with nothing waiting for the owner: the new version changes none of the parts.
      say(needs.length ? x('updatedSomeToast', { name, n: done, kept: needs.length })
        : r.data?.applied ? x('updatedToast', { name }) : x('cat.nothingChangedToast', { name }));
      load();
    } catch (err) { if (!askChoice(err, e, 'update')) fail(err); } finally { setBusy(null); }
  };

  /** The reader picked `instanceId` as the install of the shared package `group`. */
  const choose = (group, instanceId) => setChoosing((c) => (c ? { ...c, picked: { ...c.picked, [group]: instanceId } } : c));
  const cancelChoice = () => setChoosing(null);
  /** The install or update again, with the installs the reader picked. */
  const confirmChoice = (e) => {
    const c = choosing;
    if (!c) return;
    setChoosing(null);
    const extra = { dependency_instances: c.picked };
    if (c.kind === 'update') confirmUpdate(e, extra);
    else install(e, extra);
  };

  /**
   * Buy a package its author sells to accounts here: a checkout with its line, paid on Stripe's own card
   * page on the author's account (the page comes back here with aimeat_checkout and stripe_session), or
   * with the node's test money where the operator turned it on. The node decides everything.
   */
  const buy = async (e, how) => {
    const line = e.account_sale?.buy;
    if (!line) return;
    setBusy(e.group_id);
    try {
      const s = await pkgService.openCheckout({ items: [line], currency: line.currency });
      const id = s?.data?.session?.id;
      if (!s?.ok || !id) { fail(s); return; }
      if (how === 'test') {
        const done = await pkgService.completeCheckout(id, { handler: 'test.money', instrument: 'card-ok' });
        if (!done?.ok) { fail(done); return; }
        say(x('sale.boughtToast', { name: nameOf(e) }));
        load();
        return;
      }
      const card = await pkgService.cardPage(id, `${location.origin}/v1/appcat?view=get&entry=${encodeURIComponent(e.group_id)}`);
      if (!card?.ok || !card.data?.url) { fail(card); return; }
      location.assign(card.data.url);
    } catch (err) { fail(err); } finally { setBusy(null); }
  };
  // Back from the card page: finish the checkout the payment was for (the webhook does it when nobody comes back).
  useEffect(() => {
    if (!active || !me) return;
    const q = new URLSearchParams(location.search);
    const id = q.get('aimeat_checkout');
    if (!id) return;
    if (q.get('cancelled')) { say(x('sale.cancelledToast')); pkgService.leaveCardReturn(); return; }
    const stripeSession = q.get('stripe_session');
    if (!stripeSession) { pkgService.leaveCardReturn(); return; }
    // A place's purchase at the seller (`pp_…`): finished through this node, which asks the seller.
    const group = q.get('entry');
    if (id.startsWith('pp_') && group) {
      pkgService.settleCardReturn(() => apiPost('/v1/package-catalogue/buy/complete', { group_id: group, purchase: id, stripe_session: stripeSession }))
        .then((r) => { if (r?.ok) { say(x('buy.paidToast')); setInstallNext(group); } else fail(r); load(true); })
        .catch((err) => fail(err));
      return;
    }
    pkgService.finishCheckout(id, stripeSession)
      .then((done) => say(x(done.state === 'completed' ? 'sale.paidToast' : 'sale.completingToast')))
      .catch((err) => fail(err))
      // Read again however it ended: the list says what the person owns.
      .finally(() => load());
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the card page sent the person back
  }, [active, me]);

  /**
   * Buy (or renew) a paid repository entry for this AIMEAT from the node that sells it: its card page,
   * or, on a seller that runs test money, that money at once. The node and the seller decide everything.
   */
  const buyHere = async (e, act = 'buy') => {
    const name = nameOf(e);
    setBusy(e.group_id);
    try {
      const r = await apiPost('/v1/package-catalogue/buy', { group_id: e.group_id, act, ...(autoRenew[e.group_id] ? { auto_renew: true } : {}) });
      const d = r?.data;
      if (!r?.ok || !d?.purchase) { fail(r); return; }
      // The choice went with this purchase; the next one asks again.
      setAutoRenewChoices((m) => ({ ...m, [e.group_id]: false }));
      if (d.test_money) {
        const done = await apiPost('/v1/package-catalogue/buy/complete', { group_id: e.group_id, purchase: d.purchase, test_money: true });
        if (!done?.ok) { fail(done); return; }
        say(x(act === 'renew' ? 'buy.renewedTestToast' : 'buy.paidTestToast', { name }));
        if (act === 'buy') setInstallNext(e.group_id);
        load(true);
        return;
      }
      if (!d.url) { fail(r); return; }
      location.assign(d.url);
    } catch (err) { fail(err); } finally { setBusy(null); }
  };
  const renewHere = (e) => buyHere(e, 'renew');
  /** Stop the seller's automatic renewal, or turn it on again with the card it keeps. */
  const setPlaceAutoRenew = async (e, on) => {
    const name = nameOf(e);
    setBusy(e.group_id);
    try {
      const r = await apiPost('/v1/package-catalogue/auto-renew', { group_id: e.group_id, auto_renew: on });
      if (!r?.ok) { fail(r); return; }
      say(x(on ? 'buy.autoOnToast' : 'buy.autoOffToast', { name }));
      load(true);
    } catch (err) { fail(err); } finally { setBusy(null); }
  };
  // Paid: the install's own dialog opens by itself, with the package's questions, once the catalogue
  // says this AIMEAT holds it. The read from before the payment does not say so yet, so the wait goes
  // on until a read that does; installed already, nothing opens.
  useEffect(() => {
    if (!installNext || !read?.entries) return;
    const e = read.entries.find((x2) => x2.group_id === installNext);
    if (!e) return;
    if (isInstalled(e)) { setInstallNext(null); return; }
    if (!placeHeld(e) && !e.distribution) return;
    setInstallNext(null);
    askInstall(e);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per read after a purchase
  }, [read, installNext]);

  const setAutoUpdate = async (e, on) => {
    const name = nameOf(e);
    setBusy(e.group_id);
    try {
      const r = await pkgService.setInstance(e.state.instance_id, { auto_update: on });
      if (!r?.ok) { fail(r); return; }
      say(x(on ? 'autoUpdateToastOn' : 'autoUpdateToastOff', { name }));
      load();
    } catch (err) { fail(err); } finally { setBusy(null); }
  };

  return {
    read, busy, asks, answers, query, category, asking, choosing, grantApps, sheets, confirming, previews, loadPreview, placeNames, autoRenew,
    setPlaceName: (group, v) => setPlaceNames((m) => ({ ...m, [group]: v })),
    setAutoRenewChoice: (group, on) => setAutoRenewChoices((m) => ({ ...m, [group]: on })), setPlaceAutoRenew,
    refresh, install, askInstall, cancelInstall, confirmInstall, update, cancelUpdate, confirmUpdate, setAutoUpdate, setQuery, choose, cancelChoice, confirmChoice, buy, buyHere, renewHere, loadSheet,
    setGrantApps: (group, on) => setGrantApps((m) => ({ ...m, [group]: on })),
    setCategory: (c) => setCategoryState((cur) => (cur === c ? '' : c)),
    setAnswer: (group, q, value) => setAnswers((m) => ({ ...m, [group]: { ...(m[group] || {}), [answerKey(q)]: value } })),
  };
}
