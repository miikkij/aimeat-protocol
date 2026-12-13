/**
 * @file test/unit/extension-workspace-structure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Manifest `workspace.structure` (ctx.workspace.createWorkspace and addSpace, as the
 *   caller): validated on install, stored with the declaration, and a capability of its own in a
 *   package approval, so an update that adds it asks the installer again. The calls themselves are
 *   proved in test/e2e-extension-workspace-create.ts.
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial.
 */
import { describe, it, expect } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import type { PackageRecord } from '../../src/storage/interface.js';
import { buildExtensionRecordFromManifest } from '../../src/services/extension/manifest.js';
import { workspaceDeclarationOf } from '../../src/services/extension/workspace-declaration.js';
import { packageCapabilities, widenedItems } from '../../src/services/packages/install/package-capabilities.js';

const config = {
    nodeId: 'node-1', encryptionKey: null, totpSecretEncryptionKey: null,
    extensionMaxCodeSizeKb: 512, extensionMaxMemoryMb: 64, extensionTimeoutMs: 10_000,
    extensionMaxApiCalls: 10, extensionMaxDebitPerCall: 100, extensionMaxPayMorsels: 1000,
} as unknown as AimeatConfig;

const SCRIPTS = { 'setup.js': 'export default async function (ctx, input) { return ctx.workspace.createWorkspace(input.org, { name: "CRM" }); }' };

const manifest = (workspace: string): string => [
    'metadata:',
    '  name: setup-tools',
    '  version: 1.0.0',
    '  description: Sets up a workspace',
    '  author: alice',
    workspace,
    'actions:',
    '  - id: setup',
    '    method: POST',
    '    path: /setup',
    '    script: setup.js',
].join('\n');

const build = (workspace: string) => buildExtensionRecordFromManifest(manifest(workspace), SCRIPTS, config, 'alice', '2026-12-14T00:00:00.000Z');

const pkgOf = (workspace: string): PackageRecord => ({
    packageGroupId: 'setup', author: 'alice', version: '1.0.0', name: 'Setup',
    components: [{ id: 'setup-tools', type: 'extension', label: 'setup-tools', content: JSON.stringify({ manifest: manifest(workspace), scripts: SCRIPTS }) }],
}) as unknown as PackageRecord;

describe('manifest workspace.structure', () => {
    it('is stored with the declaration, alone or beside read and write', () => {
        const alone = build('workspace: { structure: true }');
        expect(alone.ok && workspaceDeclarationOf(alone.record)).toEqual({ read: false, write: false, rows: false, structure: true });
        const both = build('workspace: { read: true, write: true, structure: true }');
        expect(both.ok && workspaceDeclarationOf(both.record)).toEqual({ read: true, write: true, rows: false, structure: true });
        const without = build('workspace: { read: true, write: true }');
        expect(without.ok && workspaceDeclarationOf(without.record)).toEqual({ read: true, write: true, rows: false, structure: false });
    });

    it('refuses a value that is not a boolean, and names the field', () => {
        const bad = build('workspace: { structure: "yes" }');
        expect(bad.ok).toBe(false);
        expect(!bad.ok && bad.code).toBe('INVALID_MANIFEST');
        expect(!bad.ok && bad.message).toMatch(/workspace\.structure must be a boolean/);
        const unknown = build('workspace: { create: true }');
        expect(!unknown.ok && unknown.message).toMatch(/only read, write, rows and structure exist/);
    });
});

describe('the package approval', () => {
    it('lists workspace-structure, and an update that adds it widens what was approved', () => {
        const before = packageCapabilities(pkgOf('workspace: { read: true, write: true }').components, config, 'alice');
        const after = packageCapabilities(pkgOf('workspace: { read: true, write: true, structure: true }').components, config, 'alice');
        expect(after.capabilities.extensions[0].workspace).toEqual({ read: true, write: true, rows: false, structure: true });
        expect(after.items).toContain('extension:setup-tools:workspace-structure');
        expect(widenedItems(before.items, after.items)).toEqual(['extension:setup-tools:workspace-structure']);
    });

    it('keeps the exact shape of an approval without it, so its hash does not move', () => {
        const caps = packageCapabilities(pkgOf('workspace: { read: true, write: true }').components, config, 'alice');
        expect(caps.capabilities.extensions[0].workspace).toEqual({ read: true, write: true, rows: false });
        expect(caps.items.some(i => i.endsWith(':workspace-structure'))).toBe(false);
    });
});
