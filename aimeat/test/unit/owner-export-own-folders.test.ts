/**
 * @file test/unit/owner-export-own-folders.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The data export removes its own folders and no others, in every folder it ever used
 *   (services/export-files/folders.ts, export-roots.ts, runner.ts), on real storage and real files in a
 *   temporary folder this test makes:
 *   - the chosen folder also holds other people's data (a database, home folders, a folder named as a
 *     job, a plain file): the hourly sweep and the erasure of an account leave all of it;
 *   - after storage.export_dir changes, an export made before is still downloaded, still removed when
 *     its days end, and removed when its account is erased;
 *   - a folder an older version wrote straight into the chosen folder is found, served, swept and erased;
 *   - a folder whose marker names another node stays;
 *   - the limit on the exports' disk counts the exports, not the data beside them.
 * @usage cd aimeat && pnpm exec vitest run test/unit/owner-export-own-folders.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-26 — A folder with no marker yet is another node's until it has stood for a while.
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 50, F-9f64360749 and F-34e806e9c1).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID, webcrypto } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { loadConfig } from '../../src/config.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { scheduleOwnerExports, sweepExports } from '../../src/services/owner-export/runner.js';
import { resolveDownload } from '../../src/services/owner-export/ops.js';
import { EXPORT_MARKER, ensureExportFolder, exportDiskUse } from '../../src/services/export-files/folders.js';
import { exportRoots } from '../../src/services/export-files/export-roots.js';
import { claimExportJob, readExportJob, type ExportJob } from '../../src/services/export-files/job-store.js';
import { generateDownloadToken, initDownloadTokenKeys } from '../../src/services/stored-files/download-token.js';
import { emitAccountErased } from '../../src/services/event-bus.js';

/** Folders the node's user may not read, with everything under them. */
const refused = vi.hoisted(() => new Set<string>());
vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  const readdir = async (path: string, ...rest: unknown[]): Promise<unknown> => {
    if ([...refused].some(r => path === r || String(path).startsWith(r + sep))) throw Object.assign(new Error(`EACCES: permission denied, scandir '${path}'`), { code: 'EACCES' });
    return (fs.readdir as (...a: unknown[]) => Promise<unknown>)(path, ...rest);
  };
  const readFile = async (path: string, ...rest: unknown[]): Promise<unknown> => {
    if ([...refused].some(r => String(path).startsWith(r + sep))) throw Object.assign(new Error(`EACCES: permission denied, open '${path}'`), { code: 'EACCES' });
    return (fs.readFile as (...a: unknown[]) => Promise<unknown>)(path, ...rest);
  };
  return { ...fs, readdir, readFile };
});

const NODE = 'folders-node';
const BYTES = 'the volume of an export';
let storage: Storage;
let base: string;
let disk: string;
let config: ReturnType<typeof loadConfig>['config'];
const envBefore = process.env.AIMEAT_EXPORT_DIR;

const hex = (): string => randomUUID().slice(0, 8);
const volumeOf = (owner: string): string => `aimeat-export-${owner}-2026-12-20-01.zip`;
const put = (path: string, text: string): void => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };

/** An account with a finished export in the state a run leaves it in; its folder is written by `place`. */
async function ready(owner: string, place: (folder: string) => Promise<string>, expiresInMs = 86_400_000): Promise<{ job: ExportJob; dir: string }> {
  const now = new Date().toISOString();
  await storage.createGHII({
    username: owner, nodeId: NODE, ghii: `${owner}@${NODE}`, displayName: owner,
    verificationLevel: 0, ownerName: owner, createdAt: now, updatedAt: now,
  } as never);
  const id = `exp-${Date.now().toString(36)}-${hex()}`;
  const job: ExportJob = {
    id, owner, ghii: `${owner}@${NODE}`, parts: [], state: 'ready', requested_by: `${owner}@${NODE}`, requested_at: now, finished_at: now,
    expires_at: new Date(Date.now() + expiresInMs).toISOString(), estimate: {}, estimate_bytes: 0, folder: `${owner}/${id}`, attempts: 1,
    volumes: [{ n: 1, file: volumeOf(owner), bytes: BYTES.length, sha256: 'a'.repeat(64), entries: 1 }],
  };
  expect(await claimExportJob(storage, job)).toBe(true);
  const dir = await place(job.folder);
  put(join(dir, volumeOf(owner)), BYTES);
  return { job, dir };
}

/** The folder's last change was an hour ago. */
const longAgo = (dir: string): void => { const at = new Date(Date.now() - 3_600_000); utimesSync(dir, at, at); };

