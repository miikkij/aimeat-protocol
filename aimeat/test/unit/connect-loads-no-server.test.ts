/**
 * @file test/unit/connect-loads-no-server.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description `aimeat connect serve` runs on a person's computer for as long as it is on, so it must
 *   not load the server. The program's entry file (src/index.ts) once imported the server at the top,
 *   and every connector then held the whole server in memory: 390 MB in place of 144 MB. This test
 *   follows the static imports, the ones Node loads before the first line runs, from the entry file and
 *   from the module `connect serve` runs, and refuses one that ends in the server.
 * @structure loadedFrom(entry) · the two entries
 * @usage cd aimeat && pnpm exec vitest run --project unit test/unit/connect-loads-no-server.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { importsOf } from '../../scripts/check-import-cycles.js';

const SRC = path.resolve(import.meta.dirname, '../../src');

/** Every file of src/ that a static import loads with `entry`, each with the file that imports it; the walk ends at `until`. */
function loadedFrom(entry: string, until?: string): Map<string, string | null> {
  const seen = new Map<string, string | null>([[entry, null]]);
  for (const file of seen.keys()) {
    for (const { spec, kind } of importsOf(file, readFileSync(path.join(SRC, file), 'utf-8'))) {
      if (kind !== 'static' || !spec.startsWith('.')) continue;
      const to = path.posix.join(path.posix.dirname(file), spec).replace(/\.js$/, '.ts');
      if (!seen.has(to) && existsSync(path.join(SRC, to))) seen.set(to, file);
      if (to === until) return seen;
    }
  }
  return seen;
}

/** The chain of imports from the entry to `file`, for the failure's text. */
function chainTo(file: string, loaded: Map<string, string | null>): string {
  const chain = [file];
  for (let from = loaded.get(file); from; from = loaded.get(from)) chain.unshift(from);
  return chain.join(' -> ');
}

describe('the connector does not load the server', () => {
  it.each(['index.ts', 'cli/connect/mcp/server.ts'])('nothing %s imports ends in the server', (entry) => {
    const loaded = loadedFrom(entry);
    expect(loaded.size).toBeGreaterThan(5);
    const server = ['server.ts', 'index-start.ts', 'server-bootstrap/routes-loader.ts'].filter(f => loaded.has(f));
    expect(server.map(f => chainTo(f, loaded))).toEqual([]);
  });

  it('the server is still found when a file does import it', () => {
    expect(chainTo('server.ts', loadedFrom('index-start.ts', 'server.ts'))).toBe('index-start.ts -> server.ts');
  });
});
