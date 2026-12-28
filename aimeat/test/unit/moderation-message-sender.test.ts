/**
 * @file test/unit/moderation-message-sender.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The sender of a reported message learns nothing of the report while the decision changes nothing
 *   for them: no notice, no line in their export, no count in the public summary of the message, whose id they
 *   know. When a decision does change something, the notice names neither the message nor the reporter
 *   (services/moderation/tell-owner.ts, services/owner-export/account-sections.ts, routes/flags.ts).
 * @usage cd aimeat && pnpm exec vitest run test/unit/moderation-message-sender.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 85, A-8).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { flagsRouter } from '../../src/routes/flags.js';
import { reportContent } from '../../src/services/content-review/report.js';
import { tellContentOwner } from '../../src/services/moderation/tell-owner.js';
import { reviewFlag } from '../../src/services/moderation/review.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { ownerExportSections } from '../../src/services/owner-export/account-sections.js';
import { sectionsAsJsonObject } from '../../src/services/owner-export/json-stream.js';
import { loadConfig } from '../../src/config.js';
import type { ModerationAuth } from '../../src/services/moderation/review.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';
import { NODE, at, moderationKit, type ModerationKit } from './moderation-test-kit.js';

requirePostgresWhenAsked('moderation-message-sender');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

describe.each(names)('%s', (which) => {
  let k: ModerationKit, message = '', flag = '', server: http.Server | null = null;
  beforeEach(async () => {
    k = await moderationKit(storageOf(which));
    message = randomUUID();
    const now = new Date().toISOString();
    for (const [ownerGhii, direction] of [[at(k.bob), 'inbound'], [at(k.alice), 'outbound']]) {
      await k.s.createDirectMessage({
        id: message, ownerGhii, conversationId: `c-${message}`, senderGhii: at(k.alice), recipientGhii: at(k.bob), body: 'Send me money.',
        direction, origin: 'local', originNodeId: NODE, attachments: [], status: 'delivered', createdAt: now, updatedAt: now,
      } as never);
    }
    const out = await reportContent(k.deps, k.bob.sub, { targetType: 'message', targetId: message, reason: 'spam' });
    if (!out.ok) throw new Error(out.message);
    flag = out.flag.id;
  });
  afterEach(async () => { await new Promise<void>(r => { if (server) server.close(() => r()); else r(); }); server = null; });

  it('is told nothing when a moderator decides on the report, and the decision stands', async () => {
    expect(await reviewFlag(k.deps, k.carol, flag, 'actioned', { reason: 'He asks for money.' })).toMatchObject({ ok: true, flag: { status: 'actioned' } });
    expect(await k.told(k.alice)).toEqual([]);
  });

  it('is told without the message and the reporter when a decision changes something for them', async () => {
    await tellContentOwner(k.deps, (await k.s.getFlag(flag))!, 'stopped');
    const [told, ...more] = await k.told(k.alice);
    expect(more).toEqual([]);
    expect(told).toMatchObject({ type: 'flag_actioned' });
    const said = JSON.stringify(told);
    expect(said).toMatch(/switched off/);
    for (const word of [message, k.bob.owner, 'Send me money', ' message']) expect(said).not.toContain(word);
  });

  it('use kept: the owner of any other content is told, also when nothing is hidden', async () => {
    const now = new Date().toISOString(), key = `f-${k.tag}.txt`;
    await k.s.createStorageFile({ key, ownerGaii: at(k.alice), visibility: 'public', mimeType: 'text/plain', size: 1, data: Buffer.from('x'), tags: [], createdAt: now, updatedAt: now } as never);
    const other = await k.report(k.bob, 'file', `${at(k.alice)}::${key}`);
    await reviewFlag(k.deps, k.carol, other.id, 'actioned', { reason: 'x' });
    expect((await k.told(k.alice)).map(n => n.type)).toEqual(['flag_actioned']);
  });

  it('their export leaves the report out, and keeps the reports on their other content', async () => {
    const note = await k.remember(at(k.alice), `note.${k.tag}`, { visibility: 'public' });
    const other = await k.report(k.bob, 'memory', note);
    const config = { ...loadConfig().config, nodeId: NODE, baseUrl: k.config.baseUrl };
    const exportOf = async (who: ModerationAuth) => {
      const owner = (await k.s.getOwner(who.owner))!;
      const reader = readerFor({ storage: k.s, config }, { ...who, scopes: [] });
      let text = '';
      for await (const piece of sectionsAsJsonObject(ownerExportSections({ storage: k.s, config }, { name: who.owner, owner, reader, memories: true, provenance: false }))) text += piece;
      return text;
    };
    const alices = await exportOf(k.alice);
    expect(alices).toContain(other.id);
    expect(alices).not.toContain(flag);
    expect(await exportOf(k.bob)).toContain(flag);
  });

  it('the public summary of the message answers as for one nobody reported', async () => {
    const app = express();
    app.use(flagsRouter(k.config, k.s));
    server = http.createServer(app);
    await new Promise<void>(r => { server!.listen(0, '127.0.0.1', () => r()); });
    const get = async (type: string, id: string) => {
      const res = await fetch(`http://127.0.0.1:${(server!.address() as AddressInfo).port}/v1/flags/summary/${type}/${encodeURIComponent(id)}`);
      return ((await res.json()) as { data: { totalFlags: number; hidden: boolean } }).data;
    };
    await reviewFlag(k.deps, k.carol, flag, 'actioned', { reason: 'x' });
    const none = await get('message', `${at(k.alice)}::${randomUUID()}`);
    for (const id of [`${at(k.alice)}::${message}`, message]) {
      expect({ ...(await get('message', id)), targetId: '' }).toEqual({ ...none, targetId: '' });
    }
    const note = await k.remember(at(k.alice), `note.${k.tag}`, { visibility: 'public' });
    await k.report(k.bob, 'memory', note);
    expect(await get('memory', note)).toMatchObject({ totalFlags: 1 });
  });
});
