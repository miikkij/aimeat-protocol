/**
 * @file test/unit/app-templates-attested-names.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Three app templates an app builder copies (src/data/app-templates/), EXECUTED against
 *   fakes, because reading their text proves nothing about what the app they become shows:
 *   the comp-phaser-arcade leaderboard names the player the server attests for each score, not the
 *   `by` the player wrote; the comp-leaflet-map popup shows a point's label as text, never as HTML; and
 *   the realtime-social room is made with show_accounts and shows each line and each person under the
 *   account the server attests, not the nick a client chose. Beside each, the use that stays.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-templates-attested-names.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-27 — The realtime-social room after a sign-out and for the next person (security review portion 84).
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 69: F-c3bbf57e89, F-695fb1e0db, F-8c5905cc5e).
 */
import { describe, it, expect } from 'vitest';
import { COMP_PHASER_ARCADE, COMP_LEAFLET_MAP } from '../../src/data/app-templates/components.js';
import { USECASE_REALTIME_SOCIAL } from '../../src/data/app-templates/use-cases.js';

/** A template's functions, run as the app the template becomes would run them. */
function runTemplate(src: string, names: string[], globals: Record<string, unknown>) {
  const code = src.replace(/\{\{app\}\}/g, 'myapp') + '\nreturn {' + names.join(',') + '};';
  return new Function(...Object.keys(globals), code)(...Object.values(globals));
}

describe('comp-phaser-arcade leaderboard', () => {
  const board = async (rows: Array<{ owner_gaii: string; value: unknown; mine?: boolean }>) => {
    const AIMEAT = { auth: { getSession: () => ({ owner: 'bob' }) }, data: { discover: async () => rows } };
    return (await runTemplate(COMP_PHASER_ARCADE, ['leaderboard'], { AIMEAT, Phaser: {} }).leaderboard()) as Array<{ by: string; score: number }>;
  };

  it('names the player whose key holds the score, whatever name the player wrote', async () => {
    const rows = await board([
      { owner_gaii: 'alice@node', value: { score: 99, by: 'carol' } },
      { owner_gaii: 'alice@node', value: { score: 98, by: 'dave' } },
      { owner_gaii: 'carol@node', value: { score: 50, by: 'carol' } },
    ]);
    expect(rows.map(r => [r.by, r.score])).toEqual([['alice', 99], ['alice', 98], ['carol', 50]]);
  });

  it('keeps the ranking and the honest names as before', async () => {
    const rows = await board([
      { owner_gaii: 'alice@node', value: { score: 40, by: 'alice' } },
      { owner_gaii: 'carol@node', value: { score: 90, by: 'carol' } },
      { owner_gaii: 'bob@node', value: { score: 60, by: 'bob' }, mine: true },
    ]);
    expect(rows.map(r => r.by)).toEqual(['carol', 'bob', 'alice']);
  });
});

describe('comp-leaflet-map popup', () => {
  const MARKUP = '<img src=x onerror="alert(1)">';
  function mount(points: Array<{ lat: number; lon: number; label?: string }>) {
    const popups: unknown[] = [];
    const chain = { addTo: () => chain, bindPopup: (content: unknown) => { popups.push(content); return chain; } };
    const map = { fitBounds() { return map; }, setView() { return map; } };
    const L = { map: () => map, tileLayer: () => ({ addTo: () => undefined }), marker: () => chain, latLngBounds: () => ({}) };
    const document = { createElement: (tag: string) => ({ tag, textContent: '' }) };
    runTemplate(COMP_LEAFLET_MAP, ['mountMap'], { L, document }).mountMap({ style: {} }, points);
    return popups;
  }

  it('gives Leaflet a label as an element\'s text, never as an HTML string', () => {
    const [popup] = mount([{ lat: 60.1, lon: 24.9, label: MARKUP }]);
    expect(typeof popup).not.toBe('string');
    expect(popup).toMatchObject({ textContent: MARKUP });
  });

  it('still shows every point\'s label, and an empty popup for a point without one', () => {
    const popups = mount([{ lat: 60.1, lon: 24.9, label: 'Harbour' }, { lat: 60.2, lon: 25.0 }]);
    expect(popups.map(p => (p as { textContent: string }).textContent)).toEqual(['Harbour', '']);
  });
});

