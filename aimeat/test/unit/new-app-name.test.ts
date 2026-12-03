/**
 * @file test/unit/new-app-name.test.ts
 * @description The name rule for a new HTML app (services/app/new-app-name.ts): the name without
 *   .html is a valid subdomain label as it is, and a refusal carries a name that passes.
 * @version-history
 *   v1.0.0 — 2026-12-03 — Created (wish-appin-nimi-selke-kuvaava-englanninkielinen-ja-aliverkkotunnu).
 */
import { describe, it, expect } from 'vitest';
import { newAppNameRefusal, suggestAppName, NEW_APP_NAME_GUIDANCE } from '../../src/services/app/new-app-name.js';
import { SUBDOMAIN_RE } from '../../src/services/subdomain/names.js';

describe('newAppNameRefusal', () => {
  it('passes a name that is its own address', () => {
    for (const f of ['team-calendar.html', 'recipe-box.htm', 'notes2.html', 'ab.html', 'team-calendar', `${'a'.repeat(63)}.html`]) {
      expect(newAppNameRefusal(f), f).toBeNull();
    }
  });

  it('refuses a name that cannot be an address, with a suggestion that can', () => {
    const cases: Array<[string, string]> = [
      ['Team Calendar.html', 'team-calendar'],
      ['team_calendar.html', 'team-calendar'],
      ['TeamCalendar.html', 'teamcalendar'],
      ['a.b.html', 'a-b'],
      ['-notes-.html', 'notes'],
      ['muistiinpanot-ääni.html', 'muistiinpanot-aani'],
      ['x.html', 'app-x'],
      ['notes--draft.html', 'notes-draft'],
      [`${'a'.repeat(64)}.html`, 'a'.repeat(63)],
    ];
    for (const [f, suggested] of cases) {
      const out = newAppNameRefusal(f);
      expect(out, f).not.toBeNull();
      expect(out!.refusal.status).toBe(400);
      expect(out!.refusal.code).toBe('APP_NAME_INVALID');
      expect(out!.refusal.details?.suggested, f).toBe(suggested);
      expect(SUBDOMAIN_RE.test(suggested), suggested).toBe(true);
      expect(newAppNameRefusal(`${suggested}.html`), suggested).toBeNull();
      expect(out!.refusal.message).toContain(suggested);
      expect(out!.refusal.message).toContain(NEW_APP_NAME_GUIDANCE);
      expect(out!.refusal.details?.pitfall).toBe('app-name-is-its-address');
    }
  });

  it('leaves a file that is not an HTML app alone', () => {
    expect(newAppNameRefusal('Data_File.json')).toBeNull();
    expect(newAppNameRefusal('bundle.zip')).toBeNull();
  });

  it('refuses a bare name that cannot be an address, since it is stored as name.html', () => {
    expect(newAppNameRefusal('My App')?.refusal.code).toBe('APP_NAME_INVALID');
  });
});

describe('suggestAppName', () => {
  it('always answers a valid label', () => {
    for (const f of ['.html', '---.html', 'Ä.html', '!!!.html', 'Ö Ä Å.html']) {
      const s = suggestAppName(f);
      expect(SUBDOMAIN_RE.test(s), `${f} -> ${s}`).toBe(true);
    }
  });
});
