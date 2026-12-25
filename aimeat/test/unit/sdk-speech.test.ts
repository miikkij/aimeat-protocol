/**
 * @file test/unit/sdk-speech.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The microphone of aimeat-speech (src/static/sdk-libs/speech/): it is on only between
 *   listen() and stopListening(). A stop while the browser still asks for the permission, a second
 *   listen(), a recorder the browser cannot make, and a refused permission in continuous listening
 *   each leave no open microphone and no endless restart; dictation, a recorded clip and continuous
 *   listening work as before. getUserMedia, MediaRecorder and SpeechRecognition are stubs the test
 *   answers itself, so the order of events is the test's.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sdk-speech.test.ts
 * @version-history
 *   v1.0.0 - 2026-12-25 - Initial (security review portion 57).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const g = globalThis as any;
let speech: any;

/** One microphone the browser gave: its track says whether it was stopped. */
type Mic = { getTracks: () => Array<{ stop: () => void }>; open: boolean };
function mic(): Mic {
  const m: Mic = { open: true, getTracks: () => [{ stop: () => { m.open = false; } }] };
  return m;
}

/** The permission questions waiting for an answer, in the order they were asked. */
const asked: Array<{ allow: (m: Mic) => void; refuse: (e: Error) => void }> = [];
const recorders: any[] = [];
let recorderThrows = false;

class Recorder {
  state = 'inactive';
  ondataavailable: ((e: any) => void) | null = null;
  onstop: (() => void) | null = null;
  constructor(public stream: Mic) {
    if (recorderThrows) throw new Error('mimeType is not supported');
    recorders.push(this);
  }
  start() { this.state = 'recording'; }
  stop() {
    if (this.state !== 'recording') throw new Error('InvalidStateError');
    this.state = 'inactive';
    queueMicrotask(() => { this.ondataavailable?.({ data: new Blob(['sound']) }); this.onstop?.(); });
  }
}

const recognitions: any[] = [];
class Recognition {
  lang = ''; continuous = false; interimResults = false; starts = 0; stops = 0;
  onstart: any; onresult: any; onerror: any; onend: any;
  constructor() { recognitions.push(this); }
  start() { this.starts += 1; }
  stop() { this.stops += 1; }
  result(text: string) { this.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: text, confidence: 0.9 }], { isFinal: true })] }); }
  fail(error: string) { this.onerror({ error }); this.onend(); }
}

/** Let the promises that are ready run. */
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

const heard: string[] = [];
beforeAll(async () => {
  vi.stubGlobal('window', { SpeechRecognition: Recognition });
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: () => new Promise((allow, refuse) => { asked.push({ allow, refuse }); }) } });
  vi.stubGlobal('MediaRecorder', Recorder);
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  await import('../../src/static/sdk-libs/speech/index.js');
  speech = g.window.AIMEAT.speech;
  for (const name of ['listening', 'stopped', 'error', 'result']) speech.on(name, () => heard.push(name));
});
beforeEach(() => { vi.useFakeTimers(); asked.length = 0; recorders.length = 0; recognitions.length = 0; heard.length = 0; recorderThrows = false; });
afterEach(() => { speech.stopListening(); speech.use('stt', null); vi.useRealTimers(); });

/** A provider that keeps the clips it got. */
function provider() {
  const clips: Blob[] = [];
  speech.use('stt', { listen: async (blob: Blob) => { clips.push(blob); return { text: 'hello', confidence: 0.8 }; } });
  return clips;
}

