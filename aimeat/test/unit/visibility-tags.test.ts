/**
 * @file test/unit/visibility-tags.test.ts
 * @description The owner's analytics tags on served pages (services/visibility/analytics-tags.ts):
 *   what the snippet loads with the cookie banner off and on, the ids it accepts, where it lands in a
 *   document, and the warning an owner gets without a banner.
 * @version-history
 *   v1.3.0 - 2026-12-23 - The owner's switch for one app (marks.analytics) takes the tag off that app only.
 *   v1.2.1 - 2026-12-16 - Types follow the current code (check:test-types back to its baseline).
 *   v1.2.0 - 2026-10-19 - Nonblocking consent loader retains owner tags and deduplicates current markup.
 *   v1.1.0 — 2026-10-11 — The banner a page with tags gets names the service and clears its cookies
 *     on a taken-back consent; Google's cookie stays on the page's own host.
 *   v1.0.0 — 2026-10-08 — Initial (AI visibility, layer B).
 */
import { describe, it, expect } from 'vitest';
import { ownerTagsSnippet, ownerTagsIntoHtml, visibilitySettingsView, tagsActive, ownerTagsFor, appAnalyticsOn } from '../../src/services/visibility/analytics-tags.js';
import { setVisibilitySettings, resetVisibilitySettingsCache } from '../../src/services/visibility/visibility-settings.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AppManifest } from '../../src/storage/types/apps.js';
import type { AimeatConfig } from '../../src/config.js';
import type { VisibilitySettings } from '../../src/models/visibility-schemas.js';
import { cookieConsentSnippet } from '../../src/middleware/cookie-consent.js';

const config = (over: Partial<AimeatConfig> = {}): AimeatConfig => ({
  baseUrl: 'https://place.example', analyticsTagsEnabled: true, aiVisibilityEnabled: true,
  cookieConsentEnabled: false, cookieConsentCategories: ['necessary'], cookieConsentPolicyUrl: null,
  ...over,
} as unknown as AimeatConfig);

const settings = (over: Partial<VisibilitySettings> = {}): VisibilitySettings => ({
  enabled: true, clarityProjectId: null, ga4MeasurementId: null, answerTest: false, answerTestCompany: null, updatedAt: '', ...over,
});

describe('the owner\'s switch for one app', () => {
  it('takes the tag off that app and leaves the owner\'s other pages as they are', async () => {
    resetVisibilitySettingsCache();
    const storage = new SqliteStorage(':memory:');
    await storage.init?.();
    await setVisibilitySettings(storage, 'alice@node-1', { clarityProjectId: 'k7x2m9qp1a' });
    const cfg = config({ appErrorsEnabled: true } as Partial<AimeatConfig>);
    const off = { marks: { analytics: false } } as unknown as AppManifest;
    const served = await ownerTagsFor(storage, cfg, 'alice@node-1', 'shop.html', off);
    expect(served).not.toContain('data-aimeat-tags');
    // The error reporter has its own switch and stays.
    expect(served).toContain('data-aimeat-errors');
    expect(await ownerTagsFor(storage, cfg, 'alice@node-1', 'other.html', {} as AppManifest)).toContain('data-aimeat-tags');
    expect(await ownerTagsFor(storage, cfg, 'alice@node-1')).toContain('data-aimeat-tags');
  });

  it('is on until the owner switches it off', () => {
    expect(appAnalyticsOn(undefined)).toBe(true);
    expect(appAnalyticsOn({} as AppManifest)).toBe(true);
    expect(appAnalyticsOn({ marks: { analytics: false } } as unknown as AppManifest)).toBe(false);
  });
});

