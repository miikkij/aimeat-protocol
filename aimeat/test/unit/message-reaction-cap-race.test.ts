/**
 * @file message-reaction-cap-race.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One person gives one message at most 20 different marks (openapi.yaml, reactToMessage;
 *   services/message/reactions.ts v1.1.0, F-598a9c11db). The cap is read before the write, so
 *   requests that arrive together must still not pass it. Drives reactToMessage on PostgreSQL, the
 *   production backend, where each storage call is real I/O and two requests interleave between the
 *   read and the write. On SQLite the HTTP server runs one request's read and write without a turn of
 *   the event loop between them (a sandbox burst of 30 held at 20), so the test needs DATABASE_URL.
 * @usage cd aimeat && DATABASE_URL=<the worktree's .env.test.postgres-kysely value> pnpm exec vitest run test/unit/message-reaction-cap-race.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (change-prover run). 25 of 25 marks were written before the check
 *     after the write (pastCapAfterWrite); 20 or fewer after it.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { randomUUID } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { reactToMessage, REACTIONS_PER_PERSON } from '../../src/services/message/reactions.js';

requirePostgresWhenAsked('message-reaction-cap-race');

const PG_URL = process.env.DATABASE_URL ?? '';
const NODE = 'aimeat-unit-reactcap-001';

let storage: Storage | null = null;

beforeAll(async () => {
    if (PG_URL) storage = await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL });
}, 60_000);

afterAll(async () => {
    await (storage as unknown as { close?: () => void | Promise<void> } | null)?.close?.();
});

describe('the 20-mark cap holds for marks given at the same moment', () => {
    it.skipIf(!PG_URL)('postgres-kysely: 25 different marks sent together by one person leave at most 20 on the message', async () => {
        const s = storage!;
        // A fresh person per run, so the account allowance (60 a minute) is not what refuses.
        const alice = `alice${randomUUID().slice(0, 8)}@${NODE}`;
        const bob = `bob${randomUUID().slice(0, 8)}@${NODE}`;
        const id = randomUUID();
        await s.createDirectMessage({
            id, ownerGhii: alice, conversationId: randomUUID(), senderGhii: alice, recipientGhii: bob,
            body: 'cap', status: 'delivered', direction: 'outbound', origin: 'local', originNodeId: NODE, createdAt: new Date().toISOString(),
        } as never);
        const ctx = { storage: s, config: { nodeId: NODE } as never, peers: new Map() };
        const answers = await Promise.all(Array.from({ length: 25 }, (_, i) =>
            reactToMessage(ctx as never, { kind: 'owner', ghii: alice }, { messageId: id, reaction: `m${i}` })));
        const written = (await s.listMessageReactions([id])).filter(r => r.reactorGhii === alice).length;
        console.log(`postgres-kysely: ${answers.filter(a => a.ok).length} accepted, ${written} marks written`);
        expect(written, 'marks written by one person on one message').toBeLessThanOrEqual(REACTIONS_PER_PERSON);
    });
});
