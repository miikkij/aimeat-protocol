/**
 * @file test/unit/pitfall-round-publish-checks.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The publish and install answers the pitfall registry round of 2026-12-29 added or
 *   changed, each a trap builders met while only a registry entry described it:
 *
 *     G1  three page-code warnings: the WebGL renderer with no try, a bottom-fixed element on a page
 *         that names no chrome reserve, an outside checkout link
 *     G2  teaching answers: the morsel-price refusal says the rule per tool, the already-active cortex
 *         says no new code was loaded, the action call path 404 names the call address, the manifest
 *         identity refusal names its pitfall, the HTML warning names DOMParser, the extension spec's
 *         version rule matches the 409 the node answers
 *     G3  a public action's script writing memory with the public default warns at install
 *
 *   Each has a case that fires, one that stays quiet and an edge.
 *
 *   FIRST FAIL: before the change none of the three warnings, the code_loaded field, the 404 refusal,
 *   the per-tool rule, the DOMParser line or the install warning existed.
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (pitfall registry round, G1 to G3).
 */
import { describe, it, expect } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import {
  webglRendererFindings, chromeReserveFindings, paymentLinkFindings,
} from '../../src/services/app/internal/page-code-lint.js';
import { htmlSinkFindings } from '../../src/services/app/generated-code-lint.js';
import { lintAppArtifact } from '../../src/services/app/artifact-lint.js';
import { getAppdevPitfalls } from '../../src/data/appdev-pitfalls.js';
import { legacyToolPriceRefusal } from '../../src/models/app-tool-schemas.js';
import { alreadyActiveAnswer } from '../../src/services/cortex/already-active.js';
import { actionCallPathRefusal } from '../../src/routes/extensions/action-call-path.js';
import { buildExtensionRecordFromManifest } from '../../src/services/extension/manifest.js';
import { publicActionMemoryWarnings } from '../../src/services/extension/public-memory-warning.js';
import { buildExtensionPrompt } from '../../src/services/builder/extension-prompt.js';
import { buildCortexPrompt } from '../../src/services/builder/cortex-prompt.js';

const page = (head: string, body = '') => `<!DOCTYPE html><html><head>${head}</head><body>${body}</body></html>`;

describe('G1: the WebGL renderer with no try before it', () => {
  it('names a renderer constructed outside try', () => {
    const f = webglRendererFindings(page('', '<script>const r = new THREE.WebGLRenderer({ antialias: true });</script>'));
    expect(f).toHaveLength(1);
    expect(f[0].pitfall).toBe('webgl-renderer-throws-without-gpu');
    expect(f[0].url).toBe('/v1/appdev/pitfalls/webgl-renderer-throws-without-gpu');
    expect(f[0].message).toMatch(/try\/catch/);
  });
  it('is quiet when a try comes before it in the same block, and on a page with no renderer', () => {
    expect(webglRendererFindings(page('', '<script>let r; try { r = new THREE.WebGLRenderer(); } catch (e) { show(e); }</script>'))).toEqual([]);
    expect(webglRendererFindings(page('', '<script>const s = new THREE.Scene();</script>'))).toEqual([]);
  });
  it('reads each block on its own: a try in another block does not count, a commented renderer does not fire', () => {
    expect(webglRendererFindings(page('', '<script>try { a(); } catch {}</script><script>const r = new WebGLRenderer();</script>'))).toHaveLength(1);
    expect(webglRendererFindings(page('', '<script>/* new THREE.WebGLRenderer() */ init();</script>'))).toEqual([]);
  });
});

describe('G1: a bottom-fixed element under the node marks', () => {
  it('names a fixed rule with a bottom offset on a page that names no reserve', () => {
    const f = chromeReserveFindings(page('<style>.hud{position:fixed;bottom:0;left:0}</style>'));
    expect(f).toHaveLength(1);
    expect(f[0].pitfall).toBe('own-fixed-overlay-under-the-node-marks');
    expect(f[0].message).toContain('--aimeat-chrome-bottom');
  });
  it('is quiet when the page names either reserve', () => {
    expect(chromeReserveFindings(page('<style>.hud{position:fixed;bottom:calc(var(--aimeat-chrome-bottom, 46px) + 8px)}</style>'))).toEqual([]);
    expect(chromeReserveFindings(page('<style>.bar{position:fixed;bottom:var(--ak-chrome-bottom)}</style>'))).toEqual([]);
  });
  it('is quiet for padding-bottom, bottom: auto, and a bottom offset that is not fixed', () => {
    expect(chromeReserveFindings(page('<style>.a{position:fixed;top:0;padding-bottom:8px}</style>'))).toEqual([]);
    expect(chromeReserveFindings(page('<style>.a{position:fixed;top:0;bottom:auto}</style>'))).toEqual([]);
    expect(chromeReserveFindings(page('<style>.a{position:absolute;bottom:0}</style>'))).toEqual([]);
  });
});

