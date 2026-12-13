/**
 * @file test/unit/owner-export-build-turns.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The real data export build (services/owner-export/build.ts) calls the runner's
 *   checkpoint `turn` as it writes, and a build that pauses at every checkpoint (as a job does while it
 *   waits for its next turn in the queue, runner.ts) writes the same ZIP entries and the same memory
 *   records as a build that never pauses: a yielded export ends complete and correct. Over a real
 *   SQLite storage and a temporary export folder.
 * @usage cd aimeat && pnpm exec vitest run test/unit/owner-export-build-turns.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (decision of 2026-12-14: a time limit per export job).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import yauzl from 'yauzl';
import { createStorage } from '../../src/storage/storage-factory.js';
import { loadConfig } from '../../src/config.js';
import { buildExport } from '../../src/services/owner-export/build.js';
import { ensureExportFolder, exportFolderPath } from '../../src/services/owner-export/folders.js';
import type { ExportJob } from '../../src/services/owner-export/job-store.js';
import type { Storage, MemoryRecord } from '../../src/storage/interface.js';

const SQLITE_PATH = `./test/.owner-export-build-turns-${process.pid}.db`;
const NODE = 'build-turns';
const RUN = randomUUID().slice(0, 8);
const OWNER = `alice${RUN}`;
const GHII = `${OWNER}@${NODE}`;
let storage: Storage;
let exportDir: string;
let config: ReturnType<typeof loadConfig>['config'];

/** Every entry of a ZIP volume with its text. */
function entriesOf(path: string): Promise<Map<string, string>> {
  return new Promise((resolve, reject) => {
    yauzl.open(path, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) { reject(err); return; }
      const out = new Map<string, string>();
      zip.on('entry', (e: yauzl.Entry) => {
        zip.openReadStream(e, (er, s) => {
          if (er || !s) { reject(er); return; }
          const chunks: Buffer[] = [];
          s.on('data', (c: Buffer) => chunks.push(c));
          s.on('end', () => { out.set(e.fileName, Buffer.concat(chunks).toString('utf8')); zip.readEntry(); });
        });
      });
      zip.on('end', () => { zip.close(); resolve(out); });
      zip.readEntry();
    });
  });
}

function job(id: string): ExportJob {
  return {
    id, owner: OWNER, ghii: GHII, parts: ['memories'], state: 'running', requested_by: GHII,
    requested_at: '2026-12-14T10:00:00.000Z', estimate: {}, estimate_bytes: 0, folder: `${OWNER}/${id}`, attempts: 1,
  } as ExportJob;
}

async function build(id: string, turn?: () => Promise<void>): Promise<Map<string, string>> {
  const j = job(id);
  await ensureExportFolder(config, j.folder);
  const { volumes } = await buildExport({ storage, config }, j, new AbortController().signal, () => {}, turn);
  expect(volumes).toHaveLength(1);
  const entries = await entriesOf(join(exportFolderPath(config, j.folder), volumes[0].file));
  // manifest.json names the job and the time it was written; everything else is the account's data.
  entries.delete('manifest.json');
  return entries;
}

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
  exportDir = mkdtempSync(join(tmpdir(), 'aimeat-export-turns-'));
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.example', exportDir };
  const at = new Date().toISOString();
  await storage.createOwner({ name: OWNER, displayName: OWNER, publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
  for (let i = 0; i < 30; i++) {
    await storage.setMemory({
      key: `notes.n${String(i).padStart(2, '0')}`, ownerGaii: GHII, value: { text: `note ${i}` }, visibility: 'private',
      tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
    } as MemoryRecord);
  }
});

afterAll(async () => {
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const f of [SQLITE_PATH, `${SQLITE_PATH}-wal`, `${SQLITE_PATH}-shm`]) if (existsSync(f)) rmSync(f, { force: true });
  rmSync(exportDir, { recursive: true, force: true });
});

describe('the data export build at the runner\'s checkpoint', () => {
  it('a build that pauses at each checkpoint writes the same export as one that never pauses (red: no checkpoint)', async () => {
    const straight = await build(`exp-${RUN}-s`);
    let calls = 0;
    const paused = await build(`exp-${RUN}-p`, async () => {
      calls += 1;
      // A turn of another job: time passes and the event loop runs other work.
      await new Promise(r => setTimeout(r, 30));
    });
    expect(calls).toBeGreaterThanOrEqual(1);
    expect([...paused.keys()].sort()).toEqual([...straight.keys()].sort());
    const notes = (paused.get('memories/you-0001.ndjson') ?? '').trim().split('\n').map(l => (JSON.parse(l) as { key: string }).key);
    expect(notes.filter(k => k.startsWith('notes.'))).toEqual([...Array(30).keys()].map(i => `notes.n${String(i).padStart(2, '0')}`));
    expect(paused.get('memories/you-0001.ndjson')).toBe(straight.get('memories/you-0001.ndjson'));
  });
});
