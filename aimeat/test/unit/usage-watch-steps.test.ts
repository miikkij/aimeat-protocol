/**
 * @file test/unit/usage-watch-steps.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The usage watch's step policy and its pure checks (services/usage-watch/steps-policy.ts,
 *   steps-enforce.ts): which finding gets which step, that `suspend` is never taken by itself, that a
 *   harmless finding or a person's own automation gets none, that a policy row is validated, that an
 *   address lies in a network, and which requests a limited account keeps.
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-, slice 5).
 */
import { describe, it, expect } from 'vitest';
import { DEFAULT_STEP_POLICY, autoStepsOf, stepsFor, validateAutoSteps, validateStepPolicy } from '../../src/services/usage-watch/steps-policy.js';
import { inNetwork, isReadingRequest } from '../../src/services/usage-watch-record/steps-enforce.js';
import type { WatchFinding } from '../../src/services/usage-watch-record/types.js';

const base: WatchFinding = {
  id: 'uwf-20261217-aaaaaaaaaa', rule: 'uw-password-guessing', kind: 1, title: 't', class: 'attack', severity: 'high',
  rule_class: 'attack', rule_severity: 'high', mode: 'live', group: {}, actor: '', actor_kind: 'anon', owner: '', source: '203.0.113.0/24',
  reason: 'r', params: { count: 9, window_s: 600, threshold: 8 }, count: 9, first_at: '', last_at: '', evidence: [],
  related: { actors: [], sources: [], basis: '' }, tags: {}, status: 'open',
};
const kinds = (f: WatchFinding) => stepsFor(f, DEFAULT_STEP_POLICY).map(r => r.step);

describe('the step policy', () => {
  it('an attack with no account behind it: mark and block the network', () => {
    expect(kinds(base)).toEqual(['mark', 'block_source']);
  });
  it('the same attack from an account: mark, and limit the account; never a network block', () => {
    expect(kinds({ ...base, actor: 'mallory@n', owner: 'mallory@n', actor_kind: 'owner' })).toEqual(['mark', 'suspend']);
  });
  it('an agent probing its permissions: mark and stop it; never limit its owner\'s account', () => {
    expect(kinds({ ...base, rule: 'uw-agent-scope-probing', class: 'suspicious', severity: 'medium', actor: 'bot#bob@n', owner: 'bob@n', actor_kind: 'agent' }))
      .toEqual(['mark', 'stop_agent']);
  });
  it('a scan: mark and slow the network', () => {
    expect(kinds({ ...base, rule: 'uw-path-scanning', severity: 'medium' })).toEqual(['mark', 'slow']);
  });
  it('the node\'s own loopback is never blocked or slowed: behind an untrusted proxy every caller comes from it', () => {
    expect(kinds({ ...base, source: '127.0.0.0/24' })).toEqual(['mark']);
    expect(kinds({ ...base, source: '::/48' })).toEqual(['mark']);
    expect(kinds({ ...base, rule: 'uw-path-scanning', severity: 'medium', source: '127.0.0.0/24' })).toEqual(['mark']);
  });
  it('a harmless finding or a person\'s own automation gets no step', () => {
    expect(kinds({ ...base, class: 'harmless' })).toEqual([]);
    expect(kinds({ ...base, own_automation: true })).toEqual([]);
  });
  it('suspend is never taken by itself, and an unknown word is refused', () => {
    expect(validateAutoSteps('mark,slow,block_source')).toBeNull();
    expect(validateAutoSteps('mark,suspend')).toMatch(/never taken by the watch itself/);
    expect(validateAutoSteps('nuke')).toMatch(/no step/);
    expect([...autoStepsOf('mark, suspend, slow')]).toEqual(['mark', 'slow']);
  });
  it('a policy row is checked', () => {
    expect(validateStepPolicy(DEFAULT_STEP_POLICY)).toBeNull();
    expect(validateStepPolicy([{ step: 'block_action', when: {}, hours: 1 }])).toMatch(/names act/);
    expect(validateStepPolicy([{ step: 'slow', when: { class: ['evil'] }, hours: 1 }])).toMatch(/when.class/);
    expect(validateStepPolicy([{ step: 'mark', when: {}, hours: 9999 }])).toMatch(/hours/);
    expect(validateStepPolicy({})).toMatch(/JSON list/);
  });
});

describe('the checks a request meets', () => {
  it('an address lies in a network written as the node keeps it', () => {
    expect(inNetwork('203.0.113.50', '203.0.113.0/24')).toBe(true);
    expect(inNetwork('203.0.114.50', '203.0.113.0/24')).toBe(false);
    expect(inNetwork('::ffff:203.0.113.7', '203.0.113.0/24')).toBe(true);
    expect(inNetwork('2001:db8:1:2::5', '2001:db8:1::/48')).toBe(true);
    expect(inNetwork('203.0.113.7', '203.0.113.7')).toBe(true);
    expect(inNetwork('', '203.0.113.0/24')).toBe(false);
  });
  it('a limited account keeps reading, its export, signing in, notices, appeals and its review request', () => {
    expect(isReadingRequest('GET', '/v1/memory')).toBe(true);
    expect(isReadingRequest('POST', '/v1/memory/search')).toBe(true);
    expect(isReadingRequest('POST', '/v1/owners/alice/exports')).toBe(true);
    expect(isReadingRequest('POST', '/v1/auth/refresh')).toBe(true);
    expect(isReadingRequest('POST', '/v1/usage-watch/mine/uws-1/review')).toBe(true);
    expect(isReadingRequest('POST', '/v1/flags/f1/appeal')).toBe(true);
    expect(isReadingRequest('POST', '/v1/memory')).toBe(false);
    expect(isReadingRequest('DELETE', '/v1/memory/x')).toBe(false);
    expect(isReadingRequest('POST', '/v1/messages')).toBe(false);
  });
  it('a write to a record named like a reading route is still a write', () => {
    expect(isReadingRequest('PUT', '/v1/memory/read')).toBe(false);
    expect(isReadingRequest('DELETE', '/v1/memory/read')).toBe(false);
    expect(isReadingRequest('DELETE', '/v1/memory/search')).toBe(false);
    expect(isReadingRequest('POST', '/V1/Memory/Search')).toBe(true);
  });
});
