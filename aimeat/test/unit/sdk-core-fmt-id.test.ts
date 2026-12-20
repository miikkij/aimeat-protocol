/**
 * @file test/unit/sdk-core-fmt-id.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AIMEAT.fmt and AIMEAT.id on every page an AIMEAT library loads (_core/namespace.js).
 *   97 of 283 public apps wrote dates by hand while AIMEAT.fmt lived only in the aimeat-i18n pack, and
 *   52 made record ids with Math.random. Proved here: the namespace puts both on the page, the
 *   formatter follows the person's region and not the language, it never calls itself back, the pack
 *   keeps its own formatter when it was there first, money refuses morsels, and an id is a UUID of
 *   version 7 that sorts by time.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sdk-core-fmt-id.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial (wish-aimeat-fmt-ja-aimeat-id-jokaisen-kirjaston-mukaan-ja-sanoill).
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

/** The page's global; the test program has no DOM lib. */
const g = globalThis as any;

// Plain JavaScript modules with no declaration files, loaded by a path the compiler does not resolve.
const CORE = '../../src/static/sdk-libs/_core/';
let namespace: () => any;
let coreFmt: any;
let uuidV7: (now: number, bytes: Uint8Array) => string;

beforeAll(async () => {
  g.window = g.window || {};
  ({ namespace } = await import(CORE + 'namespace.js'));
  ({ coreFmt } = await import(CORE + 'format.js'));
  ({ uuidV7 } = await import(CORE + 'id.js'));
});
afterEach(() => { delete g.window.AIMEAT; coreFmt.useProfile(); });

describe('every library puts AIMEAT.fmt and AIMEAT.id on the page', () => {
  it('the namespace carries both beside copyText and escapeHtml', () => {
    const ns = namespace();
    expect(ns.fmt).toBe(coreFmt);
    expect(typeof ns.id).toBe('function');
    expect(typeof ns.copyText).toBe('function');
  });

  it('keeps the aimeat-i18n pack\'s formatter when the pack came first', () => {
    const pack = { date: () => 'from the pack' };
    g.window.AIMEAT = { fmt: pack };
    expect(namespace().fmt).toBe(pack);
  });
});

describe('AIMEAT.fmt writes in the person\'s region, never the language', () => {
  it('follows the region aimeat-auth read from the profile, and does not call itself back', () => {
    const ns = namespace();
    ns.auth = { displayPrefs: () => ({ region: 'fi-FI', timezone: 'Europe/Helsinki' }) };
    // Finnish groups thousands with a no-break space and writes a decimal comma; the date is day.month.year.
    expect(ns.fmt.number(1234.5).replace(/\s/g, ' ')).toBe('1 234,5');
    expect(ns.fmt.date('2026-12-31T10:00:00Z')).toBe('31.12.2026');
    expect(ns.fmt.calendar('2026-12-31')).toBe('31.12.2026');
    ns.auth = { displayPrefs: () => ({ region: 'en-US', timezone: null }) };
    expect(ns.fmt.calendar('2026-12-31')).toBe('12/31/2026');
  });

  it('use() wins over the profile until useProfile(), as the pack\'s calls do', () => {
    const ns = namespace();
    ns.auth = { displayPrefs: () => ({ region: 'en-US', timezone: null }) };
    expect(ns.fmt.use({ region: 'de-DE' })).toEqual({ region: 'de-DE', timezone: null });
    expect(ns.fmt.region()).toBe('de-DE');
    expect(ns.fmt.number(1.5)).toBe('1,5');
    return ns.fmt.useProfile().then((p: any) => { expect(p.region).toBe('en-US'); expect(ns.fmt.number(1.5)).toBe('1.5'); });
  });

  it('money refuses morsels, and morsels never get a currency symbol', () => {
    const ns = namespace();
    expect(() => ns.fmt.money(5, 'MORSELS')).toThrow(TypeError);
    expect(ns.fmt.morsels(625)).toMatch(/^625 morsels$/);
  });
});

describe('AIMEAT.id', () => {
  it('is a UUID of version 7 whose first 48 bits are the time', () => {
    const id = uuidV7(Date.UTC(2026, 11, 20), new Uint8Array(16));
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(parseInt(id.replace(/-/g, '').slice(0, 12), 16)).toBe(Date.UTC(2026, 11, 20));
  });

  it('sorts by time and does not repeat', () => {
    const a = uuidV7(1000, new Uint8Array(16).fill(255));
    const b = uuidV7(2000, new Uint8Array(16));
    expect(a < b).toBe(true);
    const ns = namespace();
    const many = new Set(Array.from({ length: 2000 }, () => ns.id()));
    expect(many.size).toBe(2000);
  });
});
