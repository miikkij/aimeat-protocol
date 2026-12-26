/**
 * @file test/unit/app-protect-per-serve.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Copy protection at serve time (security review portion 77). Each serve gets the page made
 *   for it, never the page of an earlier visitor (F-56486afe38). A script is obfuscated once and the
 *   text is used again, whatever the page around it says (F-62fbf87e79). A large script leaves the
 *   node's thread free (F-2a536986e0). A script that is no JavaScript, or that reaches a limit, is
 *   served as written, and the page keeps its other protections.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-protect-per-serve.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 77).
 */
import { describe, expect, it } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import { applyAppProtection, invalidateProtectionCache, type ProtectContext } from '../../src/utils/app-protect.js';
import { obfuscatedScripts } from '../../src/services/isolation/script-obfuscator.js';
import { OBFUSCATOR_OPTIONS } from '../../src/utils/app-obfuscate.js';
import { threadCpuMs } from '../helpers/thread-cpu.js';

const config = { appHost: 'apps.node.test', baseUrl: 'https://node.test', encryptionKey: 'a'.repeat(64) } as unknown as AimeatConfig;
const ctx = (file: string, protection: ProtectContext['protection'], version = 1): ProtectContext => ({
  protection, config, viewer: 'anon', appOwner: 'alice', appFilename: file, version, servedAt: '2026-12-26T00:00:00.000Z',
});
const page = (lang: string, script: string): Buffer =>
  Buffer.from(`<!doctype html><html lang="${lang}"><head><title>${lang}</title></head><body><p>${lang}</p><script>${script}</script></body></html>`);
const SCRIPT = '(function(){var secretName="bakery";window.go=function(){return secretName;};})();';
const scriptOf = (html: Buffer): string => /<script>([\s\S]*?)<\/script>/.exec(html.toString())![1];

describe('copy protection of one serve', () => {
  it('two pages of one version each keep what was made for them', async () => {
    const lock = ctx('lock.html', { domainLock: true });
    const fi = (await applyAppProtection(page('fi', SCRIPT), lock)).toString();
    const es = (await applyAppProtection(page('es', SCRIPT), lock)).toString();
    expect(fi).toContain('<p>fi</p>');
    expect(es).toContain('<p>es</p>');
    expect(es).not.toContain('<p>fi</p>');
    expect(es).toContain('location.hostname');
    expect(es).toContain(SCRIPT);
  });

  it('an obfuscated script is made once and used on every page of the app', async () => {
    const both = ctx('shop.html', { obfuscate: true, domainLock: true });
    const first = await applyAppProtection(page('fi', SCRIPT), both);
    const second = await applyAppProtection(page('es', SCRIPT), both);
    expect(first.toString()).not.toContain('secretName');
    expect(second.toString()).toContain('<p>es</p>');
    // The obfuscator names things at random, so the same text means it did not run again.
    expect(scriptOf(second)).toBe(scriptOf(first));
    const window: { go?: () => string } = {};
    new Function('window', scriptOf(first))(window);
    expect(window.go!()).toBe('bakery');
    // A republish lets go of it, and the script is made again.
    invalidateProtectionCache('alice', 'shop.html');
    const again = await applyAppProtection(page('fi', SCRIPT), both);
    expect(again.toString()).not.toContain('secretName');
  }, 60_000);

  it('many visitors at once run a script once', async () => {
    const c = ctx('busy.html', { obfuscate: true });
    const pages = await Promise.all(Array.from({ length: 12 }, (_, i) => applyAppProtection(page(`v${i}`, SCRIPT), c)));
    expect(new Set(pages.map(scriptOf)).size).toBe(1);
    pages.forEach((p, i) => expect(p.toString()).toContain(`<p>v${i}</p>`));
  }, 60_000);

  it('a large script leaves the thread free while it is obfuscated', async () => {
    const large = Array.from({ length: 2_500 }, (_, i) => `function part${i}(a,b){var total=a*${i}+b;return total>10?"more ${i}":"less";}`).join('\n');
    const start = threadCpuMs();
    const out = (await applyAppProtection(page('en', large), ctx('large.html', { obfuscate: true }))).toString();
    const ms = threadCpuMs() - start;
    expect(out).not.toContain('var total=a*7+b');
    expect(ms, 'CPU time of this thread').toBeLessThan(700);
  }, 180_000);

  it('a script that is no JavaScript is served as written, beside one that is obfuscated', async () => {
    const html = Buffer.from(`<html><body><script>this is ( not</script><script>${SCRIPT}</script></body></html>`);
    const c = ctx('broken.html', { obfuscate: true, domainLock: true });
    const out = (await applyAppProtection(html, c)).toString();
    expect(out).toContain('<script>this is ( not</script>');
    expect(out).not.toContain('secretName');
    expect(out).toContain('location.hostname');
  }, 60_000);
});

describe('obfuscatedScripts', () => {
  it('a script that reaches the time limit answers null and is not run again at once', async () => {
    const slow = Array.from({ length: 4_000 }, (_, i) => `var name${i}="value ${i}";`).join('');
    expect((await obfuscatedScripts('alice/slow.html', [slow], OBFUSCATOR_OPTIONS, { seconds: 0.05 })).get(slow)).toBeNull();
    // A second run would have the ordinary time and would answer the text, as it does for the other app below.
    expect((await obfuscatedScripts('alice/slow.html', [slow], OBFUSCATOR_OPTIONS)).get(slow)).toBeNull();
    // Another app with the same text is not touched by that answer.
    expect((await obfuscatedScripts('bob/slow.html', [slow], OBFUSCATOR_OPTIONS)).get(slow)).toEqual(expect.any(String));
  }, 120_000);
});
