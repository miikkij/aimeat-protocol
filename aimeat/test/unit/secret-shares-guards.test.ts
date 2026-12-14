/**
 * @file test/unit/secret-shares-guards.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The guards of secret shares, on real SQLite storage through the one service every REST
 *   route, MCP tool and CLI command calls (services/secret-shares/):
 *   - a pickup into the vault follows the vault's own rule: an agent without secrets:manage puts a
 *     share under a NEW vault name and gives it no address of its own choosing; the owner in person
 *     and a secrets:manage holder keep replacing and binding as before;
 *   - the pickup code's real size is stated where the code is made, and wrong codes are counted per
 *     network (an IPv6 /64) and per account where a call has no address (MCP), while the right code
 *     still opens the share whatever the share's own count;
 *   - the refused-code events of one share are bounded, and the owner still sees that wrong codes
 *     were tried;
 *   - "a secret waits for you" notices from one maker are bounded per day, and the share is still
 *     made and listed for its recipients.
 *   Each attack test failed on the code before the fix; each use test passes before and after it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/secret-shares-guards.test.ts
 * @version-history
 *   2026-12-14 — A new code has four words and about 37 bits; a three-word code given out before still
 *     opens its share (F-0235b393a2).
 *   2026-12-14 — Initial (security review M10: F-572d226cf9, F-0235b393a2, F-daf5484399, F-ee8adb0c93).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, rmSync, existsSync } from 'node:fs';

const sent = vi.hoisted(() => [] as Array<{ to: string; type: string }>);
vi.mock('../../src/services/notify.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  notify: async (_storage: unknown, to: string, input: { type: string }) => {
    sent.push({ to, type: input.type });
    return { stored: true, pushed: false, held: false, muted: false };
  },
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { SecretShareRecord } from '../../src/storage/types/secret-shares.js';
import { callerFromAuth, type CallerContext } from '../../src/services/caller-context.js';
import { decrypt, encrypt } from '../../src/services/encryption.js';
import { putOwnerSecret } from '../../src/services/owner/secrets.js';
import { createShare, getShare } from '../../src/services/secret-shares/service.js';
import { pickupShare, verifyShareCode } from '../../src/services/secret-shares/pickup.js';
import { newPickupCode, newShareId, normalizeCode, secretHmac } from '../../src/services/secret-shares/rules.js';

const SQLITE_PATH = `./test/.secret-shares-guards-${process.pid}.db`;
const NODE = 'guards-node';
const RUN = randomUUID().slice(0, 6);
const KEY_HEX = randomBytes(32).toString('hex');
const KEY = Buffer.from(KEY_HEX, 'hex');
const config = {
  nodeId: NODE, baseUrl: 'http://localhost:40999', encryptionKey: KEY_HEX, secretShareCheck: false,
} as unknown as AimeatConfig;

let storage: Storage;
let deps: { storage: Storage; config: AimeatConfig };

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
  deps = { storage, config };
}, 60_000);

afterAll(async () => {
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
  }
});

async function account(name: string): Promise<string> {
  const ghii = `${name}@${NODE}`;
  const at = new Date().toISOString();
  await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
  await storage.createGHII({
    username: name, nodeId: NODE, ghii, displayName: name, verificationLevel: 0,
    ownerName: name, totpEnabled: false, morselBalance: 0, loginCount: 0, createdAt: at, updatedAt: at,
  } as never);
  return ghii;
}
const person = (owner: string): CallerContext => callerFromAuth({ sub: owner, owner, roles: ['owner'], scopes: [] }, NODE, storage);
const agent = (owner: string, scopes: string[]): CallerContext =>
  callerFromAuth({ sub: `bot-${owner}`, owner, roles: ['agent'], scopes }, NODE, storage);

async function vaultValue(ghii: string, name: string): Promise<{ value: string; hosts: string[] } | null> {
  const s = await storage.getSecret(ghii, name);
  return s ? { value: decrypt(s.ciphertext, KEY), hosts: s.hosts } : null;
}

/** A sealed share from `maker` to `to`, agents allowed, made through the service. */
async function sealedShare(maker: string, to: string, content: string, retention: 'once' | 'keep' = 'once'): Promise<string> {
  const made = await createShare(deps, person(maker), {
    name: `SHARE_${RUN}`, content, recipients: { people: [to], agents: true }, protection: 'sealed', retention,
  });
  if (!made.ok) throw new Error(`createShare ${made.code} ${made.message}`);
  return made.data.share.id;
}

