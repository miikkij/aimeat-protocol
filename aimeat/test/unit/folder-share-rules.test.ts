/**
 * @file test/unit/folder-share-rules.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which files of a shared folder stay on the computer, and which folders cannot be shared.
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { folderRefusal, isTable, leftOut, mediaTypeOf, within } from '../../src/services/folder-share/rules.js';

describe('leftOut', () => {
  it.each([
    '.env', '.env.production', 'site/.env.local', 'prod.env', 'server.pem', 'tls/private.KEY', 'id_rsa', 'id_ed25519.pub', '.ssh/id_ecdsa',
    'credentials.json', 'secrets.yaml', 'Passwords.xlsx', 'salasanat.txt', 'salasana.docx', 'vault.kdbx', 'work.ovpn', '.npmrc', 'recovery codes.txt',
  ])('keeps %s as a secret', (p) => { expect(leftOut(p)).toBe('secret'); });

  it.each(['.git/config', '.hidden/photo.jpg', 'photos/.thumb.jpg', '~$report.docx'])('keeps %s as hidden', (p) => { expect(leftOut(p)).toBe('hidden'); });
  it.each(['setup.exe', 'run.PS1', 'tools/install.sh', 'start.bat', 'short.lnk'])('keeps %s as a program', (p) => { expect(leftOut(p)).toBe('program'); });
  it.each(['Thumbs.db', 'a/desktop.ini', 'app/node_modules/x/readme.md'])('keeps %s as the system\'s', (p) => { expect(leftOut(p)).toBe('system'); });

  it.each([
    'photos/summer 2026.jpg', 'Hintataso_Turku.xlsx', 'runot/kevät.txt', 'music/01 - Intro.flac', 'keyboard.png', 'secretary-notes.pdf', 'monkey.csv', 'README',
  ])('shares %s', (p) => { expect(leftOut(p)).toBeNull(); });
});

describe('folderRefusal', () => {
  const root = path.parse(process.cwd()).root;
  const home = path.join(root, 'Users', 'alice');
  const appData = [path.join(home, 'AppData', 'Roaming', 'aimeat')];
  const why = (f: string) => folderRefusal(f, { home, appData });

  it('refuses a disk, the home folder and what is above it', () => {
    expect(why(root)).toBe('disk');
    expect(why(home)).toBe('home');
    expect(why(path.join(root, 'Users'))).toBe('home');
  });
  it('refuses the app\'s data, what is above it and what is below it', () => {
    expect(why(appData[0]!)).toBe('app_data');
    expect(why(path.join(appData[0]!, 'data'))).toBe('app_data');
    expect(why(path.join(home, 'AppData'))).toBe('app_data');
  });
  it('refuses a relative path and a network path', () => {
    expect(why('photos')).toBe('not_absolute');
    expect(why('//server/share/photos')).toBe('network');
  });
  it('takes an ordinary folder', () => {
    expect(why(path.join(home, 'Pictures', 'Shared'))).toBeNull();
    // A name that only begins like the app's folder is another folder.
    expect(why(`${appData[0]!}-photos`)).toBeNull();
  });
});

describe('within', () => {
  const a = path.join(path.parse(process.cwd()).root, 'a');
  it('is the folder and what is below it', () => {
    expect(within(a, a)).toBe(true);
    expect(within(a, path.join(a, 'b'))).toBe(true);
    expect(within(a, path.join(a, '..b'))).toBe(true);
    expect(within(a, `${a}b`)).toBe(false);
    expect(within(path.join(a, 'b'), a)).toBe(false);
  });
});

it('names the media type and what reads as a table', () => {
  expect(mediaTypeOf('a.JPG')).toBe('image/jpeg');
  expect(mediaTypeOf('a.unknown')).toBe('application/octet-stream');
  expect([isTable('a.csv'), isTable('a.XLSX'), isTable('a.pdf')]).toEqual([true, true, false]);
});
