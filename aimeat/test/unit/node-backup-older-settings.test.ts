/**
 * @file test/unit/node-backup-older-settings.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A backup file made before a setting was on the list of one machine's own settings holds
 *   it as an ordinary one. The restore does not write it, and names it for the operator
 *   (services/node-backup/internal/settings.ts, restore.ts).
 *
 *   Usage: an ordinary setting of the same file is written, and a value this server has stays.
 *   Attack: a file whose settings would start a program or load code here.
 * @usage cd aimeat && pnpm exec vitest run test/unit/node-backup-older-settings.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { afterAll, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { AimeatConfig } from '../../src/config.js';
import type * as SettingsModule from '../../src/services/node-backup/internal/settings.js';

const OLDER: Record<string, string> = { AIMEAT_MCP_STDIO_ENABLED: 'true', AIMEAT_MCP_STDIO_ALLOWED_COMMANDS: 'npx', NODE_OPTIONS: '--require /tmp/x.js', https_proxy: 'http://p:1' };

// The list as it was when the file was made: these four went into the file as ordinary settings.
vi.mock('../../src/services/node-backup/internal/settings.js', async (original) => {
    const real = await original<typeof SettingsModule>();
    const captureSettings: typeof real.captureSettings = (config, env, envFile) => {
        const got = real.captureSettings(config, env, envFile);
        return { ...got, variables: { ...got.variables, ...OLDER } };
    };
    return { ...real, captureSettings };
});

const { createBackup } = await import('../../src/services/node-backup/create.js');
const { restoreFromFile } = await import('../../src/services/node-backup/restore.js');

const dir = mkdtempSync(join(tmpdir(), 'aimeat-older-settings-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function server(name: string) {
    const home = join(dir, name);
    mkdirSync(home, { recursive: true });
    const config = {
        nodeId: 'aimeat-older-unit-001', storageProvider: 'sqlite', sqlitePath: join(home, 'node.db'), dbUrl: null, backupDir: join(home, 'backups'),
        nodeKeyPath: join(home, 'node-key.json'), encryptionKey: 'a'.repeat(64), fileStore: 'database',
    } as unknown as AimeatConfig;
    return { config, envFile: join(home, '.env') };
}

describe('a backup made before a setting was on the machine\'s list', () => {
    it('brings none of them: each is named, and an ordinary setting is written', async () => {
        const old = await server('old');
        const st = await createStorage({ provider: 'sqlite', sqlitePath: old.config.sqlitePath });
        (st as unknown as { close?: () => void }).close?.();
        const path = join(dir, 'older.aimeat-backup');
        await createBackup(old.config, { path, envFile: old.envFile, env: { AIMEAT_BASE_URL: 'https://old.example', AIMEAT_PORT: '1' } });

        const fresh = await server('fresh');
        const env: Record<string, string | undefined> = { NODE_OPTIONS: '--max-old-space-size=512' };
        const done = await restoreFromFile(fresh.config, { path, envFile: null, writeEnvTo: fresh.envFile, env, say: () => { /* quiet */ } });

        expect([...done.settings.machine].sort()).toEqual(['AIMEAT_MCP_STDIO_ALLOWED_COMMANDS', 'AIMEAT_MCP_STDIO_ENABLED', 'AIMEAT_PORT', 'https_proxy']);
        expect(done.plan.kept).toEqual(['NODE_OPTIONS']);
        expect(done.plan.write).toMatchObject({ AIMEAT_BASE_URL: 'https://old.example' });
        expect(env).toMatchObject({ NODE_OPTIONS: '--max-old-space-size=512' });
        expect(env.AIMEAT_MCP_STDIO_ENABLED).toBeUndefined();
        expect(existsSync(fresh.envFile)).toBe(true);
        const text = readFileSync(fresh.envFile, 'utf8');
        for (const name of Object.keys(OLDER)) expect(text, name).not.toContain(name);
    });
});
