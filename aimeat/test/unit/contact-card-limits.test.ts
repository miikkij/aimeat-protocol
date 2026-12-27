/**
 * @file test/unit/contact-card-limits.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A contact card over its limits (20 tags, 12 links, a link address of 500 characters, a
 *   label of 60) is refused with the limit in the sentence and nothing is stored, on a save and on an
 *   edit. A card at the limits is stored whole. Before, the rest was dropped and the save answered that
 *   it had worked.
 * @usage cd aimeat && pnpm exec vitest run test/unit/contact-card-limits.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 78).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import type { OutboundContactLink } from '../../src/models/outbound-schemas.js';
import { addContact, updatePersonContact } from '../../src/services/contact/contacts.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { standingAccount } from '../helpers/standing-account.js';

const OWNER = 'alice@node-test';
const config = { nodeId: 'node-test' } as unknown as AimeatConfig;
const tags = (n: number): string[] => Array.from({ length: n }, (_, i) => `tag ${i}`);
const links = (n: number): OutboundContactLink[] => Array.from({ length: n }, (_, i) => ({ label: `place ${i}`, url: `https://example.com/${i}` }));
const longUrl = `https://example.com/${'a'.repeat(480)}`; // 500 characters

let storage: SqliteStorage;
const book = () => storage.listOutboundContacts({ ownerGhii: OWNER, limit: 50 });
const save = (card: { tags?: string[]; links?: OutboundContactLink[] }) => addContact(storage, config, OWNER, { name: 'Bob', email: 'bob@example.com', ...card });

beforeEach(async () => { storage = new SqliteStorage(':memory:'); await standingAccount(storage, 'alice'); });
afterEach(() => storage.close());

const OVER: Array<[string, { tags?: string[]; links?: OutboundContactLink[] }, string]> = [
  ['21 tags', { tags: tags(21) }, 'at most 20 tags; this one has 21'],
  ['13 links', { links: links(13) }, 'at most 12 links; this one has 13'],
  ['a link address of 501 characters', { links: [{ label: 'site', url: `${longUrl}b` }] }, 'at most 500 characters; this one has 501'],
  ['a link label of 61 characters', { links: [{ label: 'l'.repeat(61), url: 'https://example.com' }] }, 'at most 60 characters; this one has 61'],
];

describe.each(OVER)('a card with %s', (_what, card, says) => {
  const refusal = { status: 400, code: 'INVALID_CONTACT', message: expect.stringContaining(says) };

  it('is not saved, and the answer names the limit', async () => {
    await expect(save(card)).rejects.toMatchObject(refusal);
    expect(await book()).toEqual([]);
  });

  it('does not change the person it edits', async () => {
    const { contact_id } = await save({ tags: ['lead'], links: links(1) });
    const before = await book();
    await expect(updatePersonContact(storage, OWNER, contact_id, { name: 'Bobby', ...card })).rejects.toMatchObject(refusal);
    expect(await book()).toEqual(before);
  });
});

describe('kept: a card inside the limits', () => {
  it('is stored whole at the limits, on a save and on an edit', async () => {
    const full = { tags: tags(20), links: [...links(11), { label: 'l'.repeat(60), url: longUrl }] };
    const { contact_id } = await save(full);
    expect(await book()).toMatchObject([full]);
    await updatePersonContact(storage, OWNER, contact_id, { tags: [], links: [] });
    expect(await book()).toMatchObject([{ tags: [], links: [] }]);
    await updatePersonContact(storage, OWNER, contact_id, full);
    expect(await book()).toMatchObject([full]);
  });

  it('an address that is no web address is left out and not counted, and a link with no label shows its address', async () => {
    await save({ links: [{ label: 'x', url: 'mailto:bob@example.com' }, ...links(11), { label: '', url: longUrl }] });
    const [card] = await book();
    expect(card.links).toEqual([...links(11), { label: longUrl.slice(0, 60), url: longUrl }]);
  });
});
