/**
 * @file test/unit/owner-export-flags.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person's data export carries every flag of theirs, however many newer flags the node
 *   holds: the ones they, their agents and their outside apps filed, and the ones on their content (a
 *   memory record, a board post, an action, a published app, an AI statement) and on their agents, with
 *   the appeals. A flag on the person's content never names who filed it. The account erasure removes
 *   the flags on content that goes with the account, a board post included, and no other flag. Over a
 *   real storage of each provider (security review portion 72, F-baa78e5a19).
 * @usage cd aimeat && pnpm exec vitest run test/unit/owner-export-flags.test.ts
 *   PostgreSQL: node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/owner-export-flags.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-27 — A report of an agent removed since is in the export (security review portion 72, item 10).
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { FlagRecord, OwnerRecord, Storage } from '../../src/storage/interface.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { ownerExportSections } from '../../src/services/owner-export/account-sections.js';
import { sectionsAsJsonObject } from '../../src/services/owner-export/json-stream.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { NODE, now, people, twoProviders, type People } from './erasure-test-kit.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('owner-export-flags');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = (): AimeatConfig => ({ ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.example' });

type Row = Record<string, unknown> & { id: string };
interface Flags { filed: Row[]; content: Row[]; appeals: Row[]; agents: Array<{ gaii: string; flags_filed: Row[]; flags_against: Row[] }>; apps: Array<{ geai: string; flags_filed: Row[] }>; text: string }

async function exportOf(s: Storage, p: People): Promise<Flags> {
  const owner = (await s.getOwner(p.alice)) as OwnerRecord;
  const reader = readerFor({ storage: s, config: config() }, { sub: p.alice, owner: p.alice, roles: ['owner'], scopes: [] });
  let text = '';
  for await (const piece of sectionsAsJsonObject(ownerExportSections({ storage: s, config: config() }, { name: p.alice, owner, reader, memories: true, provenance: false }))) text += piece;
  const all = JSON.parse(text) as Record<string, never>;
  return { filed: all.ghii_flags_filed, content: all.flags_against_content, appeals: all.appeals, agents: all.agents, apps: all.ecosystem_app_data, text };
}

const ids = (rows: Row[]): string[] => rows.map(r => r.id).sort();

/** Alice with content of every kind and a flag on each, bob beside her, and 25 newer flags of others. */
async function flaggedPeople(s: Storage) {
  const p = await people(s);
  const shop = `eco:shop#${p.aliceGhii}`;
  const at = (minute: number) => new Date(Date.parse('2026-12-01T00:00:00Z') + minute * 60_000).toISOString();
  await s.createEcosystemApp({ app: 'shop', owner: p.alice, geai: shop, displayName: 'shop', publicKey: 'pk-shop', scopes: [], status: 'active', morselBalance: 0, createdAt: now(), updatedAt: now(), approvedAt: now(), lastSeen: now() } as never);

  const board = async (id: string, ownerGaii: string) => s.createBoard({ id: `${id}-${p.alice}`, name: id, description: '', ownerGaii, visibility: 'public', allowedGaiis: [], createdAt: now() } as never);
  const post = async (id: string, boardId: string, authorGaii: string, replyTo?: string) => s.createPost({
    id: `${id}-${p.alice}`, boardId: `${boardId}-${p.alice}`, authorGaii, title: id, body: id, tags: [], reactions: {}, createdAt: now(), ...(replyTo ? { replyTo: `${replyTo}-${p.alice}` } : {}),
  } as never);
  await board('bobs', p.bobGhii);
  await board('alices', p.star);
  await post('p-alice', 'bobs', p.aliceGhii);
  await post('p-star', 'bobs', p.star);
  await post('p-shop', 'bobs', shop);
  await post('p-bob', 'bobs', p.bobGhii);
  await post('p-bob-reply', 'bobs', p.bobGhii, 'p-alice');
  await post('p-bob-on-alices', 'alices', p.bobGhii);
  const action = (id: string, providerGaii: string) => s.createAction({ id: `${id}-${p.alice}`, providerGaii, displayName: id, description: '', inputSchema: {}, outputSchema: {}, pricing: { tollMorsels: 0 }, tags: [], createdAt: now(), updatedAt: now() } as never);
  await action('a-alice', p.aliceGhii);
  await action('a-both', p.star);
  await action('a-both', p.bobGhii);
  await s.createAiProvenance({ id: `prov-${p.alice}`, ownerGhii: p.aliceGhii, principal: p.star, contentHash: null, visibility: 'private', generatedAt: now(), createdAt: now(), record: {} } as never);

  let minute = 0;
  const flag = (id: string, targetType: string, targetId: string, flaggedBy = p.bobGhii) => s.createFlag({
    id: `${id}-${p.alice}`, targetType: targetType as FlagRecord['targetType'], targetId, flaggedBy, reason: 'spam', description: `about ${id}`, status: 'active', createdAt: at(minute++),
  });
  await flag('on-memory', 'memory', `${p.aliceGhii}::notes.one`);
  await flag('on-shop-memory', 'memory', `${shop}::orders`);
  await flag('on-post', 'board_post', `p-alice-${p.alice}`);
  await flag('on-post-by-board', 'board_post', `bobs-${p.alice}::p-alice-${p.alice}`);
  await flag('on-star-post', 'board_post', `p-star-${p.alice}`);
  await flag('on-shop-post', 'board_post', `p-shop-${p.alice}`);
  await flag('on-action', 'action', `a-alice-${p.alice}`);
  await flag('on-app', 'app', `${p.alice}/shop.html`);
  await flag('on-statement', 'ai_provenance', `prov-${p.alice}`);
  await flag('on-star', 'agent', p.star);
  await flag('by-alice', 'memory', `${p.bobGhii}::notes.bob`, p.alice);
  await flag('by-star', 'memory', `${p.bobGhii}::notes.bob`, p.star);
  await flag('by-shop', 'memory', `${p.bobGhii}::notes.bob`, shop);
  // Bob's own: his post, his post under alice's, his post on alice's board, a record whose key looks
  // like an address of hers, an action both provide, an app of his.
  await flag('on-bob-post', 'board_post', `p-bob-${p.alice}`, `carol@${NODE}`);
  await flag('on-bob-reply', 'board_post', `p-bob-reply-${p.alice}`, `carol@${NODE}`);
  await flag('on-bob-on-alices', 'board_post', `p-bob-on-alices-${p.alice}`, `carol@${NODE}`);
  await flag('on-bob-key', 'memory', `${p.bobGhii}::copy#${p.aliceGhii}::notes.one`, `carol@${NODE}`);
  await flag('on-shared-action', 'action', `a-both-${p.alice}`, `carol@${NODE}`);
  await flag('on-bob-app', 'app', `${p.bob}/shop.html`, `carol@${NODE}`);
  await s.createAppeal({ id: `ap-post-${p.alice}`, flagId: `on-post-${p.alice}`, appealedBy: p.aliceGhii, reason: 'it is a recipe', status: 'pending', createdAt: now() });
  await s.createAppeal({ id: `ap-star-${p.alice}`, flagId: `on-star-${p.alice}`, appealedBy: p.aliceGhii, reason: 'it answers well', status: 'pending', createdAt: now() });
  await s.createAppeal({ id: `ap-bob-reply-${p.alice}`, flagId: `on-bob-reply-${p.alice}`, appealedBy: p.bobGhii, reason: 'mine', status: 'pending', createdAt: now() });
  for (let i = 0; i < 25; i++) await flag(`other-${i}`, 'memory', `${p.bobGhii}::notes.${i}`, `carol@${NODE}`);
  return { p, shop, own: (id: string) => `${id}-${p.alice}` };
}

