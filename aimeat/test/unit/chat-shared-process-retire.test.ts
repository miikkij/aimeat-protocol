/**
 * @file test/unit/chat-shared-process-retire.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shared goose process and deleted text (services/chat/session.ts endChatSession and
 *   retireSharedChatProcess), on a real store with an agent process that is a stand-in. On the shared
 *   key one process serves every person and keeps the goose session text of every conversation it ran
 *   in its folder until it ends (goose/process-store.ts). When a conversation that process ran is
 *   deleted, or an account whose conversations it ran is erased, the process ends after the turns in
 *   flight, and the next turn starts a new one; a conversation or an account it never ran leaves it
 *   running, and on the node route nothing changes (security review U5 decision 6, F-33a6bbc058).
 * @usage cd aimeat && pnpm exec vitest run test/unit/chat-shared-process-retire.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-26 — eraseOwner itself ends the shared process (owner/erasure.ts calls retireSharedChatProcess).
 *   v1.0.0 — 2026-12-26 — Initial (security review U5 decision 6, F-33a6bbc058).
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';

/** What the stand-in process does, set by each test, and every process it started. */
const goose = vi.hoisted(() => ({
    hold: null as null | Promise<void>,
    prompts: [] as string[],
    sessions: 0,
    clients: [] as Array<{ isClosed: boolean }>,
}));

vi.mock('../../src/services/goose/acp.js', async (importOriginal) => {
    const real = await importOriginal<typeof import('../../src/services/goose/acp.js')>();
    class FakeClient {
        isClosed = false;
        static async start(): Promise<FakeClient> { const c = new FakeClient(); goose.clients.push(c); return c; }
        async newSession(): Promise<string> { goose.sessions++; return `s-${goose.sessions}`; }
        async *prompt(_session: string, text: string): AsyncGenerator<unknown> {
            goose.prompts.push(text);
            if (goose.hold) await goose.hold;
            yield { kind: 'text', text: 'Hello.' };
            yield { kind: 'done', stopReason: 'end_turn' };
        }
        async cancel(): Promise<void> { /* the stand-in has nothing to cancel */ }
        close(): void { this.isClosed = true; }
    }
    return { ...real, GooseAcpClient: FakeClient };
});

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { loadCatalog } from '../../src/services/ai/catalog/store.js';
import { runChatTurn, shutdownChat, endChatSession, retireSharedChatProcess } from '../../src/services/chat/session.js';
import { noteChatAgentUp } from '../../src/services/chat/internal/agent-health.js';
import { createThread, deleteThread } from '../../src/services/chat/threads.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { generateKeyPair } from '../../src/auth/keypair.js';

const NODE = 'aimeat-local-001-dev';
const ghiiOf = (name: string): string => `${name}@${NODE}`;
type Update = Record<string, unknown>;

const config = (over: Record<string, unknown> = {}): AimeatConfig => ({
    ...loadConfig().config,
    openrouterInstanceKey: 'sk-node-never-sent', chatFreeAllowanceUsd: 1, aiNodeKeyWhenSpent: 'refuse',
    modelFreeFallback: 'openrouter/free', nodeId: NODE, baseUrl: 'http://localhost:40050',
    chatMaxLiveThreads: 50, maxAgentScopes: [], agentJwtTtlSeconds: 3600,
    gooseBin: 'a-stand-in', goosePathRoot: '', gooseProviderApiKey: '', ...over,
} as unknown as AimeatConfig);

let storage: Storage;
let cfg: AimeatConfig;

async function person(name: string): Promise<void> {
    const now = new Date().toISOString();
    await storage.createGHII({
        username: name, nodeId: NODE, ghii: ghiiOf(name), displayName: name,
        verificationLevel: 0, ownerName: name, createdAt: now, updatedAt: now, totpEnabled: false,
    });
}

async function collect(gen: AsyncGenerator<unknown>): Promise<Update[]> {
    const out: Update[] = [];
    for await (const u of gen) out.push(u as Update);
    return out;
}

const say = (name: string, threadId: string, text: string) =>
    collect(runChatTurn({ storage, config: cfg }, name, threadId, text, undefined, [], { locale: 'en' }));

/** The conversation is deleted as DELETE /v1/chat/threads/:id deletes it. */
async function remove(name: string, threadId: string): Promise<void> {
    await deleteThread(storage, ghiiOf(name), threadId);
    await endChatSession({ storage, config: cfg }, ghiiOf(name), threadId);
}