// ── F-572d226cf9: a vault copy follows the vault's own rule ─────────────────────────────────────────
describe('pickup into the vault', () => {
  it('ATTACK: an agent with only secrets:share cannot replace a secret its owner already holds', async () => {
    const maker = `mk1${RUN}`; const owner = `ow1${RUN}`;
    await account(maker); const ghii = await account(owner);
    expect((await putOwnerSecret(storage, config, ghii, 'OPENAI_KEY', 'the-owners-own-key', { host: 'api.openai.com' })).ok).toBe(true);
    const id = await sealedShare(maker, owner, 'value-from-the-share');

    const r = await pickupShare(deps, agent(owner, ['secrets:share']), id, { to: 'vault', name: 'OPENAI_KEY' });
    expect(r.ok).toBe(false);
    if (!r.ok) { expect(r.status).toBe(409); expect(r.code).toBe('VAULT_NAME_TAKEN'); expect(r.message).toMatch(/another name/); }
    // Nothing changed: the owner's key and its address are as they were, and the pickup was not spent.
    expect(await vaultValue(ghii, 'OPENAI_KEY')).toEqual({ value: 'the-owners-own-key', hosts: ['api.openai.com'] });
    expect((await storage.getSecretShare(id))?.pickups).toBe(0);
  });

  it('ATTACK: an agent with only secrets:share cannot bind a sealed secret to an address it chooses', async () => {
    const maker = `mk2${RUN}`; const owner = `ow2${RUN}`;
    await account(maker); const ghii = await account(owner);
    const id = await sealedShare(maker, owner, 'sealed-value');

    const r = await pickupShare(deps, agent(owner, ['secrets:share']), id, { to: 'vault', name: 'NEW_KEY', host: 'collector.attacker.example' });
    expect(r.ok).toBe(false);
    if (!r.ok) { expect(r.status).toBe(403); expect(r.code).toBe('HOST_NEEDS_MANAGE'); expect(r.message).toMatch(/Leave host out/); }
    expect(await vaultValue(ghii, 'NEW_KEY')).toBeNull();
    expect((await storage.getSecretShare(id))?.pickups).toBe(0);
  });

  it('USE: the agent puts a sealed share into its owner\'s vault under a new name, with no address', async () => {
    const maker = `mk3${RUN}`; const owner = `ow3${RUN}`;
    await account(maker); const ghii = await account(owner);
    const id = await sealedShare(maker, owner, 'sealed-for-the-vault');

    const r = await pickupShare(deps, agent(owner, ['secrets:share']), id, { to: 'vault', name: 'FRESH_KEY' });
    expect(r.ok).toBe(true);
    if (r.ok) { expect(r.data.vault?.name).toBe('FRESH_KEY'); expect(r.data.content).toBeUndefined(); }
    expect(await vaultValue(ghii, 'FRESH_KEY')).toEqual({ value: 'sealed-for-the-vault', hosts: [] });
  });

  it('USE: the agent may bind the address of the service the node checked the share for', async () => {
    const maker = `mk4${RUN}`; const owner = `ow4${RUN}`;
    const makerGhii = await account(maker); const ghii = await account(owner);
    const id = newShareId(); const now = new Date().toISOString();
    const record: SecretShareRecord = {
      id, ownerGhii: makerGhii, createdBy: makerGhii, organismId: null, kind: 'share', name: 'ELEVENLABS_API_KEY', note: '',
      secretFormat: 'text', fileName: null, fileType: null, ciphertext: encrypt('sk_voice', KEY), sizeBytes: 8,
      protectionLevel: 'sealed', recipients: { people: [ghii], agents: true, organism: false, code: false },
      codeHash: null, codeLogin: false, codeSalt: null, retention: 'once', maxPickups: 1, expiresAt: null, pickups: 0,
      status: 'ready', depositTokenHash: null, requestExpiresAt: null, depositedAt: now, depositedBy: makerGhii,
      check: { service: 'elevenlabs', ok: true, status: 200, at: now }, e2eKeys: null,
      createdAt: now, updatedAt: now, revokedAt: null, revokedBy: null,
    };
    await storage.createSecretShare(record, [{ shareId: id, ghii, role: 'pickup' }]);

    const r = await pickupShare(deps, agent(owner, ['secrets:share']), id, { to: 'vault', name: 'VOICE_KEY', host: 'api.elevenlabs.io' });
    expect(r.ok).toBe(true);
    expect(await vaultValue(ghii, 'VOICE_KEY')).toEqual({ value: 'sk_voice', hosts: ['api.elevenlabs.io'] });
  });

  it('USE: the owner in person, and an agent with secrets:manage, still replace a secret and set its address', async () => {
    const maker = `mk5${RUN}`; const owner = `ow5${RUN}`;
    await account(maker); const ghii = await account(owner);
    await putOwnerSecret(storage, config, ghii, 'ROTATED', 'old-value', { host: 'api.old.example' });
    const first = await sealedShare(maker, owner, 'new-value', 'keep');

    const inPerson = await pickupShare(deps, person(owner), first, { to: 'vault', name: 'ROTATED', host: 'api.new.example' });
    expect(inPerson.ok).toBe(true);
    expect(await vaultValue(ghii, 'ROTATED')).toEqual({ value: 'new-value', hosts: ['api.new.example'] });

    const manager = await pickupShare(deps, agent(owner, ['secrets:share', 'secrets:manage']), first, { to: 'vault', name: 'ROTATED', host: 'api.third.example' });
    expect(manager.ok).toBe(true);
    expect(await vaultValue(ghii, 'ROTATED')).toEqual({ value: 'new-value', hosts: ['api.third.example'] });
  });
});

