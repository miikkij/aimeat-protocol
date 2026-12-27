/**
 * @file test/unit/ai-call-price-held.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a picture, a transcription and speech cost when the provider reports no charge
 *   (security review portion 38, F-aac3d756a9 and F-0532fb638c): the catalogue's price for what the
 *   answer reports, its tokens included, and else the amount the call held, on a key somebody pays for.
 *   The real services on a real SQLite store; the provider is a function behind the node's transport.
 *   - DENIAL: a paid call with no price is never recorded at $0, and a WAV header that claims an
 *     impossible rate does not make a long recording short;
 *   - KEPT: a provider without a key costs nothing, a reported charge stands, and a measured length is
 *     priced by the second.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-call-price-held.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 38).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
    const { providerNet } = await import('../helpers/ai-unit-node.js');
    return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});

import { aiUnitNode, providerNet, jsonAnswer, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { generateForOwner, type GenerateForOwnerResult } from '../../src/services/ai/image.js';
import { transcribeForOwner } from '../../src/services/ai/transcription.js';
import { streamSpeech } from '../../src/services/ai/voice.js';
import { readAllowance, remainingOf } from '../../src/services/ai/allowance.js';
import { audioSecondsOf } from '../../src/services/ai/internal/call-estimate.js';
import { loadCatalog } from '../../src/services/ai-catalog/store.js';

const ENV = 'AIMEAT_AI_KEY_OPENAI_HOUSE';
let node: AiUnitNode;
let n = 0;

/** The operator's OpenAI provider, its key paid by the operator, with 1 USD of allowance for alice. */
async function onHouseOpenAi(capability: string, model: string): Promise<void> {
    node = await aiUnitNode({ nodeId: `aimeat-price-held-${n++}`, settings: null, config: { chatFreeAllowanceUsd: 1, aiProviders: JSON.stringify([{
        id: 'house-openai', type: 'openai', title: 'OpenAI', auth: { type: 'env', env: ENV },
        capabilities: { [capability]: { enabled: true, model } },
    }]) } });
    await loadCatalog(node.storage, node.config);
}
const spent = async (): Promise<number> => 1 - remainingOf(await readAllowance(node.storage, node.config, node.owner));

beforeEach(() => { providerNet.reset(); process.env[ENV] = 'sk-house'; });
afterEach(async () => { delete process.env[ENV]; await node.close(); });

const PNG = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');
const picture = (): Promise<GenerateForOwnerResult> => generateForOwner(node.storage, node.config, node.owner, { prompt: 'A cat', caller: 'owner' } as never);
const transcribed = (data: Buffer, mime = 'audio/webm') =>
    transcribeForOwner(node.storage, node.config, node.owner, { audio: { data, mime, filename: 'a.webm' }, caller: 'owner' } as never);

/** A WAV whose header says what the arguments say, whatever its bytes are. */
function wav(bytes: number, o: { tag?: number; channels?: number; rate?: number; bits?: number } = {}): Buffer {
    const b = Buffer.alloc(44 + bytes);
    b.write('RIFF', 0); b.write('WAVEfmt ', 8); b.write('data', 36);
    b.writeUInt32LE(16, 16); b.writeUInt16LE(o.tag ?? 1, 20); b.writeUInt16LE(o.channels ?? 1, 22);
    b.writeUInt32LE(o.rate ?? 8000, 24); b.writeUInt16LE(o.bits ?? 8, 34);
    return b;
}

describe('F-aac3d756a9: a picture on a paid key is never recorded at $0', () => {
    it('DENIAL: a model priced per token costs what the answer\'s tokens cost', async () => {
        await onHouseOpenAi('image', 'gpt-image-2');
        providerNet.answer = () => jsonAnswer({ created: 1, data: [{ b64_json: PNG }], usage: { input_tokens: 1000, output_tokens: 4160, total_tokens: 5160 } });
        const r = await picture();
        // 5 USD a million in, 30 USD a million image tokens out.
        expect(r.usage).toMatchObject({ costExact: false, costUsd: expect.closeTo((1000 * 5 + 4160 * 30) / 1e6, 9) });
        expect(await spent()).toBeCloseTo(0.1298, 6);
        expect(node.ledger[0]).toMatchObject({ costUsd: expect.closeTo(0.1298, 6), priceRef: expect.stringMatching(/^(seed|catalog)@/) });
    });

    it('DENIAL: an answer that counts nothing costs what the call held, marked as an estimate', async () => {
        await onHouseOpenAi('image', 'gpt-image-2');
        providerNet.answer = () => jsonAnswer({ created: 1, data: [{ b64_json: PNG }] });
        await picture();
        expect(node.ledger[0]).toMatchObject({ costUsd: 0.25, priceRef: 'estimate' });
        expect(await spent()).toBeCloseTo(0.25, 6);
        // One after another until the allowance is used up, and then no more.
        for (let i = 0; i < 3; i++) await picture();
        await expect(picture()).rejects.toMatchObject({ code: 'QUOTA_EXHAUSTED' });
    });

    it('KEPT: a provider with no key costs nothing, and a charge the provider reports stands', async () => {
        node = await aiUnitNode({ nodeId: `aimeat-price-held-${n++}`, settings: { imageModel: 'stub/picture' } });
        providerNet.answer = () => jsonAnswer({ data: [{ b64_json: PNG }] });
        expect((await picture()).usage).toEqual({ costUsd: 0, costExact: false });
        providerNet.answer = () => jsonAnswer({ data: [{ b64_json: PNG }], usage: { cost: 0.01 } });
        expect((await picture()).usage).toEqual({ costUsd: 0.01, costExact: true });
    });
});