/** The erasure runs beside the event that starts it: true when `path` is gone within three seconds. */
async function goneSoon(path: string): Promise<boolean> {
  for (let i = 0; i < 60 && existsSync(path); i++) await new Promise(r => setTimeout(r, 50));
  return !existsSync(path);
}

const asNow = (folder: string): Promise<string> => ensureExportFolder(config, folder);
/** Where a version before the fixed subfolder wrote. */
const asBefore = async (folder: string): Promise<string> => { const dir = join(config.exportDir, folder); mkdirSync(dir, { recursive: true }); return dir; };

const download = async (job: ExportJob) => resolveDownload({ storage, config }, await generateDownloadToken({
  sub: job.ghii, key: `export:${job.id}:1`, mimeType: 'application/zip', size: BYTES.length, version: 'a'.repeat(64), filename: volumeOf(job.owner),
}, 60));

beforeAll(async () => {
  base = mkdtempSync(join(tmpdir(), 'aimeat-export-own-'));
  storage = await createStorage({ provider: 'sqlite', sqlitePath: join(base, 'node.db') });
  const keys = await webcrypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']) as webcrypto.CryptoKeyPair;
  initDownloadTokenKeys(keys.privateKey, keys.publicKey);
  disk = join(base, 'disk');
  // The folder the environment names is one of the folders looked at: never the working tree's own.
  process.env.AIMEAT_EXPORT_DIR = disk;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.example', exportDir: disk };
  scheduleOwnerExports({ storage, config });
  await sweepExports({ storage, config });
});

beforeEach(() => { config.exportDir = disk; });

afterAll(async () => {
  if (envBefore === undefined) delete process.env.AIMEAT_EXPORT_DIR; else process.env.AIMEAT_EXPORT_DIR = envBefore;
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  rmSync(base, { recursive: true, force: true });
});

describe('the export folder also holds other data', () => {
  it('the sweep and an erasure leave everything that is not an export', async () => {
    const owner = `alice${hex()}`;
    const others = [
      join(disk, 'postgres', 'base', '16384'),
      join(disk, 'home', 'bob', 'photo.jpg'),
      // Named as the account, and as a job of it, with a person's own files in both.
      join(disk, owner, 'private', 'letter.txt'),
      join(disk, owner, `exp-lq1abc-${hex()}`, 'thesis.txt'),
      join(disk, 'backups', `exp-lq1abc-${hex()}`, 'aimeat-export-notes.txt'),
    ];
    for (const path of others) put(path, 'not an export');
    const { dir } = await ready(owner, asNow, -1000);

    expect(await sweepExports({ storage, config })).toBe(1);
    expect(existsSync(dir)).toBe(false);
    expect(others.filter(p => !existsSync(p))).toEqual([]);

    const { dir: second } = await ready(`${owner}b`, asNow);
    emitAccountErased(NODE, owner);
    emitAccountErased(NODE, `${owner}b`);
    expect(await goneSoon(second)).toBe(true);
    expect(others.map(p => readFileSync(p, 'utf8'))).toEqual(others.map(() => 'not an export'));
  });

  it('a plain file beside the folders does not stop the sweep', async () => {
    put(join(disk, 'README'), 'not an export');
    const { dir } = await ready(`bob${hex()}`, asNow, -1000);
    expect(await sweepExports({ storage, config })).toBe(1);
    expect(existsSync(dir)).toBe(false);
    expect(existsSync(join(disk, 'README'))).toBe(true);
    rmSync(join(disk, 'README'));
  });

  it('the limit counts the exports and not the data beside them', async () => {
    put(join(disk, 'postgres', 'base', 'large'), 'x'.repeat(50_000));
    const before = await exportDiskUse(config);
    await ready(`dave${hex()}`, asNow);
    const added = await exportDiskUse(config) - before;
    expect(before).toBeLessThan(50_000);
    expect(added).toBeGreaterThanOrEqual(BYTES.length);
    expect(added).toBeLessThan(1000);
  });

  it('an export of another node in the same folder stays', async () => {
    const other = { ...config, nodeId: 'another-node' };
    const dir = await ensureExportFolder(other, `erin/exp-lq1abc-${hex()}`);
    put(join(dir, volumeOf('erin')), BYTES);
    await sweepExports({ storage, config });
    emitAccountErased(NODE, 'erin');
    await sweepExports({ storage, config });
    expect(readdirSync(dir)).toContain(volumeOf('erin'));
  });

  it('a folder another node has just made stays before its marker is written, and an old one without a marker goes', async () => {
    const dir = join(disk, 'aimeat-data-exports', 'frank', `exp-lq1abc-${hex()}`);
    mkdirSync(dir, { recursive: true });
    await sweepExports({ storage, config });
    expect(existsSync(dir), 'made this moment').toBe(true);
    // The marker is there and its text is not yet.
    put(join(dir, EXPORT_MARKER), '');
    await sweepExports({ storage, config });
    expect(existsSync(dir), 'the marker is being written').toBe(true);
    longAgo(dir);
    await sweepExports({ storage, config });
    expect(existsSync(dir), 'left by a stop').toBe(false);
  });
});

