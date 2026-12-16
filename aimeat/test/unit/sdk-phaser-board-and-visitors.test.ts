/**
 * @file test/unit/sdk-phaser-board-and-visitors.test.ts
 * @description Two things a game shares between players, in the aimeat-phaser base.
 *
 *   THE BOARD. saves().leaderboard() read with AIMEAT.data.search(), which reads only the caller's
 *   own records, so each player saw their own score alone. It reads with discover() now, which
 *   lists every player's public '<app>.score' record, and a guest gets an empty board without a
 *   request that would only be refused.
 *
 *   VISITORS. net() refused every player without a session. With net({ visitors: true }) a
 *   signed-in player's room is opened to visitors where the node allows it, and a player without a
 *   session joins that room with no token; a visitor never makes a room.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sdk-phaser-board-and-visitors.test.ts
 * @version-history
 *   v1.1.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.1.0 — 2026-12-08 — saves({ board }): the board in a row space of the app's own space, read by a
 *     guest best first, and the public subset appended there instead of the public memory key.
 *   v1.0.0 — 2026-12-08 — Initial (wish-pelien-sis-lt-kaikille-assets-luettelo-pelidata-tulostaulu-y).
 */
import { describe, it, expect, beforeEach } from 'vitest';

let session: unknown = null;
let asked: string[] = [];

function stubPage() {
  const g = globalThis as any;
  g.location = { protocol: 'https:', origin: 'https://node.test', href: 'https://node.test/' };
  g.document = { querySelector: () => null, getElementById: () => null };
  g.window = { location: g.location };
  g.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  g.window.localStorage = g.localStorage;
  g.window.AIMEAT = { auth: { getSession: () => session } };
}

beforeEach(() => {
  session = null;
  asked = [];
  stubPage();
});

describe('the leaderboard reads every player', () => {
  async function board() {
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    const { saves } = await import('../../src/static/sdk-libs/phaser/save.js');
    return saves({ app: 'ridge', version: 1 } as never) as any;
  }

  beforeEach(() => {
    (globalThis as any).window.AIMEAT.data = {
      search: async () => { asked.push('search'); return { results: [] }; },
      discover: async (prefix: string, opts: { limit?: number }) => {
        asked.push(`discover ${prefix} ${opts?.limit}`);
        return [
          { key: 'ridge.score', owner_gaii: 'bob@node', value: { name: 'Bob', best: 900 }, mine: true },
          { key: 'ridge.score', owner_gaii: 'alice@node', value: { name: 'Alice', best: 1400 }, mine: false },
          { key: 'ridge.scores', owner_gaii: 'carol@node', value: { name: 'Carol', best: 99999 }, mine: false },
          { key: 'ridge.score', owner_gaii: 'carol@node', value: { name: 'Carol', best: 300 }, mine: false },
        ];
      },
    };
  });

  it('a signed-in player sees other players\' scores, best first, and only the exact key', async () => {
    session = { jwt: 'bob-token' };
    const rows = await (await board()).leaderboard({ limit: 10 });
    expect(asked).toEqual(['discover ridge.score 200']);
    expect(rows.map((r: any) => [r.owner, r.best])).toEqual([['alice@node', 1400], ['bob@node', 900], ['carol@node', 300]]);
  });

  it('a guest gets an empty board and no request', async () => {
    expect(await (await board()).leaderboard()).toEqual([]);
    expect(asked).toEqual([]);
  });
});

describe('saves({ board }) keeps the board in a row space of the app\'s own space', () => {
  let appended: unknown[] = [];
  let memoryWrites: string[] = [];

  beforeEach(() => {
    appended = [];
    memoryWrites = [];
    const w = (globalThis as any).window;
    w.AIMEAT.data = {
      get: async () => null,
      set: async (key: string) => { memoryWrites.push(key); return { version: 1 }; },
      discover: async () => { asked.push('discover'); return []; },
    };
    w.AIMEAT.appSpace = {
      id: () => 'app_01a00000-0000-7000-8000-000000000000',
      rows: (space: string) => ({
        top: async (n: number) => {
          asked.push(`top ${space} ${n}`);
          return [
            { row_id: 'u-1', body: { name: 'Alice', best: 1400, level: 3 }, rank: 1400, mine: false, updated_at: 't1' },
            { row_id: 'u-2', body: { name: 'Bob', best: 900 }, rank: 900, mine: true, updated_at: 't2' },
          ];
        },
        append: async (row: unknown) => { appended.push({ space, row }); return { written: 1 }; },
      }),
    };
  });

  async function store() {
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    const { saves } = await import('../../src/static/sdk-libs/phaser/save.js');
    return saves({ app: 'ridge', version: 1, board: 'scores' } as never) as any;
  }

  it('a guest reads the row space best first, with the player\'s own row marked, and no memory discovery', async () => {
    const rows = await (await store()).leaderboard({ limit: 5 });
    expect(asked).toEqual(['top scores 5']);
    expect(rows.map((r: any) => [r.name, r.best, r.mine, r.owner])).toEqual([['Alice', 1400, false, ''], ['Bob', 900, true, '']]);
  });

  it('a signed-in player\'s public subset is appended to the row space, never written as the public memory key', async () => {
    session = { jwt: 'bob-token' };
    const s = await store();
    await s.load();
    s.score(500);
    await s.save();
    expect(appended).toHaveLength(1);
    expect(appended[0]).toMatchObject({ space: 'scores', row: { best: 500 } });
    expect(memoryWrites).toContain('ridge.save');
    expect(memoryWrites).not.toContain('ridge.score');
  });
});

