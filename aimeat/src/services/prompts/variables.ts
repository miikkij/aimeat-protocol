/**
 * @file src/services/prompts/variables.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Helpers for managed system prompts — substitute {{variable}} placeholders and
 *   resolve locale-specific prompt content from an Accept-Language header.
 *
 * @structure
 *   - substituteVariables: replaces {{name}} tokens, leaving unknown ones intact
 *   - resolvePromptContent: picks a locale override (exact tag, then language prefix) or the default
 *
 * @version-history
 *   v1.0.1 — 2026-12-22 — Only own properties are read for a language tag and a variable name (security
 *     review portion 37).
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import type { SystemPromptRecord } from '../../storage/interface.js';

/**
 * Replace {{variable_name}} placeholders in prompt content with actual values.
 * Unknown variables are left as-is (not stripped).
 */
export function substituteVariables(
  content: string,
  vars: Record<string, string | number | undefined>,
): string {
  return content.replace(/\{\{(\w+)\}\}/g, (_match, key: string) => {
    const val = Object.hasOwn(vars, key) ? vars[key] : undefined;
    return val !== undefined ? String(val) : `{{${key}}}`;
  });
}

/**
 * Resolve prompt content based on Accept-Language header.
 * 1. Exact match: "fi" → locales.fi
 * 2. Language prefix: "fi-FI" → locales.fi
 * 3. Fallback: content (English default)
 * Empty locale override ("") is treated as absent.
 */
export function resolvePromptContent(
  record: SystemPromptRecord,
  acceptLanguage?: string,
): string {
  if (!acceptLanguage || !record.locales) return record.content;
  // Parse first language tag (e.g., "fi-FI,fi;q=0.9,en;q=0.8" → "fi-FI")
  const tag = acceptLanguage.split(',')[0].trim().split(';')[0].trim().toLowerCase();
  if (!tag) return record.content;
  // The tag is the caller's text, so only the record's own languages are read: a header that names a
  // property every object has ("constructor") got a function in place of the text.
  const locales = record.locales;
  const own = (key: string): string | undefined => (Object.hasOwn(locales, key) ? locales[key] : undefined);
  // Exact match, then the language prefix (e.g., "fi-fi" → "fi"); an empty override counts as absent.
  return own(tag) || own(tag.split('-')[0]) || record.content;
}
