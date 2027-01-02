/**
 * @file e2e-node-update.ts
 * @description E2E for GET /v1/admin/node-update, the read behind the operator's new-version notice
 *   in the header and the aimeat_admin_node_update MCP tool.
 *
 *   A STUB REGISTRY, NOT npm. The suite serves the three reads the check makes (the latest version,
 *   the release date, the newer change log) from a server of its own on 127.0.0.1 and points the node
 *   at it with the node.update_check_source setting. The E2E node runs in dev mode, which lets
 *   safeFetch reach localhost. Every answer is decided here, so the assertions do not depend on what
 *   npm holds today, and the failure and the switched-off paths can be asserted at all.
 *
 *   WHAT IS NEW IS A DIFF. The stub's change log carries one entry this node already has (the newest
 *   of its own public/changelog.json) and one it does not; only the second may come back.
 * @version-history
 *   v2.1.0 — 2026-12-30 — A node with a report level it does not know tells nothing, and a node whose reports
 *     are refused with 429 still gets the version (security review portion 97).
 *   v2.0.0 — 2026-12-29 — Two nodes of the suite's own: an installed one asks the other when it starts, is
 *     counted once a day, and its operator sees the answer and what was told (node 5.0.0).
 *   v1.2.1 — 2026-10-13 — GET /v1/build from a node started from dist/ (the nightly sweep) is held to
 *     the build stamp: commit_source stamp, state fresh, a dirty flag. The test expected a source run
 *     only and was red in every nightly sweep since 2026-10-11 (issues #19, #20).
 *   v1.2.0 — 2026-10-12 — The expected current release is AIMEAT_TEST_SOFTWARE_VERSION when the test
 *     node runs as another release (the 4.0.0 sweep), else the package version; the stub's newer
 *     release stays the next major after it, and GET /v1/build and /v1/health are held to the same.
 *   v1.1.0 — 2026-10-11 — GET /v1/build and GET /v1/health say which commit runs.
 *   v1.0.0 — 2026-09-30 — Initial.
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=node-update

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerOwner } from './helpers/owner-login.js';
import { NODE_ENTRY_ENV } from './helpers/node-entry.js';
import { restartNodeProcess, startNodeProcess, stopNodeProcess, type NodeProcess } from './helpers/federation-processes.js';
import { suitePort } from './helpers/free-port.js';
import { assert, BASE, finish, json, test } from './helpers/harness.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const short = (b: any) => (b === undefined ? '' : String(JSON.stringify(b)).slice(0, 300));
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

async function ownerToken(name: string): Promise<string> {
    return (await registerOwner(BASE, name)).token;
}

// ── The stub registry ──

// The release the node under test runs: a test node run as another release
// (AIMEAT_TEST_SOFTWARE_VERSION, src/utils/version.ts testVersionOverride) reports that one, any
// other node the package version. The stub's "newer" release is the next major after it.
const packageVersion = (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf-8')) as { version: string }).version;
const current = process.env.AIMEAT_TEST_SOFTWARE_VERSION?.trim() || packageVersion;
const newer = `${Number(current.split('.')[0]) + 1}.0.0`;
const RELEASED = '2026-10-01T09:30:00.000Z';
const localNewest = (JSON.parse(readFileSync(join(ROOT, 'public', 'changelog.json'), 'utf-8')) as { entries: any[] }).entries[0];
const NEW_ENTRY = { date: '2026-10-01', kind: 'feature', title: { en: `Stub entry only ${newer} has`, fi: 'Vain uudessa' }, body: 'Written by the E2E stub.' };

const stub = { latest: newer, fail: false, hits: 0 };
const server: Server = createServer((req, res) => {
    stub.hits++;
    const send = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (stub.fail) return send(500, { error: 'stub down' });
    const url = req.url ?? '';
    if (url === '/aimeat/latest') return send(200, { name: 'aimeat', version: stub.latest, engines: { node: '>=99.1.0' } });
    if (url.startsWith('/-/v1/search')) return send(200, { objects: [{ package: { name: 'aimeat', version: stub.latest, date: RELEASED } }] });
    if (url === '/aimeat') return send(200, { time: { [stub.latest]: RELEASED } });
    if (url === `/aimeat@${stub.latest}/dist/public/changelog.json`) return send(200, { entries: [NEW_ENTRY, localNewest] });
    return send(404, { error: 'not here' });
});
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
const SOURCE = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

console.log('\n=== AIMEAT Node Update Check E2E ===\n');

const stamp = Date.now();
let opToken = '';
let otherToken = '';
const setConfig = (path: string, value: unknown) => json('/v1/admin/config', {
    method: 'PUT', headers: auth(opToken), body: JSON.stringify({ changes: [{ path, value }] }),
});

await test('Setup: an operator, a second owner who is not one, and the node pointed at the stub', async () => {
    opToken = await ownerToken(`nuop${stamp}`);
    otherToken = await ownerToken(`nuother${stamp}`);
    const r = await setConfig('node.update_check_source', SOURCE);
    assert(r.status === 200, `set source: ${r.status} ${short(r.body)}`);
});

await test('Without a session the check answers 401', async () => {
    const r = await json('/v1/admin/node-update');
    assert(r.status === 401, `expected 401, got ${r.status}`);
});

await test('An owner who is not an operator gets 403 and the registry is not asked', async () => {
    const before = stub.hits;
    const r = await json('/v1/admin/node-update?refresh=true', { headers: auth(otherToken) });
    assert(r.status === 403, `expected 403, got ${r.status}`);
    assert(stub.hits === before, `the registry was asked ${stub.hits - before} time(s) for a refused caller`);
});

await test('A newer version: the version, the date, only what is new, and the prompt', async () => {
    const r = await json('/v1/admin/node-update?refresh=true', { headers: auth(opToken) });
    assert(r.status === 200, `status ${r.status}: ${short(r.body.error)}`);
    const d = r.body.data;
    assert(d.enabled === true, `enabled: ${d.enabled}`);
    assert(d.current === current, `current ${d.current}, the node under test runs ${current} (package.json ${packageVersion})`);
    assert(d.latest === newer && d.updateAvailable === true, `latest ${d.latest}, updateAvailable ${d.updateAvailable}`);
    assert(d.releasedAt === RELEASED, `releasedAt: ${d.releasedAt}`);
    assert(Array.isArray(d.whatsNew) && d.whatsNew.length === 1, `whatsNew should hold only the new entry: ${short(d.whatsNew)}`);
    assert(d.whatsNew[0].title.en === NEW_ENTRY.title.en, `whatsNew[0]: ${short(d.whatsNew[0])}`);
    assert(d.error === null, `error: ${d.error}`);
    assert(['npm', 'npx', 'source', 'docker', 'desktop', 'unknown'].includes(d.install?.method), `install.method: ${d.install?.method}`);
    assert(d.setting === 'node.update_check', `setting: ${d.setting}`);
    assert(typeof d.prompt === 'string' && d.prompt.includes(`from version ${current} to ${newer}`), 'the prompt names both versions');
    assert(d.prompt.includes('/v1/build') && d.prompt.includes('aimeat_admin_node_update'), 'the prompt says how to check the result, with and without MCP');
});

await test('GET /v1/build and GET /v1/health say which code runs: the commit, and when the process started', async () => {
    // "Is the fix deployed" is read from here. Until 2026-10-11 /v1/build gave the restart time
    // only, and a live proof failed twice on inferring the commit from it.
    const b = await json('/v1/build');
    assert(b.status === 200 && typeof b.body.build === 'string' && b.body.data?.version === current, `build ${b.status}: ${short(b.body)}`);
    assert(new Date(parseInt(b.body.build, 36)).toISOString() === b.body.started_at, `started_at ${b.body.started_at} is the build id as a time`);
    assert(Date.now() - Date.parse(b.body.started_at) < 60 * 60_000, `started within the hour: ${b.body.started_at}`);
    // From source in a checkout the commit is the checkout's HEAD (commit_source git, state source,
    // no dirty flag). The nightly sweep starts every node from dist/ (AIMEAT_E2E_NODE_ENTRY=dist,
    // helpers/node-entry.ts), and there the commit is the build stamp's, the build is fresh, and the
    // stamp says whether the tree was dirty. This assertion took only the first, so every nightly
    // sweep was red here from 2026-10-11 (issues #19 and #20).
    const fromDist = process.env[NODE_ENTRY_ENV] === 'dist';
    const want = fromDist ? { source: 'stamp', state: 'fresh' } : { source: 'git', state: 'source' };
    assert(/^[0-9a-f]{40}$/.test(b.body.commit ?? ''), `commit: ${b.body.commit}`);
    assert(b.body.commit_source === want.source && b.body.state === want.state && (fromDist ? typeof b.body.dirty === 'boolean' : b.body.dirty === null),
        `${fromDist ? 'from dist' : 'from source'}: source ${b.body.commit_source}, state ${b.body.state}, dirty ${b.body.dirty}`);
    const h = await json('/v1/health');
    const hb = h.body?.data?.build;
    assert(h.status === 200 && hb?.commit === b.body.commit && hb?.version === current && hb?.state === want.state, `health build: ${short(hb)}`);
});

await test('The same version on npm: no update and no prompt', async () => {
    stub.latest = current;
    const r = await json('/v1/admin/node-update?refresh=true', { headers: auth(opToken) });
    stub.latest = newer;
    assert(r.status === 200, `status ${r.status}`);
    assert(r.body.data.updateAvailable === false && r.body.data.latest === current, `data: ${short(r.body.data)}`);
    assert(r.body.data.prompt === null && r.body.data.whatsNew === null, `prompt/whatsNew should be null: ${short(r.body.data)}`);
});

await test('The registry failing: 200 with the reason, and no notice', async () => {
    stub.fail = true;
    const r = await json('/v1/admin/node-update?refresh=true', { headers: auth(opToken) });
    stub.fail = false;
    assert(r.status === 200, `status ${r.status}`);
    assert(r.body.data.updateAvailable === false, `updateAvailable: ${r.body.data.updateAvailable}`);
    assert(typeof r.body.data.error === 'string' && r.body.data.error.length > 0, `error: ${r.body.data.error}`);
});

await test('Switched off: enabled false, and the registry is not asked even with refresh', async () => {
    const off = await setConfig('node.update_check', false);
    assert(off.status === 200, `switch off: ${off.status} ${short(off.body)}`);
    const before = stub.hits;
    const r = await json('/v1/admin/node-update?refresh=true', { headers: auth(opToken) });
    assert(r.status === 200, `status ${r.status}`);
    assert(r.body.data.enabled === false && r.body.data.updateAvailable === false, `data: ${short(r.body.data)}`);
    assert(stub.hits === before, `the registry was asked ${stub.hits - before} time(s) with the check off`);
});

await test('Cleanup: both settings back to their defaults', async () => {
    for (const path of ['node.update_check', 'node.update_check_source']) {
        const r = await json(`/v1/admin/config/${encodeURIComponent(path)}`, { method: 'DELETE', headers: auth(opToken) });
        assert(r.status === 200, `reset ${path}: ${r.status} ${short(r.body)}`);
    }
});

// ── Two nodes: the one the others ask, and an installed one ──

let central: NodeProcess | undefined;
let installed: NodeProcess | undefined;
let silent: NodeProcess | undefined;
const asOperator = (n: NodeProcess, path: string, init: RequestInit = {}) => n.json(path, { ...init, headers: auth(n.operator.token) });
const until = async (what: string, ask: () => Promise<boolean>) => {
    for (let i = 0; i < 60; i++) { if (await ask()) return; await new Promise(r => setTimeout(r, 500)); }
    throw new Error(`not within 30 s: ${what}`);
};
const reportsToday = async (): Promise<number> => (await asOperator(central!, '/v1/admin/installations')).body.data.days.at(-1)?.reports ?? 0;

try {
    const centralPort = suitePort(31600, BASE);
    const centralUrl = `http://localhost:${centralPort}`;
    await test('The node others ask: it reads the registry, and answers the newest version and its own to anybody', async () => {
        central = await startNodeProcess({ port: centralPort, nodeId: `central-${stamp}`, operatorName: `cop${stamp}`, env: {
            AIMEAT_UPDATE_CHECK_NODE: centralUrl, AIMEAT_UPDATE_CHECK_SOURCE: SOURCE,
            AIMEAT_RELEASE_ADVICE: JSON.stringify([{ below: newer, text: { en: 'Take the new one.', fi: 'Ota uusi.' } }, { below: '1.0.0', text: { en: 'Not for this one.' } }]),
        } });
        const r = await central.json('/v1/releases/latest');
        assert(r.status === 200 && r.body.data.published?.version === newer && r.body.data.published.released_at === RELEASED, `latest: ${r.status} ${short(r.body)}`);
        assert(r.body.data.running?.version === current && !('changelog' in r.body.data), `running: ${short(r.body.data)}`);
        const before = stub.hits;
        const log = await central.json('/v1/releases/latest?include=changelog');
        assert(log.body.data.changelog?.[0]?.title?.en === NEW_ENTRY.title.en, `changelog: ${short(log.body.data.changelog)}`);
        for (let i = 0; i < 5; i++) await central.json('/v1/releases/latest?include=changelog');
        assert(stub.hits <= before + 1, `seven requests from strangers made ${stub.hits - before} registry reads`);
    });

    await test('An installed node asks at start by itself, is counted once, and its operator sees the answer and what was told', async () => {
        const port = suitePort(31700, BASE);
        installed = await startNodeProcess({ port, nodeId: `installed-${stamp}`, operatorName: `iop${stamp}`, env: {
            // A test node tells nobody about itself, and this one is to be counted as an installation.
            AIMEAT_TEST_MODE: 'false', AIMEAT_UPDATE_CHECK_NODE: centralUrl, AIMEAT_UPDATE_CHECK_SOURCE: '',
        } });
        await until('the report of the start reaches the other node', async () => await reportsToday() === 1);
        const hits = stub.hits;
        const d = (await asOperator(installed, '/v1/admin/node-update')).body.data;
        assert(d.latest === newer && d.updateAvailable === true && d.releasedAt === RELEASED, `status: ${short(d)}`);
        assert(d.source === centralUrl && d.sourceRunning === current, `source ${d.source}, which runs ${d.sourceRunning}`);
        assert(d.whatsNew?.length === 1 && d.whatsNew[0].title.en === NEW_ENTRY.title.en, `whatsNew: ${short(d.whatsNew)}`);
        assert(d.recommended?.needs_node_js === 99 && d.recommended.notes.length === 1 && d.recommended.notes[0].fi === 'Ota uusi.', `recommended: ${short(d.recommended)}`);
        assert(d.report.level === 'usage' && d.report.to === centralUrl && d.report.last.report.version === current && !!d.report.last.report.use, `report: ${short(d.report)}`);
        assert(!JSON.stringify(d.report.last.report).includes(String(stamp)), `the report names the node or a person: ${short(d.report.last.report)}`);
        assert(stub.hits === hits, 'reading the status asked the registry again');
    });

    await test('A restart on the same day asks again and is not counted again', async () => {
        await restartNodeProcess(installed!);
        await until('the check of the restart', async () => (await asOperator(installed!, '/v1/admin/node-update')).body.data.checkedAt !== null);
        await new Promise(r => setTimeout(r, 1500));
        assert(await reportsToday() === 1, `reports today: ${await reportsToday()}`);
    });

    await test('A report without a version is refused, the counts are the operator\'s only, and a wrong period is refused', async () => {
        const post = (body: unknown) => central!.json('/v1/releases/check', { method: 'POST', body: JSON.stringify(body) });
        assert((await post({ first: ['day'] })).status === 400, 'a report without a version');
        assert((await post({ version: '1.0.0 && x', first: ['day'] })).status === 400, 'a version that is not one');
        assert((await central!.json('/v1/admin/installations')).status === 401, 'without a session');
        assert((await asOperator(central!, '/v1/admin/installations?from=2026-01-01')).status === 400, 'half a period');
        const other = await registerOwner(central!.baseUrl, `cother${stamp}`);
        assert((await central!.json('/v1/admin/installations', { headers: auth(other.token) })).status === 403, 'an owner who is not the operator');
        assert(await reportsToday() === 1, 'the refused reports changed the counts');
    });

    await test('A node started with a report level it does not know asks, tells nothing, and lists the setting on the Security page', async () => {
        silent = await startNodeProcess({ port: suitePort(31800, BASE), nodeId: `silent-${stamp}`, operatorName: `sop${stamp}`, env: {
            AIMEAT_TEST_MODE: 'false', AIMEAT_UPDATE_CHECK_NODE: centralUrl, AIMEAT_UPDATE_CHECK_SOURCE: '', AIMEAT_UPDATE_CHECK_REPORT: 'false',
        } });
        await until('the check of the start', async () => (await asOperator(silent!, '/v1/admin/node-update')).body.data.checkedAt !== null);
        const d = (await asOperator(silent, '/v1/admin/node-update')).body.data;
        assert(d.latest === newer && d.updateAvailable === true, `the check itself: ${short(d)}`);
        assert(d.report.level === 'off' && d.report.to === null && d.report.last === null, `report: ${short(d.report)}`);
        assert(await reportsToday() === 1, `reports today: ${await reportsToday()}`);
        await until('the incident of the setting', async () =>
            JSON.stringify((await asOperator(silent!, '/v1/admin/security/incidents')).body).includes('AIMEAT_UPDATE_CHECK_REPORT'));
    });

    await test('A node whose reports are refused as too many still learns of the new version', async () => {
        // Each "check again" sends one report; the other node takes 60 an hour from one address.
        let d: any;
        for (let i = 0; i < 62; i++) d = (await asOperator(installed!, '/v1/admin/node-update?refresh=true')).body.data;
        assert(d.report.to === centralUrl, `the node still reports: ${short(d.report)}`);
        assert(d.recommended === null, `the last report was taken, so the limit was not reached: ${short(d.recommended)}`);
        assert(d.error === null && d.latest === newer && d.updateAvailable === true && d.sourceRunning === current, `status: ${short(d)}`);
    });

    await test('With the report off, the installed node asks and tells nothing', async () => {
        const set = await asOperator(installed!, '/v1/admin/config', { method: 'PUT', body: JSON.stringify({ changes: [{ path: 'node.update_check_report', value: 'off' }] }) });
        assert(set.status === 200, `set: ${set.status} ${short(set.body)}`);
        const d = (await asOperator(installed!, '/v1/admin/node-update?refresh=true')).body.data;
        assert(d.latest === newer && d.report.level === 'off' && d.report.to === null && d.recommended === null, `status: ${short(d)}`);
    });
} finally {
    await stopNodeProcess(silent);
    await stopNodeProcess(installed);
    await stopNodeProcess(central);
}

await new Promise<void>(resolve => server.close(() => resolve()));
finish();
