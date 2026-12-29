/**
 * @file test/unit/app-author-records-erased-from-bin.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The erasure of an app author removes their app records from the bin as well
 *   (services/app-record/record-keys.ts eraseAppRecordsOfAuthor). A design spec its owner cleared lies in
 *   the bin of a platform namespace, which the account's own cascade never reaches, so its text stayed there
 *   until the bin's grace time ended. The other half proves what stays: the clear itself still goes to the
 *   bin, and another author's records are not touched, also those of a name that begins the same way.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-author-records-erased-from-bin.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 92, part K).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import {
  appDesignSpecKey, deleteAppDesignSpec, eraseAppDesignSpecsOf, readAppDesignSpec, writeAppDesignSpec,
} from '../../src/services/app/design-spec.js';
import { eraseAppBuilderRecordsOf } from '../../src/services/owner/internal/erasure-app-records.js';

const NODE = 'node-test';
const NS = 'app-design-spec';
let storage: Storage;

const write = (appId: string, markdown: string) => writeAppDesignSpec(storage, {
  appId, markdown, by: appId.split('/')[0], principal: `${appId.split('/')[0]}@${NODE}`, appVersion: 1,
} as Parameters<typeof writeAppDesignSpec>[1]);
const binned = async () => (await storage.listDeletedMemory(NS)).map(r => r.key).sort();
const versions = async (appId: string) => (await storage.listMemoryHistory(NS, appDesignSpecKey(appId))).length;

beforeEach(() => { storage = new SqliteStorage(':memory:') as unknown as Storage; });

describe('the erasure of an app author and the bin', () => {
  it('removes a design spec the owner cleared before, with its earlier versions', async () => {
    await write('alice/club.html', '# Club\n\nMembers pay once a year.\n');
    await write('alice/club.html', '# Club\n\nMembers pay once a month.\n');
    expect(await deleteAppDesignSpec(storage, 'alice/club.html')).toBe(true);
    expect(await binned()).toEqual([appDesignSpecKey('alice/club.html')]);

    expect(await eraseAppDesignSpecsOf(storage, 'alice')).toBe(1);
    expect(await binned()).toEqual([]);
    expect(await versions('alice/club.html')).toBe(0);
    expect(await storage.restoreMemory(NS, appDesignSpecKey('alice/club.html'))).toBe(false);
  });

  it('removes a cleared record under the segment used before v2 too', async () => {
    const at = new Date().toISOString();
    const key = 'appdesignspec.alice-club-html';
    await storage.setMemory({
      key, ownerGaii: NS, value: { appId: 'alice/club.html', markdown: '# Club' }, visibility: 'private',
      tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
    } as Parameters<Storage['setMemory']>[0]);
    await storage.deleteMemory(NS, key);
    expect(await eraseAppDesignSpecsOf(storage, 'alice')).toBe(1);
    expect(await binned()).toEqual([]);
  });

  it('the account erasure\'s own step reaches it, beside a live one', async () => {
    await write('alice/club.html', '# Club\n');
    await write('alice/shop.html', '# Shop\n');
    await deleteAppDesignSpec(storage, 'alice/club.html');
    expect(await eraseAppBuilderRecordsOf(storage, 'alice', `alice@${NODE}`)).toBe(2);
    expect(await binned()).toEqual([]);
    expect(await readAppDesignSpec(storage, 'alice/shop.html')).toBeNull();
  });

  it('leaves the records of every other author, live and in the bin', async () => {
    for (const id of ['alice/club.html', 'alice-b/club.html', 'bob/club.html', 'bob/shop.html']) await write(id, `# ${id}\n`);
    for (const id of ['alice/club.html', 'alice-b/club.html', 'bob/club.html']) await deleteAppDesignSpec(storage, id);
    await eraseAppDesignSpecsOf(storage, 'alice');
    expect(await binned()).toEqual([appDesignSpecKey('alice-b/club.html'), appDesignSpecKey('bob/club.html')].sort());
    expect((await readAppDesignSpec(storage, 'bob/shop.html'))?.markdown).toContain('bob/shop.html');
    expect(await storage.restoreMemory(NS, appDesignSpecKey('bob/club.html'))).toBe(true);
    expect((await readAppDesignSpec(storage, 'bob/club.html'))?.markdown).toContain('bob/club.html');
  });

  it('a cleared spec is still in the bin while the account stands', async () => {
    await write('alice/club.html', '# Club\n');
    await deleteAppDesignSpec(storage, 'alice/club.html');
    expect(await readAppDesignSpec(storage, 'alice/club.html')).toBeNull();
    expect(await storage.restoreMemory(NS, appDesignSpecKey('alice/club.html'))).toBe(true);
    expect((await readAppDesignSpec(storage, 'alice/club.html'))?.markdown).toContain('# Club');
  });
});
