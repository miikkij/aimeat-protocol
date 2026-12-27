/**
 * @file test/unit/app-space-moves.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Content moved into an app's own space, on real storage (security review portion 30):
 *   - adopt: an agent moves and deletes only the owner's files its own permissions reach, and the owner
 *     in person moves all of them (F-4778550c81); a file that is not public is never readable by a
 *     stranger, also in a copy that stops half-way (F-4856fe0f92); the manifest follows its record's
 *     visibility (F-4a431fc3de); release compares the content (F-7e783b814a); the addresses of a page
 *     are read in linear time, and replaced as before (F-ea4a406818);
 *   - promote: more than 500 items reach the live side, and a copied file keeps its provenance record;
 *   - an app the operator hid: its space answers its owner and the operator, and nobody else
 *     (F-55b22dea49);
 *   - removing a space tells no stream of a memory or files change (C6).
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-space-moves.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-23 — Release by an agent of an operator service stays inside its write prefixes.
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { appSpaceFixture, AGENT, ALICE_GHII, FILE, NODE, type AppSpaceFixture } from '../helpers/app-space-fixture.js';
import { cpuMsAsync } from '../helpers/thread-cpu.js';
import { adoptCopy, adoptPlan, adoptRelease } from '../../src/services/app-space/adopt.js';
import { promoteSpace } from '../../src/services/app-space/promote.js';
import { removeAppSpace } from '../../src/services/app-space-record/remove.js';
import { listSpaceKeys, readSpaceKey, writeSpaceKey } from '../../src/services/app-space/memory.js';
import { listSpaceFiles, locateSpaceFile, uploadSpaceFile } from '../../src/services/app-space/files.js';
import { appendSpaceRows, listSpaceRows } from '../../src/services/app-space/rows.js';
import { appSpaceHearing } from '../../src/services/app-space/live.js';
import { principalWritesSpace } from '../../src/services/app-space/access.js';
import { putDevGrant, APP_DEV_LEVELS } from '../../src/services/app-rights/dev-grant.js';
import { writeStorageFile } from '../../src/services/stored-files/write.js';
import { onChangeEvent, offChangeEvent, type ChangeEvent } from '../../src/services/event-bus.js';
import { complete, reserve } from '../../src/services/operator-services-record/ledger.js';
import { proofOf } from '../../src/services/operator-services-record/proof.js';
import type { AimeatConfig } from '../../src/config.js';
import type { CallerContext } from '../../src/services/caller-context.js';
import type { MemoryRecord } from '../../src/storage/interface.js';

const FOLDER = `/v1/pub/${encodeURIComponent(ALICE_GHII)}/media/`;
const page = (body: string) => `<html><head><title>g</title></head><body>${body}</body></html>`;
/** What the tool always asked of an agent: the space, its reads, and the data map that names the parts. */
const APP = ['app:write', 'memory:read', 'memory:write'];

async function store(f: AppSpaceFixture, owner: string, key: string, text: string, visibility: 'public' | 'private' | 'owner'): Promise<void> {
  const out = await writeStorageFile(f.deps, owner, { key, data: Buffer.from(text), mimeType: 'image/png', visibility });
  if (!out.ok) throw new Error(`${key}: ${out.message}`);
}
async function manifest(f: AppSpaceFixture, value: unknown, visibility: 'public' | 'private'): Promise<void> {
  const now = new Date().toISOString();
  await f.storage.setMemory({ ownerGaii: ALICE_GHII, key: 'game.assets', value, visibility, tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now } as MemoryRecord);
}
const names = async (f: AppSpaceFixture) => (await f.storage.listStorageFilesPage(`app:${f.appId}`, { prefix: 'appspace/', limit: 1000 })).map(r => r.key.slice('appspace/'.length));
/** What one caller gets for a file of the space: 'ok', or the refusal's code. */
const reads = async (f: AppSpaceFixture, caller: CallerContext, path: string) => {
  const r = await locateSpaceFile(f.deps, { caller, appId: f.appId, path });
  return r.ok ? 'ok' : r.code;
};
/** What a script of the page would name, so nothing on the published page names the folder any more. */
const publishAway = (f: AppSpaceFixture) => f.publish(page('<p>moved</p>'));