describe('G1: an outside checkout link', () => {
  it('names a Stripe payment link and a PayPal.me link', () => {
    const f = paymentLinkFindings(page('', '<a href="https://buy.stripe.com/test_abc">Buy</a><a href="https://paypal.me/alice">Tip</a>'));
    expect(f).toHaveLength(1);
    expect(f[0].pitfall).toBe('own-payment-check');
    expect(f[0].message).toMatch(/buy\.stripe\.com.*paypal\.me/);
    expect(f[0].message).toContain('buyProduct');
    expect(f[0].message).toContain('products_set');
  });
  it('is quiet on a page that sells with AIMEAT.commerce and on a page that only names Stripe', () => {
    expect(paymentLinkFindings(page('', '<script>AIMEAT.commerce.buyProduct("card", { ref });</script>'))).toEqual([]);
    expect(paymentLinkFindings(page('', '<p>Payments by Stripe, see https://stripe.com/docs</p>'))).toEqual([]);
  });
  it('reads the address case-insensitively', () => {
    expect(paymentLinkFindings(page('', '<a href="HTTPS://BUY.STRIPE.COM/x">x</a>'))).toHaveLength(1);
  });
});

describe('G1: the artifact lint carries the three with curated ids', () => {
  const config = { baseUrl: 'https://aimeat.io', port: 40050, appAssetProbe: false } as unknown as AimeatConfig;
  it('names each warning with an entry the registry has', async () => {
    const html = page('<style>.hud{position:fixed;bottom:0}</style>',
      '<a href="https://buy.stripe.com/x">Buy</a><script>const r = new THREE.WebGLRenderer(); AIMEAT.auth.mountLoginButton("#l", { onLogin: go });</script>');
    const r = await lintAppArtifact(html, config);
    const ids = new Set(getAppdevPitfalls().map(p => p.id));
    for (const id of ['webgl-renderer-throws-without-gpu', 'own-fixed-overlay-under-the-node-marks', 'own-payment-check']) {
      const hit = r.warnings.find(w => w.pitfall === id);
      expect(hit, id).toBeDefined();
      expect(ids.has(id), id).toBe(true);
      expect(r.blocking.some(b => b.pitfall === id), `${id} must warn, never block`).toBe(false);
    }
  });
});

describe('G2: the morsel-price refusal says the rule per tool', () => {
  it('names each tool with what it becomes, untouched tools included, and asks for no priceMoney', () => {
    const r = legacyToolPriceRefusal({ tools: [
      { name: 'paced', price: { morsels: 5 } }, { name: 'free', price: { morsels: 0 } }, { name: 'clean' },
    ] });
    expect(r?.code).toBe('MORSEL_PRICE_REMOVED');
    expect(r?.message).toContain('paced (price.morsels 5 becomes tollMorsels 5)');
    expect(r?.message).toContain('free (price.morsels 0: remove price)');
    expect(r?.message).toMatch(/did not change/);
    expect(r?.message).not.toContain('clean');
    expect(r?.message).not.toContain('priceMoney');
  });
  it('answers null for a manifest with no old price', () => {
    expect(legacyToolPriceRefusal({ tools: [{ name: 'a' }] })).toBeNull();
    expect(legacyToolPriceRefusal({})).toBeNull();
  });
});

describe('G2: activating an active cortex', () => {
  it('keeps the earlier message and adds that no new code was loaded and how to ship it', () => {
    const a = alreadyActiveAnswer('alice-recipes', '2026-12-01T00:00:00.000Z');
    expect(a.message).toBe('Extension is already active');
    expect(a.status).toBe('active');
    expect(a.code_loaded).toBe(false);
    expect(a.next).toContain('PUT /v1/cortex/alice-recipes');
    expect(a.next).toContain('update: true');
    expect(a.pitfall).toBe('cortex-register-reactivate');
    expect(a.url).toBe('/v1/appdev/pitfalls/cortex-register-reactivate');
  });
  it('encodes a name that holds a separator', () => {
    expect(alreadyActiveAnswer('alice/recipes', undefined).next).toContain('/v1/cortex/alice%2Frecipes');
  });
});

