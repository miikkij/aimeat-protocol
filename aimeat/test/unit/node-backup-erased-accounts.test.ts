/**
 * @file test/unit/node-backup-erased-accounts.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An account that was erased after a backup stays erased when that backup is put back
 *   (storage/backup/erased-accounts.ts, services/node-backup/erased-list.ts, services/owner/erasure-after-restore.ts),
 *   on SQLite, and on PostgreSQL when DATABASE_URL is set.
 *
 *   Attack: alice's account is erased, the backup from before is put back. Her sign-in session and her agent's
 *   open nothing from the first moment, and the next start erases her account again: no record, no profile, no
 *   name. The same when the database that knew it cannot be read, and on a new machine with the old backup folder.
 *   Usage: bob's data comes back. Somebody who registered the freed name before the backup keeps the account. An
 *   account that an operator brought back with an earlier restore is not taken again. A name the server keeps from
 *   new holders stays kept. An account that is in a backup from after its erasure lives and is never taken. The
 *   command on the server brings erased accounts back when it is asked to.
 * @usage cd aimeat && pnpm exec vitest run test/unit/node-backup-erased-accounts.test.ts
 *   cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/node-backup-erased-accounts.test.ts
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { credentialRevoked } from '../../src/auth/credential-revoked.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, issueJWT, verifyJWT } from '../../src/auth/jwt.js';
import { registerSessionAuth } from '../../src/auth/node-auth.js';
import { connectForBackup } from '../../src/storage/backup/pg-backup.js';
import { createBackup } from '../../src/services/node-backup/create.js';
import { restoreFromFile } from '../../src/services/node-backup/restore.js';
import { backupDir } from '../../src/services/node-backup/folder.js';
import { ERASED_LIST_FILE } from '../../src/services/node-backup/erased-list.js';
import { accountNameTaken } from '../../src/services/account-name/account-name.js';
import { resetPseudonymKey } from '../../src/services/security/pseudonym-key.js';
import { loggedErasures } from '../../src/services/compliance/logged-erasures.js';
import type { ErasureChoice } from '../../src/services/app/transfer/erasure-plan.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { readPendingErasure } from '../../src/services/owner/erasure-pending.js';
import { retryReservedName } from '../../src/services/owner/erasure-retry.js';
import { finishErasuresAfterRestore } from '../../src/services/owner/erasure-after-restore.js';

requirePostgresWhenAsked('node-backup-erased-accounts');

const dir = mkdtempSync(join(tmpdir(), 'aimeat-erased-again-'));
const PG_URL = process.env.DATABASE_URL ?? '';
const NODE = 'aimeat-erased-unit-001';
const LONG_AGO = '2026-11-01T00:00:00.000Z';
const IN_A_YEAR = '2028-01-01T00:00:00.000Z';
type Kind = 'sqlite' | 'postgres-kysely';
const kinds: Kind[] = PG_URL ? ['sqlite', 'postgres-kysely'] : ['sqlite'];
const databases: string[] = [];
const ghii = (name: string) => `${name}@${NODE}`;

interface Server { kind: Kind; config: AimeatConfig; envFile: string }
let n = 0;
async function database(): Promise<string> {
  const name = `bkp_erased_${process.pid}_${n++}`;
  const admin = await connectForBackup(PG_URL);
  try { await admin.query(`CREATE DATABASE ${name}`); } finally { await admin.end(); }
  databases.push(name);
  const u = new URL(PG_URL);
  u.pathname = `/${name}`;
  return u.toString();
}
async function server(kind: Kind, over: Record<string, unknown> = {}): Promise<Server> {
  const home = join(dir, `server-${n++}`);
  mkdirSync(home, { recursive: true });
  const config = {
    nodeId: NODE, storageProvider: kind, sqlitePath: join(home, 'node.db'), dbUrl: kind === 'sqlite' ? null : await database(),
    backupDir: join(home, 'backups'), nodeKeyPath: join(home, 'node-key.json'), encryptionKey: 'a'.repeat(64), fileStore: 'database',
    protectAccountNames: false, ...over,
  } as unknown as AimeatConfig;
  return { kind, config, envFile: join(home, '.env') };
}

/** Do something on the running server's storage, and stop it. */
async function on<T>(s: Server, fn: (st: Storage) => Promise<T>): Promise<T> {
  const st = await createStorage({ provider: s.kind, sqlitePath: s.config.sqlitePath, dbUrl: s.config.dbUrl ?? undefined });
  resetPseudonymKey();
  try { return await fn(st); } finally { resetPseudonymKey(); await (st as unknown as { close?: () => unknown }).close?.(); }
}

