/**
 * @file test/unit/old-webkit.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description lacksImportMaps(userAgent): true only for a WebKit browser before 16.4, which is the
 *   one kind of browser that loads the import map polyfill and gets blob: in the page's script-src.
 *   The User-Agent strings are the ones real browsers send (BrowserStack sessions, 2026-12-02).
 * @version-history
 *   v1.0.0 — 2026-12-02 — Initial.
 */
import { describe, expect, it } from 'vitest';
import { lacksImportMaps } from '../../src/utils/old-webkit.js';

const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)';

describe('lacksImportMaps', () => {
  it('is true for desktop Safari before 16.4', () => {
    expect(lacksImportMaps(`${MAC} Version/15.6.1 Safari/605.1.15`)).toBe(true);
    expect(lacksImportMaps(`${MAC} Version/16.3 Safari/605.1.15`)).toBe(true);
    expect(lacksImportMaps(`${MAC} Version/13.1 Safari/605.1.15`)).toBe(true);
  });

  it('is false for desktop Safari 16.4 and later', () => {
    expect(lacksImportMaps(`${MAC} Version/16.4 Safari/605.1.15`)).toBe(false);
    expect(lacksImportMaps(`${MAC} Version/16.5.1 Safari/605.1.15`)).toBe(false);
    expect(lacksImportMaps(`${MAC} Version/26.4 Safari/605.1.15`)).toBe(false);
  });

  it('reads the iOS version for every iOS browser, whatever its own name', () => {
    expect(lacksImportMaps('Mozilla/5.0 (iPhone; CPU iPhone OS 15_8 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.6 Mobile/15E148 Safari/604.1')).toBe(true);
    expect(lacksImportMaps('Mozilla/5.0 (iPhone; CPU iPhone OS 15_8 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120.0.6099.119 Mobile/15E148 Safari/604.1')).toBe(true);
    expect(lacksImportMaps('Mozilla/5.0 (iPad; CPU OS 16_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.3 Mobile/15E148 Safari/604.1')).toBe(true);
    expect(lacksImportMaps('Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) EdgiOS/125.0 Version/17.0 Mobile/15E148 Safari/604.1')).toBe(false);
    expect(lacksImportMaps('Mozilla/5.0 (iPhone; CPU iPhone OS 16_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.4 Mobile/15E148 Safari/604.1')).toBe(false);
  });

  it('is false for Chromium, Edge and Firefox on the desktop and on Android', () => {
    expect(lacksImportMaps('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36')).toBe(false);
    expect(lacksImportMaps('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0')).toBe(false);
    expect(lacksImportMaps('Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0')).toBe(false);
    expect(lacksImportMaps('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36')).toBe(false);
  });

  it('is false when there is no User-Agent or it says nothing it can read', () => {
    expect(lacksImportMaps(undefined)).toBe(false);
    expect(lacksImportMaps('')).toBe(false);
    expect(lacksImportMaps('curl/8.4.0')).toBe(false);
  });
});
