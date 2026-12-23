/**
 * @file public/js/services/ai-app-usage.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What every screen that shows AI use by app says the same way: the name of the row that sums
 *   the apps a full day has no row for, the draft of the apps' daily limits, and the sentence about a
 *   stored budget, app limit or app list that is not valid, with the save that clears it.
 *
 *   A day's record keeps a row for at most 200 apps and sums the rest under `_other`
 *   (services/ai/usage-record.ts OTHER_APPS), so that name is the node's own and not an app's: it gets
 *   words here, and no limit can be set for it. GET /v1/ai/settings names a stored budget, app limit or
 *   allowlist of the wrong shape in `problems` (services/ai/app-limits.ts). The calls read a limit that is
 *   not a number as no limit and an allowlist that is not a list as no list, so removing those changes
 *   nothing that applies. A list with a wrong entry still applies: its other names are kept.
 * @structure OTHER_APPS · appUsageName(app) · appLimitsOf(settings) · capDraftsOf(settings) ·
 *   budgetDraftOf(settings) · capDraftsAfter(typed, was, now) · budgetDraftAfter(typed, was, now) ·
 *   settingsSave(change, settings) · changedMeanwhileWords(err) · AGENTS_AND_CHAT · appNameOf(name) ·
 *   appListDraftOf(settings) · appListNames(draft, stored, used) · appListValue(draft) ·
 *   appListAfter(typed, was, now) · limitProblems(settings, fields) · repairWords(answer)
 * @usage import { appUsageName, capDraftsOf, limitProblems } from '/js/services/ai-app-usage.js';
 * @version-history
 *   v1.4.0 — 2026-12-23 — The form of the list of apps that may use the AI (security review portion 31, D3).
 *   v1.3.0 — 2026-12-22 — A save of the budget or the limits names the version of the settings it was made
 *     from (settingsSave), so it replaces nothing saved elsewhere meanwhile; after a new read the numbers the
 *     person typed stay in their fields (security review portion 31, round 6).
 *   v1.2.0 — 2026-12-22 — A `fix` asks the node to repair the stored value and sends none of its own, so a
 *     valid list or limit saved after the page was read stays; repairWords says which it was. A list with
 *     no app name in it is said to block every app.
 *   v1.1.0 — 2026-12-22 — capDraftsOf: a stored limit that is not valid is an empty field, so the next save
 *     clears it. limitProblems replaces limitProblemWords: the sentence names the apps, and a value no field
 *     shows comes with the save that removes it.
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31).
 */
import { t } from '/js/i18n.js';
import { refusalCode } from '/js/refusal-words.js';

/** The node's own name for the apps past the rows of a day. */
export const OTHER_APPS = '_other';

/** An app of a usage answer as a person reads it. */
export const appUsageName = (app) => (app === OTHER_APPS ? t('aipage.otherApps') : app);

/** What POST /v1/ai/settings takes (services/ai/app-limits.ts APP_LIMIT_BOUNDS). */
const BOUNDS = { entries: 1000, nameChars: 300 };
const isAppName = (name) => typeof name === 'string' && !!name.trim() && name.length <= BOUNDS.nameChars;
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** The stored daily limits by app, or none when what is stored is not an object of them. */
export function appLimitsOf(settings) {
  return isObject(settings?.app_quotas) ? settings.app_quotas : {};
}

/** Whether the node would save this limit as it is: { daily_usd: a number from 0, or none }. */
const isValidLimit = (v) => v == null || (isObject(v) && Object.keys(v).every((k) => k === 'daily_usd')
  && (v.daily_usd == null || (typeof v.daily_usd === 'number' && v.daily_usd >= 0)));

/**
 * The apps' limits as the fields of a form hold them: app → text, '' for no limit of its own. A stored
 * value that is not a number is no limit to the calls, so it is '' here; a negative number stops the app
 * at any use, which is what 0 does. A name the node does not take is left out: no app has it.
 * @param {any} settings the answer of GET /v1/ai/settings
 * @returns {Record<string, string>}
 */
export function capDraftsOf(settings) {
  return Object.fromEntries(Object.entries(appLimitsOf(settings)).filter(([app]) => isAppName(app)).map(([app, v]) => {
    const n = v?.daily_usd;
    return [app, typeof n === 'number' && Number.isFinite(n) ? String(Math.max(0, n)) : ''];
  }));
}

/** The stored daily budget as the field of a form holds it. */
export const budgetDraftOf = (settings) => String(settings?.daily_budget_usd ?? 1);

/** Whether two fields say the same limit: both empty, or the same number. */
const sameDraft = (a, b) => {
  const [x, y] = [a, b].map((v) => String(v ?? '').trim());
  return x === y || (x !== '' && y !== '' && Number(x) === Number(y));
};

/**
 * The fields of the limits after the settings are read again: what the person typed stays, and every
 * field they left as it was shows what is saved now.
 * @param {Record<string, string>} typed the fields as they are
 * @param {any} was the settings the fields were filled from, null before the first read
 * @param {any} now the answer of GET /v1/ai/settings just read
 * @returns {Record<string, string>}
 */
export function capDraftsAfter(typed, was, now) {
  const [before, saved] = [capDraftsOf(was), capDraftsOf(now)];
  const kept = Object.entries(typed || {}).filter(([app, v]) => !sameDraft(v, before[app]) && !sameDraft(v, saved[app]));
  return { ...saved, ...Object.fromEntries(kept) };
}

/** The field of the daily budget after the settings are read again, by the rule of capDraftsAfter. */
export const budgetDraftAfter = (typed, was, now) => (!was || sameDraft(typed, budgetDraftOf(was)) || sameDraft(typed, budgetDraftOf(now))
  ? budgetDraftOf(now) : typed);