describe('the export folder changed while an export waited', () => {
  it('the earlier export is still downloaded, and removed when its days end', async () => {
    const kept = await ready(`bob${hex()}`, asNow);
    const old = await ready(`carol${hex()}`, asNow, -1000);
    config.exportDir = join(base, 'second-disk');

    const found = await download(kept.job);
    expect(found).toMatchObject({ ok: true, path: join(kept.dir, volumeOf(kept.job.owner)) });
    await sweepExports({ storage, config });
    expect(existsSync(old.dir)).toBe(false);
    expect((await readExportJob(storage, old.job.ghii))?.state).toBe('expired');
    expect(existsSync(kept.dir)).toBe(true);
  });

  it('the erasure of the account removes the exports in every folder that was in use', async () => {
    const { job, dir } = await ready(`carol${hex()}`, asNow);
    config.exportDir = join(base, 'third-disk');
    emitAccountErased(NODE, job.owner);
    expect(await goneSoon(dir)).toBe(true);
    // The account's name does not stay as the name of an empty folder, which goes after what was in it.
    expect(await goneSoon(dirname(dir))).toBe(true);
  });
});

describe('a folder used before that cannot be read any more', () => {
  it('leaves the exports of the folder in use working, and its own are removed once it can be read', async () => {
    const old = await ready(`bob${hex()}`, asNow, -1000);
    refused.add(disk);
    config.exportDir = join(base, 'in-use');
    try {
      const kept = await ready(`alice${hex()}`, async f => ensureExportFolder(config, f, await exportRoots(storage, config)));
      const over = await ready(`carol${hex()}`, async f => ensureExportFolder(config, f, await exportRoots(storage, config)), -1000);
      expect(await download(kept.job)).toMatchObject({ ok: true, path: join(kept.dir, volumeOf(kept.job.owner)) });
      await sweepExports({ storage, config });
      expect([existsSync(over.dir), existsSync(kept.dir), existsSync(old.dir)]).toEqual([false, true, true]);
    } finally {
      refused.clear();
    }
    await sweepExports({ storage, config });
    expect(existsSync(old.dir)).toBe(false);
  });
});

describe('an export folder that cannot be read', () => {
  it('of one account leaves the expired and the erased exports of the others to be swept', async () => {
    // Listed in the order of the names, so alice's is read first.
    const bad = await ready(`alice${hex()}`, asNow);
    const over = await ready(`bob${hex()}`, asNow, -1000);
    const gone = await ready(`carol${hex()}`, asNow);
    refused.add(bad.dir);
    refused.add(gone.dir);
    try {
      emitAccountErased(NODE, gone.job.owner);
      await new Promise(r => setTimeout(r, 300));
      expect(existsSync(gone.dir)).toBe(true);
      refused.delete(gone.dir);
      await storage.deleteGHII(gone.job.ghii);
      await sweepExports({ storage, config });
      expect([existsSync(over.dir), existsSync(gone.dir), existsSync(bad.dir)]).toEqual([false, false, true]);
      expect((await readExportJob(storage, over.job.ghii))?.state).toBe('expired');
    } finally {
      refused.clear();
    }
  });

  it('does not make a download say that the file is gone', async () => {
    const kept = await ready(`dave${hex()}`, asNow);
    refused.add(disk);
    try {
      await expect(download(kept.job)).rejects.toThrow('EACCES');
    } finally {
      refused.clear();
    }
    expect(await download(kept.job)).toMatchObject({ ok: true });
  });
});

describe('an export an older version wrote straight into the chosen folder', () => {
  it('is downloaded, swept when its days end, and erased with its account', async () => {
    const waiting = await ready(`dave${hex()}`, asBefore);
    const over = await ready(`erin${hex()}`, asBefore, -1000);
    // Written before the update, so not in the last minutes.
    longAgo(waiting.dir);
    longAgo(over.dir);
    expect(await download(waiting.job)).toMatchObject({ ok: true });
    await sweepExports({ storage, config });
    expect(existsSync(over.dir)).toBe(false);
    expect(existsSync(waiting.dir)).toBe(true);
    // Also after the setting named another folder.
    config.exportDir = join(base, 'fourth-disk');
    expect(await download(waiting.job)).toMatchObject({ ok: true });
    emitAccountErased(NODE, waiting.job.owner);
    expect(await goneSoon(waiting.dir)).toBe(true);
  });
});
