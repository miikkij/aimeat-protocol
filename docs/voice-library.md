# Voice conversations in AIMEAT apps

Load `/v1/libs/aimeat-auth.js` and `/v1/libs/aimeat-voice.js`. Declare `ai:use` in the app's scopes.
The signed-in owner's provider credentials remain on the node. The built-in stages use the owner's
AI providers in the owner's order, under the owner's model policy: OpenRouter, another OpenAI-compatible
endpoint, an Anthropic provider (reply only, through the node's converter) or an extension provider
whose `ai.speak` action speaks. The reply tries the next provider when one fails before its first byte;
the speech uses the owner's speech fallback (`aimeat/src/services/ai/voice.ts`). Each stage has its
own model and parameters, and without a model the stage's AI role decides. Nothing
records, calls a provider or persists a transcript until the app starts a session and submits a turn.

```js
const voice = AIMEAT.voice.createSession({
  appId: 'companion.html',     // The signed app's own file name, with or without .html, or its full owner/filename.
  preset: 'balanced',          // balanced | responsive | patient
  language: 'fi-FI',
  input: { mode: 'vad' },      // vad | manual | text
  systemPrompt: 'Answer in Finnish. Keep spoken answers concise.',
  stt: { model: 'your-transcription-model', language: 'fi' },
  llm: { model: 'your-conversation-model', temperature: 0.5 },
  tts: { model: 'your-speech-model', voice: 'your-voice', format: 'pcm', sampleRate: 24000 },
  turn: { silenceMs: 700, minSpeechMs: 250, maxSpeechMs: 30000, bargeIn: false, resumeQuietMs: 300 },
  chunking: { mode: 'sentence', minChars: 24, maxChars: 1200, maxWaitMs: 350 },
  playback: { bufferMs: 80, maxBufferedMs: 3000, maxPendingSegments: 3 },
});
voice.on('transcript', ({ role, text, final }) => showTranscript(role, text, final));
voice.on('state', ({ state }) => showState(state));
voice.on('error', ({ error }) => showError(error.message));
startButton.onclick = () => voice.start(); // User gesture unlocks audio and requests microphone permission.
stopButton.onclick = () => voice.stop();   // Cancels the turn and releases microphone/audio resources.
```

The model and voice strings above are placeholders, and each one is optional for a node stage: leave
it out and the node chooses. The library sends `tts.voice` only when the app sets it; without one, the
node applies the voice set on the owner's speech provider, then the node's default voice, and refuses
the speech with 400 `NO_TTS_VOICE` when neither is set. On an OpenRouter provider, a speech model that
OpenRouter lists with no voices is asked with no voice instead. Query the provider catalogue with
`output_modalities=transcription` and `output_modalities=speech`; the default chat catalogue omits
those models. Check each selected TTS model's voice, format, sample rate and channel contract.
PCM means signed 16-bit little-endian samples; the library does not guess a WAV header or resample a
provider's bytes. MP3 is also supported, buffered one bounded segment at a time before decoding.
PCM starts playing incrementally. A provider that does not support PCM must use MP3 explicitly.

## Lifecycle and events

- `start()` opens playback and, unless input.mode is text, the microphone. Call it from a user gesture.
- Manual mode: `begin()` starts recording and interrupts a reply; `commit()` submits the recorded turn.
- VAD mode: local audio energy detects a turn; silenceMs ends it. This is energy detection, not a
  semantic end-of-turn model. Echo cancellation is requested from the browser but is not guaranteed.
  By default, capture discards input during a response and waits for 300 ms of continuous quiet
  afterwards (`turn.resumeQuietMs`). This rejects speaker feedback and its tail before the next
  automatic turn. Wait for the reply to finish before speaking. `interrupt()` remains available.
  With headphones, opt into `turn.bargeIn: true` to interrupt by speaking. Energy detection cannot
  distinguish residual echo from user speech, so this option can self-interrupt on speakers.
- `sendText(text)` skips STT; `sendAudio(blob)` runs STT without requiring manual capture.
- `interrupt()` cancels STT/model/TTS requests, stops scheduled sound and discards the pending queue.
- `stop()` releases devices and allows reconfiguration; `close()` also clears history and listeners.
- When the signed-in person signs out, or another person signs in, the session stops, closes the
  microphone and forgets its history. A guest who signs in goes on with the same history.
- `configure(patch)` changes a stopped session. Switching presets resets turn, chunking and playback
  settings to that preset; explicit values in the same patch override it. Models stay unchanged.
  Unknown keys and invalid bounds throw before a call.
- `config`, `history`, `AIMEAT.voice.defaults` and `.presets` return copies.
- `clearHistory()` clears idle conversation history; it is never stored by the library.
- `on(name, handler)` returns an unsubscribe function. Events: state, transcript, segment, audio,
  level, interrupted, timing, usage, error. States: idle, ready, listening, transcribing, thinking,
  speaking, error, closed. A complete turn returns `{text, spoken, turn}`.

Timing events measure milliseconds from submitting the turn. firstAudio is the first audio block
scheduled in the browser, not an acoustic measurement at the speaker. complete includes playback.
Usage events contain each stage's terminal usage, budget and provenance when available. Display the
AI conversation notice and disclose generated content with the existing AIMEAT.ai helpers when
the app displays or publishes it. Synthetic audio is marked in the server stream metadata and its
provenance identifies the generated audio bytes, not the text that was read aloud.

Only fully played segments enter assistant history. On interruption, a partly played segment is
omitted conservatively: the library cannot know which words inside it were audible. User turns are
retained. history.maxTurns bounds memory; closing a session clears it.

## Configuration contract

| Group | Parameters and balanced defaults |
|---|---|
| input | mode manual; echoCancellation, noiseSuppression, autoGainControl true |
| turn | silenceMs 700; minSpeechMs 250; maxSpeechMs 30000; threshold 0.025 RMS; preRollMs 200; bargeIn false; interruptMs 200; resumeQuietMs 300 |
| stt | provider node; model empty uses owner/node STT default; language empty uses session language; temperature 0 |
| llm | provider node; model empty uses existing model selection; temperature 0.7; topP 1; maxTokens null (no default cap, optional explicit limit); reasoning null |
| tts | provider node; model empty uses the owner's provider, then the owner's default, then the node's speech default; voice empty uses the voice set on the owner's speech provider, then the node's default voice (`AIMEAT_TTS_VOICE_DEFAULT`), and with neither the speech request fails with 400 `NO_TTS_VOICE`; format pcm; sampleRate 24000; channels 1; speed 1; instructions empty |
| chunking | mode sentence; minChars 24; maxChars 1200; maxWaitMs 350 (latency mode only) |
| playback | bufferMs 80; maxBufferedMs 3000; maxPendingSegments 3; volume 1 |
| history | maxTurns 12 |
| session | appId, language fi-FI, systemPrompt empty, timeoutMs 120000 |

responsive uses silenceMs 450, minChars 12, maxChars 1200, maxWaitMs 180, bufferMs 40.
patient uses silenceMs 1200, minChars 50, maxChars 2000, maxWaitMs 700, bufferMs 150.
These are starting values, not latency guarantees. Shorter segments start sooner but can sound less
continuous and create more TTS requests. maxPendingSegments applies backpressure to model reads;
maxBufferedMs bounds scheduled audio. The library never repeats a paid call and never changes the
provider itself; the owner's provider order on the node decides that, as the first section says.

Version 1.1 uses AudioWorklet for microphone capture, including VAD. It requires a secure browser
context and permission to load a blob module, which the hosted-app CSP allows. No deprecated
ScriptProcessor fallback is used. The app decides its input mode; a conversational app should choose
`input.mode: 'vad'` so one start gesture enables repeated spoken turns without Send buttons.

Sentence mode waits for punctuation or stream completion, with maxChars as the hard safety bound.
Choose `chunking.mode: 'latency'` explicitly to allow maxWaitMs to flush an incomplete sentence.
Speech requests are prefetched up to maxPendingSegments while previous audio plays. Each queued
stream holds at most 1 MB plus one provider frame (maximum 8 MB); consumption applies backpressure.
PCM sentences share one audio timeline without draining or inserting startup padding between them.
Provider pauses can still underrun that timeline. Prefetched requests may incur charges even when
interrupted; interruption cancels all of them and retains only fully played segments in history.

The built-in TTS instructions field maps to OpenRouter's OpenAI provider options. Other vendors'
extra parameters belong in a custom stage adapter. They are never assumed portable.

## Replace any stage

The serializable configuration and executable adapters are separate. Set a stage's provider to
custom to replace just that stage; the others continue to use the node.

```js
const voice = AIMEAT.voice.createSession({
  input: { mode: 'text' },
  llm: { provider: 'custom' },
  tts: { model: 'your-speech-model' },
}, {
  async *complete(messages, { signal, config, turn }) {
    // Feed the app's existing agent, retrieval or tool loop into the same voice coordinator.
    for await (const text of myAgent.reply(messages, { signal })) yield text;
  },
});
```

Adapter signatures:

- `transcribe(blob, context) -> Promise<string>`
- `complete(messages, context) -> AsyncIterable<string>`
- `speak(text, context) -> AsyncIterable<Uint8Array>` in the configured PCM/MP3 format

Every context contains `{signal, config, turn}`. An adapter must honor cancellation and yield only
final user-facing text or audio. A custom adapter owns its credentials, consent and billing path;
never put a permanent provider key into a hosted app. Apps may drive input via sendAudio/sendText
to integrate a different recorder, streaming recognizer or turn detector.

## Server API

`POST /v1/ai/transcribe` remains the shared STT endpoint, with optional temperature and disconnect
cancellation. App tokens are attributed from their signed app identity. `app_id` may be the app's own
file name, with or without `.html`, or its full `owner/filename`; another app's id, the same file name
under another owner included, is 403 `APP_ID_MISMATCH`, and the details give both ids.

`POST /v1/ai/stream` accepts app_id, messages, optional model, temperature, top_p, max_tokens and
reasoning. `POST /v1/ai/speak` accepts app_id, input (1..4000 characters), model, voice,
response_format (pcm/mp3), speed and instructions. Both also take role, provider and fallback, and an
app the owner left off the list of apps that may use their AI is refused with `APP_NOT_ALLOWED`. Both
require ai:use and return newline-delimited
JSON: start, text/audio, done. After headers, failures are error frames; a stream without done is
not a successful turn. Audio frames contain base64 bytes. Abort the HTTP request to cancel.

The speech `start` and `done` frames include `audio` { `mime`, `sample_rate`, `channels`,
`sample_format` }: the provider's real format, which `AIMEAT.ai.speak()` and the voice library's node
adapter use to type and play the bytes. Refusals before the first byte: a speech request with no
voice, when the owner's speech provider and the node name none either (except an OpenRouter speech model that OpenRouter lists with no voices), is 400 `NO_TTS_VOICE`; a voice the model catalogue
says the model does not have is 400 `INVALID_VOICE`, before any paid call; a provider's permanent
refusal is 422 `PROVIDER_REJECTED` with the provider's reason (an mp3 the model does not make says to
ask for pcm); a provider's 429 is `RATE_LIMITED` with its `Retry-After`. After the first byte, an
error frame contains `TOO_LARGE` (413) at a size limit or `PROVIDER_ERROR` (502) for a broken stream,
with the refusal's details.

