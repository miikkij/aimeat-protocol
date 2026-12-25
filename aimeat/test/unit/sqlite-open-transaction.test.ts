/**
 * @file test/unit/sqlite-open-transaction.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a SQLite call does while another request's transaction is open (security review
 *   portion 58, coherence C6). SQLite gives the process one connection, so a write that does not wait
 *   lands inside the open transaction and goes with its rollback. A transaction stays open over an
 *   await when it waits for the network: an erasure that deletes files from an outside file store.
 *
 *   Every asynchronous method waits, whatever its name, except the reads that
 *   sqlite/transaction-guard.ts names. And an update that writes a whole row reads that row in the same
 *   step, so of two updates that waited together neither writes the other's column back.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sqlite-open-transaction.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import ts from 'typescript';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { passesOpenTransaction, OTHER_READS, READS_THAT_CLEAR } from '../../src/storage/providers/sqlite/transaction-guard.js';
import { NODE, now, people } from './erasure-test-kit.js';

let s: SqliteStorage;
beforeAll(() => { s = new SqliteStorage(':memory:'); });
afterAll(() => { s.close(); });

const later = () => new Date(Date.now() + 3_600_000).toISOString();

/** Hold a transaction of another request open, start `during`, then end the transaction and wait for both. */
async function whileOpen<T>(during: () => Promise<T>, end: 'commit' | 'rollback' = 'commit'): Promise<T> {
  let release!: () => void;
  const released = new Promise<void>(r => { release = r; });
  let started!: () => void;
  const began = new Promise<void>(r => { started = r; });
  const open = s.transaction(async () => {
    started();
    await released;
    if (end === 'rollback') throw new Error('undo');
  }).catch(() => undefined);
  await began;
  const work = during();
  await new Promise(r => setTimeout(r, 5));
  release();
  await open;
  return work;
}

const code = async (over: Record<string, unknown> = {}) => {
  const id = randomUUID();
  await s.createEmailVerification({ id, ownerName: 'alice', emailHash: 'h', code: 'c', purpose: 'login', status: 'pending', attempts: 0, expiresAt: later(), createdAt: now(), verifiedAt: null, ...over } as never);
  return id;
};

describe('a write of another request while a transaction is open', () => {
  it('a spent sign-in code, a taken claim and a started agent stay after the transaction is undone', async () => {
    const p = await people(s);
    const id = await code();
    await s.updateAgent(p.star, { stoppedAt: now(), stoppedBy: 'watch' });
    await s.putEphemeralClaim('round', 'one', 'payload', Date.now() + 60_000);
    const [spent, taken, started] = await whileOpen(() => Promise.all([
      s.spendEmailVerification(id, now()), s.takeEphemeralClaim('round', 'one'), s.startAgentStoppedBy(p.star, 'watch'),
    ]), 'rollback');
    expect(spent && taken?.payload && started).toBeTruthy();
    expect((await s.getEmailVerification(id))?.status, 'the code is spent').not.toBe('pending');
    expect(await s.takeEphemeralClaim('round', 'one'), 'the claim is taken once').toBeNull();
    expect((await s.getAgent(p.star))?.stoppedAt ?? null).toBeNull();
  });

  it('a counted bounce stays, although its name begins as a read', async () => {
    const id = randomUUID();
    await s.createOutboundContact({ id, ownerGhii: `alice@${NODE}`, name: 'Carol', email: 'carol@example.org', emailHash: randomUUID(), ghii: null, tags: [], links: [], relation: null, notes: null, optedOut: false, optOutToken: randomUUID(), bounceCount: 0, createdAt: now(), updatedAt: now() } as never);
    await whileOpen(() => s.countOutboundBounce(id, 5, now()), 'rollback');
    expect((await s.getOutboundContact(id))?.bounceCount).toBe(1);
  });

  it('use kept: a read answers without waiting, and a write inside the transaction, or one that opens its own, goes through', async () => {
    const p = await people(s);
    let release!: () => void;
    const released = new Promise<void>(r => { release = r; });
    let held = true;
    const open = s.transaction(async () => {
      await s.updateOwner(p.alice, { displayName: 'inside' });
      expect(await s.spendEphemeralClaim('k', p.alice, Date.now() + 1000, Date.now())).toBe(true);
      await s.withAccounts([p.alice], async () => { await s.updateOwner(p.alice, { displayName: 'inside twice' }); });
      await released;
      held = false;
    });
    await new Promise(r => setTimeout(r, 5));
    expect((await s.getOwner(p.bob))?.name).toBe(p.bob);
    expect(await s.sumMemoryBytes(p.bobGhii)).toBe(0);
    expect(held, 'both reads answered while it was open').toBe(true);
    // Writers that open a transaction of their own, started while the first one is open.
    const own = s.withAccounts([p.bob], async () => { expect(held).toBe(false); await s.updateOwner(p.bob, { displayName: 'after' }); });
    release();
    await Promise.all([open, own]);
    expect([(await s.getOwner(p.alice))?.displayName, (await s.getOwner(p.bob))?.displayName]).toEqual(['inside twice', 'after']);
  });
});

