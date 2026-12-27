/**
 * @file test/unit/feature-switch-live.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Turning a feature off on the Config page takes effect at once, and turning it on waits for
 *   the next start, on every way a setting is saved (security review portion U8, F-1effbe60ec): the settings
 *   answer of PUT /v1/admin/config, another process of the node, Consul, and the Config page's list. The
 *   mounted routes ask the switch on every request (server-bootstrap/flagged-mount.ts), and the open
 *   connections of a tunnel are closed (server-bootstrap/tunnel-switch.ts). Before the change the routes were
 *   mounted once from the value at start, so a saved `false` was shown as in use while the routes went on.
 *
 *   USE KEPT: with the feature on its routes answer; while it is off an extension the node ships and the
 *   files of an installed library are served; a path nobody serves stays a 404; a setting read once at
 *   start ('restart') is stored without touching the running value, as before; and realtime, cross-federation
 *   and the Finnish Trust Network are in use at once both ways, a peering accepted as soon as it is on.
 * @usage cd aimeat && pnpm exec vitest run test/unit/feature-switch-live.test.ts
 * @version-history
 *   2026-12-27 — The addresses come from server-bootstrap/switched-routes.ts.
 *   2026-12-26 — Initial (security review portion U8, F-1effbe60ec).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import { EventEmitter, once } from 'node:events';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import express, { Router } from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import type { AimeatConfig } from '../../src/config-types.js';
import type { Storage } from '../../src/storage/interface.js';
import { flaggedMounts } from '../../src/server-bootstrap/flagged-mount.js';
import { SWITCHED_ROUTES } from '../../src/server-bootstrap/switched-routes.js';
import { watchSocketSwitch, SWITCH_CHECK_MS, SWITCHED_OFF_CLOSE } from '../../src/server-bootstrap/tunnel-switch.js';
import { onServerUpgrade } from '../../src/server-bootstrap/upgrade-entry.js';
import { crossFederationOff } from '../../src/services/genesis/peering.js';
import { applyConfigChanges } from '../../src/services/config/apply.js';
import { createStoredConfigReload } from '../../src/services/hooks/settings-reload.js';
import { buildConfigView } from '../../src/services/config/admin-view.js';
import { ConfigProvenance } from '../../src/services/config/provenance.js';
import { MUTABLE_CONFIG_MAP } from '../../src/services/config/schema.js';
import { applyConsulValues } from '../../src/services/config/consul-config.js';
import { loadConfig } from '../../src/config.js';

const NODE = 'aimeat-switch-003';
/** The setting of each feature and the field of the running config it is. */
const SWITCHES = [
    ['extensions.enabled', 'extensionsEnabled'], ['cortex.enabled', 'cortexEnabled'], ['packages.enabled', 'packagesEnabled'],
    ['portfolio.enabled', 'portfolioEnabled'], ['personal_nodes.enabled', 'personalNodesEnabled'], ['connect_tunnel.enabled', 'connectTunnelEnabled'],
] as const;
/** Asked on every request, both ways; only a part built at start waits, and the setting's text names it. */
const LIVE_BOTH_WAYS = [
    ['realtime.enabled', 'realtimeEnabled'], ['cross_federation.enabled', 'crossFederationEnabled'], ['eudiw.ftn_enabled', 'ftnEnabled'],
    ['site.lb_enabled', 'siteLbEnabled'],
] as const;
/** Read once when the node starts: the FTN sign-in client and the signer of outbound requests. */
const AT_START = {
    'eudiw.ftn_provider_url': 'https://broker.example', 'eudiw.ftn_client_id': 'client-2', 'eudiw.national_eid_pid_claim': 'personalNumber',
    'federation.web_bot_auth_sign': true,
};

let config: AimeatConfig;
let stored: Record<string, string>;
let storage: Storage;
beforeEach(() => {
    config = { ...loadConfig().config, nodeId: NODE, connectTunnelEnabled: true, realtimeEnabled: true, crossFederationEnabled: true, ftnEnabled: true, siteLbEnabled: true, sealedConfigKeys: [] } as AimeatConfig;
    stored = {};
    storage = {
        supportsConfigPersistence: () => true, setConfigValue: async (p: string, v: string) => { stored[p] = v; },
        getAllConfigValues: async () => ({ ...stored }),
    } as unknown as Storage;
});