beforeAll(async () => {
    const kp = await generateKeyPair();
    await initNodeKeys(kp.publicKey, kp.privateKey);
});
beforeEach(async () => {
    Object.assign(goose, { hold: null, prompts: [], sessions: 0, clients: [] });
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    cfg = config({ gooseProviderApiKey: 'k' });
    await person('alice');
    await person('bob');
    await loadCatalog(storage, cfg);
    noteChatAgentUp(cfg);
});
afterEach(() => {
    shutdownChat();
    vi.restoreAllMocks();
    (storage as unknown as SqliteStorage).close();
});

describe('a deleted conversation on the shared key', () => {
    it('ends the shared process after the turn in flight, and the next turn starts a new one', async () => {
        const a = await createThread(storage, cfg, ghiiOf('alice'));
        const b = await createThread(storage, cfg, ghiiOf('bob'));
        expect((await say('alice', a.id, 'hello')).at(-1)).toMatchObject({ kind: 'done' });
        expect(goose.clients).toHaveLength(1);
        const shared = goose.clients[0]!;

        // bob's turn is in flight on the same process when alice deletes her conversation.
        let release: () => void = () => undefined;
        goose.hold = new Promise<void>((r) => { release = r; });
        const bobs = say('bob', b.id, 'hi');
        await vi.waitFor(() => expect(goose.prompts).toHaveLength(2));
        await remove('alice', a.id);
        expect(shared.isClosed).toBe(false);
        release();
        expect((await bobs).at(-1)).toMatchObject({ kind: 'done' });
        expect(shared.isClosed).toBe(true);

        goose.hold = null;
        expect((await say('bob', b.id, 'again')).at(-1)).toMatchObject({ kind: 'done' });
        expect(goose.clients).toHaveLength(2);
        expect(goose.clients[1]!.isClosed).toBe(false);
    });

    it('a conversation the process never ran leaves it running', async () => {
        const a = await createThread(storage, cfg, ghiiOf('alice'));
        const empty = await createThread(storage, cfg, ghiiOf('bob'));
        await say('alice', a.id, 'hello');
        await remove('bob', empty.id);
        expect(goose.clients).toHaveLength(1);
        expect(goose.clients[0]!.isClosed).toBe(false);
        await say('alice', a.id, 'again');
        expect(goose.clients).toHaveLength(1);
    });
});

describe('an erased account on the shared key (owner/erasure.ts step chat_tool_copy)', () => {
    it('ends the shared process when it ran the account\'s conversations, and not when it ran none', async () => {
        const a = await createThread(storage, cfg, ghiiOf('alice'));
        await say('alice', a.id, 'hello');
        expect(retireSharedChatProcess(ghiiOf('bob'))).toBe(false);
        expect(goose.clients[0]!.isClosed).toBe(false);
        expect(retireSharedChatProcess(ghiiOf('alice'))).toBe(true);
        expect(goose.clients[0]!.isClosed).toBe(true);
        await say('alice', a.id, 'again');
        expect(goose.clients).toHaveLength(2);
    });

    it('eraseOwner ends the shared process that ran the account, and bob\'s next turn starts a new one', async () => {
        const a = await createThread(storage, cfg, ghiiOf('alice'));
        const b = await createThread(storage, cfg, ghiiOf('bob'));
        await say('alice', a.id, 'hello');
        await say('bob', b.id, 'hi');
        expect(goose.clients).toHaveLength(1);
        await eraseOwner(storage, NODE, 'alice', cfg);
        expect(goose.clients[0]!.isClosed).toBe(true);
        expect((await say('bob', b.id, 'again')).at(-1)).toMatchObject({ kind: 'done' });
        expect(goose.clients).toHaveLength(2);
    });
});

describe('the node route', () => {
    it('a person\'s own process is not ended by a delete, as before', async () => {
        cfg = config();
        noteChatAgentUp(cfg);
        const a = await createThread(storage, cfg, ghiiOf('alice'));
        const b = await createThread(storage, cfg, ghiiOf('alice'));
        await say('alice', a.id, 'hello');
        await say('alice', b.id, 'hello');
        await remove('alice', a.id);
        expect(retireSharedChatProcess(ghiiOf('alice'))).toBe(false);
        expect(goose.clients).toHaveLength(1);
        expect(goose.clients[0]!.isClosed).toBe(false);
    });
});