/** Each update that writes a whole row: how to make a row, two fields to change, and how to read it. */
interface Whole { make: () => Promise<string>; update: (id: string, u: Record<string, unknown>) => Promise<unknown>; read: (id: string) => Promise<unknown>; first: Record<string, unknown>; second: Record<string, unknown>; kept: string }
const agentOf = async () => (await people(s)).star;
const WHOLE_ROWS: Record<string, Whole> = {
  updateAgent: {
    make: agentOf, update: (id, u) => s.updateAgent(id, u as never), read: id => s.getAgent(id),
    first: { stoppedAt: '2026-12-25T10:00:00.000Z' }, second: { lastSeen: '2026-12-25T10:00:01.000Z' }, kept: 'platformVersion',
  },
  updateOwner: {
    make: async () => (await people(s)).alice, update: (id, u) => s.updateOwner(id, u as never), read: id => s.getOwner(id),
    first: { disabledAt: '2026-12-25T10:00:00.000Z' }, second: { managedBy: 'sso:acme' }, kept: 'displayName',
  },
  updateSsoConnection: {
    make: async () => {
      const id = `acme-${randomUUID().slice(0, 8)}`;
      await s.createSsoConnection({ id, name: 'Acme', organismId: null, domains: ['acme.example'], saml: null, allowIdpInitiated: false, loginVisibility: 'listed', createdBy: 'alice', createdAt: now(), updatedAt: now() } as never);
      return id;
    },
    update: (id, u) => s.updateSsoConnection(id, u as never), read: id => s.getSsoConnection(id),
    first: { scimTokenHash: 'new-hash' }, second: { lastLoginAt: '2026-12-25T10:00:01.000Z' }, kept: 'organismId',
  },
  updateOnboarding: {
    make: async () => {
      const gaii = `star#alice${randomUUID().slice(0, 8)}@${NODE}`;
      await s.createOnboarding({ agentGaii: gaii, status: 'in_progress', startedAt: now(), steps: [] } as never);
      return gaii;
    },
    update: (id, u) => s.updateOnboarding(id, u as never), read: id => s.getOnboarding(id),
    first: { status: 'completed' }, second: { readinessScore: 70 }, kept: 'completedAt',
  },
  updateConsent: {
    make: async () => {
      const id = randomUUID();
      await s.createConsent({ id, ownerGaii: `alice@${NODE}`, dataPattern: 'notes.*', recipient: `bob@${NODE}`, purpose: 'share', scope: 'local', expires: null, status: 'active', grantedAt: now(), revokedAt: null } as never);
      return id;
    },
    update: (id, u) => s.updateConsent(id, u as never), read: id => s.getConsent(id),
    first: { status: 'revoked' }, second: { metadata: { grantedBy: 'alice' } }, kept: 'expires',
  },
  updateEmailVerification: {
    make: () => code(), update: (id, u) => s.updateEmailVerification(id, u as never), read: id => s.getEmailVerification(id),
    first: { status: 'expired' }, second: { attempts: 3 }, kept: 'verifiedAt',
  },
  updateChatInstance: {
    make: async () => {
      const id = `claude-app#alice${randomUUID().slice(0, 8)}@${NODE}`;
      await s.createChatInstance({ id, platform: 'claude', appName: 'app', ownerName: 'alice', ghii: `alice@${NODE}`, nodeId: NODE, isAnonymous: false, createdAt: now(), lastSeen: now() } as never);
      return id;
    },
    update: (id, u) => s.updateChatInstance(id, u as never), read: id => s.getChatInstance(id),
    first: { agentGaii: `star#alice@${NODE}` }, second: { lastSeen: '2026-12-25T10:00:01.000Z' }, kept: 'mcpClientId',
  },
};

