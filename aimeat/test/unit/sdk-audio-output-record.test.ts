/**
 * @file sdk-audio-output-record.test.ts
 * @description AIMEAT.audio.output() is the one node that carries the final mix into ctx.destination,
 *   and it stays the same node when the limiter or mute is switched; record() taps it with a
 *   MediaStreamAudioDestinationNode and a MediaRecorder, picks the first supported type, refuses a
 *   type the browser cannot record or a browser without MediaRecorder, and stop() resolves with the
 *   Blob and disconnects the tap. Before this an app patched AudioNode.prototype.connect to find the mix.
 * @version-history
 *   v1.0.1 - 2026-12-16 - Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 - 2026-12-11 - Initial (aimeat-audio 1.3.0).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

type FakeNode = { kind: string; out: FakeNode[]; [k: string]: any };
let nodes: FakeNode[] = [];

function param() {
    return { value: 0, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {}, cancelScheduledValues() {}, setTargetAtTime() {} };
}
function node(kind: string): FakeNode {
    const n: FakeNode = {
        kind, out: [], type: '', buffer: null, curve: null, loop: false,
        frequency: param(), detune: param(), gain: param(), Q: param(), playbackRate: param(), delayTime: param(),
        threshold: param(), knee: param(), ratio: param(), attack: param(), release: param(),
        // Web Audio: disconnect() drops every output, disconnect(node) only that one.
        connect(to: FakeNode) { n.out.push(to); return to; },
        disconnect(to?: FakeNode) { n.out = to ? n.out.filter(o => o !== to) : []; },
        start() {}, stop() {},
    };
    nodes.push(n);
    return n;
}
class FakeAudioContext {
    state = 'running';
    currentTime = 10;
    sampleRate = 44100;
    destination: FakeNode;
    constructor() { this.destination = node('destination'); }
    createOscillator() { return node('oscillator'); }
    createGain() { const g = node('gain'); g.gain.value = 1; return g; }
    createBiquadFilter() { return node('filter'); }
    createBufferSource() { return node('buffer-source'); }
    createWaveShaper() { return node('waveshaper'); }
    createDelay() { return node('delay'); }
    createDynamicsCompressor() { return node('compressor'); }
    createMediaStreamDestination() {
        const n = node('stream-dest');
        const track = { stopped: false, stop() { track.stopped = true; } };
        n.stream = { id: 'stream-' + nodes.length, getTracks: () => [track], track };
        return n;
    }
    createBuffer(_ch: number, len: number) { return { length: len, getChannelData: () => new Float32Array(len) }; }
    decodeAudioData() { return Promise.resolve({ decoded: true }); }
    resume() { return Promise.resolve(); }
}

let supported: string[] = [];
let recorders: FakeMediaRecorder[] = [];
class FakeMediaRecorder {
    static isTypeSupported(t: string) { return supported.includes(t); }
    state = 'inactive';
    mimeType: string;
    timeslice: number | undefined;
    ondataavailable: ((e: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;
    onerror: ((e: unknown) => void) | null = null;
    constructor(public stream: any, opts?: { mimeType?: string }) { this.mimeType = opts?.mimeType ?? 'audio/webm'; recorders.push(this); }
    start(timeslice?: number) { this.state = 'recording'; this.timeslice = timeslice; }
    stop() {
        this.state = 'inactive';
        this.ondataavailable?.({ data: new Blob(['abc'], { type: this.mimeType }) });
        this.ondataavailable?.({ data: new Blob(['de'], { type: this.mimeType }) });
        queueMicrotask(() => this.onstop?.());
    }
}

beforeEach(() => {
    nodes = []; recorders = [];
    supported = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
    vi.resetModules();
    const g = globalThis as any;
    g.document = { addEventListener() {}, querySelector: () => null, getElementById: () => null };
    g.location = { origin: 'https://app.test', href: 'https://app.test/', hostname: 'app.test', pathname: '/', search: '', hash: '' };
    g.window = { AudioContext: FakeAudioContext, MediaRecorder: FakeMediaRecorder, addEventListener() {}, dispatchEvent() {}, location: g.location };
});
afterEach(() => { vi.restoreAllMocks(); });

async function audioLib() {
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    await import('../../src/static/sdk-libs/audio/index.js');
    return (globalThis as any).window.AIMEAT.audio;
}
const reaches = (from: FakeNode, to: FakeNode, seen = new Set<FakeNode>()): boolean =>
    from === to || (!seen.has(from) && (seen.add(from), from.out.some(o => reaches(o, to, seen))));

describe('AIMEAT.audio.output(): the final mix as one node', () => {
    it('is the only node into the speakers, and the master and the limiter reach it', async () => {
        const audio = await audioLib();
        const out = audio.output();
        const ctx = audio.context;
        expect(out.out).toEqual([ctx.destination]);
        expect(nodes.filter(n => n.out.includes(ctx.destination))).toEqual([out]);
        const comp = nodes.find(n => n.kind === 'compressor')!;
        expect(comp.out).toEqual([out]);
        audio.play('piano', 'C4');
        const masterGain = nodes.find(n => n.out.includes(comp))!;
        expect(reaches(masterGain, out)).toBe(true);
    });

    it('stays the same node and keeps the mix when the limiter or mute is switched', async () => {
        const audio = await audioLib();
        const out = audio.output();
        const comp = nodes.find(n => n.kind === 'compressor')!;
        const masterGain = nodes.find(n => n.out.includes(comp))!;
        audio.master.limiter = false;
        expect(audio.output()).toBe(out);
        expect(masterGain.out).toEqual([out]);
        audio.master.mute = true;
        audio.master.mute = false;
        audio.master.limiter = true;
        expect(audio.output()).toBe(out);
        expect(masterGain.out).toEqual([comp]);
        expect(out.out).toEqual([audio.context.destination]);
        const bus = audio.bus('drums');
        expect(reaches(bus, out)).toBe(true);
    });
});

describe('AIMEAT.audio.record(): the mix into a Blob', () => {
    it('taps output(), takes the first supported type and resolves a Blob on stop()', async () => {
        supported = ['audio/ogg;codecs=opus', 'audio/mp4'];
        const audio = await audioLib();
        const rec = audio.record({ timeslice: 500 });
        expect(rec.mime).toBe('audio/ogg;codecs=opus');
        const tap = nodes.find(n => n.kind === 'stream-dest')!;
        expect(audio.output().out).toContain(tap);
        expect(recorders).toHaveLength(1);
        expect(recorders[0].stream).toBe(tap.stream);
        expect(recorders[0].timeslice).toBe(500);
        const blob: Blob = await rec.stop();
        expect(blob).toBeInstanceOf(Blob);
        expect(blob.type).toBe('audio/ogg;codecs=opus');
        expect(await blob.text()).toBe('abcde');
        expect(audio.output().out).not.toContain(tap);
        expect(audio.output().out).toEqual([audio.context.destination]);
        expect(tap.stream.track.stopped).toBe(true);
        expect(await rec.stop()).toBe(blob);
    });

    it('Safari: audio/mp4 when webm and ogg are not supported', async () => {
        supported = ['audio/mp4'];
        const audio = await audioLib();
        expect(audio.record().mime).toBe('audio/mp4');
    });

    it('takes a named type the browser supports, and refuses one it does not', async () => {
        const audio = await audioLib();
        expect(audio.record({ mime: 'audio/webm' }).mime).toBe('audio/webm');
        supported = ['audio/mp4'];
        expect(() => audio.record({ mime: 'audio/webm;codecs=opus' })).toThrow(/cannot record audio\/webm;codecs=opus/);
    });

    it('refuses clearly in a browser without MediaRecorder', async () => {
        delete (globalThis as any).window.MediaRecorder;
        const audio = await audioLib();
        expect(() => audio.record()).toThrow(/needs MediaRecorder/);
        expect(nodes.some(n => n.kind === 'stream-dest')).toBe(false);
    });

    it('cancel() disconnects the tap and keeps nothing', async () => {
        const audio = await audioLib();
        const rec = audio.record();
        const tap = nodes.find(n => n.kind === 'stream-dest')!;
        rec.cancel();
        expect(audio.output().out).not.toContain(tap);
        await expect(rec.stop()).rejects.toThrow(/cancelled/);
    });
});
