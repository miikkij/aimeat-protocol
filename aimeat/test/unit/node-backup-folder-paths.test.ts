/**
 * @file node-backup-folder-paths.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A backup or an upload is found only by the exact name of a file in the backup folder:
 *   an id that is a path, or that names the folder's own key, reaches nothing and removes nothing.
 *   A start and a look at the list only read: they work where the folder cannot be made.
 * @usage pnpm exec vitest run test/unit/node-backup-folder-paths.test.ts
 * @version-history
 *   v1.2.0 — 2026-12-29 — A start clears what an unfinished restore of one account left, and nothing else.
 *   v1.1.0 — 2026-12-25 — A server whose backup folder cannot be made starts and shows its list.
 *   v1.0.0 — 2026-12-24 — Initial (code scanning alerts 1937 to 1949).
 */
import { afterAll, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backupHere } from '../../src/cli/node-backup.js';
import { backupsView } from '../../src/services/node-backup/desk.js';
import { returnFiles, waitingFiles } from '../../src/services/node-backup/files.js';
import { addUploadPart, backupPath, clearUnfinishedReadings, finishUpload, originMark, removeBackup, startUpload } from '../../src/services/node-backup/folder.js';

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

describe('what an unfinished restore of one account left', () => {
  it('goes at start when the process that made it is gone, and nothing else does', () => {
    const at = (name: string) => join(config.backupDir, name);
    // No process has this number: Linux gives at most 4194304 and Windows only multiples of four.
    const left = 'account-999999999-0123456789ab';
    const others = [good, 'account-notes', 'account-12-xyz', `account-${process.ppid}-0123456789ab`];
    for (const name of [left, ...others.slice(1)]) { mkdirSync(at(name), { recursive: true }); writeFileSync(join(at(name), 'rows.db'), 'x'); }
    clearUnfinishedReadings(config);
    expect(existsSync(at(left))).toBe(false);
    expect(others.filter(n => !existsSync(at(n)))).toEqual([]);
    for (const name of others.slice(1)) rmSync(at(name), { recursive: true });
  });

  it('makes no folder where there is none', () => {
    const none = { ...config, backupDir: join(root, 'not-made') };
    clearUnfinishedReadings(none);
    expect(existsSync(none.backupDir)).toBe(false);
  });
});

describe('a server whose backup folder cannot be made', () => {
  // A file stands where the folder's parent should be, so mkdir fails for every account, root too.
  writeFileSync(join(root, 'blocked'), '');
  const blocked = { ...config, backupDir: join(root, 'blocked', 'backups'), nodeId: 'aimeat-bkp-unit-003', storageProvider: 'sqlite' } as unknown as Parameters<typeof backupsView>[0];

  it('starts: what a start asks of the folder reads and makes nothing', async () => {
    expect(waitingFiles(blocked)).toBe(0);
    expect(await returnFiles({ storage: {} as never, config: blocked })).toEqual({ returned: 0, waiting: 0 });
  });

  it('shows the Maintenance page an empty list', async () => {
    expect(await backupsView(blocked)).toMatchObject({ backups: [], files_waiting: 0, restore_waiting: false });
  });

  it('says on the command line that no backup was made, and why', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => { /* read below */ });
    expect(await backupHere(blocked, { envFile: null })).toBe(1);
    expect(said.mock.calls.flat().join(' ')).toMatch(/^Backup not made: .*blocked/);
    said.mockRestore();
  });

  it('refuses to begin an upload it cannot keep', () => {
    expect(() => startUpload(blocked)).toThrow();
  });
});
