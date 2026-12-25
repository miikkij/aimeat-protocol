/**
 * @file e2e-voice.ts
 * @description Real node, owner/app grants and local protocol peer: stream, speech, scope isolation,
 *   app attribution and concurrent accounting. No external provider calls or paid AI settings.
 * @version-history
 *   2026-12-14 - The reply over aimeat_voice_reply is counted on the owner's GET /v1/ai/usage/history.
 *   2026-11-15 - The voice library's default speech body has no voice either (aimeat-voice 1.2.0): the
 *     provider is asked for the voice set on the owner's speech provider, and with no voice on the
 *     provider and none on the node the route answers 400 NO_TTS_VOICE before any provider call.
 *   2026-11-15 - The voice library's default speech body, with no model, is answered 200 and the
 *     provider is asked for the owner's speech model (aimeat-voice 1.1.2).
 *   2026-10-25 - /v1/ai/complete from an app grant is held to the owner's per-app cap and allowlist of
 *     the app the grant names, whatever app_id the body sends (secaudit2026oct22).
 *   2026-10-19 - An app session sends its bare file name as app_id to speak, stream and transcribe and is
 *     answered 200; another app's file name, and the same file name under another owner, stay 403
 *     APP_ID_MISMATCH (wish-voice-routes-accept-the-app-s-own-file-name-as-app-id).
 *   v1.2.0 - 2026-10-12 - The owner aims the node at the peer with a provider of their own
 *     (PUT /v1/ai/providers/:id and PUT /v1/ai/routing) instead of PUT /v1/openrouter/settings, which
 *     node 4.0.0 removes (the 4.0.0 sweep). What the suite asserts is unchanged.
 *   v1.1.0 - 2026-10-08 - aiprov plan, workstream A: a provider's 400 is 422 PROVIDER_REJECTED with its
 *     reason (it asserted 502 until then, the hole the report from an organisation node found), mp3 refused with a pcm
 *     hint on REST and MCP, 429 with the provider's Retry-After, a redacted reason, a moderation 403
 *     as CONTENT_REFUSED, the audio block on start, done and json=1, key_source on the reply frames.
 *   v1.0.0 - 2026-09-19 - Voice pipeline API integration contract.
 */
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { registerOwner } from './helpers/owner-login.js';
const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
let passed = 0, failed = 0, providerCalls = 0;
/** The model the last speech request named at the peer: proves which default the node chose. */
let lastSpeechModel: unknown;
/** The voice the last speech request named at the peer: proves which default voice the node chose. */
let lastSpeechVoice: unknown;
async function test(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; console.log(`PASS ${name}`); }
  catch (error) { failed++; console.error(`FAIL ${name}: ${String(error)}`); }
}
function assert(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
async function call(path: string, body?: unknown, token?: string, method = 'POST') {
  const response = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await response.text();
  return { status: response.status, text, data: response.headers.get('content-type')?.includes('json') && !response.headers.get('content-type')?.includes('ndjson') ? JSON.parse(text) : null };
}
async function owner(prefix: string) {
  const name = prefix + Date.now(); const registered = await registerOwner(BASE, name);
  return { name, token: registered.token };
}
async function agent(owner: { name: string; token: string }, scopes: string[]) {
  const started = await call('/v1/agents/device-authorize', { agent_name: 'voice' + Date.now(), owner: owner.name });
  assert(started.status === 200, started.text);
  const approved = await call('/v1/agents/verify', { user_code: started.data.data.user_code, action: 'approve', scopes, owner_token: owner.token });
  assert(approved.status === 200, approved.text);
  const token = await call('/v1/agents/device-token', { device_code: started.data.data.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' });
  assert(token.status === 200, token.text); return token.data.token as string;
}
async function mcp(token: string) {
  let session = '', id = 0;
  async function rpc(method: string, params: object) {
    const response = await fetch(BASE + '/v1/mcp', { method: 'POST', headers: {
      'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: 'Bearer ' + token,
      ...(session ? { 'mcp-session-id': session, 'mcp-protocol-version': '2025-03-26' } : {}),
    }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) });
    session = response.headers.get('mcp-session-id') ?? session;
    const raw = await response.text();
    assert(response.status === 200, raw);
    return response.headers.get('content-type')?.includes('text/event-stream')
      ? raw.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6))).find(row => row.id === id)
      : JSON.parse(raw);
  }
  await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'Voice integration', version: '1' } });
  return (name: string, args: object) => rpc('tools/call', { name, arguments: args });
}
const peer = createServer(async (req, res) => {
  providerCalls++;
  const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk);
  if (req.url === '/chat/completions') {
    const input = JSON.parse(Buffer.concat(chunks).toString());
    const said = input.messages[0].content;
    // A refusal by content, and a refusal of the request: neither is "try again shortly".
    if (said === 'moderate') { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end('{"error":{"message":"Your input was flagged by moderation."}}'); return; }
    if (said === 'permanent') { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{"error":{"message":"No endpoints found for this model."}}'); return; }
    if (!input.stream) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Koko vastaus.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 8, cost: 0.001 } })); return; }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'Ensimmäinen lause. ' } }] }) + '\n\n');
    await new Promise(r => setTimeout(r, 30));
    if (input.messages[0].content === 'fail') { res.end(); return; }
    res.end('data: ' + JSON.stringify({ choices: [{ delta: { content: 'Toinen lause.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 8, cost: 0.001 } }) + '\n\ndata: [DONE]\n\n');
  } else if (req.url === '/audio/speech') {
    const input = JSON.parse(Buffer.concat(chunks).toString());
    lastSpeechModel = input.model; lastSpeechVoice = input.voice;
    if (input.voice === 'error') { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end('{"error":"bad voice"}'); return; }
    if (input.voice === 'refused-key') { res.writeHead(401, { 'Content-Type': 'application/json' }); res.end('{"error":{"message":"User not found."}}'); return; }
    // The reported case (2026-10-08): a model that does not make mp3 refuses every mp3 call.
    if (input.response_format === 'mp3') { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end('{"error":{"message":"Response format mp3 is not supported for this model.","code":400}}'); return; }
    if (input.voice === 'busy') { res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '7' }); res.end('{"error":{"message":"Too many requests."}}'); return; }
    if (input.voice === 'leaky') { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end('{"error":{"message":"Invalid key sk-or-v1-0123456789abcdef0123456789abcdef in this request."}}'); return; }
    if (input.voice === 'l16') { res.writeHead(200, { 'Content-Type': 'audio/L16; rate=16000; channels=1' }); res.end(Buffer.alloc(4800)); return; }
    res.writeHead(200, { 'Content-Type': 'audio/pcm' }); res.write(Buffer.alloc(2400));
    await new Promise(r => setTimeout(r, 20)); res.end(Buffer.alloc(2400));
  } else if (req.url === '/audio/transcriptions') {
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ text: 'Hei maailma', usage: { seconds: 1, cost: 0.002 } }));
  } else { res.writeHead(404); res.end(); }
});
await new Promise<void>(resolve => peer.listen(0, '127.0.0.1', resolve));
const peerPort = (peer.address() as { port: number }).port;
try {
  const alice = await owner('voicea'); const bob = await owner('voiceb'); const app = `${alice.name}/voice.html`;
  await test('Owner configures a local protocol peer', async () => {
    // A provider of the owner's own at the peer (PUT /v1/ai/providers/:id), first for every
    // capability. A test call would spend the peer's answers, so the owner's routing rule lets the
    // node pick it untested (onlyTested false).
    const result = await call('/v1/ai/providers/voice-peer', {
      title: 'Local protocol peer', type: 'openai-compatible', baseUrl: `http://127.0.0.1:${peerPort}`, auth: { type: 'none' },
      capabilities: {
        text: { enabled: true, model: 'reply', pool: true }, vision: { enabled: true, model: 'reply', pool: true },
        speech: { enabled: true }, transcription: { enabled: true, model: 'stt', pool: true },
      },
    }, alice.token, 'PUT');
    assert(result.status === 200, result.text);
    const routed = await call('/v1/ai/routing', {
      routing: { defaults: { text: ['voice-peer'], vision: ['voice-peer'], speech: ['voice-peer'], transcription: ['voice-peer'] }, rules: { onlyTested: false } },
    }, alice.token, 'PUT');
    assert(routed.status === 200, routed.text);
  });
  const request = { app_id: app, messages: [{ role: 'user', content: 'hello' }], model: 'reply', temperature: 0.2, max_tokens: 128 };
  const speech = { app_id: app, model: 'speech', input: 'Hei maailma', voice: 'test', response_format: 'pcm' };
  await test('JSON reply preserves completed text and usage', async () => {
    const result = await call('/v1/ai/stream?json=1', request, alice.token);
    assert(result.status === 200 && result.data.data.text === 'Ensimmäinen lause. Toinen lause.', result.text);
    assert(result.data.data.usage && result.data.data.cost_exact, result.text);
    const cut = await call('/v1/ai/stream?json=1', { ...request, messages: [{ role: 'user', content: 'fail' }] }, alice.token);
    assert(cut.status === 502 && !cut.data.ok, cut.text);
  });
  async function checkPrivateAudio(result: Record<string, any>, token: string) {
    assert(result.storage_key && result.visibility === 'private' && result.size_bytes === 4800 && !result.data, JSON.stringify(result));
    const own = await fetch(BASE + result.fetch_url, { headers: { Authorization: 'Bearer ' + token } });
    assert(own.status === 200 && (await own.arrayBuffer()).byteLength === 4800, 'Own audio must download');
    const foreign = await call(result.fetch_url, undefined, bob.token, 'GET'); assert(foreign.status === 404, foreign.text);
    const anonymous = await call(result.fetch_url, undefined, undefined, 'GET'); assert(anonymous.status === 401, anonymous.text);
    const removed = await call(result.fetch_url, undefined, token, 'DELETE'); assert(removed.status === 200, removed.text);
  }
  await test('JSON speech is a private downloadable and deletable artifact', async () => {
    const result = await call('/v1/ai/speak?json=1', speech, alice.token); assert(result.status === 200, result.text);
    // A4: the result says what the bytes are. A custom provider that does not say its PCM layout
    // answers null for it, never a guess.
    const audio = result.data.data.audio;
    assert(audio && audio.mime === 'audio/pcm' && audio.sample_rate === null && audio.channels === null && audio.sample_format === null, JSON.stringify(audio));
    assert(result.data.data.mime_type === 'audio/pcm' && result.data.data.key_source === 'own', result.text);
    await checkPrivateAudio(result.data.data, alice.token);
  });
  await test('A4: the provider\'s content type names the PCM layout, and the start, done and json=1 answers carry it', async () => {
    const result = await call('/v1/ai/speak', { ...speech, voice: 'l16' }, alice.token); assert(result.status === 200, result.text);
    const frames = result.text.trim().split('\n').map(line => JSON.parse(line));
    const expected = JSON.stringify({ mime: 'audio/l16', sample_rate: 16000, channels: 1, sample_format: 's16be' });
    assert(frames[0].type === 'start' && JSON.stringify(frames[0].audio) === expected, `start: ${JSON.stringify(frames[0])}`);
    assert(frames.at(-1).type === 'done' && JSON.stringify(frames.at(-1).audio) === expected, `done: ${JSON.stringify(frames.at(-1))}`);
    const stored = await call('/v1/ai/speak?json=1', { ...speech, voice: 'l16' }, alice.token); assert(stored.status === 200, stored.text);
    assert(JSON.stringify(stored.data.data.audio) === expected && stored.data.data.mime_type === 'audio/l16', stored.text);
    await call(stored.data.data.fetch_url, undefined, alice.token, 'DELETE');
  });
  await test('Agent REST and node MCP use the owner budget and caller storage namespace', async () => {
    const token = await agent(alice, ['ai:use', 'storage:read', 'storage:write']);
    const reply = await call('/v1/ai/stream?json=1', request, token); assert(reply.status === 200, reply.text);
    const audio = await call('/v1/ai/speak?json=1', speech, token); assert(audio.status === 200, audio.text);
    await checkPrivateAudio(audio.data.data, token);
    const invoke = await mcp(token);
    const spoken = await invoke('aimeat_voice_speak', speech);
    assert(spoken.result && !spoken.result.isError, JSON.stringify(spoken));
    await checkPrivateAudio(JSON.parse(spoken.result.content[0].text), token);
    const callsNow = async () => Number(((await call('/v1/ai/usage/history?days=1', undefined, alice.token, 'GET')).data?.data?.days ?? [])
      .reduce((n: number, d: any) => n + Number(d.total_calls ?? 0), 0));
    const callsBefore = await callsNow();
    const answered = await invoke('aimeat_voice_reply', request);
    assert(answered.result && !answered.result.isError && JSON.parse(answered.result.content[0].text).text.includes('Ensimmäinen'), JSON.stringify(answered));
    // Read-back (Rule 2b, 2026-12-14): the reply is on the owner's budget, so the owner's usage history counts it.
    const callsAfter = await callsNow();
    assert(callsAfter > callsBefore, `the owner's usage history did not count the MCP reply: ${callsBefore} -> ${callsAfter}`);
  });
  await test('Agent without ai:use is refused by REST and MCP before provider access', async () => {
    const token = await agent(alice, ['memory:read']); const before = providerCalls;
    for (const [path, body] of [['stream', request], ['speak', speech]] as const) {
      const result = await call('/v1/ai/' + path + '?json=1', body, token); assert(result.status === 403, result.text);
    }
    const invoke = await mcp(token);
    for (const [name, input] of [['aimeat_voice_reply', request], ['aimeat_voice_speak', speech]] as const) {
      const result = await invoke(name, input); assert(result.error || result.result?.isError, JSON.stringify(result));
    }
    assert(providerCalls === before, 'Unscoped agent called provider');
  });
  await test('Anonymous caller is refused before provider access', async () => {
    const before = providerCalls; const result = await call('/v1/ai/speak', speech); assert(result.status === 401, result.text); assert(providerCalls === before, 'provider called');
  });
  await test('Text streams as separate frames with final usage', async () => {
    const result = await call('/v1/ai/stream', request, alice.token); assert(result.status === 200, result.text);
    const frames = result.text.trim().split('\n').map(line => JSON.parse(line));
    assert(frames.filter(row => row.type === 'text').length === 2, result.text);
    assert(frames.at(-1).type === 'done' && frames.at(-1).cost_exact, result.text);
    // A12: key_source on the done frame, as the speech done frame has it; the start frame keeps
    // keySource for the clients that read it and carries key_source too.
    assert(frames.at(-1).key_source === 'own', `done key_source: ${JSON.stringify(frames.at(-1))}`);
    assert(frames[0].type === 'start' && frames[0].keySource === 'own' && frames[0].key_source === 'own', `start: ${JSON.stringify(frames[0])}`);
  });
  await test('PCM stream carries audio, terminal metadata and no provider key', async () => {
    const result = await call('/v1/ai/speak', speech, alice.token); assert(result.status === 200, result.text);
    const frames = result.text.trim().split('\n').map(line => JSON.parse(line));
    const bytes = frames.filter(row => row.type === 'audio').reduce((sum, row) => sum + Buffer.from(row.data, 'base64').length, 0);
    assert(bytes === 4800 && frames.at(-1).syntheticAudio, result.text); assert(!result.text.includes('apiKey'), 'key leaked');
    assert(!frames.at(-1).provenance || JSON.stringify(frames.at(-1).provenance).includes(createHash('sha256').update(Buffer.alloc(4800)).digest('hex')), 'Provenance must identify the generated audio, not the input text');
  });
  /** An owner whose only speech provider is the peer, with the given speech capability. */
  async function speechOwner(prefix: string, speech: Record<string, unknown>) {
    const who = await owner(prefix);
    const provider = await call('/v1/ai/providers/voice-peer', {
      title: 'Local protocol peer', type: 'openai-compatible', baseUrl: `http://127.0.0.1:${peerPort}`, auth: { type: 'none' },
      capabilities: { speech: { enabled: true, ...speech } },
    }, who.token, 'PUT');
    assert(provider.status === 200, provider.text);
    const routed = await call('/v1/ai/routing', { routing: { defaults: { speech: ['voice-peer'] }, rules: { onlyTested: false } } }, who.token, 'PUT');
    assert(routed.status === 200, routed.text);
    return who;
  }
  await test('The voice library\'s default speech body has no model and no voice, and the node speaks with the owner\'s speech defaults', async () => {
    // What voice/adapters.js speak() sends on the library's default configuration (unit:
    // voice-speak-body.test.ts): no model and no voice. The owner's provider names its speech model
    // and voice, so those are the defaults the node applies.
    const carol = await speechOwner('voicec', { model: 'speech-default', voice: 'owner-voice' });
    const body = { input: 'Hei maailma', app_id: `${carol.name}/voice.html`, response_format: 'pcm', speed: 1, instructions: '' };
    lastSpeechModel = undefined; lastSpeechVoice = undefined;
    const result = await call('/v1/ai/speak', body, carol.token); assert(result.status === 200, result.text);
    const frames = result.text.trim().split('\n').map(line => JSON.parse(line));
    assert(frames.at(-1).type === 'done' && frames.some(row => row.type === 'audio'), result.text);
    assert(lastSpeechModel === 'speech-default', `the provider was asked for ${String(lastSpeechModel)}, not the owner's speech default`);
    assert(lastSpeechVoice === 'owner-voice', `the provider was asked for voice ${String(lastSpeechVoice)}, not the owner's speech voice`);
  });
  await test('The voice library\'s default speech body with no voice on the provider or the node is 400 NO_TTS_VOICE before any provider call', async () => {
    // The E2E node runs without AIMEAT_TTS_VOICE_DEFAULT, and this owner's provider names no voice.
    const dave = await speechOwner('voiced', { model: 'speech-default' });
    const before = providerCalls;
    const body = { input: 'Hei maailma', app_id: `${dave.name}/voice.html`, response_format: 'pcm', speed: 1, instructions: '' };
    const result = await call('/v1/ai/speak', body, dave.token);
    assert(result.status === 400 && result.data?.error?.code === 'NO_TTS_VOICE', result.text);
    assert(providerCalls === before, 'the provider was called without a voice');
  });
  await test('Provider failures and incomplete streams never become successful turns', async () => {
    // A1/A2: a provider's 400 repeats on every retry, so it is 422 PROVIDER_REJECTED with the
    // provider's own reason, not 502 "try again shortly" (it was 502 until 2026-10-08).
    const bad = await call('/v1/ai/speak', { ...speech, voice: 'error' }, alice.token);
    assert(bad.status === 422 && bad.data.error.code === 'PROVIDER_REJECTED', bad.text);
    assert(bad.data.error.details?.provider_status === 400 && bad.data.error.details?.provider_message === 'bad voice', bad.text);
    // A provider's key refusal is 424 INVALID_API_KEY on every AI route, this one too: a 401 says the
    // caller's own credential failed, and the SDK's voice adapter refreshes the session on one (Jouni, 2026-10-07).
    const refused = await call('/v1/ai/speak', { ...speech, voice: 'refused-key' }, alice.token);
    assert(refused.status === 424 && refused.text.includes('INVALID_API_KEY'), refused.text);
    const cut = await call('/v1/ai/stream', { ...request, messages: [{ role: 'user', content: 'fail' }] }, alice.token);
    assert(cut.text.includes('"type":"error"') && !cut.text.includes('"type":"done"'), cut.text);
    assert(cut.text.includes('"code":"PROVIDER_ERROR"'), `a stream the provider broke off is the provider's failure: ${cut.text}`);
  });
  await test('A1: the reported case, mp3 the model does not make, is 422 PROVIDER_REJECTED with the reason and a pcm hint, on REST and MCP', async () => {
    const before = providerCalls;
    for (const path of ['/v1/ai/speak', '/v1/ai/speak?json=1']) {
      const r = await call(path, { ...speech, response_format: 'mp3' }, alice.token);
      assert(r.status === 422 && r.data.error.code === 'PROVIDER_REJECTED', `${path}: ${r.text}`);
      assert(/mp3 is not supported/.test(r.data.error.details?.provider_message ?? '') && /pcm/.test(r.data.error.details?.hint ?? ''), `${path}: ${r.text}`);
      assert(/pcm/.test(r.data.error.message) && !/try again shortly/i.test(r.text), `${path}: ${r.text}`);
    }
    assert(providerCalls - before === 2, `one provider call each, no retry: ${providerCalls - before}`);
    const token = await agent(alice, ['ai:use', 'storage:read', 'storage:write']);
    const spoken = await (await mcp(token))('aimeat_voice_speak', { ...speech, response_format: 'mp3' });
    const text = spoken.result?.content?.[0]?.text ?? '';
    assert(spoken.result?.isError && text.startsWith('PROVIDER_REJECTED:') && /pcm/.test(text), JSON.stringify(spoken));
  });
  await test('A3: a provider rate limit is 429 RATE_LIMITED with the provider\'s Retry-After', async () => {
    const response = await fetch(BASE + '/v1/ai/speak', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${alice.token}` }, body: JSON.stringify({ ...speech, voice: 'busy' }) });
    const body = await response.json() as any;
    assert(response.status === 429 && body.error.code === 'RATE_LIMITED', JSON.stringify(body));
    assert(response.headers.get('retry-after') === '7' && body.error.details?.retry_after_sec === 7, `Retry-After ${response.headers.get('retry-after')}: ${JSON.stringify(body.error)}`);
  });
  await test('A2: a key-shaped string in the provider\'s reason is redacted before it reaches the caller', async () => {
    const r = await call('/v1/ai/speak', { ...speech, voice: 'leaky' }, alice.token);
    assert(r.status === 422 && !r.text.includes('0123456789abcdef0123456789abcdef') && r.data.error.details?.provider_message?.includes('[redacted]'), r.text);
  });
  await test('A1: a moderation 403 is 422 CONTENT_REFUSED and a 404 is 422 PROVIDER_REJECTED on the reply', async () => {
    const moderated = await call('/v1/ai/stream?json=1', { ...request, messages: [{ role: 'user', content: 'moderate' }] }, alice.token);
    assert(moderated.status === 422 && moderated.data.error.code === 'CONTENT_REFUSED', moderated.text);
    const permanent = await call('/v1/ai/stream', { ...request, messages: [{ role: 'user', content: 'permanent' }] }, alice.token);
    assert(permanent.status === 422 && permanent.data.error.code === 'PROVIDER_REJECTED' && permanent.data.error.details?.provider_status === 404, permanent.text);
  });
  await test('Unknown parameters are refused', async () => {
    const result = await call('/v1/ai/speak', { ...speech, baseUrl: 'https://attacker.invalid' }, alice.token); assert(result.status === 400, result.text);
  });
  await test('A different owner cannot spend Alice\'s key or read her usage', async () => {
    const before = providerCalls; const result = await call('/v1/ai/stream', request, bob.token);
    assert(result.status === 400 && result.data?.error?.code === 'NO_API_KEY', result.text); assert(providerCalls === before, 'cross-owner provider call');
    const usage = await call('/v1/ai/usage', undefined, bob.token, 'GET'); assert(!usage.text.includes(app), 'Alice usage leaked');
  });
  let appToken = '';
  async function grant(scope: string) {
    const verifier = randomBytes(32).toString('base64url'); const redirect = 'http://localhost:9911/callback';
    const query = new URLSearchParams({ app, response_type: 'code', scope, redirect_uri: redirect,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
    const auth = await fetch(BASE + '/v1/app-grants/authorize?' + query, { redirect: 'manual' });
    const match = /req=([^&]+)/.exec(auth.headers.get('location') || ''); assert(match !== null, 'missing consent redirect');
    const consent = await call('/v1/app-grants/authorize-consent', { request_id: decodeURIComponent(match[1]) }, alice.token);
    assert(consent.status === 200, consent.text);
    const code = new URL(consent.data.data.redirect_url).searchParams.get('code');
    const token = await call('/v1/app-grants/token', { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirect });
    assert(token.status === 200, token.text); return token.data.data.access_token;
  }
  await test('App without ai:use receives 403', async () => {
    const html = '<!doctype html><title>Voice test</title>';
    const saved = await call('/v1/apps', { filename: 'voice.html', description: 'Local voice pipeline integration test.', content: Buffer.from(html).toString('base64'), visibility: 'public' }, alice.token);
    assert([200, 201].includes(saved.status), saved.text);
    const token = await grant('memory:read'); const result = await call('/v1/ai/speak', speech, token); assert(result.status === 403, result.text);
  });
  await test('App with ai:use cannot spoof another app attribution', async () => {
    appToken = await grant('ai:use'); const before = providerCalls;
    for (const path of ['/v1/ai/speak', '/v1/ai/stream', '/v1/ai/transcribe']) {
      const body = path.endsWith('speak') ? speech : path.endsWith('stream') ? request : { audio_base64: 'AA==', model: 'stt' };
      const result = await call(path, { ...body, app_id: 'other/app' }, appToken); assert(result.status === 403, result.text);
    }
    assert(providerCalls === before, 'spoofed app called provider');
  });
  await test('An app session names itself by its bare file name; another app\'s name is refused', async () => {
    const bodyOf = (path: string) => path.includes('/speak') ? speech : path.includes('/stream') ? request : { audio_base64: 'AA==', model: 'stt' };
    for (const path of ['/v1/ai/speak', '/v1/ai/stream?json=1', '/v1/ai/transcribe']) {
      for (const own of ['voice.html', 'voice']) {
        const result = await call(path, { ...bodyOf(path), app_id: own }, appToken);
        assert(result.status === 200, `${path} app_id=${own}: ${result.status} ${result.text}`);
      }
      const before = providerCalls;
      for (const foreign of ['other.html', `${bob.name}/voice.html`]) {
        const result = await call(path, { ...bodyOf(path), app_id: foreign }, appToken);
        assert(result.status === 403 && result.data?.error?.code === 'APP_ID_MISMATCH', `${path} app_id=${foreign}: ${result.status} ${result.text}`);
      }
      assert(providerCalls === before, 'another app\'s name reached the provider');
    }
  });
  await test('Parallel STT, text and speech all remain in the shared usage counter', async () => {
    const before = await call('/v1/ai/usage', undefined, alice.token, 'GET');
    const results = await Promise.all([
      call('/v1/ai/stream', request, appToken), call('/v1/ai/speak', speech, appToken),
      call('/v1/ai/transcribe', { app_id: app, audio_base64: 'AA==', model: 'stt', temperature: 0 }, appToken),
    ]);
    for (const result of results) assert(result.status === 200, result.text);
    const after = await call('/v1/ai/usage', undefined, alice.token, 'GET');
    const prior = before.data.data.usage ?? before.data.data; const next = after.data.data.usage ?? after.data.data;
    assert(next.total_calls - prior.total_calls === 3, JSON.stringify({ prior, next }));
  });
  await test('The owner\'s per-app cap and allowlist apply to the app the grant names, whatever app_id says (secaudit2026oct22)', async () => {
    const set = (body: Record<string, unknown>) => call('/v1/ai/settings', body, alice.token);
    // The suite has used most of the account's AI call starts for this minute; one wait is enough.
    const complete = async (body: Record<string, unknown>) => {
      const first = await call('/v1/ai/complete', body, appToken);
      if (first.status !== 429) return first;
      await new Promise(r => setTimeout(r, ((first.data?.error?.details?.retry_after_sec as number | undefined) ?? 60) * 1000 + 500));
      return call('/v1/ai/complete', body, appToken);
    };
    const capped = await set({ app_quotas: { voice: { daily_usd: 0 } } });
    assert(capped.status === 200, capped.text);
    const before = providerCalls;
    try {
      for (const named of ['someother', undefined]) {
        const r = await complete({ prompt: 'hello', model: 'reply', ...(named ? { app_id: named } : {}) });
        assert(r.status === 402 && r.data?.error?.code === 'APP_QUOTA_EXHAUSTED', `app_id=${named ?? '(none)'} passed the signed app's cap: ${r.status} ${r.text}`);
      }
      const listed = await set({ app_quotas: {}, app_allowlist: ['someother'] });
      assert(listed.status === 200, listed.text);
      const r = await complete({ prompt: 'hello', model: 'reply', app_id: 'someother' });
      assert(r.status === 403 && r.data?.error?.code === 'APP_NOT_ALLOWED', `another app's name passed the allowlist: ${r.status} ${r.text}`);
      assert(providerCalls === before, 'a refused call reached the provider');
      // The designed use: the owner allows the app by its own name, and it calls with that name.
      const allowed = await set({ app_allowlist: ['voice'] });
      assert(allowed.status === 200, allowed.text);
      const own = await complete({ prompt: 'hello', model: 'reply', app_id: 'voice' });
      assert(own.status === 200 && own.data?.data?.content === 'Koko vastaus.' && providerCalls > before, `the app's own call was refused: ${own.status} ${own.text}`);
    } finally {
      await set({ app_quotas: {}, app_allowlist: null });
    }
  });
} finally { peer.closeAllConnections(); await new Promise<void>(resolve => peer.close(() => resolve())); }
console.log(`\n${passed} passed, ${failed} failed`); process.exitCode = failed ? 1 : 0;
