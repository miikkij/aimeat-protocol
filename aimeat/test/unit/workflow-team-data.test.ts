/**
 * @file test/unit/workflow-team-data.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a workspace workflow's checks read (services/workflow/internal/team-data.ts): a record of
 *   the workspace, whichever member holds it, by its name without the copy suffix; the published copy
 *   before a record from before versions, and that before the draft; one record per name in a glob;
 *   and nothing outside the workspace.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-team-data.test.ts
 * @version-history
 *   2026-12-24 — A record from before versions does not hide the published copy; a key that names a copy reads that copy.
 *   2026-12-05 — Initial.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { WorkflowRun, WorkflowScope } from '../../src/models/workflow-schemas.js';
import { resolveTeamKey, buildTeamEvalCtx } from '../../src/services/workflow/internal/team-data.js';

const NODE = 'node-test';
const scope: WorkflowScope = { organism: 'org-1', ws: 'ws-1', id: 'lasku', version: 1, publishedBy: `alice@${NODE}` };
const root = 'organism.org-1.w.ws-1.';
const config = { nodeId: NODE, classificationMode: 'off' } as unknown as AimeatConfig;
const run = { vars: {}, defSnapshot: { scope } } as unknown as WorkflowRun;

let storage: Storage;
const put = (owner: string, key: string, value: unknown, updatedAt = '2026-12-05T10:00:00.000Z') =>
  storage.setMemory({ key, ownerGaii: `${owner}@${NODE}`, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: updatedAt, updatedAt });

beforeEach(() => { storage = new SqliteStorage(':memory:') as unknown as Storage; });

describe('a workspace workflow reads the workspace, whichever member holds a record', () => {
  it('finds another member\'s published record by its name', async () => {
    await put('bob', `${root}laskut.l-1.latest`, { summa: 1240 });
    const stored = await resolveTeamKey(storage, `${root}laskut.l-1`);
    expect(stored?.ownerGaii).toBe(`bob@${NODE}`);
    const ctx = buildTeamEvalCtx(storage, config, `alice@${NODE}`, run, scope);
    expect(await ctx.read(`${root}laskut.l-1`)).toEqual({ key: `${root}laskut.l-1`, value: { summa: 1240 } });
  });

  it('takes the published copy before the draft, and the draft when nothing is published', async () => {
    await put('bob', `${root}laskut.l-2.draft`, { v: 'draft' }, '2026-12-05T12:00:00.000Z');
    expect((await resolveTeamKey(storage, `${root}laskut.l-2`))?.value).toEqual({ v: 'draft' });
    await put('carol', `${root}laskut.l-2.latest`, { v: 'published' }, '2026-12-05T11:00:00.000Z');
    expect((await resolveTeamKey(storage, `${root}laskut.l-2`))?.value).toEqual({ v: 'published' });
  });

  it('takes the published copy before a newer record from before versions', async () => {
    await put('bob', `${root}laskut.l-3`, { v: 'old' }, '2026-12-05T12:00:00.000Z');
    await put('bob', `${root}laskut.l-3.latest`, { v: 'published' }, '2026-12-05T11:00:00.000Z');
    expect((await resolveTeamKey(storage, `${root}laskut.l-3`))?.value).toEqual({ v: 'published' });
    const ctx = buildTeamEvalCtx(storage, config, `alice@${NODE}`, run, scope);
    expect((await ctx.read(`${root}laskut.l-3`))?.value).toEqual({ v: 'published' });
    expect(await ctx.listGlob(`${root}laskut.*`)).toEqual([{ key: `${root}laskut.l-3`, value: { v: 'published' } }]);
  });

  it('takes a record from before versions when nothing is published, before a newer draft', async () => {
    await put('bob', `${root}laskut.l-4`, { v: 'old' }, '2026-12-05T11:00:00.000Z');
    await put('bob', `${root}laskut.l-4.draft`, { v: 'draft' }, '2026-12-05T12:00:00.000Z');
    expect((await resolveTeamKey(storage, `${root}laskut.l-4`))?.value).toEqual({ v: 'old' });
    const ctx = buildTeamEvalCtx(storage, config, `alice@${NODE}`, run, scope);
    expect(await ctx.listGlob(`${root}laskut.*`)).toEqual([{ key: `${root}laskut.l-4`, value: { v: 'old' } }]);
  });

  it('takes the copy a key names, when the key names one', async () => {
    await put('bob', `${root}laskut.l-5.latest`, { v: 'published' });
    await put('bob', `${root}laskut.l-5.draft`, { v: 'draft' });
    expect((await resolveTeamKey(storage, `${root}laskut.l-5.draft`))?.value).toEqual({ v: 'draft' });
    expect((await resolveTeamKey(storage, `${root}laskut.l-5.latest`))?.value).toEqual({ v: 'published' });
  });

  it('finds the published copy among many records whose names begin the same way', async () => {
    await put('bob', `${root}laskut.lasku`, { v: 'old' });
    await put('bob', `${root}laskut.lasku.latest`, { v: 'published' });
    for (let i = 0; i < 70; i++) await put('bob', `${root}laskut.lasku-${i}.latest`, { n: i });
    expect((await resolveTeamKey(storage, `${root}laskut.lasku`))?.value).toEqual({ v: 'published' });
  });

  it('does not take a record whose name only begins the same way', async () => {
    await put('bob', `${root}laskut.l-10.latest`, { n: 10 });
    expect(await resolveTeamKey(storage, `${root}laskut.l-1`)).toBeNull();
  });

  it('lists one record per name for a glob', async () => {
    await put('bob', `${root}laskut.a.latest`, { n: 1 });
    await put('bob', `${root}laskut.a.draft`, { n: 0 });
    await put('carol', `${root}laskut.b.draft`, { n: 2 });
    const ctx = buildTeamEvalCtx(storage, config, `alice@${NODE}`, run, scope);
    const got = (await ctx.listGlob(`${root}laskut.*`)).sort((x, y) => x.key.localeCompare(y.key));
    expect(got).toEqual([{ key: `${root}laskut.a`, value: { n: 1 } }, { key: `${root}laskut.b`, value: { n: 2 } }]);
  });

  it('reads nothing outside the workspace', async () => {
    await put('alice', 'notes.private', { secret: true });
    await put('bob', 'organism.org-1.w.ws-2.laskut.x.latest', { other: true });
    const ctx = buildTeamEvalCtx(storage, config, `alice@${NODE}`, run, scope);
    expect(await ctx.read('notes.private')).toBeNull();
    expect(await ctx.read('organism.org-1.w.ws-2.laskut.x')).toBeNull();
    expect(await ctx.listGlob('organism.org-1.w.ws-2.*')).toEqual([]);
  });
});