describe('a feature\'s switch is in use at once when it goes off, and at the next start when it goes on', () => {
    for (const [path, key] of SWITCHES) {
        it(`${path}, saved on the Config page`, async () => {
            const provenance = new ConfigProvenance();
            provenance.initDefaults([path]);
            const save = (value: boolean) => applyConfigChanges({ config, storage, provenance }, [{ path, value }]);
            const row = () => buildConfigView({ config, storage, provenance }).schema[path]!;
            expect(MUTABLE_CONFIG_MAP[path]?.applies).toBe('restart-to-enable');

            const off = await save(false);
            expect(off.applied).toEqual([{ path, old_value: true, new_value: false }]);
            expect(config[key]).toBe(false);
            expect(row()).toMatchObject({ value: false, appliesAt: 'restart-to-enable' });
            expect(row().restartPending).toBeUndefined();

            const on = await save(true);
            expect(on.applied).toEqual([{ path, old_value: false, new_value: true, applies: 'restart' }]);
            expect(stored[path]).toBe('true');
            expect(config[key], 'the running node keeps it off until it starts again').toBe(false);
            expect(row()).toMatchObject({ value: false, restartPending: true });

            // Saved off again before the restart: nothing waits any more.
            await save(false);
            expect(stored[path]).toBe('false');
            expect(row().restartPending).toBeUndefined();
        });
    }

    it('saved by another process of the node', async () => {
        const reload = createStoredConfigReload(config, storage);
        await reload.prime();
        stored['cortex.enabled'] = 'false';
        expect(await reload.reload()).toEqual(['cortex.enabled']);
        expect(config.cortexEnabled).toBe(false);
        stored['cortex.enabled'] = 'true';
        expect(await reload.reload()).toEqual([]);
        expect(config.cortexEnabled).toBe(false);
    });

    it('brought by Consul: off now, on at the next start, and either one is written at startup', () => {
        const off = applyConsulValues(config, { 'extensions.enabled': 'false' }, { running: true });
        expect([off.applied, off.atRestart]).toEqual([['extensions.enabled'], []]);
        const on = applyConsulValues(config, { 'extensions.enabled': 'true' }, { running: true });
        expect([on.applied, on.atRestart]).toEqual([[], ['extensions.enabled']]);
        expect(config.extensionsEnabled).toBe(false);
        applyConsulValues(config, { 'extensions.enabled': 'true' });
        expect(config.extensionsEnabled).toBe(true);
    });

    for (const [path, value] of Object.entries(AT_START)) {
        it(`${path} is read once at start: a change is stored, and the page says it waits for the restart`, async () => {
            const provenance = new ConfigProvenance();
            provenance.initDefaults([path]);
            const row = () => buildConfigView({ config, storage, provenance }).schema[path]!;
            expect(row().appliesAt).toBe('restart');
            const running = row().value;
            const out = await applyConfigChanges({ config, storage, provenance }, [{ path, value }]);
            expect(out.errors).toEqual([]);
            expect(out.applied[0]).toMatchObject({ path, applies: 'restart' });
            expect(stored[path]).toBe(String(value));
            expect(row()).toMatchObject({ value: running, restartPending: true });
        });
    }

    for (const [path, key] of LIVE_BOTH_WAYS) {
        it(`KEPT: ${path} is in use at once, off and on, and its text names what waits for the next start`, async () => {
            const provenance = new ConfigProvenance();
            provenance.initDefaults([path]);
            const row = () => buildConfigView({ config, storage, provenance }).schema[path]!;
            for (const value of [false, true]) {
                const out = await applyConfigChanges({ config, storage, provenance }, [{ path, value }]);
                expect(out.applied).toEqual([{ path, old_value: !value, new_value: value }]);
                expect(config[key]).toBe(value);
                expect(row()).toMatchObject({ value });
                expect(row().appliesAt).toBeUndefined();
                expect(row().restartPending).toBeUndefined();
            }
            expect(MUTABLE_CONFIG_MAP[path]?.description).toMatch(/started with this off.*after the next start/);
        });
    }

    it('KEPT: with cross-federation turned on in a running node, a peering is accepted from the next request', async () => {
        config.crossFederationEnabled = false;
        expect(crossFederationOff(config)).toMatchObject({ status: 403, code: 'CROSS_FEDERATION_OFF' });
        await applyConfigChanges({ config, storage }, [{ path: 'cross_federation.enabled', value: true }]);
        expect(crossFederationOff(config)).toBeNull();
    });

    it('KEPT: a setting read on every use has no mark and is in use at once', async () => {
        const path = 'site.lb_origin_url';
        expect(MUTABLE_CONFIG_MAP[path]?.applies).toBeUndefined();
        await applyConfigChanges({ config, storage }, [{ path, value: 'https://origin.example' }]);
        expect(config.siteLbOriginUrl).toBe('https://origin.example');
    });

    it('KEPT: a setting read once at start is stored and leaves the running value alone', async () => {
        const before = config.metricsEnabled;
        const out = await applyConfigChanges({ config, storage }, [{ path: 'metrics.enabled', value: !before }]);
        expect(out.applied[0]).toMatchObject({ applies: 'restart' });
        expect(config.metricsEnabled).toBe(before);
    });
});

