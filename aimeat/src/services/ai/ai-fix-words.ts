/**
 * @file ai-fix-words.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a person reads when their AI is off, and where it takes them. Every AI refusal
 *   and every capability that is off carries three things: `fix`, one sentence for the person in
 *   their language with no tool or field names in it; `agentFix`, the same fix written for an AI
 *   that can act on it (tool names, parameters); and `settingsUrl`, the address of the AI settings
 *   page opened at the provider to fix, with its test chosen when a test is the fix.
 *
 *   Why: an app showed a person "The owner's rules use only tested providers. Test one:
 *   aimeat_ai_provider_test { provider, capability: "text" }", because the SDK's docs said `fix` is
 *   the sentence an app shows the person and the node wrote it for an AI. Jouni, 2026-10-02: the test
 *   is right, but nothing led the person to the place where they press it.
 *
 *   The language: the language the person chose in the interface (the aimeat-lang cookie), then the
 *   one saved on their account, then their browser's, then English.
 * @structure CapabilityReason · reasonOf · agentFixFor · aiSettingsUrl · personLocale · personFixFor ·
 *   withPersonFix · BalanceChoice · balanceChoices
 * @version-history
 *   v1.6.0 — 2026-12-29 — BUDGET_EXHAUSTED on the node's key says which pocket is empty (SpentPocket): it told a
 *     person with a used-up allowance to wait until midnight, when nothing would come back.
 *   v1.5.0 — 2026-12-23 — APP_NOT_ALLOWED names the tool and the page that change the owner's app list
 *     (security review portion 31, decision D3).
 *   v1.4.0 — 2026-12-22 — KEY_HELD names the tool that allows the saved key (security review portion 31).
 *   v1.3.0 — 2026-12-22 — KEY_HELD: a saved key that is not sent because the provider's address changed
 *     has its own words and a link to that provider; the person was told to add a key (security review
 *     portion 31, F-e3659c17ab).
 *   v1.2.0 — 2026-11-21 — A refusal whose every provider was left out for leaving this machine
 *     carries `requiresLocal: true` and an agentFix naming the app's local.<cap>=yes or a local role
 *     (localOnlyFix); the person's sentence and the reason are unchanged.
 *   v1.1.1 — 2026-11-01 — No free-model way on in eu-only (ai.region_mode), where the free router does not run.
 *   v1.1.0 — 2026-10-29 — BALANCE_SPENT (AI_BALANCE_SPENT: the allowance the owner bought is used up)
 *     carries `choices`, the three ways on that Jouni named: buy more, their own key, the free model
 *     (UX review 2026-10-29, A1).
 *   v1.0.0 — 2026-10-02 — Initial: reasonOf and the AI-facing fix moved here from capabilities.ts; the
 *     person's sentence, the settings link and the refusal decorator added.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { createT, LOCALES, type Locale } from '../../i18n.js';
import { displayPrefsFor } from '../display-prefs.js';
import { AiCompletionError } from '../ai-record/errors.js';
import { freeModelOf } from './openrouter-region.js';
import type { AiCapability } from '../ai-record/types.js';

export type CapabilityReason =
  | 'NO_MODEL' | 'NO_PROVIDER_SUPPORTS' | 'NO_KEY' | 'KEY_HELD' | 'POLICY_EMPTY' | 'BUDGET_EXHAUSTED' | 'RETIRED_MODEL'
  | 'UNTESTED' | 'APP_NOT_ALLOWED' | 'UNAVAILABLE' | 'BALANCE_SPENT';

/**
 * Which pocket of the node's key is empty, when a refusal with the reason BUDGET_EXHAUSTED is not
 * about the person's own daily budget (allowance.ts NodeKeyStanding). The reason itself stays, because
 * apps read it; the words and the choices follow the pocket.
 */
export type SpentPocket = 'allowance-spent' | 'month-spent' | 'account-daily-limit' | 'node-daily-limit' | 'service-key-spent' | 'too-costly';
const SPENT_WORDS: Readonly<Record<SpentPocket, string>> = {
  'allowance-spent': 'SPENT_ALLOWANCE', 'month-spent': 'SPENT_MONTH', 'account-daily-limit': 'SPENT_DAY', 'node-daily-limit': 'SPENT_DAY',
  'service-key-spent': 'SPENT_SERVICE', 'too-costly': 'SPENT_TOO_COSTLY',
};
export interface Spent { pocket: SpentPocket; fullAgain?: string }

