/**
 * @file test/unit/app-moves-beside-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app transfer accepted while either account is erased or the app is deleted moves nothing
 *   and says so; a first publish whose draft moved to another owner meanwhile stores nothing, while a new
 *   app still publishes; a fork refused for an erased account leaves no AI provenance record.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-moves-beside-erasure.test.ts
 *   PostgreSQL too: node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/app-moves-beside-erasure.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 60). Red on the old code: the app landed under
 *     the erased name, the accept of a deleted app answered ok, and the moved draft was published.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, holdFirst, now, NODE, type TestStorage, type People } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { acceptTransfer } from '../../src/services/app/transfer/service.js';
import { listOffersTo, readOffer, writeOffer } from '../../src/services/app/transfer/internal/offers.js';
import { publishAppDraft, deleteOwnedApp, forkApp, stageAppDraft } from '../../src/services/app/lifecycle.js';
import { publishApp } from '../../src/services/app/publish.js';
import { mintProvenance } from '../../src/services/ai-provenance/provenance.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';

requirePostgresWhenAsked('app-moves-beside-erasure');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const FILE = 'shop.html';
const configOf = (): AimeatConfig => ({ ...loadConfig().config, nodeId: NODE, maxAppsPerAgent: 0, aiProvenance: false, appAssetProbe: false } as AimeatConfig);
const page = (word: string) => Buffer.from(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>${word}</title></head><body><main>${word}</main></body></html>`);
const manifest = (name: string) => ({ name, description: 'A small app.', version: '1.0.0', category: 'tool', tags: [] }) as never;

async function offered(s: TestStorage, what: 'app' | 'draft') {
  const p = await people(s);
  const data = page('hers'); const at = new Date().toISOString();
  const row = { ownerGaii: p.aliceGhii, ownerName: p.alice, filename: FILE, manifest: manifest('hers'), mimeType: 'text/html', size: data.length, data };
  if (what === 'app') await s.createApp({ ...row, versionNumber: 1, createdAt: at });
  else await s.saveAppDraft({ ...row, updatedAt: at });
  const { appId } = (await s.getAppIdentityByApp(p.aliceGhii, FILE))!;
  await writeOffer(s, {
    appId, filename: FILE, from: { ownerGhii: p.aliceGhii, ownerName: p.alice }, to: { ownerGhii: p.bobGhii, ownerName: p.bob },
    choices: { domains: 'remove', opening: 'end', formerOwner: 'none' }, offeredBy: p.aliceGhii, offeredAt: at, expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  });
  const accept = () => acceptTransfer({ storage: s, config: configOf() }, {
    caller: callerFromAuth({ sub: p.bobGhii, owner: p.bob, roles: ['owner'], scopes: [] } as never, NODE, s), appId,
  });
  return { p, appId, accept };
}

describe.each(names)('an app moved beside a deletion: %s', which => {
  beforeEach(() => setThisNodeId(NODE));

  it('an accept that nothing interrupts moves the app, closes the offer and writes the audit entry', async () => {
    const s = storageOf(which);
    const { p, appId, accept } = await offered(s, 'app');
    expect(await accept()).toMatchObject({ ok: true, failed: [], app: `${p.bob}/${FILE}` });
    expect((await s.getAppIdentity(appId))?.ownerName).toBe(p.bob);
    expect([!!(await s.getApp(p.bobGhii, FILE)), !!(await s.getApp(p.aliceGhii, FILE)), await readOffer(s, appId)]).toEqual([true, false, null]);
  }, 60_000);

  it('the recipient erases the account while the accept runs: the app stays with its owner', async () => {
    const s = storageOf(which);
    const { p, appId, accept } = await offered(s, 'app');
    const look = holdFirst(s, 'listApps', 'after', a => (a[0] as { ownerGaii?: string })?.ownerGaii === p.aliceGhii);
    const accepting = accept().then(r => ({ ok: r.ok, code: (r as { code?: string }).code }), (e: { code?: string; status?: number }) => ({ ok: false as const, code: e.code, status: e.status }));
    await look.began;
    await eraseOwner(s, NODE, p.bob, configOf());
    look.release();
    const out = await accepting; look.restore();
    expect(await s.getOwner(p.bob)).toBeNull();
    expect({ out, under: (await s.getAppIdentity(appId))?.ownerName, bobsApp: !!(await s.getApp(p.bobGhii, FILE)), alicesApp: !!(await s.getApp(p.aliceGhii, FILE)) })
      .toEqual({ out: { ok: false, code: 'ACCOUNT_GONE', status: 410 }, under: p.alice, bobsApp: false, alicesApp: true });
  }, 60_000);

  it('the giver erases the account while the accept runs: the accept is refused OFFER_STALE', async () => {
    const s = storageOf(which);
    const { p, accept } = await offered(s, 'app');
    const look = holdFirst(s, 'listApps', 'after', a => (a[0] as { ownerGaii?: string })?.ownerGaii === p.aliceGhii);
    const accepting = accept();
    await look.began;
    await eraseOwner(s, NODE, p.alice, configOf());
    look.release();
    const out = await accepting; look.restore();
    expect({ ok: out.ok, code: (out as { code?: string }).code, bobsApp: !!(await s.getApp(p.bobGhii, FILE)) }).toEqual({ ok: false, code: 'OFFER_STALE', bobsApp: false });
  }, 60_000);

  /** The name's next holder, made after the offer. */
  const nextHolder = async (s: TestStorage, name: string) => {
    const at = new Date(Date.now() + 1000).toISOString();
    await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
    await s.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
  };

  it('the erasure of the recipient removes the offers made to them', async () => {
    const s = storageOf(which);
    const { p, appId } = await offered(s, 'app');
    expect((await listOffersTo(s, p.bobGhii)).map(o => o.appId)).toEqual([appId]);
    await eraseOwner(s, NODE, p.bob, configOf());
    expect(await s.getMemory('app-transfer', `apptransfer.${appId}`)).toBeNull();
    expect((await s.getAppIdentity(appId))?.ownerName).toBe(p.alice);
  }, 60_000);

  it('an offer stored beside the recipient\'s erasure is not the next holder\'s to read or accept', async () => {
    const s = storageOf(which);
    const { p, appId, accept } = await offered(s, 'app');
    const offer = (await readOffer(s, appId))!;
    await eraseOwner(s, NODE, p.bob, configOf());
    await writeOffer(s, offer);
    await nextHolder(s, p.bob);
    const out = await accept();
    expect({ ok: out.ok, code: (out as { code?: string }).code, listed: await listOffersTo(s, p.bobGhii), under: (await s.getAppIdentity(appId))?.ownerName })
      .toEqual({ ok: false, code: 'NOT_FOUND', listed: [], under: p.alice });
  }, 60_000);

  it('the giver erased right after the accept: the next holder of the name is not told', async () => {
    const s = storageOf(which);
    const { p, accept } = await offered(s, 'app');
    const told = (ghii: string) => s.listMemory(ghii, { prefix: 'notif.' }).then(r => r.filter(n => (n.value as { type?: string }).type === 'app_transferred').length);
    // The move is committed; the notice reads the recipient's language first.
    const look = holdFirst(s, 'transaction', 'after', () => true);
    const accepting = accept();
    await look.began;
    await eraseOwner(s, NODE, p.alice, configOf());
    await nextHolder(s, p.alice);
    look.release();
    expect(await accepting).toMatchObject({ ok: true }); look.restore();
    expect(await told(p.aliceGhii)).toBe(0);
    // Kept: a giver who is still there is told.
    const q = await offered(s, 'app');
    expect(await q.accept()).toMatchObject({ ok: true });
    expect(await told(q.p.aliceGhii)).toBe(1);
  }, 60_000);

  it('the owner deletes the app while the accept runs: the accept is refused OFFER_STALE', async () => {
    const s = storageOf(which);
    const { p, accept } = await offered(s, 'app');
    // The versions are deleted; the rest of the delete (its leftovers, the stable id last) still runs.
    const rest = holdFirst(s, 'deleteStorageFile', 'before', a => a[0] === p.aliceGhii);
    const deleting = deleteOwnedApp(s, { ownerName: p.alice, ownerGhii: p.aliceGhii, callerGaii: p.aliceGhii, filename: FILE, config: configOf() });
    await rest.began;
    expect(await s.getApp(p.aliceGhii, FILE)).toBeNull();
    const out = await accept();
    rest.release(); await deleting; rest.restore();
    expect({ out: { ok: out.ok, code: (out as { code?: string }).code }, bobsApp: !!(await s.getApp(p.bobGhii, FILE)) })
      .toEqual({ out: { ok: false, code: 'OFFER_STALE' }, bobsApp: false });
  }, 60_000);

  it('a first publish from a draft that moved meanwhile stores nothing under the former name', async () => {
    const s = storageOf(which);
    const { p, accept } = await offered(s, 'draft');
    const draft = (await s.getAppDraft(p.aliceGhii, FILE))!;
    const look = holdFirst(s, 'getLatestVersionNumber', 'after', a => a[0] === p.aliceGhii);
    const publishing = publishAppDraft(s, configOf(), { ownerName: p.alice, ownerGhii: p.aliceGhii, callerGaii: p.aliceGhii, filename: FILE, draft, publishGate: null } as never);
    await look.began;
    expect(await accept()).toMatchObject({ ok: true, failed: [] });
    look.release();
    const out = await publishing; look.restore();
    expect({ refused: 'refusal' in out ? out.refusal.code : null, alicesApp: !!(await s.getApp(p.aliceGhii, FILE)) }).toEqual({ refused: 'APP_CHANGED', alicesApp: false });
  }, 60_000);

  const publishNew = (s: TestStorage, p: People) => publishApp(s, configOf(), {
    ownerName: p.alice, ownerGhii: p.aliceGhii, callerGaii: p.aliceGhii, filename: FILE, data: page('new'), mimeType: 'text/html',
    requested: { name: 'New', description: 'A small app.' }, source: 'inline', accessCode: { mode: 'carry' },
  } as never);

  it('a new app with no draft publishes, also when its owner saves a draft of it meanwhile', async () => {
    const s = storageOf(which);
    const first = await people(s);
    expect(await publishNew(s, first)).not.toHaveProperty('refusal');
    expect((await s.getApp(first.aliceGhii, FILE))?.versionNumber).toBe(1);

    const p = await people(s);
    const look = holdFirst(s, 'getLatestVersionNumber', 'after', a => a[0] === p.aliceGhii);
    const publishing = publishNew(s, p);
    await look.began;
    const staged = await stageAppDraft(s, configOf(), { ownerName: p.alice, ownerGhii: p.aliceGhii, filename: FILE, data: page('draft'), requested: { name: 'New' } });
    expect(staged).not.toHaveProperty('refusal');
    look.release();
    const out = await publishing; look.restore();
    expect(out).not.toHaveProperty('refusal');
    expect(await s.getApp(p.aliceGhii, FILE)).toBeTruthy();
  }, 60_000);

  it('a fork keeps its provenance record, and one refused for an erased account leaves none', async () => {
    const s = storageOf(which);
    const config = { ...configOf(), aiProvenance: true, baseUrl: 'https://node.test' } as AimeatConfig;
    const forkBy = async (p: People, during?: () => Promise<unknown>) => {
      const data = page('source');
      const said = await mintProvenance(s, {
        stampedBy: 'node', observed: false, ownerGhii: p.bobGhii, principal: p.bobGhii, level: 'ai-generated', humanInvolvement: 'none', method: 'fully-generated',
        mediaKind: 'text', content: data, generator: { model: 'stub/model' }, surface: { visibility: 'private', humanAudience: true }, nodeId: NODE, baseUrl: config.baseUrl,
      } as never);
      // Parked, so the fork gets a record of the forker's own.
      await s.createApp({
        ownerGaii: p.bobGhii, ownerName: p.bob, filename: 'source.html', versionNumber: 1, manifest: manifest('source'), mimeType: 'text/html',
        size: data.length, data, parked: true, forkable: true, aiProvenanceId: said.id, createdAt: now(),
      } as never);
      const source = (await s.getApp(p.bobGhii, 'source.html'))!;
      const look = during ? holdFirst(s, 'getLatestVersionNumber', 'after', a => a[0] === p.aliceGhii) : null;
      const forking = forkApp(s, config, { source, callerOwner: p.alice, callerGhii: p.aliceGhii, callerGaii: p.aliceGhii, newFilename: 'fork.html', publishGate: null })
        .then(r => ('refusal' in r ? r.refusal.code : 'stored'), (e: { code?: string }) => e.code);
      if (look) { await look.began; await during!(); look.release(); }
      const out = await forking; look?.restore();
      const { items } = await s.listAiProvenance({ ownerGhii: p.aliceGhii, limit: 10, offset: 0 } as never);
      return { out, records: items.map(r => r.id), onFork: (await s.getApp(p.aliceGhii, 'fork.html'))?.aiProvenanceId };
    };
    const kept = await forkBy(await people(s));
    expect(kept).toMatchObject({ out: 'stored', records: [kept.onFork] });
    const p = await people(s);
    expect(await forkBy(p, () => eraseOwner(s, NODE, p.alice, config))).toEqual({ out: 'ACCOUNT_GONE', records: [], onFork: undefined });
  }, 60_000);
});
