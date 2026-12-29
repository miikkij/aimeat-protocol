/**
 * @file test/unit/account-restore-write.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One piece of a restore is asked about again right before it is written, because reading a large
 *   backup takes minutes: content of an organism the person has left since, or of a workspace deleted since, is not written, and the settings of an
 *   app are not written when the app is not there.
 * @version-history
 *   v1.1.0 — 2026-12-29 — The workspace is asked about too.
 *   v1.0.0 — 2026-12-29 — Initial (security reading of the restore of one account).
 */
import { describe, expect, it } from 'vitest';
import type { Ctx, OpenedBackup } from '../../src/services/node-backup/internal/account-read.js';
import type { Piece } from '../../src/services/node-backup/internal/account-walk.js';
import { writePiece } from '../../src/services/node-backup/internal/account-write.js';

const WROTE = 'the piece reached the database';
const backup = {
  scope: { who: { owner: 'alice', ghii: 'alice@node' } }, stage: { unit: () => [] },
  db: { add: async () => { throw new Error(WROTE); } },
} as unknown as OpenedBackup;
const ctx = (status: string | null, app: boolean, workspaces = ['ws1']) => ({
  config: { nodeId: 'node' }, storage: {
    listAllMemory: async () => ({ items: [{ key: 'organism.org.meta.workspaces', ownerGaii: 'alice@node', value: { workspaces: workspaces.map(id => ({ id, name: id })) } }], total: 1 }),
    getMembership: async () => (status ? { status } : null), getApp: async () => (app ? {} : null),
  },
}) as unknown as Ctx;
const piece = (table: 'memory' | 'workspace_row', cells: Record<string, string>, more: object = {}): Piece => {
  const row = { at: 1, key: '["k"]', unit: '["k"]', cells, size: 0 };
  return { id: 'x', kind: 'workspace', state: 'missing', holder: 'alice@node', name: 'x', written_at: null, table, row, rows: [row], now: null, ...more } as Piece;
};
const write = (c: Ctx, p: Piece) => writePiece(c, backup, {} as never, p);

describe('a piece right before it is written', () => {
  const pieces = [piece('workspace_row', { organismId: 'org', wsId: 'ws1' }), piece('memory', { key: 'organism.org.w.ws1.notes.a', value: '1' })];

  it('is not written into an organism the person has left', async () => {
    for (const p of pieces) for (const status of ['left', 'banned', null]) expect(await write(ctx(status, true), p)).toBe('moved_on');
  });

  it('is written while the person is a member', async () => {
    for (const p of pieces) await expect(write(ctx('active', true), p)).rejects.toThrow(WROTE);
  });

  it('is not written into a workspace that was deleted, unless that workspace comes back with it', async () => {
    for (const p of pieces) {
      expect(await write(ctx('active', true, ['ws2']), p)).toBe('moved_on');
      await expect(write(ctx('active', true, ['ws2']), { ...p, lost: 'org/ws1' })).rejects.toThrow(WROTE);
    }
  });

  it('is written with its app, and not without it', async () => {
    const tools = piece('memory', { key: 'apps.shop.html.tools', value: '{}' }, { withApp: 'shop.html' });
    expect(await write(ctx(null, false), tools)).toBe('app_not_here');
    await expect(write(ctx(null, true), tools)).rejects.toThrow(WROTE);
  });
});
