/**
 * @file test/unit/atelier-segmented-in-dialog.test.ts
 * @description The segmented control keeps its height in a flex column that shrinks (appdev pitfall
 *   atelier/segmented-flat-in-dialog). A kit dialog's body is such a column (content.css
 *   .ak-dialog__body), and .ak-segmented, with flex-shrink 1 and overflow-x: auto, shrank there to a few
 *   pixels with a scrollbar of its own. Read from the stylesheet the kit serves, because the height is a
 *   browser's to measure; the rule that decides it is asserted here.
 * @usage cd aimeat && pnpm exec vitest run test/unit/atelier-segmented-in-dialog.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (atelier 0.87.0).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../../public/lib/aimeat-atelier/controls.css', import.meta.url), 'utf8');
const content = readFileSync(new URL('../../public/lib/aimeat-atelier/content.css', import.meta.url), 'utf8');

/** The declarations of the first rule whose selector is exactly `selector`. */
function rule(text: string, selector: string): string {
  const at = text.search(new RegExp('(^|\\n)' + selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{'));
  expect(at, selector + ' is in the stylesheet').toBeGreaterThanOrEqual(0);
  const open = text.indexOf('{', at);
  return text.slice(open + 1, text.indexOf('}', open));
}

describe('the segmented control in a dialog body', () => {
  it('the dialog body is a flex column, the case the control has to hold its height in', () => {
    expect(rule(content, '.ak-dialog__body')).toMatch(/display:\s*flex/);
    expect(rule(content, '.ak-dialog__body')).toMatch(/flex-direction:\s*column/);
  });

  it('.ak-segmented does not shrink: flex none', () => {
    expect(rule(css, '.ak-segmented')).toMatch(/(^|[;\s])flex:\s*none\s*;/);
  });

  it('everything else of the row is as it was', () => {
    const r = rule(css, '.ak-segmented');
    for (const d of [/display:\s*inline-flex/, /overflow-x:\s*auto/, /max-width:\s*100%/, /padding:\s*3px/, /gap:\s*2px/]) expect(r).toMatch(d);
  });
});
