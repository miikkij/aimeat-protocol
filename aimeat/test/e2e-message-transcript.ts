/**
 * @file e2e-message-transcript.ts
 * @description E2E for voice-message transcripts: a sender-supplied transcript survives the send and
 *   reaches the recipient, the server refuses to let a client mislabel who produced it, and the
 *   per-message transcribe route only ever touches the CALLER's own mailbox copy.
 *
 *   The provenance test is the important one. `by: sender` and `by: recipient` are different claims —
 *   one arrived with the message, the other was produced by the reader and cost them money — so a
 *   client must not be able to choose which one a transcript carries.
 *
 *   WHAT THIS DOES NOT COVER: a successful transcription (CI has no provider key). Verified by hand.
 * @version-history
 *   v1.2.0 — 2026-12-22 — Phase 2b: a received clip that is not copied here is not transcribed, and the
 *     recipient's agent is refused (security review portion 32, F-8ba736d6ee).
 *   v1.1.1 — 2026-11-15 — Audit M162: the force=true refusal is exactly 400 NO_STT_MODEL or
 *     NO_API_KEY, and the sender's AI usage for the day is read back unchanged around it.
 *   v1.1.0 — 2026-08-16 — August 2026 test-quality audit (e2e-message-transcript:145): the one test
 *     for the mailbox-scoped lookup accepted "404 or 200", which is the exact range an UNSCOPED
 *     lookup produces. Mailbox copies are per-owner and share the message id, so the recipient
 *     legitimately gets a 200 on their own copy — the principal that makes the gate visible is a
 *     THIRD owner, party to nothing. They are refused 404 on the plain and the force:true paths, the
 *     sender's copy is read back unchanged, and the recipient reaching their own copy is the
 *     positive control. Measured with the owner key removed from the sqlite lookup: the stranger
 *     reads the sender's transcript. (The route-level mutation the audit named is not expressible:
 *     dropping the argument makes every lookup fail, not just the scoped one.)
 *   v1.0.0 — 2026-08-01 — Initial version.
 */

// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/e2e-message-transcript.ts

import { registerOwner } from './helpers/owner-login.js';
import { makeAgent } from './helpers/mcp-session.js';

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; console.log(`  ✅ ${name}`); }
  catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}

async function json(path: string, opts: RequestInit = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...opts.headers },
  });
  const ct = res.headers.get('content-type') ?? '';
  const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
  return { status: res.status, body };
}

