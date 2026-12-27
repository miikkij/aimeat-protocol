/**
 * @file test/unit/extension-files-shared-write.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description ctx.files.write stores through the shared file write (services/stored-files/write.ts
 *   writeStorageFile), so a file an extension writes meets every step an upload of the same file meets
 *   (security review portion 26, FY3; coherence review C4).
 *
 *   Each step the sandbox write skipped, with its harm:
 *   - the file listeners: the content intake never inspected the file and a data product that runs when
 *     that file changes never ran;
 *   - the `files` and `memory` change events: an open Files view did not show the file until a reload;
 *   - the MCP resource notifications: an AI session that follows the account's stored files was not told;
 *   - the data counts: the file was missing from the account's data counts;
 *   - the hold on new bytes for a file that is public already: an agent whose publishing the owner is
 *     asked about replaced a public file's content through an extension, which an upload holds for the
 *     owner.
 *
 *   Uses kept: the shared anonymous agent still writes under the extension's own `ext/{name}/` prefix,
 *   and the shared write still refuses it every other key outside `anonymous/`; the owner's own public
 *   write is stored public at once; a write at level 'owner' stays at 'owner'.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-files-shared-write.test.ts
 * @version-history
 *   2026-12-18 — Initial (security review portion 26, FY3).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { makeExtensionFiles } from '../../src/services/extension/internal/files.js';
import { writeStorageFile, addStorageFileListener } from '../../src/services/stored-files/write.js';
import { onChangeEvent, offChangeEvent, type ChangeEvent } from '../../src/services/event-bus.js';
import { initDataCounts, flushDataCounts, resetDataCounts } from '../../src/services/value/data-buffer.js';
import { invokingActor } from '../../src/services/publish-requests/actors.js';
import { resourceEvents } from '../../src/services/resource-events.js';
import { setRegulatedSource, type RegulatedFact } from '../../src/services/classification/regulated-gate.js';
import { loadConfig } from '../../src/config.js';
import type { AimeatConfig } from '../../src/config.js';

let storage: SqliteStorage;
let config: AimeatConfig;
const alice = () => `alice@${config.nodeId}`;
const bot = () => `bot#alice@${config.nodeId}`;
const anon = () => `visitor#anonymous@${config.nodeId}`;

async function account(): Promise<void> {
    const at = new Date().toISOString();
    await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: at });
    await storage.createGHII({ ghii: alice(), username: 'alice', nodeId: config.nodeId, ownerName: 'alice', displayName: 'alice',
        verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
}

const ownerActor = () => invokingActor(storage as never, config.nodeId, { gaii: alice(), owner: 'alice', kind: 'owner', roles: ['owner'], scopes: [] });
const agentActor = () => invokingActor(storage as never, config.nodeId, { gaii: bot(), owner: 'alice', kind: 'agent', roles: ['agent'], scopes: ['storage:write', 'ext:invoke'] });

const files = (callerGaii: string, publishers?: ReturnType<typeof ownerActor>[]) => makeExtensionFiles({
    config, storage: storage as never, callerGaii, callerOwner: 'alice', extName: 'maker', ...(publishers ? { publishers } : {}),
});
const b64 = (text: string) => Buffer.from(text).toString('base64');

beforeEach(async () => {
    config = { ...loadConfig().config, publishGate: 'agents' };
    storage = new SqliteStorage(':memory:');
    await account();
});
afterEach(() => storage.close());

describe('a file an extension writes meets what an upload meets', () => {
    it('tells the file listeners, which the content intake and the data products that run on a change hear', async () => {
        const heard: string[] = [];
        addStorageFileListener((_d, owner, key) => { if (owner === alice()) heard.push(key); });
        await files(alice()).write('report.csv', b64('a,b\n1,2\n'), { mime: 'text/csv' });
        expect(heard).toEqual(['ext/maker/report.csv']);
    });

    it('announces the change on the files and memory streams', async () => {
        const domains: string[] = [];
        const listen = (evt: ChangeEvent) => { if (evt.ownerGaii === alice()) domains.push(evt.domain); };
        onChangeEvent(listen);
        try {
            await files(alice()).write('note.txt', b64('hello'), { mime: 'text/plain' });
        } finally {
            offChangeEvent(listen);
        }
        expect(domains.sort()).toEqual(['files', 'memory']);
    });

    it('tells the MCP sessions that follow the account\'s stored files', async () => {
        const uris: string[] = [];
        const lists: string[] = [];
        const updated = (e: { agentGaii: string; uri: string }) => { if (e.agentGaii === alice()) uris.push(e.uri); };
        const listed = (e: { agentGaii: string }) => { if (e.agentGaii === alice()) lists.push(e.agentGaii); };
        resourceEvents.on('resource:updated', updated);
        resourceEvents.on('resource:listChanged', listed);
        try {
            await files(alice()).write('chart.svg', b64('<svg/>'), { mime: 'image/svg+xml' });
        } finally {
            resourceEvents.off('resource:updated', updated);
            resourceEvents.off('resource:listChanged', listed);
        }
        expect(uris).toEqual([`aimeat://storage/${encodeURIComponent('ext/maker/chart.svg')}`]);
        expect(lists).toHaveLength(1);
    });

    it('counts in the account\'s data counts', async () => {
        resetDataCounts();
        initDataCounts(storage as never, 3_600_000);
        await files(alice()).write('counted.bin', b64('x'.repeat(2048)));
        await flushDataCounts();
        const sums = await storage.sumDataDaily({ ownerGhii: alice() }, ['kind']);
        expect(sums.find(s => s.kind === 'file')?.count).toBe(1);
    });

    it('holds new bytes for a public file, written for an agent whose publishing the owner is asked about', async () => {
        const first = await files(alice(), [ownerActor()]).write('page.html', b64('<p>one</p>'), { mime: 'text/html', visibility: 'public' });
        expect(first.visibility).toBe('public');
        const second = await files(alice(), [agentActor()]).write('page.html', b64('<p>two</p>'), { mime: 'text/html', visibility: 'public' });
        expect(second.publishRequest).toBeDefined();
        // The public file keeps its content until the owner approves; a read-back shows the first bytes.
        const stored = await storage.getStorageFile(alice(), 'ext/maker/page.html');
        expect(stored?.visibility).toBe('public');
        expect(stored?.data.toString()).toBe('<p>one</p>');
    });
});

describe('a file an extension reads meets what a file read meets', () => {
    // A stub source of regulated data domains, as test/unit/regulated-gate-paths.test.ts uses.
    let mode: RegulatedFact['mode'] = 'protect';
    const KEY = 'records/patients.txt';
    beforeEach(async () => {
        mode = 'protect';
        setRegulatedSource(async (_d, targets) => targets.map(t => (t && t.key === KEY
            ? { domains: ['health'], mode, registers: ['reg-1'], container: `memory\u0000${alice()}` }
            : null)));
        await storage.createStorageFile({ key: KEY, ownerGaii: alice(), visibility: 'public', mimeType: 'text/plain',
            size: 33, data: Buffer.from('Call maija@example.com tomorrow.'), createdAt: new Date().toISOString() });
    });
    afterEach(() => setRegulatedSource(null));

    const readAs = (gaii: string, roles: string[]) => makeExtensionFiles({
        config, storage: storage as never, callerGaii: gaii, callerOwner: 'alice', callerRoles: roles, callerScopes: ['storage:read'], extName: 'maker',
    }).read(`${alice()}/${KEY}`);

    it('holds back from an outside AI reader the bytes of a file whose domain protects its details', async () => {
        // The bytes are served as they are, so nothing replaces the details: GET /v1/memory/files/:key
        // holds such a file back from an outside AI reader (storedFileShownTo, whole).
        await expect(readAs(bot(), ['agent'])).rejects.toThrow(/classified/);
        mode = 'drop';
        await expect(readAs(bot(), ['agent'])).rejects.toThrow(/classified/);
    });

    it('the person reads it whole, and the agent reads it in a notify domain and with no domain', async () => {
        const own = await readAs(alice(), ['owner']);
        expect(Buffer.from(own!.base64, 'base64').toString()).toBe('Call maija@example.com tomorrow.');
        mode = 'notify';
        expect(Buffer.from((await readAs(bot(), ['agent']))!.base64, 'base64').toString()).toBe('Call maija@example.com tomorrow.');
        setRegulatedSource(async (_d, targets) => targets.map(() => null));
        expect((await readAs(bot(), ['agent']))!.size).toBe(33);
    });
});

describe('uses kept', () => {
    it('the shared anonymous agent writes under the extension\'s own prefix, and nowhere else outside anonymous/', async () => {
        const out = await files(anon()).write('scratch.txt', b64('visitor data'), { mime: 'text/plain' });
        expect(out.key).toBe('ext/maker/scratch.txt');
        const stored = await storage.getStorageFile(anon(), 'ext/maker/scratch.txt');
        expect(stored?.data.toString()).toBe('visitor data');

        const deps = { storage: storage as never, config };
        const plain = await writeStorageFile(deps, anon(), { key: 'ext/maker/other.txt', data: Buffer.from('x') });
        expect(plain).toMatchObject({ ok: false, status: 403, code: 'FORBIDDEN' });
        const foreign = await writeStorageFile(deps, anon(), { key: 'ext/other/x.txt', data: Buffer.from('x'), extension: 'maker' });
        expect(foreign).toMatchObject({ ok: false, status: 403, code: 'FORBIDDEN' });
        expect(await storage.getStorageFile(anon(), 'ext/maker/other.txt')).toBeNull();
        expect(await storage.getStorageFile(anon(), 'ext/other/x.txt')).toBeNull();
    });

    it('the owner\'s own public write is stored public, and a new public write by the agent asks the owner', async () => {
        const own = await files(alice(), [ownerActor()]).write('pic.png', b64('png'), { mime: 'image/png', visibility: 'public' });
        expect(own.visibility).toBe('public');
        expect(own.publishRequest).toBeUndefined();
        const asked = await files(alice(), [agentActor()]).write('new.png', b64('png2'), { mime: 'image/png', visibility: 'public' });
        expect(asked.visibility).toBe('private');
        expect(asked.publishRequest).toBeDefined();
        expect((await storage.getStorageFile(alice(), 'ext/maker/new.png'))?.visibility).toBe('private');
    });

    it('a write at level owner stays at owner, with the agent as the publisher', async () => {
        const out = await files(alice(), [agentActor()]).write('icon.png', b64('icon'), { mime: 'image/png', visibility: 'owner' });
        expect(out.visibility).toBe('owner');
        expect((await storage.getStorageFile(alice(), 'ext/maker/icon.png'))?.visibility).toBe('owner');
    });
});
