/**
 * @file src/services/ai/app-limits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shape of the owner's two controls over what an app may spend: `app_allowlist` (which
 *   apps may use the AI) and `app_quotas` (an app's daily cap in USD), both in `openrouter.settings`.
 *
 *   WHY. The call checks read them leniently (services/ai/app-id.ts, call-guards.ts): an allowlist that
 *   is not a list is no allowlist, and a cap that is not a number is no cap. A write that stored such a
 *   value answered `saved: true`, so the owner believed an app was blocked or capped while it could
 *   spend the whole daily budget (security review portion 31, F-205c85a6da).
 *
 *   POST /v1/ai/settings, the one writer of the two fields, refuses a wrong value. A wrong value stored
 *   before the check is read as it always was, because stopping an owner's running app is not this
 *   check's decision; GET /v1/ai/settings names it in `problems`.
 *
 *   THE REST OF THE BODY. The same route ignored a daily budget that is not a number and every field it
 *   does not know, and answered `saved: true` for both. aiSettingsBodyProblem holds the whole body:
 *   `daily_budget_usd` is a number from 0 to 1000, absent or null (which leaves the budget as it is),
 *   and a field name the route does not know is refused by name. The fields GET answers beside the
 *   settings, and `owner_scope`, are accepted and not saved, so a caller may send GET's answer back.
 *   The tool aimeat_operator_ai_config holds the same range in its catalog schema on every surface.
 * @structure APP_LIMIT_BOUNDS · DAILY_BUDGET_MAX_USD · dailyBudgetProblem · appAllowlistProblem ·
 *   appQuotasProblem · aiSettingsProblems (stored values) · repairedAiSettings (the stored value without
 *   what is not valid) · aiSettingsVersion (what `if_version` compares) · aiSettingsBodyProblem (a write)
 * @usage
 *   const problem = aiSettingsBodyProblem(req.body);
 *   if (problem) return res.status(400).json(error(nodeId, problem.code, problem.message));
 * @version-history
 *   v1.3.0 — 2026-12-22 — aiSettingsVersion and the body's `if_version`: a save made from settings that
 *     changed meanwhile is refused and not written over them (portion 31, round 6).
 *   v1.2.0 — 2026-12-22 — repairedAiSettings and the body's `repair`: the server takes what is not valid out
 *     of the value as stored, so a caller that read an older one replaces nothing (portion 31, round 5).
 *   v1.1.0 — 2026-12-22 — The daily budget and unknown field names are checked too (F-205c85a6da, its rest).
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { canonicalJson } from '../../utils/memory-content.js';

/** The most entries either control holds, and the longest app name in it: an owner name and the longest
 *  file name fit in 300 characters. The record is read before every AI call of the account. */
export const APP_LIMIT_BOUNDS = { entries: 1000, nameChars: 300 } as const;

/** One app's cap: `daily_usd` a number from 0, or left out (or null) for no cap of its own. No other
 *  field, so a misspelt `daily_usd` is refused and not read as "no cap". */
const AppCap = z.strictObject({ daily_usd: z.number().min(0).nullish() });

/** The largest daily budget an owner may set, in USD. */
const DAILY_BUDGET_MAX_USD = 1000;
/** What a write of the settings sets. */
const SETTING_FIELDS = ['daily_budget_usd', 'app_quotas', 'app_allowlist'] as const;
/** Fields a caller may send that set nothing: what GET answers beside the settings, and `owner_scope`,
 *  which an agent sends to other routes and which this one always does (it writes the owner's record).
 *  `version` is no condition: a caller that sends GET's answer back saves as before; `if_version` is one. */
const ACCEPTED_UNSAVED = new Set<string>(['defaults', 'limits', 'problems', 'version', 'owner_scope']);
/** What `repair` may name: the settings a wrong stored value can be taken out of. A wrong budget is set again. */
const REPAIRABLE = ['app_quotas', 'app_allowlist'] as const;
export type RepairableSetting = typeof REPAIRABLE[number];
const isRepairable = (v: unknown): v is RepairableSetting => (REPAIRABLE as readonly unknown[]).includes(v);

export interface AiSettingsProblem { field: typeof SETTING_FIELDS[number]; message: string }

