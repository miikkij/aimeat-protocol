/**
 * @file test/unit/docsign-erasure-every-call.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The erasure of an account at EVERY storage call of a signing operation (security review
 *   portion 51; services/docsign/internal/account-mark.ts). A test that picks one moment proves that moment. This
 *   one runs each operation once to count its storage calls, then once per call with the erasure
 *   committed just before that call, and reads every table: nothing may stand under the erased name
 *   except a request another person made, which names its parties and stays with its maker.
 *
 *   The operations: a request is made (by the person, their agent, their ecosystem app), is made by
 *   somebody else for the person, is mailed to an address, is signed, is signed with a wallet (start,
 *   answer, refused answer), is cancelled and is deleted.
 *
 *   One operation shares one database, because opening one costs ten times an erasure. Every call gets
 *   two accounts of its own in it, with names of equal length, so no name is part of another.
 *
 *   What the erasure itself left is collected as a finding and never asserted inside the operation: an
 *   operation may catch an error of a call it can do without (a notice), and the assertion with it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/docsign-erasure-every-call.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { createHash, createPrivateKey, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type Database from 'better-sqlite3';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { callerFromAuth, type CallerContext } from '../../src/services/caller-context.js';
import { writeStorageFile } from '../../src/services/stored-files/write.js';
import { fileTarget, setLabel } from '../../src/services/classification/labels.js';
import { createRequest, signRequest, cancelRequest, deleteRequest, type DocSignRecord } from '../../src/services/docsign/records.js';
import { sha256Hex } from '../../src/services/docsign/statement.js';
import { createRequestAndMail } from '../../src/services/docsign/email-link-mail.js';
import { startWalletSignature, walletSessionFor, answerWalletResponse } from '../../src/services/docsign/eudi.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { plainPdf, appendSignature, makeCert, name, newRsa } from '../fixtures/docsign/pdf-sign.js';

const FIX = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'docsign');
const NODE = 'node-dv51';
const BORN = '2026-01-01T00:00:00.000Z';
const PDF = plainPdf('A contract');
const doc = { sha256: createHash('sha256').update(PDF).digest('hex'), name: 'contract.pdf', size: PDF.length };

const config: AimeatConfig = {
  ...loadConfig({}).config, nodeId: NODE, baseUrl: 'http://localhost:40251', docsignEnabled: true, docsignEudiEnabled: true, docsignOnlineChecks: false,
  docsignEudiRpCredentialPath: join(FIX, 'eudi-rp-test.txt'), docsignTrustAnchorsPath: join(FIX, 'wallet-ca-anchor.txt'), docsignAppUrl: '',
  docsignMaxOpenRequests: 5, classificationMode: 'all',
};

let signedBy: (who: string) => Buffer;
beforeAll(() => {
  setThisNodeId(NODE);
  const text = readFileSync(join(FIX, 'wallet-ca-test.txt'), 'utf8');
  const at = text.indexOf('-----BEGIN CERTIFICATE-----');
  const caKey: KeyObject = createPrivateKey(text.slice(0, at));
  const caCert = Buffer.from(text.slice(at).replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64');
  const key = newRsa();
  let serial = 700;
  signedBy = (who) => appendSignature(PDF, makeCert({
    subject: name(who, 'AIMEAT Test'), issuer: name('AIMEAT Test Wallet QTSP CA', 'AIMEAT Test'), publicKey: key.publicKey, signer: caKey, ca: false, serial: serial++,
  }), key.privateKey, [caCert]);
});

/** Two accounts of one run: alice, who is erased, with an agent and an ecosystem app; and bob. */
interface Pair { alice: string; aliceGhii: string; star: string; eco: string; bob: string; bobGhii: string }

const personOf = (s: Storage, n: string) => callerFromAuth({ sub: n, owner: n, roles: ['owner'], scopes: ['*'] }, NODE, s);
const starOf = (s: Storage, p: Pair) => callerFromAuth({ sub: p.star, owner: p.alice, roles: ['agent'], scopes: ['*'] }, NODE, s);
const ecoOf = (s: Storage, p: Pair) => callerFromAuth({ sub: p.eco, owner: p.alice, roles: ['ecosystem'], scopes: ['memory:read', 'memory:write'] }, NODE, s);

async function node(): Promise<Storage> {
  const s = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  const nodeKey = await generateKeyPair();
  await s.setNodeKey(nodeKey.publicKey, nodeKey.privateKey);
  return s;
}

