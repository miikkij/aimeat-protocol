/**
 * @file test/unit/usage-watch-intel.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The usage watch's rules as Sigma 2.1 and its findings as STIX 2.1
 *   (services/usage-watch/sigma.ts, stix.ts): every built-in rule goes out as Sigma and comes back as
 *   the same rule; a Sigma rule without a correlation gets one act per network; a condition the watch
 *   cannot read is refused; a finding with a network becomes an indicator with its ATT&CK patterns,
 *   and one without a network, or with a person only, is left out.
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-, slice 6).
 */
import { describe, it, expect } from 'vitest';
import { BUILTIN_RULES } from '../../src/services/usage-watch/internal/rules-builtin.js';
import { fromSigma, toSigma } from '../../src/services/usage-watch/sigma.js';
import { stixBundle } from '../../src/services/usage-watch/stix.js';
import type { WatchFinding } from '../../src/services/usage-watch-record/types.js';

describe('Sigma', () => {
  it('every built-in rule goes out as Sigma and comes back as the same rule', () => {
    for (const r of BUILTIN_RULES) {
      const back = fromSigma(toSigma(r));
      expect(back.ok, `${r.id}: ${back.ok ? '' : back.message}`).toBe(true);
      if (!back.ok) continue;
      expect(back.rule.id).toBe(r.id);
      expect([back.rule.kind, back.rule.class, back.rule.severity]).toEqual([r.kind, r.class, r.severity]);
      expect(back.rule.detection).toEqual(r.detection);
      expect(back.rule.correlation).toEqual(r.correlation);
      expect(back.rule.tags.attack ?? []).toEqual(r.tags.attack ?? []);
    }
  });
  it('the export uses the Sigma 2.1 shapes: logsource, level, tags, a correlation that names the rule', () => {
    const y = toSigma(BUILTIN_RULES[0]);
    expect(y).toMatch(/logsource:\n {2}product: aimeat\n {2}service: usage-watch/);
    expect(y).toContain('name: uw-password-guessing');
    expect(y).toContain('- attack.t1110.001');
    expect(y).toMatch(/correlation:\n {2}type: event_count\n {2}rules:\n {4}- uw-password-guessing/);
    expect(y).toContain('timespan: 600s');
  });
  it('a rule without a correlation counts one act per network; an unread condition is refused', () => {
    const one = fromSigma('title: Probe paths\nname: zz-probe\nlevel: high\ndetection:\n  selection:\n    act|contains: /zz\n  condition: selection\ntags:\n  - aimeat.class.attack\n  - attack.t1595\n');
    expect(one.ok && one.rule.correlation).toEqual({ type: 'event_count', group_by: ['source'], timespan: 60, gte: 1 });
    expect(one.ok && [one.rule.class, one.rule.severity, one.rule.tags.attack]).toEqual(['attack', 'high', ['T1595']]);
    const bad = fromSigma('title: x\ndetection:\n  selection:\n    act: b\n  condition: 1 of selection*\n');
    expect(bad.ok).toBe(false);
    // A field no act carries is refused by the same check as a rule written by hand.
    const field = fromSigma('title: Paths\nname: zz-paths\ndetection:\n  selection:\n    path: /x\n  condition: selection\n');
    expect(!field.ok && field.message).toMatch(/not a field of an act/);
    expect(fromSigma('not: [valid').ok).toBe(false);
  });
});

describe('STIX', () => {
  const f = (over: Partial<WatchFinding>): WatchFinding => ({
    id: 'uwf-20261217-aaaa', rule: 'uw-password-guessing', kind: 1, title: 'Password guessing', class: 'attack', severity: 'high',
    rule_class: 'attack', rule_severity: 'high', mode: 'shadow', group: {}, actor: '', actor_kind: 'anon', owner: '', source: '203.0.113.0/24',
    reason: 'r', params: { count: 9, window_s: 600, threshold: 8 }, count: 9, first_at: '2026-12-17T10:00:00.000Z', last_at: '2026-12-17T10:05:00.000Z',
    evidence: [], related: { actors: [], sources: [], basis: '' }, tags: { attack: ['T1110.001', 'T1078'] }, status: 'confirmed', ...over,
  });
  it('a finding with a network is an indicator that indicates its ATT&CK patterns, made by the node', () => {
    const b = stixBundle([f({}), f({ id: 'uwf-2', source: '' })], { nodeId: 'n1', baseUrl: 'https://n1.example' });
    const types = b.objects.map(o => o.type);
    expect(types.filter(t => t === 'indicator')).toHaveLength(1);
    const ind = b.objects.find(o => o.type === 'indicator')!;
    expect(ind.pattern).toBe("[ipv4-addr:value ISSUBSET '203.0.113.0/24']");
    expect(ind.indicator_types).toEqual(['malicious-activity']);
    const aps = b.objects.filter(o => o.type === 'attack-pattern');
    expect(aps.map(a => (a.external_references as any[])[0].external_id).sort()).toEqual(['T1078', 'T1110.001']);
    expect(b.objects.filter(o => o.type === 'relationship').every(r => r.source_ref === ind.id && r.relationship_type === 'indicates')).toBe(true);
    expect(JSON.stringify(b)).not.toContain('evidence');
  });
  it('the same finding always gets the same ids', () => {
    const a = stixBundle([f({})], { nodeId: 'n1', baseUrl: '' }).objects.find(o => o.type === 'indicator')!.id;
    const b = stixBundle([f({})], { nodeId: 'n1', baseUrl: '' }).objects.find(o => o.type === 'indicator')!.id;
    expect(a).toBe(b);
    expect(String(a)).toMatch(/^indicator--[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