/**
 * The body of a save made from these settings: the node refuses it with 409 VERSION_CONFLICT when the
 * budget, the limits or the app list changed after they were read, and saves nothing.
 * @param {Record<string, unknown>} change what the person set
 * @param {any} settings the answer of GET /v1/ai/settings the form was filled from
 */
export const settingsSave = (change, settings) => (settings?.version ? { ...change, if_version: settings.version } : change);

/** The sentence for a save refused because the settings changed meanwhile, or '' for any other refusal. */
export const changedMeanwhileWords = (err) => (refusalCode(err) === 'VERSION_CONFLICT' ? t('aipage.settingsChanged') : '');

/** The name the AIMEAT chat and the agents' own model calls use the AI under. */
export const AGENTS_AND_CHAT = 'llm-proxy';

/** An app's name as the node counts it: without the blanks around it and `.html` (services/ai/app-id.ts). */
export const appNameOf = (name) => String(name ?? '').trim().replace(/\.html$/i, '');

/** The stored list of the apps that may use the AI, as a form holds it: `only` false means every app
 *  may. A stored value that is not a list stops no app, so it reads as none. */
export function appListDraftOf(settings) {
  const list = settings?.app_allowlist;
  return { only: Array.isArray(list), names: Array.isArray(list) ? list.filter(isAppName) : [] };
}

/** The names a form offers: the ones on the draft and on the stored list, then the ones that used the
 *  AI. The node's own sums (`_other`, `_unknown`) are no app, and one app under two names is one row. */
export function appListNames(draft, stored, used) {
  const seen = new Set();
  return [...draft.names, ...stored.names, AGENTS_AND_CHAT, ...(used || [])].filter((name) => {
    const app = appNameOf(name);
    if (!isAppName(name) || !app || app.startsWith('_') || seen.has(app)) return false;
    seen.add(app);
    return true;
  }).sort((a, b) => a.localeCompare(b));
}

/** What a draft saves: the list, or null for no list. */
export const appListValue = (draft) => (draft.only ? draft.names : null);

/** The form of the app list after the settings are read again: what is saved now, with the names the
 *  person added and removed since `was`, so neither side's change is lost. */
export function appListAfter(typed, was, now) {
  const [before, saved] = [appListDraftOf(was), appListDraftOf(now)];
  const added = typed.names.filter((n) => !before.names.includes(n) && !saved.names.includes(n));
  const removed = before.names.filter((n) => !typed.names.includes(n));
  return {
    only: typed.only !== before.only ? typed.only : saved.only,
    names: [...saved.names.filter((n) => !removed.includes(n)), ...added],
  };
}

/** A few names for a sentence, a long one cut. */
function namesOf(apps) {
  const shown = apps.slice(0, 5).map((a) => (a.length > 60 ? `${a.slice(0, 60)}…` : a)).join(', ');
  return apps.length > 5 ? `${shown} (+${apps.length - 5})` : shown;
}

const words = (key, vars) => t(`aipage.limitProblem.${key}`, vars);
/** The button of a sentence. It names the setting and sends no value: this page's copy may be old, and the
 *  node takes out only what is not valid in the value as stored now. */
const fixOf = (key, field) => ({ label: words(`${key}Fix`), body: { repair: [field] } });

function quotasProblem(settings) {
  if (!isObject(settings.app_quotas)) return { words: words('quotasAll'), fix: fixOf('quotasAll', 'app_quotas') };
  const limits = Object.entries(settings.app_quotas);
  const apps = limits.filter(([app, v]) => isAppName(app) && !isValidLimit(v)).map(([app]) => app);
  if (apps.length) return { words: words('quotasApps', { apps: namesOf(apps) }), fix: fixOf('quotas', 'app_quotas') };
  // With every limit valid there are too many of them, and only the person can choose which to remove.
  return { words: words('quotas'), ...(limits.every(([app]) => isAppName(app)) ? {} : { fix: fixOf('quotas', 'app_quotas') }) };
}

function allowlistProblem(settings) {
  const list = settings.app_allowlist;
  if (!Array.isArray(list)) return { words: words('allowlist'), fix: fixOf('allowlist', 'app_allowlist') };
  const names = list.filter(isAppName).length;
  // Too many names is a list that applies and that nobody but the person can shorten.
  if (names > BOUNDS.entries) return { words: words('allowlistLong', { n: BOUNDS.entries }) };
  return { words: words(names ? 'allowlistEntries' : 'allowlistNoNames'), fix: fixOf('allowlistEntries', 'app_allowlist') };
}

const PROBLEMS = { daily_budget_usd: () => ({ words: words('budget') }), app_quotas: quotasProblem, app_allowlist: allowlistProblem };

/**
 * One entry for each of `fields` whose stored value the node found wrong: the sentence in the person's
 * language and, for what the node can take out, `fix`: the button's label and the body of
 * POST /v1/ai/settings that asks for it (repairWords says what it did). [] when nothing is wrong.
 * @param {any} settings the answer of GET /v1/ai/settings
 * @returns {{ field: string, words: string, fix?: { label: string, body: { repair: string[] } } }[]}
 */
export function limitProblems(settings, fields = ['app_quotas', 'app_allowlist']) {
  const wrong = new Set((Array.isArray(settings?.problems) ? settings.problems : []).map((p) => p?.field));
  return fields.filter((f) => wrong.has(f)).map((f) => ({ field: f, ...PROBLEMS[f](settings) }));
}

/**
 * What a press of a `fix` button did, from the node's answer: it removed what was not valid, or it found
 * a valid value, saved after this page was read, and left it.
 * @param {any} answer the answer of POST /v1/ai/settings
 */
export function repairWords(answer) {
  return words(answer?.data?.repaired?.length ? 'repaired' : 'nothingToRepair');
}