/** What is wrong with this daily budget, or null. Absent and `null` leave the budget as it is. */
export function dailyBudgetProblem(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  // Infinity is over the largest budget, and NaN is in no range.
  return typeof value === 'number' && value >= 0 && value <= DAILY_BUDGET_MAX_USD
    ? null : `daily_budget_usd must be a number between 0 and ${DAILY_BUDGET_MAX_USD}.`;
}

const nameProblem = (name: unknown): string | null => {
  if (typeof name !== 'string' || !name.trim()) return 'is not an app name';
  return name.length > APP_LIMIT_BOUNDS.nameChars ? `is longer than ${APP_LIMIT_BOUNDS.nameChars} characters` : null;
};
/** A name as a message quotes it: a long one is cut. */
const quoted = (name: string): string => `"${name.length > 60 ? `${name.slice(0, 60)}...` : name}"`;

/** What is wrong with this allowlist, or null. `null` means the owner keeps no list. */
export function appAllowlistProblem(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value)) return 'app_allowlist must be a list of app names, or null for no list.';
  if (value.length > APP_LIMIT_BOUNDS.entries) return `app_allowlist holds at most ${APP_LIMIT_BOUNDS.entries} apps; this one has ${value.length}.`;
  for (const [i, name] of value.entries()) {
    const problem = nameProblem(name);
    if (problem) return `app_allowlist: entry ${i + 1} ${problem}. Each entry is the name of an app, for example notes.html.`;
  }
  return null;
}

/** What is wrong with these caps, or null. `null` means no caps. */
export function appQuotasProblem(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const shape = 'app_quotas must be an object of { "<app>": { "daily_usd": <number from 0> } }.';
  if (typeof value !== 'object' || Array.isArray(value)) return shape;
  // Object.entries, not a record schema: it reads an own entry named `__proto__`, which a caller can send.
  const caps = Object.entries(value);
  if (caps.length > APP_LIMIT_BOUNDS.entries) return `app_quotas holds at most ${APP_LIMIT_BOUNDS.entries} apps; this one has ${caps.length}.`;
  for (const [app, cap] of caps) {
    const named = nameProblem(app);
    if (named) return `app_quotas: the name ${quoted(app)} ${named}.`;
    const read = AppCap.safeParse(cap ?? {});
    if (read.success) continue;
    const extra = read.error.issues.flatMap(i => i.code === 'unrecognized_keys' ? i.keys : []);
    return `app_quotas: the cap of ${quoted(app)} ${extra.length
      ? `has a field this node does not know (${extra.slice(0, 5).join(', ')})` : 'is not a number of USD a day from 0'}. ${shape}`;
  }
  return null;
}

/** Every problem of the three settings, for a write to refuse on and for the settings answer to name. */
export function aiSettingsProblems(v: Partial<Record<typeof SETTING_FIELDS[number], unknown>>): AiSettingsProblem[] {
  const checks = { daily_budget_usd: dailyBudgetProblem, app_quotas: appQuotasProblem, app_allowlist: appAllowlistProblem };
  return SETTING_FIELDS.flatMap(field => {
    const message = checks[field](v[field]);
    return message ? [{ field, message }] : [];
  });
}

/** An app's stored cap as the call checks read it, in the shape a write takes: undefined for a value they
 *  read as no cap; 0 for a negative number, which stops the app at any use as 0 does. */
function repairedCap(cap: unknown): unknown {
  if (AppCap.safeParse(cap ?? {}).success) return cap;
  const usd = (cap as { daily_usd?: unknown }).daily_usd;
  return typeof usd === 'number' && Number.isFinite(usd) ? { daily_usd: Math.max(0, usd) } : undefined;
}

/**
 * The stored settings with what is not valid taken out of `fields`, and the names of those that changed.
 * What applies to the account's calls stays as it is: they read an allowlist that is not a list, and caps
 * that are not an object, as none, so these become null; a list keeps its names (with none left it still
 * blocks every app), and the caps keep every cap that stops an app. A valid setting is not touched.
 *
 * It takes the value as stored, inside the versioned write, and never one a page read earlier: a page
 * that sent null for the wrong value it had read replaced a valid list saved after that, which opened
 * the AI to every app (security review portion 31).
 */