/** The accounts of run `n`; bob keeps the labelled document. */
async function pair(s: Storage, n: number): Promise<Pair> {
  const tag = String(n).padStart(4, '0');
  const [alice, bob] = [`alice${tag}`, `bob${tag}`];
  const [aliceGhii, bobGhii] = [`${alice}@${NODE}`, `${bob}@${NODE}`];
  for (const [who, shown] of [[alice, 'Alice Example'], [bob, 'Bob Example']] as const) {
    await s.createOwner({ name: who, displayName: shown, publicKey: 'pk', roles: ['owner'], createdAt: BORN } as never);
    await s.createGHII({ username: who, nodeId: NODE, ghii: `${who}@${NODE}`, displayName: shown, ownerName: who, verificationLevel: 0, totpEnabled: false, createdAt: BORN, updatedAt: BORN } as never);
  }
  const star = `star#${aliceGhii}`;
  await s.createAgent({ name: 'star', owner: alice, gaii: star, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: ['*'], createdAt: BORN, lastSeen: BORN } as never);
  expect((await writeStorageFile({ storage: s, config }, bobGhii, { key: 'contract.pdf', data: PDF, mimeType: 'application/pdf', visibility: 'private' })).ok).toBe(true);
  await setLabel({ storage: s, config }, { principal: bobGhii, ownerGhii: bobGhii, ownerName: bob, kind: 'human' }, fileTarget(bobGhii, 'contract.pdf'), { label: 'luottamuksellinen' });
  return { alice, aliceGhii, star, eco: `eco:drum-news#${aliceGhii}`, bob, bobGhii };
}

/** `storage` that runs `act` just before its `at`th call, and names the calls. */
function counted(storage: Storage, at: number, act: () => Promise<void>): { storage: Storage; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    storage: new Proxy(storage, {
      get(target, prop) {
        const value = Reflect.get(target, prop) as unknown;
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          const call = () => (value as (...a: unknown[]) => unknown).apply(target, args);
          return calls.push(String(prop)) === at ? act().then(call) : call();
        };
      },
    }),
  };
}

/** What stands under alice's name: every row that holds it, and every list keyed by its hash. */
function under(s: Storage, p: Pair): string[] {
  const db = (s as unknown as { db: Database.Database }).db;
  // The addresses as request-store.ts writes them, not read from there: a list it forgot is a finding.
  const tag = (identity: string) => sha256Hex(identity).slice(0, 40);
  const lists = new Set([`docsign.open.${tag(p.aliceGhii)}`, ...[p.aliceGhii, p.star, p.eco].map((i) => `docsign.party.${tag(i)}`)]);
  const out: string[] = [];
  for (const { name: table } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]) {
    if (/^(sqlite_|memory_fts)/.test(table)) continue; // the text index of `memory`, read through its rows
    for (const row of db.prepare(`SELECT * FROM "${table}"`).all() as Record<string, unknown>[]) {
      const key = String(row.key ?? '');
      if (table === 'memory' && lists.has(key)) { out.push(`${table} ${key}`); continue; }
      if (!JSON.stringify(row).includes(p.aliceGhii)) continue;
      // Another person's request names its parties and stays theirs, as after any erasure.
      if (table === 'memory' && key.startsWith('docsign.req.') && (JSON.parse(String(row.value)) as DocSignRecord).createdBy === p.bobGhii) continue;
      out.push(`${table} ${JSON.stringify(row).slice(0, 300)}`);
    }
  }
  return out;
}

const signaturesOf = async (s: Storage, rid: string) =>
  ((await s.getMemory('sys:docsign', `docsign.req.${rid}`))?.value as DocSignRecord | undefined)?.signatures ?? {};

interface Operation {
  /** Before the calls are counted; answers the request's id, and a session's after a space. */
  prepare?: (s: Storage, p: Pair) => Promise<string>;
  run: (s: Storage, p: Pair, prepared: string) => Promise<unknown>;
}

const make = (s: Storage, caller: CallerContext, parties: string[], source?: { owner: string; key: string }) =>
  createRequest({ storage: s, config }, caller, { title: 't', document: { ...doc, ...(source ? { source } : {}) }, parties });
const bobsRequest = (partiesOf: (p: Pair) => string[], labelled = true) => async (s: Storage, p: Pair): Promise<string> =>
  (await make(s, personOf(s, p.bob), [p.bobGhii, ...partiesOf(p)], labelled ? { owner: p.bobGhii, key: 'contract.pdf' } : undefined)).id;
const alicesRequest = async (s: Storage, p: Pair): Promise<string> => (await make(s, personOf(s, p.alice), [p.aliceGhii, p.star, p.bobGhii])).id;

/** The answer in a process that holds the session itself, so the erasure here does not close it. */
const answer = (pdf: () => Buffer): Operation => ({
  prepare: async (s, p) => {
    const rid = await bobsRequest(() => [p.aliceGhii])(s, p);
    const started = await startWalletSignature({ storage: s, config }, personOf(s, p.alice), rid, { bytes: PDF, name: 'contract.pdf' });
    return `${rid} ${started.session_id}`;
  },
  run: (s, _p, prepared) => {
    const session = { ...walletSessionFor(prepared.split(' ')[1]!, { kind: 'open' }) };
    return answerWalletResponse({ storage: s, config }, session, { state: session.state, documentWithSignature: JSON.stringify([pdf().toString('base64')]) });
  },
});

