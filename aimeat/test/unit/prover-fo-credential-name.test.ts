/**
 * @file test/unit/prover-fo-credential-name.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A credential this node signs says of a display name that it is the proven one only when it is
 *   (security review portion 44, docs/aimeat-vc-spec.md): words the account holder adds are not proven.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fo-credential-name.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, expect, it } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import type { GHIIRecord, Storage } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { recordVerification } from '../../src/services/account/verification-history.js';
import { recordVerifiedName } from '../../src/services/account-facts/verified-name.js';
import { createVcIssuerService, identityCheckOf } from '../../src/services/credentials/vc-issuer.js';

const GHII = 'carol@node-id';

async function verifiedAs(proven: string, displayName: string): Promise<boolean> {
  const storage = new SqliteStorage(':memory:') as unknown as Storage;
  const at = '2026-12-20T10:00:00.000Z';
  await recordVerification(storage, GHII, { at, level: 3, method: 'ftn', issuer: 'https://bank.example' });
  await recordVerifiedName(storage, GHII, proven, 'ftn', at);
  const issuer = createVcIssuerService({ nodeId: 'node-id', baseUrl: 'http://node.example', vcIssuerDid: '' } as unknown as AimeatConfig);
  const record = { ghii: GHII, displayName, verificationLevel: 3, createdAt: '2026-01-01T00:00:00.000Z' } as unknown as GHIIRecord;
  const c = issuer.issueIdentityCredential(record, await identityCheckOf(storage, GHII));
  return (c.credentialSubject as { displayNameVerified?: boolean }).displayNameVerified === true;
}

describe('displayNameVerified', () => {
  it('is true for the proven name, also with one given name less', async () => {
    expect(await verifiedAs('Carol Maria Laine', 'Carol Laine')).toBe(true);
  });
  it('is false when the holder wrote more than was proven', async () => {
    expect(await verifiedAs('Carol Laine', 'Carol Laine, Minister of Finance')).toBe(false);
  });
});
