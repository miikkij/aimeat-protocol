/**
 * @file scripts/lib/fake-mail-server.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The server behind the sandbox's `fake-mail` provider: an OAuth round that approves
 *   itself, and a Gmail-shaped read API over the sample mailbox in fake-mailbox.ts. The sandbox
 *   starts it on its own port (the node's plus 100) and points AIMEAT_CONNECT_FAKE_BASE_URL at it.
 *
 *   It answers what the node's Gmail resources ask for and nothing else: messages (maxResults,
 *   pageToken, and `after:YYYY/MM/DD` in q), one message (format=full), one attachment, the profile,
 *   and /me for the identity lookup. Every read wants a bearer token this server issued.
 *
 *   It also stands in for the two models a refinery batch calls, so the sandbox runs a whole batch
 *   with no paid key: `/v1/systemone` answers a decision in TypeSafe's shape with the sample's known
 *   class, and `/ai/v1/chat/completions` answers an extraction with the sample's known fields.
 * @structure startFakeMailServer(port) · decideAnswer · chatAnswer · the CLI entry (`tsx scripts/lib/fake-mail-server.ts <port>`)
 * @usage node --import tsx scripts/lib/fake-mail-server.ts 40703
 * @version-history
 *   v1.10.0 — 2026-12-26 — A scheduled job that reads a list of the node (late invoices, what waits in the
 *     teams) is answered from the list's rows (fake-node-list-answers.ts).
 *   v1.9.0 — 2026-12-09 — A prompt that carries STUDIO_MARK (the game-pipeline sandbox demo) is answered
 *     with its own last line and a charge of STUDIO_CALL_USD, so a workflow's spending limit can be
 *     reached and each round of a loop produces something new.
 *   v1.8.0 — 2026-12-05 — The completion stand-in answers the visibility answer test's services and
 *     its comparison first (fake-answer-services.ts), so a run of the test works with no paid key.
 *   v1.8.0 — 2026-12-05 — Stand-ins for the two company registers at /registers/ytj and
 *     /registers/vies, and the completion stand-in reads the sample trade register extract
 *     (fake-company-registers.ts), so a company check and a signatory proposal run with no outside call.
 *   v1.8.0 — 2026-12-05 — The calendar stand-in (scripts/lib/fake-calendar.ts) answers under
 *     /standin/google and /standin/microsoft: the four calendar providers' authorization round, their
 *     read and write calls, and a page that shows each calendar.
 *   v1.7.0 — 2026-10-29 — The completion stand-in has OpenRouter's key limit: GET /ai/v1/key answers
 *     it, POST /sandbox/ai-key sets it, and a spent limit answers 403 "Key limit exceeded" to every
 *     model but the free router, so a spent AI allowance can be seen in the sandbox.
 *   v1.6.0 — 2026-10-20 — The decision and completion stand-ins also answer the content class
 *     pipeline's prompts (fake-content-model.ts), so its model stages run with no paid key.
 *   v1.5.0 — 2026-10-13 — A transcription stand-in at /ai/v1/audio/transcriptions: every recording
 *     is answered with one short meeting note, so a recorder's path to text runs with no paid key
 *     (asked for by the notes app of the October agents plan, brief 10).
 *   v1.4.0 — 2026-10-12 — The agent-draft stand-in answers with the kind "records" when the prompt
 *     describes it and the sentence says something arrives in a workspace the prompt lists.
 *   v1.3.0 — 2026-10-12 — The agent-draft stand-in names a workspace or an app tool the prompt
 *     lists when the sentence says its name, so the rows for apps and workspaces show in the sandbox.
 *   v1.2.0 — 2026-10-10 — The completion stand-in also answers the home's agent-draft prompt, so
 *     "say one sentence, see the agent" runs in the sandbox with no paid key.
 *   v1.1.0 — 2026-09-29 — The decision and completion stand-ins, recording what each received; a
 *     token from before a restart still reads; port 0 binds any free port and the answer names it
 *     (test/e2e-refinery.ts runs it in process).
 *   v1.0.0 — 2026-09-29 — Initial (wish sandboxiin-testipostilaatikko).
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { buildMailbox, MAILBOX_ADDRESS, SAMPLE_MESSAGES, type SampleMessage } from './fake-mailbox.js';
import { contentDecideAnswer, contentChatAnswer } from './fake-content-model.js';
import { answerServiceAnswer } from './fake-answer-services.js';
import { nodeListAnswer } from './fake-node-list-answers.js';
import { registerStandIn, extractChatAnswer } from './fake-company-registers.js';
import { createCalendarStandIn, type CalendarStandIn } from './fake-calendar.js';

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function readRaw(req: IncomingMessage): Promise<string> {
  return new Promise((resolveBody) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => resolveBody(raw));
  });
}

/** The request's body as bytes, for a multipart upload the stand-in only measures. */
function readRawBytes(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolveBody) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => { chunks.push(c); });
    req.on('end', () => resolveBody(Buffer.concat(chunks)));
  });
}

