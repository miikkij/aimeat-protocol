/**
 * @file test/unit/usage-watch-config-signal.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two rules of the usage watch. A known source lowers a finding about unusual use and never
 *   one of class attack or malicious, and the finding names the source either way. Every change of the
 *   watch's own settings leaves a finding, whoever made it: a save, a reset, a value the Consul watch
 *   brings, and a reset that takes a monitoring receiver away.
 * @usage cd aimeat && pnpm exec vitest run test/unit/usage-watch-config-signal.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-25 — The watch receives setAgentStopped (services/usage-watch/watch.ts).
 *   v1.0.0 — 2026-12-24 — Initial (security review, items 49.2 and 49.3; Jouni, 2026-12-24).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { setAgentStopped } from '../../src/services/agent/stop.js';
import { ConfigProvenance, bindConfigProvenance } from '../../src/services/config/provenance.js';
import { ALL_CONFIG_MAP } from '../../src/services/config/schema.js';
import { applyWatchedConsulValues } from '../../src/services/config/consul-watch.js';
import { recordSettingsChange } from '../../src/services/config/settings-trail.js';
import { watchConfigReset } from '../../src/services/usage-watch/config-signal.js';
import { flushFindings, listFindings } from '../../src/services/usage-watch/findings-store.js';
import { judged, type Trigger } from '../../src/services/usage-watch/rules-engine.js';
import { configureUsageWatch, resetUsageWatchForTest } from '../../src/services/usage-watch/watch.js';
import type { WatchFinding, WatchRule } from '../../src/services/usage-watch-record/types.js';

const NODE = 'uwc-node';
let config: AimeatConfig;
let storage: Storage;

beforeEach(async () => {
  config = { ...structuredClone(loadConfig({ checkSettings: false }).config), nodeId: NODE, usageWatchMode: 'shadow', usageWatchParts: '', usageWatchModelAssist: false, sealedConfigKeys: [] };
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  // A finding about an account that is gone gets a pseudonym, so the person who makes the changes exists.
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner', 'operator'], createdAt: new Date().toISOString() } as never);
  configureUsageWatch(config, storage, setAgentStopped);
});
afterEach(async () => { await resetUsageWatchForTest(); });

/** The findings of kind 12 with the settings their acts name. */
async function told(): Promise<Array<{ rule: string; actor: string; paths: string[] }>> {
  await flushFindings();
  return (await listFindings(storage, NODE, 14)).items.filter((f: WatchFinding) => f.kind === 12)
    .map((f: WatchFinding) => ({ rule: f.rule, actor: f.actor, paths: f.evidence.map(e => e.target) }));
}

describe('a known source', () => {
  const trigger = (cls: WatchRule['class'], severity: WatchRule['severity'], known: string, over: Partial<Trigger> = {}): Trigger =>
    ({ rule: { class: cls, severity } as WatchRule, known, ownAutomation: false, ...over }) as Trigger;

  it('never lowers a finding of an attack or of harmful use', () => {
    expect(judged(trigger('attack', 'high', 'googlebot'))).toEqual({ class: 'attack', severity: 'high' });
    expect(judged(trigger('malicious', 'critical', 'googlebot'))).toEqual({ class: 'malicious', severity: 'critical' });
  });
  it('lowers one about volume or unusual use, as before', () => {
    expect(judged(trigger('suspicious', 'high', 'googlebot'))).toEqual({ class: 'suspicious', severity: 'low' });
    expect(judged(trigger('suspicious', 'info', 'googlebot'))).toEqual({ class: 'suspicious', severity: 'info' });
    expect(judged(trigger('suspicious', 'high', ''))).toEqual({ class: 'suspicious', severity: 'high' });
  });
  it('leaves a person\'s own automation at the class and severity its rule gives it', () => {
    const own = { rule: { class: 'malicious', severity: 'medium', own_automation: { class: 'harmless', severity: 'low' } } as WatchRule, ownAutomation: true };
    expect(judged(trigger('malicious', 'medium', 'googlebot', own))).toEqual({ class: 'harmless', severity: 'low' });
  });
});

describe('a change of the watch\'s own settings', () => {
  const save = (path: string, old_value: unknown, new_value: unknown) =>
    recordSettingsChange(config, { sub: 'alice', owner: 'alice', roles: ['owner', 'operator'] } as never, [{ path, old_value, new_value }] as never);

  it.each([
    ['usage_watch.auto_steps', 'mark,slow', ''], ['usage_watch.auto_steps', '', 'mark'],
    ['usage_watch.model_assist', false, true], ['usage_watch.model_assist', true, false],
    ['usage_watch.step_policy', [], [{ step: 'mark', when: {} }]],
  ])('%s from %j to %j leaves a finding that names it', async (path, from, to) => {
    save(path as string, from, to);
    expect(await told()).toEqual([{ rule: 'uw-watch-settings-changed', actor: `alice@${NODE}`, paths: [path] }]);
  });

  it('a value the Consul watch brings leaves one too, and the change stands', async () => {
    const provenance = new ConfigProvenance();
    provenance.initDefaults(Object.keys(ALL_CONFIG_MAP));
    bindConfigProvenance(config, provenance);
    await applyWatchedConsulValues({ config, storage, provenance }, { 'usage_watch.model_assist': 'true' });
    expect(config.usageWatchModelAssist).toBe(true);
    expect(await told()).toEqual([{ rule: 'uw-watch-settings-changed', actor: 'consul', paths: ['usage_watch.model_assist'] }]);
  });

  it('a reset that takes a monitoring receiver away says the export was switched off; one with a value below it does not', async () => {
    watchConfigReset(`alice@${NODE}`, 'security.siem_webhook_url', 'https://siem.example/in', false);
    expect(await told()).toEqual([]);
    watchConfigReset(`alice@${NODE}`, 'security.siem_webhook_url', '', true);
    expect(await told()).toEqual([]);
    watchConfigReset(`alice@${NODE}`, 'security.siem_webhook_url', 'https://siem.example/in', true);
    expect(await told()).toEqual([{ rule: 'uw-watch-switched-off', actor: `alice@${NODE}`, paths: ['security.siem_webhook_url'] }]);
  });

  it('a setting that is none of these leaves nothing', async () => {
    save('usage.hot_days', 30, 45);
    watchConfigReset(`alice@${NODE}`, 'usage.hot_days', 45, true);
    expect(await told()).toEqual([]);
  });
});
