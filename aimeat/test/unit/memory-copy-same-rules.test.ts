/**
 * @file test/unit/memory-copy-same-rules.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A copy of a public record is a write into the caller's memory and follows the rules of the
 *   other writers (security review portion 72, coherence C4): an archived record is not overwritten, an
 *   archived workspace and a space its manifest does not declare take nothing, a new key counts against
 *   the key limit, and a crew definition lands only under the agent it names. An app grant does not reach
 *   this route, so a copy carries no app mark. The real route on a real SQLite storage.
 * @usage cd aimeat && pnpm exec vitest run test/unit/memory-copy-same-rules.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 72, C4).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { memoryRouter } from '../../src/routes/memory.js';
import { flushContentRisk } from '../../src/services/content/risk-intake.js';
import { grantWorkspaceRole } from '../../src/services/place/roles.js';
import { ghii, makeRiskWorld, ORG, ROOT, WS, type RiskWorld } from '../helpers/content-risk-world.js';

let w: RiskWorld;
let server: http.Server;
let base = '';
let auth: Record<string, unknown>;
const BOB = ghii('bob');
const CAROL = ghii('carol');
const KEY = 'garden.guide';

beforeEach(async () => {
  w = await makeRiskWorld();
  auth = { sub: 'carol', owner: 'carol', roles: ['owner'], scopes: [] };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.auth = auth as never; next(); });
  app.use(memoryRouter(w.config, w.storage));
  server = http.createServer(app);
  await new Promise<void>((r) => { server.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await w.put(BOB, KEY, { text: 'from bob' }, { visibility: 'public' });
});
afterEach(async () => {
  await new Promise<void>((r) => { server.close(() => r()); });
  await flushContentRisk();
  w.close();
});

const copy = async (key: string, visibility?: string): Promise<{ status: number; code?: string; message?: string }> => {
  const res = await fetch(`${base}/v1/memory/copy`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source_gaii: BOB, key, ...(visibility ? { visibility } : {}) }),
  });
  const body = await res.json() as { error?: { code?: string; message?: string } };
  return { status: res.status, code: body.error?.code, message: body.error?.message };
};
const archive = (key: string) => w.storage.archiveMemoryByKey(key, { archivedRoot: `rec:${key}`, archivedBy: CAROL, archivedAt: new Date().toISOString(), match: 'exact' });

describe('a copy of a public record', () => {
  it('does not overwrite an archived record of the caller', async () => {
    const done = 'garden.done';
    await w.put(CAROL, done, { text: 'finished' });
    expect(await archive(done)).toBe(1);
    await w.put(BOB, done, { text: 'from bob' }, { visibility: 'public' });
    expect(await copy(done)).toMatchObject({ status: 409, code: 'ARCHIVED' });
    expect(await w.storage.getMemory(CAROL, done)).toMatchObject({ value: { text: 'finished' }, version: 1, archived: true });
  });

  it('takes no key past the key limit, and a copy over an own record is no new key', async () => {
    await w.put(CAROL, 'notes.one', 'x');
    w.config.memoryMaxKeysPerAgent = (await w.storage.getMemoryTotals(CAROL)).keys;
    const out = await copy(KEY);
    expect(out).toMatchObject({ status: 413, code: 'QUOTA_EXCEEDED' });
    expect(out.message).toMatch(/key limit reached/);
    expect(await w.storage.getMemory(CAROL, KEY)).toBeNull();
    await w.put(BOB, 'notes.one', 'from bob', { visibility: 'public' });
    expect(await copy('notes.one')).toMatchObject({ status: 200 });
    expect(await w.storage.getMemory(CAROL, 'notes.one')).toMatchObject({ value: 'from bob', version: 2 });
  });

  it('is refused in a space the workspace does not declare, and in an archived organism', async () => {
    // The space rule reads the key of an organism whose id is a UUID, as the node makes them.
    const org = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
    const root = `organism.${org}.w.${WS}`;
    const at = new Date().toISOString();
    await w.storage.createOrganism({ ...(await w.storage.getOrganism(ORG))!, id: org, memoryNamespace: `organism.${org}` });
    for (const name of ['dave', 'alice', 'bob', 'carol']) {
      await w.storage.createMembership({ id: `u-${name}`, organismId: org, ghii: name, role: name === 'dave' ? 'creator' : 'member', status: 'active', joinedAt: at });
    }
    await w.put(ghii('dave'), `organism.${org}.meta.workspaces`, (await w.storage.getMemory(ghii('dave'), `organism.${ORG}.meta.workspaces`))!.value);
    await w.put(ghii('alice'), `${root}.meta.manifest`, (await w.storage.getMemory(ghii('alice'), `${ROOT}.meta.manifest`))!.value);
    await grantWorkspaceRole(w.storage, w.config, { creatorGhii: ghii('alice'), orgId: org, ws: WS, grantee: CAROL, role: 'contributor', source: 'grant', grantedBy: ghii('alice') });
    const stray = `${root}.shared.elsewhere.n1.draft`;
    const note = `${root}.shared.notes.n1.draft`;
    for (const key of [stray, note]) await w.put(BOB, key, { title: 'x' }, { visibility: 'public' });
    expect(await copy(stray)).toMatchObject({ status: 422, code: 'UNDECLARED_SPACE' });
    expect(await copy(note), 'the declared space takes it').toMatchObject({ status: 200 });
    await w.storage.deleteMemory(CAROL, note, CAROL);
    const rec = (await w.storage.getOrganism(org))!;
    await w.storage.updateOrganism(org, { ...rec, archived: true });
    expect(await copy(note)).toMatchObject({ status: 409, code: 'ARCHIVED' });
    for (const key of [stray, note]) expect(await w.storage.getMemory(CAROL, key), `${WS} ${key}`).toBeNull();
  });

  it('carries no risk field of the source into a workspace', async () => {
    const note = `${ROOT}.shared.notes.n2.draft`;
    await w.put(BOB, note, { title: 'x', _contentRisk: { marks: ['none'] } }, { visibility: 'public' });
    expect(await copy(note)).toMatchObject({ status: 200 });
    expect((await w.storage.getMemory(CAROL, note))?.value).toEqual({ title: 'x' });
  });

  it('of a crew definition lands only under the agent it names', async () => {
    const def = 'crews.registry.writer';
    await w.put(BOB, def, { def: { name: 'writer' } }, { visibility: 'public' });
    expect(await copy(def)).toMatchObject({ status: 403, code: 'ACCESS_DENIED' });
    expect(await w.storage.getMemory(CAROL, def)).toBeNull();
    auth = { sub: `writer#${CAROL}`, owner: 'carol', roles: ['agent'], scopes: ['memory:read', 'memory:write'] };
    expect(await copy(def)).toMatchObject({ status: 200 });
    expect((await w.storage.getMemory(`writer#${CAROL}`, def))?.value).toEqual({ def: { name: 'writer' } });
  });

  it('use kept: an app grant does not reach the route, and a copy by the person drops the app mark', async () => {
    await w.put(CAROL, KEY, { text: 'by an app' }, { writtenByApp: 'app-garden' });
    auth = { sub: CAROL, owner: 'carol', roles: ['app'], scopes: ['memory:read', 'memory:write'], app: 'carol/garden.html' };
    expect(await copy(KEY)).toMatchObject({ status: 403, code: 'ACCESS_DENIED' });
    auth = { sub: 'carol', owner: 'carol', roles: ['owner'], scopes: [] };
    expect(await copy(KEY)).toMatchObject({ status: 200 });
    const after = await w.storage.getMemory(CAROL, KEY);
    expect(after).toMatchObject({ value: { text: 'from bob' }, version: 2 });
    expect(after?.writtenByApp ?? null).toBeNull();
  });

  it('use kept: a copy is private unless told otherwise, and a second copy is the next version', async () => {
    expect(await copy(KEY)).toMatchObject({ status: 200 });
    expect(await copy(KEY, 'members')).toMatchObject({ status: 200 });
    expect(await w.storage.getMemory(CAROL, KEY)).toMatchObject({ value: { text: 'from bob' }, version: 2, visibility: 'members' });
  });

  it('use kept: a value over the size of one memory value is copied, as a skill\'s file is', async () => {
    w.config.memoryMaxValueSizeKb = 1;
    await w.put(BOB, 'guide.long', { text: 'x'.repeat(4096) }, { visibility: 'public' });
    expect(await copy('guide.long')).toMatchObject({ status: 200 });
  });
});