export function repairedAiSettings(
  prefs: Record<string, unknown>, fields: readonly RepairableSetting[],
): { prefs: Record<string, unknown>; repaired: RepairableSetting[] } {
  const next = { ...prefs };
  const repaired = REPAIRABLE.filter(f => fields.includes(f) && aiSettingsProblems({ [f]: prefs[f] }).length > 0).filter(field => {
    const value = prefs[field];
    if (field === 'app_allowlist') {
      const kept = Array.isArray(value) ? value.filter(name => !nameProblem(name)) : null;
      next[field] = kept;
      // More names than a list may hold is a problem no repair removes: the person shortens the list.
      return !Array.isArray(value) || kept!.length < value.length;
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      next[field] = null;
      return true;
    }
    const caps = Object.entries(value);
    const kept = caps.flatMap(([app, cap]) => {
      const read = nameProblem(app) ? undefined : repairedCap(cap);
      return read === undefined ? [] : [[app, read] as const];
    });
    next[field] = Object.fromEntries(kept);
    return kept.length < caps.length || kept.some(([app, cap]) => cap !== (value as Record<string, unknown>)[app]);
  });
  return { prefs: next, repaired };
}

/** What is wrong with `repair`, or null: a list of the settings to correct, none of which the body sets. */
function repairProblem(body: object): string | null {
  const { repair } = body as { repair?: unknown };
  if (repair === undefined) return null;
  if (!Array.isArray(repair) || !repair.length || !repair.every(isRepairable)) {
    return `repair must be a list with ${REPAIRABLE.join(' or ')}, or both.`;
  }
  const both = repair.find(field => field in body);
  return both ? `This body both sets ${both} and asks for its repair, and nothing was saved. Send one of the two.` : null;
}

/**
 * The version of the three settings as stored: GET answers it as `version`, and a save that sends it back
 * as `if_version` applies only while they are the same. It is taken from the three values and not from the
 * record, which also holds the model choices and the agents' own limits: a change to those is no reason to
 * refuse this save. The order of the names does not count, because a store may give them back in another one.
 */
export function aiSettingsVersion(prefs: Record<string, unknown> | null | undefined): string {
  const values = SETTING_FIELDS.map(field => prefs?.[field] ?? null);
  return createHash('sha256').update(canonicalJson(values)).digest('hex').slice(0, 32);
}

/** What is wrong with `if_version`, or null. Left out, the save applies whatever is stored. */
function ifVersionProblem(body: object): string | null {
  const { if_version: read } = body as { if_version?: unknown };
  return read === undefined || (typeof read === 'string' && read !== '') ? null
    : 'if_version must be the version GET /v1/ai/settings answered. Leave it out to save whatever is stored.';
}

/** Why this body of POST /v1/ai/settings is refused, or null. A refused body saves nothing. */
export function aiSettingsBodyProblem(body: unknown): { code: 'INVALID_BODY' | 'INVALID_BUDGET'; message: string } | null {
  const fields = `${SETTING_FIELDS.slice(0, -1).join(', ')} and ${SETTING_FIELDS.at(-1)}`;
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { code: 'INVALID_BODY', message: `The body must be a JSON object with ${fields}.` };
  }
  const unknown = Object.keys(body).filter(k => k !== 'repair' && k !== 'if_version' && !(SETTING_FIELDS as readonly string[]).includes(k) && !ACCEPTED_UNSAVED.has(k));
  if (unknown.length) {
    return {
      code: 'INVALID_BODY',
      message: `This route does not know ${unknown.slice(0, 5).map(quoted).join(', ')}, and nothing was saved. `
        + `It sets ${fields}. The models are set with POST /v1/ai/config.`,
    };
  }
  const request = repairProblem(body) ?? ifVersionProblem(body);
  if (request) return { code: 'INVALID_BODY', message: request };
  const wrong = aiSettingsProblems(body)[0];
  return wrong ? { code: wrong.field === 'daily_budget_usd' ? 'INVALID_BUDGET' : 'INVALID_BODY', message: wrong.message } : null;
}
