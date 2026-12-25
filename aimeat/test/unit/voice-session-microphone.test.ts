/**
 * @file voice-session-microphone.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whose conversation a voice session holds and when its microphone is open: interrupt()
 *   while the session starts leaves a started session, never an open microphone beside one that says
 *   it is idle; and a talk ends, its history with it, when the person who had it signs out or another
 *   one signs in, while a renewed session of the same person changes nothing. The page's sign-in is a
 *   stub that sends the events aimeat-auth sends.
 * @usage cd aimeat && pnpm exec vitest run test/unit/voice-session-microphone.test.ts
 * @version-history
 *   v1.0.0 - 2026-12-25 - Initial (security review portion 57).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
import { createSession } from '../../src/static/sdk-libs/voice/session.js';

const listeners: Record<string, Array<() => void>> = {};
let signedIn: { ghii: string } | null = null;
const auth = {
  getSession: () => signedIn,
  on(event: string, fn: () => void) { (listeners[event] ??= []).push(fn); },
  off(event: string, fn: () => void) { listeners[event] = (listeners[event] ?? []).filter((f) => f !== fn); },
};
/** Sign in (or renew) as a person, or sign out with null, and send the event aimeat-auth sends. */
function person(ghii: string | null) {
  signedIn = ghii ? { ghii } : null;
  for (const fn of listeners[ghii ? 'login' : 'logout'] ?? []) fn();
}

const settle = () => new Promise((r) => setTimeout(r, 5));

/** A session whose microphones are counted, and whose permission question the test answers. */
function setup(mode: 'manual' | 'vad' | 'text' = 'vad', wait = false) {
  const mics: Array<{ open: boolean }> = [];
  let allow = () => {};
  const asked: any[] = [];
  const events: any[] = [];
  const capture = () => {
    const mic = { open: false }; let closed = false;
    mics.push(mic);
    return {
      async start() {
        if (wait) await new Promise<void>((r) => { allow = r; });
        if (!closed) mic.open = true;
      },
      begin() {}, commit() {},
      async close() { closed = true; mic.open = false; },
    };
  };
  const player = { open: vi.fn(), stop: vi.fn(), close: vi.fn(), async play(stream: AsyncIterable<Uint8Array>) { for await (const bytes of stream) expect(bytes.byteLength).toBeGreaterThan(0); } };
  const session = createSession({
    input: { mode }, stt: { provider: 'custom' }, llm: { provider: 'custom' }, tts: { provider: 'custom' }, chunking: { minChars: 2 },
  }, {
    transcribe: async () => 'Spoken',
    async *complete(messages: any) { asked.push(messages); yield 'An answer.'; },
    async *speak() { yield new Uint8Array([0, 0]); },
  }, { player: () => player, capture, adapters: () => ({}) });
  session.on('state', (e: any) => events.push(e.state));
  return { session, mics, player, asked, events, allow: () => allow() };
}

beforeEach(() => {
  for (const k of Object.keys(listeners)) delete listeners[k];
  signedIn = { ghii: 'alice@n1' };
  vi.stubGlobal('window', { AIMEAT: { auth } });
});
afterEach(() => vi.unstubAllGlobals());

describe('interrupt() while the session starts', () => {
  it('leaves a session that listens, and stop() closes its microphone', async () => {
    const { session, mics, events, allow } = setup('vad', true);
    const starting = session.start();
    await settle();
    session.interrupt();
    allow();
    await starting;
    expect(mics.map((m) => m.open)).toEqual([true]);
    expect(session.state).toBe('listening');
    expect(events).toEqual(['listening']);
    await session.start();
    expect(mics).toHaveLength(1);
    await session.stop();
    expect(mics.map((m) => m.open)).toEqual([false]);
    expect(session.state).toBe('idle');
  });

  it('stop() while the session starts still opens no microphone', async () => {
    const { session, mics, allow } = setup('vad', true);
    const starting = session.start();
    await settle();
    const stopping = session.stop();
    allow();
    await starting; await stopping;
    expect(mics.map((m) => m.open)).toEqual([false]);
    expect(session.state).toBe('idle');
    await expect(session.sendText('Hello')).rejects.toThrow('Start the voice session');
  });

  it('a start() right after a stop() that is not awaited has a microphone that stop() closes', async () => {
    const { session, mics } = setup('vad');
    await session.start();
    void session.stop();
    await session.start();
    await settle();
    expect(mics.map((m) => m.open)).toEqual([false, true]);
    expect(session.state).toBe('listening');
    await session.stop();
    expect(mics.map((m) => m.open)).toEqual([false, false]);
  });
});

describe('the person changes on the open page', () => {
  it('another person: the microphone closes, the history goes, and a new talk starts clean', async () => {
    const { session, mics, asked } = setup('vad');
    await session.start();
    await session.sendText('My secret');
    expect(session.history).toHaveLength(2);
    person(null); person('bob@n1');
    await settle();
    expect(mics[0].open).toBe(false);
    expect(session.state).toBe('idle');
    expect(session.history).toEqual([]);
    await session.start();
    await session.sendText('What did I say?');
    expect(asked[1]).toEqual([{ role: 'user', content: 'What did I say?' }]);
    await session.close();
  });

  it('a person with the same name on another server is another person', async () => {
    const { session, mics } = setup('vad');
    await session.start();
    await session.sendText('My secret');
    person('alice@n2');
    await settle();
    expect([mics[0].open, session.history.length]).toEqual([false, 0]);
    await session.close();
  });

  it('a stopped session gives its history to nobody else', async () => {
    const { session } = setup('text');
    await session.start();
    await session.sendText('My secret');
    await session.stop();
    expect(session.history).toHaveLength(2);
    person('bob@n1');
    await settle();
    expect(session.history).toEqual([]);
    await session.close();
  });

  it('a sign-out during a turn ends the turn and keeps nothing of it', async () => {
    const { session } = setup('text');
    await session.start();
    const turn = session.sendText('My secret').catch((e: Error) => e);
    person(null);
    expect((await turn as Error).name).toBe('AbortError');
    await settle();
    expect(session.history).toEqual([]);
    expect(session.state).toBe('idle');
    await session.close();
  });

  it('a sign-out while the permission question is open opens no microphone', async () => {
    const { session, mics, allow } = setup('vad', true);
    const starting = session.start();
    await settle();
    person(null);
    allow();
    await starting; await settle();
    expect(mics.map((m) => m.open)).toEqual([false]);
    expect(session.state).toBe('idle');
    await session.close();
  });

  it('a renewed session of the same person changes nothing', async () => {
    const { session, mics, asked } = setup('vad');
    await session.start();
    await session.sendText('First');
    person('alice@n1');
    await settle();
    expect([mics[0].open, session.state]).toEqual([true, 'listening']);
    await session.sendText('Second');
    expect(asked[1].map((m: any) => m.content)).toEqual(['First', 'An answer.', 'Second']);
    await session.close();
  });

  it('a guest who signs in goes on with the talk', async () => {
    signedIn = null;
    const { session, mics } = setup('vad');
    await session.start();
    await session.sendText('First');
    person('alice@n1');
    await settle();
    expect([mics[0].open, session.history.length]).toEqual([true, 2]);
    person('bob@n1');
    await settle();
    expect([mics[0].open, session.history.length]).toEqual([false, 0]);
    await session.close();
  });

  it('a closed session no longer listens for the sign-in', async () => {
    const { session, events } = setup('text');
    await session.start();
    await session.close();
    const count = events.length;
    person('bob@n1');
    await settle();
    expect(events).toHaveLength(count);
    expect(listeners.login).toEqual([]);
  });
});