describe('ownerTagsSnippet', () => {
  it('adds nothing for an owner with no tag, or when the operator switched tags off', () => {
    expect(ownerTagsSnippet(config(), settings())).toBe('');
    expect(ownerTagsSnippet(config({ analyticsTagsEnabled: false }), settings({ clarityProjectId: 'k7x2m9qp1a' }))).toBe('');
  });

  it('without the banner, starts the tags at once; with GPC it loads none', () => {
    const s = ownerTagsSnippet(config(), settings({ clarityProjectId: 'k7x2m9qp1a', ga4MeasurementId: 'G-ABC123XYZ9' }));
    expect(s).toContain('"k7x2m9qp1a"');
    expect(s).toContain('"G-ABC123XYZ9"');
    expect(s).toContain('B=false');
    expect(s).toContain('navigator.globalPrivacyControl===true)return');
    expect(s).toContain("'https://www.clarity.ms/tag/'");
    expect(s).not.toContain('CookieConsent.run');
    // Google's cookie stays on the page's own host, not on the domain every owner's app shares.
    expect(s).toContain("w.gtag('config',G,{cookie_domain:'none'})");
    // Clarity picks the widest domain itself (`_clck` on `.aimeat.io` from an app, measured on
    // production), so a write of one of the services' cookies loses its Domain while a tag runs.
    expect(s).toContain("if(/^\\s*(_cl|_ga|_gid)/.test(x)){x=x.replace(/;\\s*domain=[^;]*/i,'');}");
    expect(s).toContain('function start(){if(started)return;started=true;keep();');
    // The names a taken-back consent removes, on this host and every parent domain.
    expect(s).toContain('N=["_clck","_clsk","_ga","_ga_ABC123XYZ9","_gid"]');
    expect(s).toContain('else if(started){pass(false);wipe();}');
  });

  it('with the banner, waits for the analytics category and carries the banner with that category', () => {
    const s = ownerTagsSnippet(config({ cookieConsentEnabled: true }), settings({ clarityProjectId: 'k7x2m9qp1a' }));
    expect(s).toContain('B=true');
    expect(s).toContain("acceptedCategory('analytics')");
    expect(s).toContain("clarity('consentv2'");
    expect(s).toContain('https://place.example/cookieconsent.umd.js');
    // The banner's run config offers the analytics category, names the service, and clears its cookies on a taken-back consent.
    expect(s).toMatch(/<script data-aimeat-cookie-banner>\(function\(\)\{var c=\{"categories":\{"necessary":\{[^}]*\},"analytics":/);
    expect(s).toContain('With your permission it also uses analytics: Microsoft Clarity.');
    expect(s).toContain('"autoClear":{"cookies":[{"name":"_clck"},{"name":"_clsk"}],"reloadPage":true}');
    // No script element from Clarity in the markup: it is created only after acceptance.
    expect(s).not.toMatch(/<script[^>]+clarity\.ms/);
  });

  it('never writes an id of the wrong shape into a page', () => {
    const s = ownerTagsSnippet(config(), settings({ clarityProjectId: '"></script><script>x' as string, ga4MeasurementId: 'G-ABC123XYZ9' }));
    expect(s).not.toContain('</script><script>x');
    expect(s).toContain('C=""');
  });
});

describe('ownerTagsIntoHtml', () => {
  it('keeps one modern consent loader and the analytics prefix when an app already carries the banner', () => {
    const own = cookieConsentSnippet(config({ cookieConsentEnabled: true }), { assetBase: 'https://place.example' });
    const html = `<html><head>${own}</head><body><p>Author content</p></body></html>`;
    const snippet = ownerTagsSnippet(config({ cookieConsentEnabled: true }), settings({ clarityProjectId: 'k7x2m9qp1a' }));
    const out = ownerTagsIntoHtml(html, snippet);
    expect(out.match(/<script data-aimeat-cookie-banner/g)).toHaveLength(1);
    expect(out.match(/cookieconsent\.umd\.js/g)).toHaveLength(1);
    expect(out).toContain('data-aimeat-tags');
    expect(out).toContain(own);
    expect(out).toContain('<p>Author content</p>');
  });

  it('lands before </head>, and keeps one banner when the page already loads it', () => {
    const snippet = ownerTagsSnippet(config({ cookieConsentEnabled: true }), settings({ ga4MeasurementId: 'G-ABC123XYZ9' }));
    const out = ownerTagsIntoHtml('<html><head><title>x</title></head><body></body></html>', snippet);
    expect(out.indexOf('data-aimeat-tags')).toBeLessThan(out.indexOf('</head>'));
    const spa = '<html><head><script src="/cookieconsent.umd.js"></script></head><body></body></html>';
    const twice = ownerTagsIntoHtml(spa, snippet);
    expect(twice.match(/cookieconsent\.umd\.js/g)).toHaveLength(1);
    expect(ownerTagsIntoHtml('<p>no head</p>', snippet).startsWith('<script data-aimeat-tags>')).toBe(true);
    const noHead = ownerTagsIntoHtml('<!DOCTYPE html><html><body><p>x</p></body></html>', snippet);
    expect(noHead.startsWith('<!DOCTYPE html><html><script data-aimeat-tags>')).toBe(true);
    const bare = ownerTagsIntoHtml('<!doctype html><p>x</p>', snippet);
    expect(bare.startsWith('<!doctype html><script data-aimeat-tags>')).toBe(true);
  });
});

describe('visibilitySettingsView', () => {
  it('warns the owner when a tag loads with no banner, and not otherwise', () => {
    const on = settings({ clarityProjectId: 'k7x2m9qp1a' });
    expect(visibilitySettingsView(config(), on).tags_warning).toMatch(/consent/);
    expect(visibilitySettingsView(config({ cookieConsentEnabled: true }), on).tags_warning).toBeNull();
    expect(visibilitySettingsView(config(), settings()).tags_warning).toBeNull();
    expect(tagsActive(config(), on)).toBe(true);
  });
});
