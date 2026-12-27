/**
 * @file public/views/profile/access/frame.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the Access page's views share: the words (x), a key's rights said in the
 *   reader's language (a scope word becomes a phrase from this page's own vocabulary, then the
 *   consent screen's sentence, then the shared scope sentence tree; the eight-word base package is
 *   folded into one tag), a token's level in words, the rows of section 02 built from the grants and
 *   the tokens with the filters that turn them, dates, the crumb and the rail links.
 * @structure x · n · dateWord · timeWord · daysAgo · scopeSentence · rightsInWords · rightGroups ·
 *   familyWord · familyHeading · levelOf · presetOf · rightsLine · levelWords · keyRows ·
 *   ownConsents · agentConsents · giverName · crumb · pageLinks
 * @usage import { x, keyRows, rightsInWords } from './frame.js';
 * @version-history
 *   v1.5.0 — 2026-12-27 — ownConsents, agentConsents and giverName: the overview gives the consents the
 *     person's agents gave too (security review portion 73, 73-5).
 *   v1.4.1 — 2026-12-26 — The link to the Data Wallet has the page's name in the view the person uses.
 *   v1.4.0 — 2026-12-05 — The token form's words: levelOf, presetOf (a key made from a preset is tagged
 *     with it in the list), rightsLine (what a token opens, one sentence, before and after it is made);
 *     familyWord falls back to the agent editor's name for a family
 *     (wish-p-syavain-joka-saa-vain-julkaista-paketit).
 *   v1.3.0 — 2026-11-01 — On a node the store sold the rail has no Security (operator) link: the
 *     owner there is a customer, not the node's operator (Grok's first-timer review 1.11 b).
 *   v1.2.0 — 2026-11-01 — x() reads a `<key>Place` variant on a node the store sold: no "key" words
 *     and no password warning for a buyer who signs in by emailed link (Jouni's review, Access page).
 *   v1.1.0 — 2026-09-26 — The crumb and the rail's page links are data for SettingsPage (the steps,
 *     and { tab, label, count } items); the local openTab goes, the Rail opens a tab itself (page
 *     parts, a move: nothing on the page changes).
 *   v1.0.0 — 2026-09-05 — Initial (design canvas "AIMEAT Pääsy-sivu", direction A).
 */
import { t } from '/js/i18n.js';
import { customerNode } from '/js/site.js';
import { pageName } from '../focus-menu.js';
import { date as fmtDate, time as fmtTime, num as fmtNum } from '/js/format.js';

/**
 * The page's words. On a node the store sold, a string with a `<key>Place` variant reads that one:
 * the buyer signs in with an emailed link and never needs "key" words (Jouni 2026-11-01).
 */
export const x = (key, vars) => {
  if (customerNode()) {
    const place = 'accesspage.' + key + 'Place';
    const said = t(place, vars);
    if (said !== place) return said;
  }
  return t('accesspage.' + key, vars);
};

// The six copies of localeTag() that used to live here derived the FORMAT from the LANGUAGE, and
// they had already drifted: five gave English en-GB while the money path special-cased en-US. The
// format is the reader's own now, from their profile, falling back to their browser. /js/format.js

export function dateWord(iso) {
  if (!iso) return '';
  return fmtDate(iso, { day: 'numeric', month: 'numeric', year: 'numeric' });
}
export function timeWord(iso) {
  if (!iso) return '';
  return fmtTime(iso, { hour: '2-digit', minute: '2-digit' });
}
export const n = (v) => fmtNum(Number(v) || 0);
export const daysAgo = (iso, now = Date.now()) => (iso ? Math.floor((now - new Date(iso).getTime()) / 86400000) : null);

/* ── A scope word in the reader's language ──────────────────────────────────────────────────── */

/** The sentence chain: this page's phrase, the consent screen's line, the shared scope tree, the word. */
export function scopeSentence(scope) {
  const i = scope.indexOf(':');
  const f = i > 0 ? scope.slice(0, i) : scope;
  // A third part names the one thing the word opens: datapackage:read:open-findings.
  const [p, name] = i > 0 ? scope.slice(i + 1).split(':') : [''];
  for (const key of [`accesspage.scope.${f}.${p}`, `appGrant.scopeText.${f}.${p}`, `profile.agents.scopeUi.scopeText.${f}.${p}`]) {
    const s = name ? t(key, { name }) : t(key);
    if (s && s !== key) return s;
  }
  return scope;
}

