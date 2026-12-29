/**
 * @file test/unit/package-app-ref.test.ts
 * @description A package's setting that names an app of the same package, `{ "$app": "<component id>" }`
 *   (app catalogue plan, B9): the app's installed name is only known at install, so the config plan
 *   writes `<installer>/<installed name>`, from what the install was given and from an extension's
 *   manifest default, and refuses a reference to anything but an app of the package.
 * @usage pnpm exec vitest run test/unit/package-app-ref.test.ts
 * @version-history
 *   2026-12-29 — appRefOf is imported from its new file; no assertion changed.
 *   v1.0.0 — 2026-12-03 — Initial.
 */
import { describe, it, expect } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import type { PackageComponent } from '../../src/storage/interface.js';
import { planPackageConfig } from '../../src/services/packages/compose/package-config.js';
import { appRefOf } from '../../src/services/extension/component-content.js';

const config = {
    nodeId: 'node-1', encryptionKey: null, totpSecretEncryptionKey: null,
    extensionMaxCodeSizeKb: 512, extensionMaxMemoryMb: 64, extensionTimeoutMs: 10_000,
    extensionMaxApiCalls: 10, extensionMaxDebitPerCall: 100,
} as unknown as AimeatConfig;

const SCRIPTS = { 'run.js': 'export default async function (ctx) { return { ok: true }; }' };
const manifest = (configBlock: string) => [
    'metadata:', '  name: stride-engine', '  version: 1.0.0', '  description: Deals', '  author: alice',
    configBlock,
    'actions:', '  - id: run', '    method: POST', '    path: /run', '    script: run.js',
].join('\n');

const components = (configBlock: string): PackageComponent[] => [
    { id: 'stride.html', type: 'app', label: 'Stride', content: '<!doctype html><title>Stride</title>' },
    { id: 'stride-engine', type: 'extension', label: 'Engine', content: JSON.stringify({ manifest: manifest(configBlock), scripts: SCRIPTS }) },
] as unknown as PackageComponent[];

const planned = [
    { componentId: 'stride.html', type: 'app', registeredAs: 'sales-pack-bob-1a2b3c4d-stride.html', originalHash: '', customized: false },
    { componentId: 'stride-engine', type: 'extension', registeredAs: 'sales-pack-bob-1a2b3c4d-stride-engine', originalHash: '', customized: false },
] as const;

const engineValues = (plan: ReturnType<typeof planPackageConfig>) =>
    plan.ok ? plan.entries.find(e => e.componentId === 'stride-engine')?.values : plan.message;

describe('appRefOf', () => {
    it('is the component id of { $app }, and nothing else is a reference', () => {
        expect(appRefOf({ $app: 'stride.html' })).toBe('stride.html');
        for (const v of ['stride.html', { $app: '' }, { $app: 'x', other: 1 }, ['$app'], null]) expect(appRefOf(v)).toBeNull();
    });
});

describe('the install writes the app\'s installed name', () => {
    it('in the config the install was given (a bundle\'s config arrives this way)', () => {
        const plan = planPackageConfig(components('config:\n  app: { description: The Stride app }'), [...planned],
            { 'stride-engine': { app: { $app: 'stride.html' } } }, { config, owner: 'bob' });
        expect(engineValues(plan)).toEqual({ app: 'bob/sales-pack-bob-1a2b3c4d-stride.html' });
    });

    it('a reference to a part that is not an app of the package is refused, naming the apps it has', () => {
        const plan = planPackageConfig(components('config:\n  app: { description: The Stride app }'), [...planned],
            { 'stride-engine': { app: { $app: 'stride-engine' } } }, { config, owner: 'bob' });
        expect(plan.ok).toBe(false);
        expect(plan.ok || plan.message).toMatch(/stride-engine\.app names "stride-engine" with \$app.*stride\.html/);
    });

    it('as the extension manifest\'s default, when the install gives none', () => {
        const plan = planPackageConfig(components('config:\n  app:\n    default:\n      $app: stride.html\n    description: The Stride app'), [...planned],
            undefined, { config, owner: 'bob' });
        expect(engineValues(plan)).toEqual({ app: 'bob/sales-pack-bob-1a2b3c4d-stride.html' });
    });
});
