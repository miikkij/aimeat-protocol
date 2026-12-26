/**
 * @file test/unit/company-booking-owner-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The erasure of an account that has a company with bookings, on each storage provider: the
 *   bookers' names leave the rows in another person's workspace inside the erasure's own transaction, and
 *   the kept company row holds no name of a signatory, in the list or in what a statement disclosed
 *   (services/owner/erasure.ts step company_bookings, storage/erased-account-records.ts).
 * @usage cd aimeat && pnpm exec vitest run test/unit/company-booking-owner-erasure.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 79).
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { MemoryRecord, OrganismMembershipRecord, OrganismRecord } from '../../src/storage/interface.js';
import { loadConfig } from '../../src/config.js';
import { createCompany } from '../../src/services/company/company-service.js';
import { putContact } from '../../src/services/company-public/booking-store.js';
import { bookingCaller } from '../../src/services/company-public/booking.js';
import { companyStatementDisclosure, issueCompanyStatement } from '../../src/services/company-verification/statement.js';
import { appendRows } from '../../src/services/workspace-rows/row-service.js';
import { grantWorkspaceRole } from '../../src/services/place/roles.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { NODE, now, people, twoProviders } from './erasure-test-kit.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('company-booking-owner-erasure');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { ...loadConfig({ checkSettings: false }).config, nodeId: NODE };
const START = new Date(Date.now() + 5 * 86_400_000).toISOString();
const ID = '0112038-9';

describe.each(names)('the erasure of a company owner (%s)', provider => {
  it('a booker\'s name leaves the row in a workspace that lives on', async () => {
    const s = storageOf(provider);
    const p = await people(s);
    const org = `org-${randomUUID().slice(0, 8)}`, ws = 'ws-1', at = now();
    await s.createOrganism({
      id: org, name: 'Org', description: 'x', type: 'project', interests: [], creatorGhii: p.bob, admins: [p.bob], members: [p.bob, p.alice], agentGaiis: [],
      boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
      moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${org}`, createdAt: at, updatedAt: at,
    } as unknown as OrganismRecord);
    for (const [name, role] of [[p.bob, 'creator'], [p.alice, 'member']]) {
      await s.createMembership({ id: `m-${org}-${name}`, organismId: org, ghii: name, role, status: 'active', joinedAt: at } as OrganismMembershipRecord);
    }
    const put = (key: string, value: unknown) => s.setMemory({ key, ownerGaii: p.bobGhii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at } as MemoryRecord);
    await put(`organism.${org}.meta.workspaces`, { workspaces: [{ id: ws, name: 'Bookings', createdAt: at, createdBy: p.bob }] });
    await put(`organism.${org}.w.${ws}.meta.manifest`, { manifestVersion: '1', name: 'Bookings', kind: 'project', objectTypes: [{ name: 'bookings', namespace: 'company.bookings', backing: 'rows', writeRole: 'member' }] });
    // Alice reads the workspace: a grant from its creator.
    await grantWorkspaceRole(s, config, { creatorGhii: p.bobGhii, orgId: org, ws, grantee: p.aliceGhii, role: 'contributor', source: 'grant', grantedBy: p.bobGhii });

    const company = await createCompany(s, p.aliceGhii, { name: 'Alice Salon', slug: `salon-${org}` } as Parameters<typeof createCompany>[2]);
    await appendRows({ storage: s, config }, bookingCaller(company, NODE, 'visitor'), {
      organismId: org, wsId: ws, space: 'bookings', rows: [{ rowId: 'bk_1', occurredAt: START, body: { id: 'bk_1', title: 'Haircut: Vera Visitor', booker_name: 'Vera Visitor', description: 'Ring twice.', status: 'confirmed', service_name: 'Haircut' } }],
    });
    await putContact(s, p.aliceGhii, company.id, 'bk_1', { name: 'Vera Visitor', email: 'vera@example.test', note: 'Ring twice.', locale: 'en', start: START, confirmed_at: at, remove_after: START, row: { organism_id: org, ws, space: 'bookings' } });

    const { deletionLog, nameReservedFor } = await eraseOwner(s, NODE, p.alice, config);
    expect(nameReservedFor ?? []).toEqual([]);
    expect(deletionLog).toContain('company_bookings:1');
    const row = await s.getWorkspaceRow(org, ws, 'company.bookings', 'bk_1');
    expect(row!.body).toMatchObject({ status: 'archived', service_name: 'Haircut' });
    expect(JSON.stringify(row)).not.toMatch(/Vera|Ring twice/);
    expect(JSON.stringify(row)).not.toContain(p.alice);
  }, 60_000);

  it('a statement discloses no signatory\'s name afterwards, and the kept company row holds none', async () => {
    const s = storageOf(provider);
    const key = await generateKeyPair();
    await s.setNodeKey(key.publicKey, key.privateKey);
    const p = await people(s);
    const company = await createCompany(s, p.aliceGhii, { name: 'Alice Salon', slug: `salon-${randomUUID().slice(0, 8)}`, businessId: ID } as Parameters<typeof createCompany>[2]);
    const at = now();
    await s.setCompanyVerification(company.id, {
      verification: { businessId: { source: 'ytj', value: ID, state: 'verified', checkedAt: at, attemptedAt: at, registeredName: 'Alice Salon', nameMatches: true, checkedName: 'Alice Salon' } },
      signatories: { list: [{ id: 's1', name: 'Sonja Signer', role: 'chair', rule: 'alone', account: null, proposedBy: null, source: { kind: 'trade-register-extract', storageKey: 'x.pdf', sha256: 'aa', extractDate: null }, confirmedBy: p.aliceGhii, confirmedAt: at }], proposal: null },
    });
    const made = await issueCompanyStatement({ storage: s, config }, p.aliceGhii, company.id, { includeSignatories: true });
    const att = { id: made.id, kind: 'company-statement', reference: company.id, payload: made.payload };
    expect(JSON.stringify(await companyStatementDisclosure(s, att))).toContain('Sonja Signer');
    const before = await s.getCompanyVerification(company.id);

    await eraseOwner(s, NODE, p.alice, config);
    expect(JSON.stringify(await s.getCompanyVerification(company.id))).not.toContain('Sonja');
    expect(await companyStatementDisclosure(s, att)).toMatchObject({ signatories: null, checked: 1 });

    // A row an earlier erasure kept with its disclosures: its names are not shown either.
    await s.setCompanyVerification(company.id, before!);
    expect(await companyStatementDisclosure(s, att)).toMatchObject({ signatories: null, checked: 1 });
  }, 60_000);

  it('the erased person leaves the signatories of another owner\'s company as an account, not as a name', async () => {
    const s = storageOf(provider);
    const p = await people(s);
    const company = await createCompany(s, p.bobGhii, { name: 'Bob Oy', slug: `bob-${randomUUID().slice(0, 8)}` } as Parameters<typeof createCompany>[2]);
    const entry = (id: string, name: string, account: string) => ({ id, name, role: null, rule: 'together', account, proposedBy: null, source: { kind: 'trade-register-extract', storageKey: 'x.pdf', sha256: 'aa', extractDate: null }, confirmedBy: p.bobGhii, confirmedAt: now() });
    await s.setCompanyVerification(company.id, { signatories: { list: [entry('s1', 'Alice Signer', p.aliceGhii), entry('s2', 'Bob Signer', p.bobGhii)], proposal: null } } as Parameters<typeof s.setCompanyVerification>[1]);

    await eraseOwner(s, NODE, p.alice, config);
    expect((await s.getCompanyVerification(company.id))!.signatories!.list).toMatchObject([
      { id: 's1', name: 'Alice Signer', account: null }, { id: 's2', name: 'Bob Signer', account: p.bobGhii },
    ]);
  }, 60_000);
});