/** "reads, writes and deletes" for a verb family: the verbs joined in the reader's language. */
function verbs(family, perms) {
  const words = perms.map((p) => x(`verb.${family}.${p}`)).filter((w) => w && !w.startsWith('accesspage.'));
  if (!words.length) return '';
  if (words.length === 1) return words[0];
  return `${words.slice(0, -1).join(', ')} ${x('and')} ${words[words.length - 1]}`;
}

/**
 * The rights a key holds, as phrases, with the base package folded into one tag.
 * @returns {{ phrases: string[], base: boolean, extra: string[] }} phrases in words (memory and
 *   files as one phrase each), whether the whole base package is present, and the scope words the
 *   phrases cover.
 */
export function rightsInWords(scopes, basePackage) {
  const held = Array.isArray(scopes) ? scopes : [];
  const base = basePackage.length > 0 && basePackage.every((s) => held.includes(s));
  const rest = base ? held.filter((s) => !basePackage.includes(s)) : held;
  const phrases = [];
  const covered = new Set();
  const order = ['read', 'write', 'delete'];
  for (const [family, object] of [['memory', 'memory'], ['storage', 'files']]) {
    const perms = order.filter((p) => rest.includes(`${family}:${p}`));
    if (perms.length) {
      const v = verbs(family, perms);
      if (v) { phrases.push(`${v} ${x('object.' + object)}`); perms.forEach((p) => covered.add(`${family}:${p}`)); }
    }
  }
  for (const s of rest) {
    if (covered.has(s)) continue;
    phrases.push(scopeSentence(s));
    covered.add(s);
  }
  return { phrases, base, extra: [...covered] };
}

/** The rights of one opened key, one group per line: label, phrase, the scope words the line takes away. */
export function rightGroups(scopes, basePackage) {
  const held = Array.isArray(scopes) ? scopes : [];
  const base = basePackage.length > 0 && basePackage.every((s) => held.includes(s));
  const rest = base ? held.filter((s) => !basePackage.includes(s)) : held;
  // One row per family ("your memory", "your automations"), never one per word: the label is the
  // thing the right is about, and the sentence says what the key may do with it. Memory and files
  // fold read/write/delete into one verb phrase; every other family lists its sentences.
  const byFamily = new Map();
  for (const s of rest) {
    const family = s.split(':')[0];
    if (!byFamily.has(family)) byFamily.set(family, []);
    byFamily.get(family).push(s);
  }
  const groups = [];
  for (const [family, words] of byFamily) {
    const perms = words.map((w) => w.split(':')[1]);
    const object = family === 'memory' ? 'memory' : family === 'storage' ? 'files' : null;
    const folds = object && perms.every((p) => ['read', 'write', 'delete'].includes(p));
    const text = folds ? `${verbs(family, perms)} ${x('object.' + object)}` : words.map(scopeSentence).join(' · ');
    groups.push({ id: family, label: familyWord(family), text, scopes: words });
  }
  if (base) groups.push({ id: 'base', label: x('basePackage'), text: basePackage.map(scopeSentence).join(' · '), scopes: [...basePackage], base: true });
  return groups;
}

/** The thing a scope family is about, as a label ("your memory"); the agent editor's name for the
 *  family next, and the bare family word when no language has named it yet, which is a missing key
 *  and not a crash. */
export function familyWord(family) {
  const v = x('fam.' + family);
  if (v !== 'accesspage.fam.' + family) return v;
  const key = 'profile.agents.scopeUi.domain' + family.charAt(0).toUpperCase() + family.slice(1);
  const d = t(key);
  return d && d !== key ? d : family;
}

/** A family as a heading ("Memory", "Packages"): the agent editor's name for it, which every family of
 *  the vocabulary has, else the page's own word. */