describe('adopt: whose files an agent moves', () => {
  const app = () => appSpaceFixture({ html: page(`<img src="${FOLDER}a.png"><script>const M='${FOLDER}'</script>`) });

  it('an agent without storage:read is not shown, and does not copy, a private file; the public one it copies', async () => {
    const f = await app();
    await store(f, ALICE_GHII, 'media/a.png', 'open', 'public');
    await store(f, ALICE_GHII, 'media/diary.png', 'secret', 'private');
    for (const scopes of [APP, [...APP, 'storage:read']]) {
      const plan = await adoptPlan(f.deps, { caller: f.agent(scopes), appId: f.appId });
      expect(plan.ok).toBe(true);
      expect(JSON.stringify(plan)).not.toContain('diary');
      expect(plan.ok && plan.not_taken[0]!.reason).toMatch(scopes.includes('storage:read') ? /memory:read-as-owner/ : /storage:read/);
    }
    const copy = await adoptCopy(f.deps, { caller: f.agent([...APP, 'storage:read']), appId: f.appId });
    expect(copy).toMatchObject({ ok: true, copied: 1 });
    expect(await names(f)).toEqual(['media/a.png']);
  });

  it('a page that names only a private file gives the agent nothing, with the reason', async () => {
    const f = await appSpaceFixture({ html: page(`<img src="${FOLDER}diary.png">`) });
    await store(f, ALICE_GHII, 'media/diary.png', 'secret', 'private');
    const copy = await adoptCopy(f.deps, { caller: f.agent(APP), appId: f.appId });
    expect(copy).toMatchObject({ ok: false, status: 404, code: 'NOTHING_TO_ADOPT' });
    expect((copy as { message: string }).message).toMatch(/storage:read/);
    expect(await names(f)).toEqual([]);
  });

  it('the owner in person, and an agent the owner lets read them, still move every file', async () => {
    const mine = await app();
    await store(mine, ALICE_GHII, 'media/a.png', 'open', 'public');
    await store(mine, ALICE_GHII, 'media/diary.png', 'secret', 'private');
    expect(await adoptCopy(mine.deps, { caller: mine.owner(), appId: mine.appId })).toMatchObject({ ok: true, copied: 2 });

    const shared = await app();
    await store(shared, ALICE_GHII, 'media/a.png', 'open', 'public');
    await store(shared, ALICE_GHII, 'media/b.png', 'for my agents', 'owner');
    expect(await adoptCopy(shared.deps, { caller: shared.agent([...APP, 'storage:read']), appId: shared.appId })).toMatchObject({ ok: true, copied: 2 });

    const trusted = await app();
    await store(trusted, ALICE_GHII, 'media/diary.png', 'secret', 'private');
    expect(await adoptCopy(trusted.deps, { caller: trusted.agent([...APP, 'storage:read', 'memory:read-as-owner']), appId: trusted.appId })).toMatchObject({ ok: true, copied: 1 });
  });

  it('release asks an agent for storage:write, deletes nothing without it, and works with it', async () => {
    const f = await app();
    await store(f, ALICE_GHII, 'media/a.png', 'open', 'public');
    expect((await adoptCopy(f.deps, { caller: f.agent(APP), appId: f.appId })).ok).toBe(true);
    await publishAway(f);
    const refused = await adoptRelease(f.deps, { caller: f.agent([...APP, 'storage:read']), appId: f.appId });
    expect(refused).toMatchObject({ ok: false, status: 403, code: 'SCOPE_DENIED' });
    expect((refused as { message: string }).message).toMatch(/storage:write/);
    expect(await f.storage.getStorageFileMeta(ALICE_GHII, 'media/a.png')).not.toBeNull();
    expect(await adoptRelease(f.deps, { caller: f.agent([...APP, 'storage:write']), appId: f.appId })).toMatchObject({ ok: true, deleted: 1, kept: [] });
    expect(await f.storage.getStorageFileMeta(ALICE_GHII, 'media/a.png')).toBeNull();
  });

  it('release counts a private file it keeps and does not name it to the agent', async () => {
    const f = await app();
    await store(f, ALICE_GHII, 'media/a.png', 'open', 'public');
    await store(f, ALICE_GHII, 'media/diary.png', 'secret', 'private');
    expect((await adoptCopy(f.deps, { caller: f.agent(APP), appId: f.appId })).ok).toBe(true);
    await publishAway(f);
    const out = await adoptRelease(f.deps, { caller: f.agent([...APP, 'storage:write']), appId: f.appId });
    expect(out).toMatchObject({ ok: true, deleted: 1, kept: [{ key: 'media/' }] });
    expect(JSON.stringify(out)).not.toContain('diary');
    expect(await f.storage.getStorageFileMeta(ALICE_GHII, 'media/diary.png')).not.toBeNull();
  });

  it('an agent\'s own public files move without storage:read, and without memory:write nothing is copied', async () => {
    const f = await appSpaceFixture({ html: page(`<img src="/v1/pub/${encodeURIComponent(AGENT)}/pics/">`) });
    await store(f, AGENT, 'pics/a.png', 'mine', 'public');
    const refused = await adoptCopy(f.deps, { caller: f.agent(['app:write']), appId: f.appId });
    expect(refused).toMatchObject({ ok: false, status: 403, code: 'SCOPE_DENIED' });
    expect(await names(f)).toEqual([]);
    expect(await adoptCopy(f.deps, { caller: f.agent(APP), appId: f.appId })).toMatchObject({ ok: true, copied: 1, not_taken: [] });
  });

  it.each([
    ['whose write prefixes do not cover it keeps it and says why', ['desk.'], 'kept'],
    ['whose write prefixes cover it removes it', ['game.'], 'removed'],
    ['that the owner made removes it (control)', null, 'removed'],
  ])('release and the owner\'s old manifest: an agent of an operator service %s', async (_what, prefixes, left) => {
    const f = await app();
    if (prefixes) f.deps.config.operatorServices = [{ id: 'claude', display_name: 'x', description: 'x', credential_agent: 'desk', scopes: [], enabled: true, write_prefixes: prefixes }] as unknown as AimeatConfig['operatorServices'];
    const at = new Date().toISOString();
    await f.storage.createAgent({ name: 'claude', owner: 'alice', gaii: AGENT, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: [], createdAt: at, lastSeen: at } as never);
    if (prefixes) {
      await reserve(f.storage, NODE, 'claude', 'alice', AGENT, 'n1', `desk#oper@${NODE}`);
      await complete(f.storage, NODE, 'claude', 'alice', 'n1', proofOf({ createdAt: at, publicKey: 'pk' }), []);
    }
    await store(f, ALICE_GHII, 'media/a.png', 'open', 'public');
    await manifest(f, { note: 'mine' }, 'public');
    expect((await adoptCopy(f.deps, { caller: f.owner(), appId: f.appId })).ok).toBe(true);
    await publishAway(f);
    const caller = f.agent([...APP, 'storage:write', 'memory:delete', 'memory:write-as-owner']);
    const out = await adoptRelease(f.deps, { caller, appId: f.appId });
    expect(out).toMatchObject({ ok: true, deleted: 1, manifest_removed: left === 'kept' ? null : 'game.assets' });
    if (left === 'kept') expect(out).toMatchObject({ kept: [{ key: 'game.assets', reason: expect.stringContaining('"desk."') }] });
    expect(!!(await f.storage.getMemory(ALICE_GHII, 'game.assets'))).toBe(left === 'kept');
  });
});

