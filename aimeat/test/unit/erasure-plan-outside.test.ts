/**
 * @file test/unit/erasure-plan-outside.test.ts
 * @description The erasure plan's `outside` (services/app/transfer/erasure-plan.ts outsideOf) reads the
 *   app's data map rows as stored. The map write (data-map-access.ts readMap) stores `held` rows as
 *   sent, so a row whose `what` is an object is stored; outsideOf must not throw on it, because the
 *   account erasure reads the same plan (erasure-apps.ts handAppsOnBeforeErasure) and a throw there
 *   stops the erasure.
 * @usage cd aimeat && pnpm exec vitest run test/unit/erasure-plan-outside.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-16 — The map's `elsewhere` rows: named when they have left, read as text.
 *   v1.0.0 — 2026-12-15 — Initial (change-prover run on wish-msc-n-kyy-aimeatissa-tietokarttarivi-sovellussivun-osio-ja-l).
 */
import { describe, it, expect } from 'vitest';
import { outsideOf } from '../../src/services/app/transfer/erasure-plan.js';
import type { DataMap } from '../../src/services/data-map-record/data-map-types.js';

describe('outsideOf on a stored map row that is not plain text', () => {
  it('names the outside row and does not throw when `what` is an object', () => {
    // The shape PUT /v1/datamap/apps/{owner}/{app} accepted with 200 and stored as it is.
    const map = JSON.parse(JSON.stringify({
      spec: 'aimeat.datamap/2', held: [
        { what: { toString: 'orders' }, holds: 'rows', where: 'external-service', whereExactly: 'https://msc.example.test/s/orders' },
      ],
    })) as DataMap;
    let rows: ReturnType<typeof outsideOf> = [];
    expect(() => { rows = outsideOf(map); }).not.toThrow();
    expect(rows.length).toBe(1);
    expect(rows[0]!.where).toBe('external-service');
    expect(rows[0]!.at).toBe('https://msc.example.test/s/orders');
  });

  it('names an `elsewhere` row that has left, skips one still here, and does not throw on a malformed one', () => {
    const map = JSON.parse(JSON.stringify({
      spec: 'aimeat.datamap/2', held: 'not a list',
      elsewhere: [
        { what: 'files', status: 'already-left', where: 'https://demo.example.test/', controlledBy: 'its owner', deletion: 'stays there' },
        { what: { x: 1 }, status: 'account-in-a-foreign-system', where: 7, controlledBy: null },
        { what: 'draft', status: 'work-in-progress', where: 'here', controlledBy: 'me', deletion: 'gone' },
        null, 'a string',
      ],
    })) as DataMap;
    let rows: ReturnType<typeof outsideOf> = [];
    expect(() => { rows = outsideOf(map); }).not.toThrow();
    expect(rows).toEqual([
      { what: 'files', holds: '', where: 'elsewhere', at: 'https://demo.example.test/', controlled_by: 'its owner', deletion: 'stays there' },
      { what: '', holds: '', where: 'elsewhere', at: '', controlled_by: '', deletion: '' },
    ]);
  });
});
