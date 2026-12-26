/**
 * @file src/utils/env-config/shared.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Shared ConfigEntry/ConfigSection types + secret-masking helpers for the `aimeat config` display. Extracted from src/utils/env-config.ts to satisfy max-file-lines.
 * @version-history
 *   v1.2.0 — 2026-12-26 — A value under ten characters shows nothing; maskUrl is replaced by
 *     utils/db-url-mask.ts, which the start log uses too (security review portion 77, F-71bbe41e9b).
 *   v1.1.0 — 2026-12-23 — An entry no longer says it is a secret: the setting's own row does. `masked`
 *     holds the partial form some secrets are shown in (security review portion 50, C7).
 *   v1.0.0 — 2026-07-13 — Extracted from env-config.ts (max-file-lines)
 */

export interface ConfigEntry {
  envVar: string;
  description: string;
  value: string;
  defaultVal: string;
  /** Set by formatConfig from the setting's row in services/config/schema.ts, never by a section. */
  secret?: boolean;
  /** What is printed for a secret that is set. Without this field it prints as ****. */
  masked?: string;
}

export interface ConfigSection {
  title: string;
  entries: ConfigEntry[];
}

/**
 * The first and last two characters of a long random key, so an operator recognises which one is set.
 * A short value shows nothing, and a password a person chose is never passed here: four of its
 * characters and its length are a large part of it.
 */
export function mask(val: string): string {
  if (val.length < 10) return '****';
  return val.slice(0, 2) + '*'.repeat(val.length - 4) + val.slice(-2);
}
