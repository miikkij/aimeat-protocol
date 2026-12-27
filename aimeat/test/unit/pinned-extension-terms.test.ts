/**
 * @file test/unit/pinned-extension-terms.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A pinned extension call (`name@version`) runs the kept version's code under the live
 *   version's terms (security review portion 29, F-64b6aa5639): the price and its plans
 *   (`commercial`), the pacing toll, visitor access (`public`) and the person's decision mark come
 *   from the live action with the same id, and a kept action the live record no longer has is not
 *   offered. The kept code still runs at the pin, for a signed-in caller and for a visitor. And the
 *   next free version is found in linear time on a long stored version, which may be at most 256
 *   characters when it is pinned (F-9bccd9df15).
 * @usage cd aimeat && pnpm exec vitest run test/unit/pinned-extension-terms.test.ts
 * @version-history
 *   2026-12-21 — Initial (security review portion 29, F-64b6aa5639, F-9bccd9df15).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, ExtensionRecord } from '../../src/storage/interface.js';
import {
    resolveExtensionForCall, snapshotExtensionVersion, nextFreeVersion, isPinnableVersion,
} from '../../src/services/component-address/versions.js';
import { invokeExtensionAction } from '../../src/services/extension/invoke.js';
import { enforcePaywall } from '../../src/services/extension-access/paywall.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { buildExtensionRecordFromManifest } from '../../src/services/extension/manifest.js';

const SQLITE_PATH = `./test/.pinned-terms-${process.pid}.db`;
const NODE = 'node-1';
let storage: Storage;
let config: AimeatConfig;

beforeAll(async () => {
    storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
    config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' };
}, 60_000);
afterAll(async () => {
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const s of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + s)) { try { rmSync(SQLITE_PATH + s); } catch { /* scratch file */ } }
});

type Action = ExtensionRecord['actions'][number];
const script = (v: string) => `export default async function(ctx, input) { return { version: '${v}' }; }`;
const action = (id: string, v: string, terms: Partial<Action> = {}): Action =>
    ({ id, method: 'POST', path: `/${id}`, inputSchema: {}, outputSchema: {}, scriptContent: script(v), ...terms }) as Action;

function rec(name: string, version: string, actions: Action[]): ExtensionRecord {
    const now = new Date().toISOString();
    return {
        name, version, description: 'terms test', author: 'alice', status: 'active', requiredApis: [],
        actions, config: {}, limits: { memoryMb: 16, timeoutMs: 2000, maxApiCalls: 5 }, federation: { advertise: false, capabilities: [] },
        installedBy: 'alice', installedAt: now, installedByPrincipal: `alice@${NODE}`,
    } as ExtensionRecord;
}

/** v1.0.0 kept: `run` free and public, `old` free. Live 1.1.0: `run` priced, tolled, person-decided, not public; `old` gone. */
async function keptThenChanged(name: string): Promise<void> {
    const v1 = rec(name, '1.0.0', [action('run', '1.0.0', { public: true }), action('old', '1.0.0', { public: true }), action('open', '1.0.0', { public: true })]);
    await snapshotExtensionVersion(storage, v1, `alice@${NODE}`);
    const live = rec(name, '1.1.0', [
        action('run', '1.1.0', {
            tollMorsels: 3, decision: 'person',
            commercial: { payMorsels: 0, payMoney: { amount: 1_000_000, currency: 'EUR' } },
        }),
        action('open', '1.1.0', { public: true }),
    ]);
    await storage.createExtension(live);
    await snapshotExtensionVersion(storage, live, `alice@${NODE}`);
}

const visitor = () => {
    const nobody = `anonymous@${NODE}`;
    return { gaii: nobody, metered: nobody, owner: '', kind: 'anonymous' as const, roles: [], scopes: [], appGrantId: null };
};
const noResponder = { res: { status: () => ({ json: () => undefined }), setHeader: () => undefined } as never };