describe('usecase-realtime-social', () => {
  type Shown = { who: string; label: string; text: string; mine: boolean };
  async function room() {
    const posts: Array<Record<string, unknown>> = [];
    const seen: { crew?: { data: { people: Array<{ label: string }> } }; thread?: { data: { messages: Shown[] } } } = {};
    const sockets: Array<{ onmessage?: (e: { data: string }) => void; onclose?: () => void; closed: boolean; readyState: number; send(): void }> = [];
    const mounted = new Set<{ data: unknown }>();   // what stands on the page: a destroyed part leaves it
    const app = {} as { onReady: (s: unknown) => void; onLogout: () => void; session: Record<string, unknown> };
    let ready: () => void = () => {};
    const started = new Promise<void>(resolve => { ready = resolve; });
    const session = {
      owner: 'bob',
      fetch: async (path: string, opts: { body: string }) => {
        if (path === '/v1/realtime/rooms') { posts.push(JSON.parse(opts.body)); return { data: { ws_url: '/v1/realtime/ws?room=r1' } }; }
        return { data: { ticket: 'tk' } };
      },
    };
    const K = {
      i18n: { t: (k: string) => k, use() {}, onChange() {} },
      app: (o: { onReady: (s: unknown) => void; onLogout: () => void }) => { Object.assign(app, o, { session }); setTimeout(() => o.onReady(session), 0); return { main: {}, status() {}, set() {} }; },
      crew: (o: { data: never }) => { seen.crew = o; mounted.add(o); return { destroy() { mounted.delete(o); }, set: (x: { data: never }) => { o.data = x.data; } }; },
      thread: (o: { data: never }) => { seen.thread = o; mounted.add(o); return { destroy() { mounted.delete(o); }, set: (x: { data: never }) => { o.data = x.data; } }; },
      toast() {},
    };
    class WebSocket { onmessage?: (e: { data: string }) => void; closed = false; readyState = 1; constructor() { sockets.push(this); ready(); } send() {} close() { this.closed = true; } }
    const AIMEAT = { atelier: K, data: { search: async () => [], set: async () => undefined } };
    const html = USECASE_REALTIME_SOCIAL.replace(/\{\{[^}]+\}\}/g, 'myapp');
    const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).join('\n');
    new Function('AIMEAT', 'location', 'WebSocket', script)(AIMEAT, { origin: 'https://node.test' }, WebSocket);
    await started;
    const frame = (d: unknown) => sockets[0]!.onmessage!({ data: JSON.stringify(d) });
    const until = async (ok: () => boolean) => { while (!ok()) await new Promise(resolve => setTimeout(resolve, 0)); };
    return { posts, seen, frame, sockets, mounted, app, until };
  }

  it('makes the room with show_accounts and shows lines and people under the account the server names', async () => {
    const { posts, seen, frame } = await room();
    expect(posts[0]).toMatchObject({ show_accounts: true });
    // carol connected with nick=alice: the server names her account beside the nick she chose.
    frame({ type: 'joined', peerId: 'p1', account: 'bob@node', showAccounts: true, peers: [{ peerId: 'p2', nick: 'alice', account: 'carol@node' }] });
    frame({ type: 'participant', action: 'join', name: 'alice' });
    frame({ type: 'chat', peerId: 'p2', sender: 'alice', account: 'carol@node', payload: 'I am alice' });
    const line = seen.thread!.data.messages.at(-1)!;
    expect([line.who, line.label, line.mine]).toEqual(['carol', 'carol', false]);
    expect(seen.crew!.data.people.map(p => p.label).sort()).toEqual(['bob', 'carol']);
  });

  it('marks the caller\'s own lines as theirs, and a person who leaves is no longer here', async () => {
    const { seen, frame } = await room();
    frame({ type: 'joined', peerId: 'p1', account: 'bob@node', showAccounts: true, peers: [] });
    frame({ type: 'peer-joined', peerId: 'p3', nick: 'dave', account: 'dave@node' });
    frame({ type: 'chat', peerId: 'p1', sender: 'bob', account: 'bob@node', payload: 'hello' });
    expect(seen.thread!.data.messages.at(-1)).toMatchObject({ who: 'bob', text: 'hello', mine: true });
    expect(seen.crew!.data.people.map(p => p.label).sort()).toEqual(['bob', 'dave']);
    frame({ type: 'peer-left', peerId: 'p3' });
    expect(seen.crew!.data.people.map(p => p.label)).toEqual(['bob']);
  });

  it('takes the conversation and the people away when the person signs out, and the next person starts clean', async () => {
    const { frame, sockets, mounted, app, until } = await room();
    frame({ type: 'joined', peerId: 'p1', account: 'bob@node', showAccounts: true, peers: [] });
    frame({ type: 'chat', peerId: 'p1', sender: 'bob', account: 'bob@node', payload: 'only for bob' });
    expect(JSON.stringify([...mounted])).toContain('only for bob');

    app.onLogout();
    expect([...mounted]).toEqual([]);
    expect(sockets[0]!.closed).toBe(true);

    app.onReady({ ...app.session, owner: 'alice' });
    await until(() => sockets.length === 2);
    const next = (d: unknown) => sockets[1]!.onmessage!({ data: JSON.stringify(d) });
    next({ type: 'joined', peerId: 'p9', account: 'alice@node', showAccounts: true, peers: [] });
    next({ type: 'chat', peerId: 'p9', sender: 'alice', account: 'alice@node', payload: 'hello from alice' });
    // Bob's socket reports its end only now, and a last line arrives on it: neither reaches alice's room.
    frame({ type: 'chat', peerId: 'p1', sender: 'bob', account: 'bob@node', payload: 'late line' });
    sockets[0]!.onclose!();
    const shown = JSON.stringify([...mounted]);
    expect(shown).toContain('hello from alice');
    expect(shown).toContain('"label":"alice"');
    expect(shown).not.toContain('only for bob');
    expect(shown).not.toContain('late line');
  });
});