async function makeOwner(prefix: string) {
  const name = `${prefix}${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const owner = await registerOwner(BASE, name);
  return { name, ghii: `${name}@${NODE_ID}`, token: owner.token };
}

console.log('\n=== Voice-message Transcript E2E Tests ===\n');

console.log('Setup — two owners');
const sender = await makeOwner('vmsend');
const recipient = await makeOwner('vmrecv');
console.log(`  (sender=${sender.name}, recipient=${recipient.name})`);

const VOICE_KEY = 'dm-out/voice-e2e.webm';
await test('Sender stores a voice clip', async () => {
  const { status, body } = await json('/v1/storage', {
    method: 'POST',
    headers: { Authorization: `Bearer ${sender.token}` },
    body: JSON.stringify({
      key: VOICE_KEY, mime_type: 'audio/webm', visibility: 'private',
      data: Buffer.from('voice-bytes').toString('base64'),
    }),
  });
  assert(status === 200 || status === 201, `store: ${status} ${JSON.stringify(body)}`);
});

let messageId = '';

console.log('\nPhase 1 — A transcript travels with the message');

await test('Send a voice message carrying a sender transcript', async () => {
  const { status, body } = await json('/v1/messages', {
    method: 'POST',
    headers: { Authorization: `Bearer ${sender.token}` },
    body: JSON.stringify({
      to: recipient.ghii,
      body: '',
      attachments: [{
        storage_key: VOICE_KEY, mime: 'audio/webm', size: 11, kind: 'audio',
        name: 'voice.webm', id: 'at0',
        duration_seconds: 4.2,
        // A client claiming the transcript is the RECIPIENT's. The server must not believe it.
        transcript: { text: 'Moi, soitellaan huomenna.', by: 'recipient', model: 'openai/whisper-large-v3', lang: 'fi' },
      }],
    }),
  });
  assert(status === 200 || status === 201, `send: ${status} ${JSON.stringify(body)}`);
  messageId = body.data?.message?.id || body.data?.id;
  assert(!!messageId, `no message id in ${JSON.stringify(body.data)}`);
});

await test('Sender copy keeps the transcript, the duration, and by=sender (client claim overridden)', async () => {
  const { body } = await json('/v1/messages/inbox', { headers: { Authorization: `Bearer ${sender.token}` } });
  // The sender's own outbound copy is easiest to read back through the conversation listing.
  const convs = await json('/v1/messages/conversations', { headers: { Authorization: `Bearer ${sender.token}` } });
  const conv = (convs.body.data?.conversations || [])[0];
  assert(!!conv, `no conversation for sender: ${JSON.stringify(convs.body.data)}`);
  const thread = await json(`/v1/messages/conversations/${conv.conversationId}`, {
    headers: { Authorization: `Bearer ${sender.token}` },
  });
  const msg = (thread.body.data?.messages || []).find((m: any) => m.id === messageId);
  assert(!!msg, `message not in thread: ${JSON.stringify(thread.body.data)}`);
  const att = (msg.attachments || [])[0];
  assert(!!att, 'attachment present');
  assert(att.transcript?.text === 'Moi, soitellaan huomenna.', `text: ${att.transcript?.text}`);
  assert(att.transcript?.by === 'sender',
    `by must be forced to 'sender' regardless of the client claim, got ${att.transcript?.by}`);
  assert(Number(att.durationSeconds) === 4.2, `durationSeconds: ${att.durationSeconds}`);
  assert(body.ok !== false, 'inbox readable');
});

console.log('\nPhase 2 — The transcribe route stays inside the caller\'s mailbox');

// The gate is `storage.getDirectMessage(id, ghii)` — owner-keyed. Mailbox copies are PER OWNER and
// share the message id, so the recipient legitimately finds their own copy: the test that used to
// stand here accepted `404 || 200` and could not tell that apart from an unscoped lookup handing the
// recipient the SENDER's copy. The principal that makes the gate visible is a third owner who is
// party to nothing, and the property that matters for the parties is that a write stays on the
// caller's own copy.
const stranger = await makeOwner('vmstranger');

await test('A THIRD owner transcribing this message id → 404', async () => {
  const { status, body } = await json(`/v1/messages/${messageId}/attachments/at0/transcribe`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${stranger.token}` },
    body: JSON.stringify({}),
  });
  assert(status === 404, `expected 404, got ${status}: ${JSON.stringify(body).slice(0, 200)}`);
});

await test('…and a third owner cannot force one either, nor touch the sender\'s copy', async () => {
  const { status } = await json(`/v1/messages/${messageId}/attachments/at0/transcribe`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${stranger.token}` },
    body: JSON.stringify({ force: true }),
  });
  assert(status === 404, `expected 404 on the force path, got ${status}`);

  // The sender's copy is untouched: same text, still by 'sender'.
  const convs = await json('/v1/messages/conversations', { headers: { Authorization: `Bearer ${sender.token}` } });
  // The sender is the first owner on a cleared database, so it is the operator and every new
  // registration puts a welcome thread at the top of its list. Pick the conversation by PEER.
  const conv = (convs.body.data?.conversations || []).find((c: any) => c.peerGhii === recipient.ghii);
  assert(!!conv, `no conversation with the recipient: ${JSON.stringify(convs.body.data)}`);
  const thread = await json(`/v1/messages/conversations/${conv.conversationId}`, {
    headers: { Authorization: `Bearer ${sender.token}` },
  });
  const msg = (thread.body.data?.messages || []).find((m: any) => m.id === messageId);
  const att = (msg?.attachments || [])[0];
  assert(att?.transcript?.text === 'Moi, soitellaan huomenna.', `sender transcript changed: ${JSON.stringify(att?.transcript)}`);
  assert(att?.transcript?.by === 'sender', `sender transcript by changed: ${att?.transcript?.by}`);
});

await test('The RECIPIENT reaches their OWN copy → 200 (so the 404 above is ownership, not absence)', async () => {
  const { status, body } = await json(`/v1/messages/${messageId}/attachments/at0/transcribe`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${recipient.token}` },
    body: JSON.stringify({}),
  });
  assert(status === 200, `the recipient's own copy must be reachable, got ${status}: ${JSON.stringify(body).slice(0, 200)}`);
  assert(body.data?.transcript?.text === 'Moi, soitellaan huomenna.', `the travelled transcript: ${JSON.stringify(body.data?.transcript)}`);
});

