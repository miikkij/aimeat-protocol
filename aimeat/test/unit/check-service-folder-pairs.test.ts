/**
 * @file test/unit/check-service-folder-pairs.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description scripts/check-service-folder-pairs.ts refuses two folders of src/services/ that import
 *   each other and are not listed, and a listed direction that grew; the direction that stays is free,
 *   a fall passes, and --shrink never raises a number.
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { describe, expect, it } from 'vitest';
import { importsBetween, judge, lowered } from '../../scripts/check-service-folder-pairs.js';

const imports = (files: Record<string, string>) => importsBetween(new Map(Object.entries(files)));

/** The specifiers stand in constants: check:imports-tracked reads a quoted one as an import of this file. */
const STOCK_B = '../stock/b.js';
const SHOP_A = '../shop/a.js';

/** shop imports stock once; stock imports shop twice. */
const BOTH_WAYS = {
  'shop/a.ts': `import { b } from '${STOCK_B}';`,
  'stock/b.ts': `import { a } from '${SHOP_A}';`,
  'stock/c.ts': `import { a } from '${SHOP_A}';`,
};

describe('check:service-folder-pairs', () => {
  it('two folders that import each other are refused when the pair is not listed, and the smaller direction is named', () => {
    const v = judge(imports(BOTH_WAYS), {});
    expect(v.ok).toBe(false);
    expect(v.lines[0]).toContain('services/shop and services/stock import each other');
    expect(v.lines[0]).toContain('shop > stock');
    expect(v.lines[1]).toContain('shop/a.ts -> stock/b.ts');
  });

  it('an import one way is no pair', () => {
    expect(judge(imports({ ...BOTH_WAYS, 'shop/a.ts': '' }), {}).ok).toBe(true);
  });

  it.each([
    ['import type', `import type { B } from '${STOCK_B}';`],
    ['a re-export', `export { b } from '${STOCK_B}';`],
    ['a dynamic import', `export const f = () => import('${STOCK_B}');`],
    ['a file in a subfolder', "import { d } from '../stock/internal/d.js';"],
    ['an index file', "import { e } from '../stock/deep/index.js';"],
  ])('%s counts as an import', (_name, text) => {
    const files = { ...BOTH_WAYS, 'stock/internal/d.ts': '', 'stock/deep/index.ts': '', 'shop/a.ts': text };
    expect(judge(imports(files), {}).ok).toBe(false);
  });

  it('an import written in a comment does not count', () => {
    expect(judge(imports({ ...BOTH_WAYS, 'shop/a.ts': `// import { b } from '${STOCK_B}';` }), {}).ok).toBe(true);
  });

  it('a file directly in src/services/ and a package are not a folder of the pair', () => {
    expect([...imports({ 'shop/a.ts': "import x from '../loose.js'; import y from 'stock/b.js';", 'stock/b.ts': '' }).keys()]).toEqual([]);
  });

  it('a listed pair passes at its number and is refused above it', () => {
    expect(judge(imports(BOTH_WAYS), { 'shop > stock': 1 }).ok).toBe(true);
    const grown = judge(imports({ ...BOTH_WAYS, 'shop/d.ts': `import { b } from '${STOCK_B}';` }), { 'shop > stock': 1 });
    expect(grown.ok).toBe(false);
    expect(grown.lines[0]).toContain('shop > stock has 2 imports, above the 1 listed');
  });

  it('the direction that stays may grow', () => {
    expect(judge(imports({ ...BOTH_WAYS, 'stock/d.ts': `import { a } from '${SHOP_A}';` }), { 'shop > stock': 1 }).ok).toBe(true);
  });

  it('two imports of one file by one file are one import', () => {
    const twice = `import { b } from '${STOCK_B}'; import type { B } from '${STOCK_B}';`;
    expect(judge(imports({ ...BOTH_WAYS, 'shop/a.ts': twice }), { 'shop > stock': 1 }).ok).toBe(true);
  });

  it('a pair that is gone passes and names the command that takes it off the list', () => {
    const v = judge(imports({ ...BOTH_WAYS, 'shop/a.ts': '' }), { 'shop > stock': 1 });
    expect(v.ok).toBe(true);
    expect(v.lines.join('\n')).toContain('--shrink');
  });

  it('--shrink lowers a number and drops a gone pair, and never raises one', () => {
    const now = imports(BOTH_WAYS);
    expect(lowered(now, { 'shop > stock': 5, 'gone > away': 2 })).toEqual({ 'shop > stock': 1 });
    expect(lowered(imports({ ...BOTH_WAYS, 'shop/d.ts': `import { b } from '${STOCK_B}';` }), { 'shop > stock': 1 })).toEqual({ 'shop > stock': 1 });
  });
});
