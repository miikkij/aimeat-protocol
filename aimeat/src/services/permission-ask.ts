/**
 * @file src/services/permission-ask.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an agent tells its person when it lacks a permission, and the address where the
 *   person allows it with one press.
 *
 *   WHY. A person's ChatGPT tried to send a message and attach two PDFs for her, and told her only
 *   that sending "did not succeed" and that the upload was blocked "because of a missing
 *   storage:write permission" (2026-10-17). She could do nothing with that: the refusal named a
 *   permission word, no address and no step, and spoke of "the owner" while she was the owner. The
 *   tool for sending was not on the agent's list at all, so it said the node had no such function.
 *   A person without the system's vocabulary can act on an address, not on a permission word.
 *
 *   WHAT IT GIVES. One address per (agent, permissions): /v1/allow?agent=<name>&need=<words>, the
 *   SPA page (views/agent-allow.js) that asks the person one question in their language with Allow
 *   and Don't allow, and never shows a permission word. One sentence for the AI, in English, that
 *   says what it may not do yet in plain words and tells it to hand the person that address in the
 *   person's own words.
 *
 *   WHICH WORDS ONE PRESS MAY GIVE. A word "Full access" carries and the node does not call powerful
 *   (config/posture.ts POWERFUL_AGENT_SCOPES). A word outside every wildcard (utils/scope-coverage.ts)
 *   is a decision the person makes on its own tick on the agent's page, so for those the AI hands the
 *   agent's page instead; the operator's words never reach a person's page at all.
 * @structure OPERATOR_WORDS · isOneClickWord · oneClickWords · allowUrl · agentPageUrl · allowAddressFor ·
 *   allowElicitation · plainPermission · scopesBehindRecord · serviceAsk · permissionAskText ·
 *   RENEW_TOKEN_PATH · heldNotOnToken · renewTokenText
 * @usage
 *   const text = permissionAskText({ baseUrl: config.baseUrl, agentGaii, tool: 'aimeat_dm_send', words: ['messages:send'] });
 * @version-history
 *   2026-12-27 — An address loses its trailing slashes in one pass (CodeQL js/polynomial-redos).
 *   2026-12-27 — OPERATOR_WORDS holds operator:moderate (moderation in an operator's or a moderator's name).
 *   2026-12-14 — When the agent already holds the words and only the request's token lacks them
 *     (heldNotOnToken), permissionAskText and serviceAsk tell it to renew the token at
 *     POST /v1/auth/refresh, and allowAddressFor gives no address: the person has nothing left to allow.
 *   2026-12-13 — serviceAsk: the sentence and the address for a refusal a service writes (a provenance
 *     declaration, a write with owner_scope), so those refusals hand the allow page too
 *     (wish-yhden-painalluksen-lupalinkki-oikeuksille-provenance-write-j).
 *   2026-12-05 — scopesBehindRecord answers nothing for an agent an organisation's identity provider
 *     connected (AgentRecord.managedBy): its token is narrower than the record on purpose.
 *   v1.3.0 — 2026-11-29 — allowElicitation: the address and the person's own line for an MCP URL-mode
 *     elicitation (wish-mcp-elicitation-vahvistus-poistoille-ja-maksuille-lupaosoite).
 *   2026-11-26 — OPERATOR_WORDS holds operator:service-provision (an operator service's credential).
 *   2026-11-04 — scopesBehindRecord reads the agent through the request memo (./request-memo.ts), so
 *     the MCP endpoint's stale-grant check shares the revocation check's read (codebase analysis
 *     2026-11-03, item C2).
 *   v1.2.0 — 2026-11-03 — allowAddressFor: the address for a refusal a service writes (the content
 *     service's permission words).
 *   v1.1.0 — 2026-10-18 — OPERATOR_WORDS, the words the refusal notice for the agent's page leaves out
 *     on an account that does not run the node (services/permission/permission-ask-notice.ts).
 *   v1.0.0 — 2026-10-17 — Initial (wish-puuttuva-lupa-ai-neuvoo-ihmist-yhdell-salli-painikkeella-eik).
 */
