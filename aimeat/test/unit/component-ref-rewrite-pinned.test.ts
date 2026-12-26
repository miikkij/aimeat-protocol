/**
 * @file test/unit/component-ref-rewrite-pinned.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A package install rewrites an app's cortex and extension addresses to the names this
 *   node registered them under (services/component/internal/ref-rewrite.ts). A pinned address
 *   (`/v1/cortex/<name>@1.2.3/libs/x.js`, also with an owner part) is rewritten too, keeping its
 *   version, so the installed app loads this node's copy at the version it was built against.
 * @version-history
 *   2026-12-20 — Initial: the pinned form was left with the author's name (plan of 2026-12-04, item 1).
 */
import { describe, it, expect } from 'vitest';
import { rewriteComponentRefs } from '../../src/services/component/internal/ref-rewrite.js';

const cortex = new Map([['grid-cortex', 'grid-cortex-alice-1a2b']]);
const ext = new Map([['price-data', 'price-data-alice-3c4d']]);

describe('rewriteComponentRefs: pinned addresses', () => {
  it('rewrites a pinned cortex lib address and keeps the version', () => {
    const html = '<script src="/v1/cortex/grid-cortex@1.2.3/libs/grid.js"></script>';
    expect(rewriteComponentRefs(html, cortex, undefined))
      .toBe('<script src="/v1/cortex/grid-cortex-alice-1a2b@1.2.3/libs/grid.js"></script>');
  });

  it('rewrites a pinned cortex address that carries the author as owner part', () => {
    const html = `<script src="/v1/cortex/bob/grid-cortex@2.0.0/libs/grid.js"></script>
<script src="/v1/cortex/bob%2Fgrid-cortex@2.0.0/libs/grid.js"></script>`;
    expect(rewriteComponentRefs(html, cortex, undefined)).toBe(
      `<script src="/v1/cortex/grid-cortex-alice-1a2b@2.0.0/libs/grid.js"></script>
<script src="/v1/cortex/grid-cortex-alice-1a2b@2.0.0/libs/grid.js"></script>`);
  });

  it('rewrites an encoded @ (%40) in a pinned address', () => {
    expect(rewriteComponentRefs("load('/v1/cortex/grid-cortex%401.2.3/libs/grid.js')", cortex, undefined))
      .toBe("load('/v1/cortex/grid-cortex-alice-1a2b%401.2.3/libs/grid.js')");
  });

  it('rewrites a pinned extension call and keeps the version', () => {
    expect(rewriteComponentRefs("fetch('/v1/ext/price-data@1.0.0/latest')", undefined, ext))
      .toBe("fetch('/v1/ext/price-data-alice-3c4d@1.0.0/latest')");
  });

  it('still rewrites the bare address and leaves a longer name that only starts with the short name', () => {
    const html = '"/v1/cortex/grid-cortex/libs/a.js" "/v1/cortex/grid-cortex-pro@1.0.0/libs/a.js"';
    expect(rewriteComponentRefs(html, cortex, undefined))
      .toBe('"/v1/cortex/grid-cortex-alice-1a2b/libs/a.js" "/v1/cortex/grid-cortex-pro@1.0.0/libs/a.js"');
  });
});