describe('adopt: who reads the copy', () => {
  const OPEN = [{ kind: 'files', prefix: '', audience: 'public' }];

  it('a private file is closed to a stranger at every moment of the copy, also of one that stops', async () => {
    const f = await appSpaceFixture({ parts: OPEN, html: page(`<script>const M='${FOLDER}'</script>`) });
    await store(f, ALICE_GHII, 'media/a.png', 'secret one', 'private');
    // A key in a text file: the shared file write refuses it, and the copy stops there.
    const token = `sk-proj-${'aB3dE5gH7jK9mN1pQ2rS4tU6vW8xY0zC'}`;
    await f.storage.createStorageFile({
      key: 'media/b.txt', ownerGaii: ALICE_GHII, visibility: 'private', mimeType: 'text/plain', size: token.length,
      data: Buffer.from(token), tags: [], createdAt: new Date().toISOString(),
    });
    const during: string[] = [];
    const watching = new Proxy(f.storage, {
      get(t, p) {
        const v = Reflect.get(t, p) as unknown;
        if (typeof v !== 'function') return v;
        if (p !== 'createStorageFile') return (v as (...a: unknown[]) => unknown).bind(t);
        return async (...a: unknown[]) => {
          const out = await (v as (...x: unknown[]) => Promise<unknown>).apply(t, a);
          during.push(await reads(f, f.anonymous(), 'media/a.png'));
          return out;
        };
      },
    });
    const copy = await adoptCopy({ storage: watching, config: f.config }, { caller: f.owner(), appId: f.appId });
    expect(copy).toMatchObject({ ok: true, copied: 1, stopped: { path: 'media/b.txt' } });
    expect(during).toEqual(['AUTH_REQUIRED']);
    expect(await reads(f, f.anonymous(), 'media/a.png')).toBe('AUTH_REQUIRED');
    expect(await reads(f, f.owner(), 'media/a.png')).toBe('ok');
  });

  it('a private file never lands in a folder the data map opens below the source', async () => {
    const f = await appSpaceFixture({ parts: [{ kind: 'files', prefix: 'media/open/', audience: 'public' }], html: page(`<script>const M='${FOLDER}'</script>`) });
    await store(f, ALICE_GHII, 'media/open/a.png', 'secret', 'private');
    expect(await adoptCopy(f.deps, { caller: f.owner(), appId: f.appId })).toMatchObject({ ok: true, copied: 0, stopped: { code: 'PART_IS_OPEN' } });
    expect(await names(f)).toEqual([]);
  });

  it('a public folder is still public after the copy', async () => {
    const f = await appSpaceFixture({ html: page(`<script>const M='${FOLDER}'</script>`) });
    await store(f, ALICE_GHII, 'media/a.png', 'open', 'public');
    expect(await adoptCopy(f.deps, { caller: f.owner(), appId: f.appId })).toMatchObject({ ok: true, copied: 1, parts: [{ prefix: 'media/', audience: 'public' }] });
    expect(await reads(f, f.anonymous(), 'media/a.png')).toBe('ok');
  });

  it('the manifest keeps its audience: a private record is for the builders, a public one for everyone', async () => {
    const key = async (f: AppSpaceFixture, k: string) => { const r = await readSpaceKey(f.deps, { caller: f.anonymous(), appId: f.appId, key: k }); return r.ok ? 'ok' : r.code; };
    const closed = await appSpaceFixture();
    await manifest(closed, { note: 'mine' }, 'private');
    expect(await adoptPlan(closed.deps, { caller: closed.owner(), appId: closed.appId })).toMatchObject({ manifest: { audience: 'builders' } });
    expect((await adoptCopy(closed.deps, { caller: closed.owner(), appId: closed.appId })).ok).toBe(true);
    expect(await key(closed, 'assets')).toBe('AUTH_REQUIRED');

    const open = await appSpaceFixture();
    await manifest(open, { note: 'all' }, 'public');
    await writeSpaceKey(open.deps, { caller: open.owner(), appId: open.appId, key: 'assets-draft', value: 1 });
    expect(await adoptPlan(open.deps, { caller: open.owner(), appId: open.appId })).toMatchObject({ manifest: { audience: 'public' } });
    expect((await adoptCopy(open.deps, { caller: open.owner(), appId: open.appId })).ok).toBe(true);
    expect(await key(open, 'assets')).toBe('ok');
    // The part opens the manifest, not a key beside it that starts the same way.
    expect(await key(open, 'assets-draft')).toBe('AUTH_REQUIRED');
  });

  it('an agent that may not read a private manifest does not move it', async () => {
    const f = await appSpaceFixture();
    await manifest(f, { note: 'mine' }, 'private');
    const plan = await adoptPlan(f.deps, { caller: f.agent(APP), appId: f.appId });
    expect(plan).toMatchObject({ ok: true, manifest: null, not_taken: [{ written: 'game.assets' }] });
    expect(await adoptCopy(f.deps, { caller: f.agent(APP), appId: f.appId })).toMatchObject({ ok: false, code: 'NOTHING_TO_ADOPT' });
  });
});

