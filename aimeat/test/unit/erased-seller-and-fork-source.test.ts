/**
 * @file test/unit/erased-seller-and-fork-source.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What other people's records say about an account after its erasure, in the two places a
 *   name stood inside a longer value (Jouni, 2026-12-26):
 *     - the usage rows and the event list of a buyer: `apptool:<name>/…`, `datapkg:<name>/…`, the app
 *       they opened. The name becomes the identifier the other kept rows have; sums, times and
 *       everything else stay;
 *     - the app a fork was made from, in the fork's own data. The fork itself works as before.
 *   A name that only looks the same stays: another node's account, a longer name, an MCP server or an
 *   extension that has the name. On both storage providers, through the real erasure.
 * @usage cd aimeat && pnpm exec vitest run test/unit/erased-seller-and-fork-source.test.ts
 * @version-history
 *   v1.2.0 — 2027-01-02 — The app that made a call for another person, in the recent and the older calls.
 *   v1.1.0 — 2026-12-30 — The coordinate of a loaded skill.
 *   v1.0.0 — 2026-12-26 — Initial (Jouni, 2026-12-26).
 */
import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, now, NODE, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { newAppId } from '../../src/utils/app-id.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { appNameContext } from '../../src/services/component-address/app-name-context.js';
import { flushUsageBuffer, initUsageBuffer, recordUsageCall, resetUsageBuffer } from '../../src/services/usage/usage-buffer.js';
import type { AccountEventRecord, UsageCallRecord, UsageRollupDelta } from '../../src/storage/interface.js';

requirePostgresWhenAsked('erased-seller-and-fork-source');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config: AimeatConfig = { ...loadConfig({}).config, nodeId: NODE };
const PSEUDONYM = /^erased:[0-9a-f]{24}$/;

beforeAll(() => { setThisNodeId(NODE); });

const call = (ownerGhii: string, over: Partial<UsageCallRecord>): UsageCallRecord => ({
  id: randomUUID(), ts: now(), ownerGhii, actorGaii: ownerGhii, actorKind: 'owner', surface: 'apptool', coordinate: '', appId: '', counterpartyGhii: '', outcome: 'ok',
  reason: '', durationMs: 7, answerChars: 3, chargedUnits: 0, unit: '', currency: '', entitlementId: '', runId: '', meta: {}, ...over,
});
const event = (ownerGhii: string, over: Partial<AccountEventRecord>): AccountEventRecord => ({
  id: randomUUID(), ownerGhii, at: now(), kind: 'payment_sent', actorGaii: ownerGhii, data: {}, link: '', subject: '', ...over,
});
const calls = async (s: TestStorage, owner: string): Promise<Map<string, UsageCallRecord>> =>
  new Map((await s.listUsageCalls({ ownerGhii: owner, limit: 200 })).map(c => [c.id, c]));

