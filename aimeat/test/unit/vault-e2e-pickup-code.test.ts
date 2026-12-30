/**
 * @file vault-e2e-pickup-code.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The pickup code of a new end-to-end share (security review portion 98). The code derives the
 *   key that wraps the share's content, and the wrapped key is stored, so the code itself has to be long
 *   enough: the limit on wrong codes holds only for calls to the node. Open and sealed shares keep the short
 *   code, whose guesses the node counts.
 *
 *   FAIL FIRST on the code before: public/js/vault-crypto.js made one code of about 37 bits for every share.
 *   USE KEPT: a share made with a short code before still opens, and the long code is read without case and
 *   with spaces, as the short one is.
 * @structure size and shape · a long code from making to opening, through the services · a short code
 * @usage node node_modules/vitest/vitest.mjs run test/unit/vault-e2e-pickup-code.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomBytes } from 'node:crypto';
// @ts-expect-error a browser module under public/ with no declaration file
import * as vault from '../../public/js/vault-crypto.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { createShare } from '../../src/services/secret-shares/service.js';
import { pickupShare } from '../../src/services/secret-shares/pickup.js';

const NODE = 'code-node';
const config = {
  nodeId: NODE, baseUrl: 'http://localhost:40999', encryptionKey: randomBytes(32).toString('hex'), secretShareCheck: false,
} as unknown as AimeatConfig;
const CONTENT = { format: 'text', text: 'the-alarm-code' };
let storage: Storage;

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  const at = new Date().toISOString();
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
  await storage.createGHII({
    username: 'alice', nodeId: NODE, ghii: `alice@${NODE}`, displayName: 'alice', verificationLevel: 0,
    ownerName: 'alice', totpEnabled: false, morselBalance: 0, loginCount: 0, createdAt: at, updatedAt: at,
  } as never);
}, 60_000);
afterAll(async () => { await (storage as unknown as { close?: () => void | Promise<void> }).close?.(); });

/** What the Vault page sends for an end-to-end share with a code, and what the pickup page does with the code. */
async function shareAndOpen(code: string, typed: string): Promise<unknown> {
  const deps = { storage, config };
  const sealed = await vault.sealForRecipients(CONTENT, [], code);
  const alice = callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] }, NODE, storage);
  const made = await createShare(deps, alice, { name: 'ALARM', protection: 'e2e', recipients: { code: true }, retention: 'once', ...sealed });
  if (!made.ok) throw new Error(made.message);
  const derived = await vault.deriveCode(typed, sealed.code_salt);
  const got = await pickupShare(deps, null, made.data.share.id, { code_verifier: derived.verifier }, '203.0.113.9');
  if (!got.ok) throw new Error(got.message);
  return vault.openContent(got.data.envelope!, await vault.unwrapWithCode(got.data.wrapped_keys![0].wrapped, derived.key));
}

describe('the pickup code of an end-to-end share', () => {
  it('a new one is long enough to stand without the node\'s count of wrong codes', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 50; i++) {
      const code = vault.newE2ePickupCode();
      const parts: string[] = code.split('-');
      const words = parts.filter((p) => /^[A-Z]+$/.test(p)).length;
      const digits = parts.filter((p) => /^\d+$/.test(p)).join('').length;
      // The word list has 64 words: 6 bits each, and a digit is worth 3.3.
      expect(words * 6 + digits * Math.log2(10)).toBeGreaterThan(70);
      expect(words + parts.filter((p) => /^\d{4}$/.test(p)).length).toBe(parts.length);
      seen.add(code);
    }
    expect(seen.size).toBe(50);
  });

  it('a long code opens the share it was made for, typed in small letters with spaces', async () => {
    const code = vault.newE2ePickupCode();
    expect(await shareAndOpen(code, `  ${code.toLowerCase().replace(/-/g, ' ')} `)).toEqual(CONTENT);
  }, 30_000);

  it('USE KEPT: a share made with the short code still opens', async () => {
    expect(await shareAndOpen('KARHU-7215-SUMU-VALO-KIVI', 'karhu 7215 sumu valo kivi')).toEqual(CONTENT);
  }, 30_000);
});