describe('adopt: a copy is known by its content', () => {
  it('release keeps an original whose copy has the same size and other bytes, and the copy replaces such a file', async () => {
    const f = await appSpaceFixture({ html: page(`<script>const M='${FOLDER}'</script>`) });
    await store(f, ALICE_GHII, 'media/a.png', 'AAAA', 'public');
    // Somebody who writes the live side was there first with a file of the same size.
    expect((await uploadSpaceFile(f.deps, { caller: f.owner(), appId: f.appId, path: 'media/a.png', data: Buffer.from('BBBB'), mimeType: 'image/png' })).ok).toBe(true);
    expect(await adoptCopy(f.deps, { caller: f.owner(), appId: f.appId })).toMatchObject({ ok: true, copied: 1, skipped: 0 });
    expect(await adoptCopy(f.deps, { caller: f.owner(), appId: f.appId })).toMatchObject({ ok: true, copied: 0, skipped: 1 });
    // And again after the copy.
    await uploadSpaceFile(f.deps, { caller: f.owner(), appId: f.appId, path: 'media/a.png', data: Buffer.from('CCCC'), mimeType: 'image/png' });
    await publishAway(f);
    expect(await adoptRelease(f.deps, { caller: f.owner(), appId: f.appId })).toMatchObject({ ok: true, deleted: 0, kept: [{ key: 'media/a.png' }] });
    expect(Buffer.from((await f.storage.getStorageFile(ALICE_GHII, 'media/a.png'))!.data).toString()).toBe('AAAA');
  });
});

