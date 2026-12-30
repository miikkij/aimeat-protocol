/**
 * @file test/unit/publish-apply-file-version.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The approved publish request for a stored file (publish-decisions/internal/apply-file.ts):
 *   the file becomes public only while its row is the version that was compared with the request. New bytes
 *   that land between the comparison and the write stay at their own level. A change that leaves the bytes
 *   alone (tags) does not lose the approval. SQLite always, PostgreSQL when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/publish-apply-file-version.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review R2-1, the approval of a stored file).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { NODE, now, people, twoProviders, type TestStorage } from './erasure-test-kit.js';
import type { AimeatConfig } from '../../src/config.js';
import type { PublishRequest } from '../../src/services/publish-requests/store.js';
import { applyFilePublish } from '../../src/services/publish-decisions/internal/apply-file.js';
import { storedFileDigest } from '../../src/services/publish-requests/content-digests.js';

requirePostgresWhenAsked('publish-apply-file-version');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { nodeId: NODE, baseUrl: 'https://node.example' } as unknown as AimeatConfig;
const KEY = 'report.txt';

const put = (s: TestStorage, owner: string, words: string) => s.createStorageFile({
  key: KEY, ownerGaii: owner, visibility: 'private', mimeType: 'text/plain', size: words.length, data: Buffer.from(words), createdAt: now(),
});

/** The request an agent's upload filed for the file as it is now. */
async function requestFor(s: TestStorage, owner: string): Promise<PublishRequest> {
  const file = (await s.getStorageFileMeta(owner, KEY))!;
  return {
    spec: 'aimeat.publish-request/v1', id: '00000000-0000-4000-8000-000000000000', kind: 'file',
    target: { owner, key: KEY, created_at: file.createdAt, size: file.size, digest: await storedFileDigest(s, owner, KEY) },
    title: 't', name: 'n', change: { field: 'visibility', from: 'private', to: 'public' },
    requested_by: { principal: `scout#${owner}`, kind: 'agent', sub: `scout#${owner}` },
    state: 'awaiting_owner', created_at: now(), expires_at: new Date(Date.now() + 86_400_000).toISOString(),
    decided_at: null, decided_by: null, outcome: null, item_id: null, fingerprint: 'f',
  } as unknown as PublishRequest;
}

/** Run `between` right before the first write of the file's level. */
function beforeLevelWrite(s: TestStorage, between: () => Promise<unknown>): void {
  const real = s.updateFileVisibility.bind(s);
  let first = true;
  (s as unknown as Record<string, unknown>).updateFileVisibility = async (...args: Parameters<typeof real>) => {
    if (first) { first = false; await between(); }
    return real(...args);
  };
}

describe.each(names)('the approval of a stored file (%s)', which => {
  afterEach(() => { delete (storageOf(which) as unknown as Record<string, unknown>).updateFileVisibility; });

  it('FAILURE: bytes that land between the comparison and the write stay private', async () => {
    const s = storageOf(which);
    const p = await people(s);
    await put(s, p.aliceGhii, 'the approved words');
    const request = await requestFor(s, p.aliceGhii);
    beforeLevelWrite(s, () => put(s, p.aliceGhii, 'words nobody approved'));
    const res = await applyFilePublish({ storage: s, config }, p.aliceGhii, request);
    const file = (await s.getStorageFile(p.aliceGhii, KEY))!;
    expect(file.data.toString()).toBe('words nobody approved');
    expect(file.visibility).toBe('private');
    expect(res).toEqual({ ok: false, reason: 'the file was uploaded again after the request was made' });
  });

  it('usage: the approved file becomes public', async () => {
    const s = storageOf(which);
    const p = await people(s);
    await put(s, p.aliceGhii, 'the approved words');
    const res = await applyFilePublish({ storage: s, config }, p.aliceGhii, await requestFor(s, p.aliceGhii));
    expect(res).toMatchObject({ ok: true });
    expect((await s.getStorageFileMeta(p.aliceGhii, KEY))?.visibility).toBe('public');
  });

  it('usage: a change of the tags in between does not lose the approval', async () => {
    const s = storageOf(which);
    const p = await people(s);
    await put(s, p.aliceGhii, 'the approved words');
    const request = await requestFor(s, p.aliceGhii);
    beforeLevelWrite(s, () => s.updateFileTagsByKey(p.aliceGhii, KEY, ['spring']));
    expect(await applyFilePublish({ storage: s, config }, p.aliceGhii, request)).toMatchObject({ ok: true });
    const file = (await s.getStorageFileMeta(p.aliceGhii, KEY))!;
    expect([file.visibility, file.tags]).toEqual(['public', ['spring']]);
  });

  it('usage: a level the owner chose in between is not overwritten', async () => {
    const s = storageOf(which);
    const p = await people(s);
    await put(s, p.aliceGhii, 'the approved words');
    const request = await requestFor(s, p.aliceGhii);
    const real = s.updateFileVisibility.bind(s);
    beforeLevelWrite(s, () => real(p.aliceGhii, KEY, 'members'));
    expect(await applyFilePublish({ storage: s, config }, p.aliceGhii, request))
      .toEqual({ ok: false, reason: 'who may read the file changed after the request was made' });
    expect((await s.getStorageFileMeta(p.aliceGhii, KEY))?.visibility).toBe('members');
  });
});
