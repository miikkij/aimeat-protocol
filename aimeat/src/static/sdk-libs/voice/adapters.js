/**
 * @file voice/adapters.js
 * @description Authenticated node adapters. Provider keys and endpoint selection remain on the server.
 * @structure request, events, nodeAdapters
 * @usage nodeAdapters(config, emit).complete(messages, { signal })
 * @version-history
 *   v1.1.3 - 2026-12-25 - The budget of an answer is remembered for the account that asked only (security
 *     review portion 55).
 *   v1.1.2 - 2026-11-15 - The comment in speak() says the voice too is the node's choice when left out:
 *     the defaults now hold voice '' as well (config.js v1.1.0). No code change.
 *   v1.1.1 - 2026-11-15 - speak() leaves an empty tts.model or tts.voice out of the request: POST
 *     /v1/ai/speak refuses an empty string for either, and the defaults hold model ''.
 *   v1.1.0 - 2026-10-08 - speak() follows the start frame's audio.sample_rate and channels for PCM, and
 *     a refused request keeps the node's details on the error.
 *   v1.0.0 - 2026-09-19 - STT plus NDJSON completion and speech streaming.
 */
import { getSession } from '../_core/session.js';
import { NODE_URL } from '../_core/config.js';
import { noteBudget } from '../_core/spend.js';

/** The session each answer was asked with: its budget belongs to that account. @type {WeakMap<Response, any>} */
const madeWith = new WeakMap();

/** @param {any} body @param {string} path @param {AbortSignal} signal */
async function request(body, path, signal) {
  const session = /** @type {any} */ (getSession('aimeat-voice.js'));
  const send = () => fetch(NODE_URL + path, { method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + session.jwt }, body: JSON.stringify(body) });
  let response = await send();
  if (response.status === 401 && session.refresh) { await session.refresh(); signal.throwIfAborted(); response = await send(); }
  if (!response.ok) {
    const envelope = await response.json();
    throw Object.assign(new Error(envelope.error?.message || 'Voice request failed'), {
      code: envelope.error?.code || 'PROVIDER_ERROR', status: response.status, details: envelope.error?.details,
    });
  }
  madeWith.set(response, session);
  return response;
}
/** @param {Response} response @param {(event:any) => void} emit */
async function* events(response, emit) {
  const reader = response.body.getReader(); const decoder = new TextDecoder(); let pending = ''; let done = false;
  try {
    while (true) {
      const chunk = await reader.read();
      pending += decoder.decode(chunk.value, { stream: !chunk.done });
      if (pending.length > 2_000_000) throw new Error('Voice stream frame is too large');
      let end;
      while ((end = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, end); pending = pending.slice(end + 1);
        if (!line.trim()) continue;
        const event = JSON.parse(line);
        if (event.type === 'error') throw Object.assign(new Error(event.message), { code: event.code, details: event.details });
        if (event.type === 'done') { done = true; if (event.budget) noteBudget(event.budget, madeWith.get(response)); emit(event); }
        yield event;
      }
      if (chunk.done) break;
    }
    if (!done || pending.trim()) throw new Error('Voice stream ended before completion');
  } finally { await reader.cancel(); reader.releaseLock(); }
}
/** @param {any} config @param {(event:any) => void} emit */
export function nodeAdapters(config, emit) {
  return {
    async transcribe(blob, { signal }) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = ''; for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      const response = await request({ audio_base64: btoa(binary), mime: blob.type, filename: 'voice.wav',
        model: config.stt.model || undefined, language: config.stt.language || config.language.split('-')[0],
        temperature: config.stt.temperature, app_id: config.appId }, '/v1/ai/transcribe', signal);
      const envelope = await response.json();
      if (envelope.data?.budget) noteBudget(envelope.data.budget, madeWith.get(response));
      emit({ type: 'usage', stage: 'stt', ...envelope.data });
      return envelope.data.text;
    },
    async *complete(messages, { signal }) {
      const response = await request({ messages, app_id: config.appId, model: config.llm.model || undefined,
        temperature: config.llm.temperature, top_p: config.llm.topP, max_tokens: config.llm.maxTokens ?? undefined,
        reasoning: config.llm.reasoning }, '/v1/ai/stream', signal);
      for await (const event of events(response, e => emit({ ...e, stage: 'llm' }))) if (event.type === 'text') yield event.text;
    },
    async *speak(text, { signal }) {
      // An empty model or voice is left out, as transcribe and complete do for their model: the route
      // takes each as an optional string of at least one character. The node then chooses the model by
      // the speech role, and the voice from the owner's speech provider, then the node's default; with
      // no voice anywhere the route answers NO_TTS_VOICE.
      const response = await request({ input: text, app_id: config.appId, model: config.tts.model || undefined,
        voice: config.tts.voice || undefined, response_format: config.tts.format, speed: config.tts.speed,
        instructions: config.tts.instructions }, '/v1/ai/speak', signal);
      for await (const event of events(response, e => emit({ ...e, stage: 'tts' }))) {
        // The node's start frame says the PCM layout when the provider is known (24000 Hz mono for
        // OpenAI and OpenRouter): the player follows it rather than the configured guess.
        if (event.type === 'start' && event.audio && config.tts.format === 'pcm') {
          if (event.audio.sample_rate) config.tts.sampleRate = event.audio.sample_rate;
          if (event.audio.channels) config.tts.channels = event.audio.channels;
        }
        if (event.type === 'audio') yield Uint8Array.from(atob(event.data), c => c.charCodeAt(0));
      }
    },
  };
}