describe('adopt: the addresses of a page', () => {
  it('a page of fifty thousand addresses is planned in linear time, and what it does not take is counted', async () => {
    const many = 50_000;
    const body = Array.from({ length: many }, (_, i) => `/v1/pub/bob/x/${i} ${FOLDER}${i}`).join('\n');
    const f = await appSpaceFixture({ html: page(`${FOLDER}\n${body}`) });
    await store(f, ALICE_GHII, 'media/0', 'open', 'public');
    let plan: Awaited<ReturnType<typeof adoptPlan>> | undefined;
    // The pairwise reading compared 50 000 addresses with each other: over a billion string compares.
    expect(await cpuMsAsync(async () => { plan = await adoptPlan(f.deps, { caller: f.owner(), appId: f.appId }); })).toBeLessThan(3000);
    if (!plan?.ok) throw new Error('no plan');
    expect(plan.sources).toHaveLength(1);
    expect(plan.not_taken).toHaveLength(500);
    expect(plan.not_taken_more).toBe(many - 500);
  });

  it('the draft names the new addresses, whichever way the page wrote the old ones', async () => {
    const abs = `https://node.example${FOLDER}`;
    const f = await appSpaceFixture({ html: page([
      `<img src="${FOLDER}a.png">`, `<img src="${abs}a.png">`, `<script>const M='${FOLDER}'; const one = \`${FOLDER}\${name}.png\`;</script>`,
      `<p>${FOLDER}a.png, and more</p>`, '<img src="https://other.example/v1/pub/alice/media/a.png">', '<img src="/v1/pub/bob/x.png">',
    ].join('\n')) });
    await store(f, ALICE_GHII, 'media/a.png', 'open', 'public');
    expect(await adoptCopy(f.deps, { caller: f.owner(), appId: f.appId })).toMatchObject({ ok: true, draft: { written: true } });
    const draft = Buffer.from((await f.storage.getAppDraft(ALICE_GHII, FILE))!.data).toString('utf8');
    const to = `/v1/apps/${f.appId}/space/files/media/`;
    expect(draft).toContain(`<img src="${to}a.png">`);
    expect(draft).toContain(`<img src="https://node.example${to}a.png">`);
    expect(draft).toContain(`const M='${to}'; const one = \`${to}\${name}.png\``);
    expect(draft).toContain(`<p>${to}a.png, and more</p>`);
    expect(draft).toContain('https://other.example/v1/pub/alice/media/a.png');
    expect(draft).toContain('/v1/pub/bob/x.png');
    expect(draft).not.toContain(FOLDER);
  });
});

