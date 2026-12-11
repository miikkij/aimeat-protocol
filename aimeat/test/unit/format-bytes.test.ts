/**
 * @file test/unit/format-bytes.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description fmtBytes() (public/js/format.js) writes a size as it did before it kept one number
 *   format per locale: B below 1 KB, then KB, MB and GB with one decimal in the reader's region. The
 *   format is kept because toLocaleString() with options built a new one on every call, and the admin
 *   Applications page calls fmtBytes twice for each of its 440 rows on every draw (2026-12-11).
 * @usage cd aimeat && pnpm exec vitest run test/unit/format-bytes.test.ts
 * @version-history
 *   2026-12-11 — Initial.
 */
import { describe, it, expect, beforeAll, afterEach } from 'vitest';

/* format.js reaches display-prefs.js, api.js and auth.js, which read `window` at module scope;
   nothing is fetched at import time, so the stubs only have to exist (format-duration.test.ts). */
const noop = () => {};
const htmlEl = {
  lang: '' as string,
  getAttribute(key: string) { return key === 'lang' ? (this.lang || null) : null; },
};
Object.assign(globalThis, {
  addEventListener: noop, removeEventListener: noop, dispatchEvent: () => true,
  localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
  document: { documentElement: htmlEl, querySelector: () => null },
});
(globalThis as unknown as { window: unknown }).window = globalThis;

let fmtBytes: (b: unknown) => string;
let setDisplayPrefs: (p: { region?: string | null; timezone?: string | null } | null) => void;

beforeAll(async () => {
  ({ fmtBytes } = await import('../../public/js/format.js') as { fmtBytes: typeof fmtBytes });
  ({ setDisplayPrefs } = await import('../../public/js/display-prefs.js') as { setDisplayPrefs: typeof setDisplayPrefs });
});

afterEach(() => { htmlEl.lang = ''; setDisplayPrefs(null); });

/** What fmtBytes wrote before the format was kept, for the same locale tag. */
function before(b: number, locale: string | undefined): string {
  const o = { minimumFractionDigits: 1, maximumFractionDigits: 1 };
  if (b < 1024) return `${b} B`;
  if (b < 1048576) return `${(b / 1024).toLocaleString(locale, o)} KB`;
  if (b < 1073741824) return `${(b / 1048576).toLocaleString(locale, o)} MB`;
  return `${(b / 1073741824).toLocaleString(locale, o)} GB`;
}

const SIZES = [0, 512, 1023, 1024, 1536, 1048575, 1048576, 5_242_880, 10 * 1073741824, 1234567890123];

describe('fmtBytes', () => {
  it('writes every size as before, in an English region and in a Finnish one', () => {
    setDisplayPrefs({ region: 'en-US' });
    for (const b of SIZES) expect(fmtBytes(b)).toBe(before(b, 'en-US'));
    setDisplayPrefs({ region: 'fi-FI' });
    for (const b of SIZES) expect(fmtBytes(b)).toBe(before(b, 'fi-FI'));
    expect(fmtBytes(1536)).toBe(before(1536, 'fi-FI'));
  });

  it('writes a dash for what is not a size', () => {
    expect(fmtBytes(undefined)).toBe('—');
    expect(fmtBytes(Number.NaN)).toBe('—');
    expect(fmtBytes('12')).toBe('—');
  });
});