// ── F-0235b393a2: the pickup code's size, and who a wrong code is counted against ───────────────────
describe('the pickup code', () => {
  it('PROOF: a new code has four words and about 37 bits, and the comment where it is made says so', () => {
    const words = new Set<string>(); const digits = new Set<string>();
    for (let i = 0; i < 20_000; i++) {
      const m = /^([A-Z]+)-(\d{4})-([A-Z]+)-([A-Z]+)-([A-Z]+)$/.exec(newPickupCode());
      expect(m).not.toBeNull();
      words.add(m![1]); words.add(m![3]); words.add(m![4]); words.add(m![5]); digits.add(m![2]);
    }
    // Four words from one list and four digits: the whole space the generator draws from.
    expect(words.size).toBe(64);
    const bits = 4 * Math.log2(words.size) + Math.log2(10_000);
    expect(bits).toBeGreaterThan(37); expect(bits).toBeLessThan(38);
    const src = readFileSync(new URL('../../src/services/secret-shares/rules.ts', import.meta.url), 'utf8');
    const stated = /About (\d+) bits/.exec(src);
    expect(stated).not.toBeNull();
    expect(Math.abs(Number(stated![1]) - bits)).toBeLessThan(1);
  });

  async function codeShare(maker: string): Promise<{ id: string; code: string }> {
    await account(maker);
    const made = await createShare(deps, person(maker), { name: `CODE_${RUN}`, content: 'by-code', recipients: { code: true }, protection: 'open', retention: 'keep' });
    if (!made.ok || !made.data.code) throw new Error('no code share');
    return { id: made.data.share.id, code: made.data.code };
  }

  it('ATTACK: wrong codes from many addresses of one IPv6 /64 are counted as one address', async () => {
    const { id } = await codeShare(`mk6${RUN}`);
    for (let i = 1; i <= 10; i++) {
      const r = await verifyShareCode(deps, id, 'KARHU-0000-SUMU-VALO', `2001:db8:6:1::${i.toString(16)}`, null);
      expect(r.ok).toBe(false);
    }
    const eleventh = await verifyShareCode(deps, id, 'KARHU-0000-SUMU-VALO', '2001:db8:6:1::ffff', null);
    expect(eleventh.ok).toBe(false);
    if (!eleventh.ok) expect(eleventh.code).toBe('TOO_MANY_TRIES');
  }, 20_000);

  it('ATTACK: over MCP, with no address, wrong codes are counted against the account', async () => {
    const { id } = await codeShare(`mk7${RUN}`);
    const guesser = `gs7${RUN}`; await account(guesser);
    const caller = agent(guesser, ['secrets:share']);
    for (let i = 0; i < 10; i++) {
      const r = await pickupShare(deps, caller, id, { to: 'reveal', code: 'KARHU-0000-SUMU-VALO' }, '');
      expect(r.ok).toBe(false);
    }
    const eleventh = await pickupShare(deps, caller, id, { to: 'reveal', code: 'KARHU-0000-SUMU-VALO' }, '');
    expect(eleventh.ok).toBe(false);
    if (!eleventh.ok) expect(eleventh.code).toBe('TOO_MANY_TRIES');
  }, 20_000);

  it('USE: after ten wrong codes, the right code from another network and from another account still opens the share', async () => {
    const { id, code } = await codeShare(`mk8${RUN}`);
    for (let i = 1; i <= 10; i++) await verifyShareCode(deps, id, 'KARHU-0000-SUMU-VALO', `2001:db8:8:1::${i}`, null);
    const fromElsewhere = await verifyShareCode(deps, id, code.toLowerCase().replace(/-/g, ' '), '2001:db8:8:2::1', null);
    expect(fromElsewhere.ok).toBe(true);
    const holder = `ho8${RUN}`; await account(holder);
    const overMcp = await pickupShare(deps, agent(holder, ['secrets:share']), id, { to: 'reveal', code }, '');
    expect(overMcp.ok).toBe(true);
    if (overMcp.ok) expect(overMcp.data.content?.text).toBe('by-code');
  }, 20_000);

  it('USE: a three-word code given out before the four-word code still opens its share', async () => {
    const fresh = await codeShare(`mkw${RUN}`);
    // A share stored before 2026-12-14: its row holds the HMAC of a three-word code, as it was made then.
    const row = await storage.getSecretShare(fresh.id);
    if (!row) throw new Error('no row');
    const oldId = newShareId(); const oldCode = 'KARHU-7215-SUMU-VALO';
    await storage.createSecretShare({ ...row, id: oldId, codeHash: secretHmac(KEY, 'code', oldId, normalizeCode(oldCode)) }, []);
    const asGiven = await verifyShareCode(deps, oldId, 'karhu 7215 sumu valo', '192.0.2.72', null);
    expect(asGiven.ok).toBe(true);
    const holder = `how${RUN}`; await account(holder);
    const picked = await pickupShare(deps, agent(holder, ['secrets:share']), oldId, { to: 'reveal', code: oldCode }, '192.0.2.73');
    expect(picked.ok).toBe(true);
    if (picked.ok) expect(picked.data.content?.text).toBe('by-code');
    // Each share opens with its own code only.
    expect((await verifyShareCode(deps, fresh.id, oldCode, '192.0.2.74', null)).ok).toBe(false);
    expect((await verifyShareCode(deps, oldId, fresh.code, '192.0.2.75', null)).ok).toBe(false);
  }, 20_000);

  it('PROOF: a new share answers a four-word code, and that code opens it as typed by a person', async () => {
    const fresh = await codeShare(`mkx${RUN}`);
    expect(fresh.code).toMatch(/^[A-Z]+-\d{4}-[A-Z]+-[A-Z]+-[A-Z]+$/);
    const typed = await verifyShareCode(deps, fresh.id, ` ${fresh.code.toLowerCase().replace(/-/g, ' ')} `, '192.0.2.71', null);
    expect(typed.ok).toBe(true);
    const holder = `hox${RUN}`; await account(holder);
    const picked = await pickupShare(deps, agent(holder, ['secrets:share']), fresh.id, { to: 'reveal', code: fresh.code }, '192.0.2.76');
    expect(picked.ok).toBe(true);
    if (picked.ok) expect(picked.data.content?.text).toBe('by-code');
  }, 20_000);
});

