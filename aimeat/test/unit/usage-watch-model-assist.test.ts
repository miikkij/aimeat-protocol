/**
 * @file test/unit/usage-watch-model-assist.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A model's second view of a finding (services/usage-watch/internal/model-assist.ts): what the
 *   model reads holds the rule, the reason and the kinds of acts and never an address, an account, an
 *   agent, a user agent or a target; an answer outside the classes or a confidence outside 0 to 1 is
 *   not read; with the setting off nothing is asked.
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-, slice 6).
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../src/services/ai/completion.js', () => ({ completeForOwner: vi.fn() }));
import { completeForOwner } from '../../src/services/ai/completion.js';
import { assessFinding, parseView, promptFor } from '../../src/services/usage-watch/internal/model-assist.js';
import type { WatchFinding } from '../../src/services/usage-watch-record/types.js';

const f: WatchFinding = {
  id: 'uwf-20261217-aaaa', rule: 'uw-cross-access-probing', kind: 3, title: 'Probing other people\'s data', class: 'attack', severity: 'high',
  rule_class: 'attack', rule_severity: 'high', mode: 'shadow', group: {}, actor: 'mallory@node-1', actor_kind: 'owner', owner: 'mallory@node-1',
  source: '198.51.100.0/24', reason: '12 refused places in 10 minutes.', params: { count: 12, window_s: 600, threshold: 10 }, count: 12,
  first_at: '', last_at: '', related: { actors: ['bob#mallory@node-1'], sources: ['203.0.113.0/24'], basis: 'the same caller' }, tags: {}, status: 'open',
  evidence: [{ at: '', stream: 'refusal', act: 'GET /v1/admin/config', target: 'account:alice', status: 403, code: 'OPERATOR_REQUIRED', outcome: 'refused', actor: 'mallory@node-1', source: '198.51.100.0/24', ref: '' }],
};

describe('a model\'s second view', () => {
  it('the model reads the shape of the acts and nobody\'s name or address', () => {
    const p = promptFor(f);
    expect(p).toContain('Probing other people\'s data');
    expect(p).toContain('GET /v1/admin/config status=403 code=OPERATOR_REQUIRED');
    for (const secret of ['mallory', '198.51.100', '203.0.113', 'alice', 'bob#']) expect(p).not.toContain(secret);
  });
  it('an answer is read only when its class and confidence are ones the watch knows', () => {
    expect(parseView('{"class":"suspicious","confidence":0.734,"why":"a broken client"}')).toEqual({ class: 'suspicious', confidence: 0.73, why: 'a broken client' });
    expect(parseView('{"class":"evil","confidence":0.9}')).toBeNull();
    expect(parseView('{"class":"attack","confidence":7}')).toBeNull();
    expect(parseView('no json')).toBeNull();
  });
  it('with the setting off nothing is asked', async () => {
    await assessFinding({ usageWatchModelAssist: false } as never, {} as never, f);
    expect(completeForOwner).not.toHaveBeenCalled();
  });
});