/** What the transcription stand-in answers for every recording: a short meeting note with a decision, an owner and a day. */
export const SANDBOX_TRANSCRIPT = 'Palaveri maanantaina. Päätettiin, että uusi hinnasto otetaan käyttöön marraskuun alusta. Liisa lähettää hinnaston asiakkaille perjantaihin mennessä. Matti selvittää, paljonko painatus maksaa.';

async function readBody(req: IncomingMessage): Promise<URLSearchParams> {
  return new URLSearchParams(await readRaw(req));
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  try { return JSON.parse(await readRaw(req) || '{}') as Record<string, unknown>; } catch { return {}; }
}

/** The sample a decision request is about: the sender's domain first, then the subject. */
function sampleOfState(state: Record<string, unknown>): SampleMessage | undefined {
  const domain = String(state.from_domain ?? '').toLowerCase();
  const subject = String(state.subject ?? '');
  return SAMPLE_MESSAGES.find((s) => domain && s.from.toLowerCase().includes('@' + domain + '>'))
    ?? SAMPLE_MESSAGES.find((s) => subject && s.subject === subject);
}

/** The sample an extraction prompt is about, by its `Subject:` line. */
function sampleOfPrompt(prompt: string): SampleMessage | undefined {
  return SAMPLE_MESSAGES.find((s) => prompt.includes(`Subject: ${s.subject}\n`));
}

/**
 * The decision model's stand-in (TypeSafe's SystemOne shape): a choice question is answered with the
 * sample's known class at its known certainty, so a batch lands every message in the queue a person
 * would put it in. Any other question type gets a middling answer.
 */
function decideAnswer(body: Record<string, unknown>): Record<string, unknown> {
  const state = (body.state && typeof body.state === 'object' ? body.state : {}) as Record<string, unknown>;
  const sample = sampleOfState(state);
  const answers: Record<string, unknown> = {};
  for (const [id, q] of Object.entries((body.questions ?? {}) as Record<string, { type?: string; criteria?: unknown }>)) {
    if (q.type === 'choice' && q.criteria && typeof q.criteria === 'object') {
      const opts = Object.keys(q.criteria);
      const pick = sample && opts.includes(sample.expect) ? sample.expect : (opts.includes('NONE') ? 'NONE' : opts[0]);
      const sure = sample?.sure ?? 0.93;
      const rest = (1 - sure) / Math.max(1, opts.length - 1);
      answers[id] = { type: 'choice', choice: pick, confidence: sure, probabilities: Object.fromEntries(opts.map((o) => [o, o === pick ? sure : rest])) };
    } else if (q.type === 'noul') {
      answers[id] = { type: 'noul', noul: 0.5 };
    } else {
      const levels = Array.isArray(q.criteria) ? q.criteria : [];
      answers[id] = { type: 'score', score: 0, confidence: 0.5, legend: Object.fromEntries(levels.map((l, i) => [String(i), l])) };
    }
  }
  return { model: body.model ?? 'sandbox-decide', answers, usage: { input_tokens: 600, output_tokens: 20 } };
}

