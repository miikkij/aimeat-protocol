/**
 * @file test/unit/config-secret-setting-refused.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A secret setting whose value the node does not accept (config/start-check.ts,
 *   services/config/setting-incidents.ts): the log line, the Security page incident and the
 *   validation report name the setting and what it takes, and hold no part of the value. An
 *   incident an earlier version stored with the value loses it at the next start. A setting that is
 *   no secret still shows its value.
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 45).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../src/config.js';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import { CONFIG_SETTING_INCIDENT_TYPE, settleSettingIncidentsAtStart } from '../../src/services/config/setting-incidents.js';
import { listSecurityIncidents, recordSecurityIncident, securityOwner } from '../../src/services/security-incident.js';
import { validateEnv } from '../../src/utils/env-validator.js';

// A secret row that takes at least 32 characters.
const VARIABLE = 'AIMEAT_APP_DOMAINS_TASK_TOKEN';
const VALUE = 'too-short-task-token';
const config = { nodeId: 'aimeat-test-secret-setting' } as AimeatConfig;

let saved: NodeJS.ProcessEnv;
let warn: ReturnType<typeof vi.spyOn>;
let storage: Storage;
beforeEach(async () => {
    saved = { ...process.env };
    warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as Storage;
});
afterEach(() => {
    warn.mockRestore();
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
});
const logged = (): string[] => (warn.mock.calls as unknown[][]).map(c => String(c[0]));
const incidents = async () => (await listSecurityIncidents(storage, config)).items.filter(i => i.type === CONFIG_SETTING_INCIDENT_TYPE);

describe('a refused value of a secret setting', () => {
    it('is in no log line, no incident and no validation report, and each of them still names the setting', async () => {
        process.env[VARIABLE] = VALUE;
        const report = validateEnv().filter(r => r.variable === VARIABLE);
        const { settingFallbacks } = loadConfig();
        const lines = logged().filter(l => l.includes(VARIABLE));
        await settleSettingIncidentsAtStart(storage, config, settingFallbacks);
        const open = await incidents();

        expect(lines).toHaveLength(1);
        expect(open.map(i => [i.setting?.variable, i.status])).toEqual([[VARIABLE, 'open']]);
        expect(open[0].detail).toContain('at least 32 characters');
        expect(report.some(r => r.level === 'error')).toBe(true);
        expect(JSON.stringify([lines, open, report])).not.toContain(VALUE);

        // The next start with the same setting opens nothing new, and an accepted value closes it.
        await settleSettingIncidentsAtStart(storage, config, settingFallbacks);
        expect(await incidents()).toHaveLength(1);
        await settleSettingIncidentsAtStart(storage, config, []);
        expect((await incidents()).map(i => i.status)).toEqual(['resolved']);
    });

    it('leaves the incident an earlier version stored it in, at the next start', async () => {
        await recordSecurityIncident(storage, config, {
            type: CONFIG_SETTING_INCIDENT_TYPE, code: 'SETTING_NOT_ACCEPTED', actorGhii: securityOwner(config.nodeId), source: 'start',
            detail: `${VARIABLE} is set to "${VALUE}", which this setting does not take.`, setting: { variable: VARIABLE, value: VALUE },
        });
        process.env[VARIABLE] = VALUE;
        await settleSettingIncidentsAtStart(storage, config, loadConfig().settingFallbacks);
        const all = await incidents();
        expect(all).toHaveLength(1);
        expect(all[0]).toMatchObject({ status: 'open', setting: { variable: VARIABLE } });
        expect(JSON.stringify(all)).not.toContain(VALUE);
    });

    it('a setting that is no secret shows the value the operator wrote', async () => {
        process.env.AIMEAT_METRICS_ACCESS = 'everyone';
        const { settingFallbacks } = loadConfig();
        await settleSettingIncidentsAtStart(storage, config, settingFallbacks);
        expect((await incidents())[0]).toMatchObject({ setting: { variable: 'AIMEAT_METRICS_ACCESS', value: 'everyone' } });
        expect(logged().join('\n')).toContain('AIMEAT_METRICS_ACCESS="everyone"');
    });
});
