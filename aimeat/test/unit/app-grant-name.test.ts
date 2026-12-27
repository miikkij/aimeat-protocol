/**
 * @file app-grant-name.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description grantedApp(): the name a person reads for the app behind a session. A grant given with no
 *   consent window holds the filename as its name, and a notice must not print that.
 * @usage pnpm exec vitest run test/unit/app-grant-name.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { describe, expect, it } from 'vitest';
import { grantedApp } from '../../src/services/app-record/grant-name.js';
import type { Storage } from '../../src/storage/interface.js';

const store = (grant: unknown, app: unknown = null) => ({
  getAppGrant: async () => grant, getAppByOwnerName: async (o: string, f: string) => (o === 'alice' && f === 'door.html' ? app : null),
}) as unknown as Storage;

describe('grantedApp', () => {
  it('reads the published name when the grant holds the filename', async () => {
    const s = store({ app: 'alice/door.html', appName: 'door.html' }, { manifest: { name: 'Door Painter' } });
    expect(await grantedApp(s, 'g')).toEqual({ app: 'alice/door.html', name: 'Door Painter' });
  });
  it('keeps the name the person approved', async () => {
    const s = store({ app: 'alice/door.html', appName: 'The Door' }, { manifest: { name: 'Something Else' } });
    expect((await grantedApp(s, 'g')).name).toBe('The Door');
  });
  it('an app that is gone is named by its filename without the ending', async () => {
    expect((await grantedApp(store({ app: 'alice/door.html', appName: 'door.html' }), 'g')).name).toBe('door');
  });
  it('no grant, or one that cannot be read, is "An app"', async () => {
    expect((await grantedApp(store(null), undefined)).name).toBe('An app');
    const broken = { getAppGrant: async () => { throw new Error('down'); } } as unknown as Storage;
    expect(await grantedApp(broken, 'g')).toEqual({ app: '', name: 'An app' });
  });
});