describe('listening through a provider', () => {
  it('records a clip, closes the microphone, and answers the text', async () => {
    const clips = provider();
    const answer = speech.listen({ lang: 'fi-FI', timeout: 1000 });
    const m = mic();
    asked[0].allow(m); await settle();
    expect(speech.listening).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await answer).toEqual({ text: 'hello', confidence: 0.8, lang: 'fi-FI' });
    expect(clips).toHaveLength(1);
    expect(m.open).toBe(false);
    expect(speech.listening).toBe(false);
    expect(heard).toEqual(['listening', 'stopped', 'result']);
  });

  it('continuous listening records until stopListening(), and then the clip is sent', async () => {
    const clips = provider();
    const answer = speech.listen({ continuous: true });
    const m = mic();
    asked[0].allow(m); await settle();
    await vi.advanceTimersByTimeAsync(60000);
    expect(m.open).toBe(true);
    speech.stopListening();
    expect((await answer).text).toBe('hello');
    expect(clips).toHaveLength(1);
    expect(m.open).toBe(false);
  });

  it('a stop while the browser asks for the permission keeps the microphone off, and nothing is sent', async () => {
    const clips = provider();
    const answer = speech.listen({ continuous: true, lang: 'fi-FI' });
    speech.stopListening();
    const m = mic();
    asked[0].allow(m); await settle();
    expect(m.open).toBe(false);
    expect(recorders).toHaveLength(0);
    expect(clips).toHaveLength(0);
    expect(speech.listening).toBe(false);
    expect(heard).toEqual(['stopped']);
    expect(await answer).toEqual({ text: '', confidence: 0, lang: 'fi-FI' });
  });

  it('a second listen() closes the first microphone, whether it recorded or still waited', async () => {
    provider();
    const first = speech.listen({ continuous: true });
    const m1 = mic();
    asked[0].allow(m1); await settle();
    const second = speech.listen({ continuous: true });
    await settle();
    expect(m1.open).toBe(false);
    expect((await first).text).toBe('hello');
    const third = speech.listen({ continuous: true });
    const m2 = mic(); const m3 = mic();
    asked[2].allow(m3); await settle();
    asked[1].allow(m2); await settle();
    expect([m2.open, m3.open]).toEqual([false, true]);
    expect((await second).text).toBe('');
    expect(speech.listening).toBe(true);
    speech.stopListening();
    await third;
    expect(m3.open).toBe(false);
  });

  it('the time limit of a clip that ended does not end the next one', async () => {
    provider();
    void speech.listen({ timeout: 1000 });
    asked[0].allow(mic()); await settle();
    speech.stopListening(); await settle();
    void speech.listen({ timeout: 5000 });
    const m = mic();
    asked[1].allow(m); await settle();
    await vi.advanceTimersByTimeAsync(1500);
    expect(m.open).toBe(true);
    await vi.advanceTimersByTimeAsync(4000);
    expect(m.open).toBe(false);
  });

  it('a browser that cannot record closes the microphone and says why', async () => {
    provider();
    recorderThrows = true;
    const answer = speech.listen({}).catch((e: Error) => e);
    const m = mic();
    asked[0].allow(m); await settle();
    expect((await answer).message).toContain('not supported');
    expect(m.open).toBe(false);
    expect(speech.listening).toBe(false);
    expect(heard).toEqual(['error']);
  });

  it('a refused permission rejects, and the next listen() asks again', async () => {
    provider();
    const answer = speech.listen({}).catch((e: Error) => e);
    asked[0].refuse(new Error('Permission denied')); await settle();
    expect((await answer).message).toBe('Permission denied');
    const again = speech.listen({ timeout: 10 });
    asked[1].allow(mic()); await settle();
    await vi.advanceTimersByTimeAsync(10);
    expect((await again).text).toBe('hello');
  });
});

describe('listening with the browser\'s own recognition', () => {
  it('answers the first final result', async () => {
    const answer = speech.listen({ lang: 'fi-FI' });
    recognitions[0].onstart();
    recognitions[0].result('hei');
    expect(await answer).toEqual({ text: 'hei', confidence: 0.9, lang: 'fi-FI' });
  });

  it('continuous listening goes on when the browser ends it, after silence too', async () => {
    void speech.listen({ continuous: true });
    const r = recognitions[0];
    r.onstart(); r.result('one'); r.onend();
    expect(r.starts).toBe(2);
    for (let i = 0; i < 5; i++) { r.onstart(); r.fail('no-speech'); }
    expect(r.starts).toBe(7);
  });

  it('stopListening() ends continuous listening', async () => {
    void speech.listen({ continuous: true });
    const r = recognitions[0];
    r.onstart();
    speech.stopListening();
    r.onend();
    await vi.advanceTimersByTimeAsync(60000);
    expect([r.starts, r.stops]).toEqual([1, 1]);
  });

  for (const refusal of ['not-allowed', 'service-not-allowed', 'audio-capture']) {
    it('does not ask again after ' + refusal, async () => {
      void speech.listen({ continuous: true });
      const r = recognitions[0];
      r.fail(refusal);
      await vi.advanceTimersByTimeAsync(600000);
      expect(r.starts).toBe(1);
      expect(heard).toEqual(['error', 'stopped']);
      void speech.listen({ continuous: true });
      expect(recognitions[1].starts).toBe(1);
    });
  }

  it('waits longer before each restart after an error, and starts at once again when it hears', async () => {
    void speech.listen({ continuous: true });
    const r = recognitions[0];
    const waits: number[] = [];
    for (let i = 0; i < 8; i++) {
      const before = r.starts;
      r.fail('network');
      expect(r.starts).toBe(before);
      let ms = 0;
      while (r.starts === before && ms < 60000) { await vi.advanceTimersByTimeAsync(250); ms += 250; }
      waits.push(ms);
    }
    expect(waits).toEqual([500, 1000, 2000, 4000, 8000, 10000, 10000, 10000]);
    r.onstart(); r.result('back'); r.onend();
    expect(r.starts).toBe(10);
  });

  it('a stop during that wait is a stop', async () => {
    void speech.listen({ continuous: true });
    const r = recognitions[0];
    r.fail('network');
    speech.stopListening();
    await vi.advanceTimersByTimeAsync(60000);
    expect(r.starts).toBe(1);
  });

  it('a second listen() ends the first one', async () => {
    void speech.listen({ continuous: true });
    void speech.listen({ continuous: true });
    const [first, second] = recognitions;
    expect(first.stops).toBe(1);
    first.onend();
    expect([first.starts, second.starts]).toEqual([1, 1]);
  });

  it('a last result that comes after stopListening() still answers', async () => {
    const answer = speech.listen({});
    recognitions[0].onstart();
    speech.stopListening();
    recognitions[0].result('late');
    expect((await answer).text).toBe('late');
  });
});
