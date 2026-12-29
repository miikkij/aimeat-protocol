/**
 * @file test/unit/folder-share-hidden-attribute.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A file or a folder that Windows marks hidden stays on the computer when the folder it is
 *   in is shared (services/folder-share/internal/scan.ts), and is counted with the hidden ones. Every
 *   other file is shared, whatever characters its name has and however deep it is. When the attribute
 *   cannot be read, the ordinary files are shared as before and the server log says it once. The files
 *   and the attribute are real ones, so the first part runs on Windows only.
 * @usage cd aimeat && pnpm exec vitest run test/unit/folder-share-hidden-attribute.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 92, G-6).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hiddenOnWindows } from '../../src/services/folder-share/internal/windows-hidden.js';
import { walkFolder } from '../../src/services/folder-share/internal/scan.js';
import { logger } from '../../src/utils/logger.js';

let root: string;
const write = (rel: string): void => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), 'x');
};
/** The attribute as Explorer sets it. */
const hide = (rel: string): void => { execFileSync('attrib', ['+h', path.join(root, rel)]); };
const names = async (): Promise<string[]> => (await walkFolder(root)).files.map(f => f.p);

beforeEach(() => { root = mkdtempSync(path.join(tmpdir(), 'aimeat hidden 50% !x! & $env [a] \'q\' ')); });
afterEach(() => { vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true }); });

// The attribute exists on Windows only; elsewhere a hidden name begins with a full stop, which folder-share-rules.test.ts holds.
describe.skipIf(process.platform !== 'win32')('the hidden attribute of Windows', () => {
  it('keeps a hidden file, and every file of a hidden folder, out of the list, and counts them', async () => {
    for (const f of ['notes.txt', 'diary.txt', 'Private/letters/one.txt', 'Private/two.txt', 'Photos/näkymä €.txt', 'Photos/päiväkirja 日本.txt']) write(f);
    for (const f of ['diary.txt', 'Private', 'Photos/päiväkirja 日本.txt']) hide(f);
    const list = await walkFolder(root);
    expect(list.files.map(f => f.p)).toEqual(['Photos/näkymä €.txt', 'notes.txt']);
    // A hidden folder is not walked, so it counts once, as a folder whose name begins with a full stop does.
    expect(list.left_out).toEqual({ hidden: 3 });
  });

  it('a file that is no longer hidden is shared again', async () => {
    write('diary.txt');
    hide('diary.txt');
    expect(await names()).toEqual([]);
    execFileSync('attrib', ['-h', path.join(root, 'diary.txt')]);
    expect(await names()).toEqual(['diary.txt']);
  });

  it('reads folders past the 260 characters of a short Windows path, and follows no link', async () => {
    const deep = Array(6).fill('d'.repeat(50)).join('/');
    write(`${deep}/open.txt`);
    write(`${deep}/closed/one.txt`);
    execFileSync('powershell.exe', ['-NoProfile', '-Command', '[IO.File]::SetAttributes($env:HIDE_THIS, [IO.FileAttributes]::Hidden)'], { env: { ...process.env, HIDE_THIS: path.toNamespacedPath(path.join(root, deep, 'closed')) } });
    symlinkSync(root, path.join(root, 'loop'), 'junction');
    expect(await names()).toEqual([`${deep}/open.txt`]);
  });

  it('a folder of 5 000 files is shared whole but for its one hidden file', async () => {
    for (let d = 0; d < 50; d++) for (let n = 0; n < 100; n++) write(`d${d}/f${n}.txt`);
    hide('d7/f7.txt');
    const list = await walkFolder(root);
    expect(list.files).toHaveLength(4_999);
    expect(list.left_out).toEqual({ hidden: 1 });
  });
});

describe('when the attribute cannot be read', () => {
  it('the ordinary files are shared, and the log says it once', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined as never);
    write('notes.txt');
    for (let n = 0; n < 2; n++) expect(await hiddenOnWindows(root, { platform: 'win32', program: path.join(root, 'nothing.exe') })).toEqual(new Set());
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toMatch(/hidden/);
    expect(await names()).toEqual(['notes.txt']);
  });

  it('nothing is asked outside Windows', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined as never);
    expect(await hiddenOnWindows(root, { platform: 'linux', program: path.join(root, 'nothing.exe') })).toEqual(new Set());
    expect(warn).not.toHaveBeenCalled();
  });
});