await test('Unknown attachment id → 404', async () => {
  const { status, body } = await json(`/v1/messages/${messageId}/attachments/nope/transcribe`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${sender.token}` },
    body: JSON.stringify({}),
  });
  assert(status === 404, `expected 404, got ${status}: ${JSON.stringify(body)}`);
});

await test('An existing transcript is REUSED, not re-charged', async () => {
  const { status, body } = await json(`/v1/messages/${messageId}/attachments/at0/transcribe`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${sender.token}` },
    body: JSON.stringify({}),
  });
  assert(status === 200, `expected 200, got ${status}: ${JSON.stringify(body)}`);
  assert(body.data?.reused === true, `expected reused=true, got ${JSON.stringify(body.data)}`);
  assert(body.data?.transcript?.text === 'Moi, soitellaan huomenna.', 'transcript returned unchanged');
});

await test('force=true on a node with no model/key refuses BEFORE spending', async () => {
  const usage = async () => {
    const u = await json('/v1/ai/usage', { headers: { Authorization: `Bearer ${sender.token}` } });
    assert(u.status === 200, `ai usage read ${u.status}: ${JSON.stringify(u.body)}`);
    return { calls: u.body.data.total_calls, spent: u.body.data.spent_today_usd };
  };
  const before = await usage();
  const { status, body } = await json(`/v1/messages/${messageId}/attachments/at0/transcribe`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${sender.token}` },
    body: JSON.stringify({ force: true }),
  });
  // A refusal by name before any provider is called: a 402 or a 502 means the call got past the gate.
  assert(status === 400 && ['NO_STT_MODEL', 'NO_API_KEY'].includes(body.error?.code),
    `expected 400 NO_STT_MODEL or NO_API_KEY, got ${status}: ${JSON.stringify(body)}`);
  const after = await usage();
  assert(after.calls === before.calls && after.spent === before.spent,
    `the refused transcription was metered: ${JSON.stringify(before)} → ${JSON.stringify(after)}`);
});

console.log('\nPhase 2b — A received clip is read only from the copy made here (security review portion 32, F-8ba736d6ee)');

// The third owner is a stranger to the recipient (the first account is the node's operator, whom every
// account accepts), so their message waits as a request and its file is held.
const HELD_KEY = 'dm-out/held-e2e.webm';
let heldId = '';
let heldThread = '';
const forceAsRecipient = () => json(`/v1/messages/${heldId}/attachments/at0/transcribe`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${recipient.token}` },
  body: JSON.stringify({ force: true }),
});

await test('A received clip not copied here yet is not transcribed → 409 ATTACHMENT_NOT_READY, whatever the recipient keeps under the same key', async () => {
  for (const who of [stranger, recipient]) {
    const own = await json('/v1/storage', {
      method: 'POST',
      headers: { Authorization: `Bearer ${who.token}` },
      body: JSON.stringify({ key: HELD_KEY, mime_type: 'audio/webm', visibility: 'private', data: Buffer.from(`clip of ${who.name}`).toString('base64') }),
    });
    assert(own.status === 201, `store: ${own.status} ${JSON.stringify(own.body)}`);
  }
  const sent = await json('/v1/messages', {
    method: 'POST',
    headers: { Authorization: `Bearer ${stranger.token}` },
    body: JSON.stringify({ to: recipient.ghii, body: '', attachments: [{ storage_key: HELD_KEY, mime: 'audio/webm', size: 11, kind: 'audio', name: 'voice.webm', id: 'at0' }] }),
  });
  assert(sent.status === 201 && sent.body.data.awaiting_approval === true, `send: ${sent.status} ${JSON.stringify(sent.body)}`);
  heldId = sent.body.data.message.id;
  heldThread = sent.body.data.message.conversationId;
  const { status, body } = await forceAsRecipient();
  assert(status === 409 && body.error?.code === 'ATTACHMENT_NOT_READY', `expected 409 ATTACHMENT_NOT_READY, got ${status}: ${JSON.stringify(body)}`);
  const thread = await json(`/v1/messages/conversations/${heldThread}`, { headers: { Authorization: `Bearer ${recipient.token}` } });
  const att = thread.body.data?.messages?.find((m: any) => m.id === heldId)?.attachments?.[0];
  assert(att?.mode === 'reference' && !att.transcript, `the recipient's copy: ${JSON.stringify(att)}`);
});

