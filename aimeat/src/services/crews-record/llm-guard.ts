/**
 * @file src/services/crews-record/llm-guard.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an owner's model choice for an agent's crew may say: which environment variable
 *   the crew may send as its key, and which address it may send it to.
 *
 *   WHY. A `model` choice (`crews.llm.<agent>`, `crews.llm.default`) carries a provider block, and the
 *   crew runtime sends `os.getenv(provider.api_key_env)` as the bearer to `provider.base_url`
 *   (crewaimeat llm.py). A crew run inherits the environment of the machine it runs on. Until
 *   2026-10-02 the node checked neither field, so a saved choice could name AIMEAT_ENCRYPTION_KEY or
 *   DATABASE_URL and an address of the writer's choosing, and the next run sent that secret there.
 *   Found while designing the owner's own key for agents (Development note doc-muqrcqbt1fzx).
 *
 *   AN ALLOW-LIST, NOT A DENY-LIST (Jouni, 2026-10-02). A deny-list of the secrets we know misses the
 *   next one somebody adds to an environment; an allow-list does not. A key variable is a provider
 *   key: a name ending in _API_KEY that does not start with AIMEAT_, or one of the exact names the crew
 *   runtime's own provider map uses (EXACT_KEY_ENV_NAMES).
 *
 *   THE ADDRESS: https only, and no private, loopback or link-local address, decided by the same
 *   check every other outbound call of the node makes (utils/url-validator.ts validateOutboundUrl,
 *   which also resolves the name and refuses when any address it resolves to is private).
 *
 *   The node cannot see the crew's machine, so this decides only what the node stores. The crew
 *   runtime applies the same rules when it reads a choice, which also covers a record saved before
 *   this guard existed.
 *
 *   WHOSE KEY THE VARIABLE HOLDS. The rule decides a variable by the shape of its name, not by whose
 *   key it is, so it holds for a machine whose environment holds one owner's keys: that owner's
 *   choice can only send that owner's own key. A runtime that runs agents of more than one owner in
 *   one environment (a hosted fleet) must not honour a `model` choice that names a variable it did
 *   not receive from that agent's owner, or one owner's choice sends another's key, or the
 *   machine's, to an address the chooser picked. The node cannot see the machine, so that half is
 *   the runtime's (security review portion 71, F-17b46b3a0f).
 *
 *   ONE CHECK FOR EVERY WRITE PATH. A choice is a memory record, so PUT /v1/agents/:name/crew/llm is
 *   one way to write it and the memory writes are the others (POST, PUT, PATCH, the bulk write, the
 *   import, the copy, the restore from the bin, MCP). modelProviderRefusal() decides for all of them;
 *   crewModelWriteRefusal() is its form for a memory key and value.
 * @structure KEY_ENV_RULE · EXACT_KEY_ENV_NAMES · keyEnvProblem() · crewAddressProblem() ·
 *   crewChoiceProblem() · choiceAddresses() · looksLikeASecret() · modelProviderRefusal() ·
 *   crewModelWriteRefusal()
 * @usage const problem = await crewChoiceProblem(choice.provider); if (problem) refuse(problem);
 * @version-history
 *   2026-12-26 — The header says the rule holds for a machine with one owner's keys, and what a
 *     runtime of several owners must do (security review portion 71, F-17b46b3a0f). No behaviour changed.
 *   v1.2.0 — 2026-12-23 — modelProviderRefusal() and crewModelWriteRefusal(): a memory write of a
 *     choice passes the check the crew route applies (security review portion 31, D5). looksLikeASecret
 *     moved here from crews/menu.ts unchanged.
 *   v1.1.0 — 2026-10-25 — choiceAddresses(): the addresses a provider block names, read the way the
 *     check reads them, for the owner's approval of an address an app set (secaudit2026oct22).
 *   v1.0.0 — 2026-10-02 — Initial.
 */
import { isDeepStrictEqual } from 'node:util';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { validateOutboundUrl } from '../../utils/url-validator.js';

/** In words, for every refusal: what a key variable may be. */
export const KEY_ENV_RULE =
  'api_key_env names a provider key variable: a name ending in _API_KEY that does not start with AIMEAT_ (for example OPENROUTER_API_KEY)';

/**
 * Key variable names the crew runtime's provider map uses that do not end in _API_KEY.
 * crewaimeat llm.py reads NVIDIA_KEY for its NVIDIA provider.
 */
export const EXACT_KEY_ENV_NAMES: readonly string[] = ['NVIDIA_KEY'];

const PROVIDER_KEY_ENV = /^[A-Z][A-Z0-9_]*_API_KEY$/;

/** Why `name` may not be sent as a crew's key, or null when it may. */
export function keyEnvProblem(name: unknown): string | null {
  if (typeof name !== 'string' || !name) return `${KEY_ENV_RULE}. Got an empty value.`;
  if (EXACT_KEY_ENV_NAMES.includes(name)) return null;
  if (PROVIDER_KEY_ENV.test(name) && !name.startsWith('AIMEAT_')) return null;
  return `${KEY_ENV_RULE}, or one of ${EXACT_KEY_ENV_NAMES.join(', ')}. "${name}" is not one.`;
}

