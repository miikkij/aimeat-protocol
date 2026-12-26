/**
 * @file place-files-on-version.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description When a member leaves or is erased, keepPlaceFiles (services/workspace/operations/place-files.ts)
 *   moves the files the organism's records reference to the organism and rewrites those records'
 *   addresses. It reads every record first, moves the files, then writes. It wrote the value it had
 *   read, so another member's edit to one of those records that landed during the move was lost
 *   (coherence review 2026-12-13, C6). Driven on SQLite; the edit is made at the moment the file moves.
 *   The use kept: the address is rewritten to the organism's copy of the file.
 * @usage cd aimeat && pnpm exec vitest run test/unit/place-files-on-version.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (coherence review 2026-12-13, C6).
 */
import { describe, it, expect } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { keepPlaceFiles } from '../../src/services/workspace/operations/place-files.js';
import type { AimeatConfig } from '../../src/config.js';

const NODE = 'test-node';
const ORG = 'org-place';
const ROOT = `organism.${ORG}.w.ws1`;
const KEY = `${ROOT}.shared.notes.pictures.latest`;
const at = new Date().toISOString();
const config = { nodeId: NODE } as unknown as AimeatConfig;
const BOB = `bob@${NODE}`;
const ALICE = `alice@${NODE}`;

describe('keepPlaceFiles and an edit made while the files move', () => {
    it('the edit is kept, and the address is rewritten on top of it', async () => {
        const storage = new SqliteStorage(':memory:');
        await storage.createStorageFile({ key: 'img/boat.png', ownerGaii: BOB, visibility: 'public', mimeType: 'image/png', size: 3, data: Buffer.from('png'), createdAt: at });
        const link = `![a](/v1/pub/${encodeURIComponent(BOB)}/img/boat.png)`;
        await storage.setMemory({ key: KEY, ownerGaii: ALICE, value: { title: 'before', markdown: link }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });

        // alice edits the page at the moment bob's file moves to the organism.
        const plain = storage.reassignStorageFile.bind(storage);
        let edited = false;
        (storage as unknown as { reassignStorageFile: typeof plain }).reassignStorageFile = async (...args) => {
            if (!edited) {
                edited = true;
                await storage.setMemory({ key: KEY, ownerGaii: ALICE, value: { title: 'edited meanwhile', markdown: `${link} and a new line` }, visibility: 'private', tags: [], ttlHours: null, version: 2, createdAt: at, updatedAt: new Date().toISOString() });
            }
            return plain(...args);
        };

        const moved = await keepPlaceFiles({ storage: storage as never, config }, { name: 'bob', ghii: BOB, identities: [BOB] }, ORG, { ownRowKeys: new Set() });
        expect(moved).toBe(1);
        const value = (await storage.getMemory(ALICE, KEY))?.value as { title: string; markdown: string };
        expect(value.title, 'alice\'s edit made during the move').toBe('edited meanwhile');
        expect(value.markdown).toContain('and a new line');
        // Use kept: the address names the organism's copy now, not bob.
        expect(value.markdown).not.toContain(encodeURIComponent(BOB));
        expect(value.markdown).toContain(`/v1/pub/${encodeURIComponent(`organism:${ORG}`)}/img/boat.png`);
        storage.close();
    });
});
