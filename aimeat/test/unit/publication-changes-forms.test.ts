/**
 * @file test/unit/publication-changes-forms.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The list of changes a publisher signs is read by its form: an entry that does not fit is
 *   left out and the others arrive, a list that is no list is refused and the copy stays, and a head past
 *   the publisher's own changes does not make the follow skip the ones that come later.
 * @usage cd aimeat && pnpm exec vitest run test/unit/publication-changes-forms.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V3-9).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { net, newNode, deps, issue, FOL, PUB, PUB_URL, type Node } from './publication-harness.js';

const state = vi.hoisted(() => ({ card: null as unknown, changes: null as null | (() => Promise<unknown>) }));
vi.mock('../../src/utils/url-validator.js', async orig => ({
  ...await orig<typeof import('../../src/utils/url-validator.js')>(),
  safeFetch: async (url: string, init: { body?: string }) => (state.changes && (JSON.parse(init.body ?? '{}') as { what?: string }).what === 'changes'
    ? new Response(JSON.stringify({ data: { changes: await state.changes() } }), { status: 200 }) : net.fetch(url, init)),
  validateOutboundUrl: async () => ({ valid: true }),
}));
vi.mock('../../src/services/node/card.js', async orig => ({
  ...await orig<typeof import('../../src/services/node/card.js')>(),
  readNodeCard: async () => state.card,
}));

import { deriveNodeMlDsaKey } from '../../src/auth/node-pq-key.js';
import { setRequestSigningKey } from '../../src/auth/pq-request.js';
import { signDocument } from '../../src/services/federation/network/documents.js';
import { CHANGES_KIND } from '../../src/services/federation/publications/documents.js';
import { createPublication, postChange } from '../../src/services/federation/publications/publisher.js';
import { followOp, pullOp, readFollowed } from '../../src/services/federation/publications/follower.js';

let pub: Node; let fol: Node;
beforeEach(async () => {
  net.reset();
  state.changes = null;
  setRequestSigningKey(null, FOL);
  pub = await newNode(); fol = await newNode();
  net.publisher = pub;
  state.card = { ok: true, nodeId: PUB, publicKey: pub.key.publicKey, pqPublicKey: deriveNodeMlDsaKey(pub.key.privateKey).publicKey };
  await createPublication(deps(pub), 'alice', { id: 'manual', title: 'Pumps', narrowing: true });
  await fol.storage.createOwner({ name: 'bob', displayName: 'bob', publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() });
  expect((await followOp(deps(fol, FOL), 'bob', { publisher_url: PUB_URL, publication: 'manual', credential: await issue(pub, 'alice', fol.key) })).ok).toBe(true);
  for (const title of ['one 我能', 'two']) await postChange(deps(pub), 'alice', 'manual', { title });
});

const pull = async () => pullOp(deps(fol, FOL), 'bob', PUB, 'manual') as Promise<{ ok: boolean; code?: string; new_entries?: number; head?: number }>;
const titles = async () => ((await readFollowed(deps(fol, FOL), 'bob', PUB, 'manual')) as unknown as { following: { entries: Array<{ title: string }> } }).following.entries.map(e => e.title);
/** The publisher answers `doc` once, signed with its key, and its real changes after that. */
const answers = (doc: Record<string, unknown>) => {
  state.changes = async () => {
    state.changes = null;
    return signDocument(pub.storage, { kind: CHANGES_KIND, publisher: PUB, publication: 'manual', truncated: false, ...doc } as never);
  };
};
const entry = (seq: unknown, title: unknown = `made ${String(seq)}`) => ({ seq, at: new Date().toISOString(), kind: 'change', title, prev: '', hash: 'h', later_field: { a: 1 } });

describe('a pull of a publisher\'s changes', () => {
  it('leaves out an entry that does not fit, and keeps the others with every field', async () => {
    answers({ head: 9, entries: [null, 5, 'x', [], {}, entry('3'), entry(-1), entry(1.5), entry(4, { a: 1 }), entry(12, 'past the head'), entry(1, 'الأول 👩‍👩‍👧‍👦'), entry(2)] });
    expect(await pull()).toMatchObject({ ok: true, new_entries: 2 });
    expect(await titles()).toEqual(['الأول 👩‍👩‍👧‍👦', 'made 2']);
    const copy = (await readFollowed(deps(fol, FOL), 'bob', PUB, 'manual')) as unknown as { following: { entries: unknown[] } };
    expect(copy.following.entries[0]).toMatchObject({ later_field: { a: 1 } });
  });

  it.each([['no list', { a: 1 }, 2], ['a text', 'x', 2], ['nothing', undefined, 2]])('refuses entries that are %s, and the next pull goes on', async (_what, entries, head) => {
    answers({ head, entries });
    expect(await pull()).toMatchObject({ ok: false, code: 'PUBLISHER_ERROR' });
    expect(await pull()).toMatchObject({ ok: true, new_entries: 2, head: 2 });
    expect(await titles()).toEqual(['one 我能', 'two']);
  });

  it.each([['a text', '9'], ['negative', -1], ['no whole number', 1.5], ['missing', undefined]])('refuses a head that is %s, and the next pull goes on', async (_what, head) => {
    answers({ head, entries: [] });
    expect(await pull()).toMatchObject({ ok: false, code: 'PUBLISHER_ERROR' });
    expect(await pull()).toMatchObject({ ok: true, new_entries: 2, head: 2 });
  });

  it('a head past the publisher\'s changes does not skip the ones that come later', async () => {
    expect(await pull()).toMatchObject({ ok: true, head: 2 });
    answers({ head: Number.MAX_SAFE_INTEGER, entries: [] });
    await pull();
    await postChange(deps(pub), 'alice', 'manual', { title: 'three' });
    await pull();
    await postChange(deps(pub), 'alice', 'manual', { title: 'four' });
    await pull();
    expect(await titles()).toEqual(['one 我能', 'two', 'three', 'four']);
    // Nothing is new after that, and the copy stays as it is.
    expect(await pull()).toMatchObject({ ok: true, new_entries: 0, head: 4 });
  });
});
