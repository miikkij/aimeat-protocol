/**
 * @file test/unit/classification-exception-fields.test.ts
 * @description aimeat_classification takes the fields its schema offers for exception_set: a board
 *   and an app are named by board_id and app, so the caller gets the service's answer and not a
 *   refusal of the field (security review portion 51, coherence C5).
 * @usage pnpm vitest run test/unit/classification-exception-fields.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { checkClassificationInput } from '../../src/tool-catalog/definitions/classification.js';

describe('the fields of exception_set', () => {
  it('takes a board and an app, as the schema and the REST route do', () => {
    for (const target of [{ kind: 'board', board_id: 'b1' }, { kind: 'app', app: 'notes.html' }]) {
      expect(checkClassificationInput({ action: 'exception_set', ...target, exception_action: 'audience', reason: 'For the members.' }))
        .toEqual({ ok: true, action: 'exception_set' });
    }
  });

  it('still refuses a field it does not read', () => {
    expect(checkClassificationInput({ action: 'exception_set', key: 'notes.a', label: 'julkinen' })).toMatchObject({ ok: false });
    expect(checkClassificationInput({ action: 'policy_get', board_id: 'b1' })).toMatchObject({ ok: false });
  });
});
