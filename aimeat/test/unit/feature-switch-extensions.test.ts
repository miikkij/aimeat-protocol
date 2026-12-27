/**
 * @file test/unit/feature-switch-extensions.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's switch for extensions (AIMEAT_EXTENSIONS_ENABLED) and for cortex libraries
 *   (AIMEAT_CORTEX_ENABLED) holds on every path, not only on the REST routes (security review portion U8,
 *   F-869a10c7e8). Each path is run on real storage with the switch off, and the answer names the setting:
 *   a call, an unattended run, a schedule, an install, an upload offer over MCP, an activation, a package
 *   part, an app backup and a sale. Before the change only the REST routers asked, so every path below went on.
 *
 *   USE KEPT, beside each refusal: with the default settings the same call works; an extension the node ships
 *   installs, runs and is updated with the switch off; an installed library is still read, and turning an
 *   extension or a library off is not refused.
 * @usage cd aimeat && pnpm exec vitest run test/unit/feature-switch-extensions.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review portion U8, F-869a10c7e8).
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { generateKeyPair } from 'jose';
import type { AimeatConfig } from '../../src/config.js';
import type { ExtensionRecord, ScheduledJobRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { standingAccount } from '../helpers/standing-account.js';
import { invokeExtensionAction } from '../../src/services/extension/invoke.js';
import { runExtensionActionAsSystem } from '../../src/services/extension/system-run.js';
import { writeExtensionRecord } from '../../src/services/extension/lifecycle.js';
import { seedBuiltinExtensions } from '../../src/services/extension/builtin-extension-seeder.js';
import { BUILTIN_EXTENSIONS } from '../../src/data/builtin-extensions/index.js';
import { Scheduler } from '../../src/services/scheduler.js';
import { installCortex, activateCortex, deactivateCortex } from '../../src/services/cortex/lifecycle.js';
import { upsertCortex } from '../../src/services/cortex/upsert.js';
import { registerComponent } from '../../src/services/component/registrar.js';
import { registerExtensionsTools } from '../../src/mcp/extensions.js';
import { registerCortexTools } from '../../src/mcp/cortex.js';
import { agentSessionCaller } from '../../src/services/caller-context.js';
import { restoreAppsBackup, type ParsedAppsBackup } from '../../src/services/apps-backup-import.js';
import { extCallSellableResolver } from '../../src/commerce/sellable-resolvers.js';
import { subscriptionSellableResolver } from '../../src/commerce/subscriptions.js';
import { initUploadTokenKeys } from '../../src/services/upload/token.js';

const NODE = 'aimeat-switch-001';
const ALICE = `alice@${NODE}`;
const AGENT = `claude#${ALICE}`;
const EXT_SETTING = 'AIMEAT_EXTENSIONS_ENABLED';
const CORTEX_SETTING = 'AIMEAT_CORTEX_ENABLED';

let storage: Storage;
let config: AimeatConfig;

beforeAll(async () => {
    const keys = await generateKeyPair('EdDSA', { extractable: true });
    initUploadTokenKeys(keys.privateKey as CryptoKey, keys.publicKey as CryptoKey);
});
beforeEach(async () => {
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' };
    await standingAccount(storage, 'alice');
});
afterEach(async () => { await (storage as unknown as { close?: () => void | Promise<void> }).close?.(); });

function extension(name = 'probe', installedBy = 'alice'): ExtensionRecord {
    return {
        name, version: '1.0.0', description: 'probe', author: installedBy, status: 'active', requiredApis: [],
        actions: [{ id: 'go', method: 'POST', path: '/go', inputSchema: {}, outputSchema: {}, scriptContent: 'export default async function(){ return { ran: true }; }' }],
        config: {}, limits: { memoryMb: 16, timeoutMs: 5000, maxApiCalls: 5 }, federation: { advertise: false, capabilities: [] },
        installedBy, installedAt: new Date().toISOString(),
    } as unknown as ExtensionRecord;
}

const call = (extRef: string, actionId: string, input: Record<string, unknown> = {}) => invokeExtensionAction({
    config, storage, enforcePaywall: (async () => ({ ok: true })) as never, extRef, actionId, input,
    caller: { gaii: ALICE, metered: ALICE, owner: 'alice', kind: 'owner', roles: ['owner'], scopes: [], appGrantId: null } as never,
    paywall: { res: {} as never },
});
const unattended = (extensionName: string, actionId: string) => runExtensionActionAsSystem({ storage, config }, {
    extensionName, actionId, input: {}, callerGaii: ALICE, ownerName: 'alice', storageOwnerGhii: ALICE, logLabel: 'test',
} as never);
const write = (record: ExtensionRecord) => writeExtensionRecord({ storage, config }, record, {
    ownerName: 'alice', callerGaii: ALICE, update: true, activate: false,
} as never);

/** The refusal's code and the setting's name, wherever the path puts them. */
function expectOff(answer: unknown, setting: string): void {
    const text = answer instanceof Error ? `${(answer as { code?: string }).code ?? ''} ${answer.message}` : JSON.stringify(answer);
    expect(text).toContain('FEATURE_DISABLED');
    expect(text).toContain(setting);
}