describe.each(names)('flags in the export and the erasure on %s', which => {
  const s = () => storageOf(which);

  it('the export carries every flag of the person past 25 newer ones, and never who filed one on their content', async () => {
    const { p, shop, own } = await flaggedPeople(s());
    const out = await exportOf(s(), p);

    expect(ids(out.filed)).toEqual([own('by-alice')]);
    const star = out.agents.find(a => a.gaii === p.star)!;
    expect(ids(star.flags_filed)).toEqual([own('by-star')]);
    expect(ids(star.flags_against)).toEqual([own('on-star')]);
    expect(ids(out.apps.find(a => a.geai === shop)!.flags_filed)).toEqual([own('by-shop')]);
    expect(ids(out.content)).toEqual([
      'on-memory', 'on-shop-memory', 'on-post', 'on-post-by-board', 'on-star-post', 'on-shop-post', 'on-action', 'on-app', 'on-statement',
    ].map(own).sort());
    expect(ids(out.appeals)).toEqual([own('ap-post'), own('ap-star')].sort());
    for (const f of [...out.content, ...star.flags_against]) expect(JSON.stringify(f)).not.toContain(p.bob);
  }, 60_000);

  it('a report filed by an agent that is removed since is in the export with its text and who filed it', async () => {
    const p = await people(s());
    const gone = `old-helper#${p.aliceGhii}`;
    const file = (id: string, flaggedBy: string, description: string) => s().createFlag({
      id: `${id}-${p.alice}`, targetType: 'memory', targetId: `${p.bobGhii}::notes.bob`, flaggedBy, reason: 'spam', description, status: 'active', createdAt: now(),
    });
    await file('by-alice', p.alice, 'written by the person');
    await file('by-gone', gone, 'written by the removed agent');
    await file('by-star', p.star, 'written by an agent that is here');
    await file('by-carol', `old-helper#carol@${NODE}`, 'written for another person');
    const out = await exportOf(s(), p);
    const mine = out.filed.map(f => ({ id: f.id, text: f.description, by: f.filed_by }));
    expect(mine).toHaveLength(2);
    expect(mine).toEqual(expect.arrayContaining([
      { id: `by-alice-${p.alice}`, text: 'written by the person', by: undefined },
      { id: `by-gone-${p.alice}`, text: 'written by the removed agent', by: gone },
    ]));
    // An agent that is here has its own list, and nobody else's report is in the file.
    expect(out.agents.find(a => a.gaii === p.star)!.flags_filed.map(f => f.description)).toEqual(['written by an agent that is here']);
    expect(out.text).not.toContain('written for another person');
  }, 60_000);

  it('the erasure removes the flags on what goes with the account, and no flag on what stays', async () => {
    const { p, own } = await flaggedPeople(s());
    const { deletionLog } = await eraseOwner(s(), NODE, p.alice, { nodeId: NODE } as AimeatConfig);
    expect(deletionLog.some(l => l.startsWith('moderation:'))).toBe(true);

    const left = async (id: string) => Boolean(await s().getFlag(own(id)));
    for (const id of ['on-memory', 'on-shop-memory', 'on-post', 'on-post-by-board', 'on-star-post', 'on-shop-post', 'on-action', 'on-app', 'on-star',
      // Bob's posts under alice's post and on her board went with them.
      'on-bob-reply', 'on-bob-on-alices']) expect([id, await left(id)]).toEqual([id, false]);
    for (const id of ['ap-post', 'ap-star', 'ap-bob-reply']) expect([id, await s().getAppeal(own(id))]).toEqual([id, null]);
    // The statement stays under a pseudonym, so the report about it stays with it.
    for (const id of ['on-statement', 'on-bob-post', 'on-bob-key', 'on-shared-action', 'on-bob-app', 'other-0', 'other-24']) expect([id, await left(id)]).toEqual([id, true]);
  }, 60_000);
});
