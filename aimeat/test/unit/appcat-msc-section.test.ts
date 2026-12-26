/**
 * @file test/unit/appcat-msc-section.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The App Catalog detail section "Microservices Central" (public/views/appcat/sections/msc.js)
 *   reads the app's data map with mscOf(map): the applications the app shows (a held row whose `what`
 *   is `embed.<host>`) and the backend services on a Central (a held row `where: "external-service"`
 *   whose `whereExactly` is `<central>/s/<service>`). The section shows only when one of them is there,
 *   so a map with neither must give two empty lists.
 * @version-history
 *   v1.1.0 — 2026-12-26 — The link's text names the site it opens (security review portion 81).
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-12-15 — Initial.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('/js/api.js', () => ({ apiGet: vi.fn(), apiPost: vi.fn(), apiPut: vi.fn(), apiDelete: vi.fn(), api: vi.fn() }));

// @ts-expect-error a browser module under public/ with no declaration file
const { mscOf } = await import('../../public/views/appcat/sections/msc.js');

const row = (over: Record<string, unknown>) => ({
  what: 'notes', holds: 'Notes', kind: 'user-content', usedFor: 'core', where: 'owner-memory-private',
  owner: 'person', readers: 'only-owner', writers: ['app'], shape: 'record', keptFor: 'until-deleted',
  lossRisk: 'low', personalData: 'no', why: '', ...over,
});

describe('mscOf', () => {
  it('lists an application the app shows, with its address and the record that keeps its storage', () => {
    const out = mscOf({ held: [row({ what: 'embed.powersticks.msc.example', holds: 'Game saves', whereExactly: 'https://powersticks.msc.example/' })] });
    expect(out.shown).toEqual([{ host: 'powersticks.msc.example', address: 'https://powersticks.msc.example/', what: 'embed.powersticks.msc.example', holds: 'Game saves' }]);
    expect(out.services).toEqual([]);
  });

  it('builds the address from the host when whereExactly is not an https address', () => {
    const out = mscOf({ held: [row({ what: 'embed.game.msc.example', whereExactly: 'the game' })] });
    expect(out.shown[0].address).toBe('https://game.msc.example/');
    const plain = mscOf({ held: [row({ what: 'embed.game.msc.example', whereExactly: 'http://game.msc.example/' })] });
    expect(plain.shown[0].address).toBe('https://game.msc.example/');
  });

  it('shows the site the link opens, whatever the map says beside it', () => {
    const one = (what: string, whereExactly?: string) => {
      const { host, address } = mscOf({ held: [row({ what, whereExactly })] }).shown[0];
      return [host, address];
    };
    // The stated host decides; an address on another site is not used.
    expect(one('embed.bank.example', 'https://other.example/')).toEqual(['bank.example', 'https://bank.example/']);
    expect(one('embed.bank.example', 'https://bank.example@other.example/')).toEqual(['bank.example', 'https://bank.example/']);
    expect(one('embed.bank.example', 'https://bank.example.other.example/')).toEqual(['bank.example', 'https://bank.example/']);
    // A stated host that is itself an address of another site is shown as that site.
    expect(one('embed.bank.example@other.example')).toEqual(['other.example', 'https://other.example/']);
    expect(one('embed.other.example/bank.example')).toEqual(['other.example', 'https://other.example/']);
    // A host no address can be made of has its text and no link.
    expect(one('embed.not a host')).toEqual(['not a host', '']);
  });

  it('keeps a page, a port and capital letters of the stated host', () => {
    const address = (what: string, whereExactly: string) => mscOf({ held: [row({ what, whereExactly })] }).shown[0].address;
    expect(address('embed.game.msc.example', 'https://game.msc.example/start?x=1')).toBe('https://game.msc.example/start?x=1');
    expect(address('embed.game.msc.example', 'https://game.msc.example:8443/')).toBe('https://game.msc.example:8443/');
    expect(address('embed.game.msc.example:8443', 'https://game.msc.example:8443/')).toBe('https://game.msc.example:8443/');
    expect(address('embed.Game.msc.example', 'https://game.msc.example/')).toBe('https://game.msc.example/');
  });

  it('lists a backend service on a Central and leaves out any other outside service', () => {
    const out = mscOf({ held: [
      row({ what: 'scores', holds: 'High scores', where: 'external-service', whereExactly: 'https://central.msc.example/s/scores' }),
      row({ what: 'payments', holds: 'Payments', where: 'external-service', whereExactly: 'https://api.payments.example/v1/charges' }),
    ] });
    expect(out.services).toEqual([{ address: 'https://central.msc.example/s/scores', what: 'scores', holds: 'High scores' }]);
    expect(out.shown).toEqual([]);
  });

  it('gives two empty lists for a map with neither kind of row, and for no map', () => {
    expect(mscOf({ held: [row({}), row({ what: 'settings', where: 'browser-only' })] })).toEqual({ shown: [], services: [] });
    expect(mscOf(null)).toEqual({ shown: [], services: [] });
    expect(mscOf({})).toEqual({ shown: [], services: [] });
  });

  it('skips an embed row with no host and a row that is not an object', () => {
    expect(mscOf({ held: [row({ what: 'embed.' }), null, 'embed.x.example'] })).toEqual({ shown: [], services: [] });
  });
});