describe.each(names)('a seller\'s name in the buyer\'s usage and events, after the seller\'s erasure (%s)', which => {
  it('becomes the identifier of the other kept rows; sums and times stay', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const seller = { counterpartyGhii: p.aliceGhii };
    const paid = { chargedUnits: 250_000, unit: 'money' as const, currency: 'EUR' };
    const rows = [
      call(p.bobGhii, { coordinate: `apptool:${p.alice}/shop.html/quote`, appId: `${p.alice}/shop.html`, ...seller, ...paid }),
      call(p.bobGhii, { surface: 'extension', coordinate: `datapkg:${p.alice}/prices/read`, ...seller, ...paid }),
      call(p.bobGhii, { surface: 'exchange', coordinate: `agentwork:${p.alice}/star`, counterpartyGhii: p.star }),
      call(p.bobGhii, { surface: 'exchange', coordinate: `aifn:${p.alice}/summary/run`, ...seller }),
      call(p.bobGhii, { surface: 'app', coordinate: `${p.alice}/shop.html`, appId: `${p.alice}/shop.html`, ...seller }),
      call(p.bobGhii, { surface: 'extension', coordinate: `${p.alice}/weather/today` }),
      call(p.bobGhii, { surface: 'http', coordinate: 'POST /v1/memory', appId: `${p.alice}/shop.html` }),
      call(p.bobGhii, { surface: 'skill', coordinate: `skill:${p.alice}/notes`, ...seller }),
    ];
    await s.appendUsageCall(rows);
    const before = await calls(s, p.bobGhii);
    await eraseOwner(s, NODE, p.alice, config);
    const after = await calls(s, p.bobGhii);
    expect(JSON.stringify([...after.values()])).not.toContain(p.alice);
    const pseudonym = after.get(rows[0]!.id)!.counterpartyGhii;
    expect(pseudonym).toMatch(PSEUDONYM);
    const changed = (r: UsageCallRecord) => ({ coordinate: after.get(r.id)!.coordinate, appId: after.get(r.id)!.appId });
    expect(rows.map(changed)).toEqual([
      { coordinate: `apptool:${pseudonym}/shop.html/quote`, appId: `${pseudonym}/shop.html` },
      { coordinate: `datapkg:${pseudonym}/prices/read`, appId: '' },
      { coordinate: `agentwork:${pseudonym}/star`, appId: '' },
      { coordinate: `aifn:${pseudonym}/summary/run`, appId: '' },
      { coordinate: `${pseudonym}/shop.html`, appId: `${pseudonym}/shop.html` },
      { coordinate: `${pseudonym}/weather/today`, appId: '' },
      { coordinate: 'POST /v1/memory', appId: `${pseudonym}/shop.html` },
      { coordinate: `skill:${pseudonym}/notes`, appId: '' },
    ]);
    for (const [id, row] of before) expect(after.get(id), 'every other field').toMatchObject({ ts: row.ts, chargedUnits: row.chargedUnits, currency: row.currency, surface: row.surface, durationMs: 7 });
  }, 60_000);

  it('goes from the app that made a call for another person, and every other app keeps its name', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const old = '2020-01-02T10:00:00.000Z';
    const by = (app: string, over: Partial<UsageCallRecord> = {}) => call(p.bobGhii, { actorKind: 'ecosystem', surface: 'http', coordinate: 'POST /v1/memory', meta: { target: 'note.1', app }, ...over });
    await s.appendUsageCall([by(`${p.alice}/shop.html`, { ts: old })]);
    await s.archiveUsageRows({ before: '2020-01-03T00:00:00.000Z', pruneHourBefore: '2000-01-01T00:00:00.000Z', batch: 1000 });
    const rows = [by(`${p.alice}/shop.html`), by(`${p.alice}2/shop.html`), by(`${p.bob}/shop.html`), call(p.bobGhii, { surface: 'http', coordinate: 'POST /v1/memory', meta: { target: `${p.alice}/shop.html` } })];
    await s.appendUsageCall(rows);
    await eraseOwner(s, NODE, p.alice, config);
    const after = await calls(s, p.bobGhii);
    const [gone, ...kept] = rows.map(r => after.get(r.id)!.meta);
    expect(gone).toMatchObject({ target: 'note.1', app: expect.stringMatching(/^erased:[0-9a-f]{24}\/shop\.html$/) as unknown });
    expect(kept).toEqual(rows.slice(1).map(r => r.meta));
    const archived = await s.listOwnerUsageCalls({ ownerGhii: p.bobGhii, archive: true, limit: 10 } as never);
    expect(archived.map(r => r.meta)).toEqual([gone]);
  }, 60_000);

  it('goes from the archive and the summaries too, which keep their numbers', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const old = '2020-01-02T10:00:00.000Z';
    await s.appendUsageCall([call(p.bobGhii, { ts: old, coordinate: `apptool:${p.alice}/shop.html/quote`, appId: `${p.alice}/shop.html`, counterpartyGhii: p.aliceGhii, chargedUnits: 9 })]);
    await s.archiveUsageRows({ before: '2020-01-03T00:00:00.000Z', pruneHourBefore: '2000-01-01T00:00:00.000Z', batch: 1000 });
    const zero = { errors: 0, refusals: 0, tokensIn: 0, tokensOut: 0, costUsd: 0, unpricedCalls: 0, durationMsSum: 0, durationMsMax: 0, answerCharsSum: 0, answerCharsMax: 0, answersOverBudget: 0, actorsSeen: 1 };
    const delta = (over: Partial<UsageRollupDelta>): UsageRollupDelta => ({
      cut: 'test.seller', grain: 'day', bucket: '2020-01-02', ownerGhii: p.bobGhii, actorGaii: '', appId: `${p.alice}/shop.html`, model: '', provider: '', surface: 'apptool', outcome: 'ok',
      coordinate: `apptool:${p.alice}/shop.html/quote`, counterpartyGhii: p.aliceGhii, calls: 4, chargedUnits: 36, ...zero, ...over,
    });
    // The second row differs only in the seller's side: another account's app of the same file name.
    await s.advanceUsageRollup({ stream: 'call', deltas: [delta({}), delta({ appId: `${p.bob}/shop.html`, coordinate: `apptool:${p.bob}/shop.html/quote`, counterpartyGhii: p.bobGhii })], lastTs: old, lastId: '0' });
    await eraseOwner(s, NODE, p.alice, config);
    const archived = await s.listOwnerUsageCalls({ ownerGhii: p.bobGhii, archive: true, limit: 10 } as never);
    expect(archived).toHaveLength(1);
    expect(archived[0]).toMatchObject({ ts: old, chargedUnits: 9, coordinate: `apptool:${archived[0]!.counterpartyGhii}/shop.html/quote`, appId: `${archived[0]!.counterpartyGhii}/shop.html` });
    const summary = await s.queryUsageRollup({ cut: 'test.seller', ownerGhii: p.bobGhii });
    expect(JSON.stringify(summary)).not.toContain(p.alice);
    expect(summary).toHaveLength(2);
    expect(summary.map(r => [r.calls, r.chargedUnits])).toEqual([[4, 36], [4, 36]]);
    expect(summary.find(r => r.appId === `${p.bob}/shop.html`), 'the other seller').toMatchObject({ coordinate: `apptool:${p.bob}/shop.html/quote`, counterpartyGhii: p.bobGhii });
  }, 60_000);

  it('a call another person makes while the erasure runs does not keep the name', async () => {
    const s = storageOf(which);
    const p = await people(s);
    resetUsageBuffer();
    initUsageBuffer(s, 3_600_000);
    const beside = new Proxy(s, {
      get(t, k) {
        const v = Reflect.get(t, k) as unknown;
        if (typeof v !== 'function') return v;
        const bound = v.bind(t) as (...a: unknown[]) => unknown;
        return k !== 'deleteOwner' ? bound : (...a: unknown[]) => {
          recordUsageCall({ ownerGhii: p.bobGhii, surface: 'apptool', coordinate: `apptool:${p.alice}/shop.html/quote`, appId: `${p.alice}/shop.html`, counterpartyGhii: p.aliceGhii });
          return bound(...a);
        };
      },
    });
    await eraseOwner(beside, NODE, p.alice, config);
    await flushUsageBuffer();
    const [row] = [...(await calls(s, p.bobGhii)).values()];
    expect(row!.counterpartyGhii).toMatch(PSEUDONYM);
    expect(row).toMatchObject({ coordinate: `apptool:${row!.counterpartyGhii}/shop.html/quote`, appId: `${row!.counterpartyGhii}/shop.html` });
  }, 60_000);

  it('a value that only looks like the name stays: another node, a longer name, an MCP server, an extension', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const rows = [
      call(p.bobGhii, { coordinate: `apptool:${p.alice}/shop.html/quote`, appId: `${p.alice}/shop.html`, counterpartyGhii: `${p.alice}@another-node` }),
      call(p.bobGhii, { coordinate: `apptool:${p.alice}2/shop.html/quote`, appId: `${p.alice}2/shop.html`, counterpartyGhii: `${p.alice}2@${NODE}` }),
      call(p.bobGhii, { surface: 'mcp-remote', coordinate: `${p.alice}/search` }),
      call(p.bobGhii, { surface: 'extension', coordinate: `${p.alice}/run`, counterpartyGhii: p.bobGhii }),
    ];
    await s.appendUsageCall(rows);
    const events = [event(p.bobGhii, { kind: 'extension_installed', subject: p.alice, data: { name: p.alice }, link: '/v1/profile?tab=extensions' }),
      event(p.bobGhii, { data: { who: `${p.alice}2`, what: `Lunch with ${p.alice}`, amount: '1.00 EUR' } })];
    for (const e of events) await s.appendAccountEvent(e);
    await eraseOwner(s, NODE, p.alice, config);
    const after = await calls(s, p.bobGhii);
    for (const r of rows) expect(after.get(r.id)).toMatchObject({ coordinate: r.coordinate, appId: r.appId, counterpartyGhii: r.counterpartyGhii });
    const left = await s.listAccountEvents({ ownerGhii: p.bobGhii, limit: 50 });
    for (const e of events) expect(left.find(x => x.id === e.id)).toEqual(e);
  }, 60_000);

  it('goes from the buyer\'s event list and its archive; what was paid, when and for what stays', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const app = `${p.alice}/shop.html`;
    const rows = [
      event(p.bobGhii, { at: '2026-12-01T10:00:01.000Z', kind: 'app_tool_paid', subject: `${app}#quote`, link: '/v1/profile?tab=usage', data: { app, tool: 'quote', amount: '5 morsels of pacing' } }),
      event(p.bobGhii, { at: '2026-12-01T10:00:02.000Z', kind: 'payment_sent', subject: 'cs_1', link: '/v1/profile?tab=wallet', data: { who: p.alice, what: 'Quote', amount: '2.50 EUR' } }),
      event(p.bobGhii, { at: '2026-12-01T10:00:03.000Z', kind: 'contract_started', actorGaii: p.star, subject: 'ent-1', data: { name: `datapkg:${p.alice}/prices/read` } }),
      event(p.bobGhii, { at: '2026-12-01T10:00:04.000Z', kind: 'contracts_stopped', subject: p.aliceGhii, link: `/v1/apps/${app}?mode=inline`, data: { seller: p.alice, name: `apptool:${app}/quote, Prices` } }),
    ];
    for (const e of rows) await s.appendAccountEvent(e);
    await s.trimAccountEvents(p.bobGhii, 2);
    await eraseOwner(s, NODE, p.alice, config);
    const all = [...await s.listAccountEvents({ ownerGhii: p.bobGhii, limit: 50 }), ...await s.listAccountEventArchive({ ownerGhii: p.bobGhii, limit: 50 })];
    const of = (i: number) => all.find(e => e.id === rows[i]!.id)!;
    expect(JSON.stringify(all)).not.toContain(p.alice);
    const who = of(1).data.who!;
    expect(who).toMatch(PSEUDONYM);
    expect(of(0)).toEqual({ ...rows[0], subject: `${who}/shop.html#quote`, data: { app: `${who}/shop.html`, tool: 'quote', amount: '5 morsels of pacing' } });
    expect(of(1)).toEqual({ ...rows[1], data: { who, what: 'Quote', amount: '2.50 EUR' } });
    expect(of(2)).toEqual({ ...rows[2], actorGaii: who, data: { name: `datapkg:${who}/prices/read` } });
    expect(of(3), 'a link to the person\'s page leads nowhere now').toEqual({ ...rows[3], subject: who, link: '', data: { seller: who, name: `apptool:${who}/shop.html/quote, Prices` } });
  }, 60_000);
});