export function familyHeading(family) {
  const key = 'profile.agents.scopeUi.domain' + family.charAt(0).toUpperCase() + family.slice(1);
  const d = t(key);
  return d && d !== key ? d : familyWord(family);
}

/* ── The token form's choice and what a token opens ─────────────────────────────────────────── */

/** The level a choice of the token form makes: acting as the owner, running the server, or the ticks. */
export const levelOf = (choice) => (choice === 'owner' || choice === 'operator' ? choice : 'scoped');

/** The preset whose words are exactly these, or null: a token made from a preset and left as it was. */
export function presetOf(scopes, presets) {
  const held = [...new Set(Array.isArray(scopes) ? scopes : [])].sort();
  return (presets || []).find((p) => {
    const want = [...p.scopes].sort();
    return want.length === held.length && want.every((s, i) => s === held[i]);
  }) || null;
}

/** Phrases joined in the reader's language: "a, b and c". */
function joined(list) {
  if (list.length < 2) return list[0] || '';
  return `${list.slice(0, -1).join(', ')} ${x('and')} ${list[list.length - 1]}`;
}

/**
 * What a token opens, in one sentence, before it is made and after: the preset's own sentence when the
 * words are a preset's, the level's warning for a token that acts as the owner or runs the server, and
 * otherwise the permissions in words. `risky` marks the two levels that open everything.
 */
export function rightsLine({ level, scopes, presets, basePackage = [] }) {
  if (level === 'operator') return { text: x('rights.operator'), risky: true };
  if (level === 'owner') return { text: x('rights.owner'), risky: true };
  const p = presetOf(scopes, presets);
  if (p) return { text: x('preset.' + p.id + '.does'), risky: false };
  const r = rightsInWords(scopes, basePackage);
  const phrases = r.base ? [x('basePackage'), ...r.phrases] : r.phrases;
  return { text: phrases.length ? x('rights.may', { list: joined(phrases) }) : x('rights.none'), risky: false };
}

/** A token's level, in words and as a tag. A token whose words are a preset's is tagged with the preset. */
export function levelWords(tok, basePackage, presets = []) {
  if (tok.grant_operator) return { tag: x('level.operator'), text: x('level.operatorText'), low: true };
  if (tok.grant_owner) return { tag: x('level.owner'), text: x('level.ownerText'), low: true };
  const p = presetOf(tok.scopes, presets);
  const r = rightsInWords(tok.scopes, basePackage);
  return { tag: p ? x('preset.' + p.id + '.name') : x('level.scoped'), text: r.phrases.join(', ') || x('level.nothing'), low: false };
}

/* ── The rows of section 02 ─────────────────────────────────────────────────────────────────── */