describe.each(Object.entries(WHOLE_ROWS))('%s', (_name, w) => {
  it('two updates that waited for the same transaction both stay', async () => {
    const id = await w.make();
    await whileOpen(() => Promise.all([w.update(id, w.first), w.update(id, w.second)]));
    expect(await w.read(id)).toMatchObject({ ...w.first, ...w.second });
  });

  it('a field given as undefined keeps what is stored, as on PostgreSQL, and null clears it', async () => {
    const id = await w.make();
    const value = /At$|expires/.test(w.kept) ? '2026-12-25T09:00:00.000Z' : 'stored';
    await w.update(id, { [w.kept]: value });
    await w.update(id, { ...w.second, [w.kept]: undefined });
    expect(await w.read(id)).toMatchObject({ ...w.second, [w.kept]: value });
    await w.update(id, { [w.kept]: null });
    expect(((await w.read(id)) as Record<string, unknown>)[w.kept] ?? null).toBeNull();
  });
});

/** The body of every method in sqlite/methods, and of every function in sqlite/repos, by name. */
function bodies(dir: 'methods' | 'repos'): Map<string, string> {
  const base = new URL(`../../src/storage/providers/sqlite/${dir}/`, import.meta.url);
  const out = new Map<string, string>();
  for (const file of readdirSync(base).filter(f => f.endsWith('.ts'))) {
    const visit = (n: ts.Node): void => {
      if ((ts.isMethodDeclaration(n) || ts.isFunctionDeclaration(n)) && n.name && n.body) out.set(n.name.getText(), n.body.getText());
      ts.forEachChild(n, visit);
    };
    visit(ts.createSourceFile(file, readFileSync(new URL(file, base), 'utf8'), ts.ScriptTarget.Latest, true));
  }
  return out;
}
// The delete of an expired row is a function of its own (repos/memory-removal.ts), which the reads call.
const WRITES = /\.run\(|\bdelete(Row|Rows|Absent)\w*\(|\b(INSERT (OR|INTO)|UPDATE \w+ SET|DELETE FROM|REPLACE INTO)\b/;

describe('the list of reads that do not wait', () => {
  const methods = bodies('methods');
  const repos = bodies('repos');

  it('names methods that exist, and none of them writes except the ones that clear an expired row', () => {
    const proto = SqliteStorage.prototype as unknown as Record<string, unknown>;
    for (const name of [...OTHER_READS, ...READS_THAT_CLEAR]) expect(typeof proto[name], name).toBe('function');
    const writing = [...methods].filter(([name]) => passesOpenTransaction(name)).filter(([, body]) => {
      const called = [...body.matchAll(/\b(?:\w+Repo|repo)\.(\w+)\(/g)].map(m => repos.get(m[1]) ?? '');
      return [body, ...called].some(b => WRITES.test(b));
    }).map(([name]) => name);
    expect(writing.sort()).toEqual([...READS_THAT_CLEAR].sort());
  });

  it('no method reads a row with an await and then writes it whole', () => {
    // The row's own values are used after the await; a method that only asks whether the row exists is not one.
    const paused = [...methods].filter(([, body]) => /const (existing|cap|current) = await this\.get\w+\([^;]*;[\s\S]*(\.\.\.\1\b|\b\1\.)/.test(body) && WRITES.test(body) && !/transaction\(/.test(body)).map(([name]) => name);
    expect(paused).toEqual([]);
  });
});
