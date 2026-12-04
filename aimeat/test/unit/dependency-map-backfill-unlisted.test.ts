/**
 * @file test/unit/dependency-map-backfill-unlisted.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The boot backfill of the dependency map reads EVERY app, whatever its listing. An
 *   unlisted app, and one the operator hid, were published like any other and hold what they hold:
 *   a Cultivar part's copy between two marks, a cortex they load. The backfill listed apps the way
 *   a visitor does, so on a node that got the scan after those apps were published their edges
 *   were never written, and a part's holders were counted short until each app was published
 *   again. Seen on a node with several hundred apps: a part two apps hold answered one holder.
 * @structure one describe, one node in memory with a listed, an unlisted and an operator-hidden app
 * @usage pnpm exec vitest run test/unit/dependency-map-backfill-unlisted.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-04 — Initial.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { backfillDependencyMap } from '../../src/services/dependency-map.js';

const NODE_ID = 'aimeat-backfill-unlisted';
const OWNER = 'alice';
const GHII = `${OWNER}@${NODE_ID}`;
const HASH = '0123456789ab';
const holdsPart = `<!DOCTYPE html><html><body><script>
  /* cultivar:begin sum-line ${HASH} */
  function sumLine(rows) { return rows.length; }
  /* cultivar:end sum-line */
</script></body></html>`;

let storage: Storage;

async function publish(filename: string): Promise<void> {
  const data = Buffer.from(holdsPart);
  await storage.createApp({
    ownerGaii: GHII, ownerName: OWNER, filename, versionNumber: 1,
    manifest: { name: filename.replace('.html', ''), description: 'd', version: '1.0.0', author: OWNER, category: 'tool', tags: [] } as never,
    mimeType: 'text/html', size: data.length, data, createdAt: new Date().toISOString(),
  });
}

beforeAll(async () => {
  setThisNodeId(null);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  const k = await generateKeyPair();
  await storage.createOwner({ name: OWNER, displayName: OWNER, publicKey: k.publicKey, roles: ['owner'], createdAt: new Date().toISOString() } as never);
  await publish('listed.html');
  await publish('unlisted.html');
  await publish('hidden.html');
  expect(await storage.setAppListing(GHII, 'unlisted.html', 'unlisted')).toBe(true);
  expect(await storage.setAppOperatorHidden(GHII, 'hidden.html', true)).toBe(true);
}, 60_000);

describe('the boot backfill of the dependency map', () => {
  it('writes the edges of an unlisted app and of an operator-hidden app, as of a listed one', async () => {
    const done = await backfillDependencyMap(storage);
    expect(done.apps).toBe(3);
    const holders = (await storage.listDependencyEdges({ toKind: 'part', toName: 'sum-line' })).map((e) => e.fromRef).sort();
    expect(holders).toEqual([`${OWNER}/hidden.html`, `${OWNER}/listed.html`, `${OWNER}/unlisted.html`]);
  });

  it('reads no app a second time', async () => {
    expect((await backfillDependencyMap(storage)).apps).toBe(0);
  });
});