const OPERATIONS: Record<string, Operation> = {
  'the person makes a request': { run: (s, p) => make(s, personOf(s, p.alice), [p.aliceGhii, p.star, p.bobGhii]) },
  'their agent makes a request': { run: (s, p) => make(s, starOf(s, p), [p.star, p.aliceGhii, p.bobGhii]) },
  'their ecosystem app makes a request': { run: (s, p) => make(s, ecoOf(s, p), [p.aliceGhii, p.star, p.bobGhii]) },
  'somebody else asks them to sign': { run: (s, p) => bobsRequest(() => [p.aliceGhii, p.star])(s, p) },
  'the person signs': { prepare: bobsRequest((p) => [p.aliceGhii]), run: (s, p, rid) => signRequest({ storage: s, config }, personOf(s, p.alice), rid, { method: 'session' }) },
  'their agent signs': { prepare: bobsRequest((p) => [p.star]), run: (s, p, rid) => signRequest({ storage: s, config }, starOf(s, p), rid, { method: 'session' }) },
  'a wallet signature starts, and the node keeps the PDF': {
    prepare: bobsRequest((p) => [p.aliceGhii], false),
    run: (s, p, rid) => startWalletSignature({ storage: s, config }, personOf(s, p.alice), rid, { bytes: PDF, name: 'contract.pdf' }),
  },
  'the wallet returns the signed PDF': answer(() => signedBy('Alice Example')),
  'the wallet returns a PDF that is refused and kept': answer(() => signedBy('Someone Else')),
  'the person cancels their request': { prepare: alicesRequest, run: (s, p, rid) => cancelRequest({ storage: s, config }, personOf(s, p.alice), rid) },
  'the person deletes their request': { prepare: alicesRequest, run: (s, p, rid) => deleteRequest({ storage: s, config }, personOf(s, p.alice), rid) },
};

describe('an erasure that commits before any one storage call of a signing operation', () => {
  it.each(Object.entries(OPERATIONS))('%s: nothing stays under the erased name', async (_what, op) => {
    const s = await node();
    // Twice without an erasure: the use works (or is refused as designed), and the calls are counted. The
    // first use in a new database also makes the lists every later one adds to, so the second is counted.
    let calls: string[] = [];
    for (const n of [0, 1]) {
      const p = await pair(s, n);
      const rid = await op.prepare?.(s, p) ?? '';
      const whole = counted(s, 0, async () => undefined);
      await op.run(whole.storage, p, rid).catch((err: { code?: string }) => { expect(err.code).toBe('NAME_MISMATCH'); });
      calls = whole.calls;
    }
    const total = calls.length;
    expect(total).toBeGreaterThan(3);

    const left: string[] = [];
    let ran = 0;
    for (let at = 1; at <= total; at++) {
      const p = await pair(s, at + 1);
      const prepared = await op.prepare?.(s, p) ?? '';
      const here = `call ${at} of ${total}, ${calls[at - 1]}`;
      let erased = false;
      const beside = counted(s, at, async () => {
        erased = true;
        const { nameReservedFor } = await eraseOwner(s, NODE, p.alice, config);
        if (nameReservedFor) left.push(`${here}: the erasure failed at ${nameReservedFor.join(', ')}`);
        for (const row of under(s, p)) left.push(`${here}, by the erasure itself: ${row}`);
      });
      const code = await op.run(beside.storage, p, prepared).then(() => 'done', (err: { code?: string }) => err.code ?? String(err));
      if (!erased) continue; // answered by the count below
      ran++;
      for (const row of under(s, p)) left.push(`${here} (${code}): ${row}`);
      // An operation that was refused gave no signature.
      if (code !== 'done' && prepared) {
        const signers = Object.keys(await signaturesOf(s, prepared.split(' ')[0]!)).filter((x) => x.endsWith(p.aliceGhii));
        if (signers.length) left.push(`${here} (${code}): the signature of ${signers.join(', ')}`);
      }
    }
    expect(left).toEqual([]);
    expect(ran, 'the erasure ran before every call').toBe(total);
  }, 20_000);

  it('a mailed request leaves neither a contact nor a mail', async () => {
    const s = await node();
    const run = (on: Storage, p: Pair) => createRequestAndMail({ storage: on, config }, personOf(on, p.alice), {
      title: 't', document: doc, parties: [p.aliceGhii], emailParties: [{ email: 'carol@example.com', name: 'Carol Customer' }],
    });
    const p = await pair(s, 0);
    let ran = false;
    const watched = new Proxy(s, {
      get(target, prop) {
        const value = Reflect.get(target, prop) as unknown;
        if (typeof value !== 'function') return value;
        return async (...args: unknown[]) => {
          if (prop === 'createOutboundContact' && !ran) { ran = true; await eraseOwner(s, NODE, p.alice, config); }
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
    await expect(run(watched, p)).rejects.toMatchObject({ code: 'ACCOUNT_GONE' });
    expect(ran).toBe(true);
    expect(under(s, p)).toEqual([]);
    // Use kept: the address of a living account is saved and the party gets its link.
    const kept = await pair(s, 1);
    const { links } = await run(s, kept);
    expect(links.map((l) => l.email)).toEqual(['carol@example.com']);
    expect((await s.findOutboundContactByEmail(kept.aliceGhii, 'carol@example.com'))?.name).toBe('Carol Customer');
  });
});
