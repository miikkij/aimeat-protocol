/**
 * @file test/unit/provenance-embed-archive-accounts.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One account marks one archive at a time, so the second slot stays open to everybody else,
 *   and the archives marked at once share one limit on the unpacked bytes (security review portion 51,
 *   F-8b38b96e82). Two accounts mark at once as before, and an account's next archive is taken when the
 *   first is done.
 * @usage cd aimeat && pnpm exec vitest run test/unit/provenance-embed-archive-accounts.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51, F-8b38b96e82).
 */
import { describe, it, expect } from 'vitest';
import { ZipArchive } from 'archiver';
import { markArchive, archiveSlot, ArchiveBusyError } from '../../src/services/provenance-embed/internal/archive.js';

const ALICE = 'alice@n';
const BOB = 'bob@n';

/** A comic of `n` pages that do not compress, `mb` megabytes each. */
function comic(n: number, mb: number): Promise<Buffer> {
  const a = new ZipArchive({ store: true });
  const parts: Buffer[] = [];
  const done = new Promise<Buffer>((resolve) => { a.on('data', (c: Buffer) => parts.push(c)); a.on('end', () => resolve(Buffer.concat(parts))); });
  for (let i = 0; i < n; i++) a.append(Buffer.alloc(mb * 1024 * 1024, i + 1), { name: `${i}.txt` });
  void a.finalize();
  return done;
}

describe('archives marked at once', () => {
  it('an account holds one slot; another account gets the other one', async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    const first = archiveSlot(() => held, ALICE);
    const refused = await archiveSlot(async () => 'second', ALICE).then(() => null, (e: Error) => e);
    expect(refused).toBeInstanceOf(ArchiveBusyError);
    expect(refused!.message).toMatch(/Another archive of yours/);
    await expect(archiveSlot(async () => 'bob', BOB)).resolves.toBe('bob');
    release();
    await first;
    await expect(archiveSlot(async () => 'next', ALICE)).resolves.toBe('next');
  });

  it('the archives share the unpacked limit, and one alone uses all of it', async () => {
    const zip = await comic(3, 1);
    // Another account's archive has unpacked nearly the whole limit.
    const busy = await archiveSlot(async (slot) => {
      (slot as { unpacked: number }).unpacked = 510 * 1024 * 1024;
      return markArchive(zip, '<x:xmpmeta/>', 'd', BOB).then(() => null, (e: Error) => e);
    }, ALICE);
    expect(busy).toBeInstanceOf(ArchiveBusyError);
    const alone = await markArchive(zip, '<x:xmpmeta/>', 'd', BOB);
    expect(alone.data.length).toBeGreaterThan(3 * 1024);
  });
});