await test('The recipient\'s own agent may not spend their transcription budget → 403, and nothing is written', async () => {
  const agent = await makeAgent(BASE, recipient, ['messages:read', 'messages:send']);
  const refused = await json(`/v1/messages/${heldId}/attachments/at0/transcribe`, {
    method: 'POST', headers: { Authorization: `Bearer ${agent.token}` }, body: JSON.stringify({ force: true }),
  });
  assert(refused.status === 403 && refused.body.error?.code === 'ACCESS_DENIED', `agent ${refused.status}: ${JSON.stringify(refused.body)}`);
  const thread = await json(`/v1/messages/conversations/${heldThread}`, { headers: { Authorization: `Bearer ${recipient.token}` } });
  const att = thread.body.data?.messages?.find((m: any) => m.id === heldId)?.attachments?.[0];
  assert(att && !att.transcript, `after the refusal: ${JSON.stringify(att)}`);
});

await test('After the recipient accepts, the copy made here goes to transcription (refused only for the missing model)', async () => {
  const acc = await json(`/v1/messages/requests/${encodeURIComponent(stranger.ghii)}/accept`, { method: 'POST', headers: { Authorization: `Bearer ${recipient.token}` } });
  assert(acc.status === 200, `accept ${acc.status}: ${JSON.stringify(acc.body)}`);
  const { status, body } = await forceAsRecipient();
  assert(status === 400 && ['NO_STT_MODEL', 'NO_API_KEY'].includes(body.error?.code),
    `expected 400 NO_STT_MODEL or NO_API_KEY, got ${status}: ${JSON.stringify(body)}`);
  const thread = await json(`/v1/messages/conversations/${heldThread}`, { headers: { Authorization: `Bearer ${recipient.token}` } });
  const att = thread.body.data?.messages?.find((m: any) => m.id === heldId)?.attachments?.[0];
  assert(att?.mode === 'duplicate' && !att.transcript, `the recipient's copy: ${JSON.stringify(att)}`);
});

console.log('\nPhase 3 — Non-audio attachments');

await test('A non-audio attachment cannot be transcribed → 400 NOT_AUDIO', async () => {
  const imgKey = 'dm-out/pic-e2e.png';
  await json('/v1/storage', {
    method: 'POST',
    headers: { Authorization: `Bearer ${sender.token}` },
    body: JSON.stringify({
      key: imgKey, mime_type: 'image/png', visibility: 'private',
      data: Buffer.from('png-bytes').toString('base64'),
    }),
  });
  const sent = await json('/v1/messages', {
    method: 'POST',
    headers: { Authorization: `Bearer ${sender.token}` },
    body: JSON.stringify({
      to: recipient.ghii, body: 'picture',
      attachments: [{ storage_key: imgKey, mime: 'image/png', size: 9, kind: 'image', id: 'at0' }],
    }),
  });
  const id = sent.body.data?.message?.id || sent.body.data?.id;
  assert(!!id, `no message id: ${JSON.stringify(sent.body)}`);
  const { status, body } = await json(`/v1/messages/${id}/attachments/at0/transcribe`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${sender.token}` },
    body: JSON.stringify({}),
  });
  assert(status === 400, `expected 400, got ${status}: ${JSON.stringify(body)}`);
  assert(body.error?.code === 'NOT_AUDIO', `code: ${body.error?.code}`);
});

console.log('\nCleanup');

for (const owner of [sender, recipient]) {
  await test(`Cascade delete ${owner.name}`, async () => {
    const { status } = await json(`/v1/owners/${owner.name}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${owner.token}` },
    });
    assert(status === 200 || status === 204, `status ${status}`);
  });
}

console.log(`\n${'─'.repeat(40)}`);
console.log(`Voice-message Transcript E2E: ${passed} passed, ${failed} failed out of ${passed + failed}`);
console.log('NOTE: a SUCCESSFUL transcription is not covered — CI has no provider key. Verify by hand.');
if (failed > 0) process.exit(1);
