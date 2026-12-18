/**
 * @file test/unit/extension-manifest-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What one manifest may make the node store and run (security review portion 26, FY1),
 *   through the builder every install path calls (buildExtensionRecordFromManifest).
 *
 *   F-fe6c3338f1: any number of actions could name one 256 kB script, and each stored its own copy:
 *   half a megabyte of request stored hundreds of megabytes. Refused past EXT_MAX_ACTIONS actions, a
 *   repeated action id, or a stored code total past 128 times the per-script limit.
 *   F-e713dd366c: `schedules` was stored as given and registered without the interval and count
 *   limits every other schedule meets. Each entry is now validated, its cron meets
 *   schedules.min_interval_seconds, and registration stops at schedules.max_per_owner.
 *
 *   Uses kept: an extension shaped like the largest real one (72 actions, each its own 230 kB
 *   script) installs; a manifest with valid schedules stores them; registration under the limit
 *   registers every job.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-manifest-bounds.test.ts
 * @version-history
 *   2026-12-18 — Initial (security review portion 26, FY1).
 */
import { describe, it, expect } from 'vitest';
import { buildExtensionRecordFromManifest } from '../../src/services/extension/manifest.js';
import { registerExtensionSchedules } from '../../src/services/extension/schedules.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig } from '../../src/config.js';
import type { AimeatConfig } from '../../src/config.js';
import type { ExtensionRecord } from '../../src/storage/interface.js';

const config = { ...loadConfig().config, extensionMaxCodeSizeKb: 256, scheduleMinIntervalSeconds: 60, scheduleMaxPerOwner: 1000 } as AimeatConfig;

function manifest(actions: Array<{ id: string; script: string }>, extra = ''): string {
    return [
        'metadata: { name: bounded, version: "1.0.0", description: d, author: alice }',
        'actions:',
        ...actions.flatMap(a => [`  - id: ${a.id}`, '    method: POST', `    path: /${a.id}`, `    script: ${a.script}`]),
        extra,
    ].join('\n');
}
const script = (kb: number, tag = '') => `export default async function(){ return {${tag ? ` t: '${tag}'` : ''}}; }\n//${'x'.repeat(kb * 1024)}`;
const build = (y: string, scripts: Record<string, string>) => buildExtensionRecordFromManifest(y, scripts, config, 'alice', new Date().toISOString());
const refusalOf = (r: ReturnType<typeof build>) => (r.ok ? null : { code: r.code, message: r.message });

describe('the actions of one manifest', () => {
    it('refuses more than 200 actions', () => {
        const actions = Array.from({ length: 1500 }, (_, i) => ({ id: `a${i}`, script: 'one.js' }));
        expect(refusalOf(build(manifest(actions), { 'one.js': script(250) }))?.code).toBe('TOO_MANY_ACTIONS');
    });

    it('refuses actions whose stored copies of one script pass the stored-code ceiling', () => {
        // 150 actions on one 250 kB script would store about 37 MB, past 128 x 256 kB = 32 MB.
        const actions = Array.from({ length: 150 }, (_, i) => ({ id: `a${i}`, script: 'one.js' }));
        const r = refusalOf(build(manifest(actions), { 'one.js': script(250) }));
        expect(r?.code).toBe('CODE_TOO_LARGE');
        expect(r?.message).toContain('Every action stores its own copy');
    });

    it('refuses an action id declared twice', () => {
        const r = refusalOf(build(manifest([{ id: 'same', script: 'a.js' }, { id: 'same', script: 'a.js' }]), { 'a.js': script(1) }));
        expect(r).toEqual({ code: 'INVALID_MANIFEST', message: expect.stringContaining('"same" is declared twice') });
    });

    it('installs an extension shaped like the largest real one: 72 actions, each its own 230 kB script', () => {
        const actions = Array.from({ length: 72 }, (_, i) => ({ id: `op${i}`, script: `op${i}.js` }));
        const scripts = Object.fromEntries(actions.map(a => [a.script, script(230, a.id)]));
        const r = build(manifest(actions), scripts);
        expect(r.ok).toBe(true);
        if (r.ok) expect(r.record.actions.length).toBe(72);
    });
});

