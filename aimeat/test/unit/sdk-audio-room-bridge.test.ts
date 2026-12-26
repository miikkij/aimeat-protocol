/**
 * @file test/unit/sdk-audio-room-bridge.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What AIMEAT.audio.connectRealtime() takes from another participant's message. The
 *   message was the options object of play() as it came, so its length decided how much memory and
 *   time each listener's page used. The bridge builds the options itself now, inside fixed limits;
 *   a call the app makes itself has none of them.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sdk-audio-room-bridge.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 84).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installGlobals, makeAudioContext } from './phaser-stub.mjs';

const RATE = 8000; // a small sample rate, so that the long buffer of the app's own call stays small
let restore: () => void;
let ctx: any;
let buffers: number[];
let warned: string[];

beforeEach(() => {
  vi.resetModules();
  restore = installGlobals();
  buffers = [];
  warned = [];
  vi.spyOn(console, 'warn').mockImplementation((...a: unknown[]) => { warned.push(a.join(' ')); });
  ctx = makeAudioContext();
  ctx.sampleRate = RATE;
  ctx.createBuffer = (_channels: number, length: number) => {
    buffers.push(length);
    return { length, getChannelData: () => new Float32Array(length) };
  };
  (globalThis as any).AudioContext = function () { return ctx; };
});
afterEach(() => {
  delete (globalThis as any).AIMEAT;
  restore();
  vi.restoreAllMocks();
});

async function room(): Promise<{ audio: any; plays: any[]; broadcast: (p: unknown) => void; peerData: (d: unknown) => void }> {
  await import('../../src/static/sdk-libs/audio/index.js' as string);
  const audio = (globalThis as any).AIMEAT.audio;
  const handlers: Record<string, (m: unknown) => void> = {};
  audio.connectRealtime({ on: (ev: string, fn: (m: unknown) => void) => { handlers[ev] = fn; }, off: () => {} });
  // A synth of the app's own shows the options as a voice gets them.
  const plays: any[] = [];
  audio.synth({ name: 'lead' }).play = (note: unknown, opts: unknown) => { plays.push([note, opts]); };
  return {
    audio, plays,
    broadcast: p => handlers.broadcast({ type: 'broadcast', from: 'p-bob', payload: p }),
    peerData: d => handlers['peer-data']({ peerId: 'p-bob', data: d }),
  };
}

describe('a participant\'s note is played inside fixed limits', () => {
  it('a long note makes a buffer of at most 30 seconds, by both message kinds', async () => {
    const { broadcast, peerData } = await room();
    broadcast({ instrument: 'flute', note: 'C4', duration: 3000 });
    peerData({ instrument: 'flute', note: 'E4', duration: 3000 });
    expect(buffers).toHaveLength(2);
    expect(Math.max(...buffers)).toBe(RATE * 30);
  });

  it('velocity is 0 to 1, a note starts a short time ahead at most, and a value of another type is left out', async () => {
    const { plays, broadcast } = await room();
    broadcast({ instrument: 'lead', note: 'C4', velocity: 900, duration: -5, when: ctx.currentTime + 86400 });
    broadcast({ instrument: 'lead', note: 'C4', velocity: -1, filter: 1e12, vibrato: 1e9, wave: 'custom' });
    broadcast({ instrument: 'lead', note: 'C4', velocity: '1', duration: '9', when: 'soon', destination: {}, extra: 1 });
    expect(plays[0][1]).toEqual({ velocity: 1, duration: 0, when: ctx.currentTime + 5 });
    expect(plays[1][1]).toEqual({ velocity: 0, filter: 20000, vibrato: 10 });
    expect(plays[2][1]).toEqual({});
  });

  it('an instrument or a note that is not text is not played', async () => {
    const { plays, broadcast } = await room();
    broadcast({ instrument: ['lead'], note: 'C4' });
    broadcast({ instrument: 'lead', note: { trim: 1 } });
    broadcast(null);
    expect(plays).toEqual([]);
  });

  it('a bus is used when the app made it, and none is made for a message', async () => {
    const { audio, plays, broadcast } = await room();
    audio.bus('band');
    const made = ctx.gains.length;
    broadcast({ instrument: 'lead', note: 'C4', destination: 'band' });
    broadcast({ instrument: 'lead', note: 'C4', destination: 'somebody-elses' });
    broadcast({ instrument: 'lead', note: 'C4', destination: 'constructor' });
    expect(plays.map(p => p[1])).toEqual([{ destination: 'band' }, {}, {}]);
    expect(ctx.gains.length).toBe(made);
    broadcast({ instrument: 'piano', note: 'C4', destination: 'somebody-elses' });
    // The piano voice has two gains of its own, and no bus is made beside them.
    expect(ctx.gains.length).toBe(made + 2);
  });
});

describe('what the bridge and the app did before still holds', () => {
  it('a note is played as it was sent when it is inside the limits', async () => {
    const { plays, broadcast } = await room();
    const when = ctx.currentTime + 1.6;
    broadcast({ instrument: 'lead', note: 'C4', velocity: 0.8, duration: 2, when, wave: 'square', filter: 900, vibrato: 0.3 });
    broadcast({ instrument: 'lead', hit: 'kick' });
    expect(plays).toMatchObject([
      ['C4', { velocity: 0.8, duration: 2, when, wave: 'square', filter: 900, vibrato: 0.3 }], ['kick', {}],
    ]);
  });

  it('the app\'s own call keeps its length', async () => {
    const { audio } = await room();
    audio.play('flute', 'C4', { duration: 40 });
    expect(buffers).toEqual([RATE * 40]);
  });
});
