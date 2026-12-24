/**
 * @file test/unit/chat-turns.test.ts
 * @description One turn per conversation, how a new message follows a stopped one, and the limits asked
 *   before a turn starts (security review portion 42, F-3e156d3403, F-9a53dc25c2, F-5572626f9b).
 * @usage cd aimeat && pnpm vitest run test/unit/chat-turns.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-23 — Stop while the next message waits (change prover of portion 42).
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { beginTurn, stopTurn, turnIsRunning } from '../../src/services/chat/turns.js';
import { messageRefusal, newConversationRefusal, turnRateRefusal } from '../../src/services/chat/limits.js';

const ALICE = 'alice@node-test';
const BOB = 'bob@node-test';

describe('Stop while the next message waits for the stopped turn', () => {
    it('stops the waiting message too, and the one after it runs', async () => {
        const first = (await beginTurn(ALICE, 'w1'))!;
        expect(stopTurn(ALICE, 'w1')).toBe(true);
        const waiting = beginTurn(ALICE, 'w1');
        await new Promise((r) => setTimeout(r, 10));
        expect(stopTurn(ALICE, 'w1')).toBe(true);
        first.end();
        const second = (await waiting)!;
        expect(second.signal.aborted).toBe(true);
        second.end();
        const third = (await beginTurn(ALICE, 'w1'))!;
        expect(third.signal.aborted).toBe(false);
        third.end();
        expect(stopTurn(ALICE, 'w1')).toBe(false);
    });
});

describe('the turns of a conversation', () => {
    it('are one at a time, and another conversation and another person are not held up', async () => {
        const first = (await beginTurn(ALICE, 't1'))!;
        expect(await beginTurn(ALICE, 't1')).toBeNull();
        const other = (await beginTurn(ALICE, 't2'))!;
        const theirs = (await beginTurn(BOB, 't1'))!;
        expect(turnIsRunning(ALICE, 't1')).toBe(true);
        for (const t of [first, other, theirs]) t.end();
        expect(turnIsRunning(ALICE, 't1')).toBe(false);
        const next = await beginTurn(ALICE, 't1');
        expect(next).not.toBeNull();
        next?.end();
    });

    it('a message sent after Stop waits for the stopped turn to end, and then runs', async () => {
        const first = (await beginTurn(ALICE, 't3'))!;
        expect(stopTurn(ALICE, 't3')).toBe(true);
        expect(first.signal.aborted).toBe(true);
        let began = false;
        const second = beginTurn(ALICE, 't3').then((t) => { began = true; return t; });
        await new Promise((r) => setTimeout(r, 30));
        expect(began).toBe(false);
        first.end();
        const turn = await second;
        expect(turn?.signal.aborted).toBe(false);
        turn?.end();
        expect(stopTurn(ALICE, 't3')).toBe(false);
    });

    it('of two messages that wait for one stopped turn, one runs and the other is refused', async () => {
        const first = (await beginTurn(ALICE, 't4'))!;
        stopTurn(ALICE, 't4');
        const both = Promise.all([beginTurn(ALICE, 't4'), beginTurn(ALICE, 't4')]);
        first.end();
        const got = await both;
        expect(got.filter(Boolean)).toHaveLength(1);
        got.find(Boolean)?.end();
    });

    it('a message sent while the last answer is being saved is not refused', async () => {
        const first = (await beginTurn(ALICE, 't5'))!;
        first.finishing();
        const second = beginTurn(ALICE, 't5');
        first.end();
        const next = await second;
        expect(next).not.toBeNull();
        next?.end();
    });
});

describe('the limits asked before a turn', () => {
    it('a message past the limit is refused in the person\'s language with both sizes; 0 is no limit', () => {
        const text = 'ä'.repeat(600 * 512);
        const refused = messageRefusal({ chatMaxMessageKb: 512 }, text, 'fi');
        expect(refused).toMatchObject({ status: 413, code: 'MESSAGE_TOO_LARGE' });
        expect(refused?.message).toContain('600');
        expect(refused?.message).toContain('512');
        expect(messageRefusal({ chatMaxMessageKb: 0 }, text, 'fi')).toBeNull();
        expect(messageRefusal({ chatMaxMessageKb: 512 }, 'x'.repeat(512 * 1024), 'fi')).toBeNull();
    });

    it('a new conversation is refused at the memory quota, and a node with no quota refuses none', async () => {
        const storage = new SqliteStorage(':memory:') as unknown as Storage;
        const now = new Date().toISOString();
        await storage.createGHII({
            username: 'alice', nodeId: 'node-test', ghii: ALICE, displayName: 'alice',
            verificationLevel: 0, ownerName: 'alice', createdAt: now, updatedAt: now, totpEnabled: false,
        });
        const cfg = (memoryQuotaMb: number) => ({ nodeId: 'node-test', memoryQuotaMb, memoryOverageMorselsPerMbMonth: 1 }) as unknown as AimeatConfig;
        expect(await newConversationRefusal({ storage, config: cfg(1) }, ALICE, 'en')).toBeNull();
        await storage.setMemory({
            key: 'notes.big', ownerGaii: ALICE, value: 'x'.repeat(1048576), visibility: 'private', tags: [], ttlHours: null,
            version: 1, createdAt: now, updatedAt: now,
        } as unknown as Parameters<Storage['setMemory']>[0]);
        expect(await newConversationRefusal({ storage, config: cfg(1) }, ALICE, 'en')).toMatchObject({ status: 413, code: 'QUOTA_EXCEEDED' });
        expect(await newConversationRefusal({ storage, config: cfg(0) }, ALICE, 'en')).toBeNull();
        (storage as unknown as SqliteStorage).close();
    });

    it('a turn counts as an AI call on the shared chat key alone', async () => {
        const base = { rateLimits: { openrouter: { windowMs: 60_000, max: 2 } } };
        const shared = { ...base, gooseProviderApiKey: 'sk-never-sent' } as unknown as AimeatConfig;
        const person = 'carol@node-test';
        expect(await turnRateRefusal(shared, person)).toBeNull();
        expect(await turnRateRefusal(shared, person)).toBeNull();
        const third = await turnRateRefusal(shared, person);
        expect(third).toMatchObject({ status: 429, code: 'RATE_LIMITED' });
        expect(third?.retryAfterSec).toBeGreaterThan(0);
        // Another person's count is their own, and on the node route /v1/llm counts each model call instead.
        expect(await turnRateRefusal(shared, BOB)).toBeNull();
        expect(await turnRateRefusal({ ...base, gooseProviderApiKey: '' } as unknown as AimeatConfig, person)).toBeNull();
    });
});
