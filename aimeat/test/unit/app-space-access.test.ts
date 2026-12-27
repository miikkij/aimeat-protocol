/**
 * @file test/unit/app-space-access.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description decideAppSpace (services/app-space/access.ts), the one access decision of an app's own
 *   space, over a real SQLite storage: the owner, the owner's agent with and without app:write, a
 *   drafter, a publisher, a signed-in person, a roster member, a second owner, the anonymous caller, a
 *   visitor from another node, another app's token, the app's own token for a builder and for a
 *   person who is not one, and the operator; on the live and the draft side, for each audience the
 *   data map gives a part.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-space-access.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-12-08 — Initial (wish-sovelluksen-oma-tila-muisti-tiedostot-ja-rivit-ilman-laajenn).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, AppRecord, MemoryRecord } from '../../src/storage/interface.js';
import { callerFromAuth, type CallerContext } from '../../src/services/caller-context.js';
import { decideAppSpace, type AppSpaceAsk } from '../../src/services/app-space/access.js';
import { putDevGrant, APP_DEV_LEVELS } from '../../src/services/app-rights/dev-grant.js';
import { putMember as putRosterMember } from '../../src/services/app-members/members.js';
import { appDataMapKey, DATA_MAP_SPEC } from '../../src/services/data-map-record/data-map-types.js';

const SQLITE_PATH = `./test/.app-space-access-${process.pid}.db`;
const NODE = 'ai-node';
const RUN = randomUUID().slice(0, 8);
const ALICE = `alice${RUN}`;
const ALICE_GHII = `${ALICE}@${NODE}`;
const FILE = 'game.html';
let storage: Storage;
let appId = '';

const who = (auth: { sub: string; owner: string; roles: string[]; scopes?: string[]; anonymous?: boolean; federated?: boolean; homeNode?: string }): CallerContext =>
  callerFromAuth({ scopes: [], ...auth }, NODE, storage);
const owner = () => who({ sub: ALICE, owner: ALICE, roles: ['owner'] });
const agent = (scopes: string[]) => who({ sub: `claude#${ALICE}@${NODE}`, owner: ALICE, roles: ['agent'], scopes });
const person = (name: string) => who({ sub: name, owner: name, roles: ['owner'] });
const appToken = (name: string, app: string) => ({ caller: who({ sub: name, owner: name, roles: ['app'], scopes: ['memory:read'] }), appClaim: app });
const anonymous = () => who({ sub: `anonymous@${NODE}`, owner: 'anonymous', roles: ['agent'], anonymous: true });
const visitor = (name: string) => who({ sub: `${name}@other-node`, owner: `${name}@other-node`, roles: ['federated'], federated: true, homeNode: 'other-node' });
const asOperator = (c: CallerContext): CallerContext => ({ ...c, operator: async () => true });

const ask = (a: Partial<AppSpaceAsk> & { caller: CallerContext }) =>
  decideAppSpace({ storage }, { appId, act: 'read', part: { kind: 'keys', path: 'levels.one' }, ...a });
const code = async (p: ReturnType<typeof ask>) => { const d = await p; return d.ok ? 'ok' : d.code; };

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
  await storage.createApp({
    ownerGaii: ALICE_GHII, ownerName: ALICE, filename: FILE, versionNumber: 1, manifest: { name: 'game' } as AppRecord['manifest'],
    mimeType: 'text/html', size: 10, data: Buffer.from('<html></html>'), createdAt: new Date().toISOString(),
  } as AppRecord);
  appId = (await storage.getAppIdentityByApp(ALICE_GHII, FILE))!.appId;
  const ref = `${ALICE}/${FILE}`;
  await putDevGrant(storage, { appId: ref, account: `drafter${RUN}`, level: APP_DEV_LEVELS.drafter, grantedBy: ALICE });
  await putDevGrant(storage, { appId: ref, account: `pub${RUN}`, level: APP_DEV_LEVELS.publisher, grantedBy: ALICE });
  await putRosterMember(storage, { appId: ref, account: `member${RUN}`, role: 'player', approvedBy: ALICE });
  const now = new Date().toISOString();
  await storage.setMemory({
    ownerGaii: ALICE_GHII, key: appDataMapKey('game'), visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
    value: {
      spec: DATA_MAP_SPEC, what: 'x', usedFor: 'x', form: 'static', arrangement: 'x', machinery: [], leaves: [], held: [], elsewhere: [],
      source: 'declared', at: now,
      space: { parts: [
        { kind: 'files', prefix: 'art/', audience: 'public' },
        { kind: 'keys', prefix: 'board.', audience: 'signed-in' },
        { kind: 'keys', prefix: 'club.', audience: 'members' },
        { kind: 'keys', prefix: 'club.secret.', audience: 'builders' },
      ] },
    },
  } as MemoryRecord);
}, 60_000);

afterAll(async () => {
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
  }
});

const ART = { kind: 'files' as const, path: 'art/ship.png' };
const BOARD = { kind: 'keys' as const, path: 'board.top' };
const CLUB = { kind: 'keys' as const, path: 'club.news' };
const SECRET = { kind: 'keys' as const, path: 'club.secret.plan' };
const LEVELS = { kind: 'keys' as const, path: 'levels.one' };

describe('decideAppSpace', () => {
  it('an id that is not an app, and an app that does not exist, are APP_NOT_FOUND', async () => {
    expect(await code(decideAppSpace({ storage }, { caller: owner(), appId: 'game', act: 'read' }))).toBe('APP_NOT_FOUND');
    expect(await code(decideAppSpace({ storage }, { caller: owner(), appId: 'app_01890a5d-ac96-774b-bcce-b302099a8057', act: 'read' }))).toBe('APP_NOT_FOUND');
  });

  it('the owner reads and writes both sides and promotes', async () => {
    for (const side of ['live', 'draft'] as const) {
      expect(await code(ask({ caller: owner(), side, part: SECRET }))).toBe('ok');
      expect(await code(ask({ caller: owner(), side, act: 'write' }))).toBe('ok');
    }
    expect(await code(ask({ caller: owner(), act: 'promote' }))).toBe('ok');
  });

  it('the owner\'s agent writes with app:write and is refused SCOPE_DENIED without it', async () => {
    expect(await code(ask({ caller: agent(['app:write', 'memory:read']), act: 'write' }))).toBe('ok');
    expect(await code(ask({ caller: agent(['memory:read']), act: 'write' }))).toBe('SCOPE_DENIED');
    expect(await code(ask({ caller: agent([]), part: LEVELS }))).toBe('SCOPE_DENIED');
    expect(await code(ask({ caller: agent([]), part: ART }))).toBe('ok');
  });

  it('a drafter writes the draft side only and never promotes; a publisher writes both and promotes', async () => {
    const drafter = person(`drafter${RUN}`);
    expect(await code(ask({ caller: drafter, side: 'draft', act: 'write' }))).toBe('ok');
    expect(await code(ask({ caller: drafter, side: 'live', act: 'write' }))).toBe('DRAFT_ONLY');
    expect(await code(ask({ caller: drafter, act: 'promote' }))).toBe('DRAFT_ONLY');
    expect(await code(ask({ caller: drafter, side: 'draft', part: LEVELS }))).toBe('ok');
    const pub = person(`pub${RUN}`);
    expect(await code(ask({ caller: pub, side: 'live', act: 'write' }))).toBe('ok');
    expect(await code(ask({ caller: pub, act: 'promote' }))).toBe('ok');
  });

  it('a signed-in person reads public and signed-in parts, never members or builders parts, never the draft, and never writes', async () => {
    const bob = person(`bob${RUN}`);
    expect(await code(ask({ caller: bob, part: ART }))).toBe('ok');
    expect(await code(ask({ caller: bob, part: BOARD }))).toBe('ok');
    expect(await code(ask({ caller: bob, part: CLUB }))).toBe('FORBIDDEN');
    expect(await code(ask({ caller: bob, part: LEVELS }))).toBe('FORBIDDEN');
    expect(await code(ask({ caller: bob, side: 'draft', part: ART }))).toBe('FORBIDDEN');
    expect(await code(ask({ caller: bob, act: 'write' }))).toBe('FORBIDDEN');
    expect(await code(ask({ caller: bob, act: 'usage' }))).toBe('FORBIDDEN');
  });

  it('a roster member reads members parts, and the longest prefix wins over a shorter one', async () => {
    const member = person(`member${RUN}`);
    expect(await code(ask({ caller: member, part: CLUB }))).toBe('ok');
    expect(await code(ask({ caller: member, part: SECRET }))).toBe('FORBIDDEN');
    expect(await code(ask({ caller: member, act: 'write' }))).toBe('FORBIDDEN');
  });

  it('the anonymous caller reads public parts only, and a visitor from another node is no local namesake', async () => {
    expect(await code(ask({ caller: anonymous(), part: ART }))).toBe('ok');
    expect(await code(ask({ caller: anonymous(), part: BOARD }))).toBe('AUTH_REQUIRED');
    expect(await code(ask({ caller: anonymous(), act: 'write' }))).toBe('AUTH_REQUIRED');
    const guest = visitor(`member${RUN}`);
    expect(await code(ask({ caller: guest, part: ART }))).toBe('ok');
    expect(await code(ask({ caller: guest, part: BOARD }))).toBe('FORBIDDEN');
    expect(await code(ask({ caller: guest, part: CLUB }))).toBe('FORBIDDEN');
    expect(await code(ask({ caller: visitor(ALICE), act: 'write' }))).toBe('FORBIDDEN');
  });

  it('another app\'s token reads public parts only, even for the owner; the app\'s own token writes only for a builder', async () => {
    const other = appToken(ALICE, `${ALICE}/other.html`);
    expect(await code(ask({ ...other, part: ART }))).toBe('ok');
    expect(await code(ask({ ...other, part: BOARD }))).toBe('FORBIDDEN');
    expect(await code(ask({ ...other, act: 'write' }))).toBe('FORBIDDEN');
    const ownForBob = appToken(`bob${RUN}`, `${ALICE}/${FILE}`);
    expect(await code(ask({ ...ownForBob, part: BOARD }))).toBe('ok');
    expect(await code(ask({ ...ownForBob, act: 'write' }))).toBe('FORBIDDEN');
    const ownForPub = appToken(`pub${RUN}`, `${ALICE}/${FILE}`);
    expect(await code(ask({ ...ownForPub, act: 'write' }))).toBe('ok');
  });

  it('an app token works on the side its claim names, whatever side it asks for', async () => {
    const ownForDrafter = appToken(`drafter${RUN}`, `${ALICE}/${FILE}`);
    expect(await code(ask({ ...ownForDrafter, side: 'draft', act: 'write' }))).toBe('DRAFT_ONLY');
    expect(await code(ask({ ...ownForDrafter, draftClaim: true, act: 'write' }))).toBe('ok');
    const d = await ask({ ...appToken(`bob${RUN}`, `${ALICE}/${FILE}`), draftClaim: true, part: ART });
    expect(d.ok ? 'ok' : d.code).toBe('FORBIDDEN');
  });

  it('the operator reads any part, marked as an operator read, and does not write', async () => {
    const op = asOperator(person(`op${RUN}`));
    const d = await ask({ caller: op, side: 'draft', part: SECRET });
    expect(d.ok && d.operatorRead).toBe(true);
    const u = await ask({ caller: op, act: 'usage' });
    expect(u.ok && u.operatorRead).toBe(true);
    expect(await code(ask({ caller: op, act: 'write' }))).toBe('FORBIDDEN');
    const plain = await ask({ caller: op, part: ART });
    expect(plain.ok && !plain.operatorRead).toBe(true);
  });
});
