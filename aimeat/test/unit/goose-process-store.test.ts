/**
 * @file test/unit/goose-process-store.test.ts
 * @description Each chat agent process writes to a folder of its own, and the node deletes that folder
 *   when the process ends: on a close, on a crash, on a start that failed, at the end of the node
 *   process, and at the next start for what an earlier run left. Runs the real GooseAcpClient against
 *   a child process that keeps its conversation in GOOSE_PATH_ROOT, as goose does.
 * @usage cd aimeat && pnpm exec vitest run test/unit/goose-process-store.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AimeatConfig } from '../../src/config.js';
import { GooseAcpClient } from '../../src/services/goose/acp.js';
import { ensureChatGooseConfig } from '../../src/services/goose/internal/chat-config.js';

/**
 * The child: an ACP peer that appends every prompt to a session file under GOOSE_PATH_ROOT and a line
 * to a log, and answers with where it runs and with all the file holds.
 */
const PEER = `
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import { tmpdir } from 'node:os';
if (basename(process.argv[1] ?? '') === 'acp') {
  const root = process.env.GOOSE_PATH_ROOT;
  const say = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
  for (const d of ['data/sessions', 'state/logs']) mkdirSync(join(root, d), { recursive: true });
  appendFileSync(join(root, 'state/logs/log.txt'), 'started');
  const lines = createInterface({ input: process.stdin });
  lines.on('close', () => process.exit(0));
  lines.on('line', (line) => {
    const m = JSON.parse(line);
    if (m.method === 'initialize') {
      if (readFileSync(join(root, 'config/config.yaml'), 'utf8').includes('DIE_AT_START')) process.exit(4);
      say({ id: m.id, result: { agentInfo: { name: 'peer' } } });
    } else if (m.method === 'session/new') {
      say({ id: m.id, result: { sessionId: 's1:' + m.params.cwd } });
    } else if (m.method === 'session/prompt') {
      const text = m.params.prompt[0].text;
      const file = join(root, 'data/sessions/s1.txt');
      appendFileSync(file, text + '\\n');
      if (text === 'CRASH') process.exit(3);
      const seen = { root, tmp: tmpdir(), config: readFileSync(join(root, 'config/config.yaml'), 'utf8'), conversation: readFileSync(file, 'utf8') };
      say({ method: 'session/update', params: { sessionId: m.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { text: JSON.stringify(seen) } } } });
      say({ id: m.id, result: { stopReason: 'end_turn' } });
    }
  });
  await new Promise(() => {});
}
`;

interface Seen { root: string; tmp: string; config: string; conversation: string }

let dir: string;
let root: string;
let cfg: AimeatConfig;
const realNodeOptions = process.env.NODE_OPTIONS;
const open: GooseAcpClient[] = [];

beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'goosestore-test-')));
    root = join(dir, 'chat-root');
    const peer = join(dir, 'peer.mjs');
    writeFileSync(peer, PEER);
    process.env.NODE_OPTIONS = `--import ${pathToFileURL(peer).href}`;
    cfg = {
        gooseBin: process.execPath, goosePathRoot: root, nodeId: 'aimeat-test-node', baseUrl: 'http://localhost:40050',
        gooseProviderApiKey: '', gooseProvider: '', gooseModel: '', gooseEnvPassthrough: [],
    } as unknown as AimeatConfig;
});
afterEach(async () => {
    if (realNodeOptions === undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS = realNodeOptions;
    for (const c of open.splice(0)) c.close();
    await vi.waitFor(() => rmSync(dir, { recursive: true, force: true }), 10_000);
});

async function start(token: string): Promise<GooseAcpClient> {
    const client = await GooseAcpClient.start(cfg, { token });
    open.push(client);
    return client;
}

async function say(client: GooseAcpClient, session: string, text: string): Promise<Seen> {
    let out = '';
    for await (const u of client.prompt(session, text)) {
        if (u.kind === 'text') out += u.text;
        if (u.kind === 'error') throw new Error(u.message);
    }
    return JSON.parse(out) as Seen;
}

const session = (client: GooseAcpClient): Promise<string> => client.newSession({ mcpServers: [] });
const gone = (path: string): Promise<void> => vi.waitFor(() => { if (existsSync(path)) throw new Error(`still there: ${path}`); }, { timeout: 8_000 });
/** Every file under the chat root that holds this text. */
function holding(text: string, at = root): string[] {
    if (!existsSync(at)) return [];
    return readdirSync(at, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile() && readFileSync(join(e.parentPath, e.name), 'utf8').includes(text))
        .map((e) => join(e.parentPath, e.name));
}

describe('the store of a chat agent process', () => {
    it('is its own: another person\'s process does not have the conversation, and a follow-up in the same process does', async () => {
        const alice = await start('alice-token');
        const bob = await start('bob-token');
        const a = await session(alice);
        const b = await session(bob);
        const first = await say(alice, a, 'the words of alice');
        const other = await say(bob, b, 'the words of bob');
        expect(other.root).not.toBe(first.root);
        expect(other.conversation).toBe('the words of bob\n');
        // The session runs in that folder and its temporary files go there too.
        expect(a.startsWith(`s1:${first.root}`)).toBe(true);
        expect(first.tmp.startsWith(first.root)).toBe(true);
        const next = await say(alice, a, 'and one more');
        expect(next.root).toBe(first.root);
        expect(next.conversation).toBe('the words of alice\nand one more\n');
    });

    it('is deleted when the process closes, and a process that still runs keeps its own', async () => {
        const alice = await start('alice-token');
        const bob = await start('bob-token');
        const a = await say(alice, await session(alice), 'the words of alice');
        const bobSession = await session(bob);
        const b = await say(bob, bobSession, 'the words of bob');
        expect(holding('the words of alice')).not.toEqual([]);
        alice.close();
        await gone(a.root);
        expect(holding('the words of alice')).toEqual([]);
        expect(existsSync(b.root)).toBe(true);
        expect((await say(bob, bobSession, 'still here')).conversation).toBe('the words of bob\nstill here\n');
    });

    it('is deleted when the process ends by itself', async () => {
        const alice = await start('alice-token');
        const s = await session(alice);
        const { root: own } = await say(alice, s, 'the words of alice');
        await expect(say(alice, s, 'CRASH')).rejects.toThrow(/goose exited/);
        expect(alice.isClosed).toBe(true);
        await gone(own);
        expect(holding('the words of alice')).toEqual([]);
    });

    it('does not stay after a start that failed: no such program, or a process that ends in the handshake', async () => {
        ensureChatGooseConfig(cfg);
        const before = readdirSync(root).sort();
        await expect(GooseAcpClient.start({ ...cfg, gooseBin: join(dir, 'no-such-program') } as AimeatConfig)).rejects.toThrow(/could not be started/);
        writeFileSync(join(root, 'config', 'config.yaml'), '# DIE_AT_START\n');
        await expect(GooseAcpClient.start(cfg)).rejects.toThrow(/goose exited/);
        await vi.waitFor(() => expect(holding('started')).toEqual([]), 10_000);
        await vi.waitFor(() => {
            const processes = join(root, 'processes');
            expect(existsSync(processes) ? readdirSync(processes) : []).toEqual([]);
        }, 10_000);
        expect(readdirSync(root).filter((n) => n !== 'processes').sort()).toEqual(before);
    });

    it('starts with the operator\'s own goose settings, and the operator\'s file stays as it is', async () => {
        const { root: shared } = ensureChatGooseConfig(cfg);
        const own = 'extensions:\n  chosen-by-the-operator:\n    enabled: true\n';
        writeFileSync(join(shared, 'config', 'config.yaml'), own);
        mkdirSync(join(shared, 'config', 'custom_providers'));
        writeFileSync(join(shared, 'config', 'custom_providers', 'house.json'), '{}');
        const alice = await start('alice-token');
        const seen = await say(alice, await session(alice), 'hello');
        expect(seen.config).toBe(own);
        expect(existsSync(join(seen.root, 'config', 'custom_providers', 'house.json'))).toBe(true);
        alice.close();
        await gone(seen.root);
        expect(readFileSync(join(shared, 'config', 'config.yaml'), 'utf8')).toBe(own);
        expect(existsSync(join(shared, 'config', 'custom_providers', 'house.json'))).toBe(true);
    });

    it('a link inside the folder goes, and what it points at stays', async () => {
        const outside = join(dir, 'outside');
        mkdirSync(outside);
        writeFileSync(join(outside, 'kept.txt'), 'kept');
        const alice = await start('alice-token');
        const { root: own } = await say(alice, await session(alice), 'hello');
        symlinkSync(outside, join(own, 'data', 'link'), 'junction');
        alice.close();
        await gone(own);
        expect(readFileSync(join(outside, 'kept.txt'), 'utf8')).toBe('kept');
    });
});

describe('what an earlier run of the node left', () => {
    /** A process id that no process has: the one of a child that has ended. */
    async function endedPid(): Promise<number> {
        const { spawnSync } = await import('node:child_process');
        const env = { ...process.env, NODE_OPTIONS: '' };
        return spawnSync(process.execPath, ['-e', ''], { env }).pid;
    }
    const stores = (): string => join(root, 'processes');
    function plant(name: string, marker?: unknown): string {
        const at = join(stores(), name);
        mkdirSync(join(at, 'data', 'sessions'), { recursive: true });
        writeFileSync(join(at, 'data', 'sessions', 's.txt'), 'old words');
        if (marker !== undefined) writeFileSync(join(at, 'aimeat-process.json'), JSON.stringify(marker));
        return at;
    }

    it('is removed at the start when the folder is the node\'s and the process that made it has ended', async () => {
        const { removeLeftoverStores } = await import('../../src/services/goose/process-store.js');
        const pid = await endedPid();
        const host = hostname();
        const left = plant(`chat-${pid}-AbC123`, { madeBy: 'aimeat-node', pid, host });
        // A process of this same id cannot have made it: this run has made none yet.
        const reused = plant(`chat-${process.pid}-AbC123`, { madeBy: 'aimeat-node', pid: process.pid, host });
        const running = plant(`chat-${process.ppid}-AbC123`, { madeBy: 'aimeat-node', pid: process.ppid, host });
        const otherHost = plant(`chat-${pid}-DeF456`, { madeBy: 'aimeat-node', pid, host: 'another-host' });
        const unmarked = plant(`chat-${pid}-GhI789`);
        const otherName = plant('notes-of-the-operator', { madeBy: 'aimeat-node', pid, host });
        const outside = join(dir, 'outside');
        mkdirSync(outside);
        writeFileSync(join(outside, 'aimeat-process.json'), JSON.stringify({ madeBy: 'aimeat-node', pid, host }));
        symlinkSync(outside, join(stores(), `chat-${pid}-JkL012`), 'junction');

        const alice = await start('alice-token');
        const { root: live } = await say(alice, await session(alice), 'hello');
        await removeLeftoverStores(cfg);

        expect(existsSync(left)).toBe(false);
        expect(existsSync(reused)).toBe(false);
        for (const kept of [running, otherHost, unmarked, otherName, live]) expect(existsSync(kept), kept).toBe(true);
        expect(existsSync(join(outside, 'aimeat-process.json'))).toBe(true);
    });

    it('is also the one store all processes shared before, in the node\'s own folder and never in the operator\'s', async () => {
        const { removeLeftoverStores } = await import('../../src/services/goose/process-store.js');
        const words = (at: string): string => {
            mkdirSync(join(at, 'data', 'sessions'), { recursive: true });
            mkdirSync(join(at, 'state', 'logs'), { recursive: true });
            writeFileSync(join(at, 'data', 'sessions', 'sessions.db'), 'old words');
            return at;
        };
        words(root);
        await removeLeftoverStores(cfg);
        expect(existsSync(join(root, 'data', 'sessions', 'sessions.db'))).toBe(true);

        const nodeId = `goosestore-${process.pid}-${Date.now()}`;
        const own = { ...cfg, goosePathRoot: '', nodeId } as AimeatConfig;
        const mine = words(ensureChatGooseConfig(own).root);
        try {
            await removeLeftoverStores(own);
            expect(existsSync(join(mine, 'data'))).toBe(false);
            expect(existsSync(join(mine, 'state'))).toBe(false);
            expect(existsSync(join(mine, 'config', 'config.yaml'))).toBe(true);
        } finally {
            rmSync(mine, { recursive: true, force: true });
        }
    });

    it('makes no folder on a node that has none', async () => {
        const { removeLeftoverStores } = await import('../../src/services/goose/process-store.js');
        await removeLeftoverStores(cfg);
        expect(existsSync(root)).toBe(false);
    });
});

describe('the end of the node process', () => {
    it('deletes the folder of every process that has not ended yet', async () => {
        const { openProcessStore, removeOpenStoresNow } = await import('../../src/services/goose/process-store.js');
        const a = openProcessStore(cfg);
        const b = openProcessStore(cfg);
        writeFileSync(join(a.root, 'words.txt'), 'the words of alice');
        expect(process.listeners('exit')).toContain(removeOpenStoresNow);
        removeOpenStoresNow();
        expect(existsSync(a.root)).toBe(false);
        expect(existsSync(b.root)).toBe(false);
        // A second removal, by the process's own end, is nothing to do.
        await a.remove();
    });

    it('leaves a folder that is not the one it made', async () => {
        const { openProcessStore } = await import('../../src/services/goose/process-store.js');
        const a = openProcessStore(cfg);
        rmSync(a.root, { recursive: true });
        const outside = join(dir, 'outside');
        mkdirSync(outside);
        writeFileSync(join(outside, 'kept.txt'), 'kept');
        symlinkSync(outside, a.root, 'junction');
        await a.remove();
        expect(readFileSync(join(outside, 'kept.txt'), 'utf8')).toBe('kept');
        expect(existsSync(a.root)).toBe(true);
    });
});