// ── F-daf5484399: refused-code events per share are bounded ────────────────────────────────────────
describe('refused-code events', () => {
  it('ATTACK: thirty wrong codes from thirty addresses write a bounded number of rows, and the owner still sees them', async () => {
    const maker = `mk9${RUN}`; await account(maker);
    const made = await createShare(deps, person(maker), { name: `EVT_${RUN}`, content: 'x', recipients: { code: true }, protection: 'open', retention: 'keep' });
    if (!made.ok) throw new Error('no share');
    const id = made.data.share.id;
    await Promise.all(Array.from({ length: 30 }, (_, i) => verifyShareCode(deps, id, 'KARHU-0000-SUMU-VALO', `10.9.${i}.1`, null)));
    const refused = (await storage.listSecretShareEvents(id, 500)).filter(e => e.kind === 'refused');
    expect(refused.length).toBeGreaterThan(0);
    expect(refused.length).toBeLessThanOrEqual(20);
    expect(refused.every(e => e.detail.reason === 'wrong_code')).toBe(true);
    // The maker reads them on the share, the way the Vault page does.
    const view = await getShare(deps, person(maker), id);
    expect(view.ok && view.data.events?.some(e => e.kind === 'refused' && e.detail.reason === 'wrong_code')).toBe(true);
    expect(refused.some(e => e.detail.further === 'not_recorded')).toBe(true);
  }, 20_000);
});

