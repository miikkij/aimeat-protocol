/**
 * @file test/unit/package-import-ceilings.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A package imported from a ZIP or pulled from another node meets the ceilings create
 *   meets (checkCeilings, security review portion 29, coherence C1): components that total more than
 *   packageMaxSizeMb are refused 413 SIZE_EXCEEDED and nothing is written, a package at the ceiling
 *   is written, and too many components answer COMPONENT_LIMIT_EXCEEDED as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/package-import-ceilings.test.ts
 * @version-history
 *   2026-12-25 — The setup makes the accounts; no assertion changed.
 *   2026-12-21 — Initial (security review portion 29, coherence C1).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import { standingAccount } from '../helpers/standing-account.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { importParsedPackage } from '../../src/services/packages/compose/package-import.js';
import type { ParsedPackage } from '../../src/services/packages/compose/package-zip.js';

const SQLITE_PATH = `./test/.import-ceilings-${process.pid}.db`;
let storage: Storage;
let config: AimeatConfig;

beforeAll(async () => {
    storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
    for (const name of ['alice', 'bob']) await standingAccount(storage, name);
    config = { ...loadConfig().config, nodeId: 'node-1', baseUrl: 'https://node.test', packageMaxSizeMb: 1, packageMaxComponents: 3 };
}, 60_000);
afterAll(async () => {
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const s of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + s)) { try { rmSync(SQLITE_PATH + s); } catch { /* scratch file */ } }
});

function parsed(name: string, sizes: number[]): ParsedPackage {
    return {
        name, author: 'alice', version: 'v1', description: '', category: 'other', tags: [],
        components: sizes.map((n, i) => ({ id: `part${i}`, type: 'csm', label: `part${i}`, content: 'a'.repeat(n), contentHash: '', dependencies: [] })),
    };
}

describe('an imported or pulled package meets the ceilings create meets', () => {
    it('components past packageMaxSizeMb are refused SIZE_EXCEEDED and nothing is written', async () => {
        const name = `big${Date.now().toString(36)}`;
        const out = await importParsedPackage({ storage, config }, { owner: 'bob' }, { parsed: parsed(name, [600 * 1024, 600 * 1024]), via: 'pull' });
        expect(out.ok).toBe(false);
        expect(!out.ok && out.status).toBe(413);
        expect(!out.ok && out.code).toBe('SIZE_EXCEEDED');
        expect((await storage.listVersions(`${name}::bob`, 1, 0)).total).toBe(0);
    });

    it('a package at the ceiling is written, and too many components answer as before', async () => {
        const name = `fits${Date.now().toString(36)}`;
        const out = await importParsedPackage({ storage, config }, { owner: 'bob' }, { parsed: parsed(name, [500 * 1024, 500 * 1024]), via: 'pull' });
        expect(out.ok, JSON.stringify(out).slice(0, 300)).toBe(true);
        expect((await storage.listVersions(`${name}::bob`, 1, 0)).total).toBe(1);
        const many = await importParsedPackage({ storage, config }, { owner: 'bob' }, { parsed: parsed(`many${name}`, [1, 1, 1, 1]), via: 'pull' });
        expect(!many.ok && many.code).toBe('COMPONENT_LIMIT_EXCEEDED');
    });
});