/** The text of a chat request's messages, whether each content is a string or a list of parts. */
function promptText(body: Record<string, unknown>): string {
  const msgs = Array.isArray(body.messages) ? body.messages as Array<{ content?: unknown }> : [];
  return msgs.map((m) => (typeof m.content === 'string' ? m.content
    : Array.isArray(m.content) ? (m.content as Array<{ text?: string }>).map((p) => p.text ?? '').join('\n') : '')).join('\n');
}

/** The opening words of the home's agent-draft prompt (public/js/services/agent-draft.js draftPrompt). */
const AGENT_DRAFT_MARK = 'You design one agent for a person';

/**
 * An agent draft from the person's sentence, in the shape the home's "new agent" page asks a model
 * for. No understanding: the name is the sentence's first words, the purpose is the sentence, and
 * a sentence that names a rhythm gets a weekday-morning clock. It lets the page be looked at with
 * no paid key.
 */
function agentDraft(body: Record<string, unknown>): string {
  const msgs = Array.isArray(body.messages) ? body.messages as Array<{ role?: string; content?: unknown }> : [];
  const said = [...msgs].reverse().find((m) => m.role === 'user');
  const sentence = (typeof said?.content === 'string' ? said.content : '').trim() || 'Do the work I give you.';
  const words = sentence.split(/\s+/).slice(0, 3);
  const slug = words.join('-').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9-]/g, '').replace(/^[^a-z]+/, '').replace(/-+$/, '');
  const name = slug.length >= 3 ? slug.slice(0, 40).replace(/-+$/, '') : 'sandbox-agent';
  const clock = /\b(every|each|daily|hourly|weekly|joka|aamu|päivittäin|viikoittain|cada|diario)/i.test(sentence);
  // The prompt lists the person's workspaces as "- Organism / Name [id]" and their apps as
  // "Name [app-tool:owner/app:<tool>]" over "- tool: what it does" (agent-draft-known.js
  // knownBlock). A sentence that says a listed name gets a draft that names it by its address, so
  // the page's rows for apps and workspaces can be looked at with no paid key.
  const system = promptText({ messages: msgs.filter((m) => m !== said) });
  const says = (name: string) => name.length > 2 && sentence.toLowerCase().includes(name.toLowerCase());
  const uses: string[] = [];
  const tools: string[] = [];
  let firstPlace = '';
  for (const m of system.matchAll(/^- .+ \/ (.+) \[([^\]]+)\]$/gm)) {
    if (says(m[1]!)) {
      uses.push(`Read the workspace "${m[1]}" (${m[2]}) and write what you find back into it.`);
      tools.push('workspace_write');
      firstPlace ||= m[2]!;
    }
  }
  // The prompt describes the kind "records" only for a runtime that wakes an agent on a
  // workspace's records (agent-draft-known.js recordsBlock). A sentence that names a listed
  // workspace and says something arrives there then gets a draft that works on its records. An
  // address two organisms share reads "<workspace id> in organism <organism id>".
  const arrives = /\b(new|arrives?|incoming|uusi|uuden|uudet|saapuu|saapuva|tulee|nuevo|nueva|llega)/i.test(sentence);
  const shared = / in organism /.test(firstPlace) ? firstPlace.split(' in organism ') : null;
  const watch = arrives && firstPlace && system.includes('"kind": "records"')
    ? { kind: 'records', workspace: shared ? shared[0] : firstPlace, ...(shared ? { organism: shared[1] } : {}) }
    : null;
  for (const m of system.matchAll(/^(.+) \[(app-tool:[^\]]+):<tool>\]\n- ([A-Za-z0-9._-]+)/gm)) {
    if (says(m[1]!)) { uses.push(`Call the tool ${m[2]}:${m[3]} of the app "${m[1]}".`); tools.push('app_tools'); }
  }
  return JSON.stringify({
    name,
    display_name: words.join(' '),
    purpose: sentence,
    does: ['Reads the work it is given.', 'Does what the sentence above says.', 'Writes the result where you can read it.'],
    when: watch ?? (clock ? { kind: 'clock', cron: '0 7 * * 1-5' } : { kind: 'ask' }),
    reach: 'standard',
    crew_def: {
      agent_name: name, process: 'sequential', listen_for: watch ? ['tasks', 'records'] : ['tasks'],
      agents: [{ name: 'worker', role: 'Worker', goal: sentence, backstory: 'A stand-in written by the sandbox model.', tools: [...new Set(tools)], allow_delegation: false }],
      tasks: [{ id: 'work', description: `${[sentence, ...uses].join('\n')}\n\n{{ctx.prompt}}`, expected_output: 'The finished result in plain text.', agent: 'worker', context: [] }],
    },
  });
}

