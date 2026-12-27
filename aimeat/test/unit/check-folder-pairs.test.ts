/**
 * @file test/unit/check-folder-pairs.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description scripts/check-folder-pairs.ts refuses two folders of one layer that import each other,
 *   whatever the form of the import, and reads a browser module by its served address.
 * @version-history
 *   v2.0.0 — 2026-12-27 — No pair is allowed any more, and public/views/ is a layer too.
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { describe, expect, it } from 'vitest';
import { importsBetween, judge, LAYERS, viewFolder } from '../../scripts/check-folder-pairs.js';

const services = (files: Record<string, string>) => judge('src/services', importsBetween(new Map(Object.entries(files))));
const views = (files: Record<string, string>) => judge('public/views', importsBetween(new Map(Object.entries(files)), viewFolder));

/** The specifiers stand in constants: check:imports-tracked reads a quoted one as an import of this file. */
const STOCK_B = '../stock/b.js';
const SHOP_A = '../shop/a.js';

/** shop imports stock once; stock imports shop twice. */
const BOTH_WAYS = {
  'shop/a.ts': `import { b } from '${STOCK_B}';`,
  'stock/b.ts': `import { a } from '${SHOP_A}';`,
  'stock/c.ts': `import { a } from '${SHOP_A}';`,
};

describe('check:folder-pairs', () => {
  it('reads the four layers', () => {
    expect(LAYERS.map(l => l.name)).toEqual(['src/services', 'src/routes', 'src/mcp', 'public/views']);
  });

  it('two folders that import each other are refused, and the direction with fewer imports is named', () => {
    const v = services(BOTH_WAYS);
    expect(v.ok).toBe(false);
    expect(v.lines[0]).toContain('src/services: shop and stock import each other');
    expect(v.lines[0]).toContain('shop > stock');
    expect(v.lines[1]).toContain('shop/a.ts -> stock/b.ts');
  });

  it('an import one way is no pair', () => {
    expect(services({ ...BOTH_WAYS, 'shop/a.ts': '' }).ok).toBe(true);
  });

  it.each([
    ['import type', `import type { B } from '${STOCK_B}';`],
    ['a re-export', `export { b } from '${STOCK_B}';`],
    ['a dynamic import', `export const f = () => import('${STOCK_B}');`],
    ['a file in a subfolder', "import { d } from '../stock/internal/d.js';"],
    ['an index file', "import { e } from '../stock/deep/index.js';"],
  ])('%s counts as an import', (_name, text) => {
    expect(services({ ...BOTH_WAYS, 'stock/internal/d.ts': '', 'stock/deep/index.ts': '', 'shop/a.ts': text }).ok).toBe(false);
  });

  it('an import written in a comment does not count', () => {
    expect(services({ ...BOTH_WAYS, 'shop/a.ts': `// import { b } from '${STOCK_B}';` }).ok).toBe(true);
  });

  it('a file directly in the layer and a package are not a folder of a pair', () => {
    expect([...importsBetween(new Map(Object.entries({
      'shop/a.ts': "import x from '../loose.js'; import y from 'stock/b.js';", 'loose.ts': `import { a } from './shop/a.js';`, 'stock/b.ts': '',
    }))).keys()]).toEqual([]);
  });

  describe('public/views', () => {
    const HOME = 'views/home/a.js', WALL = 'views/wall/b.js';

    it('two view folders that import each other are refused, by a served address or a relative path', () => {
      expect(views({ [HOME]: `import { b } from '/${WALL}';`, [WALL]: "import { a } from '../home/a.js';" }).ok).toBe(false);
      expect(views({ [HOME]: `import { b } from '/${WALL}';`, [WALL]: '' }).ok).toBe(true);
    });

    it('the shared browser code imports no view folder', () => {
      const v = views({ 'js/x.js': `import { a } from '/${HOME}';`, 'components/Y.js': '', [HOME]: "import { Y } from '/components/Y.js';" });
      expect(v.ok).toBe(false);
      expect(v.lines[0]).toContain('js and components');
    });

    it('js/ and components/ are one, and a page directly in views/ is in no folder', () => {
      expect(views({ 'js/x.js': "import { Y } from '/components/Y.js';", 'components/Y.js': "import { x } from '/js/x.js';" }).ok).toBe(true);
      expect(views({ 'views/home.js': `import { a } from '/${HOME}';`, [HOME]: "import { h } from '/views/home.js';" }).ok).toBe(true);
    });
  });
});