import type { Storage } from '../storage/interface.js';
import { heldNotOnTokenFor } from '../utils/request-context.js';
import {
  isOutsideWildcard, scopeIsCovered, uncoveredScopes, OPERATOR_ADMIN_SCOPE, OPERATOR_ORGANISM_REPAIR_SCOPE, COMPLIANCE_READ_SCOPE,
  COMPLIANCE_WRITE_SCOPE, SURFACE_LAYOUT_WRITE_SCOPE, THEME_WRITE_SCOPE, OPERATOR_SERVICE_PROVISION_SCOPE,
  OPERATOR_MODERATE_SCOPE,
} from '../utils/scope-coverage.js';
import { logger } from '../utils/logger.js';
import { POWERFUL_AGENT_SCOPES } from '../config/posture.js';
import { parseGaiiLoose } from '../utils/gaii.js';
import { stripTrailingSlashes } from '../utils/url-validator.js';
import { memoGetAgent } from './request/memo.js';
import { createT, type Locale } from '../i18n.js';
import { fillNotifTemplate, recipientLocale } from './notifications/recipient-words.js';
import { sessionConfig } from '../auth/node-auth.js';

/**
 * The words only an operator's own agent can use: each guards a route behind requireOperatorPrincipal
 * (auth/operator-gate.ts), which asks first whether the ACCOUNT runs the node. On any other account
 * ticking one gives nothing, so a person who does not run the node is never told about one.
 */
export const OPERATOR_WORDS: readonly string[] = [
  OPERATOR_ADMIN_SCOPE, OPERATOR_ORGANISM_REPAIR_SCOPE, COMPLIANCE_READ_SCOPE, COMPLIANCE_WRITE_SCOPE,
  SURFACE_LAYOUT_WRITE_SCOPE, THEME_WRITE_SCOPE, OPERATOR_SERVICE_PROVISION_SCOPE, OPERATOR_MODERATE_SCOPE,
];

/** A permission the person may give with one press on the allow page. */
export function isOneClickWord(word: string): boolean {
  return word.length > 0 && word !== '*' && !word.endsWith(':*')
    && !isOutsideWildcard(word) && !POWERFUL_AGENT_SCOPES.includes(word);
}

/** True when every word in a non-empty list may be given with one press. */
export function oneClickWords(words: readonly string[]): boolean {
  return words.length > 0 && words.every(isOneClickWord);
}


/** The page that asks the person to allow `words` for their agent `agentName`. */
export function allowUrl(baseUrl: string, agentName: string, words: readonly string[]): string {
  const q = new URLSearchParams({ agent: agentName, need: [...new Set(words)].join(',') });
  return `${stripTrailingSlashes(baseUrl)}/v1/allow?${q.toString()}`;
}

/** The agent's own card on the person's Agents page, where every permission has its tick. */
export function agentPageUrl(baseUrl: string, agentName: string): string {
  const q = new URLSearchParams({ tab: 'agents', agent: agentName });
  return `${stripTrailingSlashes(baseUrl)}/v1/profile?${q.toString()}`;
}

/** Where an agent renews its token, sending the token it holds as the bearer (routes/auth.ts). */
export const RENEW_TOKEN_PATH = '/v1/auth/refresh';

/**
 * Whether agent `principal` already holds `words` and only the token of the request being answered
 * does not carry them (auth/effective-scopes.ts notes it): every word, or with `anyOf` one of them.
 * Null when the person still has to allow something, and outside a request.
 *
 * WHY. A token keeps the permissions it was issued with (auth/effective-scopes.ts: the token is the
 * ceiling, a word can only be taken away). An agent whose person pressed Allow and that repeated the
 * call with the same token was refused again with the same allow address, on REST and on MCP, and
 * its person was sent to a page with nothing left to allow (incident ...-mxmcipim, 2026-12-13).
 */