/** The completion model's stand-in (OpenAI chat shape): an extraction answers with the sample's known fields. */
/** The mark a game-pipeline demo prompt carries (scripts/sandbox-demos/game-pipeline.ts). */
export const STUDIO_MARK = 'SANDBOX-STUDIO';
/** What one answer to such a prompt is charged, in US dollars, as a provider reports its charge. */
export const STUDIO_CALL_USD = 0.004;

/** A demo prompt's answer: the words after the mark on its line, which name the work and the round. Null for any other prompt. */
function studioAnswer(prompt: string): string | null {
  const at = prompt.indexOf(STUDIO_MARK);
  if (at < 0) return null;
  const line = prompt.slice(at + STUDIO_MARK.length).split('\n')[0]!.replace(/^[\s:]+/, '').trim();
  return `Valmis: ${line}`;
}

function chatAnswer(body: Record<string, unknown>): Record<string, unknown> {
  const text = promptText(body);
  const sample = sampleOfPrompt(text);
  const content = sample
    ? JSON.stringify({ ...(sample.fields ?? {}), _confidence: sample.sure ?? 0.9, _note: '' })
    : text.includes(AGENT_DRAFT_MARK) ? agentDraft(body)
      : nodeListAnswer(text) ?? 'The sandbox model answers extraction prompts about the sample mailbox and agent drafts only.';
  return {
    id: 'chatcmpl-sandbox', object: 'chat.completion', model: body.model ?? 'sandbox-model',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 900, completion_tokens: 80, total_tokens: 980, cost: 0 },
  };
}

/** `after:2026/09/20` in a Gmail query, as epoch milliseconds; everything else in q is ignored. */
function afterOf(q: string): number {
  const m = /after:(\d{4})\/(\d{1,2})\/(\d{1,2})/.exec(q);
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : 0;
}

/** A running server: the port it bound (0 asks for any free one), what the model stand-ins received, and a stop. */
export interface FakeMailServer {
  port: number;
  seen: { decide: Record<string, unknown>[]; chat: Record<string, unknown>[]; transcribe: Array<{ bytes: number; contentType: string }> };
  /** The calendar stand-in's events, for a test to read what a write left there. */
  calendars: CalendarStandIn;
  close(): Promise<void>;
}