describe('promote', () => {
  it('reaches the end of a draft of more than 500 items, one call after another', async () => {
    const f = await appSpaceFixture();
    for (let i = 0; i < 503; i++) {
      expect((await writeSpaceKey(f.deps, { caller: f.owner(), appId: f.appId, side: 'draft', key: `k${String(i).padStart(4, '0')}`, value: { i } })).ok).toBe(true);
    }
    for (const p of ['a.png', 'b.png']) await uploadSpaceFile(f.deps, { caller: f.owner(), appId: f.appId, side: 'draft', path: p, data: Buffer.from(p), mimeType: 'image/png' });
    const run = () => promoteSpace(f.deps, { caller: f.owner(), appId: f.appId });
    expect(await run()).toMatchObject({ ok: true, keys: 500, files: 0, more: true });
    expect(await run()).toMatchObject({ ok: true, keys: 3, files: 2, unchanged: 500, more: false });
    expect(await run()).toMatchObject({ ok: true, keys: 0, files: 0, unchanged: 505, more: false });
    // A changed draft is still copied over the live side.
    await writeSpaceKey(f.deps, { caller: f.owner(), appId: f.appId, side: 'draft', key: 'k0001', value: { i: 'new' } });
    await uploadSpaceFile(f.deps, { caller: f.owner(), appId: f.appId, side: 'draft', path: 'a.png', data: Buffer.from('A.PNG'), mimeType: 'image/png' });
    expect(await run()).toMatchObject({ ok: true, keys: 1, files: 1, more: false });
    expect(await readSpaceKey(f.deps, { caller: f.owner(), appId: f.appId, key: 'k0001' })).toMatchObject({ value: { i: 'new' } });
  });

  it('a promoted file keeps the provenance record of its bytes', async () => {
    const f = await appSpaceFixture({ config: { aiProvenance: true } });
    await uploadSpaceFile(f.deps, { caller: f.agent(['app:write']), appId: f.appId, side: 'draft', path: 'a.png', data: Buffer.from('x'), mimeType: 'image/png' });
    const draft = await f.storage.getStorageFileMeta(`app:${f.appId}~draft`, 'appspace/a.png');
    expect(draft?.aiProvenanceId).toBeTruthy();
    await promoteSpace(f.deps, { caller: f.owner(), appId: f.appId });
    expect((await f.storage.getStorageFileMeta(`app:${f.appId}`, 'appspace/a.png'))?.aiProvenanceId).toBe(draft!.aiProvenanceId);
  });
});

