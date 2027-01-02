/**
 * @file types.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shared vocabulary of the System 2 AI layer: what a call does (the operation),
 *   what a person asks for (the capability), which kind of provider answers it, and where a call is
 *   sent. A leaf module: every other file under services/ai/ imports from here and it imports nothing
 *   from the node.
 * @structure
 *   - AiOp — what the gateway does for one call
 *   - AiCapability — what a caller asks for (docs/internal/llmproviderintegrations/11, section 3)
 *   - AiAdapterType — which adapter builds the model for a provider
 *   - AiTarget — one resolved destination: adapter type, address and the key that pays
 *   - adapterTypeOf() — the owner's legacy provider setting mapped to an adapter type
 *   - CostSource — where the cost recorded for a call came from
 * @version-history
 *   2027-01-02 — ProviderKey, keyHeadersOf and keyOfTarget: a key may go in the api-key header (AiTarget.keyHeader).
 *   2026-12-23 — CostSource comment: `estimate` is also a paid picture's, recording's or speech's held amount.
 *   2026-10-31 — OPENROUTER_API_HOSTS and isOpenRouterApiUrl: the global and the two in-region hosts.
 *   2026-10-16 — isLoopback reads a literal 127.0.0.0/8 address, not any host text starting with "127." (QA audit S4-01).
 *   v1.2.0 — 2026-09-28 — The `extension` adapter type and ExtensionOpRunner on the target (V6).
 *   v1.1.1 — 2026-09-28 — CostSource comment: `catalog` and `table` are in use (V4).
 *   v1.1.0 — 2026-09-28 — The provider types of V3 (openai, anthropic, mistral, xai), their fixed
 *     addresses, and `allowOrigins` on a target.
 *   v1.0.0 — 2026-09-28 — Initial, with the gateway (V1 of the System 2 plan).
 */

/**
 * What the gateway does for one call. `speak` and `embed` are named now so the vocabulary is
 * whole; the gateway implements `text`, `image` and `transcribe` (voice streams keep their own
 * transport, services/ai/voice.ts, because they emit audio before the provider has finished).
 */
export type AiOp = 'text' | 'image' | 'speak' | 'transcribe' | 'embed';

/** What a caller asks for. A call names at least this; provider and model only narrow it. */
export type AiCapability = 'text' | 'vision' | 'files' | 'image' | 'speech' | 'transcription' | 'embed';

/**
 * Which adapter builds the model for a provider, which is the provider's type. `local` and
 * `openai-compatible` speak the same protocol; they differ in whether data leaves the machine. The
 * five fixed types are reached only at their official address (FIXED_BASE_URLS), which is what makes
 * the type's name true: "anthropic" means Anthropic. `extension` (V6) is an installed extension of the
 * owner's whose `ai.<op>` actions serve the calls; it has no address of its own (baseUrl is
 * `extension://<name>`) and its target carries a runner instead.
 */
export type AiAdapterType = 'openrouter' | 'openai' | 'anthropic' | 'mistral' | 'xai' | 'local' | 'openai-compatible' | 'extension';

/**
 * Runs one operation on an extension provider (services/ai/internal/extension-provider.ts): the extension, its
 * owner and the key are bound in when the target is built, so the gateway, which receives no identity,
 * holds only this function.
 */
export type ExtensionOpRunner = (op: AiOp, input: Record<string, unknown>, signal?: AbortSignal) => Promise<Record<string, unknown>>;

/** The types whose address is fixed, and the address. The values are the provider packages' own defaults. */
export const FIXED_BASE_URLS = {
  openrouter: 'https://openrouter.ai/api/v1',
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  mistral: 'https://api.mistral.ai/v1',
  xai: 'https://api.x.ai/v1',
} as const;
export type FixedProviderType = keyof typeof FIXED_BASE_URLS;
export const FIXED_PROVIDER_TYPES = Object.keys(FIXED_BASE_URLS) as FixedProviderType[];
export const isFixedType = (t: string): t is FixedProviderType => Object.prototype.hasOwnProperty.call(FIXED_BASE_URLS, t);