describe('the mounted routes ask the switch on every request', () => {
    let server: http.Server;
    let base = '';
    async function start(): Promise<void> {
        const app = express();
        const flagged = flaggedMounts(app, config);
        const answers = (...paths: string[]) => { const r = Router(); for (const p of paths) r.all(p, (_q, s) => { s.json({ ok: true }); }); return r; };
        flagged.mountSwitch('extensions', SWITCHED_ROUTES.extensions, () => answers('/v1/extensions', '/v1/ext/:name/:action'));
        flagged.mountSwitch('cortex', SWITCHED_ROUTES.cortex, () => answers('/v1/cortex', '/v1/cortex/:name/libs/:file', '/v1/cortex/:name/activate'));
        flagged.mountSwitch('portfolio', SWITCHED_ROUTES.portfolio, () => answers('/v1/portfolio'));
        flagged.finish();
        server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
        base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    }
    afterEach(async () => { server.closeAllConnections(); await new Promise((r) => server.close(() => r(null))); });
    const ask = async (path: string, method = 'GET') => {
        const res = await fetch(`${base}${path}`, { method });
        return { status: res.status, setting: res.status === 503 ? ((await res.json()) as { error: { code: string; details: { setting: string } } }).error : null };
    };
    const refused = (setting: string) => ({ status: 503, setting: { code: 'FEATURE_DISABLED', details: { setting } } });

    it('off is refused from the next request; the shipped extension and the installed library still answer', async () => {
        await start();
        for (const p of ['/v1/extensions', '/v1/ext/probe/go', '/v1/cortex', '/v1/portfolio']) expect((await ask(p)).status, p).toBe(200);
        expect((await ask('/v1/portfolio/no-such')).status, 'an address the router does not serve').toBe(404);

        config.extensionsEnabled = false; config.cortexEnabled = false; config.portfolioEnabled = false;
        expect(await ask('/v1/extensions')).toMatchObject(refused('AIMEAT_EXTENSIONS_ENABLED'));
        expect(await ask('/v1/ext/probe/go', 'POST')).toMatchObject(refused('AIMEAT_EXTENSIONS_ENABLED'));
        expect(await ask('/v1/cortex')).toMatchObject(refused('AIMEAT_CORTEX_ENABLED'));
        expect(await ask('/v1/cortex/shelf/activate', 'POST')).toMatchObject(refused('AIMEAT_CORTEX_ENABLED'));
        expect(await ask('/v1/portfolio')).toMatchObject(refused('AIMEAT_PORTFOLIO'));

        for (const name of ['living-hooks', 'living-hooks@1.0.0', 'living-hooks%401.0.0']) expect((await ask(`/v1/ext/${name}/send`, 'POST')).status, name).toBe(200);
        expect((await ask('/v1/cortex/shelf/libs/shelf.js')).status).toBe(200);
        expect(await ask('/v1/cortex/shelf/libs/shelf.js', 'PUT')).toMatchObject(refused('AIMEAT_CORTEX_ENABLED'));
        expect((await ask('/v1/elsewhere')).status).toBe(404);
    });

    it('a feature that was off when the node started stays refused until the next start', async () => {
        config.portfolioEnabled = false;
        await start();
        config.portfolioEnabled = true;
        expect(await ask('/v1/portfolio')).toMatchObject(refused('AIMEAT_PORTFOLIO'));
    });
});

