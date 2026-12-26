/**
 * @file test/unit/handbook-cortex-redeploy.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The appdev handbook and the appdev pitfall `cortex-register-reactivate` say the same
 *   true thing about shipping new cortex code: a redeploy (aimeat_cortex_install update:true, PUT
 *   /v1/cortex/:name) replaces it in place and re-runs its init (services/cortex/upsert.ts);
 *   activating an active cortex is a no-op (services/cortex/lifecycle.ts activateCortex), and
 *   deactivate then activate brings no new code. The handbook offered "Re-activate = deactivate then
 *   activate" and named no way to ship new code.
 * @usage pnpm exec vitest run test/unit/handbook-cortex-redeploy.test.ts
 * @version-history
 *   2026-12-20 — Initial (plan of 2026-12-04, item 4).
 */
import { describe, it, expect } from 'vitest';
import { APPDEV_HANDBOOK } from '../../src/services/handbooks/internal/appdev.js';
import { APPDEV_PITFALLS } from '../../src/data/appdev-pitfalls.js';

/** The handbook's Cortex paragraph, up to the next bold heading. */
const cortexParagraph = (): string => {
  const start = APPDEV_HANDBOOK.indexOf('**Cortex (browser-side IIFE');
  const end = APPDEV_HANDBOOK.indexOf('\n**', start + 2);
  return APPDEV_HANDBOOK.slice(start, end);
};

describe('cortex redeploy: the handbook and the pitfall agree', () => {
  it('the handbook names the redeploy that ships new code and says activate on an active cortex does nothing', () => {
    const p = cortexParagraph();
    expect(p).toContain('update: true');
    expect(p).toContain('PUT /v1/cortex/:name');
    expect(p).toMatch(/no-op/);
    expect(p).not.toContain('Re-activate = deactivate then activate');
  });

  it('the pitfall names the same redeploy on both surfaces', () => {
    const pitfall = APPDEV_PITFALLS.find(p => p.id === 'cortex-register-reactivate');
    expect(pitfall).toBeDefined();
    expect(pitfall!.fix).toContain('PUT /v1/cortex/:name');
    expect(pitfall!.fix).toContain('update: true');
    expect(pitfall!.fix).toMatch(/no-op/);
  });
});