describe('F-aac3d756a9: speech and transcription', () => {
    it('DENIAL: speech on a model priced per token costs what the call held', async () => {
        await onHouseOpenAi('speech', 'gpt-4o-mini-tts');
        providerNet.answer = () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
        const frames: Array<Record<string, unknown>> = [];
        await streamSpeech(node.storage, node.config, node.owner, {
            input: 'a'.repeat(2000), response_format: 'mp3', speed: 1, voice: 'alloy', caller: 'owner',
        } as never, new AbortController().signal, async (f) => { frames.push(f as Record<string, unknown>); });
        expect(node.ledger[0]).toMatchObject({ costUsd: expect.closeTo(0.2, 6), priceRef: 'estimate' });
        expect(await spent()).toBeCloseTo(0.2, 6);
        // The frame says what was counted, and that neither a charge nor a price is known.
        expect(frames.at(-1)).toMatchObject({ type: 'done', cost_usd: expect.closeTo(0.2, 6), cost_exact: false, cost_known: false });
    });

    it('DENIAL: a compressed recording nobody measured costs its length by its size, not 0 seconds', async () => {
        await onHouseOpenAi('transcription', 'whisper-1');
        providerNet.answer = () => jsonAnswer({ text: 'hei' });
        const r = await transcribed(Buffer.alloc(240_000));
        // 240 000 bytes at 4 000 bytes a second is a minute, at 0.006 USD.
        expect(r.usage).toMatchObject({ costExact: false, costUsd: expect.closeTo(0.006, 9) });
        expect(r.seconds).toBeNull();
        expect(await spent()).toBeCloseTo(0.006, 9);
    });

    it('DENIAL: a transcription counted in tokens costs its tokens', async () => {
        await onHouseOpenAi('transcription', 'gpt-4o-transcribe');
        providerNet.answer = () => jsonAnswer({ text: 'hei', usage: { type: 'tokens', input_tokens: 10_000, output_tokens: 1000, total_tokens: 11_000 } });
        // 2.50 USD a million in, 10 out.
        expect((await transcribed(Buffer.alloc(4000))).usage.costUsd).toBeCloseTo((10_000 * 2.5 + 1000 * 10) / 1e6, 9);
    });

    it('KEPT: a length the provider measured is priced by the second', async () => {
        await onHouseOpenAi('transcription', 'whisper-1');
        providerNet.answer = () => jsonAnswer({ text: 'hei', duration: 30, language: 'english' });
        const r = await transcribed(Buffer.alloc(4000));
        expect(r.usage.costUsd).toBeCloseTo(0.003, 9);
        expect(r.seconds).toBe(30);
    });
});

describe('F-0532fb638c: what a WAV header may say about a recording\'s length', () => {
    beforeEach(async () => { await onHouseOpenAi('transcription', 'whisper-1'); });

    it.each([
        ['a sample rate no recording has', { rate: 4_000_000_000, channels: 2, bits: 32 }],
        ['65 535 channels', { channels: 65_535 }],
        ['64 bits a sample', { bits: 65_528 }],
        ['a compressed payload', { tag: 85, rate: 48_000, channels: 2, bits: 16 }],
    ])('DENIAL: %s: the length is guessed from the size', (_what, header) => {
        expect(audioSecondsOf(wav(400_000, header))).toEqual({ seconds: 400_044 / 4000, secondsGuessed: true });
    });

    it('DENIAL: such a file is recorded at the price of its size', async () => {
        providerNet.answer = () => jsonAnswer({ text: 'hei' });
        await transcribed(wav(400_000, { rate: 4_000_000_000, channels: 2, bits: 32 }), 'audio/wav');
        expect(await spent()).toBeCloseTo(100.011 * 0.0001, 6);
    });

    it.each([
        ['16 kHz mono of 16 bits', { rate: 16_000, bits: 16 }, 12.5],
        ['48 kHz stereo of 24 bits', { rate: 48_000, channels: 2, bits: 24 }, 400_000 / 288_000],
        ['32-bit float', { tag: 3, rate: 44_100, channels: 2, bits: 32 }, 400_000 / 352_800],
        ['the extensible form', { tag: 0xfffe, rate: 48_000, channels: 6, bits: 24 }, 400_000 / 864_000],
        ['telephone sound, A-law', { tag: 6, rate: 8000, bits: 8 }, 50],
    ])('KEPT: %s keeps its real length', (_what, header, seconds) => {
        expect(audioSecondsOf(wav(400_000, header))).toEqual({ seconds: expect.closeTo(seconds as number, 9), secondsGuessed: false });
    });
});
