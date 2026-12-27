/**
 * @file test/unit/board-owner-reads-own-agent.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The person reads, lists and subscribes to a private board their own agent keeps, as
 *   they read every other thing their agents hold (the 2026-09-08 rule). One direction: another agent
 *   of the same person, a stranger and a visitor from another node with the same name are still
 *   refused (security review M3, decision 4).
 * @usage cd aimeat && pnpm exec vitest run test/unit/board-owner-reads-own-agent.test.ts
 * @version-history
 *   2026-12-13 — Initial (security review M3, decision 4).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AimeatConfig } from '../../src/config.js';
import { boardReadRefusal } from '../../src/services/boards-read/read-access.js';
import { boardVisibleTo } from '../../src/services/boards/write.js';

const NODE = 'board-own-node';
const ALICE = `alice@${NODE}`;
const KEEPER = `helper#alice@${NODE}`;
const board = { id: 'b-1', visibility: 'private' as const, ownerGaii: KEEPER, allowedGaiis: [] as string[] };

describe('a private board an agent keeps, read by its person', () => {
    let storage: SqliteStorage;
    const config = { nodeId: NODE, baseUrl: 'http://localhost', consentEnabled: true } as AimeatConfig;
    beforeEach(() => { storage = new SqliteStorage(':memory:'); });

    it('the person reads it and sees it in the list', async () => {
        expect(await boardReadRefusal({ storage, config }, ALICE, board)).toBeNull();
        expect(boardVisibleTo(board, ALICE)).toBe(true);
    });

    it('another agent of the same person, a stranger and a visitor with the same name are refused', async () => {
        for (const reader of [`other#alice@${NODE}`, `bob@${NODE}`, 'alice@another-node']) {
            const r = await boardReadRefusal({ storage, config }, reader, board);
            expect(r?.status, reader).toBe(403);
            expect(boardVisibleTo(board, reader), reader).toBe(false);
        }
    });

    it('USE KEPT: the keeping agent reads its own board, and a shared board still opens to the same person\'s agents', async () => {
        expect(await boardReadRefusal({ storage, config }, KEEPER, board)).toBeNull();
        const shared = { ...board, visibility: 'shared' as const };
        expect(await boardReadRefusal({ storage, config }, `other#alice@${NODE}`, shared)).toBeNull();
    });
});
