/**
 * @file test/unit/node-backup-files-in-pieces.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A file of a restored backup goes from the backup folder back into its store: a large one
 *   in pieces, so the node does not hold it whole, and a small one in one request as before. A file that
 *   could not be put back waits on the disk, and the next start puts it back. The files are real files
 *   and the store is the real S3 client on a bucket in this process.
 * @version-history
 *   v1.1.0 — 2027-01-02 — A file that no row names is not put back.
 *   v1.0.0 — 2026-12-26 — Initial (a file moves between stores in pieces).
 */
import { afterAll, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { fakeObjectStore, refusal } from '../helpers/fake-object-stores.js';

const MB = 1024 * 1024;
const s3 = fakeObjectStore('s3');
vi.mock('../../src/services/file-store/file-store-resolver.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  storeTargetOf: async () => ({ store: s3.store }),
}));
const { returnFiles, waitingFiles } = await import('../../src/services/node-backup/files.js');
type AimeatConfig = import('../../src/config.js').AimeatConfig;

const backupDir = mkdtempSync(join(tmpdir(), 'aimeat-return-files-'));
const waitingDir = join(backupDir, 'files-to-return');
const config = { backupDir } as unknown as AimeatConfig;
/** A storage whose rows name the files `named` says. */
const naming = (named: (ref: string) => boolean) => ({ storageFileBlobRefsIn: async (refs: string[]) => refs.filter(named) }) as never;
afterAll(() => rmSync(backupDir, { recursive: true, force: true }));

describe('the files of a restored backup go back into their store', () => {
  it('a large one in pieces, a small one whole; one that failed waits and goes back at the next start', async () => {
    mkdirSync(waitingDir, { recursive: true });
    const film = Buffer.concat([randomBytes(MB), Buffer.alloc(35 * MB, 7), randomBytes(11)]);
    const note = Buffer.from('a short note');
    for (const [name, data] of [['film', film], ['note', note]] as const) {
      writeFileSync(join(waitingDir, name), data);
      writeFileSync(join(waitingDir, `${name}.json`), JSON.stringify({ ref: `node:s3|files/${name}`, type: 'video/mp4', size: data.length }));
    }
    const largest = { n: 0 };
    let refuse = true;
    s3.before = q => {
      largest.n = Math.max(largest.n, q.body.length);
      if (refuse && q.query.get('partNumber') === '2') { refuse = false; return refusal(500, 'InternalError'); }
      return undefined;
    };

    expect(await returnFiles({ storage: naming(() => true), config })).toEqual({ returned: 1, waiting: 1 });
    expect([...s3.objects.keys()]).toEqual(['files/note']);
    expect(s3.unfinished.size).toBe(0);
    expect(waitingFiles(config)).toBe(1);
    expect(readdirSync(waitingDir).sort()).toEqual(['film', 'film.json']);

    expect(await returnFiles({ storage: naming(() => true), config })).toEqual({ returned: 1, waiting: 0 });
    expect(s3.objects.get('files/film')?.body.equals(film)).toBe(true);
    expect(s3.objects.get('files/film')?.type).toBe('video/mp4');
    expect(s3.objects.get('files/note')?.body.equals(note)).toBe(true);
    expect(largest.n).toBeLessThanOrEqual(16 * MB);
    expect(existsSync(waitingDir)).toBe(false);
  });

  it('a file that no row names any more goes away, and the store never gets it', async () => {
    mkdirSync(waitingDir, { recursive: true });
    for (const name of ['erased', 'kept']) {
      writeFileSync(join(waitingDir, name), name);
      writeFileSync(join(waitingDir, `${name}.json`), JSON.stringify({ ref: `node:s3|later/${name}`, type: 'text/plain', size: name.length }));
    }
    expect(await returnFiles({ storage: naming(ref => ref.endsWith('/kept')), config })).toEqual({ returned: 1, waiting: 0 });
    expect([...s3.objects.keys()].filter(k => k.startsWith('later/'))).toEqual(['later/kept']);
    expect(existsSync(waitingDir)).toBe(false);
  });
});