export function heldNotOnToken(principal: string, words: readonly string[], anyOf = false): { renewable: boolean } | null {
  const held = heldNotOnTokenFor(principal);
  if (!held || words.length === 0) return null;
  const covered = (w: string) => scopeIsCovered(held.words, w);
  return (anyOf ? words.some(covered) : words.every(covered)) ? { renewable: held.renewable } : null;
}

/**
 * The sentence an AI reads when its person already allowed the permission and its token predates it.
 * English, because the model reads it. Without `tool` the AI is told to repeat the same call.
 */
export function renewTokenText(opts: { tool?: string; renewable: boolean }): string {
  const again = opts.tool ? `call ${opts.tool} again` : 'repeat the same call';
  if (!opts.renewable) {
    return 'Your person has already allowed this, but the access token you use was made with a fixed set of permissions and does not carry it. '
      + 'Tell your person, in their own language and without naming any permission, that the access token you were given has to be made again to include this. Do not send them to allow it again.';
  }
  return 'Your person has already allowed this. The token you sent was issued before that, and a token keeps the permissions it was issued with. '
    + `Get a new token: POST ${RENEW_TOKEN_PATH} with the token you hold as the bearer. Then ${again} with the new token; `
    + 'a connection that was set up with a fixed token is set up again with the new one. Do not send your person to allow it again.';
}

/**
 * Where an agent's person allows `words`, for a refusal that a service writes rather than a route's
 * requireScope (auth/deny.ts builds the same for that one): the one-press page when every word may be
 * given that way, otherwise the agent's page. Null when the principal is not an agent, and when the
 * agent already holds every word and only its token lacks them (heldNotOnToken): there is nothing
 * left for the person to allow.
 */
export function allowAddressFor(baseUrl: string, principal: string, words: readonly string[]): { allow_url: string; one_press: boolean } | null {
  const agentName = parseGaiiLoose(principal).agent;
  if (!agentName || words.length === 0 || heldNotOnToken(principal, words)) return null;
  const onePress = oneClickWords(words);
  return { allow_url: onePress ? allowUrl(baseUrl, agentName, words) : agentPageUrl(baseUrl, agentName), one_press: onePress };
}

/**
 * The URL-mode elicitation for a refused call (MCP elicitation, mcp/scope-denied-answer.ts): the
 * address where the person adds the permission, and the one line their AI client shows beside it,
 * in the person's own language, from the allow page's own title and the agent editor's sentences.
 * Null when the principal is not an agent, or a word is an operator's, which a person's page never
 * offers: then the refusal stays the text answer.
 */
export async function allowElicitation(
  storage: Storage, baseUrl: string, agentGaii: string, words: readonly string[],
): Promise<{ url: string; message: string } | null> {
  if (words.some((w) => OPERATOR_WORDS.includes(w))) return null;
  const address = allowAddressFor(baseUrl, agentGaii, words);
  const agentName = parseGaiiLoose(agentGaii).agent;
  if (!address || !agentName) return null;
  const locale = await recipientLocale(storage, agentGaii);
  const plain = words.map((w) => plainPermission(w, locale)).filter((s): s is string => !!s);
  // The allow page's own title, written for the browser with single-brace places.
  const title = fillNotifTemplate(createT(locale)('agentAllow.title'), { agent: agentName });
  return { url: address.allow_url, message: plain.length > 0 ? `${title}: ${plain.join('; ')}` : title };
}

/**
 * What a permission lets the agent do, in plain words, from the same sentences the agent editor
 * shows (profile.agents.scopeUi.scopeText.<domain>.<action>). A word without a sentence answers
 * null, and the caller says something general rather than the word.
 */
export function plainPermission(word: string, locale: Locale = 'en'): string | null {
  const [domain, action] = word.split(':');
  if (!domain || !action) return null;
  const key = `profile.agents.scopeUi.scopeText.${domain}.${action}`;
  const text = createT(locale)(key);
  return text === key ? null : text;
}