let files = 0;
const backup = async (s: Server) => { const path = join(dir, `b${files++}.aimeat-backup`); await createBackup(s.config, { path, envFile: null, env: {} }); return path; };
const restore = (s: Server, path: string, more: { withErasedAccounts?: boolean } = {}) =>
  restoreFromFile(s.config, { ...more, path, envFile: existsSync(s.envFile) ? s.envFile : null, writeEnvTo: s.envFile, env: { AIMEAT_NODE_ID: NODE }, say: () => { /* quiet */ } });
const erase = (s: Server, name: string, apps?: Record<string, ErasureChoice>) => on(s, st => eraseOwner(st, NODE, name, s.config, { apps }));
/** The database is lost: the server has the backup folder and nothing else. */
async function loseDatabase(s: Server): Promise<void> {
  if (s.kind === 'sqlite') writeFileSync(s.config.sqlitePath, 'this is not a database any more, whatever it was before'.repeat(200));
  else (s.config as { dbUrl: string }).dbUrl = await database();
}
/** What the next start does before it answers anybody. */
const nextStart = (s: Server) => on(s, st => finishErasuresAfterRestore(st, s.config));

const key = { publicKey: '', privateKey: '' };
async function person(st: Storage, name: string, createdAt = LONG_AGO, roles = ['owner']): Promise<void> {
  await st.createOwner({ name, publicKey: key.publicKey, roles, createdAt });
  await st.createGHII({ username: name, nodeId: NODE, ghii: ghii(name), displayName: name, passwordHash: `${name}-first`, verificationLevel: 0, ownerName: name, createdAt, updatedAt: createdAt, totpEnabled: false } as never);
  await st.setMemory({ key: 'notes.one', ownerGaii: ghii(name), value: { note: `${name}'s` }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt, updatedAt: createdAt } as never);
}
/** An agent and a sign-in session for the person and for the agent. */
async function signedIn(st: Storage, name: string): Promise<void> {
  const gaii = `helper#${ghii(name)}`;
  await st.createAgent({ name: 'helper', owner: name, gaii, displayName: 'helper', capabilities: [], publicKey: 'agent-key', trustScore: 0, morselBalance: 0, createdAt: LONG_AGO, lastSeen: LONG_AGO, defaultScopes: ['memory:read'] } as never);
  await st.setMemory({ key: 'notes.agent', ownerGaii: gaii, value: { note: 'by the agent' }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: LONG_AGO, updatedAt: LONG_AGO } as never);
  for (const [id, g] of [[`s-${name}`, ghii(name)], [`s-${name}-agent`, gaii]]) await st.createSession({ sessionId: id, gaii: g, owner: name, issuedAt: LONG_AGO, expiresAt: IN_A_YEAR });
}
const tokenOf = (owner: string, sessionId: string, agentGaii?: string) =>
  issueJWT({ sub: agentGaii ?? owner, owner, node: NODE, roles: [agentGaii ? 'agent' : 'owner'], scopes: ['memory:read'] } as never, 3600, sessionId);
/** What every authenticated request asks: does this token work here. */
const works = (s: Server, token: string) => on(s, async st => {
  registerSessionAuth(st, s.config);
  try {
    const verified = await verifyJWT(token).catch(() => null);
    return verified !== null && !(await credentialRevoked(token, verified));
  } finally { registerSessionAuth(null, null); }
});
async function firstStart(s: Server): Promise<void> {
  const pair = await generateKeyPair();
  await on(s, st => st.setNodeKey(pair.publicKey, pair.privateKey));
  await initNodeKeys(pair.publicKey, pair.privateKey);
}

