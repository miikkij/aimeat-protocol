/**
 * @file test/unit/privacy-proof-name-stays.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A name written into a privacy proof stays public after the account is deleted, and the
 *   person is told so before it is too late (security review portion 72, item 7): in the answer that makes
 *   the proof, beside the name field, in the erasure plan and on the page that deletes the account, in
 *   three languages. The usage case: the deletion leaves the proof as it was signed, name included. The
 *   edge case: every kind the erasure plan names has words on the page, so none is left out there.
 * @usage cd aimeat && pnpm exec vitest run test/unit/privacy-proof-name-stays.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (security review portion 72, item 7).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import type { CallerContext } from '../../src/services/caller-context.js';
import { getAttestation } from '../../src/services/attestation/attestation.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { ERASURE_STAYS, erasurePreviewFor } from '../../src/services/owner/erasure-preview.js';
import { makeProof } from '../../src/services/privacy-proof/proof.js';
import { descriptionFor } from '../../src/tool-catalog/shape.js';

const N = 'test-node';
const ALICE = `alice@${N}`;
const NOW = new Date().toISOString();
const day = (d: number): string => new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 10);
const config = { ...loadConfig().config, nodeId: N, baseUrl: 'https://node.example' } as AimeatConfig;
const locale = (l: string) => JSON.parse(readFileSync(`locales/${l}.json`, 'utf8')) as Record<string, string>;
const page = (file: string) => readFileSync(`public/views/profile/data-wallet/${file}`, 'utf8');
let s: Storage;

beforeEach(async () => {
  s = new SqliteStorage(':memory:') as unknown as Storage;
  const kp = await generateKeyPair();
  await s.setNodeKey(kp.publicKey, kp.privateKey);
  await s.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: NOW } as never);
  await s.createGHII({ ghii: ALICE, username: 'alice', nodeId: N, ownerName: 'alice', displayName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: NOW, updatedAt: NOW } as never);
});

const make = () => makeProof({ storage: s, config }, ALICE, { from: day(5), to: day(1), in_name_of: 'Example Ltd' });

describe('the name in a privacy proof stays, and the person is told', () => {
  it('usage: the proof is as it was signed after the account is gone', async () => {
    const made = await make();
    await eraseOwner(s, N, 'alice', config);
    expect(await s.getOwner('alice')).toBeNull();
    const left = await getAttestation(s, made.proof.id);
    expect(JSON.stringify(left)).toContain('Example Ltd');
  });

  it('the answer that makes a proof says it, and so does the tool before that', async () => {
    const made = await make() as { name_note?: string };
    expect(made.name_note).toMatch(/after the account is deleted/);
    expect(descriptionFor('aimeat_privacy_proof')).toMatch(/after the account is deleted/);
  });

  it('the erasure plan says it', async () => {
    const caller = { visitor: false, anonymous: false, kind: 'owner', owner: 'alice', ownerGhii: ALICE, inPerson: true, has: () => true } as unknown as CallerContext;
    const out = await erasurePreviewFor({ storage: s, config }, caller, 'alice');
    if (!out.ok) throw new Error(out.message);
    const other = (out.data.stays as { other: Array<{ id: string; what: string }> }).other;
    expect(other.find(o => o.id === 'privacy_proofs')?.what).toMatch(/name written into it/);
  });

  it.each(['en', 'fi', 'es'])('both pages say it in %s, and no kind that stays is without its words', (l) => {
    const words = locale(l);
    expect(words['dwpage.proof.nameHint']).toMatch({ en: /delete your account/, fi: /poistanut tilisi/, es: /elimines tu cuenta/ }[l]!);
    expect(page('proof.js')).toContain("p('nameHint')");
    const shown = /const STAYS = new Set\(\[([^\]]*)\]\)/.exec(page('delete-account.js'))![1]!;
    for (const { id } of ERASURE_STAYS) {
      expect(shown).toContain(`'${id}'`);
      for (const part of ['name', 'what']) expect(words[`dwpage.del.kept.${id}.${part}`]).toBeTruthy();
    }
    expect(ERASURE_STAYS.map(x => x.id)).toContain('privacy_proofs');
  });
});