/**
 * The permissions agent `gaii` holds on its record and `tokenScopes` does not cover: what was allowed
 * after the token was issued. Empty when nothing is, and when the record cannot be read, so a failed
 * read leaves the token working as it did.
 */
export async function scopesBehindRecord(storage: Storage, gaii: string, tokenScopes: readonly string[]): Promise<string[]> {
  const agent = await memoGetAgent(storage, gaii).catch((err: unknown) => {
    logger.warn('permission-ask: the agent record could not be read; the token stays as it is', { gaii, error: String(err) });
    return null;
  });
  // An agent an organisation's identity provider connected: its token holds at most the groups' set
  // and what the assertion asked for, so it is narrower than the record on purpose, and it has no
  // refresh token; its client gets a new token with a new assertion (services/sso/ema/grant.ts).
  if (agent?.managedBy) return [];
  return agent ? uncoveredScopes(tokenScopes, agent.defaultScopes ?? []) : [];
}

/**
 * The ask for a refusal a service writes inside a tool or a route, where the call itself was allowed
 * and one of its parameters needs a permission (a provenance declaration, a write with owner_scope):
 * the sentence the AI reads and the address, for an agent principal; null for anything else (the
 * owner in person, an app, an ecosystem app), whose refusal stays as it was. `baseUrl` falls back to
 * the node the code runs as, for a service that is not handed the config.
 */
export function serviceAsk(principal: string, words: readonly string[], baseUrl?: string): { text: string; allow_url?: string } | null {
  if (principal.startsWith('eco:')) return null;
  // Already allowed, and only the token predates it: the sentence says to renew the token, with no address.
  const held = heldNotOnToken(principal, words);
  if (held) return { text: renewTokenText({ renewable: held.renewable }) };
  const base = baseUrl ?? sessionConfig()?.baseUrl;
  const address = base ? allowAddressFor(base, principal, words) : null;
  if (!base || !address) return null;
  return { text: permissionAskText({ baseUrl: base, agentGaii: principal, words }), allow_url: address.allow_url };
}

/**
 * The sentence an AI reads when a call needs permissions it does not hold. English, because it is
 * read by the model, which then speaks to the person in their own language. Without `tool` (a
 * refusal a service writes) the AI is told to repeat the same call.
 */
export function permissionAskText(opts: {
  baseUrl: string; agentGaii: string; tool?: string; words: readonly string[];
}): string {
  const held = heldNotOnToken(opts.agentGaii, opts.words);
  if (held) return renewTokenText({ tool: opts.tool, renewable: held.renewable });
  const again = opts.tool ? `call ${opts.tool} again` : 'repeat the same call';
  const agentName = parseGaiiLoose(opts.agentGaii).agent;
  const plain = opts.words.map((w) => plainPermission(w)).filter((s): s is string => !!s);
  const what = plain.length > 0
    ? plain.map((s) => s.replace(/\.$/, '')).join('; ')
    : 'this action';
  const head = `You may not do this yet for the person: ${what}. Nothing went wrong; they have not allowed it.`;
  if (!agentName) {
    return `${head} Tell them in their own language that you cannot do this yet, and that they can allow it on their Agents page.`;
  }
  if (oneClickWords(opts.words)) {
    return `${head} They allow it with one press. Tell them, in their own language and without naming any permission or tool, something like: `
      + `"I can't do that for you yet. Allow it here: ${allowUrl(opts.baseUrl, agentName, opts.words)}". `
      + `When they say they have allowed it, ${again} in this same conversation.`;
  }
  return `${head} This one they give on your page under Agents, with its own tick. Tell them, in their own language and without naming any permission or tool, something like: `
    + `"I can't do that for you yet. You can allow it here: ${agentPageUrl(opts.baseUrl, agentName)}". `
    + `When they say they have allowed it, ${again}.`;
}
