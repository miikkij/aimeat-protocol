/**
 * @file node-backup-folder-paths.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A backup or an upload is found only by the exact name of a file in the backup folder:
 *   an id that is a path, or that names the folder's own key, reaches nothing and removes nothing.
 * @usage pnpm exec vitest run test/unit/node-backup-folder-paths.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (code scanning alerts 1937 to 1949).
 */
import { afterAll, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addUploadPart, backupPath, finishUpload, originMark, removeBackup, startUpload } from '../../src/services/node-backup/folder.js';

const root = mkdtempSync(join(tmpdir(), 'aimeat-backup-paths-'));
const config = { backupDir: join(root, 'backups') } as Parameters<typeof backupPath>[0];
afterAll(() => rmSync(root, { recursive: true, force: true }));

const good = 'aimeat-node-2026-12-24-150405-ab12.aimeat-backup';
mkdirSync(config.backupDir, { recursive: true });
writeFileSync(join(config.backupDir, good), 'x');
writeFileSync(join(root, 'aimeat-outside.aimeat-backup'), 'x');
writeFileSync(join(root, 'up_0123456789abcdef'), '');
originMark(config, 'd');

describe('an id reaches only a file of the backup folder', () => {
  const paths = ['../aimeat-outside.aimeat-backup', 'aimeat-/../../aimeat-outside.aimeat-backup', '..\\aimeat-outside.aimeat-backup',
    join(root, 'aimeat-outside.aimeat-backup'), 'origin.key', `${good}\n`, 'aimeat-missing.aimeat-backup', ''];

  it('a backup is found by its exact name, and a path is no name', () => {
    expect(backupPath(config, good)).toBe(join(config.backupDir, good));
    for (const id of paths) {
      expect(backupPath(config, id), id).toBeNull();
      expect(removeBackup(config, id), id).toBe(false);
    }
    expect(existsSync(join(root, 'aimeat-outside.aimeat-backup'))).toBe(true);
    expect(existsSync(join(config.backupDir, 'origin.key'))).toBe(true);
  });

  it('an upload takes parts under the id the server gave, and under no other', async () => {
    const id = startUpload(config);
    expect(await addUploadPart(config, id, 0, Buffer.from('abc'))).toEqual({ size: 3 });
    for (const other of ['../up_0123456789abcdef', 'up_0123456789abcdef', good, 'origin.key']) {
      expect(await addUploadPart(config, other, 0, Buffer.from('abc')), other).toEqual({ problem: 'NO_SUCH_UPLOAD', size: 0 });
      expect(await finishUpload(config, other), other).toBeNull();
    }
  });
});