/** The empty pocket a refusal names in its details, or undefined for the person's own budget. */
export function spentOf(e: AiCompletionError): Spent | undefined {
  const d = (e.details ?? {}) as { spent?: unknown; fullAgain?: unknown };
  if (typeof d.spent !== 'string' || !Object.hasOwn(SPENT_WORDS, d.spent)) return undefined;
  return { pocket: d.spent as SpentPocket, ...(typeof d.fullAgain === 'string' ? { fullAgain: d.fullAgain } : {}) };
}

function agentSpentFix(s: Spent): string {
  switch (s.pocket) {
    case 'month-spent': return `The owner's AI amount on this node for this month is used up. It is full again on ${s.fullAgain ?? 'the first day of next month'} (UTC). Tell the owner, with the choices in details.choices, and do not try the call again before then.`;
    case 'account-daily-limit': case 'node-daily-limit': return 'The daily limit on the node\'s key is reached. It opens again at midnight UTC, or the owner sets their own key on the AI models page (settingsUrl).';
    case 'service-key-spent': return 'The node\'s own AI key has no money left, and its operators have been told. The owner has nothing to buy: try again later, or the owner sets their own key on the AI models page (settingsUrl).';
    case 'too-costly': return 'What is left of the owner\'s AI allowance does not cover this call. Send less text or ask for a shorter answer, or give the owner the choices in details.choices.';
    default: return 'The owner\'s AI allowance on this node is used up, and it does not come back by itself. Tell the owner, with the choices in details.choices, and do not try the call again before they have acted.';
  }
}

const KEY_CODES = new Set(['NO_API_KEY', 'NODE_KEY_HOST', 'ENCRYPTION_NOT_CONFIGURED']);
const MODEL_CODES = new Set(['NO_IMAGE_MODEL', 'NO_STT_MODEL', 'NO_TTS_MODEL', 'NO_EMBED_MODEL']);
const BUDGET_CODES = new Set(['QUOTA_EXHAUSTED', 'APP_QUOTA_EXHAUSTED', 'AGENT_QUOTA_EXHAUSTED']);

/** Whether a refusal with this code is about the payer's own money: their budget, their allowance or their key's balance. */
export const isPayersMoneyCode = (code: string): boolean => BUDGET_CODES.has(code) || code === 'AI_BALANCE_SPENT';

/** The reason a refusal stands for. */
export function reasonOf(e: AiCompletionError): CapabilityReason {
  if (MODEL_CODES.has(e.code)) return 'NO_MODEL';
  // A key is saved but held (key-binding.ts): the code is a missing key's, the words are not.
  if (e.code === 'NO_API_KEY' && heldProviderOf(e)) return 'KEY_HELD';
  if (KEY_CODES.has(e.code)) return 'NO_KEY';
  if (e.code === 'AI_BALANCE_SPENT') return 'BALANCE_SPENT';
  if (BUDGET_CODES.has(e.code)) return 'BUDGET_EXHAUSTED';
  if (e.code === 'AI_MODEL_POLICY_EMPTY' || e.code === 'AI_MODEL_NOT_ALLOWED') return 'POLICY_EMPTY';
  if (e.code === 'APP_NOT_ALLOWED' || e.code === 'APP_ID_REQUIRED') return 'APP_NOT_ALLOWED';
  if (e.code === 'AI_PROVIDER_TYPE_NOT_ALLOWED') return 'NO_PROVIDER_SUPPORTS';
  if (e.code === 'AI_CAPABILITY_UNAVAILABLE') {
    const reasons = rejectedOf(e).map(r => r.reason);
    if (reasons.length === 0 || reasons.every(r => r === 'capability-off' || r === 'type-not-allowed' || r === 'requires-local')) return 'NO_PROVIDER_SUPPORTS';
    if (reasons.includes('no-model')) return 'NO_MODEL';
    if (reasons.includes('key-held')) return 'KEY_HELD';
    if (reasons.includes('no-key')) return 'NO_KEY';
    if (reasons.includes('policy')) return 'POLICY_EMPTY';
    if (reasons.includes('untested')) return 'UNTESTED';
  }
  return 'UNAVAILABLE';
}

interface Rejected { provider: string; title?: string; reason: string }
function rejectedOf(e: AiCompletionError): Rejected[] {
  const r = (e.details as { rejected?: unknown } | undefined)?.rejected;
  return Array.isArray(r) ? r.filter((x): x is Rejected => !!x && typeof x === 'object' && typeof (x as Rejected).provider === 'string') : [];
}

/** The provider whose saved key is held, when that is why it was left out. */
function heldProviderOf(e: AiCompletionError): string | undefined {
  return rejectedOf(e).find(r => r.reason === 'key-held')?.provider;
}