type Handler = (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>;
/** The MCP tools as an agent of alice holds them. */
function tools(register: typeof registerExtensionsTools | typeof registerCortexTools): Map<string, Handler> {
    const handlers = new Map<string, Handler>();
    const keep = (name: string, ...rest: unknown[]) => { handlers.set(name, rest.at(-1) as Handler); };
    const mcp = { tool: keep, registerTool: keep, registerResource: () => undefined };
    const scopes = ['ext:invoke', 'ext:write', 'ext:read', 'cortex:write', 'cortex:read', 'cortex:activate'];
    (register as (...a: unknown[]) => void)(mcp, storage, config, () => AGENT, () => undefined, () => undefined, scopes,
        () => agentSessionCaller(AGENT, 'alice', scopes, NODE, storage));
    return handlers;
}

describe('extensions turned off: nothing a person installed runs, and the answer names the setting', () => {
    beforeEach(async () => { await storage.createExtension(extension()); });

    it('a call is refused, and runs with the default settings', async () => {
        expect(await call('probe', 'go')).toMatchObject({ kind: 'ok', result: { ran: true } });
        config.extensionsEnabled = false;
        const out = await call('probe', 'go');
        expect(out).toMatchObject({ kind: 'refused', status: 503 });
        expectOff(out, EXT_SETTING);
    });

    it('an MCP call is refused, and runs with the default settings', async () => {
        const invoke = tools(registerExtensionsTools).get('aimeat_extension_invoke')!;
        const ran = await invoke({ extension_name: 'probe', action_id: 'go', input: {} });
        expect(ran.isError, ran.content[0]!.text).toBeFalsy();
        config.extensionsEnabled = false;
        const out = await invoke({ extension_name: 'probe', action_id: 'go', input: {} });
        expect(out.isError).toBe(true);
        expectOff(out, EXT_SETTING);
    });

    it('an unattended run (a workflow step, a data product, a hook) is refused, and runs with the default settings', async () => {
        expect((await unattended('probe', 'go')).result).toMatchObject({ ran: true });
        config.extensionsEnabled = false;
        expectOff(await unattended('probe', 'go').catch((e: unknown) => e), EXT_SETTING);
    });

    it('a schedule is skipped and kept, and runs again when the switch is on', async () => {
        const now = new Date().toISOString();
        const job: ScheduledJobRecord = {
            id: 'job-probe', name: 'probe', type: 'extension', extensionName: 'probe', actionId: 'go', input: {}, cron: '0 0 1 1 *',
            enabled: true, createdBy: ALICE, ownerScope: ALICE, createdAt: now, updatedAt: now,
        } as ScheduledJobRecord;
        await storage.createScheduledJob(job);
        const scheduler = new Scheduler(config, storage);
        config.extensionsEnabled = false;
        const skipped = await scheduler.triggerNow(job.id);
        expect(skipped.code).toBe('stopped');
        expect(JSON.stringify(skipped)).toContain(EXT_SETTING);
        expect((await storage.getScheduledJob(job.id))?.enabled).toBe(true);
        config.extensionsEnabled = true;
        expect((await scheduler.triggerNow(job.id)).code).toBe('ran');
    });

    it('an install and an update are refused before anything is written, and work with the default settings', async () => {
        config.extensionsEnabled = false;
        expectOff(await write(extension('second')), EXT_SETTING);
        expectOff(await write({ ...extension('probe'), version: '2.0.0' }), EXT_SETTING);
        expect(await storage.getExtension('second')).toBeNull();
        expect((await storage.getExtension('probe'))?.version).toBe('1.0.0');
        config.extensionsEnabled = true;
        expect((await write(extension('second'))).ok).toBe(true);
    });

    it('MCP offers no upload address and activates nothing, and turning an extension off still works', async () => {
        const t = tools(registerExtensionsTools);
        config.extensionsEnabled = false;
        for (const [name, args] of [['aimeat_extension_install', {}], ['aimeat_extension_activate', { name: 'probe' }]] as const) {
            const out = await t.get(name)!(args);
            expect(out.isError, name).toBe(true);
            expectOff(out, EXT_SETTING);
        }
        const off = await t.get('aimeat_extension_deactivate')!({ name: 'probe' });
        expect(off.isError, off.content[0]!.text).toBeFalsy();
        expect((await storage.getExtension('probe'))?.status).toBe('inactive');
        config.extensionsEnabled = true;
        const offer = await t.get('aimeat_extension_install')!({});
        expect(offer.isError, offer.content[0]!.text).toBeFalsy();
        expect(offer.content[0]!.text).toContain('upload_url');
    });

    it('a call and a subscription are not sold', async () => {
        config.extensionsEnabled = false;
        const buy = (r: ReturnType<typeof extCallSellableResolver>) =>
            r.resolve(storage, config, { kind: r.kind, app: 'probe', tool: 'go' } as never, 'bob').catch((e: unknown) => e);
        for (const resolver of [extCallSellableResolver(), subscriptionSellableResolver()]) {
            const refusal = await buy(resolver);
            expect(refusal, resolver.kind).toBeInstanceOf(Error);
            expectOff(refusal, EXT_SETTING);
        }
    });

    it('KEPT: an extension the node ships is installed, updated and called while the switch is off', async () => {
        config.extensionsEnabled = false;
        const shipped = BUILTIN_EXTENSIONS[0]!.name;
        const first = await seedBuiltinExtensions(storage as never, config);
        for (const b of BUILTIN_EXTENSIONS) expect(first.installed).toContain(b.name);
        await storage.updateExtension(shipped, { version: '0.0.1' });
        expect((await seedBuiltinExtensions(storage as never, config)).updated).toContain(shipped);
        const out = await call(shipped, 'send', { url: 'https://not-allowed.example/x' });
        expect(JSON.stringify(out)).not.toContain('FEATURE_DISABLED');
        expect(['ok', 'refused']).toContain(out.kind);
    });

    it('a record another account holds under a shipped name is not the node\'s own', async () => {
        const shipped = BUILTIN_EXTENSIONS[0]!.name;
        await standingAccount(storage, 'mallory');
        await storage.createExtension(extension(shipped, 'mallory'));
        config.extensionsEnabled = false;
        const out = await call(shipped, 'go');
        expect(out.kind).toBe('refused');
        expectOff(out, EXT_SETTING);
    });
});

const MANIFEST = [
    'apiVersion: cortex.aimeat.org/v1', 'kind: Extension', 'metadata:', '  name: shelf', '  namespace: alice', 'spec:', '  version: 1.0.0',
    '  components:', '    - type: lib', '      name: shelf', '      filename: shelf.js', '      exports: [open]', '      api_surface: AIMEAT.shelf.open(id)',
].join('\n');
const LIBS = { 'shelf.js': 'window.AIMEAT = window.AIMEAT || {}; AIMEAT.shelf = { open: function (id) { return id; } };' };
const caller = { ownerName: 'alice', gaii: 'alice', identity: ALICE, isOperator: false };

describe('cortex turned off: no library is installed, updated or activated, and the answer names the setting', () => {
    it('an install is refused and writes nothing; with the default settings it installs', async () => {
        config.cortexEnabled = false;
        const out = await installCortex({ storage, config }, caller, { manifest: MANIFEST, libs: LIBS });
        expect(out.ok).toBe(false);
        expectOff(out, CORTEX_SETTING);
        expect(await storage.listCortexExtensions()).toHaveLength(0);
        config.cortexEnabled = true;
        const ok = await installCortex({ storage, config }, caller, { manifest: MANIFEST, libs: LIBS });
        expect(ok.ok, JSON.stringify(ok).slice(0, 300)).toBe(true);
    });

    it('an update and an activation are refused; the installed library is still read, and is turned off when asked', async () => {
        const made = await installCortex({ storage, config }, caller, { manifest: MANIFEST, libs: LIBS });
        if (!made.ok) throw new Error(JSON.stringify(made.refusal));
        const name = (await storage.listCortexExtensions())[0]!.name;
        config.cortexEnabled = false;
        expectOff(await activateCortex({ storage, config }, caller, name), CORTEX_SETTING);
        expectOff(await upsertCortex({ storage, config }, caller, { name, manifest: MANIFEST.replace('1.0.0', '1.0.1'), libs: LIBS }), CORTEX_SETTING);
        expect((await storage.getCortexExtension(name))?.version).toBe('1.0.0');

        config.cortexEnabled = true;
        const on = await activateCortex({ storage, config }, caller, name);
        expect(on.ok, JSON.stringify(on).slice(0, 300)).toBe(true);
        config.cortexEnabled = false;
        expect(await storage.getCortexLibFile(name, 'shelf.js')).toContain('AIMEAT.shelf');
        const off = await deactivateCortex({ storage, config }, caller, name);
        expect(off.ok, JSON.stringify(off).slice(0, 300)).toBe(true);
    });

    it('a restore from an app backup names each library it left out, and restores it with the default settings', async () => {
        const restore = () => restoreAppsBackup(storage, {
            owner: 'alice', ownerGhii: ALICE, config, selections: [], extensions: [{ name: 'shelf' }],
            parsed: { source: { nodeId: NODE, owner: 'alice' }, exportedAt: new Date().toISOString(), apps: [],
                extensions: [{ record: { name: 'shelf', manifest: MANIFEST }, libs: new Map(Object.entries(LIBS)) }] } as unknown as ParsedAppsBackup,
        });
        config.cortexEnabled = false;
        const out = await restore();
        expect(out.errors).toHaveLength(1);
        expect(out.errors[0]).toMatchObject({ item: 'shelf' });
        expect(JSON.stringify(out.errors)).toContain(CORTEX_SETTING);
        expect(await storage.listCortexExtensions()).toHaveLength(0);
        config.cortexEnabled = true;
        expect((await restore()).errors).toEqual([]);
        expect(await storage.listCortexExtensions()).toHaveLength(1);
    });

    it('MCP offers no upload address while it is off, and offers one with the default settings', async () => {
        const install = tools(registerCortexTools).get('aimeat_cortex_install')!;
        config.cortexEnabled = false;
        const out = await install({});
        expect(out.isError).toBe(true);
        expectOff(out, CORTEX_SETTING);
        config.cortexEnabled = true;
        const offer = await install({});
        expect(offer.isError, offer.content[0]!.text).toBeFalsy();
        expect(offer.content[0]!.text).toContain('upload_url');
    });
});

describe('a part of a package is held to the switch of its own kind', () => {
    const part = (type: string, content: string) => registerComponent(storage, {
        config, componentId: 'part', type, registeredAs: 'alice-part', content, label: 'part', owner: 'alice', ownerGaii: ALICE, packageName: 'kit',
    } as never);

    it('an extension and a cortex are refused by name, and a part of another kind is registered', async () => {
        config.extensionsEnabled = false;
        config.cortexEnabled = false;
        expectOff(await part('extension', '{}'), EXT_SETTING);
        expectOff(await part('cortex', '{}'), CORTEX_SETTING);
        const csm = await part('csm', JSON.stringify({ fields: ['a'] }));
        expect(csm.success, JSON.stringify(csm).slice(0, 300)).toBe(true);
    });
});