describe.each(names)('the app a fork was made from, after its owner\'s erasure (%s)', which => {
  const manifest = (name: string, forkedFrom?: object) => ({ name, description: 'd', version: '1.0.0', category: 'tool', tags: ['choir'], ...(forkedFrom ? { forkedFrom } : {}) });
  const put = (s: TestStorage, owner: string, filename: string, m: object, createdAt = now()) => {
    const data = Buffer.from(`<p>${filename}</p>`);
    return s.createApp({ ownerGaii: `${owner}@${NODE}`, ownerName: owner, filename, versionNumber: 1, manifest: m as never, mimeType: 'text/html', size: data.length, data, createdAt });
  };
  const draft = (s: TestStorage, owner: string, filename: string, m: object) => s.saveAppDraft({
    ownerGaii: `${owner}@${NODE}`, ownerName: owner, filename, manifest: m as never, mimeType: 'text/html', size: 1, data: Buffer.from('x'), updatedAt: now(),
  });
  const sourceOf = async (s: TestStorage, owner: string, filename: string) => (await s.getAppByOwnerName(owner, filename))!.manifest.forkedFrom;

  it('names a pseudonym in the fork and its draft; the page and every other field stay', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const from = { owner: p.alice, filename: 'game.html', version: 3, node: NODE };
    await put(s, p.alice, 'game.html', manifest('Game'));
    await put(s, p.bob, 'my-game.html', manifest('My game', from));
    await put(s, p.bob, 'older.html', manifest('Older', { owner: p.alice, filename: 'game.html', version: 1 }));
    await draft(s, p.bob, 'my-game.html', manifest('My game, next', from));
    await eraseOwner(s, NODE, p.alice, config);
    const app = (await s.getAppByOwnerName(p.bob, 'my-game.html'))!;
    expect(app.manifest.forkedFrom).toEqual({ ...from, owner: expect.stringMatching(PSEUDONYM) });
    expect(app.manifest).toMatchObject(manifest('My game'));
    expect(app.data.toString()).toBe('<p>my-game.html</p>');
    const owner = app.manifest.forkedFrom!.owner;
    expect(await sourceOf(s, p.bob, 'older.html')).toEqual({ owner, filename: 'game.html', version: 1 });
    expect((await s.getAppDraft(p.bobGhii, 'my-game.html'))!.manifest).toMatchObject({ ...manifest('My game, next'), forkedFrom: { ...from, owner } });
  }, 60_000);

  it('a fork of another account\'s app, and of an app of another node, keep their source', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const abroad = { owner: p.alice, filename: 'game.html', version: 1, node: 'another-node' };
    const longer = { owner: `${p.alice}2`, filename: 'game.html', version: 1, node: NODE };
    await put(s, p.bob, 'abroad.html', manifest('Abroad', abroad));
    await put(s, p.bob, 'longer.html', manifest('Longer', longer));
    await put(s, p.bob, 'plain.html', manifest(p.alice));
    await eraseOwner(s, NODE, p.alice, config);
    expect(await sourceOf(s, p.bob, 'abroad.html')).toEqual(abroad);
    expect(await sourceOf(s, p.bob, 'longer.html')).toEqual(longer);
    expect((await s.getAppByOwnerName(p.bob, 'plain.html'))!.manifest.name).toBe(p.alice);
  }, 60_000);

  it('goes with an account that has no profile either, from the copies and from the event lists', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const carol = `carol${p.bob.slice(3)}`;
    await s.createOwner({ name: carol, displayName: carol, publicKey: 'pk', roles: ['owner'], createdAt: now() });
    await put(s, p.bob, 'copy.html', manifest('Copy', { owner: carol, filename: 'game.html', version: 1 }));
    const line = event(p.bobGhii, { data: { who: carol, amount: '2.50 EUR' } });
    await s.appendAccountEvent(line);
    expect(await s.deleteOwner(carol)).toBe(true);
    const left = (await s.listAccountEvents({ ownerGhii: p.bobGhii, limit: 10 })).find(e => e.id === line.id)!;
    expect(left.data).toEqual({ who: expect.stringMatching(PSEUDONYM), amount: '2.50 EUR' });
    expect((await sourceOf(s, p.bob, 'copy.html'))!.owner).toMatch(PSEUDONYM);
  }, 60_000);

  it('goes from who published the version and from the app that published it, in others\' apps and drafts', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const by = (publishedBy: string, publishedByApp?: string) => ({ ...manifest('Choir'), publishedBy, ...(publishedByApp ? { publishedByApp } : {}) });
    const from = { owner: p.alice, filename: 'game.html', version: 3, node: NODE };
    const longer = `${p.alice}2`;
    await put(s, p.bob, 'copy.html', { ...by(p.aliceGhii), forkedFrom: from });
    await put(s, p.bob, 'agent.html', by(`helper#${p.aliceGhii}`));
    await put(s, p.bob, 'app.html', by(p.bobGhii, `${p.alice}/editor.html`));
    await put(s, p.bob, 'others.html', by(`${longer}@${NODE}`, `${longer}/editor.html`));
    await put(s, p.bob, 'abroad.html', by(`${p.alice}@another-node`));
    await draft(s, p.bob, 'copy.html', by(p.aliceGhii));
    await eraseOwner(s, NODE, p.alice, config);
    const of = async (filename: string) => (await s.getAppByOwnerName(p.bob, filename))!.manifest as unknown as Record<string, unknown>;
    const copy = await of('copy.html');
    const who = copy.publishedBy as string;
    expect(who).toMatch(PSEUDONYM);
    expect(copy).toEqual({ ...by(who), forkedFrom: { ...from, owner: who } });
    expect((await of('agent.html')).publishedBy).toBe(who);
    expect(await of('app.html')).toEqual(by(p.bobGhii, `${who}/editor.html`));
    expect(await of('others.html')).toEqual(by(`${longer}@${NODE}`, `${longer}/editor.html`));
    expect(await of('abroad.html')).toEqual(by(`${p.alice}@another-node`));
    expect((await s.getAppDraft(p.bobGhii, 'copy.html'))!.manifest).toEqual(by(who));
  }, 60_000);

  it('the pass after the commit leaves a version the next holder published', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const made = Date.now() - 60_000;
    await put(s, p.bob, 'before.html', { ...manifest('Before'), publishedBy: p.aliceGhii }, new Date(made - 60_000).toISOString());
    await put(s, p.bob, 'after.html', { ...manifest('After'), publishedBy: p.aliceGhii }, new Date(made + 30_000).toISOString());
    await s.eraseNamedPlaces(p.alice, p.aliceGhii, () => Promise.resolve(new Date(made).toISOString()), 'erased:0123456789abcdef01234567');
    const by = async (filename: string) => ((await s.getAppByOwnerName(p.bob, filename))!.manifest as { publishedBy?: string }).publishedBy;
    expect(await by('before.html')).toBe('erased:0123456789abcdef01234567');
    expect(await by('after.html')).toBe(p.aliceGhii);
  }, 60_000);

  it('is not remembered under the old name: a name the fork\'s code writes does not reach the next holder', async () => {
    const s = storageOf(which);
    const p = await people(s);
    await s.ensureAppIdentity({ ownerGhii: p.bobGhii, ownerName: p.bob, filename: 'my-game.html', appId: newAppId(), createdAt: now() });
    await put(s, p.bob, 'my-game.html', manifest('My game', { owner: p.alice, filename: 'game.html', version: 1, node: NODE }));
    const madeBy = async () => (await appNameContext({ storage: s, config }, `${p.bob}/my-game.html`, null)!.origin!()).accounts;
    expect(await madeBy()).toEqual([p.alice]);
    await eraseOwner(s, NODE, p.alice, config);
    expect(await madeBy()).toEqual([expect.stringMatching(PSEUDONYM)]);
  }, 60_000);

  it('the pass after the commit leaves a fork of the next holder\'s app alone', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const made = Date.now() - 60_000;
    const from = { owner: p.alice, filename: 'game.html', version: 1, node: NODE };
    await put(s, p.bob, 'before.html', manifest('Before', from), new Date(made - 60_000).toISOString());
    await put(s, p.bob, 'after.html', manifest('After', from), new Date(made + 30_000).toISOString());
    await s.eraseNamedPlaces(p.alice, p.aliceGhii, () => Promise.resolve(new Date(made).toISOString()), 'erased:0123456789abcdef01234567');
    expect((await sourceOf(s, p.bob, 'before.html'))!.owner).toBe('erased:0123456789abcdef01234567');
    expect((await sourceOf(s, p.bob, 'after.html'))!.owner).toBe(p.alice);
  }, 60_000);
});
