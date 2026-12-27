/**
 * @file src/services/usage-watch/internal/act-shape.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An act of the usage watch without the names in it, for the model's second view
 *   (model-assist.ts). A refused request's act is its method and the path as it was sent, and a path
 *   names people and agents (`/v1/owners/<name>/...`) or holds whatever text the caller chose. The model
 *   reads the route pattern of the contract instead (`/v1/owners/:name/...`); a path no route matches
 *   gives only its first segment. A coordinate of the usage stream that names an owner, an app or
 *   another node (`apptool:<owner>/<app>/<tool>`) gives only its kind. The finding on the node keeps the
 *   act as it was.
 * @structure actShape(act) · isRouteWord(path, index, method) · isPrefixWord · codeShape(code)
 * @usage lines.push(actShape(e.act));
 * @version-history
 *   v1.1.0 — 2026-12-23 — isRouteWord, for the erasure of a name (change-prover, security review portion 49).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 49, F-b14fb0a40f).
 */
import { openApiDocument } from '../../node-docs/openapi-file.js';
import { logger } from '../../../utils/logger.js';

interface Pattern { segments: string[]; literals: number; text: string; methods: Set<string> }

// process-local: the contract's path patterns by their number of segments; every process reads the same file.
let patterns: Map<number, Pattern[]> | null = null;

const segmentsOf = (path: string): string[] => path.split('/').filter(Boolean);

function loaded(): Map<number, Pattern[]> {
  if (patterns) return patterns;
  patterns = new Map();
  try {
    const doc = openApiDocument<{ paths?: Record<string, unknown> }>();
    for (const [template, item] of Object.entries(doc?.paths ?? {})) {
      const segments = segmentsOf(template);
      const p: Pattern = { segments: segments.map(s => s.toLowerCase()), literals: segments.filter(s => !s.includes('{')).length, text: template.replace(/\{([^{}/]*)\}/g, ':$1'), methods: new Set(Object.keys(item ?? {}).map(m => m.toUpperCase())) };
      patterns.set(segments.length, [...(patterns.get(segments.length) ?? []), p]);
    }
    // The pattern with the most fixed words first, as the router prefers `/v1/apps/validate` to `/v1/apps/:id`.
    for (const list of patterns.values()) list.sort((a, b) => b.literals - a.literals);
  } catch (err) {
    // Without the contract every path gives its first segment only, which names nobody.
    logger.warn('usage-watch: the contract could not be read; the model gets the first segment of each path', { error: String(err) });
  }
  return patterns;
}

const splitPath = (path: string): string[] => segmentsOf(path.toLowerCase().replace(/[?#].*$/s, ''));
/** Whether a pattern starts with these segments; a parameter takes any. */
const startsAs = (p: Pattern, segments: string[]): boolean => segments.every((s, i) => p.segments[i] === s || !!p.segments[i]?.includes('{'));
const declares = (p: Pattern, method: string): boolean => p.methods.has(method === 'HEAD' ? 'GET' : method);

/** The contract's pattern a path matches, for its method first: `login` is a word in POST /v1/ghii/login only. */
function patternOf(path: string, method = ''): Pattern | undefined {
  const segments = splitPath(path);
  const hits = (loaded().get(segments.length) ?? []).filter(p => startsAs(p, segments));
  return hits.find(p => declares(p, method)) ?? hits[0];
}

/**
 * Whether a segment of a path (0 is the first, an empty one is not counted) is the route's own word:
 * `login` in `/v1/ghii/login`, and not the account in `/v1/owners/alice`. False for a path no route of the
 * contract matches.
 */
export function isRouteWord(path: string, index: number, method?: string): boolean {
  const word = patternOf(path, method)?.segments[index];
  return word !== undefined && !word.includes('{');
}

/**
 * The same for the act of a block, which is the start of a path (`DELETE /v1/memory/files` holds every
 * `DELETE /v1/memory/files/{key}`): a word of any route it can hold stays, so the block holds what it held.
 * The whole start fits such a route, and it can end within its last word, with a slash after it or not, as
 * the block compares it (steps-enforce.ts).
 */
export function isPrefixWord(prefix: string, index: number, method = ''): boolean {
  const segments = splitPath(prefix);
  const last = segments.length - 1;
  const holds = (p: Pattern): boolean => startsAs(p, segments.slice(0, last))
    && (p.segments[last].includes('{') || p.segments[last].startsWith(segments[last]));
  return [...loaded()].some(([length, list]) => length > last
    && list.some(p => !p.segments[index].includes('{') && (!method || declares(p, method)) && holds(p)));
}

/** The route pattern of a path, or its first segment when no route of the contract matches it. */
function routeOf(path: string, method: string): string {
  const hit = patternOf(path, method);
  if (hit) return hit.text;
  const segments = splitPath(path);
  const [first = ''] = segments;
  return `/${/^[a-z0-9._-]{1,40}$/.test(first) ? first : '*'}${segments.length > 1 ? '/*' : ''}`;
}

/** The act with its route pattern in place of a path, and only its kind when it names an owner, an app or a node. */
export function actShape(act: string): string {
  const request = /^([A-Z]{3,10}) (\/.*)$/s.exec(act);
  if (request) return `${request[1]} ${routeOf(request[2], request[1])}`;
  if (!/[/@#\s]/.test(act)) return act;
  return `${/^[a-z_-]{1,30}:/.exec(act)?.[0] ?? ''}*`;
}

/** Codes of the node (`OPERATOR_REQUIRED`), or `-` for anything else: an extension's fetch carries a host there. */
export function codeShape(code: string): string {
  return /^[A-Za-z0-9_,-]{1,200}$/.test(code) ? code : '-';
}
