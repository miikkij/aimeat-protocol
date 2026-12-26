/**
 * @file test/unit/company-signatories-same-moment.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A company's list of signatories changed twice at the same moment: by its owner and by the
 *   erasure of a person whose account a signatory is linked to (services/company-verification/
 *   signatories.ts). The second change is placed where another connection commits, right after the first
 *   one has read the list. Whichever comes first, both hold: a signatory the owner removed stays removed,
 *   and the link of an erased account is not stored again. Also who may sign by a link from before links
 *   carried a time (services/docsign/internal/company-signing.ts).
 * @usage cd aimeat && pnpm exec vitest run test/unit/company-signatories-same-moment.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 79, change prover).
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig } from '../../src/config.js';
import { callerFromAuth, type CallerContext } from '../../src/services/caller-context.js';
import { createCompany } from '../../src/services/company/company-service.js';
import { confirmSignatories, linkSignatoryAccount, releaseSignatoryAccount, removeSignatory } from '../../src/services/company-verification/signatories.js';
import { companySigningFor } from '../../src/services/docsign/internal/company-signing.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { NODE, now, people, twoProviders } from './erasure-test-kit.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('company-signatories-same-moment');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { ...loadConfig({ checkSettings: false }).config, nodeId: NODE };
const source = { kind: 'trade-register-extract', storageKey: 'x.pdf', sha256: 'aa', extractDate: null };
const entry = (id: string, name: string, account: string | null, by: string) =>
  ({ id, name, role: null, rule: 'alone', account, proposedBy: null, source, confirmedBy: by, confirmedAt: now() });
const person = (s: Storage, name: string): CallerContext => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [], via: 'session' } as never, NODE, s);

/** Bob's company with Alice, linked to her account, and Dan, who has none. */
async function world(provider: string) {
  const s = storageOf(provider);
  const p = await people(s);
  const company = await createCompany(s, p.bobGhii, { name: 'Bob Oy', slug: `bob-${randomUUID().slice(0, 8)}` } as Parameters<typeof createCompany>[2]);
  const proposal = { id: 'p1', storageKey: 'x.pdf', storageOwner: p.bobGhii, sha256: 'aa', uploadedAt: now(), extractDate: null, businessIdOnExtract: null, businessIdMatches: null, ruleText: null, readBy: null, note: null, entries: [] };
  await s.setCompanyVerification(company.id, { signatories: { list: [entry('s1', 'Alice Signer', p.aliceGhii, p.bobGhii), entry('s2', 'Dan Former', null, p.bobGhii)], proposal } } as never);
  const deps = { storage: s, config };
  return {
    s, p, company, deps, bob: person(s, p.bob),
    list: async () => (await s.getCompanyVerification(company.id))!.signatories!.list,
    /** What a request that names Alice's account as Bob Oy's signer answers. */
    signing: () => companySigningFor(s, person(s, p.bob), { id: company.id, signers: [p.aliceGhii] }, [p.aliceGhii, p.bobGhii])
      .then(() => 'may sign for Bob Oy', (e: { code?: string; message?: string }) => e.code ?? e.message),
    /** Alice's account is erased, and somebody else registers the name. */
    erase: () => eraseOwner(s, NODE, p.alice, config),
    nextHolder: () => s.createOwner({ name: p.alice, displayName: 'Another', publicKey: 'pk2', roles: ['owner'], createdAt: now() } as never),
  };
}
/** Run `then` right after the next read of the company's list, before its answer is used. */
function afterNextRead(s: Storage, then: () => Promise<unknown>): void {
  const real = s.getCompanyVerification.bind(s);
  s.getCompanyVerification = async (id: string) => {
    const out = await real(id);
    s.getCompanyVerification = real;
    await then();
    return out;
  };
}

describe.each(names)('a list of signatories changed twice at the same moment (%s)', provider => {
  it('a signatory the owner removes while an account is taken off stays removed', async () => {
    const { s, p, company, deps, bob, list } = await world(provider);
    afterNextRead(s, () => removeSignatory(deps, bob, company.id, 's2'));
    await releaseSignatoryAccount(s, p.aliceGhii);
    expect(await list()).toMatchObject([{ name: 'Alice Signer', account: null }]);
    expect(await list()).toHaveLength(1);
  }, 60_000);

  it('an account erased while the owner changes the list is not linked again', async () => {
    const { s, company, deps, bob, list, signing, erase, nextHolder } = await world(provider);
    afterNextRead(s, erase);
    await removeSignatory(deps, bob, company.id, 's2');
    expect(await list()).toMatchObject([{ name: 'Alice Signer', account: null }]);
    await nextHolder();
    expect(await signing()).toBe('NOT_A_SIGNATORY');
  }, 60_000);

  it.each([
    ['links it to a signatory', (x: Awaited<ReturnType<typeof world>>) => linkSignatoryAccount(x.deps, x.bob, x.company.id, 's2', x.p.star.split('#')[1])],
    ['confirms a list that names it', (x: Awaited<ReturnType<typeof world>>) => confirmSignatories(x.deps, x.bob, x.company.id, { proposal_id: 'p1', signatories: [{ name: 'Alice Signer', rule: 'alone', account: x.p.alice }] })],
  ])('an account erased while the owner %s is not stored', async (_what, change) => {
    const x = await world(provider);
    await x.s.setCompanyVerification(x.company.id, { signatories: { ...(await x.s.getCompanyVerification(x.company.id))!.signatories!, list: [entry('s2', 'Dan Former', null, x.p.bobGhii)] } } as never);
    afterNextRead(x.s, x.erase);
    expect(await change(x).then(() => 'stored', (e: { code?: string }) => e.code)).toBe('ACCOUNT_GONE');
    expect(JSON.stringify(await x.list())).not.toContain(x.p.alice);
  }, 60_000);

  it('KEPT: the owner links an account and confirms a list with nothing at the same moment', async () => {
    const { p, company, deps, bob, list, signing } = await world(provider);
    await removeSignatory(deps, bob, company.id, 's1');
    await linkSignatoryAccount(deps, bob, company.id, 's2', p.alice);
    expect(await list()).toMatchObject([{ id: 's2', account: p.aliceGhii }]);
    expect(await signing()).toBe('may sign for Bob Oy');
    await confirmSignatories(deps, bob, company.id, { proposal_id: 'p1', signatories: [{ name: 'Alice Signer', rule: 'alone', account: p.alice }] });
    expect(await signing()).toBe('may sign for Bob Oy');
  }, 60_000);
});

describe.each(names)('a link from before links carried a time (%s)', provider => {
  it('counts for the person who had the account when the list was confirmed, and not for the next holder', async () => {
    const { s, company, list, signing, erase, nextHolder } = await world(provider);
    expect((await list())[0]!.linkedAt).toBeUndefined();
    expect(await signing()).toBe('may sign for Bob Oy');
    const before = (await s.getCompanyVerification(company.id))!.signatories!;
    await erase();
    await nextHolder();
    // A list an erasure from before 2026-12-26 left as it was.
    await s.setCompanyVerification(company.id, { signatories: before });
    expect(await signing()).toBe('NOT_A_SIGNATORY');
  }, 60_000);
});