export const UNUSED_DAYS = 30;
/** "kansi.apps.aimeat.io" out of an origin; a value that is not a URL is shown as it is. */
const hostOf = (u) => String(u || '').replace(/^[a-z]+:\/\//i, '').replace(/[/?#].*$/, '');

/**
 * One row per key: the apps' grants and the tokens in one list, most recently used first.
 * @returns {Array<{ id, kind, name, sub, subLow, words, base, last, lastLow, expires, canSpend, grant, token }>}
 */
export function keyRows(ov, now = Date.now()) {
  const base = ov?.base_package || [];
  const rows = [];
  for (const g of ov?.appGrants?.grants || []) {
    const r = rightsInWords(g.scopes, base);
    const last = g.last_used_at || null;
    const idle = daysAgo(last || g.granted_at, now);
    const origin = hostOf(g.app_origin);
    rows.push({
      id: g.grant_id, kind: 'app', name: g.app_name || g.app, origin,
      sub: [x('kind.app'), origin, x('keyGranted', { date: dateWord(g.granted_at) })].filter(Boolean).join(' · '),
      subLow: false, words: r.phrases, base: r.base, last, idle,
      lastLow: idle != null && idle >= UNUSED_DAYS, expires: null, canSpend: !!g.can_spend, spendCap: g.spend_cap_morsels ?? null, spent: g.spent_morsels ?? 0,
      fixedAt: g.scopes_fixed_at || null, scopes: g.scopes || [], grant: g, token: null,
      usedAt: last || g.granted_at,
    });
  }
  for (const tk of ov?.accessTokens?.tokens || []) {
    const lv = levelWords(tk, base, ov?.token_presets);
    const last = tk.last_used_at || null;
    const idle = daysAgo(last || tk.created_at, now);
    const expired = tk.expires_at ? new Date(tk.expires_at).getTime() < now : false;
    const expiry = tk.expires_at ? x(expired ? 'expired' : 'expires', { date: dateWord(tk.expires_at) }) : x('neverExpires');
    rows.push({
      id: tk.id, kind: 'token', name: tk.label, origin: '',
      sub: [x('kind.token'), lv.tag, x('tokenCreated', { date: dateWord(tk.created_at) }), expiry].join(' · '),
      subLow: lv.low || !tk.expires_at, words: [lv.text], base: false, last, idle,
      lastLow: idle != null && idle >= UNUSED_DAYS, expires: tk.expires_at || null, expired, canSpend: false,
      fixedAt: null, scopes: tk.scopes || [], grant: null, token: tk, level: lv,
      usedAt: last || tk.created_at,
    });
  }
  return rows.sort((a, b) => (a.usedAt < b.usedAt ? 1 : a.usedAt > b.usedAt ? -1 : 0));
}

export const FILTERS = ['all', 'apps', 'tokens', 'day', 'unused', 'spend'];
export function filterRows(rows, filter, now = Date.now()) {
  switch (filter) {
    case 'apps': return rows.filter((r) => r.kind === 'app');
    case 'tokens': return rows.filter((r) => r.kind === 'token');
    case 'day': return rows.filter((r) => r.last && now - new Date(r.last).getTime() < 86400000);
    case 'unused': return rows.filter((r) => r.lastLow);
    case 'spend': return rows.filter((r) => r.canSpend);
    default: return rows;
  }
}

/* ── The consents: the person's own, and those their agents gave ────────────────────────────── */

/** Under whom a consent is filed: `holder`, absent from a server older than 2026-12-27 (its rows are all the person's). */
const holderOf = (c) => String(c?.holder || '');

/** The consents the person gave: the servers that may sign them in and those this one acts on are read from these. */
export const ownConsents = (consents) =>
  (consents || []).filter((c) => !holderOf(c).includes('#') && !holderOf(c).startsWith('organism:'));

/**
 * The consents in force that an agent, a token or an app of the person gave to its own data. The reach
 * `auth` is a sign-in permission only on the person's own consent, and the words of a grant read it as
 * one; on an agent's it opens the data like any other, so it is given here as `federation`.
 */
export const agentConsents = (consents) => (consents || [])
  .filter((c) => holderOf(c).includes('#') && c.status === 'active')
  .map((c) => (c.scope === 'auth' ? { ...c, scope: 'federation' } : c));

/** Who gave it, as the page prints it: a token's label, else the agent's or the app's own name. */
export function giverName(holder, tokens) {
  const label = (tokens || []).find((tk) => tk.gaii === holder)?.label;
  return label || String(holder || '').split('#')[0].replace(/^eco:/, '');
}

/* ── The crumb and the rail, as data for SettingsPage (components/SettingsPage.js) ─────────── */

/** The crumb's steps: Settings / Account / Access, the last one the page you are on. */
export function crumb() {
  return [t('nav.profile'), t('profile.landing.menuAccount'), t('profile.tabs.access')];
}

/** The sibling pages in the rail, each a Settings tab (→ … →); Security is the operator's only,
 *  and a node the store sold has no operator page in the rail: its owner is a customer. */
export function pageLinks(isOperator) {
  return [
    { tab: 'fleet', label: t('profile.tabs.fleet') },
    { tab: 'dataWallet', label: pageName('dataWallet', 'profile.tabs.dataWallet') },
    { tab: 'mcp', label: t('profile.tabs.mcp') },
    isOperator && !customerNode() ? { tab: 'security', label: t('profile.tabs.security'), count: x('operatorOnly') } : null,
  ];
}