/** OpenRouter's own API hosts: the global one and the two in-region ones (ai/openrouter-region.ts). */
export const OPENROUTER_API_HOSTS: readonly string[] = ['openrouter.ai', 'eu.openrouter.ai', 'us.openrouter.ai'];

/** Whether an address is one of OpenRouter's own API hosts over https. */
export function isOpenRouterApiUrl(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const u = new URL(url);
  return u.protocol === 'https:' && OPENROUTER_API_HOSTS.includes(u.hostname.toLowerCase());
}

/** The header a key goes in when it is not `Authorization: Bearer`. Azure AI and many API gateways read this one. */
export type ProviderKeyHeader = 'api-key';

/** A key as the transport takes it: alone it goes as `Authorization: Bearer`, with a header it goes in that one. */
export type ProviderKey = string | undefined | { key: string; header: ProviderKeyHeader };

/** The key headers of one request: none without a key. The one place that decides how a key is sent. */
export function keyHeadersOf(key: ProviderKey): Record<string, string> {
  if (!key) return {};
  return typeof key === 'string' ? { Authorization: `Bearer ${key}` } : { [key.header]: key.key };
}

/** A target's key as the transport takes it. */
export function keyOfTarget(t: Pick<AiTarget, 'key' | 'keyHeader'>): ProviderKey {
  return t.key && t.keyHeader ? { key: t.key, header: t.keyHeader } : t.key;
}

/** One resolved destination for a call. Built by prepareAiCall, never from a request body. */
export interface AiTarget {
  type: AiAdapterType;
  /** The provider's API root, e.g. https://openrouter.ai/api/v1. */
  baseUrl: string;
  /** The decrypted key that pays. Undefined only for a provider that needs none. Never logged. */
  key: string | undefined;
  /** The header the key goes in. Absent: `Authorization: Bearer`. Types openai-compatible and local only. */
  keyHeader?: ProviderKeyHeader;
  /**
   * Private origins this call may reach: the operator's own local server at an origin they listed in
   * AIMEAT_AI_PROVIDER_EGRESS. Never set for an owner's provider (services/ai/providers.ts).
   */
  allowOrigins?: readonly string[];
  /** An extension provider only: runs its `ai.<op>` actions, with the key injected outside the sandbox. */
  runExtension?: ExtensionOpRunner;
}

/** True when a URL names this machine, which is what `local` means. */
function isLoopback(baseUrl: string): boolean {
  if (!URL.canParse(baseUrl)) return false;
  const host = new URL(baseUrl).hostname.toLowerCase();
  // A literal 127.0.0.0/8 address, not any name starting with "127.": such a name can resolve
  // anywhere, so it is not this machine (QA audit S4-01).
  return host === 'localhost' || host === '[::1]' || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host);
}

/**
 * The owner's legacy `openrouter.settings.provider` as an adapter type. `lmstudio` is `local` only
 * when its address really is this machine; an LM Studio somewhere else on the network is an
 * OpenAI-compatible provider like any other.
 */
export function adapterTypeOf(provider: string, baseUrl: string): AiAdapterType {
  if (provider === 'openrouter') return 'openrouter';
  if (provider === 'lmstudio' && isLoopback(baseUrl)) return 'local';
  return 'openai-compatible';
}

/**
 * Where a recorded cost came from. `provider`: the provider reported the charge. `estimate`: the
 * node's fallback rate per token, or for a picture, a recording and speech on a paid key the amount
 * the call held (catalog/price.ts settledCost). `none`: nothing was known and zero was recorded,
 * flagged as inexact (a call on a key nobody pays for).
 * `catalog`: the model catalogue's price, cited by its snapshot. `table`: the node's old price table.
 */
export type CostSource = 'provider' | 'catalog' | 'table' | 'estimate' | 'none';
