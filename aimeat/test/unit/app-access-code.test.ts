/**
 * @file test/unit/app-access-code.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one check of an app's access code (src/services/app-access/access-code.ts) and the
 *   app-store purchase gate that asks it (security review portion 22, F-b23b94a075): ten wrong codes
 *   from one caller stop that caller, the right code included; the app's own count only delays; a
 *   call with no code is no guess; past the limit a purchase receipt carries no copy of the app.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-access-code.test.ts
 * @version-history
 *   2026-12-16 — Initial (security review portion 22).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AimeatConfig } from '../../src/config.js';
import type { AppRecord } from '../../src/storage/interface.js';
import { appPurchaseGate } from '../../src/services/app-access/purchase-gate.js';
import { appCodeMatches, APP_CODE_TRIES } from '../../src/services/app-access/access-code.js';

const NODE_ID = 'aimeat-local-001-dev';
const config = { nodeId: NODE_ID, accountEventWindow: 0, contentAccess: 'open' } as unknown as AimeatConfig;
const buyer = { sub: 'acbuyer', owner: 'acbuyer', roles: ['owner'], scopes: ['*'] };

function app(filename: string, over: Partial<AppRecord> = {}): AppRecord {
  return {
    ownerGaii: `acseller@${NODE_ID}`, ownerName: 'acseller', filename, versionNumber: 1, accessCode: '7391',
    manifest: { name: 'Coded', description: '', version: '1.0.0', category: 'utility', tags: [], authorDisplay: 'acseller', usesCortex: [], tollMorsels: 5 },
    mimeType: 'text/html', size: 4, data: Buffer.from('body'), createdAt: new Date().toISOString(), ...over,
  } as AppRecord;
}

describe('an app\'s access code is counted per caller and per app', () => {
  it('ten wrong codes stop the caller, the right code included; another caller opens at once', async () => {
    const a = app('count-a.html');
    for (let i = 0; i < APP_CODE_TRIES; i++) expect(await appCodeMatches(a, `${1000 + i}`, { address: '198.51.100.7' })).toBe('wrong');
    expect(await appCodeMatches(a, '7391', { address: '198.51.100.7' })).toBe('too-many');
    // The same /64 network is the same caller.
    expect(await appCodeMatches(app('count-b.html'), '7391', { address: '198.51.100.7' })).toBe('too-many');
    expect(await appCodeMatches(a, '7391', { address: '198.51.100.8' })).toBe('match');
  });

  it('a call with no code is no guess and counts nothing; a call with no address counts the account', async () => {
    const a = app('count-c.html');
    for (let i = 0; i < 20; i++) expect(await appCodeMatches(a, undefined, { address: '198.51.100.20' })).toBe('none');
    expect(await appCodeMatches(a, '7391', { address: '198.51.100.20' })).toBe('match');
    for (let i = 0; i < APP_CODE_TRIES; i++) expect(await appCodeMatches(a, 'nope', { account: `bob@${NODE_ID}` })).toBe('wrong');
    expect(await appCodeMatches(a, '7391', { account: `bob@${NODE_ID}` })).toBe('too-many');
    expect(await appCodeMatches(a, '7391', { account: `carol@${NODE_ID}` })).toBe('match');
  });

  it('an app with no code matches whatever is sent', async () => {
    expect(await appCodeMatches(app('free.html', { accessCode: undefined }), 'x', { address: '198.51.100.30' })).toBe('match');
  });
});

describe('the app-store purchase counts the access code too', () => {
  let storage: SqliteStorage;
  beforeAll(() => { storage = new SqliteStorage(':memory:'); });
  afterAll(() => { storage.close(); });

  it('past ten wrong codes from one address the receipt carries no copy, the right code included; another address gets it', async () => {
    const a = app('paid-coded.html');
    const from = { address: '198.51.100.40' };
    for (let i = 0; i < APP_CODE_TRIES; i++) {
      expect(await appPurchaseGate({ storage, config }, buyer, a, `${2000 + i}`, from)).toEqual({ kind: 'ok', withholdContent: true });
    }
    expect(await appPurchaseGate({ storage, config }, buyer, a, '7391', from)).toEqual({ kind: 'ok', withholdContent: true });
    expect(await appPurchaseGate({ storage, config }, buyer, a, '7391', { address: '198.51.100.41' })).toEqual({ kind: 'ok', withholdContent: false });
  });
});
