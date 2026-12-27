/**
 * @file test/unit/prover-node-mode-restore.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A default the node's mode gave is not taken for a setting of the operator's outside loadConfig:
 *   by a node backup, by a restore, and by the new process of a restart the node does to itself.
 * @usage pnpm exec vitest run test/unit/prover-node-mode-restore.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const spawned = vi.hoisted(() => ({ env: null as NodeJS.ProcessEnv | null }));
vi.mock('node:child_process', async (orig) => ({
    ...(await orig<typeof import('node:child_process')>()),
    spawnSync: (_c: string, _a: string[], o: { env: NodeJS.ProcessEnv }) => { spawned.env = { ...o.env }; return { status: 0 }; },
}));

import { loadConfig } from '../../src/config.js';
import { NODE_MODE_DEFAULTS, nodeModeVariables } from '../../src/config/node-mode.js';
import { captureSettings, planSettings } from '../../src/services/node-backup/internal/settings.js';

let saved: NodeJS.ProcessEnv;
const bare = () => {
    for (const d of NODE_MODE_DEFAULTS.consumer) delete process.env[d.variable];
    delete process.env.AIMEAT_NODE_MODE;
};
beforeEach(() => { saved = { ...process.env }; bare(); vi.spyOn(console, 'warn').mockImplementation(() => undefined); });
afterEach(() => {
    vi.restoreAllMocks();
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
});

describe('a node backup of a consumer node', () => {
    it('a restore fills in the registration mode the old server\'s operator set, which this server has not', () => {
        // The old server: consumer mode, and its operator closed the registration altogether.
        const old = { variables: { AIMEAT_NODE_ID: 'aimeat-old-001', AIMEAT_NODE_MODE: 'consumer', AIMEAT_REGISTRATION_MODE: 'closed', AIMEAT_PRESENCE_DEFAULT: 'nobody' }, machine: [], provider: [] };
        // This server: its .env names the mode and nothing else. The start loads the settings, then restores.
        process.env.AIMEAT_NODE_MODE = 'consumer';
        const { config } = loadConfig();
        const plan = planSettings(old, config, process.env, null);
        expect(plan.kept, 'settings this server has with another value').toEqual([]);
        expect(plan.write).toMatchObject({ AIMEAT_REGISTRATION_MODE: 'closed', AIMEAT_PRESENCE_DEFAULT: 'nobody' });
    });

    it('holds the settings the operator set, and not the defaults of the mode', () => {
        process.env.AIMEAT_NODE_MODE = 'consumer';
        const { config } = loadConfig();
        const held = Object.keys(captureSettings(config, process.env, null).variables);
        expect(held).toContain('AIMEAT_NODE_MODE');
        expect(held.filter(v => NODE_MODE_DEFAULTS.consumer.some(d => d.variable === v))).toEqual([]);
    });
});

describe('a restart the node does to itself', () => {
    it('the new process reads a mode\'s default as the mode\'s', async () => {
        process.env.AIMEAT_NODE_MODE = 'consumer';
        loadConfig();
        expect(nodeModeVariables()).toContain('AIMEAT_REGISTRATION_MODE');
        const { relaunchProcess } = await import('../../src/server-bootstrap/relaunch.js');
        vi.spyOn(process, 'exit').mockImplementation((() => { throw new Error('exit'); }) as never);
        vi.spyOn(process, 'removeAllListeners').mockImplementation(() => process);
        vi.spyOn(process, 'on').mockImplementation(() => process);
        expect(() => relaunchProcess({})).toThrow('exit');
        // The new process: a new module, and the environment it was given.
        vi.resetModules();
        const handed = spawned.env!;
        for (const k of Object.keys(process.env)) if (!(k in handed)) delete process.env[k];
        Object.assign(process.env, handed);
        const next = await import('../../src/config.js');
        const mode = await import('../../src/config/node-mode.js');
        const { envKeys } = next.loadConfig();
        expect(envKeys.filter(k => k === 'registration.mode'), 'counted as set by the operator').toEqual([]);
        expect(mode.nodeModeVariables()).toContain('AIMEAT_REGISTRATION_MODE');
    });
});
