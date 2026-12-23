/**
 * @file test/unit/visibility-privacy-notice.test.ts
 * @description The privacy policy's paragraph about account holders' own analytics
 *   (services/visibility/privacy-notice.ts) is written only while one of them uses a service, names
 *   only the services in use, and the node learns which are in use from the settings records
 *   (services/visibility/visibility-settings.ts tagsInUseOnNode).
 * @usage pnpm test -- visibility-privacy-notice
 * @version-history
 *   v1.1.0 — 2026-12-23 — The section an app's own privacy notice gets (appAnalyticsNoticeFor): only
 *     while the app carries a tag its notice does not name, and only on the privacy page.
 *   v1.0.0 — 2026-10-11 — Initial.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import type { AppRecord } from '../../src/storage/types/apps.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { ownerAnalyticsNotice, appAnalyticsNoticeFor } from '../../src/services/visibility/privacy-notice.js';
import {
  setVisibilitySettings, refreshTagsInUse, tagsInUseOnNode, resetVisibilitySettingsCache,
} from '../../src/services/visibility/visibility-settings.js';

describe('ownerAnalyticsNotice', () => {
  it('writes nothing while no account holder uses an analytics service', () => {
    expect(ownerAnalyticsNotice('en', 'aimeat.io', { clarity: false, ga4: false })).toBe('');
    expect(ownerAnalyticsNotice('fi', 'aimeat.io', { clarity: false, ga4: false })).toBe('');
  });

  it('names Clarity, says it records the visit and that the data goes to Microsoft', () => {
    const p = ownerAnalyticsNotice('en', 'aimeat.io', { clarity: true, ga4: false });
    expect(p.startsWith('<p><strong>Apps and pages that account holders publish.</strong>')).toBe(true);
    expect(p).toContain('At least one account holder uses Microsoft Clarity now.');
    expect(p).toContain('records how you use the page');
    expect(p).toContain('own account at Microsoft, and that account holder is responsible for it');
    expect(p).toContain('only after you accept analytics on that page');
    expect(p).not.toContain('Google');
  });

  it('with Google Analytics alone says nothing about a recording', () => {
    const p = ownerAnalyticsNotice('en', 'aimeat.io', { clarity: false, ga4: true });
    expect(p).toContain('uses Google Analytics now');
    expect(p).not.toMatch(/Clarity|records how/);
  });

  it('is in Finnish on the Finnish page, and escapes the node name', () => {
    const p = ownerAnalyticsNotice('fi', 'a<b>.io', { clarity: true, ga4: true });
    expect(p).toContain('Microsoft Clarity ja Google Analytics');
    expect(p).toContain('Tiedot menevät Microsoftille ja Googlelle');
    expect(p).toContain('a&lt;b&gt;.io');
  });
});

describe('appAnalyticsNoticeFor', () => {
  let storage: SqliteStorage;
  const config = (over: Partial<AimeatConfig> = {}): AimeatConfig =>
    ({ analyticsTagsEnabled: true, cookieConsentEnabled: true, ...over }) as unknown as AimeatConfig;
  const app = (marks?: Record<string, unknown>): AppRecord =>
    ({ ownerName: 'alice', ownerGaii: 'alice@node-1', filename: 'shop.html', manifest: { name: 'Shop', ...(marks ? { marks } : {}) } }) as unknown as AppRecord;
  const doc = (content: string) => ({ format: 'markdown', content, updatedAt: '2026-12-23T00:00:00Z', updatedBy: 'alice@node-1' }) as never;
  const notice = (over: { cfg?: Partial<AimeatConfig>; marks?: Record<string, unknown>; text?: string; kind?: 'privacy' | 'terms'; locale?: string } = {}) =>
    appAnalyticsNoticeFor(storage, config(over.cfg), app(over.marks), over.kind ?? 'privacy', doc(over.text ?? 'We keep your orders.'), over.locale ?? 'en');

  beforeEach(async () => {
    resetVisibilitySettingsCache();
    storage = new SqliteStorage(':memory:');
    await storage.init?.();
  });

  it('is empty while the owner has no tag, and tells what the tag does once there is one', async () => {
    expect(await notice()).toBe('');
    await setVisibilitySettings(storage, 'alice@node-1', { clarityProjectId: 'k7x2m9qp1a' });
    const s = await notice();
    expect(s).toContain('<h2>Measuring visits</h2>');
    expect(s).toContain('Microsoft Clarity records how you use the app');
    expect(s).toContain('only after you accept analytics');
    expect(s).not.toContain('Google');
  });

  it('is empty on another page, with the app\'s switch off, and with tags switched off on the node', async () => {
    await setVisibilitySettings(storage, 'alice@node-1', { clarityProjectId: 'k7x2m9qp1a' });
    expect(await notice({ kind: 'terms' })).toBe('');
    expect(await notice({ marks: { analytics: false } })).toBe('');
    expect(await notice({ marks: { analytics: true } })).not.toBe('');
    expect(await notice({ cfg: { analyticsTagsEnabled: false } })).toBe('');
  });

  it('leaves out a service the notice itself names, and tells the other', async () => {
    await setVisibilitySettings(storage, 'alice@node-1', { clarityProjectId: 'k7x2m9qp1a', ga4MeasurementId: 'G-ABC123XYZ9' });
    const ga = await notice({ text: 'Visits are measured with Microsoft Clarity.' });
    expect(ga).toContain('Google Analytics');
    expect(ga).not.toContain('Clarity');
    expect(await notice({ text: 'Käyntejä mitataan Clarityllä ja Google Analyticsilla.' })).toBe('');
    // The ordinary English word is not the service.
    expect(await notice({ text: 'For clarity, we list every field.' })).toContain('Microsoft Clarity');
  });

  it('without the cookie banner says that the service loads at once, and is in the reader\'s language', async () => {
    await setVisibilitySettings(storage, 'alice@node-1', { clarityProjectId: 'k7x2m9qp1a' });
    const en = await notice({ cfg: { cookieConsentEnabled: false } });
    expect(en).toContain('loads when you open the app');
    expect(en).not.toMatch(/cookie notice|only after you accept/);
    const fi = await notice({ locale: 'fi' });
    expect(fi).toContain('lang="fi"');
    expect(fi).toContain('<h2>Käyntien mittaus</h2>');
    expect(await notice({ locale: 'es' })).toContain('lang="es"');
  });
});

describe('tagsInUseOnNode', () => {
  let storage: SqliteStorage;
  beforeEach(async () => {
    resetVisibilitySettingsCache();
    storage = new SqliteStorage(':memory:');
    await storage.init?.();
  });

  it('is false on a node where nobody set a tag, true once one owner does, false again when it is removed', async () => {
    expect(await refreshTagsInUse(storage)).toEqual({ clarity: false, ga4: false });
    await setVisibilitySettings(storage, 'alice@node-1', { enabled: true });
    expect(await refreshTagsInUse(storage)).toEqual({ clarity: false, ga4: false });
    await setVisibilitySettings(storage, 'bob@node-1', { clarityProjectId: 'k7x2m9qp1a' });
    expect(await refreshTagsInUse(storage)).toEqual({ clarity: true, ga4: false });
    expect(tagsInUseOnNode()).toEqual({ clarity: true, ga4: false });
    await setVisibilitySettings(storage, 'alice@node-1', { ga4MeasurementId: 'G-ABC123XYZ9' });
    expect(await refreshTagsInUse(storage)).toEqual({ clarity: true, ga4: true });
    await setVisibilitySettings(storage, 'bob@node-1', { clarityProjectId: null });
    await setVisibilitySettings(storage, 'alice@node-1', { ga4MeasurementId: null });
    expect(await refreshTagsInUse(storage)).toEqual({ clarity: false, ga4: false });
  });
});