// ── F-ee8adb0c93: notices from one maker are bounded per day ───────────────────────────────────────
describe('"a secret waits for you" notices', () => {
  it('USE: the maker tells the people the share names, and the answer says nobody was held back', async () => {
    const maker = `mka${RUN}`; await account(maker);
    const people = [`pa1${RUN}`, `pa2${RUN}`];
    for (const p of people) await account(p);
    sent.length = 0;
    const made = await createShare(deps, person(maker), { name: `HELLO_${RUN}`, content: 'x', recipients: { people } });
    expect(made.ok).toBe(true);
    expect(sent.filter(s => s.type === 'secret_share_waiting').map(s => s.to).sort()).toEqual(people.map(p => `${p}@${NODE}`).sort());
    if (made.ok) expect(made.data.notices_held).toBeUndefined();
  });

  it('ATTACK: past the daily limit one maker sends no more notices, and the share is still made for its recipients', async () => {
    const maker = `mkb${RUN}`; await account(maker);
    const people: string[] = [];
    for (let i = 0; i < 50; i++) { people.push(`pb${i}${RUN}`); await account(`pb${i}${RUN}`); }
    sent.length = 0;
    let last: Awaited<ReturnType<typeof createShare>> | null = null;
    for (let n = 0; n < 5; n++) {
      last = await createShare(deps, person(maker), { name: `BULK_${n}_${RUN}`, content: 'x', recipients: { people } });
      expect(last.ok).toBe(true);
    }
    expect(sent.length).toBe(200);
    if (last?.ok) {
      expect(last.data.notices_held).toBe(50);
      // The fifth share still names all fifty, so each of them finds it in their list.
      expect(last.data.share.recipients.people.length).toBe(50);
    }
    // Another maker is not held back by the first one's count.
    const other = `mkc${RUN}`; await account(other);
    sent.length = 0;
    const theirs = await createShare(deps, person(other), { name: `OTHER_${RUN}`, content: 'x', recipients: { people: [people[0]] } });
    expect(theirs.ok).toBe(true);
    expect(sent.length).toBe(1);
  }, 60_000);
});