describe('the schedules of one manifest', () => {
    const one = [{ id: 'run', script: 'a.js' }];
    const scripts = { 'a.js': script(1) };
    const withSchedules = (lines: string[]) => manifest(one, ['schedules:', ...lines].join('\n'));

    it('refuses a cron that runs more often than schedules.min_interval_seconds', () => {
        const r = refusalOf(build(withSchedules(['  - id: tick', '    action: run', '    cron: "* * * * * *"']), scripts));
        expect(r?.code).toBe('SCHEDULE_TOO_FREQUENT');
        expect(r?.message).toContain('Schedule "tick"');
    });

    it('refuses a schedule naming an action the manifest does not declare, and a cron that does not parse', () => {
        expect(refusalOf(build(withSchedules(['  - id: x', '    action: nope', '    cron: "0 6 * * *"']), scripts))?.code).toBe('INVALID_MANIFEST');
        expect(refusalOf(build(withSchedules(['  - id: x', '    action: run', '    cron: "not a cron"']), scripts))?.code).toBe('INVALID_CRON');
    });

    it('refuses more schedules in one manifest than one owner may keep', () => {
        const many = Array.from({ length: 4 }, (_, i) => [`  - id: s${i}`, '    action: run', '    cron: "0 6 * * *"']).flat();
        const r = buildExtensionRecordFromManifest(withSchedules(many), scripts, { ...config, scheduleMaxPerOwner: 3 } as AimeatConfig, 'alice', new Date().toISOString());
        expect(refusalOf(r)?.code).toBe('SCHEDULE_LIMIT');
    });

    it('stores valid schedules as before: every five minutes, @activate, a time zone', () => {
        const r = build(withSchedules([
            '  - id: often', '    action: run', '    cron: "*/5 * * * *"',
            '  - id: first', '    action: run', '    cron: "@activate"',
            '  - id: morning', '    action: run', '    cron: "0 7 * * *"', '    timezone: Europe/Helsinki',
        ]), scripts);
        expect(r.ok).toBe(true);
        if (r.ok) expect((r.record.config.__schedules as Array<{ id: string }>).map(s => s.id)).toEqual(['often', 'first', 'morning']);
    });
});

describe('registering a manifest\'s schedules', () => {
    function ext(n: number): ExtensionRecord {
        return {
            name: 'clocked', version: '1.0.0', description: 'd', author: 'alice', status: 'active', requiredApis: [],
            actions: [{ id: 'run', method: 'POST', path: '/run', inputSchema: {}, outputSchema: {}, scriptContent: 'export default async () => ({})' }],
            config: { __schedules: Array.from({ length: n }, (_, i) => ({ id: `s${i}`, action: 'run', cron: '0 6 * * *' })) },
            limits: { memoryMb: 16, timeoutMs: 5000, maxApiCalls: 100 }, federation: { advertise: false, capabilities: [] },
            installedBy: 'alice', installedAt: new Date().toISOString(),
        } as ExtensionRecord;
    }
    const scheduler = () => { const added: string[] = []; return { added, s: { addJob: (j: { id: string }) => added.push(j.id), removeJob: () => {} } }; };

    it('stops at schedules.max_per_owner, counting the owner\'s other schedules', async () => {
        const storage = new SqliteStorage(':memory:');
        const sch = scheduler();
        const cfg = { ...config, scheduleMaxPerOwner: 2 } as AimeatConfig;
        const created = await registerExtensionSchedules({ storage: storage as never, config: cfg, scheduler: sch.s as never }, ext(3), 'alice');
        expect(created).toBe(2);
        expect((await storage.listScheduledJobs({ ownerScope: `alice@${cfg.nodeId}` })).length).toBe(2);
        storage.close();
    });

    it('registers every job under the limit, as before', async () => {
        const storage = new SqliteStorage(':memory:');
        const sch = scheduler();
        const created = await registerExtensionSchedules({ storage: storage as never, config, scheduler: sch.s as never }, ext(3), 'alice');
        expect(created).toBe(3);
        expect(sch.added).toEqual(['ext:clocked:s0', 'ext:clocked:s1', 'ext:clocked:s2']);
        storage.close();
    });
});