describe('net({ visitors: true })', () => {
  let rooms: any[] = [];
  let visitorRooms = true;
  let made: any[] = [];
  let tokens: Array<string | null> = [];
  let joinedRoom: string | null = null;

  beforeEach(() => {
    rooms = [];
    visitorRooms = true;
    made = [];
    tokens = [];
    joinedRoom = null;
    const g = globalThis as any;
    g.fetch = async (url: string, init?: { headers?: Record<string, string> }) => {
      asked.push(`${url} auth=${init?.headers?.Authorization ? 'yes' : 'no'}`);
      return { json: async () => ({ ok: true, data: { rooms, total: rooms.length, visitor_rooms: visitorRooms } }) };
    };
    g.window.AimeatRealtime = class {
      handlers: Record<string, (m: unknown) => void> = {};
      constructor(_base: string, token: string | null) { tokens.push(token); }
      on(ev: string, fn: (m: unknown) => void) { this.handlers[ev] = fn; }
      off() {}
      async createRoom(body: any) { made.push(body); return { id: 'room-new' }; }
      connect(roomId: string) { joinedRoom = roomId; setTimeout(() => this.handlers.joined?.({ peerId: 'p-1', roomId, peers: [] }), 0); }
      disconnect() {}
      broadcast() {}
    };
  });

  async function link(spec: Record<string, unknown>) {
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    const { net } = await import('../../src/static/sdk-libs/phaser/net.js');
    return net({ room: 'ridge-1', app: 'ridge', ...spec } as never) as any;
  }

  it('a signed-in player makes the room open to visitors where the node allows it', async () => {
    session = { jwt: 'alice-token' };
    const info = await (await link({ visitors: true })).connect();
    expect(info.id).toBe('p-1');
    expect(made).toEqual([{ app_type: 'ridge', name: 'ridge-1', is_public: true, open_to_visitors: true }]);
    expect(tokens).toEqual(['alice-token']);
  });

  it('a visitor joins a room opened to visitors, with no token and no header', async () => {
    rooms = [{ id: 'room-b', name: 'ridge-1', open_to_visitors: false }, { id: 'room-c', name: 'ridge-1', open_to_visitors: true }];
    await (await link({ visitors: true })).connect();
    expect(joinedRoom).toBe('room-c');
    expect(tokens).toEqual([null]);
    expect(made).toEqual([]);
    expect(asked[0]).toMatch(/auth=no$/);
  });

  it('a visitor who arrives first is told that a signed-in player opens the room', async () => {
    rooms = [{ id: 'room-b', name: 'ridge-1', open_to_visitors: false }];
    await expect((await link({ visitors: true })).connect()).rejects.toThrow(/opens it by connecting/);
    expect(made).toEqual([]);
  });

  it('a node without visitor rooms: the room is made for signed-in players, and a visitor is told why', async () => {
    visitorRooms = false;
    session = { jwt: 'alice-token' };
    await (await link({ visitors: true })).connect();
    expect(made[0].open_to_visitors).toBeUndefined();
    session = null;
    rooms = [{ id: 'room-new', name: 'ridge-1', open_to_visitors: false }];
    await expect((await link({ visitors: true })).connect()).rejects.toThrow(/realtime\.visitor_rooms/);
  });

  it('without visitors: true, a player with no session is still refused before any request', async () => {
    await expect((await link({})).connect()).rejects.toThrow(/signed-in players/);
    expect(asked).toEqual([]);
  });
});
