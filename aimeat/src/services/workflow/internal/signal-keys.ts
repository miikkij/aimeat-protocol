/**
 * @file src/services/workflow/internal/signal-keys.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The key templates a signal tree names, and the variables a list of key templates uses. Moved out of
 *   store.ts unchanged (store.ts re-exports both), so blueprint.ts and the sub-workflow contract (contract.ts) read
 *   them without importing store.ts, which imports the sub-workflow checks (landing L5; an import cycle otherwise).
 * @structure collectSignalKeys · collectVarRefs
 * @usage import { collectSignalKeys } from './signal-keys.js';
 * @version-history
 *   v1.0.0 -- 2026-12-09 -- Moved from store.ts, unchanged.
 */
import type { Signal } from '../../../models/workflow-schemas.js';

/** Collect the raw key / key_glob templates referenced anywhere in a signal tree. */
export function collectSignalKeys(signal: Signal | 'none' | undefined): string[] {
  if (!signal || signal === 'none') return [];
  const out: string[] = [];
  const walk = (s: Signal): void => {
    if ('all' in s) { s.all.forEach(walk); return; }
    if ('any' in s) { s.any.forEach(walk); return; }
    if ('when' in s) { walk(s.when); walk(s.then); return; }
    if ('kind' in s) {
      if (s.key) out.push(s.key);
      if (s.key_glob) out.push(s.key_glob);
    }
  };
  walk(signal);
  return out;
}

/** Extract the {var} names referenced across a list of key templates. */
export function collectVarRefs(keyTemplates: string[]): Set<string> {
  const refs = new Set<string>();
  for (const tmpl of keyTemplates) {
    for (const m of tmpl.matchAll(/\{([a-zA-Z0-9_]+)\}/g)) refs.add(m[1]);
  }
  return refs;
}
