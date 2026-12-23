/**
 * @file public/views/profile/learned-rules/frame.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the Rules for your AI page's files share: the words (x), the calls to
 *   /v1/learned-rules (the routes the MCP tool aimeat_learned_rule has as its twin), and the helpers
 *   that turn an answer into the reader's words: the rule as one line, who tried it and how it went,
 *   and the two texts a person copies to an AI (all the rules in force, and a request to try one).
 * @structure x · api · said · nameOf · triedWords · allRules · tryPrompt · crumb
 * @usage import { x, api, said } from './frame.js';
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { t } from '/js/i18n.js';
import { apiGet, apiPost } from '/js/api.js';
import { num } from '/js/format.js';

/** One word of this page. */
export const x = (key, vars) => t('learnedRules.' + key, vars);

const path = (id) => `/v1/learned-rules/${encodeURIComponent(id)}`;
const data = (r) => r?.data ?? null;

export const api = {
  list: () => apiGet('/v1/learned-rules?include_declined=true').then(data),
  /** One rule with its cases and its latest checks. */
  read: (id) => apiGet(path(id)).then(data),
  propose: (body) => apiPost('/v1/learned-rules', body).then(data),
  act: (id, action, body = {}) => apiPost(`${path(id)}/act`, { action, ...body }).then(data),
};

/** The rule as one line, the way an AI reads it, with a capital letter at its start. */
export const said = (r) => {
  const line = r.when ? `${r.when}: ${r.text}` : r.text;
  return line.charAt(0).toLocaleUpperCase() + line.slice(1);
};

/** Who did something: the AI's name, or the person. */
export const nameOf = (by) => (by?.ai ? by.name || x('anAi') : x('you'));

/** How each AI did on the rule's cases, as one line; '' when none has tried it. */
export const triedWords = (r) => (r.tried || [])
  .map((k) => x('triedOne', { name: k.name || x('you'), n: num(k.followed), of: num(k.cases) })).join(', ');

/** The rules in force as a text for an AI that is not connected here. */
export const allRules = (rules) => [x('copyHead'), ...rules.map((r) => `- ${said(r)}`)].join('\n');

/** The sentence that asks the person's own AI to try one rule. */
export const tryPrompt = (r) => x('tryPrompt', { rule: said(r), id: r.id });

/** The crumb's steps: Settings / Information / Rules for your AI. */
export const crumb = () => [t('nav.profile'), t('profile.landing.menuInformation'), t('profile.tabs.learnedRules')];