export function startFakeMailServer(port: number): Promise<FakeMailServer> {
  const { messages, attachments } = buildMailbox(Date.now());
  const seen: FakeMailServer['seen'] = { decide: [], chat: [], transcribe: [] };
  // No limit until /sandbox/ai-key sets one.
  const aiKey: { limit: number | null; usage: number } = { limit: null, usage: 0 };
  const aiKeyAnswer = () => ({ data: {
    label: 'sandbox', limit: aiKey.limit, usage: aiKey.usage,
    limit_remaining: aiKey.limit === null ? null : Math.max(0, aiKey.limit - aiKey.usage), limit_reset: null, is_free_tier: false,
  } });
  const tokens = new Set<string>();
  const issue = () => {
    const access = 'fm-at-' + randomBytes(12).toString('hex');
    tokens.add(access);
    return { access_token: access, refresh_token: 'fm-rt-' + randomBytes(12).toString('hex'), expires_in: 3600, token_type: 'Bearer', scope: 'mail.read' };
  };
  // A token this server issued before a restart is still its own: the sandbox restarts the server
  // with the node, and a connection that stopped reading after every restart is not a test mailbox.
  const authorised = (req: IncomingMessage) => {
    const t = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    return tokens.has(t) || /^fm-at-[0-9a-f]{24}$/.test(t);
  };

  // The calendar stand-in (Google and Microsoft) answers under /standin/ of this server. Its links
  // name the port the server bound, which is known once it listens.
  let boundPort = port;
  const calendars = createCalendarStandIn(() => `http://127.0.0.1:${boundPort}`);

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
    const path = url.pathname;
    if (path === '/health') return json(res, 200, { ok: true, messages: messages.length, calendars: true });
    if (path.startsWith('/standin/')) { await calendars.handle(req, res, url); return; }

    // The consent page approves itself: the sandbox drives this round over HTTP with no person.
    if (path === '/authorize' && req.method === 'GET') {
      const back = new URL(url.searchParams.get('redirect_uri') ?? '');
      back.searchParams.set('code', 'fm-code-' + randomBytes(6).toString('hex'));
      back.searchParams.set('state', url.searchParams.get('state') ?? '');
      res.writeHead(302, { Location: back.toString() });
      res.end();
      return;
    }
    if (path === '/token' && req.method === 'POST') {
      const form = await readBody(req);
      const grant = form.get('grant_type');
      if (grant === 'authorization_code' || grant === 'refresh_token') return json(res, 200, issue());
      return json(res, 400, { error: 'unsupported_grant_type' });
    }
    if (path === '/revoke') return json(res, 200, {});

    // The two model stand-ins take any key: the sandbox node sends its own made-up one.
    if (path === '/v1/systemone' && req.method === 'POST') {
      const body = await readJson(req);
      seen.decide.push(body);
      res.writeHead(200, { 'Content-Type': 'application/json', 'x-typesafe-request-id': 'sandbox-' + randomBytes(4).toString('hex') });
      res.end(JSON.stringify(contentDecideAnswer(body) ?? decideAnswer(body)));
      return;
    }
    // The node key's spending limit, as OpenRouter keeps one (GET /key). POST /sandbox/ai-key
    // { limit, usage } sets it, so the notice for a spent allowance can be seen: a limit reached
    // answers every model but the free router as OpenRouter does, 403 "Key limit exceeded".
    if (path === '/sandbox/ai-key' && req.method === 'POST') {
      const b = await readJson(req) as { limit?: unknown; usage?: unknown };
      aiKey.limit = typeof b.limit === 'number' ? b.limit : null;
      aiKey.usage = typeof b.usage === 'number' ? b.usage : 0;
      return json(res, 200, aiKeyAnswer());
    }
    if (path === '/ai/v1/key') return json(res, 200, aiKeyAnswer());
    // The two public registers a company check calls (fake-company-registers.ts): invented companies.
    if (path.startsWith('/registers/')) {
      const reg = registerStandIn(path, req.method ?? 'GET', url, req.method === 'POST' ? await readJson(req) : {});
      if (reg) return json(res, reg.status, reg.body);
    }
    if (path === '/ai/v1/chat/completions' && req.method === 'POST') {
      const body = await readJson(req);
      seen.chat.push(body);
      // A trade register extract: the stand-in reads the sample layout from the PDF in the request.
      const extract = extractChatAnswer(promptText(body), body);
      if (extract !== null) {
        return json(res, 200, {
          id: 'chatcmpl-sandbox', object: 'chat.completion', model: body.model ?? 'sandbox-model',
          choices: [{ index: 0, message: { role: 'assistant', content: extract }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 900, completion_tokens: 120, total_tokens: 1020, cost: 0 },
        });
      }
      if (aiKey.limit !== null && aiKey.usage >= aiKey.limit && body.model !== 'openrouter/free') {
        return json(res, 403, { error: { code: 403, message: 'Key limit exceeded (total limit). Manage it using https://openrouter.ai/workspaces/default/keys/sandbox', metadata: { limit_source: 'openrouter_key_limit' } } });
      }
      // The game-pipeline demo's prompts: an answer that differs per round, at a price.
      const studio = studioAnswer(promptText(body));
      if (studio !== null) {
        return json(res, 200, {
          id: 'chatcmpl-sandbox', object: 'chat.completion', model: body.model ?? 'sandbox-model',
          choices: [{ index: 0, message: { role: 'assistant', content: studio }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 900, completion_tokens: 80, total_tokens: 980, cost: STUDIO_CALL_USD },
        });
      }
      // The visibility answer test's services and its comparison (fake-answer-services.ts), then the content pipeline.
      const content = answerServiceAnswer(body) ?? contentChatAnswer(promptText(body));
      return json(res, 200, content === null ? chatAnswer(body) : {
        id: 'chatcmpl-sandbox', object: 'chat.completion', model: body.model ?? 'sandbox-model',
        choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 900, completion_tokens: 80, total_tokens: 980, cost: 0 },
      });
    }
    // The transcription stand-in (the OpenAI-compatible form the node posts a stored recording to).
    // It reads nothing of the audio: every recording is answered with the same short meeting note,
    // so an app's path from a recording to its text can be run with no paid key.
    if (path === '/ai/v1/audio/transcriptions' && req.method === 'POST') {
      const bytes = (await readRawBytes(req)).length;
      seen.transcribe.push({ bytes, contentType: String(req.headers['content-type'] ?? '') });
      return json(res, 200, { text: SANDBOX_TRANSCRIPT, language: 'fi', duration: 42, usage: { seconds: 42, cost: 0 } });
    }
    if (path === '/ai/v1/models') return json(res, 200, { data: [{ id: 'sandbox-model', name: 'Sandbox model', context_length: 32000, pricing: { prompt: '0', completion: '0' } }] });

    if (!authorised(req)) return json(res, 401, { error: { code: 401, message: 'Invalid Credentials' } });
    if (path === '/me') return json(res, 200, { id: MAILBOX_ADDRESS, label: MAILBOX_ADDRESS });

    const base = '/gmail/v1/users/me';
    if (path === `${base}/profile`) return json(res, 200, { emailAddress: MAILBOX_ADDRESS, messagesTotal: messages.length, threadsTotal: messages.length });
    if (path === `${base}/messages`) {
      const max = Math.max(1, Math.min(100, Number(url.searchParams.get('maxResults') ?? 25) || 25));
      const offset = Math.max(0, Number(url.searchParams.get('pageToken') ?? 0) || 0);
      const after = afterOf(url.searchParams.get('q') ?? '');
      const matching = messages.filter((m) => m.internalDate >= after);
      const page = matching.slice(offset, offset + max);
      const next = offset + max < matching.length ? String(offset + max) : undefined;
      return json(res, 200, {
        messages: page.map((m) => ({ id: m.id, threadId: m.id })),
        ...(next ? { nextPageToken: next } : {}),
        resultSizeEstimate: matching.length,
      });
    }
    const att = new RegExp(`^${base}/messages/([A-Za-z0-9_-]+)/attachments/([A-Za-z0-9_-]+)$`).exec(path);
    if (att) {
      const bytes = attachments.get(att[2]);
      if (!bytes) return json(res, 404, { error: { code: 404, message: 'Not Found' } });
      return json(res, 200, { size: bytes.length, data: bytes.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') });
    }
    const one = new RegExp(`^${base}/messages/([A-Za-z0-9_-]+)$`).exec(path);
    if (one) {
      const m = messages.find((x) => x.id === one[1]);
      return m ? json(res, 200, m.json) : json(res, 404, { error: { code: 404, message: 'Not Found' } });
    }
    return json(res, 404, { error: { code: 404, message: 'Not Found' } });
  });
  return new Promise((ok) => server.listen(port, '127.0.0.1', () => {
    boundPort = (server.address() as { port: number }).port;
    ok({
      port: boundPort,
      seen,
      calendars,
      close: () => new Promise<void>((done) => server.close(() => done())),
    });
  }));
}

// Run as a script: the sandbox spawns this detached, beside the node.
if (process.argv[1] && /fake-mail-server\.ts$/.test(process.argv[1])) {
  const port = Number(process.argv[2]);
  if (!port) { console.error('usage: fake-mail-server.ts <port>'); process.exit(2); }
  await startFakeMailServer(port);
  console.log(`fake mail server on http://127.0.0.1:${port} (${MAILBOX_ADDRESS})`);
}