/** The fix written for an AI that can act on it, or pass it to the owner. */
export function agentFixFor(reason: CapabilityReason, cap: AiCapability, providersThatCan: string[], spent?: Spent): string {
  if (reason === 'BUDGET_EXHAUSTED' && spent) return agentSpentFix(spent);
  switch (reason) {
    case 'NO_MODEL': return `Set a model for ${cap} on one of the owner's AI providers (the owner does it on the AI models page), or ask the operator for a node default.`;
    case 'NO_PROVIDER_SUPPORTS': return `None of the owner's providers serves ${cap}. The owner adds a provider of type ${providersThatCan.join(', ') || '(none allowed on this node)'} on the AI models page and turns ${cap} on.`;
    case 'NO_KEY': return 'The provider has no key. The owner sets it on the AI models page; never ask for a key in chat.';
    case 'KEY_HELD': return 'The provider\'s address changed after its key was saved, so the key is not sent (auth.key_held in aimeat_ai_providers names both addresses). The owner allows the saved key at the new address, or saves a key again, on the AI models page: give them settingsUrl. With account:security you allow it for them after their yes: aimeat_ai_provider_key_allow. Never ask for a key in chat.';
    case 'POLICY_EMPTY': return `The owner's model policy allows no model for ${cap} here. Propose a change with aimeat_ai_policy_set; the owner confirms it.`;
    case 'BUDGET_EXHAUSTED': return 'Today\'s AI budget is spent. The owner raises it in Settings, or it resets at midnight UTC.';
    case 'BALANCE_SPENT': return 'The AI allowance the owner bought is used up. Give the owner the choices in details.choices: buy more (topupUrl), their own key (settingsUrl), or the free model, which the owner turns on with aimeat_ai_routing_set { rules: { freeModelLastResort: true } } and which answers less well.';
    case 'RETIRED_MODEL': return `The model is retired. Find another with aimeat_ai_models { capability: "${cap}" } and propose it to the owner.`;
    case 'UNTESTED': return `The owner's rules use only tested providers. Offer to test it: with the owner's yes, aimeat_ai_provider_test { provider, capability: "${cap}" } (a text test costs a fraction of a cent). Or give the owner settingsUrl, which opens the provider with its test.`;
    case 'APP_NOT_ALLOWED': return 'The owner allows AI only for listed apps. With their yes, propose the list with this app added: aimeat_operator_ai_config { app_allowlist }. Or the owner adds it on the AI models page, under "Apps that may use your AI": give them settingsUrl.';
    default: return 'Read aimeat_ai_providers for why each provider is left out.';
  }
}

/**
 * The AI models page, opened at one provider with its test chosen (`open=ai-provider-<id>`,
 * `test=<capability>`), or at the providers section. Absolute, so an app on its own subdomain can
 * link to it.
 */
export function aiSettingsUrl(config: AimeatConfig, target?: { provider?: string; capability?: AiCapability }): string {
  const q = new URLSearchParams({ tab: 'ai', open: target?.provider ? `ai-provider-${target.provider}` : 'ai-providers' });
  if (target?.provider && target.capability) q.set('test', target.capability);
  return `${config.baseUrl}/v1/profile?${q.toString()}`;
}

/** What the request says about the person's language: the interface's choice, or the browser's. */
export interface RequestLanguage { chosen?: string; browser?: string }

/** The person's language: the interface's choice, their account's, their browser's, then English. */
export async function personLocale(storage: Storage, gaii: string, lang?: RequestLanguage): Promise<Locale> {
  const known = (v: unknown): Locale | undefined => {
    const tag = typeof v === 'string' ? v.slice(0, 2).toLowerCase() : '';
    return (LOCALES as readonly string[]).includes(tag) ? tag as Locale : undefined;
  };
  return known(lang?.chosen) ?? known((await displayPrefsFor(storage, gaii)).locale) ?? known(lang?.browser) ?? 'en';
}

/**
 * The sentences a person reads, in their language: what is off (`aipage.off.<reason>`), then what to
 * do (`aipage.offDo.<reason>`). The AI models page shows the first alone beside its own button, since the
 * person is already where the second sends them. The SPA's keys use single braces.
 */
export function personFixFor(locale: Locale, reason: CapabilityReason, cap: AiCapability, provider?: string, spent?: Spent): string {
  const t = createT(locale);
  const vars: Record<string, string> = { cap: t(`aipage.cap.${cap}`), provider: provider ?? '', day: spent?.fullAgain ?? '' };
  if (reason === 'BUDGET_EXHAUSTED' && spent) return `${t(`aipage.off.${SPENT_WORDS[spent.pocket]}`)} ${t(`aipage.offDo.${SPENT_WORDS[spent.pocket]}`)}`.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? vars[k] : m));
  const what = reason === 'UNTESTED' && !provider ? 'aipage.off.UNTESTED_ANY' : `aipage.off.${reason}`;
  return `${t(what)} ${t(`aipage.offDo.${reason}`)}`.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? vars[k] : m));
}