async function nothingOf(s: Server, name: string): Promise<void> {
  await on(s, async st => {
    expect(await st.getOwner(name), 'the name is free').toBeNull();
    expect(await st.getGHII(ghii(name))).toBeNull();
    expect(await st.getAgent(`helper#${ghii(name)}`)).toBeNull();
    expect(await st.getMemory(ghii(name), 'notes.one')).toBeNull();
    expect(await st.getMemory(`helper#${ghii(name)}`, 'notes.agent')).toBeNull();
    expect(await st.listMemoryKeysByPrefix('erasure.pending.')).toEqual([]);
  });
}

beforeAll(async () => {
  const pair = await generateKeyPair();
  await initNodeKeys(pair.publicKey, pair.privateKey);
  Object.assign(key, pair);
});
afterAll(async () => {
  if (databases.length) {
    const admin = await connectForBackup(PG_URL);
    try { for (const d of databases) await admin.query(`DROP DATABASE IF EXISTS ${d} WITH (FORCE)`); } finally { await admin.end(); }
  }
  rmSync(dir, { recursive: true, force: true });
});

describe.each(kinds)('an account erased after the backup, on %s', (kind) => {
  it('opens nothing after the restore, and the next start erases it again', async () => {
    const s = await server(kind);
    await firstStart(s);
    await on(s, async st => { for (const name of ['alice', 'bob']) { await person(st, name); await signedIn(st, name); } });
    const tokens = [await tokenOf('alice', 's-alice'), await tokenOf('alice', 's-alice-agent', `helper#${ghii('alice')}`)];
    const bobs = await tokenOf('bob', 's-bob');
    for (const t of [...tokens, bobs]) expect(await works(s, t)).toBe(true);
    const file = await backup(s);
    await erase(s, 'alice');

    expect((await restore(s, file)).erased_again).toBe(1);
    for (const t of tokens) expect(await works(s, t), 'before the next start').toBe(false);
    await on(s, async st => expect(await st.getOwner('alice')).toMatchObject({ roles: [], disabledBy: 'erasure' }));

    expect(await nextStart(s)).toEqual({ erased: 1, left: 0 });
    await nothingOf(s, 'alice');
    for (const t of tokens) expect(await works(s, t)).toBe(false);
    // The rest is the backup's.
    expect(await works(s, bobs)).toBe(true);
    await on(s, async st => {
      expect((await st.getMemory(ghii('bob'), 'notes.one'))?.value).toEqual({ note: "bob's" });
      // The proof of the erasure came over, once, with the time it was done.
      expect((await loggedErasures(st, NODE)).map(e => e.name)).toEqual(['alice']);
    });
    // The server knows it still, so the same backup a second time gives the same.
    expect((await restore(s, file)).erased_again).toBe(1);
    await nextStart(s);
    await nothingOf(s, 'alice');
    expect(await nextStart(s)).toEqual({ erased: 0, left: 0 });
  });

  it('stays erased when the database that knew it is gone and the backup folder is there', async () => {
    const s = await server(kind);
    await on(s, async st => { await person(st, 'alice'); await person(st, 'bob'); });
    const file = await backup(s);
    await erase(s, 'alice');
    const list = readFileSync(join(backupDir(s.config), ERASED_LIST_FILE), 'utf8');
    expect(list.trim().split('\n')).toHaveLength(1);
    expect(list, 'the list does not say whose account it was').not.toMatch(/alice/);

    await loseDatabase(s);
    expect((await restore(s, file)).erased_again).toBe(1);
    await nextStart(s);
    await nothingOf(s, 'alice');
    await on(s, async st => {
      expect(await st.getOwner('bob')).not.toBeNull();
      // The log that had the proof of the erasure is lost, so the line is written again with its time.
      expect(await loggedErasures(st, NODE)).toEqual([{ name: 'alice', at: list.split(' ')[1]!.trim() }]);
    });
  });

  it('is found on the list after a line that is not whole', async () => {
    const s = await server(kind);
    await on(s, st => person(st, 'alice'));
    const file = await backup(s);
    writeFileSync(join(backupDir(s.config), ERASED_LIST_FILE), 'cut-off-by-a-full-d');
    await erase(s, 'alice');
    await loseDatabase(s);
    expect((await restore(s, file)).erased_again).toBe(1);
  });

  it.each(['the list', 'the log'])('leaves an account that a later backup holds, whatever %s says of an erasure before it', async where => {
    const s = await server(kind);
    await on(s, st => person(st, 'alice'));
    await erase(s, 'alice');
    // Brought back with the database's own tools: the same account, made at the same moment.
    await on(s, st => person(st, 'alice'));
    await new Promise(done => setTimeout(done, 5));
    const file = await backup(s);
    if (where === 'the list') await loseDatabase(s);
    else await on(s, async st => { await st.deleteOwner('alice'); });
    expect((await restore(s, file)).erased_again).toBe(0);
    expect(await nextStart(s)).toEqual({ erased: 0, left: 0 });
    await on(s, async st => {
      expect(await st.getOwner('alice')).toMatchObject({ roles: ['owner'] });
      expect((await st.getMemory(ghii('alice'), 'notes.one'))?.value).toEqual({ note: "alice's" });
    });
  });

  it('comes back when the command on the server asks for it, and stays', async () => {
    const s = await server(kind);
    await on(s, async st => { await person(st, 'alice'); await person(st, 'bob'); });
    const file = await backup(s);
    await erase(s, 'alice');
    expect(await restore(s, file, { withErasedAccounts: true })).toMatchObject({ erased_again: 0, erased_brought_back: ['alice'] });
    expect(await nextStart(s)).toEqual({ erased: 0, left: 0 });
    const there = () => on(s, async st => {
      expect(await st.getOwner('alice')).toMatchObject({ roles: ['owner'] });
      expect((await st.getOwner('alice'))?.disabledBy ?? null).toBeNull();
      expect((await st.getMemory(ghii('alice'), 'notes.one'))?.value).toEqual({ note: "alice's" });
      expect(await loggedErasures(st, NODE), 'here the erasure is undone').toEqual([]);
    });
    await there();
    // A plain restore of the same backup, and one of a backup made since, leave her too.
    expect((await restore(s, file)).erased_again).toBe(0);
    await there();
    const later = await backup(s);
    await loseDatabase(s);
    expect((await restore(s, later)).erased_again).toBe(0);
    await there();
  });

  it.each(['the next start', 'the operator\'s retry'])('is erased by %s with the person\'s word on each app', async how => {
    const s = await server(kind, { appLegalRecords: 'export-and-consent' });
    const files = ['remove.html', 'leave.html', 'plain.html'];
    const ids = await on(s, async st => {
      // bob runs the server, so what is left to it has a holder.
      await person(st, 'alice'); await person(st, 'bob', LONG_AGO, ['owner', 'operator']);
      const out: string[] = [];
      for (const filename of files) {
        await st.createApp({
          ownerGaii: ghii('alice'), ownerName: 'alice', filename, versionNumber: 1, mimeType: 'text/html', size: 4, data: Buffer.from('test'), createdAt: LONG_AGO,
          manifest: { name: filename, description: 'x', version: '1', category: 'tool', tags: [], authorDisplay: 'alice', usesCortex: [] },
        } as never);
        out.push((await st.ensureAppIdentity({ ownerGhii: ghii('alice'), ownerName: 'alice', filename, appId: `app_${filename}`, createdAt: LONG_AGO })).appId);
      }
      // bob uses the one she removes, so without her word the server would keep it.
      await st.createAppGrant({ grantId: 'g-1', owner: 'bob', gaii: ghii('bob'), app: 'alice/remove.html', appName: 'x', appOrigin: 'https://x.test', scopes: ['memory:read'], refreshTokenHash: 'h', createdAt: LONG_AGO, lastUsedAt: LONG_AGO, revoked: false } as never);
      return out;
    });
    const custody = () => on(s, st => Promise.all(ids.map(async id => (await st.getAppIdentity(id))?.custody ?? null)));
    const file = await backup(s);
    await erase(s, 'alice', { 'remove.html': 'delete', 'leave.html': 'operator' });
    const first = await custody();
    expect(first.slice(0, 2)).toEqual([null, 'operator']);
    const list = readFileSync(join(backupDir(s.config), ERASED_LIST_FILE), 'utf8');
    expect(list, 'the list names no app').not.toMatch(/remove|leave|plain/);

    expect((await restore(s, file)).erased_again).toBe(1);
    if (how === 'the next start') expect(await nextStart(s)).toEqual({ erased: 1, left: 0 });
    else expect(await on(s, st => retryReservedName(st, s.config, { id: 'alice' } as never))).toMatch(/the name is free/);
    await nothingOf(s, 'alice');
    expect(await custody()).toEqual(first);
  });

  it('is tried again at every start until no step fails', async () => {
    const s = await server(kind);
    await on(s, st => person(st, 'alice'));
    const file = await backup(s);
    await erase(s, 'alice');
    await restore(s, file);
    const failing = () => on(s, st => {
      st.deletePasskeysByOwner = async () => { throw new Error('the store is not answering'); };
      return finishErasuresAfterRestore(st, s.config);
    });
    for (let i = 0; i < 2; i++) expect(await failing()).toEqual({ erased: 0, left: 1 });
    await on(s, async st => expect((await readPendingErasure(st, NODE, 'alice'))?.steps.sort()).toEqual(['passkeys', 'restored_from_backup']));
    expect(await nextStart(s)).toEqual({ erased: 1, left: 0 });
    await nothingOf(s, 'alice');
    await on(s, async st => expect((await loggedErasures(st, NODE)).map(e => e.name), 'one erasure, one line').toEqual(['alice']));
  });

  it('leaves alone somebody who registered the freed name before the backup, and who is there now', async () => {
    const s = await server(kind);
    await on(s, st => person(st, 'alice'));
    await erase(s, 'alice');
    await new Promise(done => setTimeout(done, 5));
    const since = new Date().toISOString();
    await on(s, async st => { await person(st, 'alice', since); await person(st, 'bob'); });
    const file = await backup(s);
    await on(s, st => st.setMemory({ key: 'notes.one', ownerGaii: ghii('alice'), value: { note: 'later' }, visibility: 'private', tags: [], ttlHours: null, version: 2, createdAt: since, updatedAt: since } as never));
    expect((await restore(s, file)).erased_again).toBe(0);
    expect(await nextStart(s)).toEqual({ erased: 0, left: 0 });
    await on(s, async st => {
      expect(await st.getOwner('alice')).toMatchObject({ roles: ['owner'] });
      expect((await st.getMemory(ghii('alice'), 'notes.one'))?.value).toEqual({ note: "alice's" });
    });
  });

  it('does not take the later holder for the earlier one when both are erased or only one is', async () => {
    const s = await server(kind);
    await on(s, st => person(st, 'alice'));
    const first = await backup(s);
    await erase(s, 'alice');
    await new Promise(done => setTimeout(done, 5));
    await on(s, st => person(st, 'alice', new Date().toISOString()));
    const second = await backup(s);
    // The backup with the first alice: she was erased. The one with the second: she was not.
    expect((await restore(s, second)).erased_again).toBe(0);
    await on(s, async st => expect(await st.getOwner('alice')).toMatchObject({ roles: ['owner'] }));
    expect((await restore(s, first)).erased_again).toBe(1);
    await nextStart(s);
    await nothingOf(s, 'alice');
  });

  it('does not take an account again that an earlier restore brought back and that is in use', async () => {
    const s = await server(kind);
    await on(s, async st => {
      await person(st, 'alice');
      // A restore of an earlier version: the log says alice was erased, and the account of before is there.
      const at = new Date(Date.parse(LONG_AGO) + 86_400_000).toISOString();
      await st.setMemory({
        key: 'compliance.requests', ownerGaii: `system@${NODE}`, visibility: 'private', tags: ['compliance', 'requests'], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
        value: { items: [{ id: 'req-1', kind: 'erasure', subject: 'alice', receivedAt: at, status: 'done', closedAt: at, channel: 'node', auto: true }] },
      } as never);
    });
    const file = await backup(s);
    expect((await restore(s, file)).erased_again).toBe(0);
    await on(s, async st => expect(await st.getOwner('alice')).toMatchObject({ roles: ['owner'] }));
  });

  it('does not make the one operator of the backup an operator again when that account was erased', async () => {
    const s = await server(kind);
    await on(s, async st => { await person(st, 'alice', LONG_AGO, ['owner', 'operator']); await person(st, 'bob'); });
    const file = await backup(s);
    await on(s, st => person(st, 'erin', new Date().toISOString(), ['owner', 'operator']));
    await erase(s, 'alice');
    await restore(s, file);
    await on(s, async st => expect((await st.getOwner('alice'))?.roles).toEqual([]));
    await nextStart(s);
    await nothingOf(s, 'alice');
  });

  it('keeps a deleted name from a new holder on a server that protects names', async () => {
    const s = await server(kind, { protectAccountNames: true });
    await on(s, st => person(st, 'bob'));
    const file = await backup(s);
    // Registered and erased after the backup: nothing in the backup names the account.
    await on(s, st => person(st, 'alice', new Date().toISOString()));
    await erase(s, 'alice');
    await on(s, async st => expect(await accountNameTaken(st, s.config, 'alice')).toBe(true));
    expect((await restore(s, file)).erased_again).toBe(0);
    await on(s, async st => {
      expect(await accountNameTaken(st, s.config, 'alice')).toBe(true);
      expect(await accountNameTaken(st, s.config, 'carol')).toBe(false);
    });
  });

  describe('after a plain restore and before a start', () => {
    const open = (s: Server) => on(s, async st => {
      const o = await st.getOwner('alice');
      return { roles: o?.roles, disabledBy: o?.disabledBy ?? null, pending: !!(await readPendingErasure(st, NODE, 'alice')) };
    });
    const OPEN = { roles: ['owner'], disabledBy: null, pending: false };
    const aliceAndBob = (s: Server) => on(s, async st => { await person(st, 'alice'); await person(st, 'bob', LONG_AGO, ['owner', 'operator']); });

    it('a second restore that asks for the erased accounts opens them', async () => {
      const s = await server(kind);
      await aliceAndBob(s);
      const file = await backup(s);
      await erase(s, 'alice');
      expect((await restore(s, file)).erased_again).toBe(1);
      expect(await restore(s, file, { withErasedAccounts: true })).toMatchObject({ erased_again: 0, erased_brought_back: ['alice'] });
      expect(await nextStart(s)).toEqual({ erased: 0, left: 0 });
      expect(await open(s)).toEqual(OPEN);
    });

    it('a second restore of a backup in which the account lives opens it, and one of the old backup does not', async () => {
      const s = await server(kind);
      await aliceAndBob(s);
      const old = await backup(s);
      await erase(s, 'alice');
      await restore(s, old, { withErasedAccounts: true });
      const later = await backup(s);
      await loseDatabase(s);
      expect((await restore(s, old)).erased_again).toBe(1);
      expect((await restore(s, old)).erased_again).toBe(1);
      expect(await open(s)).toEqual({ roles: [], disabledBy: 'erasure', pending: true });
      expect((await restore(s, later)).erased_again).toBe(0);
      await nextStart(s);
      expect(await open(s)).toEqual(OPEN);
    });
  });
});