describe('a new socket of a realtime room, entered as index-start.ts registers it', () => {
    let server: http.Server;
    let wss: WebSocketServer;
    let opened = 0;
    beforeEach(async () => {
        opened = 0;
        server = http.createServer();
        wss = new WebSocketServer({ noServer: true });
        const off = watchSocketSwitch(wss, config, 'realtime');
        onServerUpgrade(server, async (request, _url, socket, head) => {
            if (off(socket)) return;
            wss.handleUpgrade(request, socket, head, (ws) => { opened++; ws.send('open'); });
        });
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
    });
    afterEach(async () => {
        for (const ws of wss.clients) ws.terminate();
        server.closeAllConnections();
        await new Promise((r) => server.close(() => r(null)));
    });
    /** What the client got: the first message of an open socket, or the answer that refused it. */
    const open = (): Promise<{ status: number; body: string }> => new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/v1/realtime/ws?room=lobby`);
        ws.once('message', (m) => { resolve({ status: 101, body: String(m) }); ws.terminate(); });
        ws.once('unexpected-response', (_req, res) => {
            let body = '';
            res.on('data', (d) => { body += String(d); });
            res.on('end', () => { resolve({ status: res.statusCode ?? 0, body }); ws.terminate(); });
        });
        ws.once('error', reject);
    });

    it('is refused with the setting\'s name while the switch is off, and opens again when it is on', async () => {
        expect(await open()).toEqual({ status: 101, body: 'open' });
        config.realtimeEnabled = false;
        const refused = await open();
        expect(refused.status).toBe(503);
        expect(JSON.parse(refused.body)).toMatchObject({ ok: false, error: { code: 'FEATURE_DISABLED', message: expect.stringContaining('AIMEAT_REALTIME_ENABLED') } });
        expect(opened, 'the refused one never became a socket').toBe(1);
        config.realtimeEnabled = true;
        expect(await open()).toEqual({ status: 101, body: 'open' });
    });

    it('meets the switch first in each upgrade of index-start.ts, before a credential is read', () => {
        const source = readFileSync(new URL('../../src/index-start.ts', import.meta.url), 'utf-8');
        for (const [branch, off] of [
            ["url.pathname === '/v1/realtime/ws'", 'realtimeOff'], ["url.pathname === '/v1/personal/tunnel'", 'personalOff'],
            ['url.pathname === CONNECT_TUNNEL_PATH', 'connectOff'],
        ] as const) {
            const body = source.slice(source.indexOf(branch));
            expect(body.split('\n')[1]?.trim(), branch).toBe(`if (${off}(socket)) return;`);
        }
    });
});

describe('the open connections of a tunnel', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });
    it('stay while the feature is on, and are closed with the reason once it is off', () => {
        const closed: unknown[][] = [];
        const wss = Object.assign(new EventEmitter(), { clients: new Set([{ close: (...a: unknown[]) => { closed.push(a); } }]) });
        watchSocketSwitch(wss as never, config, 'connectTunnel');
        vi.advanceTimersByTime(SWITCH_CHECK_MS * 3);
        expect(closed).toEqual([]);
        config.connectTunnelEnabled = false;
        vi.advanceTimersByTime(SWITCH_CHECK_MS);
        expect(closed).toEqual([[SWITCHED_OFF_CLOSE.code, SWITCHED_OFF_CLOSE.reason]]);
        const timers = vi.getTimerCount();
        wss.emit('close');
        expect(vi.getTimerCount(), 'the check ends with the socket server').toBe(timers - 1);
    });
});
