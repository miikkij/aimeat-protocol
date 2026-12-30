/**
 * @file src/services/component/internal/declared-parts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A package's CSM and MSM part as the registrar stores it: the definition, and the fields the
 *   record keeps beside it for the lists (the service type; the category, the auth type and the number of
 *   actions). And what a cortex part's manifest says of itself, and an app part's tags, as texts.
 *
 *   A part is wider than what POST /v1/csm and /v1/msm register: a definition with no service block, and
 *   text that does not parse, are stored too, and packages use both. So a part is not refused here. A
 *   field of another type gives the default, and content that is no object is kept as `{ raw: <text> }`.
 * @structure csmPartOf(content) · msmPartOf(content) · cortexPartOf(meta) · cortexComponentOf(c) · appPartTags(own, ofPackage)
 * @usage const { definition, serviceType } = csmPartOf(content);
 * @version-history
 *   v1.0.0 — 2026-12-30 — Moved from registrar.ts, with the types checked (security review portion 98, V4-11).
 */
import { INPUT_LIMITS } from '../../../models/input-limits.js';
import { readYaml } from '../../../utils/read-yaml.js';
import { objectValue, textValue } from '../../../utils/stored-value.js';
import { logger } from '../../../utils/logger.js';

function definitionOf(content: string): Record<string, unknown> {
  let parsed: unknown;
  try { parsed = readYaml(content); }
  catch (err) {
    logger.warn('component-registrar: suppressed failure, continuing', { error: String(err) });
    // Content might be JSON
    try { parsed = JSON.parse(content); }
    // eslint-disable-next-line aimeat/no-silent-catch -- the exception IS the answer here: the input is not of that shape
    catch { parsed = undefined; }
  }
  return objectValue(parsed) ?? { raw: content };
}

export function csmPartOf(content: string): { definition: Record<string, unknown>; serviceType: string } {
  const definition = definitionOf(content);
  return { definition, serviceType: textValue(objectValue(definition.service)?.type, INPUT_LIMITS.name) ?? 'other' };
}

/** A text as written, or the text of a number (`version: 1.0` is a number to YAML); anything else is not given. */
const wordOf = (raw: unknown): string | undefined =>
  typeof raw === 'string' ? raw : typeof raw === 'number' ? String(raw) : undefined;

/** The texts of a list, numbers as text; undefined when it is no list. */
const wordsOf = (raw: unknown): string[] | undefined =>
  Array.isArray(raw) ? raw.map(wordOf).filter((w): w is string => w !== undefined) : undefined;

/** What a cortex part's manifest says of itself, under `metadata` or at the top level (the flat form bundled packages use). */
export function cortexPartOf(meta: Record<string, unknown>): {
  name?: string; apiVersion?: string; version?: string; description?: string; author?: string; tags?: string[];
} {
  const own = objectValue(meta.metadata) ?? meta;
  return {
    name: wordOf(own.name), apiVersion: wordOf(own.api_version), version: wordOf(own.version),
    description: wordOf(own.description), author: wordOf(own.author), tags: wordsOf(own.tags),
  };
}

/** A component of a cortex part: its type and name are texts, and its content the text it is stored as. */
export function cortexComponentOf(c: Record<string, unknown>): Record<string, unknown> & { type: string; name: string; content: string } {
  return {
    ...c,
    type: wordOf(c.type) ?? 'lib',
    name: wordOf(c.name) ?? '',
    content: typeof c.content === 'string' ? c.content : JSON.stringify(c.content ?? ''),
  };
}

/** The tags of an app part: its own, else the package's. */
export const appPartTags = (own: unknown, ofPackage: unknown): string[] => wordsOf(own) ?? wordsOf(ofPackage) ?? [];

export function msmPartOf(content: string): { definition: Record<string, unknown>; category: string; authType: string; actionsCount: number } {
  const definition = definitionOf(content);
  return {
    definition,
    category: textValue(definition.category, INPUT_LIMITS.name) ?? 'utility',
    authType: textValue(objectValue(definition.auth)?.type, INPUT_LIMITS.name) ?? 'none',
    actionsCount: Array.isArray(definition.actions) ? definition.actions.length : 0,
  };
}
