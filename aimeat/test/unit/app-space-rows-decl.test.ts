/**
 * @file test/unit/app-space-rows-decl.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The row space declaration of an app's data map (services/data-map-record/app-space-rows.ts):
 *   the defaults a missing field gets, every malformed field refused with its own sentence, `keep`
 *   higher or lower refused without onePerUser and rankBy, a schema that is no JSON Schema refused, and
 *   a lookup by name.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-space-rows-decl.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 2).
 */
import { describe, it, expect } from 'vitest';
import { appRowSpaceProblems, normalizeRowSpaces, rowSpaceNames, rowSpaceOf } from '../../src/services/data-map-record/app-space-rows.js';

describe('app space row declarations', () => {
  it('fills every default for a bare name: builders read and append, the author deletes, refuse when full', () => {
    const [d] = normalizeRowSpaces([{ name: 'log' }]);
    expect(d).toEqual({ name: 'log', audience: 'builders', append: 'builders', own: 'delete', onePerUser: false, keep: 'latest', indexOn: [], whenFull: 'refuse' });
  });

  it('keeps every declared field', () => {
    const d = rowSpaceOf({ rows: [{ name: 'scores', audience: 'public', append: 'users', own: 'none', onePerUser: true, rankBy: 'best', keep: 'higher', indexOn: ['level'], maxRows: 50, whenFull: 'drop-oldest', perMinute: 5, schema: { type: 'object' }, holds: 'the scores' }] }, 'scores');
    expect(d).toMatchObject({ audience: 'public', append: 'users', own: 'none', onePerUser: true, rankBy: 'best', keep: 'higher', indexOn: ['level'], maxRows: 50, whenFull: 'drop-oldest', perMinute: 5, holds: 'the scores' });
  });

  it('accepts no rows at all', () => {
    expect(appRowSpaceProblems(undefined)).toEqual([]);
    expect(appRowSpaceProblems([])).toEqual([]);
  });

  it('names every malformed field', () => {
    const problems = appRowSpaceProblems([
      { name: 'Bad Name' },
      { name: 'a', audience: 'everyone', append: 'anyone', own: 'all', whenFull: 'wait', indexOn: ['a', 'b', 'c', 'd'], rankBy: 'a.b', maxRows: 0, perMinute: 1.5 },
      { name: 'a' },
    ]);
    expect(problems.some(p => p.includes('rows[0].name'))).toBe(true);
    for (const field of ['audience', 'append', 'own', 'whenFull', 'indexOn', 'rankBy', 'maxRows', 'perMinute']) {
      expect(problems.some(p => p.includes(`rows[1].${field}`)), field).toBe(true);
    }
    expect(problems.some(p => p.includes('a second time'))).toBe(true);
  });

  it('refuses keep higher or lower without onePerUser and rankBy', () => {
    expect(appRowSpaceProblems([{ name: 'x', keep: 'higher' }]).some(p => p.includes('needs onePerUser true and a rankBy'))).toBe(true);
    expect(appRowSpaceProblems([{ name: 'x', keep: 'lower', onePerUser: true, rankBy: 'time' }])).toEqual([]);
  });

  it('refuses a schema that is not a JSON Schema, and one that is not an object', () => {
    expect(appRowSpaceProblems([{ name: 'x', schema: { type: 'no-such-type' } }]).some(p => p.includes('not a valid JSON Schema'))).toBe(true);
    expect(appRowSpaceProblems([{ name: 'x', schema: 'object' }]).some(p => p.includes('must be a JSON Schema object'))).toBe(true);
  });

  it('refuses more than twenty row spaces', () => {
    expect(appRowSpaceProblems(Array.from({ length: 21 }, (_, i) => ({ name: `s${i}` })))[0]).toMatch(/at most 20/);
  });

  it('answers null and the declared names for a space the map does not declare', () => {
    const space = { rows: [{ name: 'a' }, { name: 'b' }] };
    expect(rowSpaceOf(space, 'c')).toBeNull();
    expect(rowSpaceNames(space)).toEqual(['a', 'b']);
    expect(rowSpaceOf(null, 'a')).toBeNull();
  });
});
