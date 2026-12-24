/**
 * @file src/config/ftn-provider-levels.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The setting eudiw.ftn_provider_levels: the level of assurance of a bank identification whose
 *   provider states none, per provider address ("https://broker.example=high", pairs separated by commas).
 *
 *   WHY PER PROVIDER. The Act on Strong Electronic Identification and Electronic Trust Services (617/2009),
 *   section 2 paragraph 1 and section 8, requires at least the level substantial, and Traficom's register
 *   says for each identification service whether it is substantial or high. The register's answer belongs to
 *   one service, so a level set for one address never applies to another address the operator changes to.
 *
 *   A provider with no pair keeps "substantial", the lowest level the act accepts. The level a provider
 *   states in its answer always decides; this setting is read only when it states none.
 * @structure FTN_LEVELS · parseFtnProviderLevels · ftnProviderLevelsAllowed · ftnProviderLevel
 * @usage const level = ftnProviderLevel(config.ftnProviderLevels, config.ftnProviderUrl); // or null
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (Jouni, 2026-12-24).
 */

export const FTN_LEVELS = ['low', 'substantial', 'high'] as const;
export type FtnLevel = typeof FTN_LEVELS[number];

/** The address two spellings of one provider share: no end slash, scheme and host in lower case. Null: no web address. */
function addressOf(text: string): string | null {
  if (!URL.canParse(text)) return null;
  const url = new URL(text);
  return url.protocol === 'https:' || url.protocol === 'http:' ? url.href.replace(/\/+$/, '') : null;
}

/** The pairs of the setting, or null when one of them is no pair or an address has two. */
export function parseFtnProviderLevels(value: unknown): Map<string, FtnLevel> | null {
  if (typeof value !== 'string') return null;
  const levels = new Map<string, FtnLevel>();
  if (value.trim() === '') return levels;
  for (const pair of value.split(',')) {
    // The last "=" separates: an address may hold one in its query.
    const at = pair.lastIndexOf('=');
    const address = at > 0 ? addressOf(pair.slice(0, at).trim()) : null;
    const level = FTN_LEVELS.find(l => l === pair.slice(at + 1).trim().toLowerCase());
    if (!address || !level || levels.has(address)) return null;
    levels.set(address, level);
  }
  return levels;
}

/** The check of the setting's row (services/config/schema.ts). */
export const ftnProviderLevelsAllowed = (value: unknown): boolean => parseFtnProviderLevels(value) !== null;

/** The level the operator set for one provider, or null when they set none. */
export function ftnProviderLevel(setting: unknown, providerUrl: string): FtnLevel | null {
  const address = addressOf(providerUrl);
  return (address && parseFtnProviderLevels(setting)?.get(address)) || null;
}