describe('an app the operator hid', () => {
  const setup = async () => {
    const f = await appSpaceFixture({
      parts: [{ kind: 'files', prefix: 'art/', audience: 'public' }, { kind: 'keys', prefix: 'levels.', audience: 'public' }],
      rows: [{ name: 'board', audience: 'public', append: 'users' }],
    });
    await uploadSpaceFile(f.deps, { caller: f.owner(), appId: f.appId, path: 'art/a.png', data: Buffer.from('x'), mimeType: 'image/png' });
    await writeSpaceKey(f.deps, { caller: f.owner(), appId: f.appId, key: 'levels.one', value: 1 });
    await appendSpaceRows(f.deps, { caller: f.person('bob'), appId: f.appId, space: 'board', rows: [{ body: { n: 1 } }] });
    await putDevGrant(f.storage, { appId: `alice/${FILE}`, account: 'carol', level: APP_DEV_LEVELS.publisher, grantedBy: 'alice' });
    return f;
  };
  /** Every way one caller reaches the space, each answered 'ok' or with the refusal's status and code. */
  const every = async (f: AppSpaceFixture, caller: CallerContext) => {
    const a = { caller, appId: f.appId };
    const say = (r: { ok: boolean }) => (r.ok ? 'ok' : `${(r as unknown as { status: number }).status} ${(r as unknown as { code: string }).code}`);
    return {
      file: say(await locateSpaceFile(f.deps, { ...a, path: 'art/a.png' })), files: say(await listSpaceFiles(f.deps, { ...a, folder: 'art/' })),
      key: say(await readSpaceKey(f.deps, { ...a, key: 'levels.one' })), keys: say(await listSpaceKeys(f.deps, { ...a, prefix: 'levels.' })),
      rows: say(await listSpaceRows(f.deps, { ...a, space: 'board' })),
      append: say(await appendSpaceRows(f.deps, { ...a, space: 'board', rows: [{ body: { n: 2 } }] })),
    };
  };
  const GONE = '404 APP_NOT_FOUND';
  const allGone = { file: GONE, files: GONE, key: GONE, keys: GONE, rows: GONE, append: GONE };

  it('answers a stranger, a user and a collaborator as a missing app does, and its owner as before', async () => {
    const f = await setup();
    expect(await every(f, f.anonymous())).toMatchObject({ file: 'ok', key: 'ok', rows: 'ok' });
    await f.storage.setAppOperatorHidden(ALICE_GHII, FILE, true, { by: 'op' });
    for (const who of [f.anonymous(), f.person('bob'), f.person('carol')]) expect(await every(f, who)).toEqual(allGone);
    expect(await principalWritesSpace(f.storage, (await f.storage.getAppIdentity(f.appId))!, `carol@${NODE}`, 'live')).toBe(false);
    for (const who of [f.owner(), f.agent(['app:write', 'memory:read', 'memory:write'])]) {
      expect(await every(f, who)).toEqual({ file: 'ok', files: 'ok', key: 'ok', keys: 'ok', rows: 'ok', append: 'ok' });
    }
    // No cache shares what only the owner is served.
    expect(await locateSpaceFile(f.deps, { caller: f.owner(), appId: f.appId, path: 'art/a.png' })).toMatchObject({ audience: 'public', shared: false });
    // Shown again, the space is as it was.
    await f.storage.setAppOperatorHidden(ALICE_GHII, FILE, false);
    expect(await every(f, f.anonymous())).toMatchObject({ file: 'ok', key: 'ok', rows: 'ok' });
    expect(await locateSpaceFile(f.deps, { caller: f.owner(), appId: f.appId, path: 'art/a.png' })).toMatchObject({ shared: true });
  });

  it('is read by the operator, and the read is in the app\'s audit log', async () => {
    const f = await setup();
    await f.storage.setAppOperatorHidden(ALICE_GHII, FILE, true, { by: 'op' });
    const op = { ...f.person('bob'), operator: async () => true };
    expect(await locateSpaceFile(f.deps, { caller: op, appId: f.appId, path: 'art/a.png' })).toMatchObject({ ok: true });
    expect(await listSpaceRows(f.deps, { caller: op, appId: f.appId, space: 'board' })).toMatchObject({ ok: true });
    expect(await writeSpaceKey(f.deps, { caller: op, appId: f.appId, key: 'levels.two', value: 1 })).toMatchObject({ ok: false, status: 403 });
    const log = (await f.storage.listMemory(ALICE_GHII, { limit: 500 })).filter(r => /audit/.test(r.key));
    expect(JSON.stringify(log).match(/space\.operator_read/g)?.length).toBe(2);
  });

  it('is heard live by its owner alone', async () => {
    const f = await setup();
    await f.storage.setAppOperatorHidden(ALICE_GHII, FILE, true, { by: 'op' });
    const seen: ChangeEvent[] = [];
    const h = (e: ChangeEvent): void => { if (e.appSpace) seen.push(e); };
    onChangeEvent(h);
    try {
      await writeSpaceKey(f.deps, { caller: f.owner(), appId: f.appId, key: 'levels.one', value: 2 });
      await uploadSpaceFile(f.deps, { caller: f.owner(), appId: f.appId, path: 'art/a.png', data: Buffer.from('y'), mimeType: 'image/png' });
      await appendSpaceRows(f.deps, { caller: f.owner(), appId: f.appId, space: 'board', rows: [{ body: { n: 3 } }] });
    } finally { offChangeEvent(h); }
    expect(seen).toHaveLength(3);
    const hears = async (holder: Parameters<typeof appSpaceHearing>[1]) => Promise.all(seen.map(e => appSpaceHearing(f.storage, holder)(e.appSpace!)));
    expect(await hears({ kind: 'visitor', principal: '' })).toEqual([false, false, false]);
    expect(await hears({ kind: 'owner', principal: `bob@${NODE}` })).toEqual([false, false, false]);
    expect(await hears({ kind: 'owner', principal: `carol@${NODE}` })).toEqual([false, false, false]);
    expect(await hears({ kind: 'owner', principal: ALICE_GHII })).toEqual([true, true, true]);
  });
});

describe('removing a space (C6)', () => {
  it('takes everything and sends no change to the node\'s streams', async () => {
    const f = await appSpaceFixture();
    await writeSpaceKey(f.deps, { caller: f.owner(), appId: f.appId, key: 'k', value: 1 });
    await uploadSpaceFile(f.deps, { caller: f.owner(), appId: f.appId, path: 'a.png', data: Buffer.from('x'), mimeType: 'image/png' });
    const seen: ChangeEvent[] = [];
    const h = (e: ChangeEvent): void => { seen.push(e); };
    onChangeEvent(h);
    try { expect(await removeAppSpace(f.storage, f.appId)).toEqual({ keys: 1, files: 1, rows: 0 }); } finally { offChangeEvent(h); }
    expect(seen).toEqual([]);
  });
});
