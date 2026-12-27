/**
 * @file test/unit/contact-link-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The link from a saved address to the account that proved it (OutboundContact.ghii), when that
 *   account is erased while the link is stored (security review portion 59, F-e8f33f27eb). The card and its
 *   address stay without the link, so the next mail goes to the address and not to the inbox of whoever
 *   registers the released name. SQLite always, PostgreSQL when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/contact-link-erasure.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { NODE, eraseDuring, holdFirst, people, twoProviders, type People, type TestStorage } from './erasure-test-kit.js';
import type { AimeatConfig } from '../../src/config.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { inviteEmailHash } from '../../src/services/invitations.js';
import { promoteContactsForVerifiedEmail } from '../../src/services/contact-record/verified-email.js';
import { ensureContact } from '../../src/services/outbound/outbound-service.js';

requirePostgresWhenAsked('contact-link-erasure');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const addressOf = (p: People): string => `${p.alice}@example.org`;
/** alice proves her address on this node. */
async function prove(s: TestStorage, p: People): Promise<void> {
  await s.updateGHII(p.aliceGhii, { emailHash: inviteEmailHash(addressOf(p)), emailVerifiedAt: new Date().toISOString() });
}
const inBook = (s: TestStorage, p: People) => s.findOutboundContactByEmail(p.bobGhii, addressOf(p));

describe.each(names)('a contact whose account goes (%s)', which => {
  beforeEach(() => setThisNodeId(NODE));

  it('use kept: a saved address is linked when its account proves it, and a new card is linked at once', async () => {
    const s = storageOf(which);
    const p = await people(s);
    await ensureContact(s, p.bobGhii, { name: 'Alice', email: addressOf(p) });
    expect((await inBook(s, p))?.ghii).toBeNull();
    await prove(s, p);
    expect(await promoteContactsForVerifiedEmail(s, inviteEmailHash(addressOf(p)), p.aliceGhii)).toBe(1);
    expect((await inBook(s, p))?.ghii).toBe(p.aliceGhii);
    const q = await people(s);
    await prove(s, q);
    expect((await ensureContact(s, q.bobGhii, { name: 'Alice', email: addressOf(q) })).ghii).toBe(q.aliceGhii);
  }, 60_000);

  it('a link stored while the account is erased is not kept', async () => {
    const s = storageOf(which);
    const p = await people(s);
    await ensureContact(s, p.bobGhii, { name: 'Alice', email: addressOf(p) });
    await prove(s, p);
    const held = holdFirst(s, 'linkOutboundContact', 'before', a => a[1] === p.aliceGhii);
    await eraseDuring(s, p, held, promoteContactsForVerifiedEmail(s, inviteEmailHash(addressOf(p)), p.aliceGhii));
    held.restore();
    expect(await inBook(s, p)).toMatchObject({ name: 'Alice', email: addressOf(p), ghii: null });
  }, 60_000);

  it('nothing is linked when the account that proved the address went before the link step began', async () => {
    const s = storageOf(which);
    const p = await people(s);
    await ensureContact(s, p.bobGhii, { name: 'Alice', email: addressOf(p) });
    const madeAt = (await s.getGHII(p.aliceGhii))!.createdAt;
    await eraseOwner(s, NODE, p.alice, { nodeId: NODE } as AimeatConfig);
    await promoteContactsForVerifiedEmail(s, inviteEmailHash(addressOf(p)), p.aliceGhii, madeAt);
    expect((await inBook(s, p))?.ghii).toBeNull();
  }, 60_000);

  it('a card saved while the account it resolved to is erased is stored without the link', async () => {
    const s = storageOf(which);
    const p = await people(s);
    await prove(s, p);
    const held = holdFirst(s, 'createOutboundContact', 'before', a => (a[0] as { ownerGhii: string }).ownerGhii === p.bobGhii);
    const saving = ensureContact(s, p.bobGhii, { name: 'Alice', email: addressOf(p) });
    await eraseDuring(s, p, held, saving);
    held.restore();
    expect(await saving).toMatchObject({ name: 'Alice', ghii: null });
    expect(await inBook(s, p)).toMatchObject({ name: 'Alice', email: addressOf(p), ghii: null });
  }, 60_000);
});