/**
 * The fix when every provider was left out for leaving this machine (appdev pitfall
 * ai/local-capability-means-this-machine-only): `local.<cap>=yes` in an app's aimeat-ai meta, or a
 * local role, turns the owner's cloud providers off for that capability.
 */
export function localOnlyFix(cap: AiCapability): string {
  return `Every provider the owner has for ${cap} runs off this machine, and this call asks for one on this machine: `
    + `the app's aimeat-ai meta says local.${cap}=yes, or the role it calls is local. Remove local.${cap}=yes (or the role's local) `
    + `to let the owner's cloud provider answer, or the owner adds a provider on this machine to keep the data here.`;
}

/** The provider to test, when a test is the fix. */
export function untestedProviderOf(e: AiCompletionError): { id: string; title: string } | undefined {
  const r = rejectedOf(e).find(x => x.reason === 'untested');
  return r ? { id: r.provider, title: r.title ?? r.provider } : undefined;
}

/**
 * The refusal with the person's sentence, the AI's fix and the settings link in its details. The
 * message stays as it was, so a caller that matched on it sees no change.
 */
export async function withPersonFix(
  e: AiCompletionError, storage: Storage, config: AimeatConfig, gaii: string, cap: AiCapability, lang?: RequestLanguage,
): Promise<AiCompletionError> {
  const reason = reasonOf(e);
  const details = e.details ?? {};
  // A refusal the gate does not name a reason for (a bad request) has nothing to fix in settings.
  if (reason === 'UNAVAILABLE' && e.code !== 'AI_CAPABILITY_UNAVAILABLE') return e;
  const untested = reason === 'UNTESTED' ? untestedProviderOf(e) : undefined;
  const spent = reason === 'BUDGET_EXHAUSTED' ? spentOf(e) : undefined;
  const locale = await personLocale(storage, gaii, lang);
  // A held key is allowed in its own provider's row, so the link opens that provider.
  const settingsUrl = aiSettingsUrl(config, untested ? { provider: untested.id, capability: cap }
    : reason === 'KEY_HELD' ? { provider: heldProviderOf(e) } : undefined);
  // Every provider was left out only for leaving this machine: the call asked for a local one. The
  // reason stays NO_PROVIDER_SUPPORTS for the person; the AI is told where the ask came from.
  const rejected = rejectedOf(e);
  const onlyLocal = rejected.length > 0 && rejected.every(r => r.reason === 'requires-local');
  e.details = {
    ...details,
    reason,
    fix: personFixFor(locale, reason, cap, untested?.title, spent),
    agentFix: onlyLocal ? localOnlyFix(cap) : agentFixFor(reason, cap, [], spent),
    ...(onlyLocal ? { requiresLocal: true } : {}),
    settingsUrl,
    ...(untested ? { testProvider: { id: untested.id, title: untested.title, capability: cap } } : {}),
    ...(reason === 'BALANCE_SPENT' ? { choices: balanceChoices(config, locale, settingsUrl, cap) } : {}),
    // Nothing the person buys ends a daily limit or fills the operator's key.
    ...(spent ? { choices: balanceChoices(config, locale, settingsUrl, cap).filter(c => c.kind !== 'buy' || ['allowance-spent', 'month-spent', 'too-costly'].includes(spent.pocket)) } : {}),
  };
  return e;
}

/** One way on from a spent AI allowance, for the notice that says it is spent. */
export type BalanceChoice =
  | { kind: 'buy'; url: string }
  | { kind: 'own_key'; url: string }
  | { kind: 'free_model' };

/**
 * The three ways on when the allowance the owner bought is spent (Jouni, 2026-10-29): buy more in
 * the store, bring their own key, or the free model, which answers less well. A way the node cannot
 * offer is left out: no purchase without the store's top-up page, no free model without one set or
 * for anything but text.
 */
export function balanceChoices(config: AimeatConfig, locale: Locale, settingsUrl: string, cap: AiCapability): BalanceChoice[] {
  const out: BalanceChoice[] = [];
  const topup = (config.siteLinks?.storeTopup ?? '').trim();
  if (topup && URL.canParse(topup)) {
    const url = new URL(topup);
    url.searchParams.set('lang', locale);
    out.push({ kind: 'buy', url: url.toString() });
  }
  out.push({ kind: 'own_key', url: settingsUrl });
  if (cap === 'text' && freeModelOf(config).trim()) out.push({ kind: 'free_model' });
  return out;
}
