/**
 * @file test/unit/app-record-keys.test.ts
 * @description The app record keys keep apps whose filenames differ only in punctuation apart. A new
 *   app can no longer be named `a.b.html` (services/app/new-app-name.ts), so the end-to-end case that
 *   published `a.b.html` beside `a-b.html` became a refusal; apps published under such names before
 *   2026-12-03 still exist, and this holds their roadmap, design spec and sale keys apart.
 * @version-history
 *   v1.0.0 — 2026-12-03 — Created, from the case test/e2e-app-roadmap.ts can no longer set up.
 */
import { describe, it, expect } from 'vitest';
import { appKeySegment, equalAppId, legacyAppSegment } from '../../src/services/app-record/record-keys.js';
import { appRoadmapKey } from '../../src/services/app/roadmap.js';

describe('app record keys', () => {
  it('keep two filenames that differ only in punctuation apart', () => {
    expect(legacyAppSegment('alice/a.b.html')).toBe(legacyAppSegment('alice/a-b.html'));
    expect(appKeySegment('alice/a.b.html')).not.toBe(appKeySegment('alice/a-b.html'));
    expect(appRoadmapKey('alice/a.b.html')).not.toBe(appRoadmapKey('alice/a-b.html'));
    expect(equalAppId('alice/a.b.html', 'alice/a-b.html')).toBe(false);
  });

  it('read the owner without case and keep the filename case', () => {
    expect(appKeySegment('Alice/notes.html')).toBe(appKeySegment('alice/notes.html'));
    expect(appKeySegment('alice/Notes.html')).not.toBe(appKeySegment('alice/notes.html'));
  });
});