describe('G2: an action posted to the script path', () => {
  it('names the call address and the pitfall', () => {
    const r = actionCallPathRefusal('notes', 'add');
    expect(r.code).toBe('NOT_FOUND');
    expect(r.message).toContain('POST /v1/ext/notes/add');
    expect(r.message).toContain('AIMEAT.data.action');
    expect(r.details).toEqual({ call_url: '/v1/ext/notes/add', pitfall: 'callext-path', url: '/v1/appdev/pitfalls/callext-path' });
  });
  it('encodes the parts of the address', () => {
    expect(actionCallPathRefusal('alice/notes', 'a b').details.call_url).toBe('/v1/ext/alice%2Fnotes/a%20b');
  });
});

const CFG = { nodeId: 'test-node', baseUrl: 'http://localhost:40050' } as unknown as AimeatConfig;
const MANIFEST = (action: string) => `metadata:\n  name: alice-survey\n  version: "1.0.0"\n  description: "Survey"\n  author: alice\nactions:\n${action}`;
const ACTION = (extra = '') => `  - id: answer\n    method: POST\n    path: /answer\n    script: answer.js\n    input: { type: object }\n    output: { type: object }\n${extra}`;

describe('G2: the manifest identity refusal names its pitfall', () => {
  it('names ext-manifest-strict and its address beside the missing fields', () => {
    const out = buildExtensionRecordFromManifest(`name: x\nactions:\n${ACTION()}`, { 'answer.js': 'export default async () => ({})' }, CFG, 'alice', '2026-12-29T00:00:00Z');
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.message).toContain('missing: metadata.name');
    expect(out.message).toContain('/v1/appdev/pitfalls/ext-manifest-strict');
  });
});

describe('G3: a public action writing memory with the public default', () => {
  const SET = 'export default async function (ctx, input) { await ctx.memory.set("a." + input.id, input); return { ok: true }; }';

  it('warns at install for a public action whose script never names visibility', () => {
    const out = buildExtensionRecordFromManifest(MANIFEST(ACTION('    public: true\n')), { 'answer.js': SET }, CFG, 'alice', '2026-12-29T00:00:00Z');
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.warnings?.some(w => w.startsWith('answer.js:') && /PUBLIC key/.test(w))).toBe(true);
  });
  it('is quiet for a script that writes private, and for an action that is not public', () => {
    const priv = SET.replace('input);', 'input, { visibility: "private" });');
    expect(publicActionMemoryWarnings([{ script: 'a.js', public: true }], { 'a.js': priv })).toEqual([]);
    expect(publicActionMemoryWarnings([{ script: 'a.js' }], { 'a.js': SET })).toEqual([]);
    const out = buildExtensionRecordFromManifest(MANIFEST(ACTION()), { 'answer.js': SET }, CFG, 'alice', '2026-12-29T00:00:00Z');
    expect(out.ok && !(out.warnings ?? []).some(w => /PUBLIC key/.test(w))).toBe(true);
  });
  it('names a script two public actions share once, and ignores a script that is not there', () => {
    const w = publicActionMemoryWarnings([{ script: 'a.js', public: true }, { script: 'a.js', public: true }, { script: 'gone.js', public: true }], { 'a.js': SET });
    expect(w).toHaveLength(1);
    expect(w[0].startsWith('a.js:')).toBe(true);
  });
});

describe('G2: the HTML warning and the extension spec', () => {
  it('the html-built-from-values warning and its entry name DOMParser for received HTML', () => {
    const f = htmlSinkFindings(page('', '<script>AIMEAT.data.get("m").then(m => { el.innerHTML = m.body; });</script>'));
    expect(f[0]?.pitfall).toBe('html-built-from-values');
    expect(f[0].message).toContain('DOMParser');
    expect(getAppdevPitfalls().find(p => p.id === 'html-built-from-values')?.fix).toContain('DOMParser');
  });
  it('the spec says a fix is a new patch version, names 409 VERSION_EXISTS, and gives the index shape', () => {
    const { body } = buildExtensionPrompt({ baseUrl: 'http://localhost:40050', nodeId: 'test-node' } as unknown as AimeatConfig, { lang: 'en' });
    expect(body).toContain('A fix is a new patch version');
    expect(body).toContain('409 VERSION_EXISTS');
    expect(body).not.toContain('a fix that changes no input or output keeps the version');
    expect(body).toMatch(/index: \{ <space>: \[/);
  });
  it('the cortex spec gives the same version rule', () => {
    const { body } = buildCortexPrompt({ baseUrl: 'http://localhost:40050', nodeId: 'test-node' } as unknown as AimeatConfig, { lang: 'en' });
    expect(body).toContain('A fix is a new patch version');
    expect(body).toContain('409 VERSION_EXISTS');
    expect(body).not.toContain('a fix that changes no API keeps the version');
  });
});
