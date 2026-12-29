/**
 * @file test/unit/account-restore-dialog.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The dialog that restores one account: which step it shows for each answer of the server, and
 *   that nothing is replaced unless the operator picked it.
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (consumer accounts phase 7).
 */
import { describe, expect, it } from 'vitest';
// @ts-expect-error a browser module without types
import { countRows, requestOf, stageOf, total, whose } from '../../public/views/admin/owners-tab.restore.model.js';

const view = (more: object) => ({ running: null, comparison: null, last_restore: null, last_problem: null, ...more });

describe('the step the dialog shows', () => {
  it.each([
    ['nothing was done', view({}), false, 'choose'],
    ['the work runs', view({ running: { what: 'account_check' }, comparison: {} }), true, 'working'],
    ['a comparison is there', view({ comparison: {}, last_restore: {} }), false, 'found'],
    ['a restore is done', view({ last_restore: {} }), false, 'done'],
    ['the comparison failed', view({ last_problem: { what: 'check' }, comparison: {} }), false, 'choose'],
    ['the restore failed: the picks are still there', view({ last_problem: { what: 'restore' }, comparison: {} }), false, 'found'],
    ['the operator begins again', view({ comparison: {} }), true, 'choose'],
  ])('%s', (_name, answer, again, stage) => {
    expect(stageOf(answer, again as boolean)).toBe(stage);
  });
});

describe('what the restore asks for', () => {
  const none = new Set<string>();
  it('everything missing and no replacement, unless the operator picked', () => {
    expect(requestOf({ backup: 'b', all: true, missing: new Set(['x']), replace: none })).toEqual({ backup: 'b', missing: 'all', replace: [] });
  });
  it('the picked items only, and none of the missing when none is picked', () => {
    expect(requestOf({ backup: 'b', password: 'pw', all: false, missing: new Set(['x', 'y']), replace: new Set(['z']) })).toEqual({ backup: 'b', password: 'pw', missing: ['x', 'y'], replace: ['z'] });
    expect(requestOf({ backup: 'b', all: false, missing: none, replace: new Set(['z']) }).missing).toBe('none');
  });
});

it('counts by kind, the largest first, and names the agent a record belongs to', () => {
  expect(total({ memory: 2, file: 5 })).toBe(7);
  expect(total(undefined)).toBe(0);
  expect(countRows({ memory: 2, chat: 0, file: 5 })).toEqual([['file', 5], ['memory', 2]]);
  expect(whose('claude#alice@node')).toBe('claude');
  expect([whose('alice@node'), whose('app:app_1'), whose('organism:o1')]).toEqual([null, null, null]);
});