describe('a pinned call runs the kept code under the live terms', () => {
    it('the price, the toll, the decision mark and visitor access come from the live action', async () => {
        const name = `terms${Date.now().toString(36)}`;
        await keptThenChanged(name);
        const pinned = await resolveExtensionForCall(storage, `${name}@1.0.0`);
        expect(pinned.ok).toBe(true);
        if (!pinned.ok) return;
        const run = pinned.ext.actions.find(a => a.id === 'run');
        expect(run?.commercial?.payMoney).toEqual({ amount: 1_000_000, currency: 'EUR' });
        expect(run?.tollMorsels).toBe(3);
        expect(run?.decision).toBe('person');
        expect(run?.public).toBeUndefined();
        // The code is the kept version's.
        expect(run?.scriptContent).toBe(script('1.0.0'));
    });

    it('a kept action the live record no longer has is not offered at the pin', async () => {
        const name = `gone${Date.now().toString(36)}`;
        await keptThenChanged(name);
        const pinned = await resolveExtensionForCall(storage, `${name}@1.0.0`);
        expect(pinned.ok && pinned.ext.actions.map(a => a.id).sort()).toEqual(['open', 'run']);
    });

    it('a visitor is refused a pinned action the provider closed to visitors, and runs the kept code of one still open', async () => {
        const name = `visit${Date.now().toString(36)}`;
        await keptThenChanged(name);
        const closed = await invokeExtensionAction({
            config, storage, enforcePaywall, extRef: `${name}@1.0.0`, actionId: 'run', input: {},
            caller: visitor(), paywall: noResponder, admission: { account: 'visitor-test' },
        });
        expect(closed.kind === 'refused' && closed.status).toBe(401);
        expect(closed.kind === 'refused' && closed.code).toBe('UNAUTHORIZED');
        const removed = await invokeExtensionAction({
            config, storage, enforcePaywall, extRef: `${name}@1.0.0`, actionId: 'old', input: {},
            caller: visitor(), paywall: noResponder, admission: { account: 'visitor-test' },
        });
        expect(removed.kind === 'refused' && removed.code).toBe('UNAUTHORIZED');
        // Use kept: an action still public runs the code kept under the pinned version.
        const open = await invokeExtensionAction({
            config, storage, enforcePaywall, extRef: `${name}@1.0.0`, actionId: 'open', input: {},
            caller: visitor(), paywall: noResponder, admission: { account: 'visitor-test' },
        });
        expect(open.kind, JSON.stringify(open)).toBe('ok');
        expect(open.kind === 'ok' && open.result).toEqual({ version: '1.0.0' });
        // And the bare address runs the live code.
        const bare = await invokeExtensionAction({
            config, storage, enforcePaywall, extRef: name, actionId: 'open', input: {},
            caller: visitor(), paywall: noResponder, admission: { account: 'visitor-test' },
        });
        expect(bare.kind === 'ok' && bare.result).toEqual({ version: '1.1.0' });
    });

    it("an agent's pinned call to an action the person now decides waits for the person, and runs nothing", async () => {
        const name = `decide${Date.now().toString(36)}`;
        await keptThenChanged(name);
        const agent = `claude#alice@${NODE}`;
        const out = await invokeExtensionAction({
            config, storage, enforcePaywall, extRef: `${name}@1.0.0`, actionId: 'run', input: {},
            caller: { gaii: agent, metered: agent, owner: 'alice', kind: 'agent', roles: ['agent'], scopes: ['ext:invoke'], appGrantId: null },
            paywall: noResponder,
        });
        expect(out.kind, JSON.stringify(out)).toBe('awaiting');
    });

    it('the owner calls a pinned kept action as before', async () => {
        const name = `own${Date.now().toString(36)}`;
        await keptThenChanged(name);
        const me = `alice@${NODE}`;
        const out = await invokeExtensionAction({
            config, storage, enforcePaywall, extRef: `${name}@1.0.0`, actionId: 'open', input: {},
            caller: { gaii: me, metered: me, owner: 'alice', kind: 'owner', roles: ['owner'], scopes: [], appGrantId: null },
            paywall: noResponder,
        });
        expect(out.kind === 'ok' && out.result, JSON.stringify(out)).toEqual({ version: '1.0.0' });
    });
});

describe('the next free version of a long stored version', () => {
    it('is found by a scan, not by the backtracking pattern, and a pinnable version is at most 256 characters', async () => {
        const long = `${'1'.repeat(40_000)}x1`;
        // The pattern this replaced backtracked quadratically on this input; no regular expression
        // reads the long version now (a scan from the end finds the last number).
        const exec = vi.spyOn(RegExp.prototype, 'exec');
        let next: string;
        try {
            next = await nextFreeVersion(storage, 'extension', `nover${Date.now().toString(36)}`, long);
            expect(exec.mock.calls.filter(([s]) => typeof s === 'string' && s.length > 10_000).length).toBe(0);
        } finally { exec.mockRestore(); }
        expect(next).toBe(`${'1'.repeat(40_000)}x2`);
        // Use kept: the ordinary bumps.
        for (const [from, to] of [['1.1.0', '1.1.1'], ['2', '3'], ['1.0.0-rc.1', '1.0.0-rc.2'], ['beta', 'beta.1'], ['1.9', '1.10'], ['1.0.0-rc', '1.0.1-rc']]) {
            expect(await nextFreeVersion(storage, 'extension', `nover2${Date.now().toString(36)}`, from)).toBe(to);
        }
        expect(isPinnableVersion('1'.repeat(256))).toBe(true);
        expect(isPinnableVersion('1'.repeat(257))).toBe(false);
    });

    it('an install refuses a manifest version past 256 characters, and takes one of 256', () => {
        const manifest = (version: string) => `extension: "1.0"\nmetadata:\n  name: "verlen"\n  version: "${version}"\n  description: "length"\n  author: "alice"\nrequired_apis:\n  - memory\nactions:\n  - id: hello\n    method: POST\n    path: "/v1/ext/verlen/hello"\n    script: "actions/hello.js"\nlimits:\n  memory_mb: 16\n  timeout_ms: 2000\n  max_api_calls: 10\nfederation:\n  advertise: false\n`;
        const scripts = { 'actions/hello.js': 'export default async function() { return 1; }' };
        const long = buildExtensionRecordFromManifest(manifest(`1${'0'.repeat(256)}`), scripts, config, 'alice', new Date().toISOString(), false);
        expect(long.ok).toBe(false);
        expect(!long.ok && long.message).toContain('at most 256');
        const fits = buildExtensionRecordFromManifest(manifest(`1${'0'.repeat(255)}`), scripts, config, 'alice', new Date().toISOString(), false);
        expect(fits.ok, JSON.stringify(fits).slice(0, 200)).toBe(true);
    });
});
