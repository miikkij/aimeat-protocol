/**
 * @file test/unit/storage-conformance-trusted-issuer.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A trusted issuer's credentialTypes (migration 0178; security review portion 51,
 *   F-64acf4a30d) come back as stored from both providers, and an issuer without a list has none.
 * @usage cd aimeat && pnpm exec vitest run test/unit/storage-conformance-trusted-issuer.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';

requirePostgresWhenAsked('storage-conformance-trusted-issuer');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

describe.each(names)('%s', (backend) => {
  it('stores the list of credential types, and nothing for an issuer without one', async () => {
    const s = storageOf(backend);
    const issuer = (credentialTypes?: string[]) => ({
      id: randomUUID(), name: 'PID issuer', url: `https://${randomUUID()}.example`, publicKey: '{}', type: 'eudiw' as const, trusted: true,
      addedBy: 'operator', createdAt: '2026-12-23T10:00:00.000Z', ...(credentialTypes ? { credentialTypes } : {}),
    });
    const listed = issuer(['urn:eudi:pid:1', 'eu.europa.ec.eudi.pid.1']);
    const open = issuer();
    await s.createTrustedIssuer(listed);
    await s.createTrustedIssuer(open);
    const all = await s.listTrustedIssuers({ type: 'eudiw' });
    expect(all.find((i) => i.id === listed.id)).toEqual(listed);
    expect(all.find((i) => i.id === open.id)).toEqual(open);
  });
});
