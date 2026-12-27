/**
 * @file test/unit/publish-request-filing-race.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A cortex publish request whose library moved between the endpoint's read and the
 *   filing (finding F-854053f8c6). fileAsk (publish-requests/ask.ts) binds the content digest only
 *   while the library still has the named version; a redeploy that landed in between left the request
 *   with no digest, and apply-cortex.ts holds a request without one to its version alone. A cortex's
 *   version is whatever its manifest says, so a second redeploy under the named version with another
 *   manifest was published by the owner's approval without the owner seeing it. Now such a request
 *   binds a digest no content matches, so the approval answers outdated and nothing becomes public.
 *   The use kept is proved beside it: a request filed on unchanged content is approved by the owner and
 *   the library is public. Real SQLite, through fileAsk and decidePublishRequest as the owner.
 *
 *   A file request binds the sha256 of the file's bytes too: an overwrite with the same creation time
 *   and size is outdated on approval, and an unchanged file is published.
 * @usage cd aimeat && pnpm exec vitest run test/unit/publish-request-filing-race.test.ts
 * @version-history
 *   2026-12-14 — The file case: red on the code before the request bound the bytes (the approval
 *     published the overwriting bytes).
 *   2026-12-14 — Initial (F-854053f8c6): the first case was red on the code before ask.ts bound
 *     NO_CONTENT_AT_FILING (the approval answered ok and the library became public).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, CortexExtensionRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { fileAsk } from '../../src/services/publish-requests/ask.js';
import { decidePublishRequest } from '../../src/services/publish-decisions/decide.js';
import { readPublishRequest } from '../../src/services/publish-requests/store.js';
import { callerFromAuth } from '../../src/services/caller-context.js';

const NODE = 'n';
const ALICE = `alice@${NODE}`;
const AGENT = `claude#${ALICE}`;
const requester = { principal: AGENT, kind: 'agent' as const, sub: AGENT };

let storage: Storage;
let config: AimeatConfig;
const ctx = () => ({ storage, config });
const owner = () => ({ caller: callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: ['*'] }, NODE, storage) });

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://n.test', publishGate: 'agents' } as AimeatConfig;
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() } as never);
});

describe('a cortex publish request', () => {
  const manifest = (d: string) => `apiVersion: cortex.aimeat.org/v1\nkind: Extension\nmetadata:\n  name: cx\n  description: ${d}\n`;
  async function install(version: string, description: string): Promise<void> {
    await storage.createCortexExtension({
      name: 'cx', namespace: 'alice', shortName: 'cx', apiVersion: 'cortex.aimeat.org/v1', version,
      description, author: 'alice', tags: [], labels: {}, status: 'inactive', visibility: 'private',
      installedAt: new Date().toISOString(), installedBy: 'alice', manifest: manifest(description),
      components: [], activationArtifacts: { libFiles: [], seedDataKeys: [] } as never,
    } as CortexExtensionRecord);
  }
  const file = () => fileAsk(ctx(), 'alice', requester, {
    kind: 'cortex', target: { name: 'cx', version: '1.0.0' }, title: 'the cortex library cx', name: 'cx',
    change: { field: 'visibility', from: 'private', to: 'public' },
  });

  it('filed while a redeploy had moved its version, it publishes nothing when the version comes back with another manifest', async () => {
    await install('1.0.0', 'ASKED');
    // The redeploy lands between the endpoint's read and the filing.
    await storage.updateCortexExtension('cx', { version: '1.0.1', manifest: manifest('MOVED') });
    const filed = await file();
    expect(filed.ok).toBe(true);
    if (!filed.ok) return;
    // The writer redeploys under the version the request names, with a manifest nobody was asked about.
    await storage.updateCortexExtension('cx', { version: '1.0.0', manifest: manifest('UNSEEN') });
    const out = await decidePublishRequest(ctx(), owner(), filed.request.id, 'approve');
    expect(out).toMatchObject({ ok: false, code: 'OUTDATED' });
    // Read back: the library stays private and the request is settled outdated.
    expect((await storage.getCortexExtension('cx'))?.visibility).toBe('private');
    expect((await readPublishRequest(storage, ALICE, filed.request.id))?.state).toBe('outdated');
  });

  it('kept: filed on unchanged content, the owner approves and the library is public', async () => {
    await install('1.0.0', 'ASKED');
    const filed = await file();
    expect(filed.ok).toBe(true);
    if (!filed.ok) return;
    expect(typeof filed.request.target.digest).toBe('string');
    expect(await decidePublishRequest(ctx(), owner(), filed.request.id, 'approve')).toMatchObject({ ok: true });
    expect((await storage.getCortexExtension('cx'))?.visibility).toBe('public');
  });
});

describe('a file publish request', () => {
  const KEY = 'pic.txt';
  const AT = '2026-12-14T10:00:00.000Z';
  const store = (bytes: string) => storage.createStorageFile({
    key: KEY, ownerGaii: ALICE, visibility: 'private', mimeType: 'text/plain', size: bytes.length, data: Buffer.from(bytes), createdAt: AT,
  });
  const file = () => fileAsk(ctx(), 'alice', requester, {
    kind: 'file', target: { owner: ALICE, key: KEY, created_at: AT, size: 4 }, title: `the file ${KEY}`, name: KEY,
    change: { field: 'visibility', from: 'private', to: 'public' },
  });

  it('does not publish bytes written over the asked ones with the same creation time and size', async () => {
    await store('AAAA');
    const filed = await file();
    expect(filed.ok).toBe(true);
    if (!filed.ok) return;
    // The writer overwrites the file: other bytes, the same size, the same creation time.
    await store('BBBB');
    expect(await decidePublishRequest(ctx(), owner(), filed.request.id, 'approve')).toMatchObject({ ok: false, code: 'OUTDATED' });
    // Read back: the file stays private.
    const now = await storage.getStorageFile(ALICE, KEY);
    expect([now?.visibility, now?.data.toString()]).toEqual(['private', 'BBBB']);
  });

  it('kept: filed on the unchanged file, the owner approves and it is public', async () => {
    await store('AAAA');
    const filed = await file();
    expect(filed.ok).toBe(true);
    if (!filed.ok) return;
    expect(typeof filed.request.target.digest).toBe('string');
    expect(await decidePublishRequest(ctx(), owner(), filed.request.id, 'approve')).toMatchObject({ ok: true });
    const now = await storage.getStorageFile(ALICE, KEY);
    expect([now?.visibility, now?.data.toString()]).toEqual(['public', 'AAAA']);
  });
});
