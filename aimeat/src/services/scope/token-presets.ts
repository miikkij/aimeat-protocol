/**
 * @file src/services/scope/token-presets.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The tasks a person makes an access token for, each with the permissions it ticks and the
 *   lifetime it starts with, and the list of every permission a token may be given on this node. One
 *   list on the server, so the Access page, POST /v1/access/tokens (`preset`) and an AI reading the
 *   Access overview (aimeat_access_list) choose from the same presets
 *   (wish-p-syavain-joka-saa-vain-julkaista-paketit).
 *
 *   THE PRESETS. `publish` is a release key: it publishes the owner's packages and skills and makes
 *   them public, and nothing else. publish:public is in it because on a node whose publish gate asks
 *   the owner first, every package a release makes public would otherwise wait as a request; the key
 *   can make public only what it can write, which is packages and skills. `read-only` and `assistant`
 *   are the Agents page's presets of the same names (SCOPE_TEMPLATES.readonly and .standard in
 *   public/views/profile/agents/scope-model.js); test/unit/token-presets.test.ts holds the two lists
 *   equal. `test-app` is what an agent driving an app it built uses: it reads, and writes in its own
 *   space (an agent's write lands under its own identity, services/record/write-target.ts).
 *
 *   THE LIST. Every word of the scope vocabulary (utils/scope-vocabulary.ts) the node's ceiling for
 *   agents (config.maxAgentScopes) allows, grouped by family in the vocabulary's order. The words of
 *   the operator, compliance and site families grant nothing on an account that is not the operator's
 *   (auth/middleware.ts requireOperatorPrincipal reads the owner's roles), so only an operator is
 *   offered them. A word that no wildcard carries (utils/scope-coverage.ts SCOPES_OUTSIDE_WILDCARD) is
 *   marked, so the page can show that it is given only on its own.
 * @structure TokenPreset · TOKEN_PRESETS · presetById · presetsFor(ceiling) · TokenScopeFamily ·
 *   tokenScopeFamilies(ceiling, isOperator)
 * @usage
 *   const preset = presetById(req.body.preset);   // routes/access-tokens.ts
 *   overview.token_presets = presetsFor(config.maxAgentScopes);
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (wish-p-syavain-joka-saa-vain-julkaista-paketit).
 */
import { SCOPE_VOCABULARY_DOMAINS } from '../../utils/scope-vocabulary.js';
import { exceedsCeiling, isOutsideWildcard } from '../../utils/scope-coverage.js';

const DAY = 86_400;

/** One task a token is made for. `does` is the sentence an API reader and an AI read; the page has its own words per language. */
export interface TokenPreset {
  id: 'publish' | 'test-app' | 'read-only' | 'assistant';
  scopes: readonly string[];
  /** The lifetime the form starts with, in seconds. */
  expires_in: number;
  does: string;
}

export const TOKEN_PRESETS: readonly TokenPreset[] = [
  {
    id: 'publish',
    scopes: ['packages:publish', 'skills:write', 'publish:public'],
    // A release takes minutes, and a leaked release key can put a bad version into a public
    // repository, so a release makes a new key each time.
    expires_in: DAY,
    does: 'Publishes your packages and their new versions, publishes your skills, and makes them public. It installs nothing and cannot read or change your memory, files or messages.',
  },
  {
    id: 'test-app',
    scopes: ['memory:read', 'memory:write', 'storage:read', 'storage:write', 'catalogue:read'],
    expires_in: DAY,
    does: 'Reads your data and files and the public directory, and writes data and files of its own, so an agent can try out an app you built. It changes nothing of yours.',
  },
  {
    id: 'read-only',
    scopes: ['memory:read', 'storage:read', 'catalogue:read', 'social:read'],
    expires_in: 30 * DAY,
    does: 'Reads your data, your files, the public directory and the boards you can read. It changes nothing.',
  },
  {
    id: 'assistant',
    scopes: ['memory:read', 'memory:write', 'storage:read', 'storage:write', 'catalogue:read', 'social:read', 'messages:send', 'work:request', 'work:read', 'organism:read', 'organism:write', 'agent:read'],
    expires_in: 30 * DAY,
    does: 'Works as your assistant: reads and writes data and files of its own, reads and writes in your shared spaces, sends messages, gives work to your agents and sees them. It moves no money.',
  },
];

/** The preset with this id, or null. */
export function presetById(id: unknown): TokenPreset | null {
  return typeof id === 'string' ? TOKEN_PRESETS.find((p) => p.id === id) ?? null : null;
}

/** The presets this node's ceiling allows in full. A preset with a word above the ceiling is not offered. */
export function presetsFor(ceiling: readonly string[]): TokenPreset[] {
  return TOKEN_PRESETS.filter((p) => exceedsCeiling(ceiling, p.scopes).length === 0);
}

/** The families whose words grant something only on the operator's own account. */
const OPERATOR_FAMILIES = new Set(['operator', 'compliance', 'site']);

export interface TokenScopeFamily {
  family: string;
  words: Array<{ word: string; on_its_own: boolean }>;
}

/**
 * Every word a token may be given here, by family. `on_its_own`: no wildcard carries the word, so it
 * is given only when it is chosen by name.
 */
export function tokenScopeFamilies(ceiling: readonly string[], isOperator: boolean): TokenScopeFamily[] {
  const out: TokenScopeFamily[] = [];
  for (const [family, perms] of Object.entries(SCOPE_VOCABULARY_DOMAINS)) {
    if (OPERATOR_FAMILIES.has(family) && !isOperator) continue;
    const words = perms
      .map((p) => `${family}:${p}`)
      .filter((w) => exceedsCeiling(ceiling, [w]).length === 0)
      .map((word) => ({ word, on_its_own: isOutsideWildcard(word) }));
    if (words.length) out.push({ family, words });
  }
  return out;
}
