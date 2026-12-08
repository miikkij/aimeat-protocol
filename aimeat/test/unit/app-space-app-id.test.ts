/**
 * @file test/unit/app-space-app-id.test.ts
 * @description An app's stable id and its space owner (utils/app-id.ts): `app_<uuidv7>`, unique,
 *   sorted by time and stampable with an earlier time, recognised only in its canonical form, written
 *   with its home node beside it; the space owner `app:<id>` and `app:<id>~draft`, which never names
 *   a person.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-space-app-id.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-08 — Initial (wish-sovelluksen-oma-tila-muisti-tiedostot-ja-rivit-ilman-laajenn).
 */
import { describe, expect, it } from 'vitest';
import {
  newAppId, isAppId, appIdAt, parseAppIdAt, APP_ID_PREFIX,
  appSpaceOwner, isAppSpaceOwner, parseAppSpaceOwner,
} from '../../src/utils/app-id.js';

describe('newAppId', () => {
  it('makes app_ and a version 7 UUID', () => {
    const id = newAppId();
    expect(id.startsWith(APP_ID_PREFIX)).toBe(true);
    expect(id.slice(4)[14]).toBe('7');
    expect(isAppId(id)).toBe(true);
  });

  it('makes no duplicate in ten thousand, and the ids sort by time', () => {
    const ids = Array.from({ length: 10000 }, () => newAppId());
    expect(new Set(ids).size).toBe(ids.length);
    expect(newAppId(Date.parse('2026-01-01')) < newAppId(Date.parse('2026-06-01'))).toBe(true);
  });

  it('stamps an earlier time for an app that already existed', () => {
    const id = newAppId(Date.parse('2026-01-01T00:00:00Z'));
    expect(isAppId(id)).toBe(true);
    expect(parseInt(id.slice(4, 12) + id.slice(13, 17), 16)).toBe(Date.parse('2026-01-01T00:00:00Z'));
  });
});

describe('isAppId', () => {
  it('refuses another UUID version, a missing prefix, upper case and junk', () => {
    expect(isAppId('app_' + '0b2f3c4d-1e2f-4a5b-8c6d-7e8f9a0b1c2d')).toBe(false);
    expect(isAppId(newAppId().slice(4))).toBe(false);
    expect(isAppId(newAppId().toUpperCase())).toBe(false);
    expect(isAppId('app_x')).toBe(false);
    expect(isAppId(null)).toBe(false);
  });
});

describe('the id across nodes', () => {
  it('writes the home node beside the id and reads it back', () => {
    const id = newAppId();
    expect(parseAppIdAt(appIdAt(id, 'aimeat-finland-001-genesis'))).toEqual({ appId: id, nodeId: 'aimeat-finland-001-genesis' });
    expect(parseAppIdAt(id)).toBeNull();
    expect(parseAppIdAt('alice@node')).toBeNull();
  });
});

describe('the space owner', () => {
  it('names the live and the draft side and reads them back', () => {
    const id = newAppId();
    expect(appSpaceOwner(id, 'live')).toBe(`app:${id}`);
    expect(appSpaceOwner(id, 'draft')).toBe(`app:${id}~draft`);
    expect(parseAppSpaceOwner(`app:${id}~draft`)).toEqual({ appId: id, side: 'draft' });
    expect(isAppSpaceOwner(`app:${id}`)).toBe(true);
  });

  it('never holds @ or #, so no lookup walks it back to a person', () => {
    const owner = appSpaceOwner(newAppId(), 'draft');
    expect(owner).not.toMatch(/[@#]/);
  });

  it('is not a person, an agent, an ecosystem app or a malformed id', () => {
    for (const s of ['alice@node', 'bot#alice@node', 'eco:x#alice@node', 'app:not-an-id', 'app:', `app:${newAppId()}@node`]) {
      expect(isAppSpaceOwner(s)).toBe(false);
    }
    expect(() => appSpaceOwner('alice', 'live')).toThrow();
  });
});
