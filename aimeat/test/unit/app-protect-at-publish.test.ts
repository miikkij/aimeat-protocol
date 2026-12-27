/**
 * @file test/unit/app-protect-at-publish.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The scripts of an app with `obfuscate` on are obfuscated from the publish on, so the first
 *   visitor of a version does not start it (services/app/internal/protect-at-publish.ts). The publish answers
 *   without waiting for it, a visitor who comes meanwhile shares the run, and an app without the
 *   setting starts nothing.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-protect-at-publish.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 77).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import type { AppProtection } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { publishApp, type PublishAppInput } from '../../src/services/app/publish.js';
import { applyAppProtection } from '../../src/utils/app-protect.js';
import { standingAccount } from '../helpers/standing-account.js';

/** Every ask for obfuscated scripts: which app and scripts, and the run. `hold` keeps a run from ending. */
const seen = vi.hoisted(() => ({ asks: [] as Array<{ app: string; scripts: string[]; run: Promise<unknown> }>, hold: null as Promise<void> | null }));
vi.mock('../../src/services/isolation/script-obfuscator.js', async (original) => {
  const real = await original<typeof import('../../src/services/isolation/script-obfuscator.js')>();
  return {
    ...real,
    obfuscatedScripts: (app: string, scripts: readonly string[], options: object) => {
      const hold = seen.hold;
      const run = Promise.resolve(hold).then(() => real.obfuscatedScripts(app, scripts, options));
      seen.asks.push({ app, scripts: [...scripts], run });
      return run;
    },
  };
});

const config = {
  nodeId: 'node-test', baseUrl: 'http://localhost:40319', port: 40319, appHost: '',
  aiProvenance: true, aiLabelPublic: 'strict', aiProvenanceDetail: 'full', maxAppsPerAgent: 0, appAssetProbe: false,
} as unknown as AimeatConfig;
const script = (secret: string): string => `(function(){var secretName="${secret}";window.go=function(){return secretName;};})();`;
const page = (secret: string): string => '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">'
  + '<meta name="viewport" content="width=device-width, initial-scale=1.0"><meta name="aimeat-app" content="shop.html">'
  + `<meta name="aimeat-locales" content="en"><title>Shop</title></head><body><main>Shop</main><script>${script(secret)}</script></body></html>`;

let storage: SqliteStorage;
const publish = async (secret: string, protection?: AppProtection): Promise<number> => {
  const input: PublishAppInput = {
    ownerName: 'alice', ownerGhii: 'alice@node-test', callerGaii: 'alice@node-test', filename: 'shop.html',
    data: Buffer.from(page(secret)), mimeType: 'text/html', requested: { name: 'Shop', description: 'A shop.', protection },
    source: 'inline', accessCode: { mode: 'carry' }, publishGate: null,
  };
  const out = await publishApp(storage, config, input);
  if ('refusal' in out) throw new Error(JSON.stringify(out.refusal));
  return out.versionNumber;
};
const serve = async (secret: string): Promise<string> => (await applyAppProtection(Buffer.from(page(secret)), {
  protection: { obfuscate: true }, config, viewer: 'anon', appOwner: 'alice', appFilename: 'shop.html', version: 1, servedAt: '2026-12-26T00:00:00.000Z',
})).toString();
const scriptOf = (html: string): string => /<script>([\s\S]*?)<\/script>/.exec(html)![1];

beforeEach(async () => { storage = new SqliteStorage(':memory:'); await standingAccount(storage, 'alice'); });
afterEach(async () => { seen.hold = null; await Promise.all(seen.asks.map(a => a.run)); seen.asks.length = 0; storage.close(); });

describe('the obfuscation of a published version', () => {
  it('starts at the publish, and the first visitor gets what it made', async () => {
    await publish('bakery', { obfuscate: true });
    await vi.waitFor(() => expect(seen.asks).toHaveLength(1));
    expect(seen.asks[0]).toMatchObject({ app: 'alice/shop.html', scripts: [script('bakery')] });
    const made = (await seen.asks[0].run as Map<string, string | null>).get(script('bakery'));
    expect(made).toEqual(expect.any(String));
    // The obfuscator names things at random, so the same text means the visitor started nothing.
    expect(scriptOf(await serve('bakery'))).toBe(made);
  }, 60_000);

  it('the publish answers while the obfuscation still runs', async () => {
    let release = (): void => {};
    seen.hold = new Promise<void>((resolve) => { release = resolve; });
    // A publish that waited would never answer: the run ends only below.
    expect(await publish('bakery', { obfuscate: true })).toBe(1);
    await vi.waitFor(() => expect(seen.asks).toHaveLength(1));
    // Two versions published while that one runs: only the one that stands is obfuscated after it.
    expect(await publish('second')).toBe(2);
    expect(await publish('third')).toBe(3);
    expect(seen.asks).toHaveLength(1);
    release();
    await vi.waitFor(() => expect(seen.asks).toHaveLength(3));
    expect(seen.asks.slice(1).map(a => a.scripts)).toEqual([[script('third')], [script('third')]]);
  }, 60_000);

  it('kept: an app without the setting starts nothing', async () => {
    await publish('open');
    await publish('locked', { domainLock: true });
    expect(await publish('bakery', { obfuscate: true })).toBe(3);
    await vi.waitFor(() => expect(seen.asks).toHaveLength(1));
    expect(seen.asks[0].scripts).toEqual([script('bakery')]);
  }, 60_000);
});