/** Why a crew may not send its key to `url`, or null when it may. */
export async function crewAddressProblem(url: unknown): Promise<string | null> {
  if (typeof url !== 'string' || !URL.canParse(url)) return 'base_url is not an address.';
  if (new URL(url).protocol !== 'https:') return `base_url must be https: the crew sends its key there. Got ${new URL(url).protocol}`;
  const check = await validateOutboundUrl(url);
  return check.valid ? null : `base_url is refused: ${check.reason}. A crew may send its key only to a public https address.`;
}

/** The fields of a provider block that name an address the crew calls. */
const ADDRESS_FIELD = /^(base_?url|api_?base|endpoint|url)$/i;

/**
 * Why a `model` choice's provider block may not be stored, or null. Walks the whole block, the
 * entries under `models` included, so a field one level down is checked the same way.
 */
export async function crewChoiceProblem(provider: unknown, depth = 0): Promise<string | null> {
  if (depth > 4 || !provider || typeof provider !== 'object') return null;
  for (const [k, v] of Object.entries(provider as Record<string, unknown>)) {
    if (k === 'api_key_env' && v !== undefined && v !== null) {
      const problem = keyEnvProblem(v);
      if (problem) return problem;
    } else if (ADDRESS_FIELD.test(k) && typeof v === 'string' && v.trim()) {
      const problem = await crewAddressProblem(v.trim());
      if (problem) return problem;
    } else if (v && typeof v === 'object') {
      const problem = await crewChoiceProblem(v, depth + 1);
      if (problem) return problem;
    }
  }
  return null;
}

/**
 * Every address a provider block names (base_url, api_base, endpoint, url), at any depth the check
 * walks: where the crew runtime would send its key. Empty when the block names none and the runtime
 * uses its provider's own address.
 */
export function choiceAddresses(provider: unknown, depth = 0): string[] {
  if (depth > 4 || !provider || typeof provider !== 'object') return [];
  const out: string[] = [];
  for (const [k, v] of Object.entries(provider as Record<string, unknown>)) {
    if (ADDRESS_FIELD.test(k) && typeof v === 'string' && v.trim()) out.push(v.trim());
    else if (v && typeof v === 'object') out.push(...choiceAddresses(v, depth + 1));
  }
  return [...new Set(out)];
}

/**
 * A provider block may name the ENVIRONMENT VARIABLE that holds a key and must never carry the key
 * itself. Checked here rather than trusted, because this record is written from a browser and read
 * by a process that will happily use whatever it finds.
 */
export function looksLikeASecret(provider: Record<string, unknown>): string | null {
  for (const [k, v] of Object.entries(provider)) {
    if (k === 'api_key_env') continue;
    if (/(api_?key|secret|token|password)/i.test(k) && typeof v === 'string' && v.trim()) {
      return `${k} looks like a credential. Name the environment variable in api_key_env instead; the key stays on the machine that runs the agent.`;
    }
  }
  return null;
}

/** Why a provider block may not be stored, as every write path answers it. */
export interface ModelProviderRefusal { status: 400; code: 'SECRET_IN_CHOICE' | 'UNSAFE_CHOICE'; message: string }

/** The one check of a `model` choice's provider block: no key in it, a provider key variable, public https addresses. */
export async function modelProviderRefusal(provider: Record<string, unknown>): Promise<ModelProviderRefusal | null> {
  const secret = looksLikeASecret(provider);
  if (secret) return { status: 400, code: 'SECRET_IN_CHOICE', message: secret };
  // Which variable the crew sends as its key, and where.
  const unsafe = await crewChoiceProblem(provider);
  return unsafe ? { status: 400, code: 'UNSAFE_CHOICE', message: unsafe } : null;
}

/** The provider block of a stored choice, a list included, as the crew route reads it; null for a value that names none
 *  (a profile, the node, a catalogue). */
function providerOf(value: unknown): Record<string, unknown> | null {
  let doc = value;
  if (typeof doc === 'string') {
    try { doc = JSON.parse(doc); } catch {
      // Text that is no JSON is no choice, and no reader takes it for one. Its length only: it may hold a key.
      logger.debug('[crews] a crews.llm value is text that is no JSON; no model choice to check', { length: String(value).length });
      return null;
    }
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return null;
  const { kind, provider } = doc as { kind?: unknown; provider?: unknown };
  if (kind === 'profile' || kind === 'node') return null;
  return provider && typeof provider === 'object' ? provider as Record<string, unknown> : null;
}

/**
 * Why a memory write may not store `value` at `key`, or null. Only `crews.llm.*` is looked at, and only
 * a value with a provider block. A block equal to the stored one passes, so a record saved before this
 * check can still have its label or its visibility changed. No approval step: whoever may write the key
 * writes it at once.
 */
export async function crewModelWriteRefusal(
  storage: Pick<Storage, 'getMemory'>, key: string, targetGaii: string, value: unknown,
): Promise<ModelProviderRefusal | null> {
  if (!key.startsWith('crews.llm.')) return null;
  const provider = providerOf(value);
  if (!provider) return null;
  const refusal = await modelProviderRefusal(provider);
  if (!refusal) return null;
  const stored = providerOf((await storage.getMemory(targetGaii, key))?.value);
  // PostgreSQL's JSONB gives keys back in its own order, so the blocks are compared by value.
  return stored && isDeepStrictEqual(stored, provider) ? null : refusal;
}