The built-in adapters use the authenticated session and refresh once on 401. Every stage shares
the existing daily and application budgets. OpenRouter TTS uses its catalogue's per-character price
for preflight and fallback accounting, then the generation endpoint's actual cost when available.
cost_exact distinguishes an actual cost from an estimate; cost_known is false for a custom speech
provider with neither price nor usage information. On a paid key such a call is recorded at the amount
it held while it ran, an estimate, and that amount counts in the budgets; a server that needs no key
costs 0. A cancellation can still incur a provider charge.

### Agent access

`aimeat_voice_reply` and `aimeat_voice_speak` expose these stages on node MCP, connector MCP and
CLI, with the same parameters and `ai:use` permission. Reply returns final text and metadata.
Speech returns a private `storage_key` and authenticated `fetch_url`, never base64 in model context.
The file is stored in the calling principal's storage namespace; the AI key and budget belong to the
owner behind that principal. Download requires `storage:read`; delete with `storage:write` when the
artifact is no longer needed. Files persist until deleted. No automatic public sharing occurs.
REST callers select these JSON-envelope results with `?json=1` on the same stream/speak routes.
Without that query the browser's incremental NDJSON transport is unchanged.

While a call runs, the node holds its estimated price against the owner's daily budget and the app's
daily cap, so calls started side by side count each other. A call starts while the recorded spend and
the held prices are under the limit, so one call can still pass the limit by its own cost. The holds
live in one node process: replicas do not see each other's. Provider-side limits remain appropriate
for a hard spending ceiling.

## Browser verification

`/dev/voice/index.html` is a development harness. Its explicit local test mode uses delayed text and
generated PCM to verify the real coordinator and browser audio without external calls. Node mode
uses the actual authenticated STT/LLM/TTS endpoints and requires selected models. Test both manual
and VAD turns, interruption during model generation and playback, invalid settings, restart, and
microphone release. Measure real provider latency separately from the local protocol test.
