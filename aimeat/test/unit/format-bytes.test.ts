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
 *   2026-12-16 — Types follow the current code (check:test-types back to its baseline).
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
  // @ts-expect-error a browser module under public/ with no declaration file
  ({ fmtBytes } = await import('../../public/js/format.js') as { fmtBytes: typeof fmtBytes });
  // @ts-expect-error a browser module under public/ with no declaration file
  ({ setDisplayPrefs } = await import('../../public/js/display-prefs.js') as { setDisplayPrefs: typeof setDisplayPrefs });
});

afterEach(() => { htmlEl.lang = ''; setDisplayPrefs(null); });

/** A size and what it reads in an English and in a Finnish region, as fmtBytes wrote it before. */
const SIZES: Array<[number, string, string]> = [
  [0, '0 B', '0 B'],
  [1023, '1023 B', '1023 B'],
  [1024, '1.0 KB', '1,0 KB'],
  [1536, '1.5 KB', '1,5 KB'],
  [1048576, '1.0 MB', '1,0 MB'],
  [5_242_880, '5.0 MB', '5,0 MB'],
  [1.5 * 1073741824, '1.5 GB', '1,5 GB'],
  [10 * 1073741824, '10.0 GB', '10,0 GB'],
];

describe('fmtBytes', () => {
  it('writes every size as before, in an English region and in a Finnish one, and again after a switch', () => {
    for (const region of ['en-US', 'fi-FI', 'en-US']) {
      setDisplayPrefs({ region });
      for (const [b, en, fi] of SIZES) expect(fmtBytes(b)).toBe(region === 'fi-FI' ? fi : en);
    }
  });

  it('writes a dash for what is not a size', () => {
    expect(fmtBytes(undefined)).toBe('—');
    expect(fmtBytes(Number.NaN)).toBe('—');
    expect(fmtBytes('12')).toBe('—');
  });
});
